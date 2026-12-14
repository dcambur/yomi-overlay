# Yomi Overlay

**[dcambur.github.io/yomi-overlay](https://dcambur.github.io/yomi-overlay/)**: try the popup in your browser, then download it for Apple silicon.

<img src="docs/demo.gif" width="702" alt="Shift and point at words in a vertical Japanese page: popups show the Jitendex entries for 暮方, 剥げた (deinflected to 剥げる), 円柱 and 蟋蟀">

Yomitan-style popup dictionary lookups over any macOS window. Kindle, BOOK☆WALKER in a browser, a manga reader, a PDF viewer, a fullscreen game. If it puts Japanese text on your screen, you can point at a word and get a definition.

Kindle doesn't expose its text, so this doesn't ask it to. It captures the target window as pixels, runs Apple's Vision and Live Text OCR over them, and lays an invisible text layer on top of the real glyphs. Hold Shift and point (or click) and you get a popup. Nothing touches the source file and there's no DRM anywhere in the picture; it just reads what's already on screen.

It handles horizontal (yokogaki) and vertical (tategaki) text, including pages that mix both, and it erases furigana from the pixels before OCR so the ruby text doesn't fuse into the base line.

Roughly how it fits together:

```
yomi (Swift CLI)                Yomi Overlay (Electron)
  pick target window                   display-sized transparent NSPanel
  capture ONLY that window             one invisible <span> per glyph
  Vision / Live Text OCR (ja-JP) ──▶   Shift/click → lookup → popup
  per-glyph boxes, NDJSON                      │
  global shift/click monitor                   ▼
                                       index.db (SQLite) + Yomitan deinflector
```

## Requirements

- macOS 13 or later in principle, since it needs ScreenCaptureKit and Live Text. In practice it's only been tested on macOS 26.5 on Apple Silicon.
- Xcode command line tools, for swiftc: `xcode-select --install`
- Node.js, but only for `npm install`. The app itself runs on Electron 43's bundled Node (24.18, which has node:sqlite).
- Python 3.8+, stdlib only. Used to fetch dictionaries; the index is built by the app's own builder.
- Disk space: the index is about 370 MB and the dictionary zips another 260 MB.
- Two macOS permissions: Screen Recording (required) and Accessibility (for the trigger).

## Install

```bash
git clone https://github.com/dcambur/yomi-overlay.git
cd yomi-overlay
./setup.sh
```

setup.sh does everything: creates a stable self-signed "Yomi Overlay Dev" signing certificate, runs npm install, downloads the freely licensed dictionaries via tools/fetch-dicts.py, builds index.db (takes a few minutes), packages and installs /Applications/Yomi Overlay.app, and opens the two Privacy panes for you. It's idempotent, so it's safe to re-run after moving the project or upgrading Electron; it only redoes what's missing.

Expect up to two password/confirmation dialogs the first time: one to trust the new certificate and one to let codesign use its key. That only happens once.

The OCR helper builds separately, since you'll rebuild it far more often than the rest:

```bash
ocr/build.sh
```

## Permissions

Screen Recording is required for all capture. Without it nothing works, and the app warns you at launch. Accessibility powers the global Shift/click trigger. Without that one the app silently degrades: Shift only registers while the mouse is moving. That failure mode leaves nothing in the logs, which is annoying, so the menu-bar item tells you when the permission is missing. Add /Applications/Yomi Overlay.app under System Settings → Privacy & Security → each list.

## Dictionaries

tools/fetch-dicts.py downloads the freely licensed set: Jitendex, JMnedict, KANJIDIC, and the JPDB and BCCWJ frequency lists. Commercial monolingual and pitch-accent dictionaries are neither fetched nor redistributed. If you own one, import it in Settings → Dictionaries, or drop its Yomitan .zip into data/dicts/ and rebuild:

```bash
tools/build-index.sh
```

The indexer classifies any zip by the banks it contains, so a dictionary you add gets picked up without editing the script.

## Using it

Launch from Spotlight. There's no Dock icon (LSUIElement); the 読 item in the menu bar is the way in. It has Settings… (⌘⌥S) for picking the target window and showing/hiding/reordering dictionaries, Restart capture, and Quit.

In the window picker, clicking an app follows whichever window that app is showing. Shift-click to pin one specific window instead. An app with no bundle id, such as a game run through CrossOver that the Dock shows as `Game.exe`, is listed and followed by that name.

Then read. Hold Shift and point, or click. The popup stays up after you release and closes once you move about 90px clear of it. There's also a hover mode (no modifier, dwell to fire) under Settings → Lookup.

## Anki

With Anki open (the AnkiConnect add-on installed, the [Lapis](https://github.com/donkuri/lapis) note type imported) and a deck chosen under Settings → Anki, every headword in the popup carries a small card mark. Click it and a Lapis note lands in that deck: the word, its reading with furigana, the sentence it was in with the word in bold, the popup's definitions, pitch accent, frequency, and a picture of that part of the page. A filled mark is a word already in the deck; clicking it twice removes the note. The note type is Lapis and only Lapis, by field name; [docs/ANKI.md](docs/ANKI.md) says which field gets what and why.

## Configuration

data/config.json is written on first launch; the defaults live in app/main/config.js. The Settings window covers the common keys, the rest are edit-and-restart:

- `target` — bundle id / window id of the app being read
- `interval` — seconds between capture passes (default 0.6)
- `trigger.mode` — `hold` (modifier + point) or `hover` (dwell). Default hold.
- `trigger.modifier` — shift, control, option, or command. Default shift.
- `trigger.hoverDelayMs` — dwell before a hover lookup fires (default 250)
- `engine` — auto, vision, or livetext. Default auto.
- `voting.passes` — re-OCR a static page N times and majority-vote per character (default 3; 1 disables)
- `voting.everyN` — vote on every Nth unchanged pass (default 2)
- `anki.url`, `anki.key` — where AnkiConnect listens (default `http://127.0.0.1:8765`) and its API key if you set one (default none). The deck, tags and picture switch are in Settings → Anki.

## Deploying a change

Quit the app and relaunch. That's it, no rebuild. The .app bundle contains only a loader that reads the real code out of the project directory and spawns yomi from it. This is also what keeps the macOS permission grants alive across code changes ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) section 6 explains how). Rebuilding yomi or index.db also just needs a restart.

## Troubleshooting

Nothing appears: check /tmp/yomi-overlay.log. The overlay hides itself after 8 seconds with no capture, and that's correct behavior when the target's Space isn't on screen. macOS doesn't composite an inactive Space, so there are literally no pixels to read.

Shift does nothing unless the mouse is moving: Accessibility isn't granted.

Geometry looks wrong, spans offset from the glyphs: don't guess at it. Run `./bin/yomi --dump /tmp/x.png` and look at the image, compare the `[win] target frame` line in the log against `./bin/yomi --list-all`, and check whether the target window is on the active Space. Sections 1–4 of [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) walk through each case.

"yomi not found": build it. If the path in the dialog isn't where the project actually lives, the loader resolved the wrong directory. Fix ~/Library/Application Support/Yomi Overlay/project-path, or set YOMI_OVERLAY_DIR.

Captures hang while you're testing: a running overlay holds a ScreenCaptureKit session, which stalls one-shot captures. Quit the app first.

## Development

Start with [docs/README.md](docs/README.md), which indexes the rest. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) documents the decisions that each cost a real bug to learn (stale fullscreen window bounds, cross-Space window selection, panel-chasing races, glyph-layer drift). Read it before changing things. [docs/CONVENTIONS.md](docs/CONVENTIONS.md) is house style.

Layout: ocr/Sources/ is the Swift capture and OCR helper. app/ is the Electron side, split into main/ (main process), renderer/ (the overlay window), preload/ (the IPC boundary), and shell/ (the loader). tools/ has the build scripts and test/ has the suites.

Tests: `test/run.sh` runs the everyday lanes without opening a window on your screen (the one visible sign is the app's own menu-bar icon while the real app is under test, about ten seconds), and `test/run.sh all` adds a first-run lane, a long-idleness lane with the app's clock moved, and a Spaces lane. The logic and page suites take a few seconds and need no permissions. The others run the real capture helper and the real app on an invisible display, so they need Screen Recording and the overlay stopped; a guard fails a lane whose windows reach your displays or take focus unannounced. `YOMI_BOOK=book.epub test/run.sh book` reads a real novel page by page through the real overlay, and `test/run.sh golden` is a byte-exact regression check over the OCR helper's output. See [test/README.md](test/README.md).

## Known gaps

- Per-glyph boxes are interpolated inside Vision's word-level boxes, so alignment is always a bit approximate.
- A word split across a line break can't be looked up as one unit.
- Anki notes carry no audio yet.
- Tategaki on real reader apps is young. It passes the DOM-truth test suite, but hasn't been validated much against real Kindle pages with furigana.

## License and credits

MIT, see [LICENSE](LICENSE). app/vendor/jp-verbs/ comes from [mistval/jp-verb-deconjugator](https://github.com/mistval/jp-verb-deconjugator) (MIT), verbatim except for one line that lets an adjective count as a finished deinflection — see [app/vendor/jp-verbs/PROVENANCE.md](app/vendor/jp-verbs/PROVENANCE.md). Vendoring it means the deinflector walks a real recursive rule table rather than a reimplementation, which is how 信じられている resolves to 信じる and 高くなかった to 高い.

No dictionary data is redistributed here. Jitendex, JMnedict and KANJIDIC carry their own licenses, and commercial dictionaries are yours to supply.

This is a personal-use tool. The loader-outside-the-bundle trick that keeps permissions alive isn't distribution-safe, and there's no notarization and no updater.
