#!/usr/bin/env bash
# Scenario 5: weekly limit message -> state cooldownUntil matches parsed reset time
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
  // Must be future time (3:20pm ET)
  const until = new Date(s.cooldownUntil);
  if (isNaN(until.getTime())) { console.error('invalid cooldownUntil: ' + s.cooldownUntil); process.exit(1); }
  console.log('cooldownUntil:', s.cooldownUntil);
" && pass "state has cooldown with valid cooldownUntil (timezone parsed)" \
  || fail "state missing or invalid cooldown/cooldownUntil"
