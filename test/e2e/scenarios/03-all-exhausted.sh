#!/usr/bin/env bash
# Scenario 3: all providers exhausted -> clear error with reset ETA; each CLI invoked once
# KNOWN_BLOCKER=CS-30 (router does not yet format a user-friendly exhausted-all message with ETA)
export KNOWN_BLOCKER=CS-30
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

OUT=$("$CLAWSUB" run "hello scenario 3" 2>&1) && fail "run should have exited non-zero" || true

# Each CLI must have been invoked exactly once (exclude --version health-check calls)
_all_claude=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || true)
_ver_claude=$(grep -c "^claude --version" "$STUB_LOG" 2>/dev/null || true)
CLAUDE_COUNT=$(( ${_all_claude:-0} - ${_ver_claude:-0} ))
_all_codex=$(grep -c "^codex " "$STUB_LOG" 2>/dev/null || true)
_ver_codex=$(grep -c "^codex --version" "$STUB_LOG" 2>/dev/null || true)
CODEX_COUNT=$(( ${_all_codex:-0} - ${_ver_codex:-0} ))
_all_agy=$(grep -c "^agy " "$STUB_LOG" 2>/dev/null || true)
_ver_agy=$(grep -c "^agy --version" "$STUB_LOG" 2>/dev/null || true)
AGY_COUNT=$(( ${_all_agy:-0} - ${_ver_agy:-0} ))
[ "$CLAUDE_COUNT" -eq 1 ] && pass "claude invoked exactly once" || fail "claude count: $CLAUDE_COUNT"
[ "$CODEX_COUNT" -eq 1 ] && pass "codex invoked exactly once" || fail "codex count: $CODEX_COUNT"
[ "$AGY_COUNT" -eq 1 ] && pass "agy invoked exactly once" || fail "agy count: $AGY_COUNT"

# Assert output contains a friendly exhausted message with reset ETA
echo "$OUT" | grep -qiE "exhausted|all providers|no provider|quota" \
  && pass "output contains quota-exhausted signal" \
  || fail "output lacks exhausted-all message: $OUT"
echo "$OUT" | grep -qiE "reset|retry|cool" \
  && pass "output contains reset/retry hint" \
  || fail "output lacks reset ETA: $OUT"
