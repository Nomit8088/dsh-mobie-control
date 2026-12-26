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

/// Pure geometry helpers for secondary-display / Retina coordinate mapping and window matching.
enum NativeDisplayGeometry {
    /// Headless macOS hosts can temporarily expose a 1x1 dummy framebuffer that should not
    /// be treated as a real physical monitor.
    static func isDegenerateDisplay(width: Double, height: Double) -> Bool {
        !width.isFinite || !height.isFinite || width < 320.0 || height < 240.0
    }

    /// Maps coordinates relative to an observed screenshot (0..inputWidth x 0..inputHeight)
    /// into global CoreGraphics display points inside `displayBounds`.
    /// Scales proportionally when screenshot dimensions differ from logical bounds (e.g. Retina 2x).
    static func mapRelativePoint(
        x: Double,
        y: Double,
        inputWidth: Double,
        inputHeight: Double,
        displayBounds: CGRect
    ) -> CGPoint? {
        guard x.isFinite, y.isFinite, inputWidth.isFinite, inputHeight.isFinite,
              inputWidth > 0, inputHeight > 0,
              displayBounds.width > 0, displayBounds.height > 0,
              x >= 0.0, x <= inputWidth, y >= 0.0, y <= inputHeight else {
            return nil
        }
        let scaledX = x * (Double(displayBounds.width) / inputWidth)
        let scaledY = y * (Double(displayBounds.height) / inputHeight)
        let clampedX = min(max(0.0, scaledX), max(0.0, Double(displayBounds.width) - 1.0))
        let clampedY = min(max(0.0, scaledY), max(0.0, Double(displayBounds.height) - 1.0))
        let globalPoint = CGPoint(x: displayBounds.origin.x + clampedX, y: displayBounds.origin.y + clampedY)
        return displayBounds.contains(globalPoint) ? globalPoint : nil
    }

    /// Converts a global CoreGraphics top-left point inside `windowFrame` into AppKit window-local
    /// bottom-left coordinates required by `NSEvent.mouseEvent`.
    static func globalToWindowLocalAppKit(globalPoint: CGPoint, windowFrame: CGRect) -> CGPoint? {
        guard !windowFrame.isEmpty, windowFrame.contains(globalPoint) else { return nil }
        return CGPoint(x: globalPoint.x - windowFrame.minX, y: windowFrame.maxY - globalPoint.y)
    }

    /// Tolerates minor sub-pixel/rounding differences between WindowServer CG bounds and AX bounds.
    static func framesMatch(_ a: CGRect, _ b: CGRect, tolerance: CGFloat = 1.0) -> Bool {
        abs(a.origin.x - b.origin.x) <= tolerance
            && abs(a.origin.y - b.origin.y) <= tolerance
            && abs(a.size.width - b.size.width) <= tolerance
            && abs(a.size.height - b.size.height) <= tolerance
    }
}

struct NativeElementState: Equatable {
    let role: String?
    let title: String?
    let value: String?
    let enabled: Bool?
    let focused: Bool?
    let windowTitle: String?
    let windowCount: Int

    func toDictionary() -> [String: Any] {
        var dict: [String: Any] = ["windowCount": windowCount]
        if let role { dict["role"] = role }
        if let title { dict["title"] = title }
        if let value { dict["value"] = value }
        if let enabled { dict["enabled"] = enabled }
        if let focused { dict["focused"] = focused }
        if let windowTitle { dict["windowTitle"] = windowTitle }
        return dict
    }
}

/// Pure policy helpers for native control press delivery and before/after state comparison.
enum NativeClickDecision {
    private static let pressableRoles: Set<String> = [
        "AXButton",
        "AXCheckBox",
        "AXRadioButton",
        "AXPopUpButton",
        "AXDisclosureTriangle",
        "AXIncrementor",
        "AXLink",
    ]

    static func isPressableRole(_ role: String?) -> Bool {
        guard let role else { return false }
        return pressableRoles.contains(role)
    }

    /// Fall back from AXPress to process-directed CGEvent ONLY when the element explicitly
    /// does not support the AX action; never retry on timeout/cannotComplete to avoid double-clicking.
    static func shouldFallbackToPostToPid(axErrorRaw: Int32) -> Bool {
        // kAXErrorActionUnsupported = -25206, kAXErrorAttributeUnsupported = -25205, kAXErrorIllegalArgument = -25201
        return axErrorRaw == -25206 || axErrorRaw == -25205 || axErrorRaw == -25201
    }

    static func didControlStateChange(before: NativeElementState, after: NativeElementState?) -> Bool {
        guard let after else { return true }
        return before != after
    }
}
