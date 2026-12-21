#!/bin/bash
# Build the lookup store from data/dicts/ (or $YOMI_USER_DIR/dicts) with the app's own builder.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"
ELECTRON="$APP_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
[ -x "$ELECTRON" ] || { echo "electron is not installed — run setup.sh" >&2; exit 2; }
[ -x "$DICT_BIN" ] || "$PROJECT_ROOT/dict/build.sh"

ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e "
  const { rebuildAsync } = require(process.argv[1]);
  rebuildAsync((p) => { if (p.name) process.stdout.write('\r  importing ' + p.name + '   '); })
    .then(({ labels }) => console.log('\nimported: ' + labels.join(', ')));
" "$APP_DIR/main/dictionaries.js"
