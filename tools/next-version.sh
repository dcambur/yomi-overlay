#!/bin/bash
# The next release tag, worked out from commit subjects since the last tag.
#
#   tools/next-version.sh            # -> v0.2.0, or "none"
#   tools/next-version.sh v0.1.3     # pretend that was the last tag (testing)
#
# feat: bumps minor; docs/chore/ci/test/style: no release; anything else bumps patch.
# Breaking changes bump minor while major is 0; tag v1.0.0 by hand.
set -euo pipefail

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.."

LAST="${1:-$(git tag --list 'v*' --sort=-v:refname | head -1)}"

if [ -z "$LAST" ]; then
  # Nothing released yet.
  echo "v0.1.0"
  exit 0
fi

RANGE="$LAST..HEAD"
git rev-parse "$LAST" >/dev/null 2>&1 || { echo "no such tag: $LAST" >&2; exit 2; }

SUBJECTS="$(git log --format='%s' "$RANGE")"
[ -n "$SUBJECTS" ] || { echo "none"; exit 0; }

BUMP=""
while IFS= read -r s; do
  [ -n "$s" ] || continue
  case "$s" in
    feat:*|feat\(*\):*|feat!:*|feat\(*\)!:*) BUMP="minor" ;;
    # A release makes users re-grant permissions, so these never trigger one.
    docs:*|docs\(*\):*|chore:*|chore\(*\):*|ci:*|ci\(*\):*|test:*|test\(*\):*|style:*|style\(*\):*)
      [ -n "$BUMP" ] || BUMP="" ;;
    *) [ "$BUMP" = "minor" ] || BUMP="patch" ;;
  esac
done <<< "$SUBJECTS"

# A breaking marker anywhere in the range, body included.
if git log --format='%s%n%b' "$RANGE" | grep -E '^[a-zA-Z]+(\(.+\))?!:|BREAKING[ -]CHANGE' >/dev/null; then
  BUMP="minor"
fi

[ -n "$BUMP" ] || { echo "none"; exit 0; }

# A tag like `release-2` would reach $(( )) as a variable name and expand to 0.
case "$LAST" in
  v[0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "last tag '$LAST' is not vMAJOR.MINOR.PATCH" >&2; exit 2 ;;
esac

V="${LAST#v}"
MAJOR="${V%%.*}"; REST="${V#*.}"; MINOR="${REST%%.*}"; PATCH="${REST#*.}"
case "$BUMP" in
  minor) MINOR=$((MINOR + 1)); PATCH=0 ;;
  patch) PATCH=$((PATCH + 1)) ;;
esac
echo "v$MAJOR.$MINOR.$PATCH"
