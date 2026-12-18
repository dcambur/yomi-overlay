// The private VisionKit binding.

import AppKit
import CoreGraphics
import Foundation

// MARK: - Live Text (private VisionKit path)
//
// Live Text reads tategaki, but geometry is only exposed through the private
// VisionKitCore classes. They have changed between OS releases, so classes are
// looked up at runtime, each read has a timeout, and three failures fall back
// to Vision. Live Text reports no confidence.
enum LiveText {

    // VKCImageAnalyzer lives in VisionKitCore.framework, which a plain CLI
    // does not link. dlopen once, then look the classes up.
    private static let analyzerClass: AnyClass? = {
        if let c = NSClassFromString("VKCImageAnalyzer") { return c }
        dlopen(
            "/System/Library/PrivateFrameworks/VisionKitCore.framework/VisionKitCore",
            RTLD_NOW)
        return NSClassFromString("VKCImageAnalyzer")
    }()
    private static let requestClass: AnyClass? =
        NSClassFromString("VKCImageAnalyzerRequest") != nil
        ? NSClassFromString("VKCImageAnalyzerRequest")
        : {
            _ = analyzerClass
            return NSClassFromString("VKCImageAnalyzerRequest")
        }()

    private static var consecutiveFailures = 0
    private static var broken = false
    static var usable: Bool {
        !broken && analyzerClass != nil && requestClass != nil
    }

    private static func failed(_ why: String) {
        consecutiveFailures += 1
        if consecutiveFailures >= 3 { broken = true }
        let state = broken ? "disabled for this session" : "falling back this pass"
        FileHandle.standardError.write(
            "livetext: \(why); \(state)\n".data(using: .utf8)!)
    }

    /// -[obj sel] for a selector returning an ObjC object.
    private static func msg(_ obj: AnyObject, _ sel: String) -> AnyObject? {
        let s = NSSelectorFromString(sel)
        guard obj.responds(to: s) else { return nil }
        return obj.perform(s)?.takeUnretainedValue()
    }

    /// -[quad boundingBox]: struct return, so raw IMP, not perform().
    /// The rect is already normalized with a top-left origin.
    private static func quadBox(_ obj: AnyObject) -> CGRect {
        guard let quad = msg(obj, "quad") else { return .zero }
        let sel = NSSelectorFromString("boundingBox")
        guard let cls: AnyClass = object_getClass(quad),
            let imp = class_getMethodImplementation(cls, sel)
        else { return .zero }
        typealias RectFn = @convention(c) (AnyObject, Selector) -> CGRect
        return unsafeBitCast(imp, to: RectFn.self)(quad, sel)
    }

    private enum Outcome {
        case ok([RecognizedLine])
        case error
        case timeout
    }

    /// One analysis pass over `image`; nil means fall back to Vision.
    /// Must be async: the completion arrives on the main queue, which only
    /// drains while the main task is suspended. Every synchronous wait deadlocked.
    static func analyze(_ image: CGImage) async -> [RecognizedLine]? {
        guard usable,
            let anaCls: AnyObject = analyzerClass,
            let reqCls: AnyObject = requestClass
        else { return nil }

        let nsImage = NSImage(
            cgImage: image,
            size: NSSize(width: image.width, height: image.height))

        // [[VKCImageAnalyzerRequest alloc] initWithImage:requestType:1]
        // (1 = text). The scalar argument rules out perform(); call the IMP.
        guard let reqAlloc = performAlloc(reqCls) else {
            failed("alloc failed")
            return nil
        }
        let initSel = NSSelectorFromString("initWithImage:requestType:")
        guard let reqInstCls: AnyClass = object_getClass(reqAlloc),
            let initImp = class_getMethodImplementation(reqInstCls, initSel)
        else {
            failed("initWithImage:requestType: missing")
            return nil
        }
        typealias InitFn = @convention(c) (AnyObject, Selector, AnyObject, Int) -> AnyObject?
        guard
            let request = unsafeBitCast(initImp, to: InitFn.self)(
                reqAlloc, initSel, nsImage, 1)
        else {
            failed("request init returned nil")
            return nil
        }
        // Same language hint as the Vision path.
        _ = request.perform(
            NSSelectorFromString("setLocales:"),
            with: ["ja-JP", "en-US"] as NSArray)

        guard let anaAlloc = performAlloc(anaCls),
            let analyzer = msg(anaAlloc, "init")
        else {
            failed("analyzer init failed")
            return nil
        }

        // processRequest:progressHandler:completionHandler:
        // Blocks: progress (double), completion (analysis, error).
        let procSel = NSSelectorFromString("processRequest:progressHandler:completionHandler:")
        guard let anaInstCls: AnyClass = object_getClass(analyzer),
            let procImp = class_getMethodImplementation(anaInstCls, procSel)
        else {
            failed("processRequest selector missing")
            return nil
        }
        typealias ProgressBlk = @convention(block) (Double) -> Void
        typealias CompleteBlk = @convention(block) (AnyObject?, AnyObject?) -> Void
        typealias ProcFn =
            @convention(c) (
                AnyObject, Selector, AnyObject, @escaping ProgressBlk, @escaping CompleteBlk
            ) -> Void

        // Resume-once guard shared by the completion and the watchdog.
        let lock = NSLock()
        var resumed = false
        func firstResume() -> Bool {
            lock.lock()
            defer { lock.unlock() }
            if resumed { return false }
            resumed = true
            return true
        }

        let outcome: Outcome = await withCheckedContinuation { cont in
            let complete: CompleteBlk = { analysis, error in
                guard firstResume() else { return }
                if error == nil, let analysis {
                    cont.resume(returning: .ok(extract(analysis)))
                } else {
                    cont.resume(returning: .error)
                }
            }
            unsafeBitCast(procImp, to: ProcFn.self)(
                analyzer, procSel, request, { _ in }, complete)
            // Watchdog: a hung analysis must degrade, not stall the watch loop.
            DispatchQueue.global().asyncAfter(deadline: .now() + 10) {
                guard firstResume() else { return }
                cont.resume(returning: .timeout)
            }
        }

        switch outcome {
        case .ok(let lines):
            // alloc/init handed us +1 refs; the analysis is over, balance them.
            Unmanaged.passUnretained(request).release()
            Unmanaged.passUnretained(analyzer).release()
            consecutiveFailures = 0
            return lines
        case .error:
            Unmanaged.passUnretained(request).release()
            Unmanaged.passUnretained(analyzer).release()
            failed("analysis error")
            return nil
        case .timeout:
            // The analysis may still touch these objects, so leak them
            // rather than risk a use-after-free.
            failed("completion timeout")
            return nil
        }
    }

    /// +[cls alloc] via perform (object-returning, so perform is safe).
    private static func performAlloc(_ cls: AnyObject) -> AnyObject? {
        cls.perform(NSSelectorFromString("alloc"))?.takeUnretainedValue()
    }

    /// Walk analysis.allLines() -> line.string()/quad()/children(). Multi-char
    /// children are split evenly so downstream always sees one entry per char.
    private static func extract(_ analysis: AnyObject) -> [RecognizedLine] {
        guard let all = msg(analysis, "allLines") as? [AnyObject] else { return [] }
        var out: [RecognizedLine] = []
        for lineObj in all {
            guard let text = msg(lineObj, "string") as? String, !text.isEmpty
            else { continue }
            var chars: [RecognizedChar] = []
            if let children = msg(lineObj, "children") as? [AnyObject] {
                for c in children {
                    guard let s = msg(c, "string") as? String, !s.isEmpty else { continue }
                    let box = quadBox(c)
                    let n = s.count
                    if n == 1 {
                        chars.append(RecognizedChar(ch: s, box: box))
                    } else {
                        let w = box.width / CGFloat(n)
                        for (i, ch) in s.enumerated() {
                            if String(ch).trimmingCharacters(in: .whitespaces).isEmpty { continue }
                            chars.append(
                                RecognizedChar(
                                    ch: String(ch),
                                    box: CGRect(
                                        x: box.minX + CGFloat(i) * w,
                                        y: box.minY,
                                        width: w, height: box.height)))
                        }
                    }
                }
            }
            out.append(RecognizedLine(text: text, box: quadBox(lineObj), chars: chars))
        }
        return out
    }
}
