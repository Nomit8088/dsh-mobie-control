/**
 * Shared types, structured error codes, and wire contracts for
 * @dsh-mobile/mac-computer-daemon (M1).
 */
export type ComputerErrorCode = "computer/unavailable" | "computer/permission-missing" | "computer/screen-locked" | "computer/host-busy" | "computer/blocked-app" | "computer/takeover-active" | "computer/model-no-vision" | "computer/invalid-argument" | "computer/exec-denied" | "computer/exec-timeout" | "computer/busy-by-other-bot" | "computer/auth-failed";
export interface BotActionOwner {
    readonly botId: string;
    readonly botName?: string;
}
export declare class ComputerError extends Error {
    readonly code: ComputerErrorCode;
    readonly details?: Record<string, unknown>;
    constructor(code: ComputerErrorCode, message: string, details?: Record<string, unknown>);
    toWire(): {
        code: ComputerErrorCode;
        message: string;
        details?: Record<string, unknown>;
    };
}
export type ControlMode = "idle" | "bot_active" | "human_takeover" | "yielding" | "estop";
export type ContextControlMode = "idle" | "bot_active" | "human_takeover" | "yielding";
export interface AuthEpochTuple {
    readonly account?: number | string;
    readonly node?: number | string;
    readonly registration?: number | string;
    readonly botGrant?: number | string;
}
export type AuthEpochValue = string | number | AuthEpochTuple;
export interface StreamTicketBinding {
    readonly botId?: string;
    readonly accountId: string;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly authEpoch: AuthEpochValue;
    readonly sessionId?: string;
}
export interface IssuedStreamTicket {
    readonly botId?: string;
    readonly sessionId: string;
    readonly ticket: string;
    readonly expiresAt: number;
    readonly accountId: string;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly authEpoch: AuthEpochValue;
}
export interface ActiveStreamSession {
    readonly botId?: string;
    readonly sessionId: string;
    readonly accountId: string;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly authEpoch: AuthEpochValue;
    readonly connectedAt: number;
}
export interface RevokeFilter {
    readonly botId?: string;
    readonly sessionId?: string;
    readonly accountId?: string;
    readonly deviceId?: string;
    readonly registrationId?: string;
    readonly authEpoch?: AuthEpochValue;
    readonly all?: boolean;
    readonly reason?: string;
}
export interface HelperTccState {
    readonly screenCapture: boolean;
    readonly accessibility: boolean;
    readonly postEvent: boolean;
}
export interface HelperDisplayInfo {
    readonly virtualReady: boolean;
    readonly physicalDisplayCount: number;
    readonly primaryDisplayId: number;
    readonly primaryOriginX: number;
    readonly primaryOriginY: number;
    readonly primaryWidth: number;
    readonly primaryHeight: number;
    readonly botDisplayId: number;
    readonly originX: number;
    readonly originY: number;
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly screenLocked: boolean;
}
export interface HelperFrontmostApp {
    readonly bundleId: string;
    readonly name: string;
    readonly pid: number;
}
export interface HelperWindowInfo {
    readonly windowId: number;
    readonly pid: number;
    readonly bundleId: string;
    readonly app: string;
    readonly title: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
export interface HelperStatusSnapshot {
    readonly pid: number;
    readonly bundleId: string;
    readonly screenLocked: boolean;
    readonly tcc: HelperTccState;
    readonly hidIdleSeconds: number;
    readonly humanIdleSeconds: number;
    readonly humanActive: boolean;
    readonly display: HelperDisplayInfo;
    readonly frontmostApp: HelperFrontmostApp | null;
    readonly botDisplayWindows: readonly HelperWindowInfo[];
}
export interface HelperCaptureResult {
    readonly frameSeq: number;
    readonly timestampMs: number;
    readonly width: number;
    readonly height: number;
    readonly mimeType: "image/jpeg";
    readonly byteLength: number;
    readonly jpegBase64: string;
}
export interface BinaryVideoFrame {
    readonly seq: number;
    readonly timestampMs: number;
    readonly width: number;
    readonly height: number;
    readonly jpeg: Buffer;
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
    readonly tcc: HelperTccState;
    readonly frontmostApp: string | null;
    readonly botDisplayWindows: readonly {
        readonly app: string;
        readonly title: string;
    }[];
    readonly installedApps: readonly string[];
    readonly availableClis: readonly string[];
}
export interface BotComputerContext {
    readonly enabled: true;
    readonly daemonOnline: boolean;
    readonly displayReady: boolean;
    readonly screenLocked: boolean;
    readonly tccReady: boolean;
    readonly execEnabled: boolean;
    readonly controlMode: ContextControlMode;
    readonly display: {
        readonly width: number;
        readonly height: number;
    };
    readonly activeOwnerBotId?: string;
    readonly activeOwnerBotName?: string;
}
export interface MouseActionParams {
    readonly action: "click" | "double_click" | "right_click" | "move" | "drag" | "scroll";
    readonly x: number;
    readonly y: number;
    readonly toX?: number;
    readonly toY?: number;
    readonly button?: "left" | "right" | "middle";
    readonly deltaX?: number;
    readonly deltaY?: number;
    readonly restoreCursor?: boolean;
    readonly captureAfter?: boolean;
}
export interface KeyboardActionParams {
    readonly action: "type" | "hotkey" | "key_press" | "key_down" | "key_up";
    readonly text?: string;
    readonly mode?: "auto" | "unicode" | "clipboard";
    readonly key?: string;
    readonly modifiers?: readonly string[];
    readonly captureAfter?: boolean;
}
export interface AppActionParams {
    readonly action: "open" | "focus" | "wait";
    readonly appName?: string;
    readonly bundleId?: string;
    readonly url?: string;
    readonly moveToBotDisplay?: boolean;
    readonly waitMs?: number;
    readonly captureAfter?: boolean;
}
export interface ExecRequest {
    readonly bin?: string;
    readonly args?: readonly string[];
    readonly command?: string;
    readonly cwd?: string;
    readonly timeoutMs?: number;
}
export interface ExecResult {
    readonly ok: boolean;
    readonly exitCode: number | null;
    readonly signal: string | null;
    readonly timedOut: boolean;
    readonly aborted: boolean;
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
    readonly durationMs: number;
    readonly effectiveTimeoutMs: number;
}
export interface StreamOpenResult {
    readonly sessionId: string;
    readonly ticket: string;
    readonly expiresAt: number;
    readonly tailnetUrl: string;
    readonly spkiFingerprint: string;
    readonly tlsSpkiSha256B64: string;
    readonly iroh?: {
        readonly endpointId: string;
        readonly relayUrl?: string;
        readonly directAddrs?: readonly string[];
    };
    readonly display: {
        readonly width: number;
        readonly height: number;
    };
    readonly controlMode: ControlMode;
}
export interface BlockedAppRule {
    readonly bundleIdPrefix: string;
    readonly titlePatterns?: readonly RegExp[];
    readonly reason: string;
}
export interface TlsMaterial {
    readonly certPem: string;
    readonly keyPem: string;
    readonly spkiFingerprint: string;
    readonly tlsSpkiSha256B64: string;
    readonly createdAt: number;
    readonly hostName: string;
    readonly sanIps: readonly string[];
}
