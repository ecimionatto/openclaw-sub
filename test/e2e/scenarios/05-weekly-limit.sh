#!/usr/bin/env bash
# Scenario 5: weekly limit message -> state cooldownUntil is in future and far enough for a weekly reset
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s05"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=weekly_limit
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1

OUT=$("$CLAWSUB" run "hello scenario 5" 2>&1) || true

STATE_FILE="$SCENARIO_HOME/clawsub-state.json"
[ -f "$STATE_FILE" ] || fail "state file not written"

node -e "
  const d = JSON.parse(require('fs').readFileSync('$STATE_FILE', 'utf8'));
  const s = d.providers?.claude;
  if (!s) { console.error('no claude state'); process.exit(1); }
  if (s.status !== 'cooldown') { console.error('status: ' + s.status); process.exit(1); }
  if (!s.cooldownUntil) { console.error('no cooldownUntil'); process.exit(1); }
  const until = new Date(s.cooldownUntil);
  const now = new Date();
  if (isNaN(until.getTime())) { console.error('invalid cooldownUntil: ' + s.cooldownUntil); process.exit(1); }
  if (until <= now) { console.error('cooldownUntil not in future: ' + s.cooldownUntil); process.exit(1); }
  const mins = (until - now) / 60000;
  // Weekly reset must be > 12 hours away; a 60-min or 5-hour fallback would fail this check
  if (mins < 720) {
    console.error('cooldownUntil too soon (' + Math.round(mins) + ' min), expected weekly reset (days away): ' + s.cooldownUntil);
    process.exit(1);
  }
  console.log('cooldownUntil:', s.cooldownUntil, '(' + Math.round(mins) + ' min from now)');
" && pass "cooldownUntil set to weekly reset (> 12 hours away, not a 5-hour fallback)" \
  || fail "cooldownUntil missing, invalid, in past, or not a true weekly reset"
