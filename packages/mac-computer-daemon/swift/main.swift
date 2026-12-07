import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ScreenCaptureKit

// MARK: - Constants & Errors

let kCetusVendorID: UInt32 = 0xCE70
let kCetusPrimaryProductID: UInt32 = 0x0001
let kCetusBotProductID: UInt32 = 0x0002
let kHeadlessVendorID: UInt32 = 0x756E6B6E // "unkn"
let kHeadlessModelID: UInt32 = 0x76697274  // "virt"

struct HelperError: Error {
    let code: String
    let message: String
    let details: [String: Any]?

    init(_ code: String, _ message: String, details: [String: Any]? = nil) {
        self.code = code
        self.message = message
        self.details = details
    }
}

struct HelperConfig {
    let socketPath: String
    let primaryWidth: Int
    let primaryHeight: Int
    let botWidth: Int
    let botHeight: Int
    let createVirtualDisplays: Bool

    static func parse(args: [String]) -> HelperConfig {
        var socketPath = (NSHomeDirectory() as NSString).appendingPathComponent(".cetus-computer-daemon/helper.sock")
        var primaryWidth = 1920
        var primaryHeight = 1080
        var botWidth = 1280
        var botHeight = 800
        var createVirtualDisplays = true

        var i = 1
        while i < args.count {
            let arg = args[i]
            switch arg {
            case "--socket":
                if i + 1 < args.count {
                    socketPath = args[i + 1]
                    i += 1
                }
            case "--primary-width":
                if i + 1 < args.count, let v = Int(args[i + 1]), v >= 800, v <= 7680 {
                    primaryWidth = v
                    i += 1
                }
            case "--primary-height":
                if i + 1 < args.count, let v = Int(args[i + 1]), v >= 600, v <= 4320 {
                    primaryHeight = v
                    i += 1
                }
            case "--bot-width":
                if i + 1 < args.count, let v = Int(args[i + 1]), v >= 640, v <= 3840 {
                    botWidth = v
                    i += 1
                }
            case "--bot-height":
                if i + 1 < args.count, let v = Int(args[i + 1]), v >= 480, v <= 2400 {
                    botHeight = v
                    i += 1
                }
            case "--no-virtual-displays":
                createVirtualDisplays = false
            default:
                break
            }
            i += 1
        }
        return HelperConfig(
            socketPath: socketPath,
            primaryWidth: primaryWidth,
            primaryHeight: primaryHeight,
            botWidth: botWidth,
            botHeight: botHeight,
            createVirtualDisplays: createVirtualDisplays
        )
    }
}

// MARK: - Display Manager (Dual Virtual Display + Strict Bot Origin Pinning)

final class DisplayManager {
    private let config: HelperConfig
    private let queue = DispatchQueue(label: "dev.cetus.computer-helper.display")
    private var primaryVirtualDisplay: CGVirtualDisplay?
    private var botVirtualDisplay: CGVirtualDisplay?

    private(set) var primaryDisplayID: CGDirectDisplayID = CGMainDisplayID()
    private(set) var botDisplayID: CGDirectDisplayID = 0
    private(set) var physicalDisplayCount: Int = 0
    private(set) var virtualReady: Bool = false

    init(config: HelperConfig) {
        self.config = config
    }

    static func activeDisplayIDs() -> [CGDirectDisplayID] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else {
            return []
        }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else {
            return []
        }
        return Array(ids.prefix(Int(count)))
    }

    static func isHeadlessOrVirtualDisplay(_ displayID: CGDirectDisplayID) -> Bool {
        let vendor = CGDisplayVendorNumber(displayID)
        let model = CGDisplayModelNumber(displayID)
        if vendor == kHeadlessVendorID || model == kHeadlessModelID {
            return true
        }
        if vendor == 0 && model == 0 {
            return true
        }
        if vendor == kCetusVendorID {
            return true
        }
        return false
    }

    func setupVirtualDisplays() {
        guard config.createVirtualDisplays else {
            let active = DisplayManager.activeDisplayIDs()
            physicalDisplayCount = active.filter { !DisplayManager.isHeadlessOrVirtualDisplay($0) }.count
            primaryDisplayID = CGMainDisplayID()
            botDisplayID = 0
            virtualReady = false
            return
        }

        let existing = DisplayManager.activeDisplayIDs()
        let physical = existing.filter { !DisplayManager.isHeadlessOrVirtualDisplay($0) }
        physicalDisplayCount = physical.count

        var targetBotOriginX: Int32 = Int32(config.primaryWidth)
        var primaryID: CGDirectDisplayID = CGMainDisplayID()

        if physical.isEmpty {
            // Headless Mac mini: create Primary (1920x1080) + Bot Secondary (1280x800).
            if let primary = createVirtualDisplay(
                name: "Cetus Host Primary",
                width: UInt32(config.primaryWidth),
                height: UInt32(config.primaryHeight),
                productID: kCetusPrimaryProductID,
                serial: 1,
                sizeMM: CGSize(width: 527, height: 296)
            ) {
                primaryVirtualDisplay = primary
                primaryID = primary.displayID
                _ = waitForDisplayOnline(primaryID, timeoutSeconds: 3.0)
            }
            targetBotOriginX = Int32(config.primaryWidth)
        } else {
            // Physical monitor(s) connected: keep primary untouched, create only Bot secondary.
            let mainID = CGMainDisplayID()
            primaryID = physical.contains(mainID) ? mainID : physical[0]
            let mainBounds = CGDisplayBounds(primaryID)
            if physical.count == 1 {
                targetBotOriginX = Int32(round(mainBounds.origin.x + mainBounds.size.width))
            } else {
                let rightmost = physical.map { CGDisplayBounds($0).maxX }.max() ?? (mainBounds.origin.x + mainBounds.size.width)
                targetBotOriginX = Int32(round(rightmost))
            }
        }

        primaryDisplayID = primaryID

        guard let bot = createVirtualDisplay(
            name: "Cetus Bot Display",
            width: UInt32(config.botWidth),
            height: UInt32(config.botHeight),
            productID: kCetusBotProductID,
            serial: 2,
            sizeMM: CGSize(width: 331, height: 207)
        ) else {
            fputs("[CetusComputerHelper] ERROR: failed to create Bot CGVirtualDisplay\n", stderr)
            virtualReady = false
            return
        }

        botVirtualDisplay = bot
        botDisplayID = bot.displayID
        guard waitForDisplayOnline(botDisplayID, timeoutSeconds: 3.0) else {
            fputs("[CetusComputerHelper] ERROR: Bot virtual display did not come online\n", stderr)
            virtualReady = false
            return
        }

        // Explicitly pin Primary at (0, 0) (when created by us) and Bot at (mainWidth, 0).
        // Retry briefly because WindowServer may settle virtual display layout asynchronously.
        let pinPrimary = physical.isEmpty && primaryVirtualDisplay != nil
        var pinned = false
        for attempt in 0..<12 {
            configureOrigins(
                primaryID: pinPrimary ? primaryDisplayID : nil,
                botID: botDisplayID,
                botOriginX: targetBotOriginX,
                botOriginY: 0
            )
            usleep(150_000)
            let bBounds = CGDisplayBounds(botDisplayID)
            let pBounds = CGDisplayBounds(primaryDisplayID)
            let expectedX = Double(targetBotOriginX)
            let okBot = abs(bBounds.origin.x - expectedX) < 1.0 && abs(bBounds.origin.y) < 1.0
            let okPrimary = !pinPrimary || (abs(pBounds.origin.x) < 1.0 && abs(pBounds.origin.y) < 1.0)
            if okBot && okPrimary {
                pinned = true
                if attempt >= 1 {
                    break
                }
            }
        }

        let finalBotBounds = CGDisplayBounds(botDisplayID)
        virtualReady = botDisplayID != 0 && finalBotBounds.width >= Double(config.botWidth) && finalBotBounds.height >= Double(config.botHeight) && pinned
        fputs("[CetusComputerHelper] displays ready=\(virtualReady) primary=\(primaryDisplayID) bot=\(botDisplayID) botBounds=\(finalBotBounds) physical=\(physicalDisplayCount)\n", stderr)
    }

    private func createVirtualDisplay(
        name: String,
        width: UInt32,
        height: UInt32,
        productID: UInt32,
        serial: UInt32,
        sizeMM: CGSize
    ) -> CGVirtualDisplay? {
        let desc = CGVirtualDisplayDescriptor()
        desc.vendorID = kCetusVendorID
        desc.productID = productID
        desc.serialNum = serial
        desc.name = name
        desc.sizeInMillimeters = sizeMM
        desc.maxPixelsWide = width
        desc.maxPixelsHigh = height
        desc.redPrimary = CGPoint(x: 0.64, y: 0.33)
        desc.greenPrimary = CGPoint(x: 0.30, y: 0.60)
        desc.bluePrimary = CGPoint(x: 0.15, y: 0.06)
        desc.whitePoint = CGPoint(x: 0.3127, y: 0.3290)
        desc.queue = queue
        desc.terminationHandler = { _, _ in
            fputs("[CetusComputerHelper] virtual display terminated: \(name)\n", stderr)
        }

        guard let display = CGVirtualDisplay(descriptor: desc) else {
            return nil
        }
        let settings = CGVirtualDisplaySettings()
        settings.hiDPI = 0
        settings.modes = [CGVirtualDisplayMode(width: width, height: height, refreshRate: 60.0)]
        guard display.apply(settings) else {
            return nil
        }
        return display
    }

    private func waitForDisplayOnline(_ displayID: CGDirectDisplayID, timeoutSeconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            let active = DisplayManager.activeDisplayIDs()
            if active.contains(displayID) {
                let bounds = CGDisplayBounds(displayID)
                if bounds.width > 0 && bounds.height > 0 {
                    return true
                }
            }
            usleep(100_000)
        }
        return false
    }

    private func configureOrigins(primaryID: CGDirectDisplayID?, botID: CGDirectDisplayID, botOriginX: Int32, botOriginY: Int32) {
        var cfg: CGDisplayConfigRef?
        guard CGBeginDisplayConfiguration(&cfg) == .success, let configRef = cfg else {
            return
        }
        if let pID = primaryID {
            CGConfigureDisplayOrigin(configRef, pID, 0, 0)
        }
        CGConfigureDisplayOrigin(configRef, botID, botOriginX, botOriginY)
        CGCompleteDisplayConfiguration(configRef, .forSession)
    }

    func teardown() {
        botVirtualDisplay = nil
        primaryVirtualDisplay = nil
        botDisplayID = 0
        virtualReady = false
    }

    func botBounds() -> CGRect {
        guard botDisplayID != 0 else { return .zero }
        return CGDisplayBounds(botDisplayID)
    }

    func primaryBounds() -> CGRect {
        return CGDisplayBounds(primaryDisplayID)
    }

    /// Strict coordinate mapping: accepts only logical coordinates inside 0..botWidth x 0..botHeight.
    /// Rejects any out-of-bounds value and asserts mapped global point stays strictly inside botBounds.
    func mapBotPoint(x: Double, y: Double) throws -> CGPoint {
        guard virtualReady, botDisplayID != 0 else {
            throw HelperError("computer/unavailable", "Bot virtual display is not ready")
        }
        guard x.isFinite, y.isFinite else {
            throw HelperError("computer/invalid-argument", "Coordinates must be finite numbers")
        }
        let maxW = Double(config.botWidth)
        let maxH = Double(config.botHeight)
        guard x >= 0.0, x <= maxW, y >= 0.0, y <= maxH else {
            throw HelperError(
                "computer/invalid-argument",
                "Coordinate (\(x), \(y)) out of Bot display bounds 0..\(config.botWidth) x 0..\(config.botHeight)"
            )
        }
        let bounds = CGDisplayBounds(botDisplayID)
        guard bounds.width > 0, bounds.height > 0 else {
            throw HelperError("computer/unavailable", "Bot display bounds unavailable")
        }
        let clampedX = min(x, bounds.width - 1.0)
        let clampedY = min(y, bounds.height - 1.0)
        let globalPoint = CGPoint(x: bounds.origin.x + clampedX, y: bounds.origin.y + clampedY)
        guard bounds.contains(globalPoint) else {
            throw HelperError("computer/invalid-argument", "Mapped global point fell outside Bot display bounds")
        }
        return globalPoint
    }

    func snapshotInfo() -> [String: Any] {
        let bBounds = botBounds()
        let pBounds = primaryBounds()
        return [
            "virtualReady": virtualReady,
            "physicalDisplayCount": physicalDisplayCount,
            "primaryDisplayId": primaryDisplayID,
            "primaryOriginX": Int(round(pBounds.origin.x)),
            "primaryOriginY": Int(round(pBounds.origin.y)),
            "primaryWidth": Int(round(pBounds.size.width)),
            "primaryHeight": Int(round(pBounds.size.height)),
            "botDisplayId": botDisplayID,
            "originX": Int(round(bBounds.origin.x)),
            "originY": Int(round(bBounds.origin.y)),
            "width": virtualReady ? Int(round(bBounds.size.width)) : config.botWidth,
            "height": virtualReady ? Int(round(bBounds.size.height)) : config.botHeight,
            "scale": 1,
        ]
    }
}

// MARK: - Status & Session Inspector

final class StatusInspector {
    private let displays: DisplayManager
    private let input: InputManager

    init(displays: DisplayManager, input: InputManager) {
        self.displays = displays
        self.input = input
    }

    func isScreenLocked() -> Bool {
        guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else {
            return false
        }
        if let locked = dict["CGSSessionScreenIsLocked"] as? Bool {
            return locked
        }
        if let lockedNum = dict["CGSSessionScreenIsLocked"] as? NSNumber {
            return lockedNum.boolValue
        }
        return false
    }

    func tccState() -> (screenCapture: Bool, accessibility: Bool, postEvent: Bool) {
        let sc = CGPreflightScreenCaptureAccess()
        let ax = AXIsProcessTrusted()
        let post = CGPreflightPostEventAccess()
        return (sc, ax, post)
    }

    func frontmostAppInfo() -> [String: Any]? {
        var result: [String: Any]?
        let fetch = {
            if let app = NSWorkspace.shared.frontmostApplication {
                result = [
                    "bundleId": app.bundleIdentifier ?? "",
                    "name": app.localizedName ?? "",
                    "pid": app.processIdentifier,
                ]
            }
        }
        if Thread.isMainThread {
            fetch()
        } else {
            DispatchQueue.main.sync(execute: fetch)
        }
        return result
    }

    func botDisplayWindows() -> [[String: Any]] {
        let bBounds = displays.botBounds()
        guard bBounds.width > 0, bBounds.height > 0 else {
            return []
        }
        guard let rawList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return []
        }

        // Build pid -> bundleId map on main thread.
        var pidMap: [pid_t: (bundleId: String, name: String)] = [:]
        let buildMap = {
            for app in NSWorkspace.shared.runningApplications {
                pidMap[app.processIdentifier] = (app.bundleIdentifier ?? "", app.localizedName ?? "")
            }
        }
        if Thread.isMainThread {
            buildMap()
        } else {
            DispatchQueue.main.sync(execute: buildMap)
        }

        var windows: [[String: Any]] = []
        for entry in rawList {
            let layer = (entry[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
            if layer != 0 { continue }
            guard let boundsDict = entry[kCGWindowBounds as String] as? [String: Any],
                  let x = (boundsDict["X"] as? NSNumber)?.doubleValue,
                  let y = (boundsDict["Y"] as? NSNumber)?.doubleValue,
                  let w = (boundsDict["Width"] as? NSNumber)?.doubleValue,
                  let h = (boundsDict["Height"] as? NSNumber)?.doubleValue else {
                continue
            }
            if w < 20 || h < 20 { continue }
            let rect = CGRect(x: x, y: y, width: w, height: h)
            let intersection = rect.intersection(bBounds)
            if intersection.isNull || intersection.width < 10 || intersection.height < 10 {
                continue
            }
            let pid = pid_t((entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0)
            let ownerName = (entry[kCGWindowOwnerName as String] as? String) ?? pidMap[pid]?.name ?? ""
            let bundleId = pidMap[pid]?.bundleId ?? ""
            let windowId = (entry[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0
            var title = (entry[kCGWindowName as String] as? String) ?? ""
            if title.isEmpty && AXIsProcessTrusted() {
                title = WindowManager.readFocusedWindowTitle(pid: pid) ?? ""
            }
            windows.append([
                "windowId": windowId,
                "pid": pid,
                "bundleId": bundleId,
                "app": ownerName,
                "title": String(title.prefix(200)),
                "x": Int(round(x - bBounds.origin.x)),
                "y": Int(round(y - bBounds.origin.y)),
                "width": Int(round(w)),
                "height": Int(round(h)),
            ])
        }
        return windows
    }

    func fullStatus() -> [String: Any] {
        let locked = isScreenLocked()
        let tcc = tccState()
        let hid = input.hidIdleSnapshot()
        var displayInfo = displays.snapshotInfo()
        displayInfo["screenLocked"] = locked
        return [
            "pid": getpid(),
            "bundleId": Bundle.main.bundleIdentifier ?? "dev.cetus.computer-helper",
            "screenLocked": locked,
            "tcc": [
                "screenCapture": tcc.screenCapture,
                "accessibility": tcc.accessibility,
                "postEvent": tcc.postEvent,
            ],
            "hidIdleSeconds": hid.rawIdleSeconds,
            "humanIdleSeconds": hid.humanIdleSeconds,
            "humanActive": hid.humanActive,
            "display": displayInfo,
            "frontmostApp": frontmostAppInfo() as Any,
            "botDisplayWindows": botDisplayWindows(),
        ]
    }
}

// MARK: - Window & App Manager (AXUIElement Move to Bot Display)

final class WindowManager {
    private let displays: DisplayManager

    init(displays: DisplayManager) {
        self.displays = displays
    }

    static func readFocusedWindowTitle(pid: pid_t) -> String? {
        let appEl = AXUIElementCreateApplication(pid)
        var focusedRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &focusedRef) == .success,
           let win = focusedRef {
            var titleRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(win as! AXUIElement, kAXTitleAttribute as CFString, &titleRef) == .success,
               let title = titleRef as? String, !title.isEmpty {
                return title
            }
        }
        return nil
    }

    func openOrFocusApp(
        appName: String?,
        bundleId: String?,
        urlString: String?,
        moveToBotDisplay: Bool
    ) throws -> [String: Any] {
        var targetApp: NSRunningApplication?
        var resolvedBundleId = bundleId ?? ""
        var resolvedName = appName ?? ""

        // 1. Check already-running applications first.
        let findRunning: () -> NSRunningApplication? = {
            let running = NSWorkspace.shared.runningApplications
            if let bid = bundleId, !bid.isEmpty {
                if let match = running.first(where: { $0.bundleIdentifier?.caseInsensitiveCompare(bid) == .orderedSame }) {
                    return match
                }
            }
            if let name = appName, !name.isEmpty {
                if let match = running.first(where: { $0.localizedName?.caseInsensitiveCompare(name) == .orderedSame }) {
                    return match
                }
            }
            return nil
        }

        targetApp = Thread.isMainThread ? findRunning() : DispatchQueue.main.sync(execute: findRunning)

        // 2. Launch application if not already running (or open URL with app).
        let appURL = resolveApplicationURL(appName: appName, bundleId: bundleId)
        if let urlStr = urlString, !urlStr.isEmpty, let targetURL = URL(string: urlStr) {
            if let appURL = appURL {
                let sem = DispatchSemaphore(value: 0)
                var launched: NSRunningApplication?
                var launchErr: Error?
                DispatchQueue.main.async {
                    let cfg = NSWorkspace.OpenConfiguration()
                    cfg.activates = true
                    NSWorkspace.shared.open([targetURL], withApplicationAt: appURL, configuration: cfg) { app, err in
                        launched = app
                        launchErr = err
                        sem.signal()
                    }
                }
                _ = sem.wait(timeout: .now() + 8.0)
                if let err = launchErr {
                    throw HelperError("computer/unavailable", "Failed to open URL in application: \(err.localizedDescription)")
                }
                if let app = launched { targetApp = app }
            } else {
                let opened = DispatchQueue.main.sync { NSWorkspace.shared.open(targetURL) }
                if !opened {
                    throw HelperError("computer/unavailable", "Failed to open URL: \(urlStr)")
                }
            }
        } else if targetApp == nil {
            guard let appURL = appURL else {
                throw HelperError("computer/invalid-argument", "Application not found: \(bundleId ?? appName ?? "(empty)")")
            }
            let sem = DispatchSemaphore(value: 0)
            var launched: NSRunningApplication?
            var launchErr: Error?
            DispatchQueue.main.async {
                let cfg = NSWorkspace.OpenConfiguration()
                cfg.activates = true
                NSWorkspace.shared.openApplication(at: appURL, configuration: cfg) { app, err in
                    launched = app
                    launchErr = err
                    sem.signal()
                }
            }
            _ = sem.wait(timeout: .now() + 8.0)
            if let err = launchErr {
                throw HelperError("computer/unavailable", "Failed to launch application: \(err.localizedDescription)")
            }
            targetApp = launched
        } else if let existing = targetApp {
            DispatchQueue.main.sync {
                existing.unhide()
                _ = existing.activate(options: [.activateAllWindows])
            }
        }

        if let app = targetApp {
            resolvedBundleId = app.bundleIdentifier ?? resolvedBundleId
            resolvedName = app.localizedName ?? resolvedName
        }

        var moved = false
        var windowBoundsInfo: [String: Any]?
        if moveToBotDisplay, let app = targetApp, displays.virtualReady {
            // Poll briefly for standard window creation after app launch/activation.
            let deadline = Date().addingTimeInterval(2.5)
            while Date() < deadline {
                if let info = moveAppWindowToBotDisplay(pid: app.processIdentifier) {
                    moved = true
                    windowBoundsInfo = info
                    break
                }
                usleep(120_000)
            }
        }

        var out: [String: Any] = [
            "ok": true,
            "bundleId": resolvedBundleId,
            "app": resolvedName,
            "pid": targetApp?.processIdentifier ?? 0,
            "movedToBotDisplay": moved,
        ]
        if let wb = windowBoundsInfo {
            out["window"] = wb
        }
        return out
    }

    private func resolveApplicationURL(appName: String?, bundleId: String?) -> URL? {
        if let bid = bundleId, !bid.isEmpty {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid) {
                return url
            }
        }
        guard let rawName = appName, !rawName.isEmpty else {
            return nil
        }
        let cleaned = rawName.hasSuffix(".app") ? rawName : "\(rawName).app"
        let roots = [
            "/Applications",
            "/System/Applications",
            "/System/Applications/Utilities",
            (NSHomeDirectory() as NSString).appendingPathComponent("Applications"),
        ]
        let fm = FileManager.default
        for root in roots {
            let candidate = (root as NSString).appendingPathComponent(cleaned)
            if fm.fileExists(atPath: candidate) {
                return URL(fileURLWithPath: candidate)
            }
        }
        return nil
    }

    func moveAppWindowToBotDisplay(pid: pid_t) -> [String: Any]? {
        guard AXIsProcessTrusted() else { return nil }
        let bBounds = displays.botBounds()
        guard bBounds.width > 0, bBounds.height > 0 else { return nil }

        let appEl = AXUIElementCreateApplication(pid)
        guard let window = selectTargetWindow(appElement: appEl) else {
            return nil
        }

        // Compute target size fitting comfortably inside Bot display.
        var currentSize = CGSize(width: min(1200, bBounds.width - 40), height: min(740, bBounds.height - 40))
        var sizeRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeRef) == .success,
           let val = sizeRef, CFGetTypeID(val) == AXValueGetTypeID() {
            var s = CGSize.zero
            if AXValueGetValue(val as! AXValue, .cgSize, &s), s.width > 100, s.height > 100 {
                currentSize = CGSize(
                    width: min(s.width, bBounds.width - 20),
                    height: min(s.height, bBounds.height - 30)
                )
            }
        }

        var targetPos = CGPoint(
            x: bBounds.origin.x + max(10, floor((bBounds.width - currentSize.width) / 2.0)),
            y: bBounds.origin.y + max(25, floor((bBounds.height - currentSize.height) / 2.0))
        )
        var targetSize = currentSize

        // Set position -> size -> position again (some macOS apps constrain size against previous screen before move).
        if let posVal = AXValueCreate(.cgPoint, &targetPos) {
            AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, posVal)
        }
        if let sizeVal = AXValueCreate(.cgSize, &targetSize) {
            AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, sizeVal)
        }
        if let posVal = AXValueCreate(.cgPoint, &targetPos) {
            AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, posVal)
        }
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)

        // Read back actual frame.
        var actualPos = targetPos
        var actualSize = targetSize
        var posRead: CFTypeRef?
        if AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &posRead) == .success,
           let val = posRead, CFGetTypeID(val) == AXValueGetTypeID() {
            AXValueGetValue(val as! AXValue, .cgPoint, &actualPos)
        }
        var sizeRead: CFTypeRef?
        if AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeRead) == .success,
           let val = sizeRead, CFGetTypeID(val) == AXValueGetTypeID() {
            AXValueGetValue(val as! AXValue, .cgSize, &actualSize)
        }
        var title = ""
        var titleRead: CFTypeRef?
        if AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &titleRead) == .success,
           let t = titleRead as? String {
            title = t
        }

        return [
            "title": String(title.prefix(200)),
            "x": Int(round(actualPos.x - bBounds.origin.x)),
            "y": Int(round(actualPos.y - bBounds.origin.y)),
            "width": Int(round(actualSize.width)),
            "height": Int(round(actualSize.height)),
        ]
    }

    private func selectTargetWindow(appElement: AXUIElement) -> AXUIElement? {
        var focusedRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &focusedRef) == .success,
           let win = focusedRef {
            return (win as! AXUIElement)
        }
        var mainRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXMainWindowAttribute as CFString, &mainRef) == .success,
           let win = mainRef {
            return (win as! AXUIElement)
        }
        var windowsRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef) == .success,
           let list = windowsRef as? [AXUIElement], !list.isEmpty {
            for win in list {
                var subroleRef: CFTypeRef?
                if AXUIElementCopyAttributeValue(win, kAXSubroleAttribute as CFString, &subroleRef) == .success,
                   let subrole = subroleRef as? String, subrole == (kAXStandardWindowSubrole as String) {
                    return win
                }
            }
            return list[0]
        }
        return nil
    }
}

// MARK: - Input Manager (CGEvent Mouse/Keyboard, Dual-Mode Chinese Input, Cursor Restore, E-Stop)

final class InputManager {
    private let displays: DisplayManager
    private let lock = NSLock()
    private var lastSyntheticEndUptime: TimeInterval = 0
    private var lastRealHumanUptime: TimeInterval = 0
    private var lastRestoredCursor: CGPoint?

    init(displays: DisplayManager) {
        self.displays = displays
    }

    struct HidIdleSnapshot {
        let rawIdleSeconds: Double
        let humanIdleSeconds: Double
        let humanActive: Bool
    }

    func hidIdleSnapshot(thresholdSeconds: Double = 3.0) -> HidIdleSnapshot {
        let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .scrollWheel, .keyDown]
        var rawMin = Double.greatestFiniteMagnitude
        for t in types {
            let secs = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: t)
            if secs.isFinite && secs >= 0 && secs < rawMin {
                rawMin = secs
            }
        }
        if !rawMin.isFinite {
            rawMin = 3600.0
        }

        let now = ProcessInfo.processInfo.systemUptime
        let lastHidUptime = now - rawMin

        lock.lock()
        // If HID activity occurred AFTER our last synthetic input settling window, attribute to real host user.
        if lastHidUptime > lastSyntheticEndUptime + 0.15 {
            if lastHidUptime > lastRealHumanUptime {
                lastRealHumanUptime = lastHidUptime
            }
        } else if let restored = lastRestoredCursor, now > lastSyntheticEndUptime + 0.15 {
            // Also detect if cursor moved significantly away from our restored position.
            if let current = CGEvent(source: nil)?.location {
                let dist = hypot(current.x - restored.x, current.y - restored.y)
                if dist > 6.0 && lastHidUptime > lastRealHumanUptime {
                    lastRealHumanUptime = lastHidUptime
                }
            }
        }

        let humanIdle: Double
        if lastRealHumanUptime > 0 {
            humanIdle = max(0.0, now - lastRealHumanUptime)
        } else if lastSyntheticEndUptime > 0 {
            // Only our synthetic events have ever happened since startup.
            humanIdle = max(rawMin, now - lastSyntheticEndUptime + thresholdSeconds + 1.0)
        } else {
            humanIdle = rawMin
        }
        lock.unlock()

        return HidIdleSnapshot(
            rawIdleSeconds: round(rawMin * 1000.0) / 1000.0,
            humanIdleSeconds: round(humanIdle * 1000.0) / 1000.0,
            humanActive: humanIdle < thresholdSeconds
        )
    }

    private func markSyntheticEnd(restoredCursor: CGPoint? = nil) {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock()
        lastSyntheticEndUptime = now
        if let rc = restoredCursor {
            lastRestoredCursor = rc
        }
        lock.unlock()
    }

    func performMouse(
        action: String,
        x: Double,
        y: Double,
        toX: Double?,
        toY: Double?,
        button: String?,
        deltaX: Double?,
        deltaY: Double?,
        restoreCursor: Bool
    ) throws -> [String: Any] {
        guard CGPreflightPostEventAccess() else {
            throw HelperError("computer/permission-missing", "Accessibility / PostEvent permission is not granted")
        }

        let targetPt = try displays.mapBotPoint(x: x, y: y)
        let savedCursor = restoreCursor ? CGEvent(source: nil)?.location : nil
        let source = CGEventSource(stateID: .hidSystemState)

        switch action {
        case "move":
            postMouse(source: source, type: .mouseMoved, point: targetPt, button: .left, clickState: 0)

        case "click":
            let btn = (button ?? "left").lowercased()
            if btn == "right" {
                postMouse(source: source, type: .mouseMoved, point: targetPt, button: .right, clickState: 0)
                usleep(12_000)
                postMouse(source: source, type: .rightMouseDown, point: targetPt, button: .right, clickState: 1)
                usleep(20_000)
                postMouse(source: source, type: .rightMouseUp, point: targetPt, button: .right, clickState: 1)
            } else if btn == "middle" || btn == "center" {
                postMouse(source: source, type: .mouseMoved, point: targetPt, button: .center, clickState: 0)
                usleep(12_000)
                postMouse(source: source, type: .otherMouseDown, point: targetPt, button: .center, clickState: 1)
                usleep(20_000)
                postMouse(source: source, type: .otherMouseUp, point: targetPt, button: .center, clickState: 1)
            } else {
                postMouse(source: source, type: .mouseMoved, point: targetPt, button: .left, clickState: 0)
                usleep(12_000)
                postMouse(source: source, type: .leftMouseDown, point: targetPt, button: .left, clickState: 1)
                usleep(20_000)
                postMouse(source: source, type: .leftMouseUp, point: targetPt, button: .left, clickState: 1)
            }

        case "right_click":
            postMouse(source: source, type: .mouseMoved, point: targetPt, button: .right, clickState: 0)
            usleep(12_000)
            postMouse(source: source, type: .rightMouseDown, point: targetPt, button: .right, clickState: 1)
            usleep(20_000)
            postMouse(source: source, type: .rightMouseUp, point: targetPt, button: .right, clickState: 1)

        case "double_click":
            postMouse(source: source, type: .mouseMoved, point: targetPt, button: .left, clickState: 0)
            usleep(12_000)
            postMouse(source: source, type: .leftMouseDown, point: targetPt, button: .left, clickState: 1)
            usleep(15_000)
            postMouse(source: source, type: .leftMouseUp, point: targetPt, button: .left, clickState: 1)
            usleep(35_000)
            postMouse(source: source, type: .leftMouseDown, point: targetPt, button: .left, clickState: 2)
            usleep(15_000)
            postMouse(source: source, type: .leftMouseUp, point: targetPt, button: .left, clickState: 2)

        case "drag":
            guard let endX = toX, let endY = toY else {
                throw HelperError("computer/invalid-argument", "drag requires toX and toY")
            }
            let endPt = try displays.mapBotPoint(x: endX, y: endY)
            postMouse(source: source, type: .mouseMoved, point: targetPt, button: .left, clickState: 0)
            usleep(15_000)
            postMouse(source: source, type: .leftMouseDown, point: targetPt, button: .left, clickState: 1)
            usleep(20_000)
            let steps = 12
            for s in 1...steps {
                let frac = Double(s) / Double(steps)
                let ix = targetPt.x + (endPt.x - targetPt.x) * frac
                let iy = targetPt.y + (endPt.y - targetPt.y) * frac
                postMouse(source: source, type: .leftMouseDragged, point: CGPoint(x: ix, y: iy), button: .left, clickState: 1)
                usleep(12_000)
            }
            postMouse(source: source, type: .leftMouseUp, point: endPt, button: .left, clickState: 1)

        case "scroll":
            postMouse(source: source, type: .mouseMoved, point: targetPt, button: .left, clickState: 0)
            usleep(10_000)
            let dy = Int32(clamping: Int(round(deltaY ?? 0)))
            let dx = Int32(clamping: Int(round(deltaX ?? 0)))
            if let ev = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
                ev.location = targetPt
                ev.post(tap: .cghidEventTap)
            }

        default:
            throw HelperError("computer/invalid-argument", "Unsupported mouse action: \(action)")
        }

        var cursorRestored = false
        if restoreCursor, let saved = savedCursor {
            usleep(20_000) // keep well under 50ms restore SLA
            CGWarpMouseCursorPosition(saved)
            CGAssociateMouseAndMouseCursorPosition(1)
            cursorRestored = true
            markSyntheticEnd(restoredCursor: saved)
        } else {
            markSyntheticEnd(restoredCursor: nil)
        }

        return [
            "ok": true,
            "action": action,
            "x": x,
            "y": y,
            "cursorRestored": cursorRestored,
        ]
    }

    private func postMouse(source: CGEventSource?, type: CGEventType, point: CGPoint, button: CGMouseButton, clickState: Int64) {
        if let ev = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button) {
            if clickState > 0 {
                ev.setIntegerValueField(.mouseEventClickState, value: clickState)
            }
            ev.post(tap: .cghidEventTap)
        }
    }

    func performKeyboard(
        action: String,
        text: String?,
        mode: String?,
        key: String?,
        modifiers: [String]
    ) throws -> [String: Any] {
        guard CGPreflightPostEventAccess() else {
            throw HelperError("computer/permission-missing", "Accessibility / PostEvent permission is not granted")
        }

        let source = CGEventSource(stateID: .hidSystemState)
        switch action {
        case "type":
            guard let content = text, !content.isEmpty else {
                throw HelperError("computer/invalid-argument", "keyboard type requires non-empty text")
            }
            let selectedMode = resolveInputMode(text: content, requested: mode)
            if selectedMode == "unicode" {
                try typeUnicode(content, source: source)
            } else {
                try typeViaClipboard(content, source: source)
            }
            markSyntheticEnd()
            return [
                "ok": true,
                "action": "type",
                "mode": selectedMode,
                "length": content.count,
            ]

        case "hotkey", "key_press":
            guard let keyName = key, !keyName.isEmpty else {
                throw HelperError("computer/invalid-argument", "hotkey requires key name")
            }
            guard let keyCode = InputManager.keyCode(for: keyName) else {
                throw HelperError("computer/invalid-argument", "Unsupported key: \(keyName)")
            }
            let (flags, modCodes) = InputManager.parseModifiers(modifiers)
            for mc in modCodes {
                if let ev = CGEvent(keyboardEventSource: source, virtualKey: mc, keyDown: true) {
                    ev.flags = flags
                    ev.post(tap: .cghidEventTap)
                }
            }
            if !modCodes.isEmpty { usleep(10_000) }
            if let down = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true) {
                down.flags = flags
                down.post(tap: .cghidEventTap)
            }
            usleep(18_000)
            if let up = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) {
                up.flags = flags
                up.post(tap: .cghidEventTap)
            }
            if !modCodes.isEmpty { usleep(10_000) }
            for mc in modCodes.reversed() {
                if let ev = CGEvent(keyboardEventSource: source, virtualKey: mc, keyDown: false) {
                    ev.flags = []
                    ev.post(tap: .cghidEventTap)
                }
            }
            markSyntheticEnd()
            return [
                "ok": true,
                "action": action,
                "key": keyName,
                "modifiers": modifiers,
            ]

        case "key_down", "key_up":
            guard let keyName = key, !keyName.isEmpty, let keyCode = InputManager.keyCode(for: keyName) else {
                throw HelperError("computer/invalid-argument", "Unsupported key: \(key ?? "(nil)")")
            }
            let (flags, _) = InputManager.parseModifiers(modifiers)
            if let ev = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: action == "key_down") {
                ev.flags = flags
                ev.post(tap: .cghidEventTap)
            }
            markSyntheticEnd()
            return ["ok": true, "action": action, "key": keyName]

        default:
            throw HelperError("computer/invalid-argument", "Unsupported keyboard action: \(action)")
        }
    }

    private func resolveInputMode(text: String, requested: String?) -> String {
        switch (requested ?? "auto").lowercased() {
        case "unicode":
            return "unicode"
        case "clipboard":
            return "clipboard"
        default:
            let hasControl = text.contains("\n") || text.contains("\r") || text.contains("\t")
            return (!hasControl && text.utf16.count <= 64) ? "unicode" : "clipboard"
        }
    }

    private func typeUnicode(_ text: String, source: CGEventSource?) throws {
        let utf16 = Array(text.utf16)
        let chunkSize = 16 // macOS CGEventKeyboardSetUnicodeString safely accepts <= 20 UTF-16 units per event
        var offset = 0
        while offset < utf16.count {
            let end = min(offset + chunkSize, utf16.count)
            var slice = Array(utf16[offset..<end])
            if let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true) {
                down.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
                down.post(tap: .cghidEventTap)
            }
            usleep(6_000)
            if let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) {
                up.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
                up.post(tap: .cghidEventTap)
            }
            usleep(8_000)
            offset = end
        }
    }

    private func typeViaClipboard(_ text: String, source: CGEventSource?) throws {
        var backup: [[(NSPasteboard.PasteboardType, Data)]] = []
        var expectedChangeCount: Int = 0

        DispatchQueue.main.sync {
            let pb = NSPasteboard.general
            if let items = pb.pasteboardItems {
                for item in items {
                    var pairs: [(NSPasteboard.PasteboardType, Data)] = []
                    for t in item.types {
                        if let data = item.data(forType: t) {
                            pairs.append((t, data))
                        }
                    }
                    if !pairs.isEmpty {
                        backup.append(pairs)
                    }
                }
            }
            pb.clearContents()
            pb.setString(text, forType: .string)
            expectedChangeCount = pb.changeCount
        }

        // Post Cmd+V (kVK_ANSI_V = 9)
        usleep(15_000)
        if let cmdDown = CGEvent(keyboardEventSource: source, virtualKey: 0x37, keyDown: true) {
            cmdDown.flags = .maskCommand
            cmdDown.post(tap: .cghidEventTap)
        }
        usleep(10_000)
        if let vDown = CGEvent(keyboardEventSource: source, virtualKey: 0x09, keyDown: true) {
            vDown.flags = .maskCommand
            vDown.post(tap: .cghidEventTap)
        }
        usleep(20_000)
        if let vUp = CGEvent(keyboardEventSource: source, virtualKey: 0x09, keyDown: false) {
            vUp.flags = .maskCommand
            vUp.post(tap: .cghidEventTap)
        }
        usleep(10_000)
        if let cmdUp = CGEvent(keyboardEventSource: source, virtualKey: 0x37, keyDown: false) {
            cmdUp.flags = []
            cmdUp.post(tap: .cghidEventTap)
        }

        // Wait for target app to consume clipboard before restoring previous content.
        usleep(130_000)

        DispatchQueue.main.sync {
            let pb = NSPasteboard.general
            guard pb.changeCount == expectedChangeCount else {
                return
            }
            pb.clearContents()
            if !backup.isEmpty {
                var restoredItems: [NSPasteboardItem] = []
                for pairs in backup {
                    let item = NSPasteboardItem()
                    for (t, data) in pairs {
                        item.setData(data, forType: t)
                    }
                    restoredItems.append(item)
                }
                pb.writeObjects(restoredItems)
            }
        }
    }

    /// Emergency Stop: release all modifier keys (left & right Cmd/Ctrl/Alt/Shift) and mouse buttons.
    func releaseAllModifiers() -> [String: Any] {
        let source = CGEventSource(stateID: .hidSystemState)
        let modifierKeyCodes: [CGKeyCode] = [
            0x37, // Left Command
            0x36, // Right Command
            0x38, // Left Shift
            0x3C, // Right Shift
            0x3A, // Left Option/Alt
            0x3D, // Right Option/Alt
            0x3B, // Left Control
            0x3E, // Right Control
        ]
        for code in modifierKeyCodes {
            if let ev = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) {
                ev.flags = []
                ev.post(tap: .cghidEventTap)
            }
        }
        if let cur = CGEvent(source: nil)?.location {
            if let leftUp = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: cur, mouseButton: .left) {
                leftUp.post(tap: .cghidEventTap)
            }
            if let rightUp = CGEvent(mouseEventSource: source, mouseType: .rightMouseUp, mouseCursorPosition: cur, mouseButton: .right) {
                rightUp.post(tap: .cghidEventTap)
            }
        }
        markSyntheticEnd()
        return ["ok": true, "releasedModifiers": modifierKeyCodes.count]
    }

    static func parseModifiers(_ mods: [String]) -> (CGEventFlags, [CGKeyCode]) {
        var flags: CGEventFlags = []
        var codes: [CGKeyCode] = []
        for raw in mods {
            switch raw.lowercased() {
            case "cmd", "command", "meta", "super":
                if !flags.contains(.maskCommand) {
                    flags.insert(.maskCommand)
                    codes.append(0x37)
                }
            case "ctrl", "control":
                if !flags.contains(.maskControl) {
                    flags.insert(.maskControl)
                    codes.append(0x3B)
                }
            case "alt", "option", "opt":
                if !flags.contains(.maskAlternate) {
                    flags.insert(.maskAlternate)
                    codes.append(0x3A)
                }
            case "shift":
                if !flags.contains(.maskShift) {
                    flags.insert(.maskShift)
                    codes.append(0x38)
                }
            default:
                break
            }
        }
        return (flags, codes)
    }

    static func keyCode(for name: String) -> CGKeyCode? {
        let map: [String: CGKeyCode] = [
            "a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05, "z": 0x06, "x": 0x07,
            "c": 0x08, "v": 0x09, "b": 0x0B, "q": 0x0C, "w": 0x0D, "e": 0x0E, "r": 0x0F, "y": 0x10,
            "t": 0x11, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17, "=": 0x18,
            "9": 0x19, "7": 0x1A, "-": 0x1B, "8": 0x1C, "0": 0x1D, "]": 0x1E, "o": 0x1F, "u": 0x20,
            "[": 0x21, "i": 0x22, "p": 0x23, "l": 0x25, "j": 0x26, "'": 0x27, "k": 0x28, ";": 0x29,
            "\\": 0x2A, ",": 0x2B, "/": 0x2C, "n": 0x2D, "m": 0x2E, ".": 0x2F, "`": 0x32,
            "return": 0x24, "enter": 0x24,
            "tab": 0x30,
            "space": 0x31, " ": 0x31,
            "backspace": 0x33, "delete": 0x33,
            "escape": 0x35, "esc": 0x35,
            "forwarddelete": 0x75, "del": 0x75,
            "left": 0x7B, "arrowleft": 0x7B,
            "right": 0x7C, "arrowright": 0x7C,
            "down": 0x7D, "arrowdown": 0x7D,
            "up": 0x7E, "arrowup": 0x7E,
            "home": 0x73, "end": 0x77,
            "pageup": 0x74, "pagedown": 0x79,
            "f1": 0x7A, "f2": 0x78, "f3": 0x63, "f4": 0x76, "f5": 0x60, "f6": 0x61,
            "f7": 0x62, "f8": 0x64, "f9": 0x65, "f10": 0x6D, "f11": 0x67, "f12": 0x6F,
            "cmd": 0x37, "command": 0x37, "shift": 0x38, "alt": 0x3A, "option": 0x3A, "ctrl": 0x3B, "control": 0x3B,
        ]
        return map[name.lowercased()]
    }
}

// MARK: - Capture Manager (ScreenCaptureKit Bot-Display-Only Snapshot & SCStream)

final class CaptureManager: NSObject, SCStreamOutput, SCStreamDelegate {
    private let displays: DisplayManager
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false, .cacheIntermediates: false])
    private let rgbSpace = CGColorSpaceCreateDeviceRGB()
    private let streamQueue = DispatchQueue(label: "dev.cetus.computer-helper.scstream", qos: .userInteractive)
    private let stateLock = NSLock()

    private var stream: SCStream?
    private var currentFps: Int = 4
    private var currentQuality: Double = 0.58
    private var frameSeq: UInt32 = 0
    private var lastFrameHash: UInt64 = 0
    private var forceNextFrame: Bool = true
    private var onBinaryFrame: ((UInt32, Double, UInt16, UInt16, Data) -> Void)?

    init(displays: DisplayManager) {
        self.displays = displays
        super.init()
    }

    func setFrameHandler(_ handler: @escaping (UInt32, Double, UInt16, UInt16, Data) -> Void) {
        stateLock.lock()
        onBinaryFrame = handler
        stateLock.unlock()
    }

    private func nextSeq() -> UInt32 {
        stateLock.lock()
        frameSeq &+= 1
        if frameSeq == 0 { frameSeq = 1 }
        let s = frameSeq
        stateLock.unlock()
        return s
    }

    private func findBotSCDisplay() async throws -> SCDisplay {
        guard CGPreflightScreenCaptureAccess() else {
            throw HelperError("computer/permission-missing", "Screen Recording TCC permission is not granted")
        }
        guard displays.virtualReady, displays.botDisplayID != 0 else {
            throw HelperError("computer/unavailable", "Bot virtual display is not ready")
        }
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            throw HelperError("computer/permission-missing", "ScreenCaptureKit content query failed: \(error.localizedDescription)")
        }
        guard let scDisplay = content.displays.first(where: { $0.displayID == displays.botDisplayID }) else {
            throw HelperError("computer/unavailable", "Bot display \(displays.botDisplayID) not found in ScreenCaptureKit displays")
        }
        return scDisplay
    }

    func captureSingleFrame(quality: Double) async throws -> [String: Any] {
        let scDisplay = try await findBotSCDisplay()
        let filter = SCContentFilter(display: scDisplay, excludingWindows: [])
        let cfg = SCStreamConfiguration()
        let bBounds = displays.botBounds()
        let width = max(1, Int(round(bBounds.width)))
        let height = max(1, Int(round(bBounds.height)))
        cfg.width = width
        cfg.height = height
        cfg.showsCursor = true
        cfg.scalesToFit = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA

        let cgImage: CGImage
        do {
            cgImage = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        } catch {
            throw HelperError("computer/permission-missing", "SCScreenshotManager capture failed: \(error.localizedDescription)")
        }

        let clampedQ = min(0.95, max(0.25, quality))
        let ciImage = CIImage(cgImage: cgImage)
        guard let jpegData = ciContext.jpegRepresentation(
            of: ciImage,
            colorSpace: rgbSpace,
            options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: clampedQ]
        ) else {
            throw HelperError("computer/unavailable", "Failed to encode JPEG screenshot")
        }

        let seq = nextSeq()
        let tsMs = Date().timeIntervalSince1970 * 1000.0
        return [
            "frameSeq": seq,
            "timestampMs": tsMs,
            "width": width,
            "height": height,
            "mimeType": "image/jpeg",
            "byteLength": jpegData.count,
            "jpegBase64": jpegData.base64EncodedString(),
        ]
    }

    func startStream(fps: Int, quality: Double) async throws -> [String: Any] {
        let clampedFps = min(15, max(1, fps))
        let clampedQ = min(0.95, max(0.25, quality))

        if let active = stream {
            return try await updateStream(stream: active, fps: clampedFps, quality: clampedQ)
        }

        let scDisplay = try await findBotSCDisplay()
        let filter = SCContentFilter(display: scDisplay, excludingWindows: [])
        let bBounds = displays.botBounds()
        let width = max(1, Int(round(bBounds.width)))
        let height = max(1, Int(round(bBounds.height)))

        let cfg = SCStreamConfiguration()
        cfg.width = width
        cfg.height = height
        cfg.showsCursor = true
        cfg.scalesToFit = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(clampedFps))
        cfg.queueDepth = 3

        let newStream = SCStream(filter: filter, configuration: cfg, delegate: self)
        try newStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: streamQueue)

        stateLock.withLock {
            currentFps = clampedFps
            currentQuality = clampedQ
            lastFrameHash = 0
            forceNextFrame = true
            stream = newStream
        }

        try await newStream.startCapture()

        // Emit an immediate initial snapshot frame so static desktop renders instantly.
        if let snap = try? await captureSingleFrameData(scDisplay: scDisplay, width: width, height: height, quality: clampedQ) {
            emitFrame(width: width, height: height, jpegData: snap)
        }

        return ["ok": true, "streaming": true, "fps": clampedFps, "quality": clampedQ, "width": width, "height": height]
    }

    func updateStream(fps: Int, quality: Double) async throws -> [String: Any] {
        guard let active = stream else {
            return try await startStream(fps: fps, quality: quality)
        }
        return try await updateStream(stream: active, fps: min(15, max(1, fps)), quality: min(0.95, max(0.25, quality)))
    }

    private func updateStream(stream active: SCStream, fps: Int, quality: Double) async throws -> [String: Any] {
        let bBounds = displays.botBounds()
        let width = max(1, Int(round(bBounds.width)))
        let height = max(1, Int(round(bBounds.height)))

        let cfg = SCStreamConfiguration()
        cfg.width = width
        cfg.height = height
        cfg.showsCursor = true
        cfg.scalesToFit = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        cfg.queueDepth = 3

        try await active.updateConfiguration(cfg)
        stateLock.withLock {
            currentFps = fps
            currentQuality = quality
            forceNextFrame = true
        }

        return ["ok": true, "streaming": true, "fps": fps, "quality": quality, "width": width, "height": height]
    }

    func requestKeyframe() async throws -> [String: Any] {
        let q: Double = stateLock.withLock {
            forceNextFrame = true
            return currentQuality
        }

        let scDisplay = try await findBotSCDisplay()
        let bBounds = displays.botBounds()
        let width = max(1, Int(round(bBounds.width)))
        let height = max(1, Int(round(bBounds.height)))
        let data = try await captureSingleFrameData(scDisplay: scDisplay, width: width, height: height, quality: q)
        emitFrame(width: width, height: height, jpegData: data)
        return ["ok": true, "byteLength": data.count]
    }

    func stopStream() async {
        let active: SCStream? = stateLock.withLock {
            let existing = stream
            stream = nil
            lastFrameHash = 0
            forceNextFrame = true
            return existing
        }

        if let active = active {
            try? await active.stopCapture()
        }
    }

    private func captureSingleFrameData(scDisplay: SCDisplay, width: Int, height: Int, quality: Double) async throws -> Data {
        let filter = SCContentFilter(display: scDisplay, excludingWindows: [])
        let cfg = SCStreamConfiguration()
        cfg.width = width
        cfg.height = height
        cfg.showsCursor = true
        cfg.scalesToFit = true
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        let cgImage = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        let ciImage = CIImage(cgImage: cgImage)
        guard let data = ciContext.jpegRepresentation(
            of: ciImage,
            colorSpace: rgbSpace,
            options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: quality]
        ) else {
            throw HelperError("computer/unavailable", "Failed to encode JPEG keyframe")
        }
        return data
    }

    private func emitFrame(width: Int, height: Int, jpegData: Data) {
        let seq = nextSeq()
        let tsMs = Date().timeIntervalSince1970 * 1000.0
        stateLock.lock()
        let handler = onBinaryFrame
        stateLock.unlock()
        handler?(seq, tsMs, UInt16(clamping: width), UInt16(clamping: height), jpegData)
    }

    // Fast sampled FNV-1a hash over CVPixelBuffer to skip static duplicate frames before GPU JPEG encode.
    private func samplePixelBufferHash(_ pixelBuffer: CVPixelBuffer) -> UInt64 {
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return 0 }
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let ptr = base.assumingMemoryBound(to: UInt64.self)
        let strideY = max(1, height / 64)
        let strideXBytes = max(8, (width * 4) / 64)
        let strideXU64 = max(1, strideXBytes / 8)
        let rowU64 = bytesPerRow / 8

        var hash: UInt64 = 14695981039346656037
        var y = 0
        while y < height {
            let rowOffset = y * rowU64
            var x = 0
            while x < rowU64 {
                hash ^= ptr[rowOffset + x]
                hash = hash &* 1099511628211
                x += strideXU64
            }
            y += strideY
        }
        return hash
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let statusRaw = attachments.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: statusRaw),
           status != .complete {
            return
        }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        let hash = samplePixelBufferHash(pixelBuffer)
        stateLock.lock()
        let shouldSkip = !forceNextFrame && hash != 0 && hash == lastFrameHash
        let quality = currentQuality
        if !shouldSkip {
            lastFrameHash = hash
            forceNextFrame = false
        }
        stateLock.unlock()

        if shouldSkip { return }

        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let ciImage = CIImage(cvImageBuffer: pixelBuffer)
        guard let jpegData = ciContext.jpegRepresentation(
            of: ciImage,
            colorSpace: rgbSpace,
            options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: quality]
        ) else {
            return
        }
        emitFrame(width: width, height: height, jpegData: jpegData)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fputs("[CetusComputerHelper] SCStream stopped with error: \(error.localizedDescription)\n", stderr)
        stateLock.lock()
        if self.stream === stream {
            self.stream = nil
        }
        stateLock.unlock()
    }
}

// MARK: - Unix Domain Socket Server (0600, NDJSON Control + Raw Binary Frame Output)

final class UnixSocketServer {
    private let socketPath: String
    private let writeQueue = DispatchQueue(label: "dev.cetus.computer-helper.sock.write")
    private let acceptQueue = DispatchQueue(label: "dev.cetus.computer-helper.sock.accept")
    private let clientLock = NSLock()
    private var serverFd: Int32 = -1
    private var activeClientFd: Int32 = -1
    private var running = false
    private let onRequest: ([String: Any], @escaping ([String: Any]) -> Void) -> Void

    init(socketPath: String, onRequest: @escaping ([String: Any], @escaping ([String: Any]) -> Void) -> Void) {
        self.socketPath = socketPath
        self.onRequest = onRequest
    }

    func start() throws {
        let dir = (socketPath as NSString).deletingLastPathComponent
        if !dir.isEmpty {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw HelperError("computer/unavailable", "socket() failed: errno=\(errno)")
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        guard pathBytes.count < MemoryLayout.size(ofValue: addr.sun_path) else {
            close(fd)
            throw HelperError("computer/invalid-argument", "Unix socket path exceeds macOS 104-byte sun_path limit: \(socketPath)")
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: UInt8.self, capacity: pathBytes.count + 1) { buf in
                for i in 0..<pathBytes.count {
                    buf[i] = pathBytes[i]
                }
                buf[pathBytes.count] = 0
            }
        }

        let prevMask = umask(0o177)
        let bindRes = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        umask(prevMask)
        guard bindRes == 0 else {
            close(fd)
            throw HelperError("computer/unavailable", "bind(\(socketPath)) failed: errno=\(errno)")
        }
        chmod(socketPath, 0o600)

        guard listen(fd, 8) == 0 else {
            close(fd)
            unlink(socketPath)
            throw HelperError("computer/unavailable", "listen() failed: errno=\(errno)")
        }

        serverFd = fd
        running = true
        acceptQueue.async { [weak self] in
            self?.acceptLoop()
        }
    }

    func stop() {
        running = false
        if serverFd >= 0 {
            close(serverFd)
            serverFd = -1
        }
        clientLock.lock()
        if activeClientFd >= 0 {
            close(activeClientFd)
            activeClientFd = -1
        }
        clientLock.unlock()
        unlink(socketPath)
    }

    private func acceptLoop() {
        while running && serverFd >= 0 {
            let clientFd = accept(serverFd, nil, nil)
            if clientFd < 0 {
                if !running { break }
                usleep(50_000)
                continue
            }
            var one: Int32 = 1
            setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

            // Verify peer UID matches our own UID (defense-in-depth alongside 0600 permissions).
            var euid: uid_t = 0
            var egid: gid_t = 0
            if getpeereid(clientFd, &euid, &egid) != 0 || euid != getuid() {
                close(clientFd)
                continue
            }

            clientLock.lock()
            if activeClientFd >= 0 {
                close(activeClientFd)
            }
            activeClientFd = clientFd
            clientLock.unlock()

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.readLoop(clientFd: clientFd)
            }
        }
    }

    private func readLoop(clientFd: Int32) {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 65536)

        while running {
            let n = recv(clientFd, &chunk, chunk.count, 0)
            if n <= 0 {
                break
            }
            buffer.append(contentsOf: chunk[0..<n])
            while let nlIndex = buffer.firstIndex(of: 0x0A) {
                let lineData = buffer.subdata(in: 0..<nlIndex)
                buffer.removeSubrange(0...nlIndex)
                if lineData.isEmpty { continue }
                guard let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else {
                    sendJSON(["ok": false, "error": ["code": "computer/invalid-argument", "message": "Malformed NDJSON request"]], to: clientFd)
                    continue
                }
                onRequest(obj) { [weak self] response in
                    self?.sendJSON(response, to: clientFd)
                }
            }
        }

        clientLock.lock()
        if activeClientFd == clientFd {
            activeClientFd = -1
        }
        clientLock.unlock()
        close(clientFd)
    }

    func sendJSON(_ obj: [String: Any], to specificFd: Int32? = nil) {
        guard var data = try? JSONSerialization.data(withJSONObject: obj, options: []) else {
            return
        }
        data.append(0x0A)
        writeBytes(data, to: specificFd)
    }

    /// Binary frame wire layout over Unix socket:
    /// [1B magic=0x01][4B seq uint32BE][8B tsMs float64BE][2B w uint16BE][2B h uint16BE][4B jpegLen uint32BE][JPEG bytes]
    func sendBinaryFrame(seq: UInt32, timestampMs: Double, width: UInt16, height: UInt16, jpegData: Data) {
        var packet = Data(capacity: 21 + jpegData.count)
        packet.append(0x01)
        var seqBE = seq.bigEndian
        withUnsafeBytes(of: &seqBE) { packet.append(contentsOf: $0) }
        var tsBits = timestampMs.bitPattern.bigEndian
        withUnsafeBytes(of: &tsBits) { packet.append(contentsOf: $0) }
        var wBE = width.bigEndian
        withUnsafeBytes(of: &wBE) { packet.append(contentsOf: $0) }
        var hBE = height.bigEndian
        withUnsafeBytes(of: &hBE) { packet.append(contentsOf: $0) }
        var lenBE = UInt32(jpegData.count).bigEndian
        withUnsafeBytes(of: &lenBE) { packet.append(contentsOf: $0) }
        packet.append(jpegData)
        writeBytes(packet, to: nil)
    }

    private func writeBytes(_ data: Data, to specificFd: Int32?) {
        writeQueue.async { [weak self] in
            guard let self = self else { return }
            let fd: Int32
            if let sfd = specificFd {
                fd = sfd
            } else {
                self.clientLock.lock()
                fd = self.activeClientFd
                self.clientLock.unlock()
            }
            guard fd >= 0 else { return }

            data.withUnsafeBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                var totalSent = 0
                while totalSent < data.count {
                    let sent = Darwin.send(fd, base.advanced(by: totalSent), data.count - totalSent, 0)
                    if sent <= 0 {
                        if errno == EINTR { continue }
                        break
                    }
                    totalSent += sent
                }
            }
        }
    }
}

// MARK: - Helper Application Coordinator

final class HelperApp {
    let config: HelperConfig
    let displays: DisplayManager
    let input: InputManager
    let status: StatusInspector
    let windows: WindowManager
    let capture: CaptureManager
    private var server: UnixSocketServer!
    private var signalSources: [DispatchSourceSignal] = []

    init(config: HelperConfig) {
        self.config = config
        self.displays = DisplayManager(config: config)
        self.input = InputManager(displays: displays)
        self.status = StatusInspector(displays: displays, input: input)
        self.windows = WindowManager(displays: displays)
        self.capture = CaptureManager(displays: displays)
    }

    func start() {
        signal(SIGPIPE, SIG_IGN)
        setupSignalHandlers()

        displays.setupVirtualDisplays()

        server = UnixSocketServer(socketPath: config.socketPath) { [weak self] req, reply in
            self?.handleRPC(req, reply: reply)
        }
        capture.setFrameHandler { [weak self] seq, tsMs, width, height, jpegData in
            self?.server.sendBinaryFrame(seq: seq, timestampMs: tsMs, width: width, height: height, jpegData: jpegData)
        }

        do {
            try server.start()
            fputs("[CetusComputerHelper] listening on \(config.socketPath)\n", stderr)
        } catch let err as HelperError {
            fputs("[CetusComputerHelper] FATAL: \(err.code): \(err.message)\n", stderr)
            displays.teardown()
            exit(1)
        } catch {
            fputs("[CetusComputerHelper] FATAL: \(error)\n", stderr)
            displays.teardown()
            exit(1)
        }
    }

    private func setupSignalHandlers() {
        for sig in [SIGINT, SIGTERM] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { [weak self] in
                self?.shutdownAndExit()
            }
            src.resume()
            signalSources.append(src)
        }
    }

    func shutdownAndExit() {
        Task {
            await capture.stopStream()
            _ = input.releaseAllModifiers()
            server?.stop()
            displays.teardown()
            DispatchQueue.main.async {
                exit(0)
            }
        }
    }

    private func handleRPC(_ req: [String: Any], reply: @escaping ([String: Any]) -> Void) {
        let reqId = req["id"] ?? NSNull()
        guard let method = req["method"] as? String else {
            reply(["id": reqId, "ok": false, "error": ["code": "computer/invalid-argument", "message": "Missing RPC method"]])
            return
        }
        let params = (req["params"] as? [String: Any]) ?? [:]

        Task {
            do {
                let result = try await dispatch(method: method, params: params)
                reply(["id": reqId, "ok": true, "result": result])
                if method == "shutdown" {
                    try? await Task.sleep(nanoseconds: 80_000_000)
                    self.shutdownAndExit()
                }
            } catch let err as HelperError {
                var errObj: [String: Any] = ["code": err.code, "message": err.message]
                if let d = err.details { errObj["details"] = d }
                reply(["id": reqId, "ok": false, "error": errObj])
            } catch {
                reply(["id": reqId, "ok": false, "error": ["code": "computer/unavailable", "message": error.localizedDescription]])
            }
        }
    }

    private func dispatch(method: String, params: [String: Any]) async throws -> [String: Any] {
        switch method {
        case "ping":
            return ["pong": true, "ts": Date().timeIntervalSince1970 * 1000.0]

        case "status":
            return status.fullStatus()

        case "capture_frame":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            let quality = (params["quality"] as? NSNumber)?.doubleValue ?? 0.65
            return try await capture.captureSingleFrame(quality: quality)

        case "start_stream":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            let fps = (params["fps"] as? NSNumber)?.intValue ?? 4
            let quality = (params["quality"] as? NSNumber)?.doubleValue ?? 0.58
            return try await capture.startStream(fps: fps, quality: quality)

        case "update_stream":
            let fps = (params["fps"] as? NSNumber)?.intValue ?? 4
            let quality = (params["quality"] as? NSNumber)?.doubleValue ?? 0.58
            return try await capture.updateStream(fps: fps, quality: quality)

        case "request_keyframe":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            return try await capture.requestKeyframe()

        case "stop_stream":
            await capture.stopStream()
            return ["ok": true, "streaming": false]

        case "mouse":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            guard let action = params["action"] as? String else {
                throw HelperError("computer/invalid-argument", "mouse requires action")
            }
            guard let x = (params["x"] as? NSNumber)?.doubleValue,
                  let y = (params["y"] as? NSNumber)?.doubleValue else {
                throw HelperError("computer/invalid-argument", "mouse requires numeric x and y")
            }
            let toX = (params["toX"] as? NSNumber)?.doubleValue
            let toY = (params["toY"] as? NSNumber)?.doubleValue
            let button = params["button"] as? String
            let deltaX = (params["deltaX"] as? NSNumber)?.doubleValue
            let deltaY = (params["deltaY"] as? NSNumber)?.doubleValue
            let restoreCursor = (params["restoreCursor"] as? Bool) ?? true
            return try input.performMouse(
                action: action,
                x: x,
                y: y,
                toX: toX,
                toY: toY,
                button: button,
                deltaX: deltaX,
                deltaY: deltaY,
                restoreCursor: restoreCursor
            )

        case "keyboard":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            guard let action = params["action"] as? String else {
                throw HelperError("computer/invalid-argument", "keyboard requires action")
            }
            let text = params["text"] as? String
            let mode = params["mode"] as? String
            let key = params["key"] as? String
            let modifiers = (params["modifiers"] as? [String]) ?? []
            return try input.performKeyboard(action: action, text: text, mode: mode, key: key, modifiers: modifiers)

        case "release_modifiers":
            return input.releaseAllModifiers()

        case "open_app", "focus_app":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            let appName = params["appName"] as? String ?? params["app"] as? String
            let bundleId = params["bundleId"] as? String
            let urlStr = params["url"] as? String
            let moveToBot = (params["moveToBotDisplay"] as? Bool) ?? true
            return try windows.openOrFocusApp(appName: appName, bundleId: bundleId, urlString: urlStr, moveToBotDisplay: moveToBot)

        case "shutdown":
            return ["ok": true, "shuttingDown": true]

        default:
            throw HelperError("computer/invalid-argument", "Unknown RPC method: \(method)")
        }
    }
}

// MARK: - Main Entrypoint

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let config = HelperConfig.parse(args: CommandLine.arguments)
let helper = HelperApp(config: config)
helper.start()
app.run()
