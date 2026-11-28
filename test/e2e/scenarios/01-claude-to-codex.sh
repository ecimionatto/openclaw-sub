#!/usr/bin/env bash
# Scenario 1: claude quota exhausted -> failover to codex
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s01"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
unset STUB_CODEX_MODE STUB_AGY_MODE

"$CLAWSUB" init --chain claude,codex,agy 2>&1
> "$STUB_LOG"  # truncate after init to exclude --version health-check lines

OUT=$("$CLAWSUB" run "hello scenario 1" 2>&1) || fail "run exited non-zero (all exhausted?): $OUT"
echo "$OUT" | grep -qF "stub-codex-response: ok" \
  && pass "output from codex (failover confirmed)" \
  || fail "unexpected output: $OUT"

grep -q "^claude " "$STUB_LOG" && pass "claude was invoked" || fail "claude not in STUB_LOG"
grep -q "^codex " "$STUB_LOG" && pass "codex was invoked" || fail "codex not in STUB_LOG"

# Fail if agy was invoked with any prompt (log was truncated after init, so no --version noise)
if grep -q "^agy " "$STUB_LOG" 2>/dev/null; then
  fail "agy was unexpectedly invoked"
else
  pass "agy was NOT invoked"
fi
