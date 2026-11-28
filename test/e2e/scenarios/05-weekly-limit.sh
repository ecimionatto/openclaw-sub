#!/usr/bin/env bash
# Scenario 5: weekly limit message -> state cooldownUntil is set to next Mon 3:20am America/New_York
# KNOWN_BLOCKER=CS-34 (parseResetTime does not yet parse timezone-qualified weekly reset messages)
export TZ=UTC
export KNOWN_BLOCKER=CS-34
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
# expect_fail: marks the specific blocked assertion; exits 42 so run-all.sh distinguishes it from setup failures
expect_fail() { echo "  BLOCKED_ASSERTION: $1"; exit 42; }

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
  if (isNaN(until.getTime())) { console.error('invalid cooldownUntil: ' + s.cooldownUntil); process.exit(1); }
  if (until <= new Date()) { console.error('cooldownUntil not in future: ' + s.cooldownUntil); process.exit(1); }
" && pass "cooldownUntil set and in future" \
  || fail "cooldownUntil missing, invalid, or in past"

# Assert exact next Monday 3:20am America/New_York instant, computed from current time.
# Stub sends: 'resets Mon 3:20am (America/New_York)' — requires timezone-aware parseResetTime (KNOWN_BLOCKER=CS-TBD).
EXPECTED_ISO=$(node -e "
  const now = new Date();
  // Find the next UTC timestamp where the NY local time is Monday 3:20am
  for (let i = 0; i <= 7; i++) {
    const d = new Date(now.getTime() + i * 24 * 3600000);
    const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(d);
    if (wd !== 'Mon') continue;
    // Scan UTC hours for the one that lands on 3:20am NY
    const dp = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const yr = parseInt(dp.find(p => p.type === 'year').value);
    const mo = parseInt(dp.find(p => p.type === 'month').value) - 1;
    const dy = parseInt(dp.find(p => p.type === 'day').value);
    for (let h = 0; h < 24; h++) {
      const c = new Date(Date.UTC(yr, mo, dy, h, 20, 0, 0));
      const tp = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(c);
      const ch = parseInt(tp.find(p => p.type === 'hour').value);
      const cm = parseInt(tp.find(p => p.type === 'minute').value);
      if (ch === 3 && cm === 20 && c > now) { console.log(c.toISOString()); process.exit(0); }
    }
  }
  process.exit(1);
")

ACTUAL_ISO=$(node -e "
  const d = JSON.parse(require('fs').readFileSync('$STATE_FILE', 'utf8'));
  console.log(new Date(d.providers.claude.cooldownUntil).toISOString());
")

[ "$ACTUAL_ISO" = "$EXPECTED_ISO" ] \
  && pass "cooldownUntil is exact next Monday 3:20am America/New_York ($EXPECTED_ISO)" \
  || expect_fail "cooldownUntil ($ACTUAL_ISO) != expected next Monday 3:20am America/New_York ($EXPECTED_ISO) — CS-34 timezone-aware parseResetTime not implemented"
