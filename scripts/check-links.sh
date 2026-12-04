#!/usr/bin/env bash
# Validates internal links in the generated _site HTML against the site's base path.
# Usage: check-links.sh [site_dir] [base_path]
#   site_dir  — path to the Jekyll output directory (default: <repo_root>/_site)
#   base_path — URL prefix for the site (default: read from site/_config.yml, fallback /openclaw-sub)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

SITE_DIR="${1:-"$REPO_ROOT/_site"}"

if [[ -z "${2:-}" ]]; then
  CONFIG="$REPO_ROOT/site/_config.yml"
  if [[ -f "$CONFIG" ]]; then
    BASE_PATH="$(grep '^baseurl:' "$CONFIG" | sed 's/baseurl:[[:space:]]*//' | tr -d '"'"'")"
  fi
  BASE_PATH="${BASE_PATH:-/openclaw-sub}"
else
  BASE_PATH="$2"
fi

FAIL=0

extract_hrefs() {
  grep -oP 'href="\K[^"]+' "$1" || true
}

while IFS= read -r -d '' file; do
  rel="${file#"$SITE_DIR"/}"

  while IFS= read -r href; do
    [[ "$href" =~ ^https?:// ]] && continue
    [[ "$href" =~ ^mailto: ]]   && continue
    [[ "$href" =~ ^// ]]        && continue
    [[ "$href" =~ ^javascript: ]] && continue
    [[ "$href" =~ ^data: ]]     && continue
    [[ -z "$href" ]]             && continue

    if [[ "$href" == "#"* ]]; then
      anchor="${href#\#}"
      if ! grep -q "id=\"${anchor}\"" "$file" && ! grep -q "name=\"${anchor}\"" "$file"; then
        echo "BROKEN: $rel -> $href (anchor not found in file)"
        FAIL=1
      fi
      continue
    fi

    [[ "$href" == "$BASE_PATH"* ]] || continue

    path="${href#"$BASE_PATH"}"
    fragment=""
    if [[ "$path" == *#* ]]; then
      fragment="${path#*#}"
      path="${path%%#*}"
    fi

    if [[ -z "$path" || "$path" == "/" ]]; then
      resolved="$SITE_DIR/index.html"
    elif [[ "$path" == */ ]]; then
      resolved="$SITE_DIR${path}index.html"
    elif [[ "$path" == *.* ]]; then
      resolved="$SITE_DIR${path}"
    else
      resolved="$SITE_DIR${path}.html"
      if [[ ! -f "$resolved" ]]; then
        resolved="$SITE_DIR${path}/index.html"
      fi
    fi

    if [[ ! -f "$resolved" ]]; then
      echo "BROKEN: $rel -> $href (file not found: $resolved)"
      FAIL=1
    elif [[ -n "$fragment" ]]; then
      if ! grep -q "id=\"${fragment}\"" "$resolved" && ! grep -q "name=\"${fragment}\"" "$resolved"; then
        echo "BROKEN: $rel -> $href (anchor #${fragment} not found)"
        FAIL=1
      fi
    fi

  done < <(extract_hrefs "$file")
done < <(find "$SITE_DIR" -name '*.html' -print0)

[[ $FAIL -eq 0 ]] || exit 1
echo "All internal HTML links OK"
