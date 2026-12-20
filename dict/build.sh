#!/bin/bash
# Build the dictionary helper, yomi-dict, from hoshidicts (a git submodule).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../tools/paths.sh"

[ -f "$HERE/vendor/hoshidicts/CMakeLists.txt" ] \
  || git -C "$PROJECT_ROOT" submodule update --init --recursive dict/vendor/hoshidicts
BUILD="$HERE/.build"
# The Mac build is pinned like the capture helper; Linux builds only run the tests.
FLAGS=()
[ "$(uname)" = Darwin ] && FLAGS=(-DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0)
cmake -S "$HERE" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release "${FLAGS[@]}" >/dev/null
cmake --build "$BUILD" --target yomi-dict -j "$(getconf _NPROCESSORS_ONLN)"
mkdir -p "$BIN_DIR"
cp "$BUILD/yomi-dict" "$BIN_DIR/yomi-dict"
echo "built $BIN_DIR/yomi-dict"
