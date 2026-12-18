#!/bin/bash
# Build the capture helper: every Swift file in one swiftc call, no Package.swift.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../tools/paths.sh"

mkdir -p "$BIN_DIR"
# Read loop, since macOS ships bash 3.2. Sorted for a reproducible build.
SWIFT=()
while IFS= read -r f; do SWIFT+=("$f"); done < <(find "$OCR_SRC" -name '*.swift' | sort)
[ "${#SWIFT[@]}" -gt 0 ] || { echo "no Swift sources under $OCR_SRC" >&2; exit 1; }
# Pinned: without -target the helper only runs on the build machine's macOS.
# 14 is the floor: screen capture uses SCScreenshotManager.
swiftc -O -parse-as-library -target arm64-apple-macos14.0 "${SWIFT[@]}" -o "$OCR_BIN"
echo "built $OCR_BIN"
