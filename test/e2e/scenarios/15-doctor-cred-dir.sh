#!/usr/bin/env bash
# Scenario 15: credential-directory-only doctor result — cred dir exists but binary missing from PATH
# Asserts doctor reports broken state (not healthy) and mentions the provider in issues
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s15"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/s15-home"
mkdir -p "$HOME"
export STUB_CLAUDE_MODE=success

"$CLAWSUB" init --chain claude 2>&1

# Create credential directory for claude but keep the binary off PATH
mkdir -p "$HOME/.claude"

# Use an empty bin dir + node dir so clawsub can run but claude binary is not found
NODE_DIR=$(dirname "$(command -v node)")
EMPTY_BIN="$WORK/s15-emptybin"
mkdir -p "$EMPTY_BIN"

DOCTOR_OUT=$(CLAWSUB_HOME="$SCENARIO_HOME" HOME="$HOME" PATH="$EMPTY_BIN:$NODE_DIR:/bin" \
  "$CLAWSUB" doctor --json 2>&1) || DOCTOR_EXIT=$?
DOCTOR_EXIT=${DOCTOR_EXIT:-0}

[ "$DOCTOR_EXIT" -ne 0 ] \
  && pass "doctor exits non-zero when binary missing but cred dir exists" \
  || fail "doctor exited 0 (expected non-zero for missing binary)"

node -e "
  const d = JSON.parse(process.argv[1]);
  if (d.ok !== false) { console.error('expected ok=false, got: ' + d.ok); process.exit(1); }
  const issues = JSON.stringify(d.issues || d);
  if (!issues.includes('claude')) { console.error('issues do not mention claude provider: ' + issues); process.exit(1); }
" "$DOCTOR_OUT" && pass "doctor JSON names claude in issues when cred dir exists but binary missing" \
  || fail "doctor JSON unexpected: $DOCTOR_OUT"

echo "$DOCTOR_OUT" | grep -qiE "\.claude|cred|config|direct" \
  && pass "doctor output references credential/config directory" \
  || fail "doctor output does not mention credential directory: $DOCTOR_OUT"
