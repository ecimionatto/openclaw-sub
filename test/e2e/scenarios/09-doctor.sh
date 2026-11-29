#!/usr/bin/env bash
# Scenario 9: doctor exit codes — 0 on healthy setup, non-zero on broken setup
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s09"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
# Use an isolated HOME so previous scenarios' openclaw.json does not affect doctor results
export HOME="$WORK/s09-home"
mkdir -p "$HOME"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success

# Healthy: stubs are on PATH (injected by run-all.sh), init the chain
# Create stub credential dirs so checkAuth() returns true for installed providers
mkdir -p "$HOME/.claude" "$HOME/.codex"
"$CLAWSUB" init --chain claude,codex 2>&1

DOCTOR_OUT=$("$CLAWSUB" doctor --json 2>&1) || DOCTOR_EXIT=$?
DOCTOR_EXIT=${DOCTOR_EXIT:-0}

[ "$DOCTOR_EXIT" -eq 0 ] \
  && pass "doctor exits 0 on healthy setup" \
  || fail "doctor exited $DOCTOR_EXIT on healthy setup; output: $DOCTOR_OUT"

node -e "
  const d = JSON.parse(process.argv[1]);
  if (typeof d.ok !== 'boolean') { console.error('no ok field in doctor JSON'); process.exit(1); }
  if (!d.ok) { console.error('ok=false on healthy setup: ' + JSON.stringify(d.issues)); process.exit(1); }
" "$DOCTOR_OUT" && pass "doctor JSON ok=true on healthy setup" \
  || fail "doctor JSON malformed or ok=false: $DOCTOR_OUT"

# Broken: remove stubs from PATH so required providers are not found
BROKEN_HOME="$WORK/s09-broken"
mkdir -p "$BROKEN_HOME"
BROKEN_PATH_DIR="$WORK/s09-emptybin"
mkdir -p "$BROKEN_PATH_DIR"

# Keep node's directory in PATH so $CLAWSUB (#!/usr/bin/env node) can still execute,
# but exclude the stubs dir so provider binaries (claude, codex) are not found.
NODE_DIR=$(dirname "$(command -v node)")
BROKEN_OUT=$(CLAWSUB_HOME="$BROKEN_HOME" HOME="$WORK/home" PATH="$BROKEN_PATH_DIR:$NODE_DIR:/bin" \
  "$CLAWSUB" doctor --json 2>&1) || BROKEN_EXIT=$?
BROKEN_EXIT=${BROKEN_EXIT:-0}

[ "$BROKEN_EXIT" -ne 0 ] \
  && pass "doctor exits non-zero on broken setup (exit $BROKEN_EXIT)" \
  || fail "doctor exited 0 on broken setup (no providers on PATH); output: $BROKEN_OUT"

node -e "
  const d = JSON.parse(process.argv[1]);
  if (d.ok !== false) { console.error('expected ok=false on broken setup, got: ' + d.ok); process.exit(1); }
  if (!Array.isArray(d.issues) || d.issues.length === 0) { console.error('no issues reported on broken setup'); process.exit(1); }
" "$BROKEN_OUT" && pass "doctor JSON ok=false with issues on broken setup" \
  || fail "doctor JSON malformed on broken setup: $BROKEN_OUT"
