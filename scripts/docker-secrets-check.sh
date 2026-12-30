#!/usr/bin/env bash
# Verify no secrets are baked into the Docker image layer
set -euo pipefail

IMAGE="${1:-openclaw-sub-qa}"

ENV_OUTPUT=$(docker run --rm --entrypoint env "$IMAGE" 2>/dev/null)
if echo "$ENV_OUTPUT" | grep -qE '(ANTHROPIC|OPENAI|GEMINI)_API_KEY=.+'; then
  echo "FAIL: API keys found baked into image environment"
  exit 1
fi

SECRETS=$(docker run --rm --user root --entrypoint sh "$IMAGE" -c '
  found=0
  for f in /home/node/.config/anthropic /home/node/.config/codex \
            /home/node/.config/openai /home/node/.claude \
            /app/.npmrc /app/.netrc /root/.config /root/.ssh; do
    if [ -e "$f" ] && [ "$(ls -A "$f" 2>/dev/null)" ]; then
      echo "found: $f"
      found=1
    fi
  done
  exit $found
' 2>/dev/null) || {
  echo "FAIL: Sensitive credential directories found in image: $SECRETS"
  exit 1
}

echo "OK: No baked secrets found in $IMAGE"
