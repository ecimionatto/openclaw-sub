#!/usr/bin/env bash
# Release gate for v1.0: runs all e2e scenarios and exits 1 if any KNOWN_BLOCKER
# or failure remains. The gate passes (exit 0) only when every scenario is clean.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
SCENARIOS_DIR="${SCENARIOS_DIR:-$REPO_ROOT/test/e2e/scenarios}"

echo "==> gate:v1 — running all scenarios against $REPO_ROOT"
echo ""

PASS_COUNT=0
FAIL_COUNT=0
BLOCKED_COUNT=0
UNEXPECTED_PASS=0

STUBS_DIR="$REPO_ROOT/test/e2e/stubs"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

if [ -n "${CLAWSUB:-}" ] && [ -x "$CLAWSUB" ]; then
  echo "==> Skipping pack+install: using pre-set CLAWSUB=$CLAWSUB"
else
  echo "==> Packing tarball from $REPO_ROOT"
  cd "$REPO_ROOT"
  TARBALL=$(npm pack --quiet 2>/dev/null)
  mv "$TARBALL" "$WORK/"
  TARBALL="$WORK/$(basename "$TARBALL")"

  echo "==> Installing tarball globally into $WORK/global"
  export npm_config_prefix="$WORK/global"
  npm install -g "$TARBALL" --quiet

  export CLAWSUB="$WORK/global/bin/clawsub"
  [ -x "$CLAWSUB" ] || { echo "FAIL: clawsub binary not found at $CLAWSUB"; exit 1; }
fi

export PATH="$STUBS_DIR:$PATH"
export STUBS_DIR
export WORK

mkdir -p "$WORK/home"
export HOME="$WORK/home"
export CLAWSUB_HOME="$WORK/home"

run_scenario() {
  local script="$1"
  local name
  name=$(basename "$script" .sh)

  echo ""
  echo "==> Scenario: $name"

  local blocker
  blocker=$(grep -m1 '^export KNOWN_BLOCKER=' "$script" | sed 's/^export KNOWN_BLOCKER=\([A-Z0-9-]*\).*/\1/' || true)

  local tmpout exit_code
  tmpout=$(mktemp)
  bash "$script" >"$tmpout" 2>&1 || exit_code=$?
  : "${exit_code:=0}"
  cat "$tmpout"
  rm -f "$tmpout"

  if [ -n "$blocker" ]; then
    if [ "$exit_code" -eq 0 ]; then
      echo "  ERROR: Blocked scenario ($blocker) unexpectedly passed — remove KNOWN_BLOCKER."
      UNEXPECTED_PASS=$((UNEXPECTED_PASS + 1))
    elif [ "$exit_code" -eq 42 ]; then
      echo "  BLOCKED ($blocker) — gate:v1 requires this to be resolved before v1.0 release"
      BLOCKED_COUNT=$((BLOCKED_COUNT + 1))
    else
      echo "  FAIL: Scenario $name failed before the blocked assertion (exit $exit_code)"
      FAIL_COUNT=$((FAIL_COUNT + 1))
    fi
  else
    if [ "$exit_code" -eq 0 ]; then
      echo "  Scenario $name: OK"
      PASS_COUNT=$((PASS_COUNT + 1))
    else
      echo "  Scenario $name: FAILED (exit $exit_code)"
      FAIL_COUNT=$((FAIL_COUNT + 1))
    fi
  fi
}

for s in "$SCENARIOS_DIR"/[0-9]*.sh; do
  run_scenario "$s"
done

echo ""
echo "=== gate:v1 summary ==="
echo "  PASS:    $PASS_COUNT"
echo "  FAIL:    $FAIL_COUNT"
echo "  BLOCKED: $BLOCKED_COUNT"
[ "$UNEXPECTED_PASS" -gt 0 ] && echo "  UNEXPECTED PASS: $UNEXPECTED_PASS"

if [ "$FAIL_COUNT" -gt 0 ] || [ "$UNEXPECTED_PASS" -gt 0 ] || [ "$BLOCKED_COUNT" -gt 0 ]; then
  echo ""
  [ "$BLOCKED_COUNT" -gt 0 ] && echo "gate:v1 BLOCKED — $BLOCKED_COUNT scenario(s) have open KNOWN_BLOCKER tickets."
  [ "$FAIL_COUNT" -gt 0 ] && echo "gate:v1 FAILED — $FAIL_COUNT scenario(s) failed."
  echo "v1.0 release is not ready. See docs/RELEASE-CHECKLIST.md."
  exit 1
fi

echo ""
echo "gate:v1 PASSED — all scenarios clean, v1.0 release gate is open."
