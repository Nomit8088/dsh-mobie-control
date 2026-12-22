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

// release_modifiers is also the emergency stop signal for pending native input.
final class NativeCancellation {
    private let lock = NSLock()
    private var generation: UInt64 = 0

    func ticket() -> UInt64 { lock.withLock { generation } }
    func cancel() { lock.withLock { generation &+= 1 } }

    func perform(_ ticket: UInt64, _ body: () -> Void) throws {
        try lock.withLock {
            guard ticket == generation else { throw HelperError("computer/unavailable", "Native input cancelled") }
            body()
        }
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
        let bounds = CGDisplayBounds(displayID)
        if NativeDisplayGeometry.isDegenerateDisplay(width: Double(bounds.width), height: Double(bounds.height)) {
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

    func botScale() -> Double {
        guard botDisplayID != 0, let mode = CGDisplayCopyDisplayMode(botDisplayID), mode.width > 0 else {
            return 1.0
        }
        let ratio = Double(mode.pixelWidth) / Double(mode.width)
        return (ratio.isFinite && ratio >= 1.0) ? ratio : 1.0
    }

    /// Strict coordinate mapping: accepts logical (or screenshot-scaled) coordinates inside
    /// 0..inputWidth x 0..inputHeight, maps proportionally onto Bot display bounds, and rejects
    /// any out-of-bounds value so input can never leak onto the user's primary display.
    func mapBotPoint(x: Double, y: Double, inputWidth: Double? = nil, inputHeight: Double? = nil) throws -> CGPoint {
        guard virtualReady, botDisplayID != 0 else {
            throw HelperError("computer/unavailable", "Bot virtual display is not ready")
        }
        let bounds = CGDisplayBounds(botDisplayID)
        guard bounds.width > 0, bounds.height > 0 else {
            throw HelperError("computer/unavailable", "Bot display bounds unavailable")
        }
        let expectedW = inputWidth ?? Double(bounds.width)
        let expectedH = inputHeight ?? Double(bounds.height)
        guard let globalPoint = NativeDisplayGeometry.mapRelativePoint(
            x: x,
            y: y,
            inputWidth: expectedW,
            inputHeight: expectedH,
            displayBounds: bounds
        ) else {
            throw HelperError(
                "computer/invalid-argument",
                "Coordinate (\(x), \(y)) out of Bot display bounds 0..\(Int(round(expectedW))) x 0..\(Int(round(expectedH)))"
            )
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
            "scale": botScale(),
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
            let title = (entry[kCGWindowName as String] as? String) ?? ""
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

    private struct Window {
        let app: NSRunningApplication
        let element: AXUIElement
        let id: NativeWindowID
        let frame: CGRect
    }

    // Accessed only on the serial native RPC queue. Never reconstruct ownership
    // from names, foreground state, or windows discovered after a helper restart.
    let cancellation = NativeCancellation()
    private var owned = [String: Window]()
    private var selected: String?
    private let denied = HelperError("computer/blocked-app", "Cannot verify an isolated Bot window on the secondary display")

    private var currentTicket: UInt64 = 0

    func beginAction(_ ticket: UInt64) throws {
        try cancellation.perform(ticket) { currentTicket = ticket }
    }

    private func checkedDisplay() throws -> CGRect {
        try cancellation.perform(currentTicket) {}
        let id = displays.botDisplayID
        let bounds = displays.botBounds()
        let active = DisplayManager.activeDisplayIDs()
        guard displays.virtualReady, active.contains(id), id != CGMainDisplayID(), id != displays.primaryDisplayID,
              CGDisplayIsInMirrorSet(id) == 0, !bounds.isEmpty,
              active.allSatisfy({ $0 == id || !bounds.intersects(CGDisplayBounds($0)) }),
              AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else { throw denied }
        return bounds
    }

    private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    // Require agreement between AX and WindowServer. Multiple windows, sheets,
    // restored documents and ambiguous AX/CG associations are not safe targets.
    private func inspect(_ app: NSRunningApplication) -> Window? {
        let pid = app.processIdentifier
        guard pid > 0, !app.isTerminated, let launch = app.launchDate,
              let live = NSRunningApplication(processIdentifier: pid), live.isEqual(app), live.launchDate == launch,
              let list = attribute(AXUIElementCreateApplication(pid), kAXWindowsAttribute) as? [AXUIElement],
              list.count == 1, let win = list.first,
              attribute(win, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
              (attribute(win, kAXDocumentAttribute) as? String ?? "").isEmpty,
              let pos = attribute(win, kAXPositionAttribute), CFGetTypeID(pos) == AXValueGetTypeID(),
              let size = attribute(win, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID(),
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        var origin = CGPoint.zero, dimensions = CGSize.zero
        var owner: pid_t = 0
        guard AXUIElementGetPid(win, &owner) == .success, owner == pid,
              AXValueGetValue(pos as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &dimensions) else { return nil }
        let frame = CGRect(origin: origin, size: dimensions)
        let windows = rows.filter { $0[kCGWindowOwnerPID as String] as? pid_t == pid && $0[kCGWindowLayer as String] as? Int == 0 }
        guard windows.count == 1, let row = windows.first,
              let number = row[kCGWindowNumber as String] as? CGWindowID,
              let rect = row[kCGWindowBounds as String] as? NSDictionary,
              let cgFrame = CGRect(dictionaryRepresentation: rect),
              NativeDisplayGeometry.framesMatch(cgFrame, frame, tolerance: 1.0) else { return nil }
        return Window(app: app, element: win, id: NativeWindowID(pid: pid, launch: launch, number: number), frame: cgFrame)
    }

    private func verified(_ window: Window, at point: CGPoint? = nil) throws -> Window {
        let display = try checkedDisplay()
        guard let live = inspect(window.app),
              window.id.accepts(current: live.id, sameElement: CFEqual(window.element, live.element),
                                frame: live.frame, display: display, point: point) else {
            owned = owned.filter { $0.value.id != window.id }
            throw denied
        }
        return live
    }

    func openOrFocusApp(appName: String?, bundleId: String?, urlString: String?, moveToBotDisplay: Bool,
                        allowLaunch: Bool) throws -> [String: Any] {
        selected = nil
        guard let spec = NativeApplication.resolve(name: appName, bundle: bundleId, url: urlString, move: moveToBotDisplay),
              Bundle(url: spec.url)?.bundleIdentifier == spec.bundle else {
            throw HelperError("computer/blocked-app", "Unsupported native app or URL. Use the isolated headless browser for web tasks.")
        }
        let display = try checkedDisplay()
        let window: Window
        if let old = owned[spec.bundle], !old.app.isTerminated {
            window = try verified(old)
        } else {
            guard allowLaunch else { throw denied }
            window = try launch(spec, display: display)
            owned[spec.bundle] = window
        }
        selected = spec.bundle
        let frame = window.frame
        return ["ok": true, "bundleId": spec.bundle, "app": spec.name, "pid": window.id.pid,
                "movedToBotDisplay": true, "window": ["x": frame.minX - display.minX, "y": frame.minY - display.minY,
                "width": frame.width, "height": frame.height, "title": attribute(window.element, kAXTitleAttribute) as? String ?? ""]]
    }

    private func launch(_ spec: NativeApplication, display: CGRect) throws -> Window {
        let running = DispatchQueue.main.sync { NSWorkspace.shared.runningApplications }
        guard !running.contains(where: { $0.bundleIdentifier == spec.bundle }) else { throw denied }
        let existing = Set(running.map(\.processIdentifier))
        let start = Date()
        let semaphore = DispatchSemaphore(value: 0)
        var launched: NSRunningApplication?
        DispatchQueue.main.async {
            let config = NSWorkspace.OpenConfiguration()
            config.activates = false
            config.createsNewApplicationInstance = true
            config.addsToRecentItems = false
            config.promptsUserIfNeeded = false
            config.arguments = ["-ApplePersistenceIgnoreState", "YES"]
            NSWorkspace.shared.openApplication(at: spec.url, configuration: config) { app, error in
                if error == nil { launched = app }
                semaphore.signal()
            }
        }
        guard semaphore.wait(timeout: .now() + 6) == .success, let app = launched,
              app.bundleIdentifier == spec.bundle, app.bundleURL?.path == spec.url.path else { throw denied }
        let deadline = Date().addingTimeInterval(2.5)
        while Date() < deadline {
            guard let candidate = inspect(app) else { usleep(80_000); continue }
            guard candidate.id.isFresh(start: start, existing: existing), try checkedDisplay() == display else { throw denied }
            // Position this new window once. Never move it back if the user takes it away.
            var size = CGSize(width: min(candidate.frame.width, display.width - 40), height: min(candidate.frame.height, display.height - 80))
            var pos = CGPoint(x: display.minX + 20, y: display.minY + 45)
            if size != candidate.frame.size, let value = AXValueCreate(.cgSize, &size) {
                guard AXUIElementSetAttributeValue(candidate.element, kAXSizeAttribute as CFString, value) == .success else { throw denied }
            }
            guard let value = AXValueCreate(.cgPoint, &pos),
                  AXUIElementSetAttributeValue(candidate.element, kAXPositionAttribute as CFString, value) == .success else { throw denied }
            usleep(100_000)
            return try verified(candidate)
        }
        throw denied
    }

    struct VerifiedMouseTarget {
        let windowId: CGWindowID
        let pid: pid_t
        let frame: CGRect
        let hitElement: AXUIElement
        let hitState: NativeElementState
        let send: (CGEvent, CGPoint) throws -> Void
        let pressAX: () throws -> AXError
        let readState: () -> NativeElementState?
    }

    private func hitPair(_ point: CGPoint) throws -> (element: AXUIElement, window: CFTypeRef) {
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
              let hit else { throw denied }
        if attribute(hit, kAXRoleAttribute) as? String == kAXWindowRole {
            return (hit, hit)
        }
        guard let parent = attribute(hit, kAXWindowAttribute) else { throw denied }
        return (hit, parent)
    }

    private func hitWindow(_ point: CGPoint) throws -> CFTypeRef {
        try hitPair(point).window
    }

    private func readElementState(element: AXUIElement, pid: pid_t, windowElement: AXUIElement) -> NativeElementState {
        let role = attribute(element, kAXRoleAttribute) as? String
        let title = (attribute(element, kAXTitleAttribute) as? String)
            ?? (attribute(element, kAXDescriptionAttribute) as? String)
        let rawVal = attribute(element, kAXValueAttribute)
        let value = rawVal.map { String(describing: $0).prefix(120) }.map(String.init)
        let enabled = (attribute(element, kAXEnabledAttribute) as? NSNumber)?.boolValue
        let focused = (attribute(element, kAXFocusedAttribute) as? NSNumber)?.boolValue
        let windowTitle = attribute(windowElement, kAXTitleAttribute) as? String
        let windowCount = (attribute(AXUIElementCreateApplication(pid), kAXWindowsAttribute) as? [AXUIElement])?.count ?? 0
        return NativeElementState(
            role: role,
            title: title,
            value: value,
            enabled: enabled,
            focused: focused,
            windowTitle: windowTitle,
            windowCount: windowCount
        )
    }

    private func attachWindowFields(_ event: CGEvent, windowId: CGWindowID) {
        let winNum = Int64(windowId)
        // Field 51 is kCGWindowNumber / NSEvent.windowNumber; fields 91/92 identify the target
        // window under pointer for WindowServer/AppKit hit-testing.
        if let windowNumberField = CGEventField(rawValue: 51) {
            event.setIntegerValueField(windowNumberField, value: winNum)
        }
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: winNum)
        event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: winNum)
    }

    // Pin the entire mouse operation to one verified owned instance and recheck every event.
    func mouseTarget(at point: CGPoint, end: CGPoint? = nil, select: Bool = false) throws -> VerifiedMouseTarget {
        if select { selected = nil }
        let pair = try hitPair(point)
        guard let (bundle, candidate) = owned.first(where: { CFEqual(pair.window, $0.value.element) }) else { throw denied }
        let window = try verified(candidate, at: point)
        if let end {
            guard window.frame.contains(end), CFEqual(try hitWindow(end), window.element) else { throw denied }
        }
        let selection = select ? bundle : nil
        let ticket = currentTicket
        let beforeState = readElementState(element: pair.element, pid: window.id.pid, windowElement: window.element)
        return VerifiedMouseTarget(
            windowId: window.id.number,
            pid: window.id.pid,
            frame: window.frame,
            hitElement: pair.element,
            hitState: beforeState,
            send: { [self] event, globalPoint in
                let target = try verified(window, at: globalPoint)
                guard CFEqual(try hitWindow(globalPoint), target.element) else { throw denied }
                attachWindowFields(event, windowId: target.id.number)
                try cancellation.perform(ticket) {
                    event.postToPid(target.id.pid)
                    if let selection { selected = selection }
                }
            },
            pressAX: { [self] in
                let target = try verified(window, at: point)
                let livePair = try hitPair(point)
                guard CFEqual(livePair.window, target.element) else { throw denied }
                AXUIElementSetMessagingTimeout(livePair.element, 2.0)
                var pressError: AXError = .failure
                try cancellation.perform(ticket) {
                    pressError = AXUIElementPerformAction(livePair.element, kAXPressAction as CFString)
                    if pressError == .success, let selection {
                        selected = selection
                    }
                }
                return pressError
            },
            readState: { [self] in
                guard let live = inspect(window.app),
                      window.id.accepts(current: live.id, sameElement: CFEqual(window.element, live.element),
                                        frame: live.frame, display: displays.botBounds(), point: point),
                      let livePair = try? hitPair(point),
                      CFEqual(livePair.window, live.element) else {
                    return nil
                }
                return readElementState(element: livePair.element, pid: live.id.pid, windowElement: live.element)
            }
        )
    }

    // Pin the entire keyboard operation to one verified focused owned instance.
    func sender(at point: CGPoint? = nil, end: CGPoint? = nil, select: Bool = false) throws -> (CGEvent, CGPoint?) throws -> Void {
        if let point {
            let target = try mouseTarget(at: point, end: end, select: select)
            return { event, explicitPoint in
                try target.send(event, explicitPoint ?? point)
            }
        }
        guard let key = selected, let candidate = owned[key] else { throw denied }
        let window = try verified(candidate)
        let ticket = currentTicket
        return { [self] event, _ in
            let target = try verified(window)
            guard let focused = attribute(AXUIElementCreateApplication(target.id.pid), kAXFocusedWindowAttribute),
                  CFEqual(focused, target.element) else { throw denied }
            try cancellation.perform(ticket) {
                event.postToPid(target.id.pid)
            }
        }
    }
}

// MARK: - Process-directed input (shared by Bot and human takeover)

final class InputManager {
    private let displays: DisplayManager
    private let windows: WindowManager

    init(displays: DisplayManager, windows: WindowManager) {
        self.displays = displays
        self.windows = windows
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

        // Process-directed events do not need a global synthetic activity exemption.
        return HidIdleSnapshot(rawIdleSeconds: rawMin, humanIdleSeconds: rawMin, humanActive: rawMin < thresholdSeconds)
    }

    private static func nsMouseEventType(for cgType: CGEventType) -> NSEvent.EventType? {
        switch cgType {
        case .leftMouseDown: return .leftMouseDown
        case .leftMouseUp: return .leftMouseUp
        case .leftMouseDragged: return .leftMouseDragged
        case .rightMouseDown: return .rightMouseDown
        case .rightMouseUp: return .rightMouseUp
        case .otherMouseDown: return .otherMouseDown
        case .otherMouseUp: return .otherMouseUp
        case .mouseMoved: return .mouseMoved
        default: return nil
        }
    }

    private func buildWindowMouseEvent(
        source: CGEventSource,
        type: CGEventType,
        globalPoint: CGPoint,
        windowFrame: CGRect,
        windowId: CGWindowID,
        button: CGMouseButton,
        clickCount: Int64
    ) -> CGEvent? {
        // Construct via NSEvent.mouseEvent so AppKit populates BOTH windowNumber (field 51)
        // and the internal window-relative locationInWindow; CGEvent(mouseEventSource:...)
        // leaves windowNumber=0 / local=(0, windowHeight), causing clicks to miss controls.
        if let nsType = Self.nsMouseEventType(for: type),
           let localPoint = NativeDisplayGeometry.globalToWindowLocalAppKit(globalPoint: globalPoint, windowFrame: windowFrame) {
            let pressure: Float = (type == .leftMouseDown || type == .leftMouseDragged || type == .rightMouseDown || type == .otherMouseDown) ? 1.0 : 0.0
            if let nsEv = NSEvent.mouseEvent(
                with: nsType,
                location: localPoint,
                modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: Int(windowId),
                context: nil,
                eventNumber: 0,
                clickCount: Int(max(0, clickCount)),
                pressure: pressure
            ), let cgEv = nsEv.cgEvent {
                cgEv.flags = []
                cgEv.setIntegerValueField(.mouseEventClickState, value: clickCount)
                if type == .otherMouseDown || type == .otherMouseUp {
                    cgEv.setIntegerValueField(.mouseEventButtonNumber, value: Int64(button.rawValue))
                }
                return cgEv
            }
        }
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: globalPoint, mouseButton: button) else {
            return nil
        }
        event.flags = []
        event.setIntegerValueField(.mouseEventClickState, value: clickCount)
        return event
    }

    func performMouse(action: String, x: Double, y: Double, toX: Double?, toY: Double?, button: String?,
                      deltaX: Double?, deltaY: Double?, inputWidth: Double? = nil, inputHeight: Double? = nil) throws -> [String: Any] {
        guard CGPreflightPostEventAccess(), let source = CGEventSource(stateID: .privateState) else {
            throw HelperError("computer/permission-missing", "PostEvent access unavailable")
        }
        let point = try displays.mapBotPoint(x: x, y: y, inputWidth: inputWidth, inputHeight: inputHeight)
        let dragEnd: CGPoint?
        if action == "drag", let toX, let toY {
            dragEnd = try displays.mapBotPoint(x: toX, y: toY, inputWidth: inputWidth, inputHeight: inputHeight)
        } else {
            dragEnd = nil
        }
        let select = ["click", "double_click", "drag", "right_click"].contains(action)
        let target = try windows.mouseTarget(at: point, end: dragEnd, select: select)
        let invalid = HelperError("computer/invalid-argument", "Invalid mouse operation")
        let before = target.hitState
        let localPt = NativeDisplayGeometry.globalToWindowLocalAppKit(globalPoint: point, windowFrame: target.frame) ?? .zero
        func emit(_ type: CGEventType, _ position: CGPoint, _ btn: CGMouseButton = .left, _ count: Int64 = 1) throws {
            guard let event = buildWindowMouseEvent(
                source: source,
                type: type,
                globalPoint: position,
                windowFrame: target.frame,
                windowId: target.windowId,
                button: btn,
                clickCount: count
            ) else { throw invalid }
            try target.send(event, position)
        }

        var deliveryMethod = "post_to_pid"
        let resolvedButton = action == "right_click" ? "right" : (button ?? "left").lowercased()
        var deliveredViaAX = false
        if action == "click", resolvedButton == "left",
           NativeClickDecision.isPressableRole(before.role),
           before.enabled != false {
            let axRes = try target.pressAX()
            if axRes == .success {
                deliveryMethod = "ax_press"
                deliveredViaAX = true
            } else if !NativeClickDecision.shouldFallbackToPostToPid(axErrorRaw: axRes.rawValue) {
                throw HelperError("computer/unavailable", "AXPress failed (AXError \(axRes.rawValue))")
            }
        }

        if !deliveredViaAX {
            switch action {
            case "move": try emit(.mouseMoved, point, .left, 0)
            case "click", "right_click", "double_click":
                switch resolvedButton {
                case "right":
                    try emit(.rightMouseDown, point, .right)
                    try emit(.rightMouseUp, point, .right)
                case "middle", "center":
                    try emit(.otherMouseDown, point, .center)
                    try emit(.otherMouseUp, point, .center)
                case "left":
                    try emit(.leftMouseDown, point)
                    try emit(.leftMouseUp, point)
                    if action == "double_click" {
                        try emit(.leftMouseDown, point, .left, 2)
                        try emit(.leftMouseUp, point, .left, 2)
                    }
                default: throw invalid
                }
            case "drag":
                guard let end = dragEnd else { throw invalid }
                try emit(.leftMouseDown, point)
                for step in 1...12 {
                    let t = Double(step) / 12
                    try emit(.leftMouseDragged, CGPoint(x: point.x + (end.x - point.x) * t, y: point.y + (end.y - point.y) * t))
                }
                try emit(.leftMouseUp, end)
            case "scroll":
                guard let dy = Int32(exactly: (deltaY ?? 0).rounded()), let dx = Int32(exactly: (deltaX ?? 0).rounded()),
                      let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) else { throw invalid }
                event.location = point
                event.flags = []
                try target.send(event, point)
            default: throw invalid
            }
        }

        // Brief settle to compare before/after AX control state without falsely reporting silent drops as success.
        usleep(80_000)
        let after = target.readState()
        let stateChanged = NativeClickDecision.didControlStateChange(before: before, after: after)

        var response: [String: Any] = [
            "ok": true,
            "delivered": true,
            "deliveryMethod": deliveryMethod,
            "stateChanged": stateChanged,
            "action": action,
            "x": x,
            "y": y,
            "globalX": point.x,
            "globalY": point.y,
            "localX": localPt.x,
            "localY": localPt.y,
            "windowId": target.windowId,
            "pid": target.pid,
            "displayScale": displays.botScale(),
            "controlBefore": before.toDictionary(),
            "cursorRestored": false,
        ]
        if let after { response["controlAfter"] = after.toDictionary() }
        if let role = before.role { response["hitRole"] = role }
        if let title = before.title { response["hitTitle"] = title }
        if let enabled = before.enabled { response["hitEnabled"] = enabled }
        return response
    }

    func performKeyboard(action: String, text: String?, key: String?, modifiers: [String]) throws -> [String: Any] {
        guard CGPreflightPostEventAccess(), let source = CGEventSource(stateID: .privateState) else {
            throw HelperError("computer/permission-missing", "PostEvent access unavailable")
        }
        let send = try windows.sender()
        let invalid = HelperError("computer/invalid-argument", "Invalid keyboard operation")
        func emit(_ code: CGKeyCode, _ down: Bool, flags: CGEventFlags = [], units: [UInt16] = []) throws {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { throw invalid }
            event.flags = flags
            if !units.isEmpty { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
            try send(event, nil)
        }
        switch action {
        case "type":
            guard let text, !text.isEmpty else { throw invalid }
            // Legacy auto/clipboard requests use Unicode too, including takeover.
            var units: [UInt16] = []
            func flush() throws {
                guard !units.isEmpty else { return }
                try emit(0, true, units: units)
                try emit(0, false, units: units)
                units.removeAll(keepingCapacity: true)
            }
            for scalar in text.unicodeScalars {
                if units.count + scalar.utf16.count > 20 { try flush() }
                units.append(contentsOf: scalar.utf16)
            }
            try flush()
            return ["ok": true, "action": action, "mode": "unicode", "length": text.count]
        case "hotkey", "key_press", "key_down", "key_up":
            guard let key, let code = Self.keyCode(for: key) else { throw invalid }
            // Carry modifiers only as event flags. Never hold a global modifier or
            // permit clipboard/application switching shortcuts.
            guard let flags = NativeInput.flags(key: key, modifiers: modifiers) else {
                throw HelperError("computer/blocked-app", "Shortcut unavailable for isolated input")
            }
            if action != "key_up" { try emit(code, true, flags: flags) }
            if action != "key_down" { try emit(code, false, flags: flags) }
            return ["ok": true, "action": action, "key": key, "modifiers": modifiers]
        default: throw invalid
        }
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
    private let nativeQueue = DispatchQueue(label: "dev.cetus.computer-helper.native")
    private var server: UnixSocketServer!
    private var signalSources: [DispatchSourceSignal] = []

    init(config: HelperConfig) {
        self.config = config
        self.displays = DisplayManager(config: config)
        self.windows = WindowManager(displays: displays)
        self.input = InputManager(displays: displays, windows: windows)
        self.status = StatusInspector(displays: displays, input: input)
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

        case "mouse", "keyboard", "open_app", "focus_app":
            let ticket = windows.cancellation.ticket()
            return try await withCheckedThrowingContinuation { continuation in
                nativeQueue.async(execute: DispatchWorkItem { [self] in
                    continuation.resume(with: Result {
                        try windows.beginAction(ticket)
                        return try nativeAction(method: method, params: params)
                    })
                })
            }
        case "release_modifiers":
            // Also stop remaining chunks of an in-flight gesture/Unicode input.
            windows.cancellation.cancel()
            return ["ok": true]

        case "shutdown":
            return ["ok": true, "shuttingDown": true]

        default:
            throw HelperError("computer/invalid-argument", "Unknown RPC method: \(method)")
        }
    }

    private func nativeAction(method: String, params: [String: Any]) throws -> [String: Any] {
        switch method {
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
            let inputWidth = (params["inputWidth"] as? NSNumber)?.doubleValue
            let inputHeight = (params["inputHeight"] as? NSNumber)?.doubleValue
            return try input.performMouse(
                action: action,
                x: x,
                y: y,
                toX: toX,
                toY: toY,
                button: button,
                deltaX: deltaX,
                deltaY: deltaY,
                inputWidth: inputWidth,
                inputHeight: inputHeight
            )

        case "keyboard":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            guard let action = params["action"] as? String else {
                throw HelperError("computer/invalid-argument", "keyboard requires action")
            }
            let text = params["text"] as? String
            let key = params["key"] as? String
            let modifiers = (params["modifiers"] as? [String]) ?? []
            return try input.performKeyboard(action: action, text: text, key: key, modifiers: modifiers)

        case "open_app", "focus_app":
            if status.isScreenLocked() {
                throw HelperError("computer/screen-locked", "Mac screen is locked")
            }
            let appName = params["appName"] as? String ?? params["app"] as? String
            let bundleId = params["bundleId"] as? String
            let urlStr = params["url"] as? String
            let moveToBot = (params["moveToBotDisplay"] as? Bool) ?? true
            return try windows.openOrFocusApp(appName: appName, bundleId: bundleId, urlString: urlStr, moveToBotDisplay: moveToBot, allowLaunch: method == "open_app")

        default: throw HelperError("computer/invalid-argument", "Unknown native operation")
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
