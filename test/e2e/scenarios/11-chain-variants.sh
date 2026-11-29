#!/usr/bin/env bash
# Scenario 11: Chain variants
#   11a – same provider twice with two models (quota on :opus → failover to :sonnet)
#   11b – failover-off: second provider is never invoked after first exhausts
#   11c – optional provider absent from PATH is skipped (KNOWN_BLOCKER=CS-25)
set -euo pipefail
export KNOWN_BLOCKER=CS-25

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }
# blocked_fail exits 42 so run-all.sh records BLOCKED rather than FAIL
blocked_fail() { echo "  BLOCKED(CS-25): $1"; exit 42; }

# ── 11a: same provider, two models ───────────────────────────────────────────
SCENARIO_HOME="$WORK/s11a"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export HOME="$WORK/home"
export STUB_LOG="$SCENARIO_HOME/stub.log"

# Custom claude stub: quota for --model opus, success for --model sonnet
CUSTOM_STUBS="$SCENARIO_HOME/stubs"
mkdir -p "$CUSTOM_STUBS"
cat > "$CUSTOM_STUBS/claude" <<'STUB'
#!/bin/sh
[ -n "$STUB_LOG" ] && printf 'claude %s\n' "$*" >> "$STUB_LOG"
case "$1" in
  --version)
    echo "1.0.0-stub"; exit 0 ;;
  *)
    # check for --model <name> in args
    MODEL=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "--model" ]; then
        shift; MODEL="$1"
      fi
      shift
    done
    if echo "$MODEL" | grep -qi "opus"; then
      echo "You've hit your 5-hour limit. Resets at 11:59pm." >&2
      exit 1
    fi
    echo "stub-claude-sonnet-response: ok"
    exit 0
    ;;
esac
STUB
chmod +x "$CUSTOM_STUBS/claude"

# Put custom stub FIRST so it shadows the shared stub
export PATH="$CUSTOM_STUBS:$STUBS_DIR:$PATH"

"$CLAWSUB" init --chain "claude:opus,claude:sonnet" 2>&1
> "$STUB_LOG"

OUT=$("$CLAWSUB" run "hello scenario 11a" 2>&1) \
  || fail "11a: run exited non-zero: $OUT"
echo "$OUT" | grep -qF "stub-claude-sonnet-response: ok" \
  && pass "11a: output from claude:sonnet (failover within same provider confirmed)" \
  || fail "11a: unexpected output: $OUT"

CALL_COUNT=$(grep -c "^claude " "$STUB_LOG" 2>/dev/null || echo 0)
[ "$CALL_COUNT" -ge 2 ] \
  && pass "11a: claude invoked at least twice (once per model entry)" \
  || fail "11a: expected >=2 claude invocations, got $CALL_COUNT"

# agy and codex must not be invoked
grep -q "^agy " "$STUB_LOG" 2>/dev/null \
  && fail "11a: agy was unexpectedly invoked" \
  || pass "11a: agy was NOT invoked"
grep -q "^codex " "$STUB_LOG" 2>/dev/null \
  && fail "11a: codex was unexpectedly invoked" \
  || pass "11a: codex was NOT invoked"

# Restore PATH to shared stubs only
export PATH="$STUBS_DIR:$(echo "$PATH" | sed "s|$CUSTOM_STUBS:||")"

# ── 11b: failover-off with two providers ─────────────────────────────────────
SCENARIO_HOME="$WORK/s11b"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
unset STUB_CODEX_MODE STUB_AGY_MODE

"$CLAWSUB" init --chain "claude,codex" --no-failover 2>&1
> "$STUB_LOG"

OUT=$("$CLAWSUB" run "hello scenario 11b" 2>&1) \
  && fail "11b: run should have failed (failover disabled) but exited 0" \
  || pass "11b: run failed as expected (failover disabled)"

grep -q "^claude " "$STUB_LOG" \
  && pass "11b: claude was invoked" \
  || fail "11b: claude was NOT invoked"

grep -q "^codex " "$STUB_LOG" 2>/dev/null \
  && fail "11b: codex was unexpectedly invoked (failover=false should stop after claude)" \
  || pass "11b: codex was NOT invoked (failover=false confirmed)"

# ── 11c: optional provider absent from PATH is skipped (KNOWN_BLOCKER=CS-25) ─
SCENARIO_HOME="$WORK/s11c"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
export STUB_AGY_MODE=success
unset STUB_CODEX_MODE

# Build a PATH that has claude and agy but NOT codex
NO_CODEX_DIR="$SCENARIO_HOME/no-codex-stubs"
mkdir -p "$NO_CODEX_DIR"
cp "$STUBS_DIR/claude" "$STUBS_DIR/agy" "$STUBS_DIR/openclaw" "$NO_CODEX_DIR/"
export PATH="$NO_CODEX_DIR:$(echo "$PATH" | sed "s|$STUBS_DIR:||")"

"$CLAWSUB" init --chain "claude,codex?,agy" 2>&1

> "$STUB_LOG"
OUT=$("$CLAWSUB" run "hello scenario 11c" 2>&1)
EXIT_CODE=$?

# Restore PATH
export PATH="$STUBS_DIR:$(echo "$PATH" | sed "s|$NO_CODEX_DIR:||")"

if [ "$EXIT_CODE" -ne 0 ]; then
  blocked_fail "11c: run failed (exit $EXIT_CODE) — optional skipping not yet implemented; output: $OUT"
fi

echo "$OUT" | grep -qF "stub-agy-response: ok" \
  || blocked_fail "11c: agy was not invoked — optional codex skipping not yet working; output: $OUT"

grep -q "^codex " "$STUB_LOG" 2>/dev/null \
  && fail "11c: codex was invoked even though it is optional and not in PATH" \
  || pass "11c: codex was NOT invoked (optional + absent from PATH)"

pass "11c: optional provider skipped, agy invoked as next in chain"
# If we reach here, the feature works — exits 0 (unexpected pass → remove KNOWN_BLOCKER)
