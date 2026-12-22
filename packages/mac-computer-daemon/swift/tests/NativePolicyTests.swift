// Compile this file with NativePolicy.swift only. No AppKit, window creation or input injection.
import Foundation

@main
struct NativePolicyTests {
    static func main() {
        func resolve(_ name: String?, _ bundle: String? = nil, url: String? = nil, move: Bool = true) -> NativeApplication? {
            NativeApplication.resolve(name: name, bundle: bundle, url: url, move: move)
        }
        precondition(resolve("TextEdit.app")?.bundle == "com.apple.TextEdit")
        precondition(resolve(nil, "com.apple.Calculator")?.name == "Calculator")
        for name in ["Safari", "Chrome", "Google Chrome.app", "Chromium", "Firefox", "Arc", "../TextEdit", "Unknown"] {
            precondition(resolve(name) == nil)
            precondition(resolve(name, "com.apple.TextEdit") == nil)
        }
        precondition(resolve(nil, "com.google.Chrome") == nil)
        precondition(resolve("TextEdit", "com.google.Chrome") == nil)
        precondition(resolve("TextEdit", url: "https://example.com") == nil)
        precondition(resolve("Calculator", move: false) == nil)
        precondition(resolve(nil) == nil)

        let now = Date()
        let id = NativeWindowID(pid: 12, launch: now, number: 100)
        precondition(id.isFresh(start: now, existing: [11]))
        precondition(!id.isFresh(start: now, existing: [12]))
        precondition(!id.isFresh(start: now.addingTimeInterval(1), existing: []))
        let display = CGRect(x: 1920, y: 0, width: 1280, height: 800)
        let frame = CGRect(x: 1950, y: 30, width: 400, height: 300)
        func allows(_ live: NativeWindowID, _ rect: CGRect, same: Bool = true, at: CGPoint? = nil) -> Bool {
            id.accepts(current: live, sameElement: same, frame: rect, display: display, point: at)
        }
        precondition(allows(id, frame))
        precondition(allows(id, frame, at: CGPoint(x: 1980, y: 40)))
        precondition(!allows(id, frame, at: CGPoint(x: 2400, y: 40)))
        precondition(!allows(id, frame, same: false))
        precondition(!allows(id, frame.offsetBy(dx: -80, dy: 0)))
        precondition(!allows(id, frame.offsetBy(dx: -1920, dy: 0)))
        precondition(!allows(NativeWindowID(pid: 12, launch: now.addingTimeInterval(1), number: 100), frame))
        precondition(!allows(NativeWindowID(pid: 12, launch: now, number: 101), frame))
        precondition(!allows(NativeWindowID(pid: 42, launch: now, number: 100), frame))

        for key in ["x", "c", "v", "Tab", "q", "n", "o"] {
            precondition(NativeInput.flags(key: key, modifiers: ["COMMAND"]) == nil)
        }
        precondition(NativeInput.flags(key: "cmd", modifiers: []) == nil)
        precondition(NativeInput.flags(key: "a", modifiers: ["cmd"]) == .maskCommand)
        precondition(NativeInput.flags(key: "enter", modifiers: []) == [])

        // Degenerate 1x1 headless placeholder display must not be treated as a physical monitor.
        precondition(NativeDisplayGeometry.isDegenerateDisplay(width: 1, height: 1))
        precondition(NativeDisplayGeometry.isDegenerateDisplay(width: 0, height: 0))
        precondition(!NativeDisplayGeometry.isDegenerateDisplay(width: 1920, height: 1080))
        precondition(!NativeDisplayGeometry.isDegenerateDisplay(width: 1280, height: 800))

        // Secondary-display relative coordinate mapping (1x and Retina 2x screenshot scale).
        let p1 = NativeDisplayGeometry.mapRelativePoint(x: 640, y: 400, inputWidth: 1280, inputHeight: 800, displayBounds: display)
        precondition(p1 == CGPoint(x: 2560, y: 400))
        let pRetina = NativeDisplayGeometry.mapRelativePoint(x: 1280, y: 800, inputWidth: 2560, inputHeight: 1600, displayBounds: display)
        precondition(pRetina == CGPoint(x: 2560, y: 400))
        // Negative-origin secondary display and out-of-bounds rejection.
        let negDisplay = CGRect(x: -1280, y: 0, width: 1280, height: 800)
        precondition(NativeDisplayGeometry.mapRelativePoint(x: 100, y: 200, inputWidth: 1280, inputHeight: 800, displayBounds: negDisplay) == CGPoint(x: -1180, y: 200))
        precondition(NativeDisplayGeometry.mapRelativePoint(x: 1281, y: 400, inputWidth: 1280, inputHeight: 800, displayBounds: display) == nil)
        precondition(NativeDisplayGeometry.mapRelativePoint(x: -1, y: 400, inputWidth: 1280, inputHeight: 800, displayBounds: display) == nil)

        // Global CG top-left -> AppKit window-local bottom-left conversion.
        let winFrame = CGRect(x: 1920, y: 45, width: 400, height: 300)
        precondition(NativeDisplayGeometry.globalToWindowLocalAppKit(globalPoint: CGPoint(x: 2120, y: 145), windowFrame: winFrame) == CGPoint(x: 200, y: 200))
        precondition(NativeDisplayGeometry.globalToWindowLocalAppKit(globalPoint: CGPoint(x: 1900, y: 145), windowFrame: winFrame) == nil)
        precondition(NativeDisplayGeometry.framesMatch(winFrame, CGRect(x: 1920.5, y: 45, width: 399.5, height: 300)))
        precondition(!NativeDisplayGeometry.framesMatch(winFrame, CGRect(x: 1925, y: 45, width: 400, height: 300)))

        // AX press decision & state-change comparison (never retry on timeout/cannotComplete).
        precondition(NativeClickDecision.isPressableRole("AXButton"))
        precondition(NativeClickDecision.isPressableRole("AXCheckBox"))
        precondition(!NativeClickDecision.isPressableRole("AXStaticText"))
        precondition(NativeClickDecision.shouldFallbackToPostToPid(axErrorRaw: -25206))
        precondition(!NativeClickDecision.shouldFallbackToPostToPid(axErrorRaw: -25204)) // kAXErrorCannotComplete
        let before = NativeElementState(role: "AXButton", title: "确定", value: nil, enabled: true, focused: false, windowTitle: "Dialog", windowCount: 1)
        let same = NativeElementState(role: "AXButton", title: "确定", value: nil, enabled: true, focused: false, windowTitle: "Dialog", windowCount: 1)
        let changed = NativeElementState(role: "AXButton", title: "已确定", value: nil, enabled: true, focused: true, windowTitle: "Dialog", windowCount: 1)
        precondition(!NativeClickDecision.didControlStateChange(before: before, after: same))
        precondition(NativeClickDecision.didControlStateChange(before: before, after: changed))
        precondition(NativeClickDecision.didControlStateChange(before: before, after: nil))
        print("NativePolicyTests passed")
    }
}
