#!/bin/bash
# Sign a release build so Apple will notarize it, from the inside out.
#
#   tools/sign-release.sh "/tmp/release/.../Yomi Overlay.app" "<identity>"
#
# Not `codesign --deep`, which skips program files in places it does not know:
# bin/yomi, ShipIt and two dylibs in v0.6.5. Notarization rejects each of them.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"

APP="${1:?usage: sign-release.sh APP IDENTITY}"
IDENTITY="${2:?usage: sign-release.sh APP IDENTITY}"

# Notarization needs the hardened runtime and a timestamp on every program.
sign() { codesign --force --options runtime --timestamp --sign "$IDENTITY" "$@"; }

programs() {
  find "$APP/Contents" -type f -print0 | while IFS= read -r -d '' f; do
    case "$(file -b "$f")" in Mach-O*) printf '%s\n' "$f" ;; esac
  done
}

# A signature covers what is inside it, so the longest paths go first.
deepest_first() { awk '{ print gsub("/", "/"), $0 }' | sort -rn | cut -d' ' -f2-; }

echo "==> Signing the loose programs"
programs | deepest_first | while IFS= read -r f; do
  case "$f" in
    */Contents/MacOS/*) continue ;;                      # signed with its .app
    *.framework/Versions/A/*/*) ;;
    *.framework/Versions/A/*) continue ;;                # signed with its framework
  esac
  sign "$f"
done

echo "==> Signing the frameworks and helpers"
find "$APP/Contents" -type d \( -name '*.framework' -o -name '*.app' \) \
  | deepest_first | while IFS= read -r b; do
  case "$b" in
    *.app) sign --entitlements "$TOOLS_DIR/entitlements.plist" "$b" ;;
    *) sign "$b" ;;
  esac
done

echo "==> Signing the app"
sign --entitlements "$TOOLS_DIR/entitlements.plist" "$APP"

# Checked here, where the file is named, not by Apple ten minutes later.
codesign --verify --deep --strict "$APP"
missed="$(programs | while IFS= read -r f; do
  codesign -dv "$f" 2>&1 | grep 'flags=.*runtime' >/dev/null || echo "${f#"$APP"/}"
done)"
[ -z "$missed" ] || { echo "not signed for notarization:" >&2; echo "$missed" >&2; exit 1; }
echo "==> Signed: $(programs | wc -l | tr -d ' ') programs"
