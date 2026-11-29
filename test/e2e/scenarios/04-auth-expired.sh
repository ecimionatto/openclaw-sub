#!/usr/bin/env bash
# Scenario 4: claude auth expired -> auth_expired status persisted; login hint surfaced
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
# expect_fail: marks the specific blocked assertion; exits 42 so run-all.sh distinguishes it from setup failures
expect_fail() { echo "  BLOCKED_ASSERTION: $1"; exit 42; }

SCENARIO_HOME="$WORK/s04"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=auth_expired
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1
> "$STUB_LOG"  # truncate after init; count only prompt invocations from here

# Run 1: claude auth expires, codex succeeds
OUT1=$("$CLAWSUB" run "hello scenario 4a" 2>&1) || fail "run 1 exited non-zero: $OUT1"

# State must record auth_expired for claude
STATE_FILE="$SCENARIO_HOME/clawsub-state.json"
[ -f "$STATE_FILE" ] || fail "state file not written"
node -e "
  const d = JSON.parse(require('fs').readFileSync('$STATE_FILE', 'utf8'));
  const s = d.providers?.claude?.status;
  if (s !== 'auth_expired') { console.error('claude status: ' + s); process.exit(1); }
" && pass "state records claude auth_expired" \
  || fail "claude status not auth_expired in state"

# Run 2: claude must NOT be re-invoked (stays in auth_expired)
OUT2=$("$CLAWSUB" run "hello scenario 4b" 2>&1) || fail "run 2 exited non-zero: $OUT2"

# Assert claude invoked exactly once across both runs
CLAUDE_COUNT=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || true)
[ "$CLAUDE_COUNT" -eq 1 ] \
  && pass "claude invoked exactly once across both runs" \
  || fail "claude invocation count: $CLAUDE_COUNT (expected 1)"

# Router surfaces auth_expired state token and login command on first run (CS-37)
echo "$OUT1" | grep -q "auth_expired" \
  && pass "run 1 output contains auth_expired state token" \
  || fail "run 1 output lacks auth_expired state token"

echo "$OUT1" | grep -qE "claude login|claude /login" \
  && pass "run 1 output contains claude login command" \
  || fail "run 1 output lacks claude login command"

# Second run should also surface hint (provider still in cooldown)
echo "$OUT2" | grep -q "auth_expired" \
  && pass "run 2 output contains auth_expired state token" \
  || fail "run 2 output lacks auth_expired state token"

echo "$OUT2" | grep -qE "claude login|claude /login" \
  && pass "run 2 output contains claude login command" \
  || fail "run 2 output lacks claude login command"
