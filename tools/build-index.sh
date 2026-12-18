#!/bin/bash
# Build the lookup index from data/dicts/ (or $YOMI_USER_DIR/dicts) with the app's own builder.
# tools/build-index.py is the old builder, kept only so a test can make the legacy schema.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/paths.sh"
ELECTRON="$APP_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
[ -x "$ELECTRON" ] || { echo "electron is not installed — run setup.sh" >&2; exit 2; }

# Electron's node, because the indexer needs its node:sqlite.
ELECTRON_RUN_AS_NODE=1 "$ELECTRON" -e "
  const { rebuild } = require(process.argv[1]);
  const { labels } = rebuild((p) => {
    if (p.phase === 'indexing' && p.name) process.stdout.write('\r  indexing ' + p.name + '   ');
  });
  console.log('\nindexed: ' + labels.join(', '));
" "$APP_DIR/main/dictionaries.js"
