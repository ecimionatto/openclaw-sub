#!/usr/bin/env bash
# Scenario 7: init keeps user openclaw.json keys; 2nd run is a no-op
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s07"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success

WS="$SCENARIO_HOME/workspace"
mkdir -p "$WS"

# Pre-create openclaw.json with a user key so init can merge clawsub settings into it
OC_DIR="$HOME/.openclaw"
OC_JSON="$OC_DIR/openclaw.json"
mkdir -p "$OC_DIR"
node -e "
  const fs = require('fs');
  const base = {
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: true } } },
        codex:     { config: { sessionCatalog: { enabled: true } } }
      }
    },
    'user-custom-key': 'user-custom-value-s07'
  };
  fs.writeFileSync(process.argv[1], JSON.stringify(base, null, 2) + '\n');
" "$OC_JSON" || fail "could not pre-create openclaw.json"

pass "openclaw.json pre-created with user key"

# First init
"$CLAWSUB" init --chain claude,codex --workspace "$WS" 2>&1 \
  || fail "first init failed"

[ -f "$OC_JSON" ] \
  && pass "openclaw.json exists after first init" \
  || fail "openclaw.json not found after first init"

BEFORE=$(cat "$OC_JSON")

# Verify user key survived first init
node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  if (d['user-custom-key'] !== 'user-custom-value-s07') {
    console.error('user-custom-key lost after first init: ' + JSON.stringify(d['user-custom-key']));
    process.exit(1);
  }
" "$OC_JSON" \
  && pass "user-custom-key preserved after 1st init" \
  || fail "user-custom-key lost after 1st init"

# Second init (same args) — must be a no-op
SECOND_EXIT=0
"$CLAWSUB" init --chain claude,codex --workspace "$WS" 2>&1 || SECOND_EXIT=$?
[ "$SECOND_EXIT" -eq 0 ] \
  && pass "second init exited 0" \
  || fail "second init exited non-zero: $SECOND_EXIT"

AFTER=$(cat "$OC_JSON")
[ "$BEFORE" = "$AFTER" ] \
  && pass "openclaw.json unchanged after second init (no-op)" \
  || fail "openclaw.json was modified by second init"

node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  if (d['user-custom-key'] !== 'user-custom-value-s07') {
    console.error('user-custom-key was overwritten: ' + JSON.stringify(d['user-custom-key']));
    process.exit(1);
  }
" "$OC_JSON" \
  && pass "user-custom-key preserved after 2nd init" \
  || fail "user-custom-key was overwritten by 2nd init"
