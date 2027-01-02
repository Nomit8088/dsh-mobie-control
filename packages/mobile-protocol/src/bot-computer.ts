/** Shared cross-platform contracts and strict validators for Admin Mac Computer Control (`bot/v1/computer`). */
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";
import { isTailnetHost } from "./tailnet.ts";
import { parseIrohEndpointDescriptor, type IrohEndpointDescriptor } from "./iroh.ts";
import { BOT_LOCAL_REVIEW_STATES, MAC_BROWSER_REVIEW_VALUES, isBotAutoReviewSettings, isMacBrowserRef, isMacBrowserUuid, type BotAutoReviewSettings, type BotLocalReviewState } from "./bot-auto-review.ts";

export const BOT_CAP_COMPUTER = "bot/v1/computer" as const;
export const BOT_COMPUTER_STREAM_PATH = "/computer/v1/stream" as const;

export const BOT_COMPUTER_CONTROL_MODES = ["idle", "bot_active", "human_takeover", "yielding"] as const;
export type BotComputerControlMode = (typeof BOT_COMPUTER_CONTROL_MODES)[number];

export const BOT_COMPUTER_STATE_MODES = ["idle", "bot_active", "human_takeover", "yielding", "estop"] as const;
export type BotComputerStateMode = (typeof BOT_COMPUTER_STATE_MODES)[number];

export const BOT_COMPUTER_CONTROL_ACTIONS = ["takeover", "release", "estop"] as const;
export type BotComputerControlAction = (typeof BOT_COMPUTER_CONTROL_ACTIONS)[number];

export const BOT_COMPUTER_EXEC_POLICIES = ["smart", "auto_safe", "always_ask"] as const;
export type BotComputerExecPolicy = (typeof BOT_COMPUTER_EXEC_POLICIES)[number];

// The runtime and daemon negotiate this channel in hello. A phone discovers it
// separately in the authenticated P2P ready frame, keeping v1 RPCs unchanged.
export const MAC_BROWSER_PHONE_ACTIONS = [
  "status", "tabs", "new_tab", "switch_tab", "close_tab", "open", "back", "forward", "reload", "restart", "clear", "settings",
] as const;
export const MAC_BROWSER_ACTIONS = [
  ...MAC_BROWSER_PHONE_ACTIONS, "snapshot", "click", "fill", "type", "select", "press", "scroll", "wait", "screenshot", "download", "upload",
] as const;
export interface MacBrowserAction {
  readonly action: (typeof MAC_BROWSER_ACTIONS)[number];
  readonly url?: string;
  readonly tabId?: string;
  readonly ref?: string;
  readonly text?: string;
  readonly key?: string;
  readonly fileName?: string;
  readonly x?: number;
  readonly y?: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly waitMs?: number;
  readonly idleMinutes?: number;
  readonly autoDownload?: boolean;
  /** Only the trusted runtime may set this after approval. */
  readonly approved?: boolean;
  /** Single-use daemon proof. Never a model or phone argument. */
  readonly approvalToken?: string;
}

const reviewOptions = new Set<string>(Object.values(MAC_BROWSER_REVIEW_VALUES).flat());

export function parseMacBrowserAction(value: unknown, source: "runtime" | "phone"): MacBrowserAction | null {
  if (source !== "runtime" && source !== "phone") return null;
  return parseSnapshot<MacBrowserAction>(value, v => {
    if (!isPlainObj(v) || typeof v.action !== "string") return false;
    const phone = source === "phone";
    const allowed: readonly string[] = phone ? MAC_BROWSER_PHONE_ACTIONS : MAC_BROWSER_ACTIONS;
    if (!allowed.includes(v.action) || (!phone && ["clear", "settings", "restart", "status"].includes(v.action))) return false;
    if (Object.hasOwn(v, "approvalToken")) {
      return !phone && (v.action === "click" || v.action === "select") && platformExact(v, {
        action: x => x === v.action, ref: isMacBrowserRef, approvalToken: isMacBrowserUuid, approved: x => x === true,
        ...(Object.hasOwn(v, "tabId") ? { tabId: isMacBrowserUuid } : {}),
        ...(v.action === "select" ? { text: (x: unknown) => typeof x === "string" && reviewOptions.has(x) } : {}),
      });
    }
    const checks: Record<string, (field: unknown) => boolean> = {
      url: x => isSafeText(x, 4096), tabId: x => isSafeText(x, 128),
    };
    if (phone && v.action === "settings") {
      checks.autoDownload = isBool;
      checks.idleMinutes = x => isPosInt(x, 120);
    }
    if (!phone) {
      const delta = (x: unknown) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 100_000;
      Object.assign(checks, {
        approved: isBool, x: isNonNegFinite, y: isNonNegFinite, deltaX: delta, deltaY: delta,
        ref: (x: unknown) => isSafeText(x, 256), key: (x: unknown) => isSafeText(x, 128),
        fileName: (x: unknown) => isSafeText(x, 255) && !/[\\/]/u.test(x) && x !== "." && x !== "..",
        text: (x: unknown) => typeof x === "string" && x.length <= 16_384,
        waitMs: (x: unknown) => isNonNegFinite(x, 30_000),
      });
    }
    return Object.keys(v).every(key => key === "action" || (Object.hasOwn(checks, key) && checks[key]!(v[key])));
  });
}

export interface BotComputerSettings {
  readonly enabled: boolean;
  readonly execPolicy: BotComputerExecPolicy;
  readonly autoReview?: BotAutoReviewSettings;
  readonly localReviewState?: BotLocalReviewState;
  readonly revision: number;
}

export interface BotComputerSettingsSetArgs {
  readonly enabled?: boolean;
  readonly execPolicy?: BotComputerExecPolicy;
  readonly autoReview?: BotAutoReviewSettings;
  readonly expectedRevision?: number;
}

export interface BotComputerDisplay {
  readonly width: number;
  readonly height: number;
}

export interface BotComputerContext {
  readonly enabled: true;
  readonly daemonOnline: boolean;
  readonly displayReady: boolean;
  readonly screenLocked: boolean;
  readonly tccReady: boolean;
  readonly execEnabled: boolean;
  readonly controlMode: BotComputerControlMode;
  readonly display: BotComputerDisplay;
  /** Per-Bot enable toggle; missing on older nodes means enabled (`true`). */
  readonly botEnabled?: boolean;
  /** Per-Bot `bot_computer_exec` approval policy; missing on older nodes means `"smart"`. */
  readonly execPolicy?: BotComputerExecPolicy;
  /** Active Bot currently holding the Mac virtual display GUI lock, if any. */
  readonly activeOwnerBotId?: string;
  readonly activeOwnerBotName?: string;
}

export interface MacHostDiskInfo {
  readonly mountPoint: string;
  readonly totalGb: number;
  readonly freeGb: number;
}

export interface MacHostProfile {
  readonly collectedAt: number;
  readonly osVersion: string;
  readonly chip: string;
  readonly cpuCores: number;
  readonly memoryGb: number;
  readonly memoryFreeGb: number;
  readonly disks: readonly MacHostDiskInfo[];
  readonly display: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly virtualReady: boolean;
    readonly screenLocked: boolean;
  };
  readonly tcc: {
    readonly screenCapture: boolean;
    readonly accessibility: boolean;
    readonly postEvent: boolean;
  };
  readonly frontmostApp: string | null;
  readonly botDisplayWindows: readonly {
    readonly app: string;
    readonly title: string;
  }[];
  readonly installedApps: readonly string[];
  readonly availableClis: readonly string[];
}

export interface BotComputerStatusResult {
  readonly context: BotComputerContext;
  readonly profile: MacHostProfile | null;
}

export interface BotComputerStreamOpenResult {
  readonly sessionId: string;
  readonly ticket: string;
  readonly expiresAt: number;
  readonly tailnetUrl: string;
  /** 43-char unpadded base64url(SHA-256(SPKI DER)), aligned with bridge/tls.ts and Android PinnedTls.kt. */
  readonly tlsSpkiSha256B64: string;
  readonly iroh?: IrohEndpointDescriptor;
  readonly display: BotComputerDisplay;
  readonly controlMode: BotComputerStateMode;
}

export interface BotComputerStreamCloseArgs {
  readonly sessionId: string;
}

export interface BotComputerStreamCloseResult {
  readonly closed: boolean;
  readonly sessionId: string;
}

export interface BotComputerControlArgs {
  readonly action: BotComputerControlAction;
}

export interface BotComputerControlResult {
  readonly ok: true;
  readonly action: BotComputerControlAction;
  readonly controlMode: BotComputerStateMode;
  readonly abortedExecs?: number;
  readonly releasedModifiers?: number;
}

export interface BotComputerStateFrame {
  readonly t: "bot/computer/state";
  readonly daemonOnline: boolean;
  readonly displayReady: boolean;
  readonly screenLocked: boolean;
  readonly tccReady: boolean;
  readonly execEnabled: boolean;
  readonly controlMode: BotComputerStateMode;
  readonly display: BotComputerDisplay;
  readonly activeOwnerBotId?: string;
  readonly activeOwnerBotName?: string;
  readonly reason?: string;
  readonly at: number;
}

// ---------------------------------------------------------------------------
// Accessor-safe snapshot helper allowing finite non-negative floats (e.g. GB)
// ---------------------------------------------------------------------------

function computerDataSnapshot(value: unknown): unknown {
  const active = new Set<object>();
  let budget = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++budget > 262_144 || depth > 32) throw new TypeError("Invalid bot computer data budget");
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new TypeError("Invalid bot computer number");
      return v;
    }
    if (!v || typeof v !== "object" || active.has(v)) throw new TypeError("Invalid bot computer data");
    const proto = Object.getPrototypeOf(v);
    const keys = Reflect.ownKeys(v);
    active.add(v);
    let result: unknown;
    if (Array.isArray(v)) {
      const length = Object.getOwnPropertyDescriptor(v, "length");
      if (
        proto !== Array.prototype ||
        !length ||
        !Object.hasOwn(length, "value") ||
        !Number.isSafeInteger(length.value) ||
        length.value < 0 ||
        length.value > 10_000 ||
        keys.length !== length.value + 1
      ) {
        throw new TypeError("Invalid bot computer array");
      }
      const items: unknown[] = [];
      for (let i = 0; i < length.value; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot computer array element");
        items.push(copy(d.value, depth + 1));
      }
      result = items;
    } else {
      if (proto !== Object.prototype && proto !== null) throw new TypeError("Invalid bot computer record");
      const data: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
          throw new TypeError("Invalid bot computer key");
        }
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot computer descriptor");
        data[key] = copy(d.value, depth + 1);
      }
      result = data;
    }
    active.delete(v);
    return result;
  }
  return copy(value, 0);
}

function parseSnapshot<T>(value: unknown, check: (v: unknown) => boolean): T | null {
  try {
    const snap = computerDataSnapshot(value);
    return check(snap) ? (snap as T) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Primitive & structural validators
// ---------------------------------------------------------------------------

const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const STREAM_TICKET_RE = /^[A-Za-z0-9_-]{32,256}$/;
const PORT_RE = /^[1-9]\d{0,4}$/;

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isPosInt = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && platformInteger(v) && v > 0 && v <= max;
const isNonNegFinite = (v: unknown, max = 1_048_576): v is number =>
  typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0) && v >= 0 && v <= max;
const isPosFinite = (v: unknown, max = 1_048_576): v is number =>
  isNonNegFinite(v, max) && v > 0;
const isSafeText = (v: unknown, max = 256, allowEmpty = false): v is string =>
  typeof v === "string" && (allowEmpty ? v.length >= 0 : v.length > 0) && v.length <= max && !/[\p{Cc}\p{Cs}]/u.test(v);
const isPlainObj = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

export function isBotComputerControlMode(value: unknown): value is BotComputerControlMode {
  return typeof value === "string" && (BOT_COMPUTER_CONTROL_MODES as readonly string[]).includes(value);
}

export function isBotComputerStateMode(value: unknown): value is BotComputerStateMode {
  return typeof value === "string" && (BOT_COMPUTER_STATE_MODES as readonly string[]).includes(value);
}

export function isBotComputerControlAction(value: unknown): value is BotComputerControlAction {
  return typeof value === "string" && (BOT_COMPUTER_CONTROL_ACTIONS as readonly string[]).includes(value);
}

export function isBotComputerExecPolicy(value: unknown): value is BotComputerExecPolicy {
  return typeof value === "string" && (BOT_COMPUTER_EXEC_POLICIES as readonly string[]).includes(value);
}

export function isBotComputerSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_RE.test(value);
}

/**
 * Validates the 43-character canonical unpadded base64url SHA-256 SPKI pin
 * used across bridge/tls.ts, PinnedTls.kt, and DevPreviewLocalProxy.kt.
 */
export function isBotComputerSpkiPin(value: unknown): value is string {
  return isPlatformBase64url(value, 32);
}

/**
 * Strictly validates a Mac computer stream URL:
 * canonical `wss://<tailnet-host>:<port>/computer/v1/stream` using `isTailnetHost`.
 * Rejects non-tailnet hosts (loopback, LAN, public DNS, 0.0.0.0), missing/invalid ports,
 * userinfo, query strings, fragments, and non-canonical paths.
 */
export function parseBotComputerTailnetUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  if (/[\s\p{Cc}\p{Cs}\\]/u.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "wss:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== BOT_COMPUTER_STREAM_PATH) return null;
  if (!PORT_RE.test(parsed.port)) return null;
  const port = Number(parsed.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  if (`${parsed.origin}${BOT_COMPUTER_STREAM_PATH}` !== value) return null;
  return isTailnetHost(parsed.hostname) ? value : null;
}

export function isValidBotComputerTailnetUrl(value: unknown): value is string {
  return parseBotComputerTailnetUrl(value) !== null;
}

export function isBotComputerDisplay(value: unknown): value is BotComputerDisplay {
  return platformExact(value, {
    width: v => isPosInt(v, 16_384),
    height: v => isPosInt(v, 16_384),
  });
}

export function isBotComputerContext(value: unknown): value is BotComputerContext {
  if (!isPlainObj(value)) return false;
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

export function parseBotComputerContext(value: unknown): BotComputerContext | null {
  return parseSnapshot<BotComputerContext>(value, isBotComputerContext);
}

export function isBotComputerSettings(value: unknown): value is BotComputerSettings {
  return isPlainObj(value) && platformExact(value, {
    enabled: isBool,
    execPolicy: isBotComputerExecPolicy,
    ...(Object.hasOwn(value, "autoReview") ? { autoReview: isBotAutoReviewSettings } : {}),
    ...(Object.hasOwn(value, "localReviewState") ? { localReviewState: v => BOT_LOCAL_REVIEW_STATES.includes(v as BotLocalReviewState) } : {}),
    revision: v => isPosInt(v),
  });
}

export function parseBotComputerSettings(value: unknown): BotComputerSettings | null {
  return parseSnapshot<BotComputerSettings>(value, isBotComputerSettings);
}

export function parseBotComputerSettingsSetArgs(value: unknown): BotComputerSettingsSetArgs | null {
  return parseSnapshot<BotComputerSettingsSetArgs>(value, v => {
    if (!isPlainObj(v)) return false;
    const hasEnabled = Object.hasOwn(v, "enabled");
    const hasPolicy = Object.hasOwn(v, "execPolicy");
    const hasReview = Object.hasOwn(v, "autoReview");
    if (!hasEnabled && !hasPolicy && !hasReview) return false;
    return platformExact(v, {
      ...(hasEnabled ? { enabled: isBool } : {}),
      ...(hasPolicy ? { execPolicy: isBotComputerExecPolicy } : {}),
      ...(hasReview ? { autoReview: isBotAutoReviewSettings } : {}),
      ...(hasReview || Object.hasOwn(v, "expectedRevision") ? { expectedRevision: x => isPosInt(x) } : {}),
    });
  });
}

function isMacHostDiskInfo(value: unknown): value is MacHostDiskInfo {
  return platformExact(value, {
    mountPoint: v => isSafeText(v, 256),
    totalGb: v => isNonNegFinite(v),
    freeGb: v => isNonNegFinite(v),
  });
}

function isMacHostWindowInfo(value: unknown): boolean {
  return platformExact(value, {
    app: v => isSafeText(v, 256),
    title: v => isSafeText(v, 256, true),
  });
}

function isStrictArray(value: unknown, check: (item: unknown) => boolean, max: number): boolean {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max) {
    return false;
  }
  return value.every(check);
}

export function isMacHostProfile(value: unknown): value is MacHostProfile {
  return platformExact(value, {
    collectedAt: v => isPosInt(v),
    osVersion: v => isSafeText(v, 256),
    chip: v => isSafeText(v, 256),
    cpuCores: v => isPosInt(v, 1024),
    memoryGb: v => isPosFinite(v),
    memoryFreeGb: v => isNonNegFinite(v),
    disks: v => isStrictArray(v, isMacHostDiskInfo, 64),
    display: v =>
      platformExact(v, {
        width: x => isPosInt(x, 16_384),
        height: x => isPosInt(x, 16_384),
        scale: x => isPosFinite(x, 16),
        virtualReady: isBool,
        screenLocked: isBool,
      }),
    tcc: v =>
      platformExact(v, {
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

export function parseMacHostProfile(value: unknown): MacHostProfile | null {
  return parseSnapshot<MacHostProfile>(value, isMacHostProfile);
}

export function parseBotComputerStatusResult(value: unknown): BotComputerStatusResult | null {
  return parseSnapshot<BotComputerStatusResult>(value, v =>
    platformExact(v, {
      context: isBotComputerContext,
      profile: p => p === null || isMacHostProfile(p),
    }),
  );
}

export function parseBotComputerStreamOpenResult(value: unknown): BotComputerStreamOpenResult | null {
  return parseSnapshot<BotComputerStreamOpenResult>(value, v => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    const rec = v as Record<string, unknown>;
    const hasIroh = rec.iroh !== undefined;
    if (hasIroh && !parseIrohEndpointDescriptor(rec.iroh)) return false;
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

export function parseBotComputerStreamCloseArgs(value: unknown): BotComputerStreamCloseArgs | null {
  return parseSnapshot<BotComputerStreamCloseArgs>(value, v =>
    platformExact(v, {
      sessionId: isBotComputerSessionId,
    }),
  );
}

export function parseBotComputerStreamCloseResult(value: unknown): BotComputerStreamCloseResult | null {
  return parseSnapshot<BotComputerStreamCloseResult>(value, v =>
    platformExact(v, {
      closed: isBool,
      sessionId: isBotComputerSessionId,
    }),
  );
}

export function parseBotComputerControlArgs(value: unknown): BotComputerControlArgs | null {
  return parseSnapshot<BotComputerControlArgs>(value, v =>
    platformExact(v, {
      action: isBotComputerControlAction,
    }),
  );
}

export function parseBotComputerControlResult(value: unknown): BotComputerControlResult | null {
  return parseSnapshot<BotComputerControlResult>(value, v => {
    if (!isPlainObj(v)) return false;
    return platformExact(v, {
      ok: x => x === true,
      action: isBotComputerControlAction,
      controlMode: isBotComputerStateMode,
      ...(Object.hasOwn(v, "abortedExecs") ? { abortedExecs: platformInteger } : {}),
      ...(Object.hasOwn(v, "releasedModifiers") ? { releasedModifiers: platformInteger } : {}),
    });
  });
}

export function checkBotComputerStateFrame(value: unknown): value is BotComputerStateFrame {
  if (!isPlainObj(value)) return false;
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

export function parseBotComputerStateFrame(value: unknown): BotComputerStateFrame | null {
  return parseSnapshot<BotComputerStateFrame>(value, checkBotComputerStateFrame);
}
