#!/usr/bin/env bash
# Scenario 8: clawsub uninstall restores the original files
# KNOWN_BLOCKER=CS-28 (uninstall does not yet restore backup files)
export KNOWN_BLOCKER=CS-28
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
expect_fail() { echo "  BLOCKED_ASSERTION: $1"; exit 42; }

SCENARIO_HOME="$WORK/s08"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_CLAUDE_MODE=success

# Simulate the state after `clawsub init` by creating a backup file that
# uninstall should detect and restore. Use the naming convention from uninstall.mjs.
FAKE_INSTALL_DIR="$SCENARIO_HOME/fake-openclaw"
mkdir -p "$FAKE_INSTALL_DIR"
ORIGINAL_CONTENT="# original openclaw plugin content"
BACKUP_TS=$(date +%s)
BACKUP_FILE="$FAKE_INSTALL_DIR/openclaw.plugin.mjs.clawsub-backup-${BACKUP_TS}"
printf '%s\n' "$ORIGINAL_CONTENT" > "$BACKUP_FILE"
# Also create the replaced file (the clawsub-managed one)
printf '# clawsub-managed content\n' > "$FAKE_INSTALL_DIR/openclaw.plugin.mjs"

OPENCLAW_DIR="$FAKE_INSTALL_DIR"
export OPENCLAW_DIR

"$CLAWSUB" init --chain claude 2>&1 || true

# Run uninstall (not dry-run)
UNINSTALL_OUT=$("$CLAWSUB" uninstall 2>&1) || true

# Check that the backup was detected and restored
[ -f "$BACKUP_FILE" ] \
  && expect_fail "backup file still exists after uninstall — CS-28 restore not implemented; uninstall does not scan OPENCLAW_DIR for backups" \
  || pass "backup file removed (restore completed)"

RESTORED_CONTENT=$(cat "$FAKE_INSTALL_DIR/openclaw.plugin.mjs" 2>/dev/null || echo "")
[ "$RESTORED_CONTENT" = "$ORIGINAL_CONTENT" ] \
  && pass "original content restored" \
  || fail "original content not restored: $RESTORED_CONTENT"
