#!/usr/bin/env bash
set -e
VERSION="$1"
if NPM_VIEW_OUT=$(npm view openclaw-sub dist-tags.latest 2>&1); then
  CURRENT_LATEST="$NPM_VIEW_OUT"
elif echo "$NPM_VIEW_OUT" | grep -qE 'E404|not in the npm registry'; then
  CURRENT_LATEST="0.0.0"
else
  echo "::error::npm registry lookup failed: $NPM_VIEW_OUT"
  exit 1
fi
SHOULD_PROMOTE=$(node -e "
  const v = s => s.replace(/^v/,'').split('.').map(Number);
  const a = v('$CURRENT_LATEST');
  const b = v('$VERSION');
  const cmp = a[0]!==b[0] ? a[0]-b[0] : a[1]!==b[1] ? a[1]-b[1] : a[2]-b[2];
  process.stdout.write(cmp < 0 ? 'yes' : 'no');
")
if [ "$SHOULD_PROMOTE" = "yes" ]; then
  if DIST_TAG_OUT=$(unset NODE_AUTH_TOKEN NPM_CONFIG_USERCONFIG npm_config_userconfig; npm dist-tag add "openclaw-sub@$VERSION" latest 2>&1); then
    echo "Promoted openclaw-sub@$VERSION to latest via OIDC"
  elif echo "$DIST_TAG_OUT" | grep -qE 'ENEEDAUTH|code E401|code E403'; then
    echo "$DIST_TAG_OUT"
    if [ -n "$NODE_AUTH_TOKEN" ]; then
      TMPRC=$(mktemp)
      trap 'rm -f "$TMPRC"' EXIT
      printf '//registry.npmjs.org/:_authToken=%s\n' "$NODE_AUTH_TOKEN" > "$TMPRC"
      npm dist-tag add "openclaw-sub@$VERSION" latest --userconfig "$TMPRC"
      rm -f "$TMPRC"
      echo "Promoted openclaw-sub@$VERSION to latest via NPM_TOKEN"
    else
      echo "::notice::Neither OIDC nor NPM_TOKEN available — skipping dist-tag"
    fi
  else
    echo "::error::npm dist-tag failed:"
    echo "$DIST_TAG_OUT"
    exit 1
  fi
else
  echo "::notice::Skipping promotion: latest ($CURRENT_LATEST) is already >= $VERSION"
fi
