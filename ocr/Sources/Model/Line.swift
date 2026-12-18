// What a recognised page is made of.

import CoreGraphics
import Foundation

struct Line {
    var text: String
    var box: CGRect  // normalized, origin bottom-left
    var chars: [CharBox] = []
    // Furigana line: kept in the payload as a reading hint, not looked up.
    var ruby = false
    // Per line, not per page: a vertical page can include horizontal headers,
    // and the popup follows the line hit. Payload `vertical` is the page majority.
    var vertical = false
    // Concatenated ruby text of the furigana lines attached to this line.
    var hint: String? = nil
}

/// One character's rect in window points, origin top-left (CSS-ready).
struct CharBox {
    var ch: String
    var x: Double, y: Double, w: Double, h: Double
    // Agreement across voted re-reads (nil = single pass). No engine gives real
    // per-character confidence, so this is the signal.
    var conf: Double? = nil
}
