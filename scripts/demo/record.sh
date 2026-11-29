#!/usr/bin/env bash
# Demo: Claude Pro hits 5-hour limit -> Codex continues mid-task with baton context.
# Runs entirely with stub CLIs (test/e2e/stubs) — no real provider calls.
# Output: docs/demo/cs-33-failover.cast (+ .gif if agg is available)
#
# Env overrides (all optional):
#   CLAWSUB      path to clawsub binary (default: $REPO_ROOT/bin/clawsub.mjs)
#   DEMO_DIR     output directory      (default: <repo>/docs/demo)
#   DEMO_SPEED   sleep between steps   (default: 3s for recording, 0 in tests)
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
export DEMO_SPEED="${DEMO_SPEED:-3}"
export PATH="$STUBS_DIR:$PATH"

# ── demo script (written to file so asciinema can exec it cleanly) ───────────
DEMO_SCRIPT="$DEMO_HOME/run-demo.sh"
cat > "$DEMO_SCRIPT" << 'INNER'
#!/usr/bin/env bash
set -euo pipefail
_p() { sleep "${DEMO_SPEED:-3}"; }
_t() { printf '\n$ %s\n' "$*"; }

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

# Step 4: next run — Claude hits quota; clawsub fails over to Codex with baton context
_t "clawsub run --session cs33-demo \"summarise recent commits and open a draft PR\""
STUB_CLAUDE_MODE=quota "$CLAWSUB_BIN" run --session cs33-demo \
  "summarise recent commits and open a draft PR" 2>&1
RC=$?
_p

if [ $RC -ne 0 ]; then
  echo "" >&2
  echo "ERROR: clawsub run exited $RC — failover to Codex did not succeed" >&2
  exit $RC
fi

# Step 5: verify STUB_LOG shows both providers were actually invoked
if [ -f "${STUB_LOG:-}" ]; then
  if ! grep -q '^claude ' "$STUB_LOG"; then
    echo "ERROR: Claude stub was never invoked (expected quota hit)" >&2
    exit 1
  fi
  if ! grep -q '^codex ' "$STUB_LOG"; then
    echo "ERROR: Codex stub was never invoked (expected failover)" >&2
    exit 1
  fi
fi

echo ""
echo "✓ Failover confirmed: Claude quota hit → Codex continued with baton context."
INNER
chmod +x "$DEMO_SCRIPT"

# ── record or run ─────────────────────────────────────────────────────────────
if [ "${NO_RECORD:-0}" = "1" ] || ! command -v asciinema >/dev/null 2>&1; then
  [ "${NO_RECORD:-0}" != "1" ] && echo "==> asciinema not found — running demo live (no recording)"
  bash "$DEMO_SCRIPT"
  INNER_RC=$?
  if [ $INNER_RC -ne 0 ]; then
    echo "ERROR: demo script exited $INNER_RC" >&2
    exit $INNER_RC
  fi
  echo ""
  echo "To record: install asciinema ( https://asciinema.org ) and re-run this script."
else
  echo "==> Recording with asciinema -> $CAST_FILE"
  asciinema rec --overwrite --cols 100 --rows 30 \
    -c "bash '$DEMO_SCRIPT'" "$CAST_FILE"
  RECORD_RC=$?
  if [ $RECORD_RC -ne 0 ]; then
    echo "ERROR: asciinema exited $RECORD_RC; cast may be incomplete" >&2
    exit $RECORD_RC
  fi
  echo "==> Cast saved: $CAST_FILE"

  if command -v agg >/dev/null 2>&1; then
    GIF_FILE="${CAST_FILE%.cast}.gif"
    agg "$CAST_FILE" "$GIF_FILE" && echo "==> GIF saved: $GIF_FILE" || echo "==> agg failed; GIF not generated"
  fi
fi

echo ""
echo "==> Demo complete."
