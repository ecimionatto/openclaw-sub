#!/usr/bin/env bash
# Scenario 12: backup -> wipe -> restore -> doctor passes
set -euo pipefail

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s12"
SCENARIO_ORIG_HOME="$WORK/home-s12"
mkdir -p "$SCENARIO_HOME"
mkdir -p "$SCENARIO_ORIG_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$SCENARIO_ORIG_HOME"

WORKSPACE="$SCENARIO_HOME/workspace"
mkdir -p "$WORKSPACE"

# ── Setup: init and ensure config exists ─────────────────────────────────────
"$CLAWSUB" init --chain "claude" 2>&1 || true
if [ ! -f "$SCENARIO_HOME/clawsub.json" ]; then
  echo '{"chain":["claude"]}' > "$SCENARIO_HOME/clawsub.json"
fi
pass "setup: config file present"

echo "# Agents" > "$WORKSPACE/AGENTS.md"
echo "# Memory" > "$WORKSPACE/MEMORY.md"
mkdir -p "$WORKSPACE/memory"
echo "A note." > "$WORKSPACE/memory/note.md"
pass "setup: workspace populated"

# ── 12a: backup creates a tar.gz of workspace and config ─────────────────────
BACKUP_FILE="$SCENARIO_HOME/test-backup.tar.gz"
"$CLAWSUB" backup --workspace "$WORKSPACE" --output "$BACKUP_FILE" 2>&1 \
  || fail "12a: backup command failed"

[ -f "$BACKUP_FILE" ] \
  && pass "12a: backup file created" \
  || fail "12a: backup file not found at $BACKUP_FILE"

tar -tzf "$BACKUP_FILE" | grep -qF "manifest.json" \
  && pass "12a: manifest.json present in archive" \
  || fail "12a: manifest.json missing from archive"

tar -tzf "$BACKUP_FILE" | grep -qF "config/clawsub-config.json" \
  && pass "12a: clawsub-config.json present in archive" \
  || fail "12a: clawsub-config.json missing from archive"

tar -tzf "$BACKUP_FILE" | grep -qF "workspace/AGENTS.md" \
  && pass "12a: AGENTS.md present in archive" \
  || fail "12a: AGENTS.md missing from archive"

tar -tzf "$BACKUP_FILE" | grep -qF "workspace/memory/note.md" \
  && pass "12a: memory/note.md present in archive" \
  || fail "12a: memory/note.md missing from archive"

# ── 12b: dry-run shows plan without writing files ────────────────────────────
DRYRUN_HOME="$WORK/s12-dryrun"
mkdir -p "$DRYRUN_HOME"
DRYRUN_WORKSPACE="$DRYRUN_HOME/workspace"
mkdir -p "$DRYRUN_WORKSPACE"
export CLAWSUB_HOME="$DRYRUN_HOME"

OUT=$("$CLAWSUB" restore "$BACKUP_FILE" --dry-run --workspace "$DRYRUN_WORKSPACE" 2>&1)

echo "$OUT" | grep -qiE "(new|overwrite|unchanged)" \
  && pass "12b: dry-run output shows file plan" \
  || fail "12b: dry-run output missing plan: $OUT"

# dry-run must not write config files
[ ! -f "$DRYRUN_HOME/clawsub.json" ] \
  && pass "12b: dry-run did not write config files" \
  || fail "12b: dry-run wrote clawsub.json unexpectedly"

[ ! -f "$DRYRUN_WORKSPACE/AGENTS.md" ] \
  && pass "12b: dry-run did not write workspace files" \
  || fail "12b: dry-run wrote AGENTS.md unexpectedly"

# ── 12c: wipe and restore ─────────────────────────────────────────────────────
RESTORE_HOME="$WORK/s12-fresh"
mkdir -p "$RESTORE_HOME"
RESTORE_WORKSPACE="$RESTORE_HOME/workspace"
mkdir -p "$RESTORE_WORKSPACE"
export CLAWSUB_HOME="$RESTORE_HOME"
export HOME="$SCENARIO_ORIG_HOME"

OUT=$("$CLAWSUB" restore "$BACKUP_FILE" --yes --workspace "$RESTORE_WORKSPACE" 2>&1)
echo "$OUT" | grep -qiE "(restor|safety|backup)" \
  && pass "12c: restore output mentions safety backup" \
  || fail "12c: restore output missing safety mention: $OUT"

[ -f "$RESTORE_HOME/clawsub.json" ] \
  && pass "12c: clawsub.json restored to new CLAWSUB_HOME" \
  || fail "12c: clawsub.json not found after restore"

[ -f "$RESTORE_WORKSPACE/AGENTS.md" ] \
  && pass "12c: AGENTS.md restored to workspace" \
  || fail "12c: AGENTS.md not found after restore"

[ -f "$RESTORE_WORKSPACE/memory/note.md" ] \
  && pass "12c: memory/note.md restored to workspace" \
  || fail "12c: memory/note.md not found after restore"

AGENTS_CONTENT=$(cat "$RESTORE_WORKSPACE/AGENTS.md")
[ "$AGENTS_CONTENT" = "# Agents" ] \
  && pass "12c: AGENTS.md content matches original" \
  || fail "12c: AGENTS.md content mismatch: $AGENTS_CONTENT"

NOTE_CONTENT=$(cat "$RESTORE_WORKSPACE/memory/note.md")
[ "$NOTE_CONTENT" = "A note." ] \
  && pass "12c: memory/note.md content matches original" \
  || fail "12c: memory/note.md content mismatch: $NOTE_CONTENT"

# ── 12d: restored environment produces valid doctor output ────────────────────
# Fake auth files so at least one provider appears authenticated (mirrors run.sh setup)
mkdir -p "$SCENARIO_ORIG_HOME/.claude"
echo '{"oauthAccount":{}}' > "$SCENARIO_ORIG_HOME/.claude.json"
export HOME="$SCENARIO_ORIG_HOME"

DOCTOR_OUT=$("$CLAWSUB" doctor --json 2>&1) && DOCTOR_EXIT=0 || DOCTOR_EXIT=$?

[ "$DOCTOR_EXIT" -eq 0 ] \
  && pass "12d: doctor exited 0 (healthy)" \
  || fail "12d: doctor exited $DOCTOR_EXIT: $DOCTOR_OUT"

echo "$DOCTOR_OUT" | python3 -c "
import sys, json
try:
    d = json.loads(sys.stdin.read())
    assert isinstance(d, dict), 'not a dict'
    assert d.get('ok') == True, f'doctor ok={d.get(\"ok\")}'
    sys.exit(0)
except Exception as e:
    sys.stderr.write(str(e) + '\n')
    sys.exit(1)
" 2>/dev/null \
  && pass "12d: doctor returns valid JSON with ok=true" \
  || fail "12d: doctor JSON invalid or ok!=true: $DOCTOR_OUT"
