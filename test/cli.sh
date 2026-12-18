#!/bin/bash
# Helper commands golden.sh cannot cover, runnable on CI: no corpus, no permission.
# Needs a built bin/yomi.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../tools/paths.sh"

"$OCR_BIN" --help > /dev/null
"$OCR_BIN" --check-permission || true   # exits 3 without the grant
"$OCR_BIN" --list-all | python3 -c 'import json,sys; json.load(sys.stdin)'
echo "CLI paths OK"
