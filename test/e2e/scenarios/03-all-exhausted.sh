#!/usr/bin/env bash
# Scenario 3: all providers exhausted -> clear error with reset ETA; each CLI invoked once
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s03"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
export STUB_CODEX_MODE=quota
export STUB_AGY_MODE=quota

"$CLAWSUB" init --chain claude,codex,agy 2>&1
> "$STUB_LOG"  # truncate after init to exclude --version health-check lines

OUT=$("$CLAWSUB" run "hello scenario 3" 2>&1) && fail "run should have exited non-zero" || true

# Each CLI must have been invoked exactly once (log truncated after init; no --version noise)
CLAUDE_COUNT=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || true)
CODEX_COUNT=$(grep -c "^codex " "$STUB_LOG" 2>/dev/null || true)
AGY_COUNT=$(grep -c "^agy " "$STUB_LOG" 2>/dev/null || true)
[ "$CLAUDE_COUNT" -eq 1 ] && pass "claude invoked exactly once" || fail "claude count: $CLAUDE_COUNT"
[ "$CODEX_COUNT" -eq 1 ] && pass "codex invoked exactly once" || fail "codex count: $CODEX_COUNT"
[ "$AGY_COUNT" -eq 1 ] && pass "agy invoked exactly once" || fail "agy count: $AGY_COUNT"

# Assert output names the all-exhausted condition specifically
echo "$OUT" | grep -qiE "All configured subscription CLIs|all.*quota cooldown|no provider" \
  && pass "output contains all-exhausted message" \
  || fail "output lacks all-exhausted message: $OUT"

# Assert output contains a reset ETA (router emits "Earliest reset: <id> at <ISO timestamp>")
echo "$OUT" | grep -q "Earliest reset:" \
  && pass "output contains Earliest reset ETA" \
  || fail "output lacks Earliest reset ETA: $OUT"
