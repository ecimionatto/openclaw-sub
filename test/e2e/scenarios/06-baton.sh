#!/usr/bin/env bash
# Scenario 6: baton — earlier turn text reaches next provider; survives switch back
set -euo pipefail
pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

SCENARIO_HOME="$WORK/s06"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=success

"$CLAWSUB" init --chain claude,codex 2>&1
> "$STUB_LOG"

# Turn 1: claude succeeds, records baton
OUT1=$("$CLAWSUB" run --session s6 "turn1-unique-marker" 2>&1) \
  || fail "turn 1 run failed: $OUT1"
grep -q "^claude " "$STUB_LOG" && pass "turn 1: claude invoked" || fail "turn 1: claude not in STUB_LOG"

BATON_JSON=$("$CLAWSUB" baton --session s6 --json 2>&1) \
  || fail "baton command failed: $BATON_JSON"
node -e "
  const b = JSON.parse(process.argv[1]);
  const s = b.sessions?.s6 ?? b.s6 ?? b;
  const hasContent = JSON.stringify(s).length > 10;
  if (!hasContent) { console.error('baton empty after turn 1'); process.exit(1); }
" "$BATON_JSON" && pass "baton has content after turn 1" || fail "baton empty after turn 1"

# Turn 2: claude exhausted -> failover to codex; baton must be injected into codex prompt
> "$STUB_LOG"
export STUB_CLAUDE_MODE=quota
OUT2=$("$CLAWSUB" run --session s6 "turn2-unique-marker" 2>&1) \
  || fail "turn 2 run failed (all exhausted?): $OUT2"
grep -q "^codex " "$STUB_LOG" && pass "turn 2: codex invoked (failover)" || fail "turn 2: codex not invoked"

# The baton header is injected into the prompt arg — the codex stub log line must contain
# more than just the bare turn2 prompt, indicating prior context was prepended.
grep -q "turn1-unique-marker" "$STUB_LOG" \
  && pass "baton content (turn1 text) reached codex" \
  || fail "turn1 baton text not found in codex invocation (stub log): $(grep "^codex " "$STUB_LOG" | head -1 | head -c 200)"

# Turn 3: codex exhausted -> switch back to claude; verify baton survived
# Reset claude's cooldown (set during turn 2's quota error) so the router can try it again
"$CLAWSUB" reset claude 2>&1
> "$STUB_LOG"
export STUB_CLAUDE_MODE=success
export STUB_CODEX_MODE=quota
OUT3=$("$CLAWSUB" run --session s6 "turn3-unique-marker" 2>&1) \
  || fail "turn 3 run failed: $OUT3"
grep -q "^claude " "$STUB_LOG" && pass "turn 3: switched back to claude" || fail "turn 3: claude not in STUB_LOG"

BATON_JSON2=$("$CLAWSUB" baton --session s6 --json 2>&1) \
  || fail "baton command failed after turn 3"
node -e "
  const b = JSON.parse(process.argv[1]);
  const txt = JSON.stringify(b);
  if (!txt.includes('turn1-unique-marker')) { console.error('turn1 text missing from baton after switch back'); process.exit(1); }
" "$BATON_JSON2" && pass "baton survived switch back (turn1 text still present)" \
  || fail "baton lost content after switch back"
