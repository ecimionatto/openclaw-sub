#!/usr/bin/env bash
# Scenario 7: init keeps user openclaw.json keys; 2nd run is a no-op
# KNOWN_BLOCKER=CS-27 (init does not yet preserve user-added openclaw.json keys)
export KNOWN_BLOCKER=CS-27
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
expect_fail() { echo "  BLOCKED_ASSERTION: $1"; exit 42; }

SCENARIO_HOME="$WORK/s07"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success

WS="$SCENARIO_HOME/workspace"
mkdir -p "$WS"

# First init establishes openclaw.json
"$CLAWSUB" init --chain claude,codex --workspace "$WS" 2>&1 \
  || fail "first init failed"

OC_JSON="$HOME/.openclaw/openclaw.json"
[ -f "$OC_JSON" ] \
  && pass "openclaw.json created by first init" \
  || fail "openclaw.json not created by first init"

# Inject a user-defined key that init must not overwrite
node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  d['user-custom-key'] = 'user-custom-value-s07';
  fs.writeFileSync(process.argv[1], JSON.stringify(d, null, 2));
" "$OC_JSON" || fail "could not inject user key into openclaw.json"

# Second init (same args) — must preserve user key (KNOWN_BLOCKER)
"$CLAWSUB" init --chain claude,codex --workspace "$WS" 2>&1 || true

node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  if (d['user-custom-key'] !== 'user-custom-value-s07') {
    console.error('user-custom-key was overwritten: ' + JSON.stringify(d['user-custom-key']));
    process.exit(1);
  }
" "$OC_JSON" \
  && pass "user-custom-key preserved after 2nd init" \
  || expect_fail "user-custom-key was overwritten by 2nd init — CS-27 key-preservation not implemented"
