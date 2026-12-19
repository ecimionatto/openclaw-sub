#!/usr/bin/env bash
# Scenario 13: role-based routing — worker routes to claude, reviewer routes to codex without touching claude
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s13"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
unset STUB_CLAUDE_MODE STUB_CODEX_MODE STUB_AGY_MODE
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success
export STUB_AGY_MODE=success

# Init with top-level chain + two roles
"$CLAWSUB" init --chain claude,codex,agy \
  --role worker=claude \
  --role reviewer=codex \
  2>&1

> "$STUB_LOG"

# --- worker role: only claude should be called ---
OUT=$("$CLAWSUB" run --role worker "hello scenario 13 worker" 2>&1) \
  || fail "worker run exited non-zero: $OUT"
echo "$OUT" | grep -qF "stub-claude-response: ok" \
  && pass "worker: output from claude" \
  || fail "worker: unexpected output: $OUT"
grep -q "^claude " "$STUB_LOG" && pass "worker: claude was invoked" || fail "worker: claude not in STUB_LOG"
if grep -q "^codex " "$STUB_LOG" 2>/dev/null; then
  fail "worker: codex was unexpectedly invoked (quota cannibalized)"
else
  pass "worker: codex was NOT invoked"
fi

> "$STUB_LOG"

# --- reviewer role: only codex should be called, claude never touched ---
OUT=$("$CLAWSUB" run --role reviewer "hello scenario 13 reviewer" 2>&1) \
  || fail "reviewer run exited non-zero: $OUT"
echo "$OUT" | grep -qF "stub-codex-response: ok" \
  && pass "reviewer: output from codex" \
  || fail "reviewer: unexpected output: $OUT"
grep -q "^codex " "$STUB_LOG" && pass "reviewer: codex was invoked" || fail "reviewer: codex not in STUB_LOG"
if grep -q "^claude " "$STUB_LOG" 2>/dev/null; then
  fail "reviewer: claude was unexpectedly invoked (quota cannibalized)"
else
  pass "reviewer: claude was NOT invoked"
fi

> "$STUB_LOG"

# --- no role: top-level chain (claude first) ---
OUT=$("$CLAWSUB" run "hello scenario 13 no-role" 2>&1) \
  || fail "no-role run exited non-zero: $OUT"
echo "$OUT" | grep -qF "stub-claude-response: ok" \
  && pass "no-role: output from claude (top-level chain)" \
  || fail "no-role: unexpected output: $OUT"
