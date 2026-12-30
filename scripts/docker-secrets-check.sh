#!/usr/bin/env bash
# Verify no secrets are baked into the Docker image layer
set -euo pipefail

IMAGE="${1:-openclaw-sub-qa}"

ENV_OUTPUT=$(docker run --rm --entrypoint env "$IMAGE" 2>/dev/null)
if echo "$ENV_OUTPUT" | grep -qE '(ANTHROPIC|OPENAI|GEMINI)_API_KEY=.+'; then
  echo "FAIL: API keys found baked into image environment"
  exit 1
fi

SECRETS=$(docker run --rm --entrypoint sh "$IMAGE" -c '
  found=0
  for f in ~/.config/anthropic ~/.config/openai ~/.aws ~/.ssh /root/.config; do
    [ -d "$f" ] && echo "found: $f" && found=1
  done
  exit $found
' 2>/dev/null) || {
  echo "FAIL: Sensitive credential directories found in image: $SECRETS"
  exit 1
}

echo "OK: No baked secrets found in $IMAGE"
