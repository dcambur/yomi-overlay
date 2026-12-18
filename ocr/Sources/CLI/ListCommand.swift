// The window-enumeration commands: --list-all and --list.

import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

/// --list-all: every capturable window as JSON, for the settings picker.
func runListAllCommand() -> Never {
    // CGWindowList, not SCK: it is fast and works without Screen Recording
    // permission. Not on-screen-only, so windows on other Spaces can be picked.
    let info =
        CGWindowListCopyWindowInfo(
            [.optionAll, .excludeDesktopElements],
            kCGNullWindowID) as? [[String: Any]] ?? []
    var onScreen: [Int: [String: Any]] = [:]
    for w in CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID) as? [[String: Any]] ?? []
    {
        if let id = w[kCGWindowNumber as String] as? Int { onScreen[id] = w }
    }

    // pid -> LaunchServices app. Pids with none (window server, agents) are
    // skipped; apps with no bundle id (CrossOver .exe) are kept.
    var appFor: [pid_t: NSRunningApplication] = [:]
    for a in NSWorkspace.shared.runningApplications { appFor[a.processIdentifier] = a }

    var items: [String] = []
    for listed in info {
        // Prefer the on-screen list's entry: the full list may hold a stale position.
        let wid = listed[kCGWindowNumber as String] as? Int ?? 0
        let w = onScreen[wid] ?? listed
        // Bounds bridge as NSNumber; casting to [String: CGFloat] yields nil.
        guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
            let bounds = w[kCGWindowBounds as String] as? [String: Any],
            let width = (bounds["Width"] as? NSNumber)?.doubleValue,
            let height = (bounds["Height"] as? NSNumber)?.doubleValue,
            width >= 300, height >= 200
        else { continue }
        guard let app = appFor[pid] else { continue }
        let bid = app.bundleIdentifier ?? ""
        if bid.hasPrefix("com.apple.dock") { continue }
        // localizedName, not kCGWindowOwnerName: the owner name is cut at 31 bytes,
        // and --app matches the full name.
        let owner = app.localizedName ?? w[kCGWindowOwnerName as String] as? String ?? "?"
        let title = w[kCGWindowName as String] as? String ?? ""
        let ox = (bounds["X"] as? NSNumber)?.doubleValue ?? 0
        let oy = (bounds["Y"] as? NSNumber)?.doubleValue ?? 0
        items.append(
            """
            {"id":\(wid),"bundle":"\(jsonEscape(bid))",\
            "app":"\(jsonEscape(owner))","title":"\(jsonEscape(title))",\
            "x":\(Int(ox)),"y":\(Int(oy)),\
            "width":\(Int(width)),"height":\(Int(height)),\
            "path":"\(jsonEscape(app.bundleURL?.path ?? ""))",\
            "regular":\(app.activationPolicy == .regular),\
            "onScreen":\(onScreen[wid] != nil)}
            """)
    }
    print("[\(items.joined(separator: ","))]")
    exit(0)
}

/// --list: the target's matching windows.
func runListCommand(_ windows: [SCWindow]) -> Never {
    if windows.isEmpty {
        print("no matching windows found")
    } else {
        for w in windows {
            let title = w.title ?? "(untitled)"
            print("id=\(w.windowID)  \(Int(w.frame.width))x\(Int(w.frame.height))  \(title)")
        }
    }
    exit(windows.isEmpty ? 1 : 0)
}
