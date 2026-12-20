#!/usr/bin/env bash
# Runs the packed clawsub tarball inside clean-room Docker containers to validate
# cross-distro npm install and bin invocation.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$REPO_ROOT"

echo "==> Packing tarball..."
TARBALL=$(npm pack --quiet 2>/dev/null)
[ -z "$TARBALL" ] || [ ! -f "$TARBALL" ] && { echo "ERROR: no tarball produced"; exit 1; }
echo "Tarball: $TARBALL"

ALL_IMAGES=(
  "node:22-bullseye"
  "node:22-bullseye-slim"
  "node:22-bookworm-slim"
  "node:22-alpine"
)

# When a single image is passed as $1, test only that image
if [ -n "${1:-}" ]; then
  IMAGES=("$1")
else
  IMAGES=("${ALL_IMAGES[@]}")
fi

PASS=0
FAIL=0

for IMAGE in "${IMAGES[@]}"; do
  echo ""
  echo "--- Testing in $IMAGE ---"

  if docker run --rm \
    -v "$REPO_ROOT/$TARBALL:/tmp/pkg.tgz:ro" \
    "$IMAGE" \
    sh -c '
      set -e
      npm install -g /tmp/pkg.tgz --prefer-offline
      clawsub help
      echo "PASS: bin/clawsub help ok"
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
