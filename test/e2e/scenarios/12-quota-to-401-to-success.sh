#!/usr/bin/env bash
# Scenario 12: claude quota -> codex 401 missing-bearer -> agy success (invocation order & failure classification)
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s12"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
export STUB_CODEX_MODE=bearer_401
export STUB_AGY_MODE=success

"$CLAWSUB" init --chain claude,codex,agy 2>&1
> "$STUB_LOG"

OUT=$("$CLAWSUB" run "hello scenario 12" 2>&1) || fail "run exited non-zero (expected agy success): $OUT"

echo "$OUT" | grep -qF "stub-agy-response: ok" \
  && pass "output from agy (failover through quota+401 confirmed)" \
  || fail "unexpected output: $OUT"

CLAUDE_COUNT=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || true)
CODEX_COUNT=$(grep -c "^codex " "$STUB_LOG" 2>/dev/null || true)
AGY_COUNT=$(grep -c "^agy " "$STUB_LOG" 2>/dev/null || true)

[ "$CLAUDE_COUNT" -eq 1 ] && pass "claude invoked exactly once" || fail "claude count: $CLAUDE_COUNT"
[ "$CODEX_COUNT" -eq 1 ] && pass "codex invoked exactly once" || fail "codex count: $CODEX_COUNT"
[ "$AGY_COUNT" -eq 1 ] && pass "agy invoked exactly once" || fail "agy count: $AGY_COUNT"

CLAUDE_N=$(grep -n "^claude " "$STUB_LOG" | head -1 | cut -d: -f1)
CODEX_N=$(grep -n "^codex " "$STUB_LOG" | head -1 | cut -d: -f1)
AGY_N=$(grep -n "^agy " "$STUB_LOG" | head -1 | cut -d: -f1)
[ "$CLAUDE_N" -lt "$CODEX_N" ] && [ "$CODEX_N" -lt "$AGY_N" ] \
  && pass "invocation order: claude -> codex -> agy" \
  || fail "wrong invocation order: claude=$CLAUDE_N codex=$CODEX_N agy=$AGY_N"

# Assert failure classification recorded in state
STATE_FILE="$SCENARIO_HOME/clawsub-state.json"
[ -f "$STATE_FILE" ] || fail "state file not written: $STATE_FILE"
node -e "
  const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const claude = s.providers?.claude?.status;
  const codex = s.providers?.codex?.status;
  if (!['quota_exhausted','cooldown'].includes(claude)) {
    console.error('claude status not quota-class (got: ' + claude + ')'); process.exit(1);
  }
  if (codex !== 'auth_expired') {
    console.error('codex status not auth_expired (got: ' + codex + ')'); process.exit(1);
  }
" "$STATE_FILE" \
  && pass "failure classification: claude=quota-class codex=auth_expired" \
  || fail "unexpected provider statuses in $STATE_FILE"
