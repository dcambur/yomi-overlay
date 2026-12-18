// --events: streams the lookup key's state, which the click-through,
// non-focusable overlay panel cannot see itself.

import AppKit
import CoreGraphics
import Foundation

/// How often the key is read.
private let pollMS = 30

/// Streams lookup-key presses and releases as NDJSON. Polled, because a global
/// NSEvent monitor needs an NSApplication event loop this process doesn't run.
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
        // Cocoa coords are bottom-left origin; the pipeline uses top-left.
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
        // Edges only. A press combined with another modifier is a shortcut (⌘⇧4),
        // not a lookup.
        if !down { emit("release") } else if held == flag { emit("modifier") }
    }
    timer.resume()

    // activeSpaceDidChangeNotification never arrives in a windowless process, so
    // the watch loop detects Space changes instead (see stillVisible).
    return timer
}

/// --events: start reading the key, then park until the app is gone.
func runEventsCommand(_ opts: Options) async -> Never {
    let timer = streamEvents(modifier: opts.modifier)
    // Exit when the app closes our stdin. This process only writes on a press,
    // so it would never get a SIGPIPE and could outlive a killed app.
    let appGone = Thread {
        while readLine() != nil {}
        exit(0)
    }
    appGone.name = "events-stdin"
    appGone.start()
    // Park forever; sleeping keeps the main queue draining without run-loop calls
    // that Swift 6 forbids in async code.
    while true {
        try? await Task.sleep(nanoseconds: 3_600_000_000_000)
    }
    timer.cancel()
    exit(0)
}
