#!/usr/bin/env bash
set -e
VERSION="$1"
if npm view "openclaw-sub@$VERSION" version >/dev/null 2>&1; then
  echo "Version $VERSION already published — skipping"
else
  if PUBLISH_OUT=$(unset NODE_AUTH_TOKEN NPM_CONFIG_USERCONFIG npm_config_userconfig; npm publish --tag next --access public --provenance --loglevel verbose 2>&1); then
    echo "Published via OIDC trusted publisher"
    echo "$PUBLISH_OUT"
  elif echo "$PUBLISH_OUT" | grep -qE 'ENEEDAUTH|code E401|code E403|code E404'; then
    echo "$PUBLISH_OUT"
    if [ -n "$NODE_AUTH_TOKEN" ]; then
      TMPRC=$(mktemp)
      trap 'rm -f "$TMPRC"' EXIT
      printf '//registry.npmjs.org/:_authToken=%s\n' "$NODE_AUTH_TOKEN" > "$TMPRC"
      npm publish --tag next --access public --userconfig "$TMPRC" --loglevel verbose
      rm -f "$TMPRC"
    else
      echo "::notice::Neither OIDC trusted publisher nor NPM_TOKEN available — skipping npm publish"
    fi
  else
    echo "::error::npm publish failed:"
    echo "$PUBLISH_OUT"
    exit 1
  fi
fi
