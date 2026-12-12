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
        print("NativePolicyTests passed")
    }
}
