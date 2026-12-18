// The coordinate spaces this pipeline moves boxes between.

import CoreGraphics
import Foundation

/// A box in normalised image coordinates with a TOP-LEFT origin.
/// Vision's bottom-left boxes are converted once, here.
struct NBox {
    var x: Double, y: Double, w: Double, h: Double

    init(vision b: CGRect) {
        x = b.minX
        y = 1 - b.maxY
        w = b.width
        h = b.height
    }
    init(x: Double, y: Double, w: Double, h: Double) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

/// Where a recognised box lands: mapped into `region` (what the image covers),
/// then rebased onto `window` (what the overlay is pinned to).
struct Geometry {
    let region: CGRect
    let window: CGRect
}
