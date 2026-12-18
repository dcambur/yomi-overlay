// --quit-anki: ask Anki to quit, the way ⌘Q does, and wait until it has.

import AppKit
import Foundation

/// Anki loads add-ons only at startup. terminate() lets Anki save or ask first,
/// and needs no Automation permission.
func runQuitAnkiCommand() async -> Never {
    let running = NSWorkspace.shared.runningApplications.filter {
        $0.bundleURL?.lastPathComponent == "Anki.app"
    }
    for app in running { app.terminate() }
    // A sync on the way out takes a few seconds; a dialog, as long as the user.
    let deadline = Date().addingTimeInterval(20)
    while Date() < deadline {
        if running.allSatisfy({ kill($0.processIdentifier, 0) != 0 }) { exit(0) }
        try? await Task.sleep(nanoseconds: 200_000_000)
    }
    exit(1)
}
