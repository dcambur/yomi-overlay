// Recognition orchestration: reflow, furigana strip, engine dispatch, and
// the mapping of recognised boxes back onto the page.

import CoreGraphics
import Foundation

func recognize(
    _ image: CGImage, geometry: Geometry? = nil,
    vertical: Bool = false,
    session: RecognitionSession
) async throws -> [Line] {
    // Vision cannot read tategaki at all, so vertical pages are re-flowed.
    var reflow: (image: CGImage, rows: [[Cell]], cell: Int, pad: Int)? = nil
    if vertical {
        let cols = tategakiCells(image)
        reflow = reflowStrip(image, columns: cols)
    }
    var subject = reflow?.image ?? image
    if vertical, let dp = session.debugDumpPath { dumpImage(subject, to: dp + ".rot.png") }

    var hintBands: [(rect: CGRect, text: String)] = []
    // Strip furigana only once the page is committed horizontal; see stripFurigana.
    if !vertical, reflow == nil, session.orientation == .horizontal {
        let stripped = stripFurigana(subject)
        subject = stripped.image
        hintBands = stripped.hints
    }

    // Both engines return the same shape, so the mapping below never knows
    // which ran. Policy: Live Text for vertical pages and probes; Vision for
    // committed horizontal (true per-char boxes) and the reflow strip.
    var raw: [RecognizedLine]? = nil
    if session.engineMode != .vision, LiveText.usable, reflow == nil,
        session.engineMode == .livetext || session.orientation != .horizontal
    {
        raw = await LiveText.analyze(subject)
    }
    // Log the engine that ran, so a silent fallback from Live Text is visible.
    session.logEngineOnce(raw != nil ? "livetext" : "vision")
    session.flatReadNativeVertical = false
    if let lt = raw, reflow == nil, !vertical {
        // Live Text misreads a vertical page in one of two ways. Mostly
        // single-CJK-char lines: report nothing so the probe tries the reflow.
        let singles = lt.filter {
            $0.text.count == 1 && isCJK($0.text.unicodeScalars.first!)
        }.count
        if lt.count >= 8, Double(singles) > 0.7 * Double(lt.count) { return [] }
        // Whole columns as lines, with true page quads: keep the read and
        // flag it as native vertical.
        let W = Double(subject.width)
        let H = Double(subject.height)
        let cjk = lt.filter { l in
            l.text.count >= 2 && l.text.unicodeScalars.contains(where: isCJK)
        }
        let columnar = cjk.filter { ($0.box.height * H) > 2 * ($0.box.width * W) }
        if cjk.count >= 2, columnar.count * 2 >= cjk.count {
            session.flatReadNativeVertical = true
        }
    }
    var lines: [RecognizedLine] =
        try raw
        ?? visionLines(subject, wantChars: geometry != nil || reflow != nil)

    // A committed-horizontal page can still hold vertical text Vision cannot
    // see, so merge in a Live Text read when unexplained ink remains.
    let mergedFrom = lines.count
    if raw == nil, reflow == nil, !vertical, session.orientation == .horizontal,
        session.engineMode == .auto,
        worthAVerticalRead(subject, explainedBy: lines, session: session)
    {
        let extra = await verticalRemainder(subject, horizontal: lines)
        if !extra.isEmpty {
            session.noteOnce(
                "mixed",
                "mixed: merged \(extra.count) vertical "
                    + "line(s) into a horizontal page\n")
            lines.append(contentsOf: extra)
        }
    }

    // Re-flowed page: a recognised line corresponds to one source column.
    if let rf = reflow, let g = geometry {
        return mapReflowedStrip(
            lines, reflow: rf, image: image,
            subject: subject, geometry: g)
    }

    var result = mapFlatLines(
        lines, subject: subject, geometry: geometry,
        vertical: vertical, mergedFrom: mergedFrom,
        fromLiveText: raw != nil, session: session)
    attachHints(&result, hints: hintBands, subject: subject, geometry: geometry)
    return result
}

/// A page as plain text, ruby lines dropped. Native-vertical lines are already
/// in order; the rest sort top-to-bottom, then left-to-right.
func plainText(_ lines: [Line], session: RecognitionSession) -> String {
    let textLines = lines.filter { !$0.ruby }
    guard session.orientation != .verticalNative else {
        return textLines.map(\.text).joined(separator: "\n")
    }
    // Line.box is bottom-left normalised, so a larger midY is higher up.
    return textLines.sorted { a, b in
        let ay = a.box.midY
        let by = b.box.midY
        if abs(ay - by) > 0.015 { return ay > by }
        return a.box.midX < b.box.midX
    }
    .map(\.text).joined(separator: "\n")
}
