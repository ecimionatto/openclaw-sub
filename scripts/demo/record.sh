#!/usr/bin/env bash
# Demo: Claude Pro hits 5-hour limit -> Codex continues mid-task with baton context.
# Runs entirely with stub CLIs (test/e2e/stubs) — no real provider calls.
# Output: docs/demo/cs-33-failover.cast (+ .gif if agg is available)
#
# Env overrides (all optional):
#   CLAWSUB      path to clawsub binary (default: $REPO_ROOT/bin/clawsub.mjs)
#   DEMO_DIR     output directory      (default: <repo>/docs/demo)
#   DEMO_SPEED   sleep between steps   (default: 5s for recording, 0 in tests)
#   STUB_LOG     path for stub invocation log (default: $DEMO_HOME/stub.log)
#   NO_RECORD    set to 1 to skip asciinema, run live
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
STUBS_DIR="$REPO_ROOT/test/e2e/stubs"
DEMO_DIR="${DEMO_DIR:-$REPO_ROOT/docs/demo}"
CAST_FILE="$DEMO_DIR/cs-33-failover.cast"

mkdir -p "$DEMO_DIR"

# Default to repo checkout for reproducibility — never a globally installed binary.
CLAWSUB_BIN="${CLAWSUB:-$REPO_ROOT/bin/clawsub.mjs}"
[ -x "$CLAWSUB_BIN" ] || { echo "ERROR: clawsub binary not found at $CLAWSUB_BIN"; exit 1; }

# ── isolated demo environment ────────────────────────────────────────────────
DEMO_HOME=$(mktemp -d)
_cleanup() { rm -rf "$DEMO_HOME"; }
trap '_cleanup' EXIT

export CLAWSUB_HOME="$DEMO_HOME"
export HOME="$DEMO_HOME"
# Respect a caller-supplied STUB_LOG (lets tests read it after the script exits).
export STUB_LOG="${STUB_LOG:-$DEMO_HOME/stub.log}"
export CLAWSUB_BIN
export DEMO_SPEED="${DEMO_SPEED:-5}"
export PATH="$STUBS_DIR:$PATH"

# The inner script writes this only on success; outer script checks it after asciinema exits.
SUCCESS_FILE="$DEMO_HOME/demo.success"
export SUCCESS_FILE

# ── demo script (written to file so asciinema can exec it cleanly) ───────────
DEMO_SCRIPT="$DEMO_HOME/run-demo.sh"
cat > "$DEMO_SCRIPT" << 'INNER'
#!/usr/bin/env bash
set -euo pipefail
_p() { sleep "${DEMO_SPEED:-5}"; }
_t() { printf '\n$ %s\n' "$*"; }

# Reset log so only this run's invocations are verified — no stale lines.
: > "${STUB_LOG:?STUB_LOG must be set}"

echo ""
echo "┌──────────────────────────────────────────────────────────────┐"
echo "│  clawsub — Cross-Model Session Baton Demo                     │"
echo "│  Claude Pro hits 5-hour limit → Codex continues mid-task      │"
echo "└──────────────────────────────────────────────────────────────┘"
echo ""
_p

# Step 1: initialise the chain
_t "clawsub init --chain claude,codex"
"$CLAWSUB_BIN" init --chain claude,codex 2>&1
_p

# Step 2: seed a successful prior turn so Codex inherits real baton context
_t "clawsub run --session cs33-demo \"list open issues\""
STUB_CLAUDE_MODE=success "$CLAWSUB_BIN" run --session cs33-demo "list open issues" 2>&1
_p

# Step 3: show that the baton was saved from that turn
_t "clawsub baton --session cs33-demo"
"$CLAWSUB_BIN" baton --session cs33-demo 2>&1 || true
_p

# Capture log line count before the failover run; only this run's lines are verified below.
_failover_line=$(( $(wc -l < "${STUB_LOG}" 2>/dev/null || echo "0") + 1 ))
printf '%s\n' "$_failover_line" > "${STUB_LOG}.offset"

# Step 4: next run — Claude hits quota; clawsub fails over to Codex with baton context
_t "clawsub run --session cs33-demo \"summarise recent commits and open a draft PR\""
CLAWSUB_RUN_RC=0
STUB_CLAUDE_MODE=quota "$CLAWSUB_BIN" run --session cs33-demo \
  "summarise recent commits and open a draft PR" 2>&1 || CLAWSUB_RUN_RC=$?
_p

if [ "$CLAWSUB_RUN_RC" -ne 0 ]; then
  echo "" >&2
  echo "ERROR: clawsub run exited $CLAWSUB_RUN_RC — failover to Codex did not succeed" >&2
  exit "$CLAWSUB_RUN_RC"
fi

# Helper: emit only lines written during the failover run
_failover_seg() { tail -n +"$_failover_line" "${STUB_LOG}"; }

# Step 5: verify STUB_LOG shows both providers were actually invoked in the failover run
if ! _failover_seg | grep -q '^claude '; then
  echo "ERROR: Claude stub was never invoked in the failover run (expected quota hit)" >&2
  exit 1
fi
if ! _failover_seg | grep -q '^codex '; then
  echo "ERROR: Codex stub was never invoked in the failover run (expected failover)" >&2
  exit 1
fi

# Step 6: verify baton context from the prior turn reached Codex — extract the full
# multi-line Codex invocation block from the failover segment (from the first "^codex " line
# to end of segment) and check for the prior-turn response text.
_codex_block=$(_failover_seg | awk '/^codex /{found=1} found{print}')
if ! printf '%s\n' "$_codex_block" | grep -q "stub-claude-response"; then
  echo "ERROR: Codex was not passed baton context from the prior turn" >&2
  exit 1
fi

# Step 7: show the baton context Codex actually received (excerpt from the failover Codex invocation)
_t "# Baton context Codex received (prior-turn excerpt):"
printf '%s\n' "$_codex_block" | head -c 500 || true
echo ""
_p

echo ""
echo "✓ Failover confirmed: Claude quota hit → Codex continued with baton context."

# Mark success so the outer script knows asciinema's exit 0 is real, not a swallowed failure.
: > "${SUCCESS_FILE:?SUCCESS_FILE must be set}"
INNER
chmod +x "$DEMO_SCRIPT"

# ── detect asciinema version and choose the right terminal-size flags ─────────
_asciinema_size_flags() {
  local ver major
  ver=$(asciinema --version 2>&1 | grep -oE '[0-9]+\.[0-9]+' | head -1) || true
  major="${ver%%.*}"
  if [ "${major:-2}" -ge 3 ]; then
    echo "--window-size 100x30"
  else
    echo "--cols 100 --rows 30"
  fi
}

# ── record or run ─────────────────────────────────────────────────────────────
if [ "${NO_RECORD:-0}" = "1" ] || ! command -v asciinema >/dev/null 2>&1; then
  [ "${NO_RECORD:-0}" != "1" ] && echo "==> asciinema not found — running demo live (no recording)"
  INNER_RC=0
  bash "$DEMO_SCRIPT" || INNER_RC=$?
  if [ "$INNER_RC" -ne 0 ]; then
    echo "ERROR: demo script exited $INNER_RC" >&2
    exit "$INNER_RC"
  fi
  if [ ! -f "$SUCCESS_FILE" ]; then
    echo "ERROR: demo script exited 0 but success marker was not written" >&2
    exit 1
  fi
  echo ""
  echo "To record: install asciinema ( https://asciinema.org ) and re-run this script."
else
  CAST_TMP="$CAST_FILE.tmp"
  SIZE_FLAGS=$(_asciinema_size_flags)
  echo "==> Recording with asciinema -> $CAST_TMP"
  RECORD_RC=0
  # shellcheck disable=SC2086
  asciinema rec --overwrite $SIZE_FLAGS \
    -c "bash '$DEMO_SCRIPT'" "$CAST_TMP" || RECORD_RC=$?
  if [ "$RECORD_RC" -ne 0 ]; then
    echo "ERROR: asciinema exited $RECORD_RC; cast discarded" >&2
    rm -f "$CAST_TMP"
    exit "$RECORD_RC"
  fi
  if [ ! -f "$SUCCESS_FILE" ]; then
    echo "ERROR: asciinema exited 0 but inner demo script did not succeed; cast discarded" >&2
    rm -f "$CAST_TMP"
    exit 1
  fi
  mv "$CAST_TMP" "$CAST_FILE"
  echo "==> Cast saved: $CAST_FILE"

  if command -v agg >/dev/null 2>&1; then
    GIF_FILE="${CAST_FILE%.cast}.gif"
    GIF_RC=0
    agg "$CAST_FILE" "$GIF_FILE" || GIF_RC=$?
    if [ "$GIF_RC" -eq 0 ]; then
      echo "==> GIF saved: $GIF_FILE"
    else
      echo "==> agg failed; GIF not generated"
    fi
  fi
fi

echo ""
echo "==> Demo complete."
