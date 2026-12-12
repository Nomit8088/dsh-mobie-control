import CoreGraphics
import Foundation

// Generic launch is opt-in. Names, paths, URL handlers and arbitrary bundles are
// not sufficient evidence that launching an app creates an isolated native window.
struct NativeApplication: Equatable {
    let name: String
    let bundle: String
    let url: URL

    private init(_ name: String, _ bundle: String, utility: Bool = false) {
        self.name = name
        self.bundle = "com.apple." + bundle
        let root = utility ? "/System/Applications/Utilities" : "/System/Applications"
        self.url = URL(fileURLWithPath: "\(root)/\(name).app", isDirectory: true)
    }

    private static let supported = [
        NativeApplication("Calculator", "calculator"), NativeApplication("TextEdit", "TextEdit"),
        NativeApplication("Preview", "Preview"), NativeApplication("Dictionary", "Dictionary"),
        NativeApplication("Chess", "Chess"), NativeApplication("QuickTime Player", "QuickTimePlayerX"),
        NativeApplication("Grapher", "grapher", utility: true),
    ]

    static func resolve(name: String?, bundle: String?, url: String?, move: Bool) -> Self? {
        guard move, (url ?? "").isEmpty else { return nil }
        let app = (name ?? "").lowercased(), id = (bundle ?? "").lowercased()
        guard !app.isEmpty || !id.isEmpty else { return nil }
        return supported.first {
            let canonical = $0.name.lowercased()
            return (app.isEmpty || app == canonical || app == canonical + ".app") &&
                (id.isEmpty || id == $0.bundle.lowercased())
        }
    }
}

struct NativeWindowID: Equatable {
    let pid: Int32
    let launch: Date
    let number: UInt32

    func isFresh(start: Date, existing: Set<Int32>) -> Bool {
        pid > 0 && number > 0 && launch >= start && !existing.contains(pid)
    }

    func accepts(current: Self, sameElement: Bool, frame: CGRect, display: CGRect, point: CGPoint?) -> Bool {
        guard self == current, sameElement, !frame.isEmpty, display.contains(frame) else { return false }
        return point.map { frame.contains($0) } ?? true
    }
}

enum NativeInput {
    static func flags(key: String, modifiers: [String]) -> CGEventFlags? {
        let key = key.lowercased()
        guard !["cmd", "command", "shift", "alt", "option", "ctrl", "control"].contains(key) else { return nil }
        var flags: CGEventFlags = []
        for modifier in modifiers {
            switch modifier.lowercased() {
            case "shift": flags.insert(.maskShift)
            case "cmd", "command", "meta", "super":
                guard ["a", "z", "left", "right", "up", "down"].contains(key) else { return nil }
                flags.insert(.maskCommand)
            default: return nil
            }
        }
        return flags
    }
}
