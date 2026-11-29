#!/usr/bin/env bash
# Scenario 11: Chain variants
#   11a – same provider twice with two models (quota on :opus → failover to :sonnet)
#   11b – failover-off: second provider is never invoked after first exhausts
#   11c – optional provider skipped when detectBinary returns not-installed
set -euo pipefail

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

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

CALL_COUNT=$(grep "^claude " "$STUB_LOG" 2>/dev/null | grep -cv -- "--version" || echo 0)
[ "$CALL_COUNT" -ge 2 ] \
  && pass "11a: claude invoked at least twice for runs (once per model entry)" \
  || fail "11a: expected >=2 run invocations, got $CALL_COUNT"

OPUS_LINE=$(grep -n "^claude " "$STUB_LOG" 2>/dev/null | grep -v -- "--version" | grep " opus" | head -1 | cut -d: -f1 || true)
SONNET_LINE=$(grep -n "^claude " "$STUB_LOG" 2>/dev/null | grep -v -- "--version" | grep " sonnet" | head -1 | cut -d: -f1 || true)
{ [ -n "$OPUS_LINE" ] && [ -n "$SONNET_LINE" ] && [ "$OPUS_LINE" -lt "$SONNET_LINE" ]; } \
  && pass "11a: --model opus attempted first, then --model sonnet (failover order confirmed)" \
  || fail "11a: expected opus run before sonnet; stub log: $(cat "$STUB_LOG" 2>/dev/null)"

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

# ── 11c: optional provider skipped when detectBinary returns not-installed ────
SCENARIO_HOME="$WORK/s11c"
mkdir -p "$SCENARIO_HOME"
export CLAWSUB_HOME="$SCENARIO_HOME"
export STUB_LOG="$SCENARIO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota
export STUB_AGY_MODE=success
unset STUB_CODEX_MODE

# Put a "broken" codex shim first in PATH: exits 127, no stdout → detectBinary returns installed:false.
# This reliably simulates an absent optional provider regardless of what is on the system PATH.
NO_CODEX_DIR="$SCENARIO_HOME/no-codex-stubs"
mkdir -p "$NO_CODEX_DIR"
cp "$STUBS_DIR/claude" "$STUBS_DIR/agy" "$STUBS_DIR/openclaw" "$NO_CODEX_DIR/"
cat > "$NO_CODEX_DIR/codex" <<'STUB'
#!/bin/sh
[ -n "$STUB_LOG" ] && printf 'codex %s\n' "$*" >> "$STUB_LOG"
exit 127
STUB
chmod +x "$NO_CODEX_DIR/codex"
export PATH="$NO_CODEX_DIR:$PATH"

"$CLAWSUB" init --chain "claude,codex?,agy" 2>&1

> "$STUB_LOG"
OUT=$("$CLAWSUB" run "hello scenario 11c" 2>&1) \
  || fail "11c: run exited non-zero; output: $OUT"

# Restore PATH
export PATH="${PATH#"$NO_CODEX_DIR:"}"

echo "$OUT" | grep -qF "stub-agy-response: ok" \
  || fail "11c: agy was not invoked — optional codex skipping broken; output: $OUT"

if grep "^codex " "$STUB_LOG" 2>/dev/null | grep -qv -- "--version"; then
  fail "11c: codex was invoked for a non-detection call (optional skipping broken)"
else
  pass "11c: codex was NOT invoked for a run (optional + not-installed confirmed)"
fi

pass "11c: optional provider skipped, agy invoked as next in chain"
