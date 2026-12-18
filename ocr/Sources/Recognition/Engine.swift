// The shape both recognizers return, so everything downstream of the read
// works without knowing which engine ran.

import CoreGraphics
import Foundation

/// One recognised character, in normalised subject coordinates, TOP-LEFT origin.
/// Always one per character: Live Text's multi-char tokens are split first.
struct RecognizedChar {
    let ch: String
    let box: CGRect
}

/// One recognised line: its text, its own box, and its characters.
struct RecognizedLine {
    let text: String
    let box: CGRect
    let chars: [RecognizedChar]
}
