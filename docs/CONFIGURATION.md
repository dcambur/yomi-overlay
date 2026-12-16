# Configuration

Settings covers what most people change. Everything is stored in `config.json`, and a few options can only be changed there. Quit the app, edit the file, then open it again.

The file is in `~/Library/Application Support/Yomi Overlay/`, or in `data/` if you built from source. It only holds what you have changed; the defaults are in [app/main/config.js](../app/main/config.js).

| Key | What it does | Default |
|---|---|---|
| `target` | the app or window being read; set by the picker in Settings | none chosen |
| `interval` | seconds between captures | `0.6` |
| `trigger.mode` | `hold` a key and point, or `hover` without one | `hold` |
| `trigger.modifier` | `shift`, `control`, `option` or `command` | `shift` |
| `trigger.hoverDelayMs` | how long the mouse rests before a hover look-up | `250` |
| `engine` | `auto`, `vision` or `livetext` | `auto` |
| `voting.passes` | how many times a still page is read, so one misread character is outvoted; `1` turns this off | `3` |
| `voting.everyN` | vote on every Nth capture of a page that hasn't changed | `2` |
| `anki.url` | where AnkiConnect listens | `http://127.0.0.1:8765` |
| `anki.key` | AnkiConnect's API key, if you set one | none |

## If you built from source

- **"yomi not found"**: run `ocr/build.sh`. If the path in the message is wrong, fix `~/Library/Application Support/Yomi Overlay/project-path` or set `YOMI_OVERLAY_DIR`.
- **A new dictionary**: import it in Settings, or put the `.zip` in `data/dicts/` and run `tools/build-index.sh`.
- **`bin/yomi` hangs when you run it yourself**: quit the app first. Only one of them can capture at a time.
