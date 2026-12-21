# Yomi Overlay

A Japanese popup dictionary for any window on your Mac. Hold Shift, point at a word, and read what it means.

**[Download the latest version](https://github.com/dcambur/yomi-overlay/releases/latest)** or [try the popup in your browser](https://dcambur.github.io/yomi-overlay/) first.

<img src="docs/demo.gif" width="702" alt="Shift and point at words in a vertical Japanese page: popups show the Jitendex entries for 暮方, 剥げた (deinflected to 剥げる), 円柱 and 蟋蟀">

Browser extensions can't see into Kindle, a manga reader or a game. This app looks at the window's pixels instead and reads them with Apple's text recognition, on your Mac. If you can see the text, you can look it up. Vertical and horizontal pages both work, with or without furigana.

It uses Yomitan's dictionary files, and the results should feel familiar if you come from there: 信じられている finds 信じる, and わかる shows 分かる, 解る and 判る as separate words.

## Install

You need a Mac with Apple silicon (M1 or newer) and macOS 15 Sequoia or later. macOS 14 Sonoma should work too, but isn't tested yet.

1. Download the DMG from the [latest release](https://github.com/dcambur/yomi-overlay/releases/latest).
2. Drag the app to Applications and open it.
3. Follow the setup window. It asks for Screen Recording, gets you a dictionary and lets you pick the window you read in. It can install Anki too, if you want cards.

If macOS offers to quit the app after you turn on Screen Recording, choose Later. No restart is needed.

There is no automatic updater. To update, download the new DMG and replace the app. Your settings and dictionaries stay.

## Reading

Open the window you picked, hold Shift and point. The popup stays open when you let go of the key, so you can scroll it, and closes when the mouse moves away.

You can pick an app, or **Active window**, which reads whichever window is in front, in any app. Switch apps and it follows. The app's own windows are never read.

The app has no Dock icon. Look for 読 in the menu bar:

- The top line says what it is doing, and anything missing (a window, a dictionary, Screen Recording) is listed under it with a link to fix it.
- **Read from** switches between the apps you have read from, in one click. **Choose another window…** opens the full list in Settings.
- **Settings…** (⌘⌥S) changes the window, the dictionaries and their order, the key, and Anki. You can also turn the key off and look words up by resting the mouse on them.
- **Restart capture** is the first thing to try if the popup stops appearing.

## Dictionaries

The app comes without any. Setup and Settings can download the free ones: Jitendex (Japanese to English), JMnedict for names, KANJIDIC for kanji, and the JPDB and BCCWJ frequency lists. With all of them installed, they take about 450 MB of disk space.

You can also import any Yomitan dictionary you own as a `.zip`, including monolingual and pitch accent ones.

## Anki

Pick a deck in Settings → Anki, and every word in the popup gets a small card button. Click it to make a card with the reading, the sentence, the definitions, the frequency and a picture of the page. Click twice on a filled one to delete the card.

Anki has to be open, with the AnkiConnect add-on and the [Lapis](https://github.com/donkuri/lapis) note type. Setup installs both. Other note types aren't supported. [docs/ANKI.md](docs/ANKI.md) lists what goes in each field.

## When something is wrong

- **No popup.** Check that the 読 menu shows the right window and that Screen Recording is on. The window also has to be on the Space you're looking at.
- **"Starting capture…" stays for a while.** macOS prepares its text recognition on the first run and after updates. It can take a minute.
- **Anything else.** [Open an issue](https://github.com/dcambur/yomi-overlay/issues) and attach `~/Library/Logs/Yomi Overlay/yomi-overlay.log`. It names the app you were reading, but not the text.

Known gaps: a word split across two lines can't be looked up whole, the highlight can sit slightly off the letters, and Anki cards have no audio.

## Building from source

You need the Xcode command line tools (`xcode-select --install`), CMake, Node.js and Python 3.8 or later.

```bash
git clone https://github.com/dcambur/yomi-overlay.git
cd yomi-overlay
./setup.sh
ocr/build.sh
```

`setup.sh` creates a local signing certificate, so macOS may ask for your password once or twice. It then downloads the free dictionaries and installs the app. Running it again is safe.

The installed app loads its code from your checkout, so after a change you only quit and reopen it. Run `test/run.sh` before sending a pull request. [docs/README.md](docs/README.md) says what to read first, and [docs/CONFIGURATION.md](docs/CONFIGURATION.md) covers the options that aren't in Settings.

## License

GPL-3.0, see [LICENSE](LICENSE). Dictionary import and lookup come from [hoshidicts](https://github.com/Manhhao/hoshidicts) by Manhhao, also GPL-3.0; it and the libraries it bundles are listed in [THIRD-PARTY.md](THIRD-PARTY.md). The dictionaries have their own licenses and aren't part of this repository. Stroke order, an optional download, comes from [KanjiVG](https://kanjivg.tagaini.net) by Ulrich Apel, under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
