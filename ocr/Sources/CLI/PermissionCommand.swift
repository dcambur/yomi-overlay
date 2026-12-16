// --check-permission and --request-permission: Screen Recording, and exit.

import CoreGraphics
import Foundation
import ScreenCaptureKit

/// Reports whether Screen Recording has been granted.
///
/// Runs before any ScreenCaptureKit call by design: without the grant
/// SCShareableContent stalls for seconds before failing, which made the
/// settings picker look hung.
func runPermissionCheck() -> Never {
    // CGPreflight does not prompt; it just reports.
    let ok = CGPreflightScreenCaptureAccess()
    print("{\"screenRecording\":\(ok)}")
    exit(ok ? 0 : 3)
}

/// Asks macOS for Screen Recording: the app appears in the System Settings
/// list, and the first time macOS shows its own prompt too. It grants nothing.
func runPermissionRequest() -> Never {
    let ok = CGRequestScreenCaptureAccess()
    print("{\"screenRecording\":\(ok)}")
    exit(ok ? 0 : 3)
}
