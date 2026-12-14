#!/usr/bin/env bash
# Scenario 13: Dec-11 triple failure — primary model_not_found + secondary rate_limit + tertiary expired CLI auth
# All three providers fail; asserts bounded 1-attempt-each, failure classification, and non-zero exit
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s13"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=model_not_found
export STUB_CODEX_MODE=rate_limit
export STUB_AGY_MODE=auth_expired

"$CLAWSUB" init --chain claude,codex,agy 2>&1
> "$STUB_LOG"

OUT=$("$CLAWSUB" run "hello scenario 13" 2>&1) && fail "run should have exited non-zero (all providers failed)" || true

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

echo "$OUT" | grep -qiE "All configured subscription CLIs|all.*quota cooldown|no provider|all.*unavailable|all.*failed" \
  && pass "output contains all-failed message" \
  || fail "output lacks all-failed message: $OUT"

# Assert failure classification recorded in state
STATE_FILE="$SCENARIO_HOME/clawsub-state.json"
[ -f "$STATE_FILE" ] || fail "state file not written: $STATE_FILE"
node -e "
  const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const claude = s.providers?.claude?.status;
  const codex = s.providers?.codex?.status;
  const agy = s.providers?.agy?.status;
  // model_not_found is not a quota/auth error -> classified as error or exec_error
  if (!['error','exec_error'].includes(claude)) {
    console.error('claude status not exec-error-class (got: ' + claude + ')'); process.exit(1);
  }
  // rate_limit is a quota error -> cooldown or quota_exhausted
  if (!['cooldown','quota_exhausted'].includes(codex)) {
    console.error('codex status not quota-class (got: ' + codex + ')'); process.exit(1);
  }
  if (agy !== 'auth_expired') {
    console.error('agy status not auth_expired (got: ' + agy + ')'); process.exit(1);
  }
" "$STATE_FILE" \
  && pass "failure classification: claude=exec-error codex=quota-class agy=auth_expired" \
  || fail "unexpected provider statuses in $STATE_FILE"
