#!/bin/bash
# The helper's commands that golden.sh cannot cover. Needs a built bin/yomi.
#
# golden.sh needs test/gt/ (~200 MB, gitignored) AND is machine-local: Vision's
# model version differs between macOS releases, so a byte-exact baseline recorded
# on a laptop cannot be reproduced on a runner. These need no corpus and no
# permission, and they are where the multi-line string literals live.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../tools/paths.sh"

"$OCR_BIN" --help > /dev/null
"$OCR_BIN" --check-permission || true   # exits 3 without the grant
"$OCR_BIN" --list-all | python3 -c 'import json,sys; json.load(sys.stdin)'
echo "CLI paths OK"
