// --events: is the lookup key held? Nothing here touches capture or
// recognition; it exists because the overlay panel cannot see the key itself.

import AppKit
import CoreGraphics
import Foundation

/// How often the key is read. A press waits half of this on average.
private let pollMS = 30

/// Streams presses of the lookup key and their release as NDJSON.
///
/// The overlay cannot see these itself: it is focusable:false (so the target keeps
/// keyboard focus) and click-through (so page turns still work), which means
/// only mouse-move messages ever reach it. Reading the key here is what lets a
/// lookup fire without the cursor having to move.
///
/// The key's state is polled, not listened for. A global NSEvent monitor needs
/// NSApplication's event loop, which this process does not run: it delivered 0
/// of 2 presses, and 0 of 19 clicks, which need no permission. The state needs
/// none either, and caught both presses (measured 2026-12-16, macOS 27).
func streamEvents(modifier: String) -> DispatchSourceTimer {
    let flag: CGEventFlags
    switch modifier {
    case "control", "ctrl": flag = .maskControl
    case "option", "alt": flag = .maskAlternate
    case "command", "cmd": flag = .maskCommand
    default: flag = .maskShift
    }
    let anyModifier: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand]
    // Held since before the start is not a press.
    var wasDown = CGEventSource.flagsState(.combinedSessionState).contains(flag)

    func emit(_ type: String) {
        // Cocoa screen coords are bottom-left origin; convert to the top-left
        // origin every other part of this pipeline uses.
        let p = NSEvent.mouseLocation
        let screenHeight = NSScreen.screens.first?.frame.height ?? 0
        let y = screenHeight - p.y
        print("{\"type\":\"\(type)\",\"x\":\(Int(p.x)),\"y\":\(Int(y))}")
        fflush(stdout)
    }

    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.schedule(
        deadline: .now(), repeating: .milliseconds(pollMS), leeway: .milliseconds(10))
    timer.setEventHandler {
        let held = CGEventSource.flagsState(.combinedSessionState).intersection(anyModifier)
        let down = held.contains(flag)
        defer { wasDown = down }
        guard down != wasDown else { return }
        // Both edges, not repeats: a press made while the overlay is hidden
        // waits for it, and only for as long as the key is held. A press that
        // joins another modifier is a shortcut (⌘⇧4), not a lookup.
        if !down { emit("release") } else if held == flag { emit("modifier") }
    }
    timer.resume()

    // No Space-change notification here, though this is where one belongs:
    // NSWorkspace.activeSpaceDidChangeNotification never arrives in a process
    // with no windows of its own (measured — didActivateApplication arrives on
    // the same observer, through the same parking, several times a minute;
    // activeSpaceDidChange did not fire on a real swipe). The watch loop
    // notices instead, between captures — see stillVisible().
    return timer
}

/// --events: start reading the key, then park until the app is gone.
func runEventsCommand(_ opts: Options) async -> Never {
    let timer = streamEvents(modifier: opts.modifier)
    // Nothing is written to this stdin; it ends when the app's end of the pipe
    // closes, however the app went. The watch loop needs no such check — it
    // writes every pass, and its next line to a dead app is a SIGPIPE
    // (measured 0.61 s at --interval 0.6) — but this process writes only on a
    // press. A SIGKILLed app left it running under launchd: five found after a
    // day of test runs, 1h20m-1h51m old.
    let appGone = Thread {
        while readLine() != nil {}
        exit(0)
    }
    appGone.name = "events-stdin"
    appGone.start()
    // Park the task forever. Sleeping keeps the main queue draining, without
    // the run-loop calls that Swift 6 forbids in an async context.
    while true {
        try? await Task.sleep(nanoseconds: 3_600_000_000_000)
    }
    timer.cancel()
    exit(0)
}
