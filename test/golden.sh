#!/bin/bash
# Golden-master harness: runs yomi --image over a fixed corpus and stores stdout and stderr
# per image. A structural change must not move a single byte.
#
#   test/golden.sh record baseline    # capture the reference
#   test/golden.sh check  baseline    # diff current output against it
#
# --image needs no Screen Recording and runs while the overlay is up. stderr is kept because
# orientation and furigana diagnostics can change without changing the payload.
# test/golden-corpus.txt samples test/gt/ so a pass takes ~2 minutes, not ~90.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# YOMI_BIN overrides, for comparing two builds.
. "$HERE/../tools/paths.sh"
OCR="${YOMI_BIN:-$OCR_BIN}"
CORPUS="$HERE/golden-corpus.txt"

MODE="${1:-}"
NAME="${2:-}"
[ -n "$MODE" ] && [ -n "$NAME" ] || { echo "usage: golden.sh record|check NAME" >&2; exit 2; }
[ -x "$OCR" ] || { echo "no yomi at $OCR" >&2; exit 2; }
[ -f "$CORPUS" ] || { echo "no corpus list at $CORPUS" >&2; exit 2; }

run_corpus() {
  local dest="$1" n=0
  mkdir -p "$dest"
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    local img="$HERE/gt/$rel"
    local key="${rel//\//_}"
    key="${key%.png}"
    if [ ! -f "$img" ]; then
      echo "MISSING" > "$dest/$key.json"
      echo "missing image: $rel" > "$dest/$key.err"
      continue
    fi
    # A non-zero exit is recorded as behaviour, not treated as a failure.
    set +e
    "$OCR" --image "$img" --json > "$dest/$key.json" 2> "$dest/$key.err"
    echo "exit=$?" >> "$dest/$key.err"
    set -e
    n=$((n + 1))
    printf '\r  %d/%d' "$n" "$(wc -l < "$CORPUS" | tr -d ' ')" >&2
  done < "$CORPUS"
  printf '\r' >&2
  assert_recognised "$dest"
}

# Stops `record` from saving an empty baseline. The floor is slack on purpose
# (corpus had 66 payloads, 5116 glyphs); byte-exact checks catch drift.
assert_recognised() {
  python3 - "$1" <<'PY'
import json, pathlib, sys
d = pathlib.Path(sys.argv[1])
glyphs = nonempty = 0
for f in d.glob('*.json'):
    try:
        p = json.loads(f.read_text())
    except Exception:
        continue
    g = sum(len(l.get('chars', [])) for l in p.get('lines', []))
    glyphs += g
    nonempty += g > 0
if glyphs < 4500 or nonempty < 60:
    sys.exit(f"CORPUS TOO THIN: {nonempty} non-empty payloads, {glyphs} glyphs "
             f"(need >=60 and >=4500). The binary, the corpus, or recognition "
             f"itself is broken — do not trust this run.")
print(f"  {nonempty} non-empty payloads, {glyphs} glyphs")
PY
}

case "$MODE" in
  record)
    dest="$HERE/golden/$NAME"
    rm -rf "$dest"
    echo "recording -> test/golden/$NAME"
    run_corpus "$dest"
    echo "recorded $(ls "$dest" | wc -l | tr -d ' ') files"
    ;;
  check)
    ref="$HERE/golden/$NAME"
    [ -d "$ref" ] || { echo "no baseline at $ref — run: golden.sh record $NAME" >&2; exit 2; }
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    echo "checking against test/golden/$NAME"
    run_corpus "$tmp"
    if diff -r "$ref" "$tmp" > /tmp/golden.diff 2>&1; then
      echo "GOLDEN OK — byte identical ($(ls "$ref" | wc -l | tr -d ' ') files)"
    else
      echo "GOLDEN FAILED — full diff in /tmp/golden.diff"
      grep -c '^[<>]' /tmp/golden.diff | sed 's/^/  differing lines: /' || true
      head -40 /tmp/golden.diff
      exit 1
    fi
    ;;
  *)
    echo "usage: golden.sh record|check NAME" >&2; exit 2 ;;
esac
