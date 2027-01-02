export declare const CAP_TERMINAL: "terminal/v1";
export declare const TERMINAL_METHODS: readonly ["terminal/list", "terminal/environment", "terminal/shells", "terminal/create", "terminal/rename", "terminal/close", "terminal/hand-back", "terminal/attach", "terminal/detach", "terminal/input", "terminal/resize"];
export type TerminalMethod = (typeof TERMINAL_METHODS)[number];
export declare const TERMINAL_LIMITS: {
    readonly maxInputBytes: number;
    readonly maxBufferedBytes: number;
    readonly maxSnapshotChunkChars: number;
    readonly maxOutputChunkBytes: number;
    readonly coalesceMs: 20;
    readonly minCols: 2;
    readonly maxCols: 500;
    readonly minRows: 1;
    readonly maxRows: 200;
    readonly maxTitleChars: 120;
    readonly maxTerminalsPerSession: 8;
    readonly maxAttachmentsPerConnection: 4;
};
export type TerminalParty = "user" | "agent";
export type TerminalState = "running" | "exited" | "failed";
export type TerminalSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type TerminalHandBackOutcome = "returned" | "needs-confirmation" | "unavailable";
export type TerminalRefusalReason = "read-only" | "not-running";
export type TerminalCloseReason = "detached" | "exited" | "closed" | "revoked" | "overflow" | "error";
export interface TerminalShellInfo {
    readonly path: string;
    readonly name: string;
    readonly args: readonly string[];
}
export interface TerminalEnvironmentInfo {
    readonly cwd: string;
    readonly maxInputBytes: number;
    readonly maxBufferedBytes: number;
    readonly maxCols: number;
    readonly maxRows: number;
    readonly scrollback: number;
}
export interface TerminalSummary {
    readonly id: string;
    readonly title: string;
    readonly shell: TerminalShellInfo;
    readonly cwd: string;
    readonly cols: number;
    readonly rows: number;
    readonly state: TerminalState;
    readonly exitCode: number | null;
    readonly error?: string;
    readonly origin: TerminalParty;
    readonly control: TerminalParty;
    readonly agentReleased?: boolean;
    readonly sandboxMode?: TerminalSandboxMode;
}
export interface TerminalListArgs {
    sessionId: string;
}
export interface TerminalListValue {
    items: TerminalSummary[];
    environment?: TerminalEnvironmentInfo;
}
export interface TerminalEnvironmentArgs {
    sessionId: string;
}
export type TerminalEnvironmentValue = TerminalEnvironmentInfo;
export interface TerminalShellsArgs {
    sessionId: string;
}
export interface TerminalShellsValue {
    shells: TerminalShellInfo[];
}
export interface TerminalCreateArgs {
    sessionId: string;
    terminalId: string;
    cols: number;
    rows: number;
    shellPath?: string;
}
export interface TerminalCreateValue {
    terminal: TerminalSummary;
}
export interface TerminalRenameArgs {
    sessionId: string;
    terminalId: string;
    title: string;
}
export interface TerminalCloseArgs {
    sessionId: string;
    terminalId: string;
}
export interface TerminalHandBackArgs {
    sessionId: string;
    terminalId: string;
    confirmed: boolean;
}
export interface TerminalHandBackValue {
    outcome: TerminalHandBackOutcome;
}
export interface TerminalAttachArgs {
    sessionId: string;
    terminalId: string;
    retain?: boolean;
}
export interface TerminalAttachValue {
    attachId: string;
    terminal: TerminalSummary;
    writable: boolean;
}
export interface TerminalDetachArgs {
    attachId: string;
}
export interface TerminalInputArgs {
    attachId: string;
    sequence: number;
    data: string;
    typed?: boolean;
}
export interface TerminalInputValue {
    accepted: boolean;
}
export interface TerminalResizeArgs {
    attachId: string;
    sequence: number;
    cols: number;
    rows: number;
}
export interface TerminalResizeValue {
    accepted: boolean;
}
export interface TerminalMethodArgsMap {
    "terminal/list": TerminalListArgs;
    "terminal/environment": TerminalEnvironmentArgs;
    "terminal/shells": TerminalShellsArgs;
    "terminal/create": TerminalCreateArgs;
    "terminal/rename": TerminalRenameArgs;
    "terminal/close": TerminalCloseArgs;
    "terminal/hand-back": TerminalHandBackArgs;
    "terminal/attach": TerminalAttachArgs;
    "terminal/detach": TerminalDetachArgs;
    "terminal/input": TerminalInputArgs;
    "terminal/resize": TerminalResizeArgs;
}
export interface TerminalMethodValueMap {
    "terminal/list": TerminalListValue;
    "terminal/environment": TerminalEnvironmentValue;
    "terminal/shells": TerminalShellsValue;
    "terminal/create": TerminalCreateValue;
    "terminal/rename": Record<string, never>;
    "terminal/close": Record<string, never>;
    "terminal/hand-back": TerminalHandBackValue;
    "terminal/attach": TerminalAttachValue;
    "terminal/detach": Record<string, never>;
    "terminal/input": TerminalInputValue;
    "terminal/resize": TerminalResizeValue;
}
export interface TerminalSnapshotFrame {
    t: "terminal/snapshot";
    attachId: string;
    sequence: number;
    screen: string;
    chunkIndex: number;
    chunkCount: number;
    terminal: TerminalSummary;
    writable: boolean;
}
export interface TerminalOutputFrame {
    t: "terminal/output";
    attachId: string;
    sequence: number;
    data: string;
}
export interface TerminalStateFrame {
    t: "terminal/state";
    attachId: string;
    terminal: TerminalSummary;
    writable: boolean;
}
export interface TerminalAckFrame {
    t: "terminal/ack";
    attachId: string;
    sequence: number;
    refusal?: TerminalRefusalReason;
}
export interface TerminalClosedFrame {
    t: "terminal/closed";
    attachId: string;
    reason: TerminalCloseReason;
    message?: string;
}
export type TerminalEventFrame = TerminalSnapshotFrame | TerminalOutputFrame | TerminalStateFrame | TerminalAckFrame | TerminalClosedFrame;
export declare const TERMINAL_EVENT_TYPES: readonly ["terminal/snapshot", "terminal/output", "terminal/state", "terminal/ack", "terminal/closed"];
export declare function isTerminalMethod(method: string): method is TerminalMethod;
export declare function isTerminalEventType(t: unknown): t is TerminalEventFrame["t"];
export declare function isValidTerminalId(value: unknown): value is string;
export declare function isValidAttachId(value: unknown): value is string;
export declare function parseTerminalListArgs(args: unknown): TerminalListArgs;
export declare function parseTerminalEnvironmentArgs(args: unknown): TerminalEnvironmentArgs;
export declare function parseTerminalShellsArgs(args: unknown): TerminalShellsArgs;
export declare function parseTerminalCreateArgs(args: unknown): TerminalCreateArgs;
export declare function parseTerminalRenameArgs(args: unknown): TerminalRenameArgs;
export declare function parseTerminalCloseArgs(args: unknown): TerminalCloseArgs;
export declare function parseTerminalHandBackArgs(args: unknown): TerminalHandBackArgs;
export declare function parseTerminalAttachArgs(args: unknown): TerminalAttachArgs;
export declare function parseTerminalDetachArgs(args: unknown): TerminalDetachArgs;
export declare function parseTerminalInputArgs(args: unknown): TerminalInputArgs;
export declare function parseTerminalResizeArgs(args: unknown): TerminalResizeArgs;
export declare function parseTerminalShellInfo(value: unknown): TerminalShellInfo;
export declare function parseTerminalEnvironmentValue(value: unknown): TerminalEnvironmentInfo;
export declare function parseTerminalSummary(value: unknown): TerminalSummary;
export declare function parseTerminalListValue(value: unknown): TerminalListValue;
export declare function parseTerminalShellsValue(value: unknown): TerminalShellsValue;
export declare function parseTerminalCreateValue(value: unknown): TerminalCreateValue;
export declare function parseTerminalHandBackValue(value: unknown): TerminalHandBackValue;
export declare function parseTerminalAttachValue(value: unknown): TerminalAttachValue;
export declare function parseTerminalEventFrame(value: unknown): TerminalEventFrame;
/**
 * Split a serialized screen string into safe chunks that never split UTF-16
 * surrogate pairs, staying under {@link TERMINAL_LIMITS.maxSnapshotChunkChars}.
 */
export declare function chunkTerminalScreen(screen: string, maxChars?: number): string[];
