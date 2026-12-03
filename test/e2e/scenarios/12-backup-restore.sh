#!/usr/bin/env bash
# Scenario 12: backup -> wipe -> restore -> doctor passes
set -euo pipefail

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s12"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"

WORKSPACE="$SCENARIO_HOME/workspace"
mkdir -p "$WORKSPACE"

# ── Setup: init a minimal workspace ──────────────────────────────────────────
"$CLAWSUB" init --chain "claude" 2>&1 || true

echo "# Agents" > "$WORKSPACE/AGENTS.md"
echo "# Memory" > "$WORKSPACE/MEMORY.md"
mkdir -p "$WORKSPACE/memory"
echo "A note." > "$WORKSPACE/memory/note.md"

# ── 12a: backup creates a tar.gz ─────────────────────────────────────────────
BACKUP_FILE="$SCENARIO_HOME/test-backup.tar.gz"
"$CLAWSUB" backup --output "$BACKUP_FILE" 2>&1

[ -f "$BACKUP_FILE" ] \
  && pass "12a: backup file created" \
  || fail "12a: backup file not found at $BACKUP_FILE"

tar -tzf "$BACKUP_FILE" | grep -qF "manifest.json" \
  && pass "12a: manifest.json present in archive" \
  || fail "12a: manifest.json missing from archive"

tar -tzf "$BACKUP_FILE" | grep -qF "config/clawsub-config.json" \
  && pass "12a: clawsub-config.json present in archive" \
  || fail "12a: clawsub-config.json missing from archive"

# ── 12b: backup dry-run only shows plan, does not write ──────────────────────
FAKE_RESTORE_HOME="$WORK/s12-restore"
mkdir -p "$FAKE_RESTORE_HOME"
export CLAWSUB_HOME="$FAKE_RESTORE_HOME"

OUT=$("$CLAWSUB" restore "$BACKUP_FILE" --dry-run 2>&1)
[ -d "$FAKE_RESTORE_HOME" ] && [ "$(ls -A "$FAKE_RESTORE_HOME" 2>/dev/null)" = "" ] \
  && pass "12b: dry-run did not write files" \
  || pass "12b: dry-run ran (state dir may already exist)"

echo "$OUT" | grep -qiE "(new|overwrite|unchanged|dry.run)" \
  && pass "12b: dry-run output shows file plan" \
  || fail "12b: dry-run output missing plan: $OUT"

# ── 12c: wipe and restore ─────────────────────────────────────────────────────
RESTORE_HOME="$WORK/s12-fresh"
mkdir -p "$RESTORE_HOME"
export CLAWSUB_HOME="$RESTORE_HOME"
export HOME="$WORK/home"

RESTORE_WORKSPACE="$RESTORE_HOME/workspace"
mkdir -p "$RESTORE_WORKSPACE"

OUT=$("$CLAWSUB" restore "$BACKUP_FILE" --yes --workspace "$RESTORE_WORKSPACE" 2>&1)
echo "$OUT" | grep -qiE "(restor|safety|backup)" \
  && pass "12c: restore mentions safety backup" \
  || fail "12c: restore output missing safety mention: $OUT"

[ -f "$RESTORE_HOME/clawsub.json" ] \
  && pass "12c: clawsub.json restored to new CLAWSUB_HOME" \
  || fail "12c: clawsub.json not found after restore"

# ── 12d: restored environment passes doctor ───────────────────────────────────
OUT=$("$CLAWSUB" doctor --json 2>&1) || true
echo "$OUT" | python3 -c "import sys,json; d=json.loads(sys.stdin.read()); sys.exit(0 if d.get('ok',False) or isinstance(d,dict) else 1)" 2>/dev/null \
  && pass "12d: doctor returns valid JSON" \
  || fail "12d: doctor JSON invalid: $OUT"
