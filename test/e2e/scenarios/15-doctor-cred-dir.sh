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

# Build an isolated bin dir with only the tools needed to run clawsub (node, bash, sh).
# Deliberately excludes claude so that doctor sees a missing binary regardless of global installs.
ISOLATED_BIN="$WORK/s15-isolatedbin"
mkdir -p "$ISOLATED_BIN"
ln -sf "$(command -v node)" "$ISOLATED_BIN/node"
ln -sf "$(command -v bash)" "$ISOLATED_BIN/bash"
ln -sf "$(command -v sh)" "$ISOLATED_BIN/sh"

DOCTOR_OUT=$(CLAWSUB_HOME="$SCENARIO_HOME" HOME="$HOME" PATH="$ISOLATED_BIN" \
  "$CLAWSUB" doctor --json 2>&1) || DOCTOR_EXIT=$?
DOCTOR_EXIT=${DOCTOR_EXIT:-0}

[ "$DOCTOR_EXIT" -ne 0 ] \
  && pass "doctor exits non-zero when binary missing but cred dir exists" \
  || fail "doctor exited 0 (expected non-zero for missing binary)"

node -e "
  const d = JSON.parse(process.argv[1]);
  if (d.ok !== false) { console.error('expected ok=false, got: ' + d.ok); process.exit(1); }
  if (!Array.isArray(d.issues)) { console.error('d.issues missing or not array: ' + JSON.stringify(d.issues)); process.exit(1); }
  const issues = d.issues.join(' ');
  if (!issues.toLowerCase().includes('claude')) { console.error('issues do not mention claude provider: ' + issues); process.exit(1); }
  const p = (d.providers || []).find(p => p.id === 'claude');
  if (!p) { console.error('claude provider entry missing from JSON: ' + JSON.stringify(d.providers)); process.exit(1); }
  if (p.installed !== false) { console.error('claude provider.installed expected false, got: ' + p.installed); process.exit(1); }
" "$DOCTOR_OUT" && pass "doctor JSON: claude provider entry has installed=false and issues mention claude" \
  || fail "doctor JSON unexpected: $DOCTOR_OUT"
