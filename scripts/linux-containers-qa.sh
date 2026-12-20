#!/usr/bin/env bash
# Runs the packed clawsub tarball inside clean-room Docker containers to validate
# cross-distro npm install and bin invocation.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$REPO_ROOT"

TARBALL=$(npm pack --dry-run --json 2>/dev/null | node -e "
  let d=''; process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d)[0].filename));
" 2>/dev/null || true)

echo "==> Packing tarball..."
npm pack --quiet
TARBALL=$(ls openclaw-sub-*.tgz 2>/dev/null | head -1)
[ -z "$TARBALL" ] && { echo "ERROR: no tarball produced"; exit 1; }
echo "Tarball: $TARBALL"

IMAGES=(
  "node:22-bookworm-slim"
  "node:22-alpine"
)

PASS=0
FAIL=0

for IMAGE in "${IMAGES[@]}"; do
  echo ""
  echo "--- Testing in $IMAGE ---"
  if docker run --rm \
    -v "$REPO_ROOT/$TARBALL:/tmp/pkg.tgz:ro" \
    -v "$REPO_ROOT/scripts/install-ubuntu.sh:/tmp/install-ubuntu.sh:ro" \
    "$IMAGE" \
    sh -c '
      set -e
      npm install -g /tmp/pkg.tgz --prefer-offline 2>&1 | tail -5
      clawsub help
      echo "PASS: clawsub help ok in '"$IMAGE"'"
    '; then
    PASS=$((PASS + 1))
    echo "PASS: $IMAGE"
  else
    FAIL=$((FAIL + 1))
    echo "FAIL: $IMAGE"
  fi
done

rm -f "$TARBALL"

echo ""
echo "==> linux-containers-qa: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ] || exit 1
echo "ALL CONTAINER CHECKS PASSED"
