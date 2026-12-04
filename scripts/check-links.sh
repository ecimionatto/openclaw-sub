#!/usr/bin/env bash
# Validates internal links in the generated _site HTML against the site's base path.
# Usage: check-links.sh [site_dir] [base_path] [site_url]
#   site_dir  — path to the Jekyll output directory (default: <repo_root>/_site)
#   base_path — URL prefix for the site (default: read from site/_config.yml, fallback /openclaw-sub)
#   site_url  — absolute origin of the site, e.g. https://example.github.io (default: from _config.yml)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

SITE_DIR="${1:-"$REPO_ROOT/_site"}"

if [[ ! -d "$SITE_DIR" ]]; then
  echo "ERROR: site directory not found: $SITE_DIR"
  exit 1
fi

CONFIG="$REPO_ROOT/site/_config.yml"
BASE_PATH=""
SITE_URL=""

if [[ -z "${2:-}" ]]; then
  if [[ -f "$CONFIG" ]]; then
    BASE_PATH="$(grep '^baseurl:' "$CONFIG" | sed 's/baseurl:[[:space:]]*//' | tr -d '"'"'")"
    SITE_URL="$(grep '^url:' "$CONFIG" | sed 's/url:[[:space:]]*//' | tr -d '"'"'")"
  fi
  BASE_PATH="${BASE_PATH:-/openclaw-sub}"
else
  BASE_PATH="$2"
fi

SITE_URL="${3:-$SITE_URL}"

FAIL=0
FILE_COUNT=0

extract_hrefs() {
  { grep -oP 'href="\K[^"]+' "$1"
    grep -oP "href='\K[^']+" "$1"
    grep -oP 'href=(?!["\x27])\K[^\s>]+' "$1"
  } 2>/dev/null || true
}

normalize_path() {
  local path="$1"
  local trailing=""
  [[ "$path" == */ ]] && trailing="/"
  local -a stack=()
  local part
  IFS='/' read -ra parts <<< "$path"
  for part in "${parts[@]}"; do
    [[ -z "$part" || "$part" == "." ]] && continue
    if [[ "$part" == ".." ]]; then
      [[ ${#stack[@]} -gt 0 ]] && unset 'stack[-1]'
    else
      stack+=("$part")
    fi
  done
  local result=""
  for part in "${stack[@]+"${stack[@]}"}"; do
    result="${result}/${part}"
  done
  echo "${result:-/}${trailing}"
}

while IFS= read -r -d '' file; do
  FILE_COUNT=$((FILE_COUNT + 1))
  rel="${file#"$SITE_DIR"/}"

  rel_dir="$(dirname "$rel")"
  if [[ "$rel_dir" == "." ]]; then
    page_dir="$BASE_PATH"
  else
    page_dir="${BASE_PATH}/${rel_dir}"
  fi

  while IFS= read -r href; do
    [[ -z "$href" ]] && continue
    [[ "$href" =~ ^mailto: ]]     && continue
    [[ "$href" =~ ^javascript: ]] && continue
    [[ "$href" =~ ^data: ]]       && continue

    # Same-site absolute URL: strip origin to get path
    if [[ "$href" =~ ^https?:// ]]; then
      if [[ -n "$SITE_URL" && "$href" == "${SITE_URL}"* ]]; then
        href="${href#"$SITE_URL"}"
      else
        continue
      fi
    # Protocol-relative URL: strip host to get path
    elif [[ "$href" =~ ^// ]]; then
      if [[ -n "$SITE_URL" ]]; then
        SITE_HOST="${SITE_URL#*://}"
        if [[ "$href" == "//${SITE_HOST}"* ]]; then
          href="${href#"//${SITE_HOST}"}"
        else
          continue
        fi
      else
        continue
      fi
    # Relative link (no leading slash): resolve against page directory
    elif [[ "$href" != /* && "$href" != "#"* ]]; then
      href="$(normalize_path "${page_dir}/${href}")"
    fi

    # Pure fragment on same page
    if [[ "$href" == "#"* ]]; then
      anchor="${href#\#}"
      if ! grep -qF "id=\"${anchor}\"" "$file" && ! grep -qF "name=\"${anchor}\"" "$file"; then
        echo "BROKEN: $rel -> $href (anchor not found in file)"
        FAIL=1
      fi
      continue
    fi

    # Root-relative link missing base path prefix
    if [[ "$href" == /* && "$href" != "$BASE_PATH"* && "$href" != "$BASE_PATH" ]]; then
      echo "BROKEN: $rel -> $href (root-relative link missing base path prefix ${BASE_PATH})"
      FAIL=1
      continue
    fi

    [[ "$href" == "$BASE_PATH"* ]] || continue

    path="${href#"$BASE_PATH"}"
    fragment=""
    if [[ "$path" == *#* ]]; then
      fragment="${path#*#}"
      path="${path%%#*}"
    fi
    if [[ "$path" == *\?* ]]; then
      path="${path%%\?*}"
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
      if ! grep -qF "id=\"${fragment}\"" "$resolved" && ! grep -qF "name=\"${fragment}\"" "$resolved"; then
        echo "BROKEN: $rel -> $href (anchor #${fragment} not found)"
        FAIL=1
      fi
    fi

  done < <(extract_hrefs "$file")
done < <(find "$SITE_DIR" -name '*.html' -print0 2>/dev/null)

if [[ $FILE_COUNT -eq 0 ]]; then
  echo "ERROR: no HTML files found in $SITE_DIR"
  exit 1
fi

[[ $FAIL -eq 0 ]] || exit 1
echo "All internal HTML links OK"
