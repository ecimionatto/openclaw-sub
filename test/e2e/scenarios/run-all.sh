#!/usr/bin/env bash
# Scenario harness: pack+install clawsub once, run all scenarios.
# KNOWN_BLOCKER support: scenarios that export KNOWN_BLOCKER=CS-xx print BLOCKED and exit 0;
# a blocked scenario that unexpectedly passes is a hard error.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/../../.." && pwd)}"
STUBS_DIR="$REPO_ROOT/test/e2e/stubs"
SCENARIOS_DIR="$REPO_ROOT/test/e2e/scenarios"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

pass() { echo "  PASS: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

echo "==> Packing tarball from $REPO_ROOT"
cd "$REPO_ROOT"
TARBALL=$(npm pack --quiet 2>/dev/null)
mv "$TARBALL" "$WORK/"
TARBALL="$WORK/$(basename "$TARBALL")"

echo "==> Installing tarball globally into $WORK/global"
export npm_config_prefix="$WORK/global"
npm install -g "$TARBALL" --quiet

export CLAWSUB="$WORK/global/bin/clawsub"
[ -x "$CLAWSUB" ] || fail "clawsub binary not found at $CLAWSUB"

export PATH="$STUBS_DIR:$PATH"
export STUBS_DIR
export WORK

mkdir -p "$WORK/home"

PASS_COUNT=0
FAIL_COUNT=0
BLOCKED_COUNT=0
UNEXPECTED_PASS=0

run_scenario() {
  local script="$1"
  local name
  name=$(basename "$script" .sh)

  echo ""
  echo "==> Scenario: $name"

  # Only match lines that start with `export KNOWN_BLOCKER=` (not comments)
  local blocker
  blocker=$(grep -m1 '^export KNOWN_BLOCKER=' "$script" | sed 's/^export KNOWN_BLOCKER=\([A-Z0-9-]*\).*/\1/' || true)

  local tmpout
  tmpout=$(mktemp)

  if bash "$script" >"$tmpout" 2>&1; then
    local exit_ok=0
  else
    local exit_ok=$?
  fi

  cat "$tmpout"
  rm -f "$tmpout"

  if [ -n "$blocker" ]; then
    if [ "$exit_ok" -eq 0 ]; then
      echo "  ERROR: Blocked scenario ($blocker) unexpectedly passed — the feature may be implemented; remove KNOWN_BLOCKER."
      UNEXPECTED_PASS=$((UNEXPECTED_PASS + 1))
    elif [ "$exit_ok" -eq 42 ]; then
      echo "  BLOCKED ($blocker): blocked assertion confirmed"
      BLOCKED_COUNT=$((BLOCKED_COUNT + 1))
    else
      echo "  FAIL: Scenario $name failed before the blocked assertion (exit $exit_ok) — fix setup or earlier assertions"
      FAIL_COUNT=$((FAIL_COUNT + 1))
    fi
  else
    if [ "$exit_ok" -eq 0 ]; then
      echo "  Scenario $name: OK"
      PASS_COUNT=$((PASS_COUNT + 1))
    else
      echo "  Scenario $name: FAILED (exit $exit_ok)"
      FAIL_COUNT=$((FAIL_COUNT + 1))
    fi
  fi
}

for s in "$SCENARIOS_DIR"/[0-9]*.sh; do
  run_scenario "$s"
done

echo ""
echo "=== Scenario summary ==="
echo "  PASS:     $PASS_COUNT"
echo "  FAIL:     $FAIL_COUNT"
echo "  BLOCKED:  $BLOCKED_COUNT"
[ "$UNEXPECTED_PASS" -gt 0 ] && echo "  UNEXPECTED PASS: $UNEXPECTED_PASS"

if [ "$FAIL_COUNT" -gt 0 ] || [ "$UNEXPECTED_PASS" -gt 0 ]; then
  echo "RESULT: FAILED"
  exit 1
fi
echo "RESULT: OK"
