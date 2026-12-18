// Parses arguments and dispatches; every subcommand lives in CLI/.

import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

@main
struct Main {
    static func main() async {
        let opts = parseArgs()

        // A plain CLI process has no window-server connection without this, and
        // capture aborts with CGS_REQUIRE_INIT. .accessory keeps it off the Dock.
        let nsApp = NSApplication.shared
        nsApp.setActivationPolicy(.accessory)

        // These run before any SCK call, which stalls without Screen Recording.
        if opts.checkPerm { runPermissionCheck() }
        if opts.requestPerm { runPermissionRequest() }
        if opts.quitAnki { await runQuitAnkiCommand() }
        if let imgPath = opts.imagePath { await runImageCommand(opts, path: imgPath) }
        if opts.events { await runEventsCommand(opts) }
        if opts.listAll { runListAllCommand() }

        do {
            let windows = try await targetWindows()
            if opts.list { runListCommand(windows) }

            // Watch mode waits for the window instead of exiting: an exit put the
            // supervisor into restart backoff, and the loop re-resolves the window anyway.
            guard !windows.isEmpty || opts.watch else {
                FileHandle.standardError.write(
                    "No matching window found. Use --list-all to see candidates.\n"
                        .data(using: .utf8)!)
                exit(1)
            }
            if windows.isEmpty {
                FileHandle.standardError.write(
                    "target has no window yet — watching until one appears\n"
                        .data(using: .utf8)!)
            }

            try await runWatchLoop(opts)
        } catch {
            FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
            exit(1)
        }
    }
}
