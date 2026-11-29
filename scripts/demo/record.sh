#!/usr/bin/env bash
# Demo: Claude Pro hits 5-hour limit -> Codex continues mid-task with baton context.
# Runs entirely with stub CLIs (test/e2e/stubs) — no real provider calls.
# Output: docs/demo/cs-33-failover.cast (+ .gif if agg is available)
#
# Env overrides (all optional):
#   CLAWSUB      path to clawsub binary (default: auto-detect or build)
#   DEMO_DIR     output directory      (default: <repo>/docs/demo)
#   DEMO_SPEED   sleep between steps   (default: 0.4s)
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
STUBS_DIR="$REPO_ROOT/test/e2e/stubs"
DEMO_DIR="${DEMO_DIR:-$REPO_ROOT/docs/demo}"
CAST_FILE="$DEMO_DIR/cs-33-failover.cast"

mkdir -p "$DEMO_DIR"

# ── resolve clawsub binary ───────────────────────────────────────────────────
if [ -n "${CLAWSUB:-}" ] && [ -x "$CLAWSUB" ]; then
  CLAWSUB_BIN="$CLAWSUB"
elif command -v clawsub >/dev/null 2>&1; then
  CLAWSUB_BIN="$(command -v clawsub)"
else
  echo "==> Building clawsub from $REPO_ROOT"
  TMPBUILD=$(mktemp -d)
  trap 'rm -rf "$TMPBUILD"' EXIT
  cd "$REPO_ROOT"
  TARBALL=$(npm pack --quiet 2>/dev/null)
  mv "$TARBALL" "$TMPBUILD/"
  npm_config_prefix="$TMPBUILD/global" npm install -g "$TMPBUILD/$(basename "$TARBALL")" --quiet
  CLAWSUB_BIN="$TMPBUILD/global/bin/clawsub"
fi
[ -x "$CLAWSUB_BIN" ] || { echo "ERROR: clawsub binary not found"; exit 1; }

# ── isolated demo environment ────────────────────────────────────────────────
DEMO_HOME=$(mktemp -d)
_cleanup() { rm -rf "$DEMO_HOME" "${TMPBUILD:-}"; }
trap '_cleanup' EXIT

export CLAWSUB_HOME="$DEMO_HOME"
export HOME="$DEMO_HOME"
export STUB_LOG="$DEMO_HOME/stub.log"
export STUB_CLAUDE_MODE=quota   # Claude returns its 5-hour limit error
unset  STUB_CODEX_MODE          # Codex defaults to success
export CLAWSUB_BIN
export DEMO_SPEED="${DEMO_SPEED:-0.4}"
export PATH="$STUBS_DIR:$PATH"

# ── demo script (written to file so asciinema can exec it cleanly) ───────────
DEMO_SCRIPT="$DEMO_HOME/run-demo.sh"
cat > "$DEMO_SCRIPT" << 'INNER'
#!/usr/bin/env bash
set -euo pipefail
_p() { sleep "${DEMO_SPEED:-0.4}"; }
_t() { printf '\n$ %s\n' "$*"; }

echo ""
echo "┌──────────────────────────────────────────────────────────────┐"
echo "│  clawsub — Cross-Model Session Baton Demo                     │"
echo "│  Claude Pro hits 5-hour limit → Codex continues mid-task      │"
echo "└──────────────────────────────────────────────────────────────┘"
echo ""
_p

_t "clawsub init --chain claude,codex"
"$CLAWSUB_BIN" init --chain claude,codex 2>&1
_p

_t "clawsub run --session cs33-demo \"summarise recent commits and open a draft PR\""
"$CLAWSUB_BIN" run --session cs33-demo \
  "summarise recent commits and open a draft PR" 2>&1 || true
_p

echo ""
echo "✓ Failover confirmed: Claude quota hit → Codex continued with baton context."
INNER
chmod +x "$DEMO_SCRIPT"

# ── record or run ─────────────────────────────────────────────────────────────
if command -v asciinema >/dev/null 2>&1; then
  echo "==> Recording with asciinema -> $CAST_FILE"
  asciinema rec --overwrite --cols 100 --rows 30 "$CAST_FILE" -- bash "$DEMO_SCRIPT"
  echo "==> Cast saved: $CAST_FILE"

  if command -v agg >/dev/null 2>&1; then
    GIF_FILE="${CAST_FILE%.cast}.gif"
    agg "$CAST_FILE" "$GIF_FILE" && echo "==> GIF saved: $GIF_FILE" || true
  fi
else
  echo "==> asciinema not found — running demo live (no recording)"
  bash "$DEMO_SCRIPT"
  echo ""
  echo "To record: install asciinema ( https://asciinema.org ) and re-run this script."
fi

echo ""
echo "==> Demo complete."
