/** Shared cross-platform contracts and strict validators for Admin Mac Computer Control (`bot/v1/computer`). */
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { isTailnetHost } from "./tailnet.js";
import { parseIrohEndpointDescriptor } from "./iroh.js";
import { BOT_LOCAL_REVIEW_STATES, MAC_BROWSER_REVIEW_VALUES, isBotAutoReviewSettings, isMacBrowserRef, isMacBrowserUuid } from "./bot-auto-review.js";
export const BOT_CAP_COMPUTER = "bot/v1/computer";
export const BOT_COMPUTER_STREAM_PATH = "/computer/v1/stream";
export const BOT_COMPUTER_CONTROL_MODES = ["idle", "bot_active", "human_takeover", "yielding"];
export const BOT_COMPUTER_STATE_MODES = ["idle", "bot_active", "human_takeover", "yielding", "estop"];
export const BOT_COMPUTER_CONTROL_ACTIONS = ["takeover", "release", "estop"];
export const BOT_COMPUTER_EXEC_POLICIES = ["smart", "auto_safe", "always_ask"];
// The runtime and daemon negotiate this channel in hello. A phone discovers it
// separately in the authenticated P2P ready frame, keeping v1 RPCs unchanged.
export const MAC_BROWSER_PHONE_ACTIONS = [
    "status", "tabs", "new_tab", "switch_tab", "close_tab", "open", "back", "forward", "reload", "restart", "clear", "settings",
];
export const MAC_BROWSER_ACTIONS = [
    ...MAC_BROWSER_PHONE_ACTIONS, "snapshot", "click", "fill", "type", "select", "press", "scroll", "wait", "screenshot", "download", "upload",
];
const reviewOptions = new Set(Object.values(MAC_BROWSER_REVIEW_VALUES).flat());
export function parseMacBrowserAction(value, source) {
    if (source !== "runtime" && source !== "phone")
        return null;
    return parseSnapshot(value, v => {
        if (!isPlainObj(v) || typeof v.action !== "string")
            return false;
        const phone = source === "phone";
        const allowed = phone ? MAC_BROWSER_PHONE_ACTIONS : MAC_BROWSER_ACTIONS;
        if (!allowed.includes(v.action) || (!phone && ["clear", "settings", "restart", "status"].includes(v.action)))
            return false;
        if (Object.hasOwn(v, "approvalToken")) {
            return !phone && (v.action === "click" || v.action === "select") && platformExact(v, {
                action: x => x === v.action, ref: isMacBrowserRef, approvalToken: isMacBrowserUuid, approved: x => x === true,
                ...(Object.hasOwn(v, "tabId") ? { tabId: isMacBrowserUuid } : {}),
                ...(v.action === "select" ? { text: (x) => typeof x === "string" && reviewOptions.has(x) } : {}),
            });
        }
        const checks = {
            url: x => isSafeText(x, 4096), tabId: x => isSafeText(x, 128),
        };
        if (phone && v.action === "settings") {
            checks.autoDownload = isBool;
            checks.idleMinutes = x => isPosInt(x, 120);
        }
        if (!phone) {
            const delta = (x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 100_000;
            Object.assign(checks, {
                approved: isBool, x: isNonNegFinite, y: isNonNegFinite, deltaX: delta, deltaY: delta,
                ref: (x) => isSafeText(x, 256), key: (x) => isSafeText(x, 128),
                fileName: (x) => isSafeText(x, 255) && !/[\\/]/u.test(x) && x !== "." && x !== "..",
                text: (x) => typeof x === "string" && x.length <= 16_384,
                waitMs: (x) => isNonNegFinite(x, 30_000),
            });
        }
        return Object.keys(v).every(key => key === "action" || (Object.hasOwn(checks, key) && checks[key](v[key])));
    });
}
// ---------------------------------------------------------------------------
// Accessor-safe snapshot helper allowing finite non-negative floats (e.g. GB)
// ---------------------------------------------------------------------------
function computerDataSnapshot(value) {
    const active = new Set();
    let budget = 0;
    function copy(v, depth) {
        if (++budget > 262_144 || depth > 32)
            throw new TypeError("Invalid bot computer data budget");
        if (v === null || typeof v === "boolean" || typeof v === "string")
            return v;
        if (typeof v === "number") {
            if (!Number.isFinite(v) || Object.is(v, -0))
                throw new TypeError("Invalid bot computer number");
            return v;
        }
        if (!v || typeof v !== "object" || active.has(v))
            throw new TypeError("Invalid bot computer data");
        const proto = Object.getPrototypeOf(v);
        const keys = Reflect.ownKeys(v);
        active.add(v);
        let result;
        if (Array.isArray(v)) {
            const length = Object.getOwnPropertyDescriptor(v, "length");
            if (proto !== Array.prototype ||
                !length ||
                !Object.hasOwn(length, "value") ||
                !Number.isSafeInteger(length.value) ||
                length.value < 0 ||
                length.value > 10_000 ||
                keys.length !== length.value + 1) {
                throw new TypeError("Invalid bot computer array");
            }
            const items = [];
            for (let i = 0; i < length.value; i++) {
                const d = Object.getOwnPropertyDescriptor(v, String(i));
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot computer array element");
                items.push(copy(d.value, depth + 1));
            }
            result = items;
        }
        else {
            if (proto !== Object.prototype && proto !== null)
                throw new TypeError("Invalid bot computer record");
            const data = {};
            for (const key of keys) {
                if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
                    throw new TypeError("Invalid bot computer key");
                }
                const d = Object.getOwnPropertyDescriptor(v, key);
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot computer descriptor");
                data[key] = copy(d.value, depth + 1);
            }
            result = data;
        }
        active.delete(v);
        return result;
    }
    return copy(value, 0);
}
function parseSnapshot(value, check) {
    try {
        const snap = computerDataSnapshot(value);
        return check(snap) ? snap : null;
    }
    catch {
        return null;
    }
}
// ---------------------------------------------------------------------------
// Primitive & structural validators
// ---------------------------------------------------------------------------
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const STREAM_TICKET_RE = /^[A-Za-z0-9_-]{32,256}$/;
const PORT_RE = /^[1-9]\d{0,4}$/;
const isBool = (v) => typeof v === "boolean";
const isPosInt = (v, max = Number.MAX_SAFE_INTEGER) => typeof v === "number" && platformInteger(v) && v > 0 && v <= max;
const isNonNegFinite = (v, max = 1_048_576) => typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0) && v >= 0 && v <= max;
const isPosFinite = (v, max = 1_048_576) => isNonNegFinite(v, max) && v > 0;
const isSafeText = (v, max = 256, allowEmpty = false) => typeof v === "string" && (allowEmpty ? v.length >= 0 : v.length > 0) && v.length <= max && !/[\p{Cc}\p{Cs}]/u.test(v);
const isPlainObj = (v) => {
    if (!v || typeof v !== "object")
        return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
};
export function isBotComputerControlMode(value) {
    return typeof value === "string" && BOT_COMPUTER_CONTROL_MODES.includes(value);
}
export function isBotComputerStateMode(value) {
    return typeof value === "string" && BOT_COMPUTER_STATE_MODES.includes(value);
}
export function isBotComputerControlAction(value) {
    return typeof value === "string" && BOT_COMPUTER_CONTROL_ACTIONS.includes(value);
}
export function isBotComputerExecPolicy(value) {
    return typeof value === "string" && BOT_COMPUTER_EXEC_POLICIES.includes(value);
}
export function isBotComputerSessionId(value) {
    return typeof value === "string" && SESSION_ID_RE.test(value);
}
/**
 * Validates the 43-character canonical unpadded base64url SHA-256 SPKI pin
 * used across bridge/tls.ts, PinnedTls.kt, and DevPreviewLocalProxy.kt.
 */
export function isBotComputerSpkiPin(value) {
    return isPlatformBase64url(value, 32);
}
/**
 * Strictly validates a Mac computer stream URL:
 * canonical `wss://<tailnet-host>:<port>/computer/v1/stream` using `isTailnetHost`.
 * Rejects non-tailnet hosts (loopback, LAN, public DNS, 0.0.0.0), missing/invalid ports,
 * userinfo, query strings, fragments, and non-canonical paths.
 */
export function parseBotComputerTailnetUrl(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > 512)
        return null;
    if (/[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return null;
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== "wss:")
        return null;
    if (parsed.username !== "" || parsed.password !== "")
        return null;
    if (parsed.search !== "" || parsed.hash !== "")
        return null;
    if (parsed.pathname !== BOT_COMPUTER_STREAM_PATH)
        return null;
    if (!PORT_RE.test(parsed.port))
        return null;
    const port = Number(parsed.port);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
        return null;
    if (`${parsed.origin}${BOT_COMPUTER_STREAM_PATH}` !== value)
        return null;
    return isTailnetHost(parsed.hostname) ? value : null;
}
export function isValidBotComputerTailnetUrl(value) {
    return parseBotComputerTailnetUrl(value) !== null;
}
export function isBotComputerDisplay(value) {
    return platformExact(value, {
        width: v => isPosInt(v, 16_384),
        height: v => isPosInt(v, 16_384),
    });
}
export function isBotComputerContext(value) {
    if (!isPlainObj(value))
        return false;
    return platformExact(value, {
        enabled: v => v === true,
        daemonOnline: isBool,
        displayReady: isBool,
        screenLocked: isBool,
        tccReady: isBool,
        execEnabled: isBool,
        controlMode: isBotComputerControlMode,
        display: isBotComputerDisplay,
        ...(Object.hasOwn(value, "botEnabled") ? { botEnabled: isBool } : {}),
        ...(Object.hasOwn(value, "execPolicy") ? { execPolicy: isBotComputerExecPolicy } : {}),
        ...(Object.hasOwn(value, "activeOwnerBotId") ? { activeOwnerBotId: x => isSafeText(x, 128) } : {}),
        ...(Object.hasOwn(value, "activeOwnerBotName") ? { activeOwnerBotName: x => isSafeText(x, 128) } : {}),
    });
}
export function parseBotComputerContext(value) {
    return parseSnapshot(value, isBotComputerContext);
}
export function isBotComputerSettings(value) {
    return isPlainObj(value) && platformExact(value, {
        enabled: isBool,
        execPolicy: isBotComputerExecPolicy,
        ...(Object.hasOwn(value, "autoReview") ? { autoReview: isBotAutoReviewSettings } : {}),
        ...(Object.hasOwn(value, "localReviewState") ? { localReviewState: v => BOT_LOCAL_REVIEW_STATES.includes(v) } : {}),
        revision: v => isPosInt(v),
    });
}
export function parseBotComputerSettings(value) {
    return parseSnapshot(value, isBotComputerSettings);
}
export function parseBotComputerSettingsSetArgs(value) {
    return parseSnapshot(value, v => {
        if (!isPlainObj(v))
            return false;
        const hasEnabled = Object.hasOwn(v, "enabled");
        const hasPolicy = Object.hasOwn(v, "execPolicy");
        const hasReview = Object.hasOwn(v, "autoReview");
        if (!hasEnabled && !hasPolicy && !hasReview)
            return false;
        return platformExact(v, {
            ...(hasEnabled ? { enabled: isBool } : {}),
            ...(hasPolicy ? { execPolicy: isBotComputerExecPolicy } : {}),
            ...(hasReview ? { autoReview: isBotAutoReviewSettings } : {}),
            ...(hasReview || Object.hasOwn(v, "expectedRevision") ? { expectedRevision: x => isPosInt(x) } : {}),
        });
    });
}
function isMacHostDiskInfo(value) {
    return platformExact(value, {
        mountPoint: v => isSafeText(v, 256),
        totalGb: v => isNonNegFinite(v),
        freeGb: v => isNonNegFinite(v),
    });
}
function isMacHostWindowInfo(value) {
    return platformExact(value, {
        app: v => isSafeText(v, 256),
        title: v => isSafeText(v, 256, true),
    });
}
function isStrictArray(value, check, max) {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max) {
        return false;
    }
    return value.every(check);
}
export function isMacHostProfile(value) {
    return platformExact(value, {
        collectedAt: v => isPosInt(v),
        osVersion: v => isSafeText(v, 256),
        chip: v => isSafeText(v, 256),
        cpuCores: v => isPosInt(v, 1024),
        memoryGb: v => isPosFinite(v),
        memoryFreeGb: v => isNonNegFinite(v),
        disks: v => isStrictArray(v, isMacHostDiskInfo, 64),
        display: v => platformExact(v, {
            width: x => isPosInt(x, 16_384),
            height: x => isPosInt(x, 16_384),
            scale: x => isPosFinite(x, 16),
            virtualReady: isBool,
            screenLocked: isBool,
        }),
        tcc: v => platformExact(v, {
            screenCapture: isBool,
            accessibility: isBool,
            postEvent: isBool,
        }),
        frontmostApp: v => v === null || isSafeText(v, 256),
        botDisplayWindows: v => isStrictArray(v, isMacHostWindowInfo, 128),
        installedApps: v => isStrictArray(v, x => isSafeText(x, 256), 128),
        availableClis: v => isStrictArray(v, x => isSafeText(x, 128), 64),
    });
}
export function parseMacHostProfile(value) {
    return parseSnapshot(value, isMacHostProfile);
}
export function parseBotComputerStatusResult(value) {
    return parseSnapshot(value, v => platformExact(v, {
        context: isBotComputerContext,
        profile: p => p === null || isMacHostProfile(p),
    }));
}
export function parseBotComputerStreamOpenResult(value) {
    return parseSnapshot(value, v => {
        if (!v || typeof v !== "object" || Array.isArray(v))
            return false;
        const rec = v;
        const hasIroh = rec.iroh !== undefined;
        if (hasIroh && !parseIrohEndpointDescriptor(rec.iroh))
            return false;
        const base = hasIroh ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== "iroh")) : rec;
        return platformExact(base, {
            sessionId: isBotComputerSessionId,
            ticket: t => typeof t === "string" && STREAM_TICKET_RE.test(t),
            expiresAt: t => isPosInt(t),
            tailnetUrl: u => (hasIroh && u === "") || isValidBotComputerTailnetUrl(u),
            tlsSpkiSha256B64: p => (hasIroh && p === "") || isBotComputerSpkiPin(p),
            display: isBotComputerDisplay,
            controlMode: isBotComputerStateMode,
        });
    });
}
export function parseBotComputerStreamCloseArgs(value) {
    return parseSnapshot(value, v => platformExact(v, {
        sessionId: isBotComputerSessionId,
    }));
}
export function parseBotComputerStreamCloseResult(value) {
    return parseSnapshot(value, v => platformExact(v, {
        closed: isBool,
        sessionId: isBotComputerSessionId,
    }));
}
export function parseBotComputerControlArgs(value) {
    return parseSnapshot(value, v => platformExact(v, {
        action: isBotComputerControlAction,
    }));
}
export function parseBotComputerControlResult(value) {
    return parseSnapshot(value, v => {
        if (!isPlainObj(v))
            return false;
        return platformExact(v, {
            ok: x => x === true,
            action: isBotComputerControlAction,
            controlMode: isBotComputerStateMode,
            ...(Object.hasOwn(v, "abortedExecs") ? { abortedExecs: platformInteger } : {}),
            ...(Object.hasOwn(v, "releasedModifiers") ? { releasedModifiers: platformInteger } : {}),
        });
    });
}
export function checkBotComputerStateFrame(value) {
    if (!isPlainObj(value))
        return false;
    return platformExact(value, {
        t: x => x === "bot/computer/state",
        daemonOnline: isBool,
        displayReady: isBool,
        screenLocked: isBool,
        tccReady: isBool,
        execEnabled: isBool,
        controlMode: isBotComputerStateMode,
        display: isBotComputerDisplay,
        ...(Object.hasOwn(value, "activeOwnerBotId") ? { activeOwnerBotId: x => isSafeText(x, 128) } : {}),
        ...(Object.hasOwn(value, "activeOwnerBotName") ? { activeOwnerBotName: x => isSafeText(x, 128) } : {}),
        ...(Object.hasOwn(value, "reason") ? { reason: x => isSafeText(x, 256) } : {}),
        at: platformInteger,
    });
}
export function parseBotComputerStateFrame(value) {
    return parseSnapshot(value, checkBotComputerStateFrame);
}
