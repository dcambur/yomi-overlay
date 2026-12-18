// The NDJSON contract with the overlay. stdout is data; stderr is diagnostics.

import CoreGraphics
import Foundation

/// True when a string needs no JSON escaping, so the common case (plain
/// Japanese) skips allocating a copy.
private func jsonClean(_ s: String) -> Bool {
    for u in s.unicodeScalars {
        if u == "\"" || u == "\\" || u.value < 0x20 { return false }
    }
    return true
}

func jsonEscape(_ s: String) -> String {
    if jsonClean(s) { return s }
    var out = ""
    out.reserveCapacity(s.unicodeScalars.count + 8)
    for u in s.unicodeScalars {
        switch u {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\t": out += "\\t"
        case "\r": out += "\\r"
        default:
            if u.value < 0x20 {
                out += String(format: "\\u%04x", u.value)
            } else {
                out.unicodeScalars.append(u)
            }
        }
    }
    return out
}

/// Covered parts of `f` in frame-local points. Sent with every heartbeat too:
/// cover can change while the target's pixels don't.
func coversJSON(_ covers: [CGRect], frame f: CGRect) -> String {
    let items = covers.compactMap { r -> String? in
        let hit = r.intersection(f)
        guard !hit.isNull, hit.width > 1, hit.height > 1 else { return nil }
        let pos =
            "\"x\":\(Int((hit.minX - f.minX).rounded(.down))),"
            + "\"y\":\(Int((hit.minY - f.minY).rounded(.down)))"
        let size = "\"w\":\(Int(hit.width.rounded(.up))),\"h\":\(Int(hit.height.rounded(.up)))"
        return "{" + pos + "," + size + "}"
    }
    return "[\(items.joined(separator: ","))]"
}

/// Tells the consumer the target is not visible, as opposed to a wedged watcher.
func emitIdle(json: Bool) {
    guard json else { return }
    print("{\"idle\":true}")
    fflush(stdout)
}

/// The "nothing new" line. Carries frame and covers, which can move while the
/// text does not.
func heartbeatJSON(frame f: CGRect, covers: [CGRect]) -> String {
    let frameJson =
        "{\"x\":\(Int(f.origin.x)),\"y\":\(Int(f.origin.y)),"
        + "\"width\":\(Int(f.width)),\"height\":\(Int(f.height))}"
    let coversJson = coversJSON(covers, frame: f)
    return "{\"frame\":\(frameJson),\"covers\":\(coversJson),\"unchanged\":true}"
}

/// The watch payload. `vote` is the number of passes behind the text; per-char
/// `f` is the voting confidence, present only after a vote.
func buildPayload(
    _ lines: [Line], frame f: CGRect, window w: CGRect, covers: [CGRect],
    vertical: Bool, vote: Int, engine: String
) -> String {
    // Split into locals: big concatenations have timed out the type-checker.
    let frameJson =
        "{\"x\":\(Int(f.origin.x)),\"y\":\(Int(f.origin.y)),"
        + "\"width\":\(Int(f.width)),\"height\":\(Int(f.height))}"
    let windowJson =
        "{\"x\":\(Int(w.origin.x)),\"y\":\(Int(w.origin.y)),"
        + "\"width\":\(Int(w.width)),\"height\":\(Int(w.height))}"
    let head =
        "{\"frame\":\(frameJson),\"covers\":\(coversJSON(covers, frame: f)),"
        + "\"window\":\(windowJson),"
    let meta = "\"vertical\":\(vertical),\"engine\":\"\(engine)\",\"vote\":\(vote),"

    // Built into one pre-sized string: a page is ~2,200 glyphs.
    var out = head + meta + "\"lines\":["
    out.reserveCapacity(64 * lines.reduce(0) { $0 + $1.chars.count } + 256)
    var firstLine = true
    for l in lines where !l.chars.isEmpty {
        if firstLine { firstLine = false } else { out += "," }
        out += "{\"text\":\"\(jsonEscape(l.text))\""
        if l.ruby { out += ",\"ruby\":true" }
        if l.vertical { out += ",\"vertical\":true" }
        if let hint = l.hint { out += ",\"hint\":\"\(jsonEscape(hint))\"" }
        out += ",\"chars\":["
        var firstChar = true
        for c in l.chars {
            if firstChar { firstChar = false } else { out += "," }
            out += "{\"c\":\"\(jsonEscape(c.ch))\",\"x\":\(Int(c.x)),\"y\":\(Int(c.y)),"
            out += "\"w\":\(Int(c.w.rounded(.up))),\"h\":\(Int(c.h.rounded(.up)))"
            if let conf = c.conf { out += ",\"f\":\(twoDecimals(conf))" }
            out += "}"
        }
        out += "]}"
    }
    return out + "]}"
}

/// `String(format: "%.2f", x)` for x in [0, 1], without per-call NSString formatting.
func twoDecimals(_ x: Double) -> String {
    let n = max(0, min(100, Int((x * 100).rounded())))
    return "\(n / 100).\(n % 100 < 10 ? "0" : "")\(n % 100)"
}

func emit(_ text: String) {
    print(text)
    fflush(stdout)
}
