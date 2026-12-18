// A bare Mach-O with no Info.plist, like a game run through CrossOver, so it has
// no bundle id. Usage: <binary> X Y (window top-left). Prints "<bundle id>\t<name>".

import AppKit

let arguments = CommandLine.arguments
let left = Double(arguments.count > 1 ? arguments[1] : "") ?? 200
let top = Double(arguments.count > 2 ? arguments[2] : "") ?? 200
let size = NSSize(width: 900, height: 650)

let app = NSApplication.shared
// Accessory: no Dock tile, never frontmost, but still listed by the picker.
app.setActivationPolicy(.accessory)
// AppKit's origin is the main display's bottom-left corner, y growing up.
let mainHeight = NSScreen.screens.first?.frame.height ?? 0
let window = NSWindow(
    contentRect: NSRect(
        x: left, y: mainHeight - top - size.height,
        width: size.width, height: size.height),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "rig window"
window.orderFrontRegardless()

let me = NSRunningApplication.current
print("\(me.bundleIdentifier ?? "")\t\(me.localizedName ?? "")")
fflush(stdout)
app.run()
