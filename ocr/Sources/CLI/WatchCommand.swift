// --watch: the capture loop. One pass per interval, emitting a payload,
// a heartbeat, or an idle marker — never nothing.

import CoreGraphics
import Foundation

/// Waits out the gap between passes while polling the last window, so the
/// overlay hides within ~150 ms of the user switching Space.
func waitNextPass(_ interval: Double, watching id: CGWindowID?, json: Bool) async {
    var left = interval
    repeat {
        let step = min(0.15, left)
        try? await Task.sleep(nanoseconds: UInt64(step * 1_000_000_000))
        left -= step
        // Serve crops now, while they still match the current payload's frame.
        cropChannel.drain()
        if let id, !stillVisible(id) {
            emitIdle(json: json)
            return
        }
    } while left > 0
}

/// Short wait after a pass with new text: a page just turned is often turned
/// again. Capped at `maxSettlePasses` so a constantly changing page can't pin OCR.
let settleInterval = 0.1
let maxSettlePasses = 3

/// Share of text a re-read must lose before the change counts as real. Re-reads
/// under an animated background share 0.95+, real changes under 0.1.
let settleSharedText = 0.85

/// Fraction of characters two recognised passes have in common, any order.
func sharedText(_ a: [Line], _ b: [Line]) -> Double {
    func count(_ lines: [Line]) -> ([Character: Int], Int) {
        var m: [Character: Int] = [:]
        var n = 0
        for l in lines {
            for ch in l.text {
                m[ch, default: 0] += 1
                n += 1
            }
        }
        return (m, n)
    }
    let (ma, na) = count(a)
    let (mb, nb) = count(b)
    guard na > 0, nb > 0 else { return 0 }
    var shared = 0
    for (ch, k) in ma { shared += min(k, mb[ch] ?? 0) }
    return Double(shared) / Double(max(na, nb))
}

/// The watch loop. Re-resolves the target every pass so it survives a
/// resize, a reopen, or a move to another Space.
func runWatchLoop(_ opts: Options) async throws {
    // One session for the whole loop, so orientation stays sticky.
    let session = RecognitionSession(opts)
    var lastText = ""
    var failures = 0
    /// After failures, log recovery once and reset the throttle. Every good-pass exit
    /// must call this.
    func recovered() {
        guard failures > 0 else { return }
        FileHandle.standardError.write(
            "capture recovered after \(failures) failure(s)\n".data(using: .utf8)!)
        failures = 0
    }
    // The last captured window, re-checked between passes.
    var lastWindowID: CGWindowID? = nil
    var lastHash: UInt64 = 0
    var lastFrame = CGRect.zero
    var settlePasses = 0
    // Temporal-voting state for the current stable page.
    var voteBuf: [[Line]] = []
    var lastVertical = false
    var stablePasses = 0
    // Crop requests for the Anki card picture arrive on stdin.
    if opts.json && opts.watch { cropChannel.startReader() }
    repeat {
        // True only when the text really changed, not re-read jitter.
        var producedNewText = false
        do {
            // Re-resolve every pass. `try`, not `try?`, so a discovery stall reaches
            // the failure log below.
            guard let current = try await chooseWindow() else {
                // No candidate on screen. Emit an idle marker so the consumer can tell
                // this apart from a wedged watcher.
                if opts.watch {
                    lastWindowID = nil
                    emitIdle(json: opts.json)
                    try await Task.sleep(
                        nanoseconds: UInt64(opts.interval * 1_000_000_000))
                    continue
                }
                FileHandle.standardError.write(
                    "target window is not on screen\n".data(using: .utf8)!)
                exit(1)
            }
            lastWindowID = current.windowID
            let shot = try await capture(current)
            if let dp = opts.dumpPath {
                dumpImage(shot.image, to: dp)
                let px = "\(shot.image.width)x\(shot.image.height)px"
                let rg = CGRect(origin: shot.origin, size: shot.size)
                let wf = current.frame
                let rs =
                    "\(Int(rg.origin.x)),\(Int(rg.origin.y)) \(Int(rg.width))x\(Int(rg.height))"
                let ws =
                    "\(Int(wf.origin.x)),\(Int(wf.origin.y)) \(Int(wf.width))x\(Int(wf.height))"
                let msg = "dumped \(px) region=\(rs) window=\(ws)\n"
                FileHandle.standardError.write(msg.data(using: .utf8)!)
            }

            cropChannel.store(shot.image, geometry: shot.geometry)
            cropChannel.drain()

            // Skip recognition when neither pixels nor window geometry changed.
            let hash = frameHash(shot.image)
            if hash == lastHash, current.frame == lastFrame, !lastText.isEmpty {
                // Static page: re-read every Nth pass and vote per character. Every
                // pass must still emit a payload or a heartbeat.
                stablePasses += 1
                if opts.json, opts.votes > 1, !voteBuf.isEmpty,
                    voteBuf.count < opts.votes,
                    stablePasses % opts.voteEvery == 0
                {
                    let geom = shot.geometry
                    let (pass, _) = try await recognizeAuto(
                        shot.image, geometry: geom, forced: opts.vertical,
                        session: session)
                    // Skip a bad read (empty, half the page) so it can't tank confidence.
                    let baseN = voteBuf[0].reduce(0) { $0 + $1.chars.count }
                    let passN = pass.reduce(0) { $0 + $1.chars.count }
                    if passN * 2 >= baseN {
                        voteBuf.append(pass)
                        let voted = voteLines(voteBuf)
                        let f = CGRect(origin: shot.origin, size: shot.size)
                        let payload = buildPayload(
                            voted, frame: f, window: current.frame, covers: current.covers,
                            vertical: lastVertical, vote: voteBuf.count,
                            engine: session.lastLoggedEngine)
                        if payload != lastText {
                            emit(payload)
                            lastText = payload
                            FileHandle.standardError.write(
                                "voted pass \(voteBuf.count)/\(opts.votes)\n"
                                    .data(using: .utf8)!)
                            recovered()
                            if opts.watch {
                                await waitNextPass(
                                    opts.interval,
                                    watching: lastWindowID, json: opts.json)
                            }
                            continue
                        }
                        // Identical after voting: fall through to the heartbeat.
                    }
                }
                // Heartbeat, so an unchanged page doesn't look like a vanished window.
                if opts.json {
                    print(
                        heartbeatJSON(
                            frame: CGRect(origin: shot.origin, size: shot.size),
                            covers: current.covers))
                    fflush(stdout)
                }
                recovered()
                if opts.watch {
                    await waitNextPass(
                        opts.interval,
                        watching: lastWindowID, json: opts.json)
                }
                continue
            }

            // Positions are relative to the captured region; the window's own frame
            // is stale while fullscreen.
            let geom = shot.geometry
            // Text mode needs geometry too: ruby detection uses char boxes.
            var (lines, isVertical) = try await recognizeAuto(
                shot.image, geometry: geom, forced: opts.vertical,
                session: session)
            // Commit the hash only after a successful read, so a failed read can't
            // leave the old page's text marked unchanged.
            lastHash = hash
            lastFrame = current.frame
            markRuby(&lines, vertical: isVertical)

            // Compare text, not payloads: an animated background makes every payload
            // differ and would keep the loop on the fast settle path.
            let turned = sharedText(lines, voteBuf.first ?? []) < settleSharedText

            // Fresh page: this read is vote 1.
            voteBuf = session.probeReadKept ? [] : [lines]
            lastVertical = isVertical
            stablePasses = 0

            if opts.json {
                // NDJSON, one capture per line. Glyph boxes are relative to "frame" (the
                // captured region); the window rect is for diagnostics.
                let f = CGRect(origin: shot.origin, size: shot.size)
                let payload = buildPayload(
                    lines, frame: f, window: current.frame, covers: current.covers,
                    vertical: isVertical, vote: 1,
                    engine: session.lastLoggedEngine)
                let parts = lines.filter { !$0.chars.isEmpty }
                if payload != lastText {
                    emit(payload)
                    lastText = payload
                    producedNewText = turned
                    FileHandle.standardError.write(
                        "emitted \(parts.count) lines\n".data(using: .utf8)!)
                } else {
                    // Pixels moved but text did not (animation, caret, video). Still a
                    // heartbeat, so the overlay stays up.
                    print(heartbeatJSON(frame: f, covers: current.covers))
                    fflush(stdout)
                }
                recovered()
                if opts.watch {
                    settlePasses =
                        producedNewText && settlePasses < maxSettlePasses
                        ? settlePasses + 1 : 0
                    await waitNextPass(
                        settlePasses > 0 ? settleInterval : opts.interval,
                        watching: lastWindowID, json: opts.json)
                }
                continue
            }

            let text = plainText(lines, session: session)

            recovered()

            if text != lastText {
                emit(text)
                lastText = text
            }
        } catch {
            // In watch mode failures are usually transient (target Space not
            // composited), so keep retrying.
            guard opts.watch else {
                FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
                exit(1)
            }
            failures += 1
            if failures == 1 || failures % 10 == 0 {
                FileHandle.standardError.write(
                    "capture failed (\(failures)x, retrying): \(error)\n"
                        .data(using: .utf8)!)
            }
        }

        if opts.watch {
            await waitNextPass(
                opts.interval,
                watching: lastWindowID, json: opts.json)
        }
    } while opts.watch
}
