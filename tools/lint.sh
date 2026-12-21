#!/bin/bash
# Every check that runs without the app. The pre-commit hook and CI both call it.
#
#   tools/lint.sh            everything available on this machine
#   tools/lint.sh js         eslint only
#   tools/lint.sh swift      swift-format only (macOS)
#   tools/lint.sh --fix      eslint --fix, swift-format --in-place
#
# swift-format is not in the CI gate: its line breaks change with the Xcode version.
# A missing tool is reported, never silently skipped.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
cd "$ROOT" || exit 1

WHICH=all
FIX=""
for arg in "$@"; do
  case "$arg" in
    --fix) FIX=1 ;;
    js|swift|python|shell|conventions|all) WHICH="$arg" ;;
    *) echo "usage: tools/lint.sh [js|swift|python|shell|conventions|all] [--fix]" >&2
       exit 2 ;;
  esac
done

rc=0
run() { [ "$WHICH" = all ] || [ "$WHICH" = "$1" ]; }
fail() { echo "  ✗ $1"; rc=1; }
ok() { echo "  ✓ $1"; }

if run js; then
  echo "== javascript =="
  if [ -x node_modules/.bin/eslint ]; then
    # shellcheck disable=SC2086
    if node_modules/.bin/eslint app test eslint.config.js ${FIX:+--fix}; then
      ok "eslint"
    else
      fail "eslint"
    fi
  else
    fail "eslint not installed — run: npm install"
  fi
fi

if run swift; then
  echo "== swift =="
  if [ "$(uname)" != Darwin ]; then
    echo "  – swift-format is macOS only, skipped"
  elif ! xcrun --find swift-format >/dev/null 2>&1; then
    fail "swift-format not found — install the Xcode command line tools"
  elif [ -n "$FIX" ]; then
    xcrun swift-format format --in-place -r ocr/Sources && ok "swift-format (rewrote)"
  elif xcrun swift-format lint --strict -r ocr/Sources; then
    ok "swift-format"
  else
    fail "swift-format (run: tools/lint.sh swift --fix)"
  fi
fi

if run python; then
  echo "== python =="
  files=$(find tools test -name '*.py' -not -path '*/node_modules/*')
  # shellcheck disable=SC2086
  if python3 -m py_compile $files; then ok "py_compile"; else fail "py_compile"; fi
fi

if run shell; then
  echo "== shell =="
  # One file per bash -n: `find -exec \;` ignores exit codes and `bash -n a b` parses only a.
  syntax_ok=1
  while IFS= read -r f; do
    bash -n "$f" || syntax_ok=0
  done < <(find . -name '*.sh' -not -path '*/node_modules/*' -not -path './dict/vendor/*')
  if [ "$syntax_ok" = 1 ]; then ok "bash -n"; else fail "bash -n"; fi
  if command -v shellcheck >/dev/null 2>&1; then
    # -exec, not $(find), so paths with spaces do not split.
    if find . -name '*.sh' -not -path '*/node_modules/*' -not -path './dict/vendor/*' \
         -exec shellcheck -S warning {} +; then
      ok "shellcheck"
    else
      fail "shellcheck"
    fi
  else
    echo "  – shellcheck not installed, skipped (CI runs it)"
  fi
fi

if run conventions; then
  echo "== conventions =="
  if tools/check-conventions.sh >/dev/null; then
    ok "check-conventions.sh"
  else
    tools/check-conventions.sh | grep -v '^  ok'
    fail "check-conventions.sh"
  fi
fi

[ $rc -eq 0 ] && echo "all checks passed"
exit $rc
