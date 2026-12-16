#!/bin/bash
# Have Apple approve a signed app or disk image, and attach the approval to it.
#
#   tools/notarize.sh FILE      # NOTARY_KEY (base64), NOTARY_KEY_ID, NOTARY_ISSUER
set -euo pipefail

FILE="${1:?usage: notarize.sh FILE}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

printf '%s' "$NOTARY_KEY" | base64 --decode > "$WORK/key.p8"
AUTH=(--key "$WORK/key.p8" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER")

# Apple takes an app only inside an archive, but a disk image as it is.
UPLOAD="$FILE"
if [ -d "$FILE" ]; then
  UPLOAD="$WORK/app.zip"
  ditto -c -k --keepParent "$FILE" "$UPLOAD"
fi

xcrun notarytool submit "$UPLOAD" --wait --timeout 30m "${AUTH[@]}" \
  --output-format json > "$WORK/result.json" || true
cat "$WORK/result.json"; echo
# A rejection names each file only in its log, so print that and stop.
if [ "$(jq -r .status "$WORK/result.json")" != "Accepted" ]; then
  xcrun notarytool log "$(jq -r .id "$WORK/result.json")" "${AUTH[@]}" || true
  echo "::error::Apple did not notarize $(basename "$FILE")"; exit 1
fi
xcrun stapler staple "$FILE"
xcrun stapler validate "$FILE"
