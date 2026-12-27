import { type BotAuthEpoch, type BotComputerContext, type BotComputerControlAction, type BotComputerControlResult, type BotComputerStateFrame, type BotComputerStateMode, type BotComputerStatusResult, type BotComputerStreamCloseResult, type BotComputerStreamOpenResult, type MacBrowserAction, type MacHostProfile } from "@dsh-mobile/protocol";
import { type ResolvedBotComputerConfig } from "./config.ts";
import type { BotLedger } from "./ledger.ts";
export declare const COMPUTER_INTERNAL_BRIDGE_PATH: "/internal/computer/v1";
export interface ComputerObservePayload {
    readonly ok: true;
    readonly frameSeq: number;
    readonly timestampMs: number;
    readonly width: number;
    readonly height: number;
    readonly mimeType: "image/jpeg";
    readonly byteLength: number;
    readonly jpegBase64: string;
    readonly frontmostApp: string | null;
    readonly botDisplayWindows: readonly {
        readonly app: string;
        readonly title: string;
        readonly x?: number;
        readonly y?: number;
        readonly width?: number;
        readonly height?: number;
    }[];
}
export interface ComputerMouseParams {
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
    readonly botId?: string;
    readonly botName?: string;
}
export interface ComputerKeyboardParams {
    readonly action: "type" | "hotkey" | "key_press" | "key_down" | "key_up";
    readonly text?: string;
    readonly mode?: "auto" | "unicode" | "clipboard";
    readonly key?: string;
    readonly modifiers?: readonly string[];
    readonly captureAfter?: boolean;
    readonly botId?: string;
    readonly botName?: string;
}
export interface ComputerAppParams {
    readonly action: "open" | "focus" | "wait";
    readonly appName?: string;
    readonly bundleId?: string;
    readonly url?: string;
    readonly moveToBotDisplay?: boolean;
    readonly waitMs?: number;
    readonly captureAfter?: boolean;
    readonly botId?: string;
    readonly botName?: string;
}
export interface ComputerExecParams {
    readonly bin?: string;
    readonly args?: readonly string[];
    readonly command?: string;
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly actor?: string;
}
export interface ComputerExecResult {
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
export interface TrackedComputerStreamSession {
    readonly sessionId: string;
    readonly accountId: string;
    readonly botId: string;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly loginSessionId: string;
    readonly authEpoch: BotAuthEpoch;
    readonly expiresAt: number;
}
export interface ComputerBridgeServerOptions {
    readonly canStartWork?: () => boolean;
    readonly config: ResolvedBotComputerConfig;
    readonly ledger?: BotLedger;
    readonly nodeId?: string;
    readonly now?: () => number;
    readonly rpcTimeoutMs?: number;
}
export declare class ComputerBridgeServer {
    #private;
    constructor(options: ComputerBridgeServerOptions);
    get ownerAccountId(): string;
    get execEnabled(): boolean;
    get host(): string;
    get port(): number;
    get url(): string;
    get isListening(): boolean;
    get browserReady(): boolean;
    get browserGeneration(): number;
    get isDaemonOnline(): boolean;
    get daemonId(): string | null;
    get hostName(): string | null;
    get controlMode(): BotComputerStateMode;
    get hasComputerActivity(): boolean;
    getContext(): BotComputerContext;
    getStateFrame(reason?: string): BotComputerStateFrame;
    onStateChange(listener: (frame: BotComputerStateFrame) => void): () => void;
    getTrackedSessions(): readonly TrackedComputerStreamSession[];
    listen(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    close(): Promise<void>;
    private handleUpgrade;
    private attachDaemon;
    private handleDaemonMessage;
    private reconcileStreams;
    private applyIncomingState;
    private emitStateChange;
    private sendJson;
    private rejectAllPendingRpcs;
    private audit;
    /**
     * Forwards an RPC request to the connected Mac mini host daemon over the loopback reverse bridge.
     */
    callRpc<T = unknown>(method: string, params?: Record<string, unknown>, options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<T>;
    getStatus(signal?: AbortSignal): Promise<BotComputerStatusResult>;
    getProfile(signal?: AbortSignal): Promise<MacHostProfile>;
    observe(params?: {
        readonly quality?: number;
        readonly botId?: string;
        readonly botName?: string;
    }, signal?: AbortSignal): Promise<ComputerObservePayload>;
    mouse(params: ComputerMouseParams, signal?: AbortSignal): Promise<{
        readonly raw: Record<string, unknown>;
        readonly observe: ComputerObservePayload | null;
    }>;
    keyboard(params: ComputerKeyboardParams, signal?: AbortSignal): Promise<{
        readonly raw: Record<string, unknown>;
        readonly observe: ComputerObservePayload | null;
    }>;
    browser(params: {
        accountId: string;
        botId: string;
        botName?: string;
        threadId: string;
        input: MacBrowserAction;
    }, signal: AbortSignal): Promise<{
        result: Record<string, unknown>;
        observe: ComputerObservePayload | null;
    }>;
    app(params: ComputerAppParams, signal?: AbortSignal): Promise<{
        readonly raw: Record<string, unknown>;
        readonly observe: ComputerObservePayload | null;
    }>;
    exec(params: ComputerExecParams, signal?: AbortSignal): Promise<ComputerExecResult>;
    /**
     * Requests a 30s single-use Tailnet stream ticket from M1 daemon.
     * Explicitly maps M1's `spkiFingerprint` (43-char base64url) into protocol `tlsSpkiSha256B64`
     * and validates strictly via `parseBotComputerStreamOpenResult`.
     */
    openStream(binding: {
        readonly accountId: string;
        readonly botId: string;
        readonly deviceId: string;
        readonly registrationId: string;
        readonly loginSessionId: string;
        readonly authEpoch: BotAuthEpoch;
    }, signal?: AbortSignal): Promise<BotComputerStreamOpenResult>;
    closeStream(sessionId: string, accountId: string, signal?: AbortSignal): Promise<BotComputerStreamCloseResult>;
    control(action: BotComputerControlAction, actor: string, signal?: AbortSignal): Promise<{
        readonly result: BotComputerControlResult;
        readonly observe: ComputerObservePayload | null;
    }>;
    private markRevoked;
    revokeSubject(subject: Pick<TrackedComputerStreamSession, "accountId" | "botId" | "deviceId" | "registrationId" | "authEpoch">, reason: string): void;
    pushAuthEpoch(params: {
        readonly authEpoch: BotAuthEpoch;
        readonly accountId?: string;
        readonly reason?: string;
    }): boolean;
    pushRevoke(params: {
        readonly botId?: string;
        readonly sessionId?: string;
        readonly accountId?: string;
        readonly deviceId?: string;
        readonly registrationId?: string;
        readonly authEpoch?: BotAuthEpoch;
        readonly currentAuthEpoch?: BotAuthEpoch;
        readonly all?: boolean;
        readonly reason?: string;
    }): boolean;
    revokeLoginSession(loginSessionId: string, accountId: string, reason?: string): number;
    revokeRegistration(accountId: string, registrationId: string, reason?: string): boolean;
    revokeForBot(botId: string, accountId: string, reason?: string): number;
    revokeAllForAccount(accountId: string, reason?: string): boolean;
}
