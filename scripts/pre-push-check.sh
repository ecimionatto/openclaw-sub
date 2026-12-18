#!/usr/bin/env bash
# In-session pre-push self-check for loop-pack workers.
# Checks diff vs allowed file patterns, warns/merges stale origin/main, then runs tests.
#
# Usage: bash scripts/pre-push-check.sh [OPTIONS]
#
# Options:
#   --allowed <pattern,...>   Comma-separated path prefixes the task is allowed to touch.
#                             Files outside these prefixes trigger a WARN and exit 1.
#   --test-cmd <cmd>          Test command to run (default: node --test test/*.test.mjs)
#   --auto-merge              Auto-merge origin/<base-branch> when branch base is stale.
#   --repo-root <path>        Git repo root (default: script's parent directory).
#   --remote <name>           Remote name (default: origin).
#   --base-branch <name>      Base branch to compare against (default: main).
#   --offline                 Skip fetch; use cached remote-tracking ref if available.
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
ALLOWED_PATTERNS="${ALLOWED_PATTERNS:-}"
TEST_CMD="${TEST_CMD:-node --test test/*.test.mjs}"
AUTO_MERGE="${AUTO_MERGE:-false}"
REMOTE="${REMOTE:-origin}"
BASE_BRANCH="${BASE_BRANCH:-main}"
OFFLINE="${OFFLINE:-false}"
ALLOWED_PATTERNS_EXPLICIT=false
EXIT_CODE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --allowed)     ALLOWED_PATTERNS="$2"; ALLOWED_PATTERNS_EXPLICIT=true; shift 2 ;;
    --test-cmd)    TEST_CMD="$2";         shift 2 ;;
    --auto-merge)  AUTO_MERGE=true;       shift ;;
    --repo-root)   REPO_ROOT="$2";        shift 2 ;;
    --remote)      REMOTE="$2";           shift 2 ;;
    --base-branch) BASE_BRANCH="$2";      shift 2 ;;
    --offline)     OFFLINE=true;          shift ;;
    *) echo "ERROR: unknown argument: $1" >&2; exit 1 ;;
  esac
done

cd "$REPO_ROOT"

echo "==> pre-push-check: repo=$REPO_ROOT remote=$REMOTE base=$BASE_BRANCH"

# Validate allowed patterns upfront: reject explicitly empty --allowed and empty/whitespace entries.
if [ "$ALLOWED_PATTERNS_EXPLICIT" = "true" ]; then
  if [ -z "$ALLOWED_PATTERNS" ]; then
    echo "FAIL: --allowed requires a non-empty value; pass --allowed '<prefix,...>' or omit the flag" >&2
    exit 1
  fi
  # Catch leading, trailing, or consecutive commas (Bash read -ra silently drops trailing empty fields)
  if [[ "$ALLOWED_PATTERNS" =~ (^,|,,|,$) ]]; then
    echo "FAIL: empty or whitespace-only entry in --allowed patterns: '$ALLOWED_PATTERNS'" >&2
    exit 1
  fi
  IFS=',' read -ra _VALIDATE_PATS <<< "$ALLOWED_PATTERNS"
  for _pat in "${_VALIDATE_PATS[@]}"; do
    _pat="${_pat#"${_pat%%[! ]*}"}"
    _pat="${_pat%"${_pat##*[! ]}"}"
    if [ -z "$_pat" ]; then
      echo "FAIL: empty or whitespace-only entry in --allowed patterns: '$ALLOWED_PATTERNS'" >&2
      exit 1
    fi
  done
fi

REMOTE_REACHABLE=false
if [ "$OFFLINE" != "true" ]; then
  if git fetch "$REMOTE" "$BASE_BRANCH" --quiet 2>/dev/null; then
    REMOTE_REACHABLE=true
  elif git rev-parse --verify "$REMOTE/$BASE_BRANCH" >/dev/null 2>&1; then
    echo "WARN: fetch of $REMOTE/$BASE_BRANCH failed — using cached remote-tracking ref"
    REMOTE_REACHABLE=true
  else
    if [ -n "$ALLOWED_PATTERNS" ]; then
      echo "FAIL: cannot reach remote $REMOTE and no cached ref for $REMOTE/$BASE_BRANCH — scope cannot be verified" >&2
      exit 1
    else
      echo "WARN: cannot reach remote $REMOTE — skipping stale-base and diff checks"
    fi
  fi
else
  if git rev-parse --verify "$REMOTE/$BASE_BRANCH" >/dev/null 2>&1; then
    REMOTE_REACHABLE=true
    echo "INFO: --offline set — using cached ref $REMOTE/$BASE_BRANCH"
  else
    if [ -n "$ALLOWED_PATTERNS" ]; then
      echo "FAIL: --offline set, no cached ref for $REMOTE/$BASE_BRANCH — scope cannot be verified when --allowed is specified" >&2
      exit 1
    fi
    echo "INFO: --offline set — no cached ref available, skipping remote checks"
  fi
fi

if [ "$REMOTE_REACHABLE" = "true" ]; then
  REMOTE_REF="$REMOTE/$BASE_BRANCH"

  MERGE_BASE=$(git merge-base HEAD "$REMOTE_REF") || {
    echo "FAIL: git merge-base HEAD $REMOTE_REF failed — cannot determine branch history (shallow clone or unrelated histories?)" >&2
    exit 1
  }
  REMOTE_TIP=$(git rev-parse "$REMOTE_REF") || {
    echo "FAIL: git rev-parse $REMOTE_REF failed — ref not found" >&2
    exit 1
  }

  if [ "$MERGE_BASE" != "$REMOTE_TIP" ]; then
    BEHIND=$(git rev-list --count "$MERGE_BASE".."$REMOTE_TIP")
    echo "WARN: branch base is $BEHIND commit(s) behind $REMOTE_REF"
    if [ "$AUTO_MERGE" = "true" ]; then
      echo "==> auto-merge: merging $REMOTE_REF into HEAD"
      git merge "$REMOTE_REF" --no-edit
    else
      echo "  Hint: run  git merge $REMOTE_REF  or rerun with --auto-merge"
    fi
  else
    echo "OK: branch base is up-to-date with $REMOTE_REF"
  fi

  if [ -n "$ALLOWED_PATTERNS" ]; then
    CHANGED_FILES=$(git diff --name-only "$REMOTE_REF"...HEAD) || {
      echo "FAIL: git diff --name-only $REMOTE_REF...HEAD failed — cannot verify scope" >&2
      exit 1
    }
    if [ -z "$CHANGED_FILES" ]; then
      echo "OK: no files changed vs $REMOTE_REF"
    else
      UNEXPECTED=""
      while IFS= read -r f; do
        [ -z "$f" ] && continue
        MATCHED=false
        IFS=',' read -ra PATS <<< "$ALLOWED_PATTERNS"
        for pat in "${PATS[@]}"; do
          pat="${pat#"${pat%%[! ]*}"}"
          pat="${pat%"${pat##*[! ]}"}"
          if [[ "$f" == "$pat"* ]] || [[ "$f" == "$pat" ]]; then
            MATCHED=true
            break
          fi
        done
        if [ "$MATCHED" = "false" ]; then
          UNEXPECTED="${UNEXPECTED}  $f"$'\n'
        fi
      done <<< "$CHANGED_FILES"

      if [ -n "$UNEXPECTED" ]; then
        echo "WARN: files outside allowed patterns ($ALLOWED_PATTERNS):"
        echo "$UNEXPECTED"
        EXIT_CODE=1
      else
        echo "OK: all changed files are within allowed patterns"
      fi
    fi
  fi
fi

echo ""
echo "==> Running tests: $TEST_CMD"
if eval "$TEST_CMD"; then
  echo "OK: test suite passed"
else
  TEST_EXIT=$?
  echo "FAIL: test suite failed (exit $TEST_EXIT)"
  EXIT_CODE=$TEST_EXIT
fi

echo ""
if [ "$EXIT_CODE" -eq 0 ]; then
  echo "==> pre-push-check PASSED"
else
  echo "==> pre-push-check FAILED (exit $EXIT_CODE)"
fi
exit "$EXIT_CODE"
