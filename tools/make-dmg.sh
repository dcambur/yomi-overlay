#!/bin/bash
# Put a built app in a disk image, next to a shortcut to Applications.
#
#   tools/make-dmg.sh "/tmp/release/.../Yomi Overlay.app" out.dmg
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"

APP="${1:?usage: make-dmg.sh APP OUT.dmg}"
DMG="${2:?usage: make-dmg.sh APP OUT.dmg}"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
chmod 755 "$STAGE"

# ditto keeps the symlinks and attributes that the code signature covers.
ditto "$APP" "$STAGE/$(basename "$APP")"
ln -s /Applications "$STAGE/Applications"
# Finder's own record of the window: its size, and where the two icons sit.
cp "$TOOLS_DIR/dmg-window.DS_Store" "$STAGE/.DS_Store"

# hdiutil now and then fails with "Resource busy" on GitHub's runners.
for try in 1 2 3; do
  hdiutil create -volname "$(basename "$APP" .app)" -srcfolder "$STAGE" \
    -fs HFS+ -format ULMO -ov -quiet "$DMG" && break
  [ "$try" -lt 3 ] || { echo "could not create $DMG" >&2; exit 1; }
  sleep 5
done
echo "==> Packed: $DMG ($(du -h "$DMG" | cut -f1))"
