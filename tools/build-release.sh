#!/bin/bash
# Build a .app that runs with no checkout: the app and capture helper go inside the bundle.
# No dictionary ships; the app downloads or imports one on first run.
#
#   tools/build-release.sh              # -> /tmp/release/Yomi Overlay.app
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"

APP_NAME="Yomi Overlay"
OUT="${OUT_DIR:-/tmp/release}"
BUILT="$OUT/$APP_NAME-darwin-arm64/$APP_NAME.app"
RES="$BUILT/Contents/Resources"
ELECTRON_VERSION="$(node -p "require('$APP_DIR/package.json').devDependencies.electron.replace(/^[^0-9]*/, '')")"

echo "==> Building the Swift capture helper"
"$HERE/../ocr/build.sh" >/dev/null
"$HERE/../dict/build.sh" >/dev/null

echo "==> Packaging the loader shell (Electron $ELECTRON_VERSION)"
rm -rf "$OUT"
# The release tag minus its v, shown in Get Info and the About panel.
APP_VERSION="${APP_VERSION:-0.0.0-dev}"
"$APP_DIR/node_modules/.bin/electron-packager" "$SHELL_DIR" "$APP_NAME" \
  --platform=darwin --arch=arm64 \
  --electron-version="$ELECTRON_VERSION" \
  --app-bundle-id=local.yomioverlay \
  --app-version="$APP_VERSION" \
  --extend-info="$TOOLS_DIR/extend.plist" \
  --out="$OUT" --overwrite >/dev/null

cp "$TOOLS_DIR/icon.icns" "$RES/electron.icns"

echo "==> Copying the app into the bundle"
# What paths.js resolves off APP_DIR. node_modules is skipped: it holds dev dependencies only.
mkdir -p "$RES/app"
for part in main.js paths.js main renderer settings setup preload assets vendor package.json; do
  [ -e "$APP_DIR/$part" ] && cp -R "$APP_DIR/$part" "$RES/app/"
done
rm -rf "$RES/app/shell"

echo "==> Copying the helpers"
mkdir -p "$RES/bin"
cp "$OCR_BIN" "$RES/bin/yomi"
cp "$DICT_BIN" "$RES/bin/yomi-dict"

echo "==> Copying the licenses"
HOSHIDICTS="$PROJECT_ROOT/dict/vendor/hoshidicts"
mkdir -p "$RES/licenses"
cp "$PROJECT_ROOT/LICENSE" "$PROJECT_ROOT/THIRD-PARTY.md" "$RES/licenses/"
cp "$OUT/$APP_NAME-darwin-arm64/LICENSE" "$RES/licenses/electron.txt"
for library in "$HOSHIDICTS" "$HOSHIDICTS"/external/*/; do
  for text in "$library"/LICENSE "$library"/LICENSE.md "$library"/COPYING; do
    if [ -f "$text" ]; then
      cp "$text" "$RES/licenses/$(basename "$library").txt"
      break
    fi
  done
done

# Chromium's UI strings are unused here (~46 MB). Use the real Versions/A path, since `find`
# does not follow the top-level symlink, and do it before signing.
echo "==> Removing unused Chromium locales"
FW_RES="$BUILT/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources"
if [ -d "$FW_RES" ]; then
  before=$(du -sm "$BUILT" | cut -f1)
  find "$FW_RES" -maxdepth 1 -name '*.lproj' ! -name 'en.lproj' -exec rm -rf {} +
  echo "    $(du -sm "$BUILT" | cut -f1) MB, was $before MB"
else
  echo "    WARNING: framework resources not where expected — skipped"
fi

# Ad-hoc: enough to run, but macOS treats every such build as a new app.
# The release workflow signs over this with tools/sign-release.sh.
codesign --force --deep --sign - "$BUILT"

SIZE="$(du -sh "$BUILT" | cut -f1)"
echo
echo "==> Done: $BUILT ($SIZE)"
codesign -d -r- "$BUILT" 2>&1 | sed -n 's/^# designated/    designated/p'
