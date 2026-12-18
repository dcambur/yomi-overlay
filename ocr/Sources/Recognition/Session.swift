// What one recognition run has learned so far: orientation, engine, and which
// diagnostics were already printed.

import CoreGraphics
import Foundation

final class RecognitionSession {
    /// Which way the page's text runs. Sticky, since probing costs a second read.
    var orientation: Orientation

    /// Which recognizer reads the pixels. Fixed for the run.
    let engineMode: EngineMode

    /// From --dump; lets the recognition stage write the rotated subject too.
    let debugDumpPath: String?

    /// Set by recognize() when a flat Live Text read came back as native
    /// vertical columns.
    var flatReadNativeVertical = false

    /// A horizontal page answered by the probe's Live Text read. Vision's later
    /// reads do not line up with it, so none may vote: 8 of 12 pages got worse.
    var probeReadKept = false

    /// Last text per diagnostic key, so a per-pass note prints only when it changes.
    private var lastNote: [String: String] = [:]

    /// Which engine last announced itself; also the payload's `engine` field.
    private(set) var lastLoggedEngine = ""

    init(
        orientation: Orientation = .unknown,
        engineMode: EngineMode = .auto,
        debugDumpPath: String? = nil
    ) {
        self.orientation = orientation
        self.engineMode = engineMode
        self.debugDumpPath = debugDumpPath
    }

    /// The session a command runs with.
    convenience init(_ opts: Options) {
        self.init(
            orientation: opts.assumeHorizontal ? .horizontal : .unknown,
            engineMode: opts.engine,
            debugDumpPath: opts.dumpPath)
    }

    /// Write a diagnostic the first time, and again only when it changes.
    func noteOnce(_ key: String, _ text: String) {
        guard lastNote[key] != text else { return }
        lastNote[key] = text
        FileHandle.standardError.write(text.data(using: .utf8)!)
    }

    /// Log the engine that ran, once per switch.
    func logEngineOnce(_ name: String) {
        lastLoggedEngine = name
        noteOnce("engine", "engine: \(name)\n")
    }
}
