#!/bin/bash
# Rules from docs/CONVENTIONS.md that a machine can check.
# Each guards against a specific mistake; style is left to review.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"
cd "$PROJECT_ROOT" || exit 2

fail=0
ok()   { printf '  ok    %s\n' "$1"; }
bad()  { printf '  FAIL  %s\n' "$1"; shift; printf '        %s\n' "$@"; fail=1; }

# --- the app bundle holds only the loader (ARCHITECTURE section 6) -----------
# electron-packager copies app/shell wholesale, so anything there ends up in the signed bundle.
extra=$(find app/shell -mindepth 1 -maxdepth 1 \
        ! -name 'bootstrap.js' ! -name 'package.json' -print)
if [ -z "$extra" ]; then ok "app/shell holds only the loader"
else bad "app/shell has extra files — they would be baked into the .app" "$extra"; fi

# --- one file per language knows the layout ---------------------------------
# A second place that hardcodes a directory breaks silently when the layout moves.
stray=$(grep -rn "path.join(__dirname" app --include='*.js' \
        | grep -v node_modules | grep -v 'app/paths.js' || true)
if [ -z "$stray" ]; then ok "no __dirname path building outside paths.js"
else bad "directories resolved outside the resolver" "$stray"; fi

# --- main.js is wiring ------------------------------------------------------
n=$(grep -c '^let ' app/main.js || true)
if [ "$n" = "0" ]; then ok "app/main.js holds no module-scope mutable state"
else bad "app/main.js has $n module-scope 'let' — it belongs in a module"; fi

# --- the renderer stays sandboxable ----------------------------------------
if grep -q "nodeIntegration: true" -r app --include='*.js'; then
  bad "nodeIntegration: true — this also disables the sandbox"
else ok "nodeIntegration is never enabled"; fi

# Meta tag only: a comment in index.html names unsafe-inline on purpose.
if grep 'http-equiv="Content-Security-Policy"' app/renderer/index.html \
   | grep "unsafe-inline" >/dev/null; then
  bad "renderer CSP allows unsafe-inline again"
else ok "renderer CSP has no unsafe-inline"; fi

# --- docs point at files that exist ----------------------------------------
# A glob that matches nothing is skipped, not reported as a missing file.
broken=$(cd docs && for f in *.md */*.md; do
  [ -e "$f" ] || continue
  grep -oE '\]\((\.\./)*[A-Za-z0-9_][A-Za-z0-9_./@-]*\)' "$f" | sed 's/](//;s/)$//' |
  while read -r l; do d=$(dirname "$f"); [ -e "$d/$l" ] || echo "$f -> $l"; done
done)
if [ -z "$broken" ]; then ok "every doc link resolves"
else bad "broken doc links" "$broken"; fi

# --- shell scripts are bash 3.2 safe ---------------------------------------
# macOS ships bash 3.2; mapfile/readarray fail at run time, so bash -n misses them.
# Code lines only: this file and ocr/build.sh name them in comments.
b4=$(grep -rn '^[^#]*\b\(mapfile\|readarray\)\b' --include='*.sh' . 2>/dev/null \
     | grep -v node_modules | grep -v check-conventions || true)
if [ -z "$b4" ]; then ok "no bash 4 builtins (macOS ships 3.2)"
else bad "bash 4 builtins used" "$b4"; fi

# --- workflows can actually run what they name ------------------------------
# A script run bare needs its executable bit in git, or it fails only on CI after merge.
# Matches anywhere on a line; a path after an interpreter, or untracked, is skipped.
notexec=$(grep -hoE '([a-z0-9]+ )?[a-z]+/[a-z0-9-]+\.(sh|py)' .github/workflows/*.yml 2>/dev/null |
  grep -vE '^(python3?|bash|sh) ' | grep -oE '[a-z]+/[a-z0-9-]+\.(sh|py)$' | sort -u |
  while read -r s; do
    mode=$(git ls-files -s "$s" 2>/dev/null | awk '{print $1}')
    [ -z "$mode" ] || [ "$mode" = "100755" ] || echo "$s"
  done)
if [ -z "$notexec" ]; then ok "workflows only invoke executable scripts bare"
else bad "invoked bare but not executable in git (chmod +x, or call via python3/bash)" "$notexec"; fi

exit $fail
