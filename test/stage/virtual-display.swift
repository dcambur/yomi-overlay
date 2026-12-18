// An invisible display for the screen suite: real to the window server, shown
// on no monitor. Prints its {"id","x","y","width","height"} and lives until stdin closes.

import CoreGraphics
import Foundation

// 1440x900 points at 1x: macOS will not switch a virtual display to the
// 1440x900 2x mode, and its other 2x modes are too small or too large.
let pointsWide: UInt32 = 1440
let pointsHigh: UInt32 = 900

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("virtual-display: \(message)\n".utf8))
    exit(1)
}

/// Poll until `done` holds, servicing the main queue the display callbacks use.
func waitUntil(_ what: String, _ done: () -> Bool) {
    let deadline = Date().addingTimeInterval(3)
    while !done() {
        if Date() > deadline { fail("timed out waiting for \(what)") }
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
}

func isActive(_ id: CGDirectDisplayID) -> Bool {
    var count: UInt32 = 0
    var ids = [CGDirectDisplayID](repeating: 0, count: 32)
    CGGetActiveDisplayList(32, &ids, &count)
    return ids.prefix(Int(count)).contains(id)
}

let descriptor = CGVirtualDisplayDescriptor()
descriptor.queue = DispatchQueue.main
descriptor.name = "yomi test display"
descriptor.maxPixelsWide = pointsWide
descriptor.maxPixelsHigh = pointsHigh
// A desktop monitor's density; with it macOS offers the mode below at 1x.
let millimetresPerPoint = 25.4 / 110
descriptor.sizeInMillimeters = CGSize(
    width: Double(pointsWide) * millimetresPerPoint,
    height: Double(pointsHigh) * millimetresPerPoint)
descriptor.productID = 0x7E57
descriptor.vendorID = 0x7E57
// `virtual-display X Y` is a second one, with its top left there.
let place = CommandLine.arguments.dropFirst().compactMap { Int($0) }
descriptor.serialNum = place.isEmpty ? 1 : 2

guard let display = CGVirtualDisplay(descriptor: descriptor) else {
    fail("could not create a display")
}
let settings = CGVirtualDisplaySettings()
// The second is there to be switched to: a changed resolution is a test.
settings.modes = [
    CGVirtualDisplayMode(width: pointsWide, height: pointsHigh, refreshRate: 60),
    CGVirtualDisplayMode(width: 1280, height: 800, refreshRate: 60),
]
guard display.apply(settings) else { fail("the display refused its mode") }
let id = display.displayID
waitUntil("the display to come up") { isActive(id) }

// Corner contact only: a shared edge lets the cursor vanish onto this screen.
// App-only, so the arrangement reverts when this process ends.
let main = CGDisplayBounds(CGMainDisplayID())
let corner =
    place.isEmpty ? CGPoint(x: main.maxX, y: main.maxY) : CGPoint(x: place[0], y: place[1])
var config: CGDisplayConfigRef?
CGBeginDisplayConfiguration(&config)
CGConfigureDisplayOrigin(config, id, Int32(corner.x), Int32(corner.y))
if CGCompleteDisplayConfiguration(config, .forAppOnly) != .success {
    fail("could not place the display")
}
waitUntil("the display to move") { CGDisplayBounds(id).origin == corner }

let bounds = CGDisplayBounds(id)
let line =
    "{\"id\":\(id),\"x\":\(Int(bounds.minX)),\"y\":\(Int(bounds.minY)),"
    + "\"width\":\(Int(bounds.width)),\"height\":\(Int(bounds.height))}"
print(line)
fflush(stdout)

/// Switch to another of the display's modes, as System Settings does.
func resize(width: Int) {
    let modes = CGDisplayCopyAllDisplayModes(id, nil) as? [CGDisplayMode] ?? []
    guard let mode = modes.first(where: { $0.width == width }) else {
        fail("no mode \(width) wide")
    }
    var config: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&config)
    CGConfigureDisplayWithDisplayMode(config, id, mode, nil)
    CGConfigureDisplayOrigin(config, id, Int32(corner.x), Int32(corner.y))
    if CGCompleteDisplayConfiguration(config, .forAppOnly) != .success {
        fail("could not change the resolution")
    }
}

// EOF on stdin means the parent closed the pipe or died. Each line is a new width.
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async { resize(width: Int(line) ?? 0) }
    }
    exit(0)
}
dispatchMain()
