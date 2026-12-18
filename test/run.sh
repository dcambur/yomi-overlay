#!/bin/bash
# Every test, from one command. No window opens; the app's menu-bar icon shows during app tests.
#
#   test/run.sh                 the everyday lanes: logic pages screen
#   test/run.sh all             every lane that needs nothing unshippable
#   test/run.sh logic pages     just those lanes
#   test/run.sh golden record|check NAME
#   VERBOSE=1 test/run.sh ...   with the pages' and the app's own output
#
# Lanes: logic (node), pages (Electron), screen/firstrun/idle/spaces (Electron, swiftc,
# Screen Recording, overlay stopped), book (YOMI_BOOK), golden (a built bin/yomi).
# See test/README.md. A lane that cannot run fails and says why.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../tools/paths.sh"
ELECTRON="$APP_DIR/node_modules/.bin/electron"
HELPERS="$BIN_DIR/test"

if [ "${1:-}" = golden ]; then
  shift
  exec "$HERE/golden.sh" "$@"
fi

# book and golden run only when named.
LANES="${*:-logic pages screen}"
[ "$LANES" = all ] && LANES="logic pages screen firstrun idle spaces"
rc=0

# One temp dir for the whole run, removed on exit. Kept short in /tmp because Chromium puts
# its single-instance socket under TMPDIR, and socket paths are capped at 104 bytes.
SCRATCH="$(mktemp -d /tmp/yomi-test.XXXXXX)"
trap 'rm -rf "$SCRATCH"' EXIT
export TMPDIR="$SCRATCH/"
lane() { case " $LANES " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
cannot() { echo "  ✗ $1" >&2; rc=1; }
elapsed() { echo "  ($(( $(date +%s) - $1 ))s)"; }

# Compile a test helper into bin/test/ when missing or stale. A .h source is the bridging header.
helper() {
  local out="$HELPERS/$1" src stale=0 header=() swift=()
  shift
  [ -x "$out" ] || stale=1
  for src in "$@"; do
    [ "$src" -nt "$out" ] && stale=1
    case "$src" in *.h) header=(-import-objc-header "$src") ;; *) swift+=("$src") ;; esac
  done
  [ "$stale" = 1 ] || return 0
  mkdir -p "$HELPERS"
  echo "  building $out"
  swiftc -O ${header[@]+"${header[@]}"} "${swift[@]}" -o "$out"
}

electron() {
  # An inherited ELECTRON_RUN_AS_NODE would start Electron as plain node.
  env -u ELECTRON_RUN_AS_NODE "$ELECTRON" "$@"
}

for l in $LANES; do
  case "$l" in logic|pages|screen|firstrun|idle|spaces|book) ;; *)
    echo "usage: test/run.sh [logic] [pages] [screen] [firstrun] [idle] [spaces] [book]" \
         "| golden record|check NAME" >&2
    exit 2 ;;
  esac
done

if lane logic; then
  echo "== logic =="
  t=$(date +%s)
  # Explicit files: `node --test <dir>` would also pick up the Electron suites.
  # --test-force-exit stops a suite that leaves a handle open from hanging the lane.
  node --test --test-timeout=30000 --test-force-exit "$HERE"/logic/*.test.js || rc=1
  elapsed "$t"
fi

if lane pages; then
  echo "== pages =="
  t=$(date +%s)
  if [ -x "$ELECTRON" ]; then
    electron "$HERE/pages/pages.js" || rc=1
  else
    cannot "electron is not installed — run setup.sh (or npm install in app/)"
  fi
  elapsed "$t"
fi

# What every lane on the invisible display needs, checked once.
stage_ready() {
  if [ -n "${STAGE_OK:-}" ]; then return "$STAGE_OK"; fi
  STAGE_OK=1
  if [ ! -x "$ELECTRON" ]; then
    cannot "electron is not installed — run setup.sh (or npm install in app/)"
  elif [ ! -x "$OCR_BIN" ]; then
    cannot "no capture helper at $OCR_BIN — run ocr/build.sh"
  elif ! command -v swiftc > /dev/null; then
    cannot "swiftc not found — install the Xcode command line tools"
  elif ! "$OCR_BIN" --check-permission | grep '"screenRecording":true' >/dev/null; then
    cannot "this terminal has no Screen Recording grant (System Settings → Privacy
    & Security → Screen Recording), so nothing can be captured"
  elif pgrep -f '/yomi --json --watch' > /dev/null; then
    cannot "the overlay is running — quit it first: a second capture session
    stalls behind its watch loop (CONVENTIONS.md, gotchas)"
  elif ! helper virtual-display "$HERE/stage/VirtualDisplay.h" \
         "$HERE/stage/virtual-display.swift" \
       || ! helper RigWithANameTheWindowServerTruncates.exe "$HERE/screen/picker-rig.swift"; then
    cannot "a test helper did not compile"
  else
    STAGE_OK=0
  fi
  return "$STAGE_OK"
}

# A lane on the invisible display: `stage_lane NAME ENTRY`.
stage_lane() {
  echo "== $1 =="
  local t
  t=$(date +%s)
  if stage_ready; then
    # A new helper's first read compiles Vision's model (~30-60 s); warm it up front.
    local warm="$HELPERS/.yomi-warm"
    if [ "$1" = screen ] && { [ "$OCR_BIN" -nt "$warm" ] || [ ! -f "$warm" ]; }; then
      YOMI_WARM=1 electron "$2" && touch "$warm" || rc=1
    else
      electron "$2" || rc=1
    fi
  fi
  elapsed "$t"
}

if lane screen; then stage_lane screen "$HERE/screen/screen.js"; fi
if lane firstrun; then stage_lane firstrun "$HERE/firstrun/firstrun.js"; fi
if lane idle; then stage_lane idle "$HERE/idle/idle.js"; fi
if lane spaces; then stage_lane spaces "$HERE/spaces/spaces.js"; fi

# Headless, so no display or permission, but it needs a local book and dictionary.
if lane book; then
  echo "== book =="
  t=$(date +%s)
  if [ ! -x "$ELECTRON" ]; then
    cannot "electron is not installed — run setup.sh (or npm install in app/)"
  elif [ ! -x "$OCR_BIN" ]; then
    cannot "no capture helper at $OCR_BIN — run ocr/build.sh"
  elif [ -z "${YOMI_BOOK:-}" ] || [ ! -f "$YOMI_BOOK" ]; then
    cannot "set YOMI_BOOK to an .epub to read (test/book/book.js)"
  else
    electron "$HERE/book/book.js" || rc=1
  fi
  elapsed "$t"
fi

[ $rc -eq 0 ] && echo "all lanes passed"
exit $rc
