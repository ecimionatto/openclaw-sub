#!/usr/bin/env bash
# Scenario 8: clawsub uninstall restores openclaw.json and removes owned files
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s08"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
# Use an isolated HOME so stale backups from earlier scenarios don't interfere
export HOME="$WORK/s08-home"
mkdir -p "$HOME"
export STUB_CLAUDE_MODE=success

# Pre-create a valid openclaw.json so init will back it up and merge clawsub settings
OC_DIR="$HOME/.openclaw"
OC_JSON="$OC_DIR/openclaw.json"
mkdir -p "$OC_DIR"
node -e "
  const fs = require('fs');
  const original = {
    plugins: {
      entries: {
        anthropic: { config: { sessionCatalog: { enabled: true } } },
        codex:     { config: { sessionCatalog: { enabled: true } } }
      }
    },
    'user-original-key': 'original-value-s08'
  };
  fs.writeFileSync(process.argv[1], JSON.stringify(original, null, 2) + '\n');
" "$OC_JSON" || fail "could not create original openclaw.json"

ORIGINAL_CONTENT=$(cat "$OC_JSON")

WS="$SCENARIO_HOME/workspace"
mkdir -p "$WS"

"$CLAWSUB" init --chain claude --workspace "$WS" 2>&1 || fail "init failed"

# After init, a backup of openclaw.json must exist
BACKUP_FILE=$(ls "$OC_DIR"/openclaw.json.clawsub-backup-* 2>/dev/null | head -1 || true)
[ -n "$BACKUP_FILE" ] \
  && pass "openclaw.json backup created by init" \
  || fail "openclaw.json backup not created by init"

# openclaw.json must have been modified by init (sessionCatalog disabled)
AFTER_INIT=$(cat "$OC_JSON")
[ "$AFTER_INIT" != "$ORIGINAL_CONTENT" ] \
  && pass "openclaw.json updated by init" \
  || fail "openclaw.json not updated by init"

# Run uninstall
UNINSTALL_OUT=$("$CLAWSUB" uninstall 2>&1) || fail "uninstall failed: $UNINSTALL_OUT"

# Backup file must be gone after uninstall
[ -f "$BACKUP_FILE" ] \
  && fail "backup file still present after uninstall: $BACKUP_FILE" \
  || pass "backup file removed by uninstall"

# openclaw.json must match the original content
RESTORED=$(cat "$OC_JSON" 2>/dev/null || echo "")
[ "$RESTORED" = "$ORIGINAL_CONTENT" ] \
  && pass "openclaw.json restored to original content" \
  || fail "openclaw.json not restored; got: $RESTORED"

# clawsub.json must be removed
[ -f "$SCENARIO_HOME/clawsub.json" ] \
  && fail "clawsub.json not removed by uninstall" \
  || pass "clawsub.json removed by uninstall"
