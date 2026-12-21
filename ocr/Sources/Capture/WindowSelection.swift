// Picks the window the user is reading and measures how much of it is visible.

import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

// Default target. --bundle/--window can point at any other window.
let defaultBundleIDs: Set<String> = ["com.amazon.Lassen", "com.amazon.Kindle"]

/// An exact window ID, or an app by bundle ID or by name (for bare executables).
/// IDs get reused, so a pinned ID must belong to the given app.
struct Target {
    var bundleIDs: Set<String> = defaultBundleIDs
    var appNames: Set<String> = []
    var windowID: CGWindowID? = nil
    /// Read whatever window is in front, of any app but this one's parent.
    var followsFront = false

    /// The windows this target means, out of every window there is.
    func windows(in all: [SCWindow]) -> [SCWindow] {
        if followsFront { return all.filter { !isOurs($0) } }
        guard let wid = windowID else { return all.filter(owns) }
        // `--window` on its own names no app: that window or nothing.
        let namesApp = bundleIDs != defaultBundleIDs || !appNames.isEmpty
        let pinned = all.filter { $0.windowID == wid && (!namesApp || owns($0)) }
        return pinned.isEmpty && namesApp ? all.filter(owns) : pinned
    }

    private func owns(_ w: SCWindow) -> Bool {
        guard let app = w.owningApplication else { return false }
        return bundleIDs.contains(app.bundleIdentifier)
            || appNames.contains(app.applicationName)
    }
}

var target = Target()

/// Our own windows (the popup, Settings) belong to the app that started us.
func isOurs(_ w: SCWindow) -> Bool {
    w.owningApplication?.processID == getppid()
}

/// The app owning the frontmost ordinary window that is not ours, by process id.
func frontmostPid(in infos: [[String: Any]]) -> pid_t? {
    let parent = getppid()
    for info in infos {
        guard (info[kCGWindowLayer as String] as? Int) == 0, !isTransparent(info),
            let pid = info[kCGWindowOwnerPID as String] as? Int, pid_t(pid) != parent,
            let r = windowRect(info), r.width > 200, r.height > 200
        else { continue }
        return pid_t(pid)
    }
    return nil
}

/// SCShareableContent with a deadline; discovery can stall just like capture.
func shareableContent(timeout: Double = sckDeadline) async throws -> SCShareableContent {
    try await withDeadline(timeout, orThrow: CaptureError.discoveryTimedOut(timeout)) {
        try await SCShareableContent.excludingDesktopWindows(
            false, onScreenWindowsOnly: false)
    }
}

/// Enumeration costs ~150 ms, so it is cached until the on-screen window set
/// changes. A timer alone would miss new windows that must be excluded.
private var cachedContent: SCShareableContent? = nil
private var cachedContentSig: UInt64 = 0
private var cachedContentAt = Date.distantPast
private let contentMaxAge: TimeInterval = 10

/// FNV-1a over on-screen window ids, front to back. Order counts because the
/// frontmost window is the one chosen.
func onScreenSignature(_ infos: [[String: Any]]) -> UInt64 {
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    for info in infos {
        let id = UInt64(UInt32(truncatingIfNeeded: (info[kCGWindowNumber as String] as? Int) ?? 0))
        for shift in stride(from: 0, to: 32, by: 8) {
            h = (h ^ ((id >> UInt64(shift)) & 0xff)) &* 0x100_0000_01b3
        }
    }
    return h
}

/// Cached content when the window set is unchanged, else a fresh enumeration.
func sharedContent(matching sig: UInt64) async throws -> SCShareableContent {
    if let c = cachedContent, sig == cachedContentSig,
        Date().timeIntervalSince(cachedContentAt) < (isCurrent(c) ? contentMaxAge : 1)
    {
        return c
    }
    return try await refreshedContent(sig: sig)
}

/// Does the enumeration (it lags 0.2-0.3 s) know every on-screen window and
/// display? One it misses ends up in every capture.
func isCurrent(_ content: SCShareableContent) -> Bool {
    let known = Set(content.windows.map { Int($0.windowID) })
    let shown =
        CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)
        as? [[String: Any]] ?? []
    return displayFrames().allSatisfy { now in content.displays.contains { $0.frame == now } }
        && shown.allSatisfy { known.contains($0[kCGWindowNumber as String] as? Int ?? 0) }
}

/// Fresh enumeration, adopted as the cache. The window-scoped fallback needs a
/// current SCWindow handle.
@discardableResult
func refreshedContent(sig: UInt64? = nil) async throws -> SCShareableContent {
    let c = try await shareableContent()
    cachedContent = c
    // The -3811 fallback passes no signature; keeping the old one avoids a second
    // enumeration every pass.
    if let sig { cachedContentSig = sig }
    cachedContentAt = Date()
    return c
}

/// The chosen window with its frame from this pass's CGWindowList. The cached
/// SCWindow.frame can be stale, so `window` is only a capture handle.
struct TargetWindow {
    let window: SCWindow
    let frame: CGRect
    let content: SCShareableContent
    var windowID: CGWindowID { window.windowID }
    /// Frame-local regions covered by other windows, measured with `frame`.
    var covers: [CGRect] = []
}

func targetWindows(in content: SCShareableContent) -> [SCWindow] {
    // Skip tiny helper/utility windows; the reader window is the big one.
    target.windows(in: content.windows).filter {
        $0.frame.width > 200 && $0.frame.height > 200
    }
    .sorted { a, b in
        // Visible windows first, then largest — capture of a window on an
        // inactive Space returns stale or empty frames.
        if a.isOnScreen != b.isOnScreen { return a.isOnScreen }
        return (a.frame.width * a.frame.height) > (b.frame.width * b.frame.height)
    }
}

func targetWindows() async throws -> [SCWindow] {
    // Includes off-screen windows so one on another Space is still found.
    targetWindows(in: try await shareableContent())
}

/// The window to capture this pass, or nil. With several app windows the
/// frontmost on-screen one wins; size or sticky picking chose the wrong one.
func chooseWindow() async throws -> TargetWindow? {
    // The on-screen list is the authority: SCWindow.isOnScreen can be true for a
    // window on another Space.
    let infos =
        CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    var rank: [CGWindowID: Int] = [:]
    // Frames from this list, not the cached SCWindow, so moves show up at once.
    var frames: [CGWindowID: CGRect] = [:]
    var floating: Set<CGWindowID> = []
    for (i, info) in infos.enumerated() {
        guard let id = info[kCGWindowNumber as String] as? Int else { continue }
        rank[CGWindowID(id)] = i
        if (info[kCGWindowLayer as String] as? Int) != 0 { floating.insert(CGWindowID(id)) }
        if !isTransparent(info), let r = windowRect(info) { frames[CGWindowID(id)] = r }
    }

    let content = try await sharedContent(matching: onScreenSignature(infos))
    // Following the front window narrows to the app that owns it.
    let frontPid = target.followsFront ? frontmostPid(in: infos) : nil
    if target.followsFront, frontPid == nil { return nil }
    let windows = target.windows(in: content.windows).filter {
        frontPid == nil || $0.owningApplication?.processID == frontPid
    }
    guard !windows.isEmpty else { return nil }

    // Windows on other Spaces get parked mostly off-screen, and capture ignores
    // windows on top, so at least half the window must really be visible.
    let live: [TargetWindow] = windows.compactMap { w in
        // Skip tiny helper/utility windows; the reader window is the big one.
        guard rank[w.windowID] != nil, let f = frames[w.windowID],
            f.width > 200, f.height > 200,
            visibleFraction(of: w.windowID, frame: f, in: infos, rank: rank) >= 0.5
        else { return nil }
        return TargetWindow(window: w, frame: f, content: content)
    }
    // An invisible window of the app's own in front of its page has nothing to
    // read. Followed only when the app shows no other.
    let solid = live.filter {
        !pointerPasses(through: $0.windowID, over: $0.frame, in: infos, rank: rank)
    }
    let candidates = solid.isEmpty ? live : solid
    // A floating window of the app's own (picture in picture, a palette) is what
    // the user is reading only if it hides the page, as a game over its launcher.
    let beside = { (w: TargetWindow) in
        floating.contains(w.windowID)
            && candidates.contains { page in
                let hidden = w.frame.intersection(page.frame)
                return !floating.contains(page.windowID)
                    && hidden.width * hidden.height < page.frame.width * page.frame.height / 2
            }
    }
    guard
        var chosen = candidates.filter({ !beside($0) })
            .min(by: { rank[$0.windowID] ?? .max < rank[$1.windowID] ?? .max })
    else { return nil }
    // The consumer gets the covered regions so it can refuse lookups behind them.
    chosen.covers = occluders(
        of: chosen.windowID, frame: chosen.frame,
        in: infos, rank: rank)
    return chosen
}

/// Visible share of a window (on a display, not covered), sampled on a grid so
/// overlaps don't double-count. Measured against the display when it is smaller.
func visibleFraction(
    of id: CGWindowID, frame f: CGRect,
    in infos: [[String: Any]], rank: [CGWindowID: Int]
) -> CGFloat {
    let displays = displayFrames()
    guard f.width > 0, f.height > 0, !displays.isEmpty else { return 1 }
    let covered = occluders(of: id, frame: f, in: infos, rank: rank)
    let steps = 20
    var shown = 0
    for i in 0..<steps {
        let x = f.minX + (CGFloat(i) + 0.5) * f.width / CGFloat(steps)
        for j in 0..<steps {
            let p = CGPoint(x: x, y: f.minY + (CGFloat(j) + 0.5) * f.height / CGFloat(steps))
            guard displays.contains(where: { $0.contains(p) }) else { continue }
            if covered.contains(where: { $0.contains(p) }) { continue }
            shown += 1
        }
    }
    let area = f.width * f.height
    let screen = displays.filter { $0.intersects(f) }.map { $0.width * $0.height }.max()
    return CGFloat(shown) / CGFloat(steps * steps) * area / min(area, screen ?? area)
}

/// Active display bounds, top-left origin like window frames. CoreGraphics,
/// not NSScreen, because this runs off the main thread.
func displayFrames() -> [CGRect] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).map { CGDisplayBounds($0) }
}

/// Parts of window `id` covered by other windows, in screen points. Only layer 0
/// counts: the menu bar, Dock and our own panel sit above every window.
func occluders(
    of id: CGWindowID, frame: CGRect,
    in infos: [[String: Any]], rank: [CGWindowID: Int]
) -> [CGRect] {
    guard let mine = rank[id] else { return [] }
    var out: [CGRect] = []
    // The list is front to back, so everything ahead of the target is on top.
    for info in infos.prefix(mine) {
        guard (info[kCGWindowLayer as String] as? Int) == 0, !isTransparent(info),
            let n = info[kCGWindowNumber as String] as? Int, let r = windowRect(info)
        else { continue }
        let hit = r.intersection(frame)
        if !hit.isNull, hit.width > 1, hit.height > 1,
            !pointerPasses(through: CGWindowID(n), over: hit, in: infos, rank: rank)
        {
            out.append(hit)
        }
    }
    return out
}

func isTransparent(_ info: [String: Any]) -> Bool {
    ((info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) <= 0.05
}

/// Does a click over most of `r` pass through window `id`? Clear windows report
/// full alpha but still let clicks through.
func pointerPasses(
    through id: CGWindowID, over r: CGRect,
    in infos: [[String: Any]], rank: [CGWindowID: Int]
) -> Bool {
    guard let i = rank[id] else { return false }
    let above = i > 0 ? infos[i - 1][kCGWindowNumber as String] as? Int ?? 0 : 0
    // AppKit's question, so AppKit's thread and its bottom-left origin.
    let ask = {
        MainActor.assumeIsolated {
            let top = NSScreen.screens.first?.frame.height ?? 0
            let thirds: [CGFloat] = [1 / 6, 1 / 2, 5 / 6]
            let hits = thirds.flatMap { x in thirds.map { y in (x, y) } }.filter { x, y in
                NSWindow.windowNumber(
                    at: NSPoint(x: r.minX + x * r.width, y: top - (r.minY + y * r.height)),
                    belowWindowWithWindowNumber: above) == Int(id)
            }
            return hits.count < 5
        }
    }
    return Thread.isMainThread ? ask() : DispatchQueue.main.sync(execute: ask)
}

/// Is the last captured window still visible? CGWindowList only (~0.5 ms), so it
/// runs between passes and hides the overlay as soon as the user leaves.
func stillVisible(_ id: CGWindowID) -> Bool {
    let infos =
        CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]] ?? []
    var rank: [CGWindowID: Int] = [:]
    for (i, info) in infos.enumerated() {
        if let n = info[kCGWindowNumber as String] as? Int { rank[CGWindowID(n)] = i }
    }
    // Off the active Space entirely: the window server stops listing it.
    guard
        let info = infos.first(where: {
            ($0[kCGWindowNumber as String] as? Int).map(CGWindowID.init) == id
        }), let frame = windowRect(info)
    else { return false }
    return visibleFraction(of: id, frame: frame, in: infos, rank: rank) >= 0.5
}

/// Bounds of a CGWindowList entry, top-left origin. Values bridge as NSNumber;
/// casting to [String: CGFloat] silently yields nil.
func windowRect(_ info: [String: Any]) -> CGRect? {
    guard let b = info[kCGWindowBounds as String] as? [String: Any],
        let x = (b["X"] as? NSNumber)?.doubleValue,
        let y = (b["Y"] as? NSNumber)?.doubleValue,
        let w = (b["Width"] as? NSNumber)?.doubleValue,
        let h = (b["Height"] as? NSNumber)?.doubleValue,
        w > 0, h > 0
    else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}
