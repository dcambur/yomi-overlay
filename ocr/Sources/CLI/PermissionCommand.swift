// --check-permission and --request-permission: Screen Recording, and exit.

import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Reports whether Screen Recording is granted, without any SCK call, which
/// would stall for seconds when it isn't.
func runPermissionCheck() -> Never {
    // CGPreflight does not prompt; it just reports.
    let ok = CGPreflightScreenCaptureAccess()
    print("{\"screenRecording\":\(ok)}")
    exit(ok ? 0 : 3)
}

/// Asks macOS for Screen Recording: lists the app in System Settings and
/// prompts the first time. It grants nothing itself.
func runPermissionRequest() -> Never {
    let ok = CGRequestScreenCaptureAccess()
    print("{\"screenRecording\":\(ok)}")
    exit(ok ? 0 : 3)
}
