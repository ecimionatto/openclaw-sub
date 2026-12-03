#!/usr/bin/env bash
# CI gate: fail if npm publish --dry-run reports any bin/field validation warnings.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$REPO_ROOT"

echo "==> check-pack: running npm publish --dry-run to validate bin entries..."
NPM_STATUS=0
OUTPUT=$(npm publish --dry-run 2>&1) || NPM_STATUS=$?
echo "$OUTPUT"

if grep -qE "was invalid and removed|auto-corrected" <<< "$OUTPUT"; then
  echo ""
  echo "FAIL: npm publish --dry-run reported bin/field validation warnings." >&2
  exit 1
fi

if [ $NPM_STATUS -ne 0 ]; then
  echo ""
  echo "FAIL: npm publish --dry-run exited with status $NPM_STATUS." >&2
  exit $NPM_STATUS
fi

echo ""
echo "PASS: no bin/field warnings from npm publish --dry-run"
