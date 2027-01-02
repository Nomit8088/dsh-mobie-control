import { type IrohEndpointDescriptor } from "./iroh.ts";
import { type BotAutoReviewSettings, type BotLocalReviewState } from "./bot-auto-review.ts";
export declare const BOT_CAP_COMPUTER: "bot/v1/computer";
export declare const BOT_COMPUTER_STREAM_PATH: "/computer/v1/stream";
export declare const BOT_COMPUTER_CONTROL_MODES: readonly ["idle", "bot_active", "human_takeover", "yielding"];
export type BotComputerControlMode = (typeof BOT_COMPUTER_CONTROL_MODES)[number];
export declare const BOT_COMPUTER_STATE_MODES: readonly ["idle", "bot_active", "human_takeover", "yielding", "estop"];
export type BotComputerStateMode = (typeof BOT_COMPUTER_STATE_MODES)[number];
export declare const BOT_COMPUTER_CONTROL_ACTIONS: readonly ["takeover", "release", "estop"];
export type BotComputerControlAction = (typeof BOT_COMPUTER_CONTROL_ACTIONS)[number];
export declare const BOT_COMPUTER_EXEC_POLICIES: readonly ["smart", "auto_safe", "always_ask"];
export type BotComputerExecPolicy = (typeof BOT_COMPUTER_EXEC_POLICIES)[number];
export declare const MAC_BROWSER_PHONE_ACTIONS: readonly ["status", "tabs", "new_tab", "switch_tab", "close_tab", "open", "back", "forward", "reload", "restart", "clear", "settings"];
export declare const MAC_BROWSER_ACTIONS: readonly ["status", "tabs", "new_tab", "switch_tab", "close_tab", "open", "back", "forward", "reload", "restart", "clear", "settings", "snapshot", "click", "fill", "type", "select", "press", "scroll", "wait", "screenshot", "download", "upload"];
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
export declare function parseMacBrowserAction(value: unknown, source: "runtime" | "phone"): MacBrowserAction | null;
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
export declare function isBotComputerControlMode(value: unknown): value is BotComputerControlMode;
export declare function isBotComputerStateMode(value: unknown): value is BotComputerStateMode;
export declare function isBotComputerControlAction(value: unknown): value is BotComputerControlAction;
export declare function isBotComputerExecPolicy(value: unknown): value is BotComputerExecPolicy;
export declare function isBotComputerSessionId(value: unknown): value is string;
/**
 * Validates the 43-character canonical unpadded base64url SHA-256 SPKI pin
 * used across bridge/tls.ts, PinnedTls.kt, and DevPreviewLocalProxy.kt.
 */
export declare function isBotComputerSpkiPin(value: unknown): value is string;
/**
 * Strictly validates a Mac computer stream URL:
 * canonical `wss://<tailnet-host>:<port>/computer/v1/stream` using `isTailnetHost`.
 * Rejects non-tailnet hosts (loopback, LAN, public DNS, 0.0.0.0), missing/invalid ports,
 * userinfo, query strings, fragments, and non-canonical paths.
 */
export declare function parseBotComputerTailnetUrl(value: unknown): string | null;
export declare function isValidBotComputerTailnetUrl(value: unknown): value is string;
export declare function isBotComputerDisplay(value: unknown): value is BotComputerDisplay;
export declare function isBotComputerContext(value: unknown): value is BotComputerContext;
export declare function parseBotComputerContext(value: unknown): BotComputerContext | null;
export declare function isBotComputerSettings(value: unknown): value is BotComputerSettings;
export declare function parseBotComputerSettings(value: unknown): BotComputerSettings | null;
export declare function parseBotComputerSettingsSetArgs(value: unknown): BotComputerSettingsSetArgs | null;
export declare function isMacHostProfile(value: unknown): value is MacHostProfile;
export declare function parseMacHostProfile(value: unknown): MacHostProfile | null;
export declare function parseBotComputerStatusResult(value: unknown): BotComputerStatusResult | null;
export declare function parseBotComputerStreamOpenResult(value: unknown): BotComputerStreamOpenResult | null;
export declare function parseBotComputerStreamCloseArgs(value: unknown): BotComputerStreamCloseArgs | null;
export declare function parseBotComputerStreamCloseResult(value: unknown): BotComputerStreamCloseResult | null;
export declare function parseBotComputerControlArgs(value: unknown): BotComputerControlArgs | null;
export declare function parseBotComputerControlResult(value: unknown): BotComputerControlResult | null;
export declare function checkBotComputerStateFrame(value: unknown): value is BotComputerStateFrame;
export declare function parseBotComputerStateFrame(value: unknown): BotComputerStateFrame | null;
