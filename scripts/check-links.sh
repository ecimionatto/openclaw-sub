#!/usr/bin/env bash
# Checks that all relative .md links within site/ resolve to real files.
set -euo pipefail

SITE_DIR="$(cd "$(dirname "$0")/../site" && pwd)"
FAIL=0

while IFS= read -r -d '' file; do
  rel="${file#"$SITE_DIR"/}"
  dir="$(dirname "$file")"

  while IFS= read -r link; do
    [[ "$link" =~ ^https?:// ]] && continue
    [[ "$link" =~ ^mailto: ]]   && continue
    [[ "$link" =~ ^#  ]]        && continue
    [[ -z "$link" ]]             && continue
    [[ ! "$link" =~ \.md ]]     && continue

    target="${link%%#*}"
    if [[ "$target" =~ ^/ ]]; then
      resolved="$SITE_DIR${target}"
    else
      resolved="$dir/$target"
    fi

    if [[ ! -f "$resolved" ]]; then
      echo "BROKEN: $rel -> $link"
      FAIL=1
    fi
  done < <(grep -oP '\[[^\]]*\]\(\K[^)]+' "$file" || true)
done < <(find "$SITE_DIR" -name '*.md' -print0)

[[ $FAIL -eq 0 ]] || exit 1
echo "All internal .md links OK"
