// Furigana: find it, erase it before recognition, and keep it as a reading hint.

import CoreGraphics
import Foundation

// MARK: - Furigana

/// Find candidate ruby bands on a horizontal page, to erase before recognition.
/// Both engines fuse tight ruby into the base line, so it must leave the pixels.
/// Geometry alone also matches a small body line above a big header, so the
/// caller vets each band's text before erasing.
func detectRubyBands(_ image: CGImage) -> [CGRect] {
    guard let m = inkMask(image, step: 1) else { return [] }
    // Per-slice projection: page-wide, sidebars and border art fill every row.
    let slices = 6
    let sliceW = m.w / slices
    guard sliceW > 16 else { return [] }
    var ruby: [CGRect] = []
    for s in 0..<slices {
        let xs0 = s * sliceW
        let xs1 = min((s + 1) * sliceW, m.w) - 1
        var rowInk = [Int](repeating: 0, count: m.h)
        for y in 0..<m.h {
            var n = 0
            for x in xs0...xs1 where m.ink[y * m.w + x] { n += 1 }
            rowInk[y] = n
        }
        let bands = runs(rowInk, minInk: 1, minGap: 2)
        guard bands.count >= 2 else { continue }
        for i in 0..<(bands.count - 1) {
            let h0 = Double(bands[i].1 - bands[i].0 + 1)
            let h1 = Double(bands[i + 1].1 - bands[i + 1].0 + 1)
            let gap = Double(bands[i + 1].0 - bands[i].1)
            if h0 >= 6, h0 >= 0.30 * h1, h0 <= 0.65 * h1, gap < h1 * 0.8 {
                // Pad the erase: antialiased residue rows still caused fusion.
                let top = Double(bands[i].0) - 4
                let bottom = Double(bands[i + 1].0) - 2
                ruby.append(
                    CGRect(
                        x: Double(xs0), y: top,
                        width: Double(xs1 - xs0 + 1),
                        height: bottom - top))
            }
        }
    }
    return ruby
}

/// White-fill the given bands.
func eraseBands(_ image: CGImage, _ bands: [CGRect]) -> CGImage? {
    guard !bands.isEmpty else { return nil }
    // Fixed RGBA format: CGBitmapContext refuses alpha-less 24-bit RGB PNGs.
    guard
        let ctx = CGContext(
            data: nil, width: image.width, height: image.height,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    for b in bands {
        // CGContext origin is bottom-left; band rects are top-left.
        ctx.fill(
            CGRect(
                x: b.minX, y: Double(image.height) - b.maxY,
                width: b.width, height: b.height))
    }
    return ctx.makeImage()
}

/// Fraction of a band's kana+kanji letters that are kana (ー counts as kana).
/// 0.7, not markRuby's 0.8: small band crops make Vision misread some kana.
func kanaFraction(_ s: String) -> Double {
    func isKana(_ u: Unicode.Scalar) -> Bool {
        (0x3041...0x309F).contains(u.value)  // hiragana
            || (0x30A1...0x30FA).contains(u.value)  // katakana letters
            || u.value == 0x30FC  // ー
    }
    func isKanji(_ u: Unicode.Scalar) -> Bool {
        (0x4E00...0x9FFF).contains(u.value)
    }
    // Letters only; punctuation and ASCII say nothing about ruby.
    let letters = s.unicodeScalars.filter { isKana($0) || isKanji($0) }
    guard !letters.isEmpty else { return 0 }
    return Double(letters.filter(isKana).count) / Double(letters.count)
}

/// Mark small kana lines beside their base line as ruby, and pass their text
/// to the base line's `hint`. Blanket removal hurts sparse-furigana pages.
func markRuby(_ lines: inout [Line], vertical: Bool) {
    guard lines.count >= 2 else { return }
    func h(_ l: Line) -> Double {
        let hs = l.chars.map(\.h).sorted()
        return hs.isEmpty ? 0 : hs[hs.count / 2]
    }
    func kanaFraction(_ s: String) -> Double {
        let ks = s.unicodeScalars.filter { !$0.properties.isWhitespace }
        guard !ks.isEmpty else { return 0 }
        let kana = ks.filter { (0x3040...0x30FF).contains($0.value) }.count
        return Double(kana) / Double(ks.count)
    }
    func bounds(_ l: Line) -> CGRect {
        var r = CGRect.null
        for c in l.chars {
            r = r.union(CGRect(x: c.x, y: c.y, width: c.w, height: c.h))
        }
        return r
    }
    let heights = lines.map(h).filter { $0 > 0 }
    guard let maxH = heights.max(), maxH > 0 else { return }
    // Bimodal gate against the tallest line, not a quartile: ruby lines can
    // outnumber base lines.
    guard heights.contains(where: { $0 < maxH * 0.65 }) else { return }

    let boxes = lines.map(bounds)
    let hs = lines.map(h)
    for i in lines.indices {
        let small = boxes[i]
        let smallH = hs[i]
        guard smallH > 0, !small.isNull,
            kanaFraction(lines[i].text) >= 0.8
        else { continue }
        for j in lines.indices where j != i {
            let base = boxes[j]
            let baseH = hs[j]
            guard baseH > 0, !base.isNull,
                smallH >= baseH * 0.35, smallH <= baseH * 0.65
            else { continue }
            let overlap: Double
            let gapOK: Bool
            if vertical {
                // Ruby runs down the RIGHT side of its column.
                let ov = min(small.maxY, base.maxY) - max(small.minY, base.minY)
                overlap = ov / max(1, small.height)
                let gap = small.minX - base.maxX
                gapOK = gap > -smallH * 0.5 && gap < smallH * 1.2
            } else {
                // Ruby sits ABOVE its base line.
                let ov = min(small.maxX, base.maxX) - max(small.minX, base.minX)
                overlap = ov / max(1, small.width)
                let gap = base.minY - small.maxY
                gapOK = gap > -smallH * 0.5 && gap < smallH * 1.2
            }
            if overlap >= 0.4 && gapOK {
                lines[i].ruby = true
                lines[j].hint = (lines[j].hint ?? "") + lines[i].text
                break
            }
        }
    }
}

/// Erase furigana from a page committed horizontal; return the erased text as hints.
/// Never run during an orientation probe: it mutilates vertical columns.
func stripFurigana(
    _ subject: CGImage
)
    -> (image: CGImage, hints: [(rect: CGRect, text: String)])
{
    var out = subject
    var hints: [(rect: CGRect, text: String)] = []
    let candidates = detectRubyBands(subject)
    // Vet per row group, not per band: one body line yields up to six slice
    // bands, and a single fragment can look kana-heavy.
    var groups: [[Int]] = []
    for (i, b) in candidates.enumerated() {
        if let gi = groups.firstIndex(where: { g in
            let a = candidates[g[0]]
            return b.minY < a.maxY && a.minY < b.maxY
        }) {
            groups[gi].append(i)
        } else {
            groups.append([i])
        }
    }
    // Read all bands in one Vision call: per-band reads were too slow.
    // Bands are stacked with white gaps and mapped back by vertical position.
    var texts = [String](repeating: "", count: candidates.count)
    if !candidates.isEmpty {
        // Gap must exceed line spacing or Vision merges adjacent bands.
        let gap = 24
        let compW = Int(candidates.map(\.width).max() ?? 0)
        let compH = candidates.reduce(0) { $0 + Int($1.height) } + gap * candidates.count
        if compW > 0,
            let ctx = CGContext(
                data: nil, width: compW, height: compH,
                bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        {
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: compW, height: compH))
            var segments: [(y0: Int, y1: Int)] = []  // top-left rows
            var yTop = 0
            for b in candidates {
                let h = Int(b.height)
                if let crop = subject.cropping(to: b) {
                    // Segments stay top-left to match visionLines' boxes.
                    ctx.draw(
                        crop,
                        in: CGRect(
                            x: 0, y: compH - yTop - h,
                            width: Int(b.width), height: h))
                }
                segments.append((yTop, yTop + h))
                yTop += h + gap
            }
            if let comp = ctx.makeImage(),
                let ls = try? visionLines(comp, wantChars: false)
            {
                for l in ls {
                    let midY = l.box.midY * Double(compH)
                    if let si = segments.firstIndex(where: {
                        Double($0.y0) <= midY && midY < Double($0.y1 + gap / 2)
                    }) {
                        texts[si] += l.text
                    }
                }
                for i in texts.indices {
                    texts[i] = texts[i]
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
        }
    }
    var erase: [CGRect] = []
    for g in groups {
        let joined = g.map { texts[$0] }.joined()
        // An unreadable row still erases: leftover tiny ruby re-triggers fusion.
        guard joined.isEmpty || kanaFraction(joined) >= 0.7 else { continue }
        for i in g {
            erase.append(candidates[i])
            if !texts[i].isEmpty { hints.append((candidates[i], texts[i])) }
        }
    }
    if !erase.isEmpty, let clean = eraseBands(subject, erase) {
        FileHandle.standardError.write(
            "furigana: stripped \(erase.count) of \(candidates.count) bands\n"
                .data(using: .utf8)!)
        out = clean
    }

    return (out, hints)
}
