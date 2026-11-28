#!/usr/bin/env bash
# Scenario 4: claude auth expired -> auth_expired status + login hint; claude invoked once across 2 runs
# KNOWN_BLOCKER=CS-31 (router does not yet persist auth_expired state to block re-invocation across runs)
export KNOWN_BLOCKER=CS-31
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s04"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=auth_expired
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1

# Run 1: claude auth expires, codex succeeds
OUT1=$("$CLAWSUB" run "hello scenario 4a" 2>&1) || fail "run 1 exited non-zero: $OUT1"

# State must record auth_expired for claude
STATE_FILE="$SCENARIO_HOME/clawsub-state.json"
[ -f "$STATE_FILE" ] || fail "state file not written"
node -e "
  const d = JSON.parse(require('fs').readFileSync('$STATE_FILE', 'utf8'));
  const s = d.providers?.claude?.status;
  if (s !== 'auth_expired') { console.error('claude status: ' + s); process.exit(1); }
" && pass "state records claude auth_expired" \
  || fail "claude status not auth_expired in state"

# Run 2: claude must NOT be re-invoked (stays in auth_expired)
> "$STUB_LOG"
OUT2=$("$CLAWSUB" run "hello scenario 4b" 2>&1) || true
grep -q "^claude " "$STUB_LOG" \
  && fail "claude re-invoked on run 2 (should stay auth_expired)" \
  || pass "claude NOT re-invoked on run 2 (auth_expired persisted)"

# Output must contain login hint
echo "$OUT1$OUT2" | grep -qiE "login|auth|credential" \
  && pass "output contains login hint" \
  || fail "output lacks login hint"
