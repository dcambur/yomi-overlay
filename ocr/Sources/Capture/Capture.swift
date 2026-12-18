// Captures only the target window: the filter is built from one SCWindow, and
// with no target window the tool exits instead of capturing anything broader.

import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

enum CaptureError: Error, CustomStringConvertible {
    case timedOut(Double)
    case discoveryTimedOut(Double)
    case noDisplay
    var description: String {
        switch self {
        case .timedOut(let s):
            return "capture timed out after \(s)s — this happens when the target is in "
                + "native fullscreen on another Space. Exit fullscreen (green button / "
                + "ctrl-cmd-F) and retry."
        case .discoveryTimedOut(let s):
            return "window discovery (SCShareableContent) stalled for \(s)s"
        case .noDisplay:
            return "no display contains the target window"
        }
    }
}

/// A captured frame plus the screen region it covers. Fallback filters return a
/// display-sized image with the window inside it, so both are needed to map glyphs.
struct Capture {
    let image: CGImage
    /// Rect the image's normalised coordinates scale against: the display.
    let region: CGRect
    /// Where in the image the window was drawn, in points (see `contentRect`).
    let inset: CGPoint
    /// The window's true on-screen origin (see `trueOrigin`).
    let origin: CGPoint
    /// The window's true size, measured from the capture.
    let size: CGSize

    /// Image coordinates to window-local ones.
    var geometry: Geometry {
        Geometry(region: region, window: region.offsetBy(dx: inset.x, dy: inset.y))
    }
}

/// Where the window is in a capture, measured from opaque pixels. macOS 15 adds a
/// ~27pt shadow, so only alpha >= 128 counts. Reported frames can be stale.
func contentRect(_ image: CGImage, scale: CGFloat) -> CGRect? {
    guard let data = image.dataProvider?.data as Data?, scale > 0 else { return nil }
    let bpr = image.bytesPerRow
    let bpp = max(1, image.bitsPerPixel / 8)
    guard bpp >= 4 else { return nil }
    let (w, h) = (image.width, image.height)
    let alpha = alphaByte(image)
    return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> CGRect? in
        func opaque(_ x: Int, _ y: Int) -> Bool {
            let i = y * bpr + x * bpp
            guard i + 3 < raw.count else { return false }
            guard let a = alpha else {
                return raw[i] != 0 || raw[i + 1] != 0 || raw[i + 2] != 0 || raw[i + 3] != 0
            }
            return raw[i + a] >= 128
        }
        var (minX, minY, maxX, maxY) = (Int.max, Int.max, -1, -1)
        let step = 8  // coarse: a few thousand samples, not eleven million
        for y in stride(from: 0, to: h, by: step) {
            for x in stride(from: 0, to: w, by: step) where opaque(x, y) {
                minX = min(minX, x)
                minY = min(minY, y)
                maxX = max(maxX, x)
                maxY = max(maxY, y)
            }
        }
        guard maxX > 0, maxY > 0 else { return nil }
        // The grid can miss up to `step` pixels per edge. The leading edges place
        // every glyph, so they are walked back exactly.
        let columns = Array(stride(from: minX, through: maxX, by: step))
        let rows = Array(stride(from: minY, through: maxY, by: step))
        while minY > 0, columns.contains(where: { opaque($0, minY - 1) }) { minY -= 1 }
        while minX > 0, rows.contains(where: { opaque(minX - 1, $0) }) { minX -= 1 }
        return CGRect(
            x: CGFloat(minX) / scale, y: CGFloat(minY) / scale,
            width: CGFloat(min(maxX + step, w) - minX) / scale,
            height: CGFloat(min(maxY + step, h) - minY) / scale)
    }
}

/// Which byte of a 4-byte pixel holds alpha, or nil when the image has none.
func alphaByte(_ image: CGImage) -> Int? {
    let little = image.byteOrderInfo == .order32Little
    switch image.alphaInfo {
    case .premultipliedFirst, .first: return little ? 3 : 0
    case .premultipliedLast, .last: return little ? 0 : 3
    default: return nil
    }
}

/// How long a ScreenCaptureKit call may take. Both capture and discovery can
/// stall, e.g. on a fullscreen window on another Space.
let sckDeadline: Double = 12

/// `work`'s result, or `timedOut` once `seconds` pass. Not a task group: SCK calls
/// ignore cancellation, so a group would wait for the stalled call anyway.
func withDeadline<T>(
    _ seconds: Double, orThrow timedOut: Error,
    _ work: @escaping () async throws -> T
) async throws -> T {
    let once = ResumeOnce()
    return try await withCheckedThrowingContinuation { cont in
        let deadline = Task {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if once.claim() { cont.resume(throwing: timedOut) }
        }
        Task {
            do {
                let value = try await work()
                if once.claim() { cont.resume(returning: value) }
            } catch {
                if once.claim() { cont.resume(throwing: error) }
            }
            deadline.cancel()
        }
    }
}

/// Lets exactly one of two racers resume a continuation.
final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// The capture with a deadline, so a stalled screenshot fails only this pass.
func capture(_ target: TargetWindow, timeout: Double = sckDeadline) async throws -> Capture {
    try await withDeadline(timeout, orThrow: CaptureError.timedOut(timeout)) {
        try await captureOnce(target: target)
    }
}

private func shoot(_ filter: SCContentFilter) async throws -> CGImage {
    let config = SCStreamConfiguration()
    // Scale from the filter, not NSScreen: AppKit without NSApplication aborts
    // with CGS_REQUIRE_INIT.
    let scale = CGFloat(filter.pointPixelScale)
    config.width = Int(filter.contentRect.width * scale)
    config.height = Int(filter.contentRect.height * scale)
    config.showsCursor = false
    config.captureResolution = .best
    return try await SCScreenshotManager.captureImage(
        contentFilter: filter, configuration: config)
}

/// The window's true origin. Fullscreen windows keep reporting their old rect, so
/// content covering a whole display takes its origin. Off-display parts are cropped.
func trueOrigin(frame: CGRect, measured: CGSize?, display: SCDisplay) -> CGPoint {
    guard let m = measured else { return frame.origin }
    if abs(m.width - display.frame.width) <= 4, abs(m.height - display.frame.height) <= 4 {
        return display.frame.origin
    }
    return CGPoint(
        x: max(frame.minX, display.frame.minX), y: max(frame.minY, display.frame.minY))
}

func captureOnce(target: TargetWindow) async throws -> Capture {
    let window = target.window
    // Display filter with every other window excluded. A window-scoped filter would
    // scale into the reported rect, which is stale after going fullscreen.
    let content = target.content
    let frame = target.frame
    guard let display = displayShowing(frame, in: content) else {
        throw CaptureError.noDisplay
    }

    func finish(_ image: CGImage, scale: CGFloat, display: SCDisplay) -> Capture {
        let measured = contentRect(image, scale: scale)
        return Capture(
            image: image,
            region: display.frame,
            inset: measured?.origin ?? .zero,
            origin: trueOrigin(frame: frame, measured: measured?.size, display: display),
            size: measured?.size ?? frame.size)
    }

    do {
        let others = content.windows.filter { $0.windowID != window.windowID }
        let filter = SCContentFilter(display: display, excludingWindows: others)
        return finish(
            try await shoot(filter), scale: CGFloat(filter.pointPixelScale),
            display: display)
    } catch {
        // Some fullscreen Spaces refuse the display filter (-3811). This filter uses
        // the SCWindow's own rect, so re-enumerate to avoid a stale cached handle.
        let fresh = try await refreshedContent()
        let w = fresh.windows.first { $0.windowID == window.windowID } ?? window
        let d = displayShowing(frame, in: fresh) ?? display
        let filter = SCContentFilter(display: d, including: [w])
        return finish(
            try await shoot(filter), scale: CGFloat(filter.pointPixelScale),
            display: d)
    }
}

/// The display most of the window is on; capturing it from another display fails.
func displayShowing(_ frame: CGRect, in content: SCShareableContent) -> SCDisplay? {
    func area(_ d: SCDisplay) -> CGFloat {
        let r = d.frame.intersection(frame)
        return r.width * r.height
    }
    return content.displays.max { area($0) < area($1) }
}

/// Hash of every pixel, to skip recognition on an unchanged page. Sampling
/// missed one-glyph changes; the full hash costs ~4 ms against ~1 s of OCR.
func frameHash(_ image: CGImage) -> UInt64 {
    guard let data = image.dataProvider?.data as Data? else { return 0 }
    let bpr = image.bytesPerRow
    let rowBytes = min(bpr, image.width * max(1, image.bitsPerPixel / 8))
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        guard let base = raw.baseAddress else { return }
        for y in 0..<image.height {
            // Pixels only: row padding may be uninitialised.
            let start = y * bpr
            let end = min(start + rowBytes, raw.count)
            var i = start
            while i + 8 <= end {
                let word = base.loadUnaligned(fromByteOffset: i, as: UInt64.self)
                h = (h ^ word) &* 0x100_0000_01b3
                i += 8
            }
            while i < end {
                h = (h ^ UInt64(base.load(fromByteOffset: i, as: UInt8.self))) &* 0x100_0000_01b3
                i += 1
            }
        }
    }
    return h
}
