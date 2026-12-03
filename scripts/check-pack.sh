#!/usr/bin/env bash
# CI gate: fail if npm publish --dry-run reports any bin/field validation warnings.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$REPO_ROOT"

echo "==> check-pack: running npm publish --dry-run to validate bin entries..."
OUTPUT=$(npm publish --dry-run 2>&1) || true
echo "$OUTPUT"

if echo "$OUTPUT" | grep -qE "was invalid and removed|auto-corrected"; then
  echo ""
  echo "FAIL: npm publish --dry-run reported bin/field validation warnings." >&2
  exit 1
fi

echo ""
echo "PASS: no bin/field warnings from npm publish --dry-run"
