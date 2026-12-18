// Which way the page reads, decided by trying it, and the engine policy
// that follows from the answer.

import CoreGraphics
import Foundation

/// Which recognizer reads the pixels. `auto` prefers Live Text and falls back
/// to Vision when the private classes are missing or misbehave.
enum EngineMode: String { case auto, vision, livetext }

/// Which way the page's text runs. Sticky across passes, since probing costs a
/// second read. `verticalNative`: Live Text reads the columns directly, no reflow.
enum Orientation { case unknown, horizontal, vertical, verticalNative }

/// A "horizontal" read that is really a vertical page read across its columns.
/// Real CJK lines are dense; a cross-column run has a median gap over ~0.6em.
func looksPicketFence(_ lines: [Line]) -> Bool {
    var considered = 0
    var picket = 0
    for line in lines where line.chars.count >= 3 {
        considered += 1
        var gaps: [Double] = []
        let cs = line.chars
        for i in 0..<(cs.count - 1) {
            gaps.append(cs[i + 1].x - (cs[i].x + cs[i].w))
        }
        let em = cs.map(\.h).sorted()[cs.count / 2]
        let medGap = gaps.sorted()[gaps.count / 2]
        if em > 0, medGap > 0.6 * em { picket += 1 }
    }
    // At least three lines, so one spread heading does not condemn a page.
    return picket >= 3 && picket * 5 > considered * 3
}

/// Columnar Live Text lines that a committed-horizontal Vision read cannot see,
/// since Vision reads no vertical Japanese. Skips lines overlapping horizontal ones.
func verticalRemainder(
    _ subject: CGImage,
    horizontal: [RecognizedLine]
) async -> [RecognizedLine] {
    guard LiveText.usable else { return [] }
    guard let lt = await LiveText.analyze(subject), !lt.isEmpty else { return [] }
    let W = Double(subject.width)
    let H = Double(subject.height)
    var out: [RecognizedLine] = []
    for l in lt {
        guard l.chars.count >= 2 else { continue }
        let xs = l.chars.map { $0.box.midX * W }
        let ys = l.chars.map { $0.box.midY * H }
        guard (ys.max()! - ys.min()!) > (xs.max()! - xs.min()!) else { continue }
        let a = l.box
        var overlapped = false
        for h in horizontal {
            let inter = a.intersection(h.box)
            if !inter.isNull, inter.width * inter.height > 0.3 * a.width * a.height {
                overlapped = true
                break
            }
        }
        if !overlapped { out.append(l) }
    }
    return out
}

/// Smallest patch of unexplained ink worth a second engine, in 8px mask cells.
/// A small vertical banner clears it; a caret or scrollbar does not.
let verticalReadInkFloor = 24

/// Whether a horizontal read left any ink unexplained, so the slow Live Text pass
/// is worth running. Answers yes when the mask cannot be read.
func worthAVerticalRead(
    _ subject: CGImage, explainedBy lines: [RecognizedLine],
    session: RecognitionSession
) -> Bool {
    guard let cells = unexplainedInkCells(subject, explainedBy: lines) else { return true }
    let verdict = cells >= verticalReadInkFloor
    session.noteOnce(
        "ink",
        "mixed: \(cells) unexplained ink cells — "
            + (verdict ? "reading vertical\n" : "skipping the vertical read\n"))
    return verdict
}

/// Recognise, deciding orientation by trying both: Vision returns nothing for
/// tategaki. The answer is cached and re-probed when it stops producing text.
func recognizeAuto(
    _ image: CGImage, geometry: Geometry?, forced: Bool,
    session: RecognitionSession
)
    async throws -> (lines: [Line], vertical: Bool)
{
    func run(_ v: Bool) async throws -> [Line] {
        try await recognize(image, geometry: geometry, vertical: v, session: session)
    }
    func weight(_ ls: [Line]) -> Int { ls.reduce(0) { $0 + $1.text.count } }

    session.probeReadKept = false
    if forced {
        session.orientation = .vertical
        return (try await run(true), true)
    }
    switch session.orientation {
    case .horizontal:
        let h = try await run(false)
        if session.flatReadNativeVertical && weight(h) >= 5 {
            session.orientation = .verticalNative  // page turned into a vertical one
            return (h, true)
        }
        // Vertical lines outweighing horizontal 2:1 mean a wrongly committed
        // vertical page, which must re-probe; a mixed manga page stays.
        let vW = h.filter(\.vertical).reduce(0) { $0 + $1.text.count }
        let hW = h.filter { !$0.vertical }.reduce(0) { $0 + $1.text.count }
        if weight(h) >= 5, !looksPicketFence(h), vW <= 2 * hW {
            return (h, false)
        }
        if weight(h) >= 5 {
            let why =
                vW > 2 * hW
                ? "vertical-dominant (v=\(vW) h=\(hW))"
                : "a picket fence"
            FileHandle.standardError.write(
                "orientation: horizontal read is \(why) — re-probing\n"
                    .data(using: .utf8)!)
        }
        session.orientation = .unknown  // stopped working — re-probe below
    case .verticalNative:
        let h = try await run(false)
        if session.flatReadNativeVertical && weight(h) >= 5 { return (h, true) }
        session.orientation = .unknown
    case .vertical, .unknown:
        // Always re-probe: a horizontal page also yields some text read vertically.
        break
    }

    let h = try await run(false)
    // A native vertical read needs no second probe: it already has page geometry.
    if session.flatReadNativeVertical && weight(h) >= 5 {
        session.orientation = .verticalNative
        FileHandle.standardError.write(
            "orientation: vertical (native Live Text read)\n".data(using: .utf8)!)
        return (h, true)
    }
    // A picket-fence read is column garbage, so it must not outweigh the reflow.
    let hw = looksPicketFence(h) ? 0 : weight(h)
    let v = try await run(true)
    // Near-ties go to horizontal: a horizontal page still yields stray text
    // read vertically.
    let vertical = weight(v) > hw * 2 && weight(v) >= 5
    if hw >= 5 || weight(v) >= 5 {
        let found: Orientation = vertical ? .vertical : .horizontal
        if found != session.orientation {
            let mode = vertical ? "vertical (tategaki)" : "horizontal"
            let note = "orientation: \(mode) (h=\(hw) v=\(weight(v)) chars)\n"
            FileHandle.standardError.write(note.data(using: .utf8)!)
        }
        session.orientation = found
    }
    // The probe ran without the furigana strip; once committed horizontal,
    // re-read once with it.
    if !vertical, session.orientation == .horizontal, !detectRubyBands(image).isEmpty {
        return (try await run(false), false)
    }
    session.probeReadKept = !vertical
    return (vertical ? v : h, vertical)
}
