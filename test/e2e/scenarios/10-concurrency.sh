#!/usr/bin/env bash
# Scenario 10: 2 concurrent clawsub run calls leave valid state JSON
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s10"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1

STATE_FILE="$SCENARIO_HOME/clawsub-state.json"

# Launch 2 concurrent runs
"$CLAWSUB" run "concurrent-run-A" > "$SCENARIO_HOME/out-A.txt" 2>&1 &
PID_A=$!
"$CLAWSUB" run "concurrent-run-B" > "$SCENARIO_HOME/out-B.txt" 2>&1 &
PID_B=$!

FAIL_A=0; FAIL_B=0
wait $PID_A || FAIL_A=$?
wait $PID_B || FAIL_B=$?

[ "$FAIL_A" -eq 0 ] && pass "run A completed successfully" || fail "run A failed (exit $FAIL_A): $(cat "$SCENARIO_HOME/out-A.txt")"
[ "$FAIL_B" -eq 0 ] && pass "run B completed successfully" || fail "run B failed (exit $FAIL_B): $(cat "$SCENARIO_HOME/out-B.txt")"

# State file must exist and be valid JSON after concurrent writes
[ -f "$STATE_FILE" ] && pass "state file exists after concurrent runs" || fail "state file missing"

node -e "
  const fs = require('fs');
  try {
    const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    if (typeof d !== 'object' || d === null) { throw new Error('not an object'); }
    console.log('valid JSON object, keys: ' + Object.keys(d).join(', '));
  } catch(e) {
    console.error('invalid JSON after concurrent runs: ' + e.message);
    process.exit(1);
  }
" "$STATE_FILE" && pass "state file is valid JSON after concurrent runs" \
  || fail "state file corrupted by concurrent runs"

# Each provider entry must also be valid
node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const providers = d.providers ?? {};
  const VALID = ['ok', 'healthy', 'cooldown', 'auth_expired', 'error', 'unknown'];
  for (const [id, state] of Object.entries(providers)) {
    if (typeof state !== 'object' || state === null) {
      console.error('provider ' + id + ' state is not an object: ' + JSON.stringify(state));
      process.exit(1);
    }
    if (!VALID.includes(state.status)) {
      console.error('provider ' + id + ' has unexpected status: ' + state.status);
      process.exit(1);
    }
  }
  console.log('all provider states valid');
" "$STATE_FILE" && pass "all provider states valid after concurrent runs" \
  || fail "provider state corruption detected after concurrent runs"
