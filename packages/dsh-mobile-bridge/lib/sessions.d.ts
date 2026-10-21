/**
 * DSH session adapter: maps mobile/v1 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/protocol.md §5–§6).
 */
import { BridgeError, type OutboundFrame, type RawSessionEvent, type ResFrame, type SessionRecord, type SessionSnapshot, type SessionSummary, type ImageMediaType } from "@dsh-mobile/protocol";
export interface MobileSink {
    readonly id: string;
    send(frame: OutboundFrame): boolean;
}
/**
 * One already-resolved prompt content part (protocol §5.10.4). These are the
 * exact shapes handed to `sessionController.prompt`: the bridge resolves
 * `attachmentId` references into DSH image base64 / file receipts first, so the
 * DSH API never sees bridge-internal ids.
 */
export type DsPromptContentPart = {
    type: "text";
    text: string;
} | {
    type: "image";
    mediaType: ImageMediaType;
    data: string;
    name?: string;
} | {
    type: "file";
    receiptId: string;
};
export interface SessionControllerLike {
    list(request: unknown, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
    }>;
    search(request: {
        query: string;
    }, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
        hasMore: boolean;
    }>;
    create(request: Record<string, unknown>): Promise<{
        sessionId: string;
        agentPreset?: string;
    }>;
    rename(request: {
        sessionId: string;
        title: string;
    }): Promise<{
        title: string;
        seq: number;
    }>;
    fork(request: {
        sessionId: string;
        atSeq?: number;
        allowMigration?: boolean;
    }): Promise<{
        sessionId: string;
    }>;
    prompt(request: Record<string, unknown>, signal: AbortSignal): Promise<{
        accepted: true;
    }>;
    cancel(request: {
        sessionId: string;
    }): {
        accepted: true;
    };
    page(request: Record<string, unknown>, signal: AbortSignal): Promise<{
        records: readonly SessionRecord[];
        hasMore: boolean;
    }>;
    follow(request: Record<string, unknown>, signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
    projections(request: {
        sessionId: string;
    }, signal: AbortSignal): Promise<unknown>;
    resolveAgent(sessionId: string): Promise<{
        agent: unknown;
    } | {
        error: {
            code?: string;
            message?: string;
        };
    }>;
}
export interface SessionServiceOptions {
    maxMessages?: number;
    requestTimeoutMs?: number;
    onSessionEvent?: (sessionId: string, event: RawSessionEvent) => void;
    /**
     * Session → Workspace ownership (protocol §5.8). Absent when the host composes
     * no workspace controller; the summary then simply carries no `workspaceId`.
     */
    workspaceOwnership?: () => Map<string, string>;
    /**
     * Archived session ids hidden from the phone (protocol §5.8.2). Read-side only:
     * v1 exposes no archive verb.
     */
    archivedSessionIds?: () => readonly string[];
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`). The subscribe
     * snapshot is fitted under this budget so an oversized session degrades into a
     * shorter window instead of a `4006` connection abort. Defaults to
     * {@link DEFAULT_LIMITS}.
     */
    maxFrameBytes?: number;
    /** Bridge logger, so a trimmed snapshot is visible in the admin debug log. */
    log?: (level: string, message: string) => void;
}
export declare function mapUpstreamError(error: unknown): BridgeError;
/**
 * Create-specific mapping: the Workspace verbs a create can fail through must
 * stay distinguishable on the phone (protocol §5.9.3), because each one needs a
 * different user action — refresh workspaces, fix host config, or nothing.
 */
export declare function mapCreateError(error: unknown): BridgeError;
/**
 * Map one host SessionSummary row to the mobile/v1 projection. Only the title
 * is kept from the official projection block: the full projection hints make a
 * 70-session list exceed the 1 MiB bridge->mobile frame budget.
 */
export declare function mapSessionSummary(row: Record<string, unknown>, workspaceId?: string): SessionSummary;
/** Recursively cap long string leaves so one event frame stays under the wire limit. */
export declare function truncateEventLeaves(event: RawSessionEvent, maxString?: number): {
    event: RawSessionEvent;
    truncated: boolean;
};
/**
 * Default payload-free hash material for `session/send` idempotency. Attachment
 * image parts are reduced to metadata: hashing a 20 MiB base64 string on every
 * retry would burn CPU and is unnecessary — the same attachment always yields
 * the same media type/name/length.
 */
export declare function promptHashMaterial(content: readonly DsPromptContentPart[]): unknown;
/**
 * Shrink a subscribe snapshot until its `res` frame fits `budget` bytes.
 *
 * The window DSH hands back is budgeted in *messages* (`maxMessages`), but one
 * message drags along every `turn/start`, `step/*`, `tool/call`, `tool/result`
 * and `request/header` event of its turn, so a 50-message window routinely
 * reaches several megabytes. A frame over `maxFrameBytes` is not deliverable at
 * all — the transport aborts the whole connection (`4006`) — so the bridge must
 * degrade the *window* instead of shipping an unsendable frame.
 *
 * Degradation order, most to least valuable:
 *
 *  1. clip long leaves (§6.2) — every record survives, only oversized leaves
 *     lose their tail, and each clipped record reports `truncated`/`originalBytes`;
 *  2. drop the OLDEST records wholesale and set `hasMore: true`, which is the
 *     signal the phone already uses to page backwards through `session/history`.
 *     Recent fidelity beats window depth: a deep window of gutted messages is
 *     worse than a short window of intact ones;
 *  3. only if the newest record alone still does not fit, clip its leaves hard;
 *  4. if even a structure-only record cannot fit, return an empty window with
 *     `hasMore: true` rather than a frame that would kill the connection.
 *
 * `cursor` is never touched: the tail must stay contiguous from `cursor+1`, and
 * the erased prefix is recoverable by paging. Structural fields (`type`, `seq`,
 * `time`, `surfaceOp`, `sourceEventSeqs`) are preserved per §6.2.
 */
export declare function fitSnapshotToBudget(subId: string, snapshot: SessionSnapshot, budget: number, log?: (level: string, message: string) => void): SessionSnapshot;
/**
 * Fit a `session/history` page under the frame budget.
 *
 * Paging walks backwards from `beforeSeq`, so the records the caller cares about
 * are the OLDEST in the page — the opposite of a snapshot, whose tail is
 * authoritative. When the page is too big, drop from the NEW end and report
 * `hasMore` so the phone keeps moving backwards instead of stalling.
 */
export declare function fitPageToBudget(records: SessionRecord[], budget: number): SessionRecord[];
export declare class SessionService {
    private readonly controller;
    private readonly options;
    private readonly subscriptions;
    private subscriptionCounter;
    private readonly inFlightPrompts;
    private readonly recentPrompts;
    /** Bridge-owned follow streams used only for settlement evidence (§7.5). */
    private readonly internalWatches;
    constructor(controller: SessionControllerLike, options?: SessionServiceOptions);
    private get maxMessages();
    private get timeoutMs();
    /**
     * Byte budget for the `session/subscribe` res frame. Defaults to the protocol
     * default (1 MiB) and is deliberately a little under `maxFrameBytes` so the
     * envelope/id overhead can never push a fitted snapshot back over the limit.
     */
    private get snapshotBudgetBytes();
    /** Sessions hidden from the phone: archived plus subagent children (protocol §5.8.2). */
    private isVisible;
    private mapVisible;
    list(): Promise<{
        items: SessionSummary[];
    }>;
    /** Visible sessions only — the source for `workspace/list` counts (§5.8.1). */
    listVisible(): Promise<SessionSummary[]>;
    search(args: {
        query: string;
    }): Promise<{
        items: SessionSummary[];
        hasMore: boolean;
    }>;
    create(args: {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
    }): Promise<{
        sessionId: string;
        agentPreset?: string;
        workspaceId?: string;
    }>;
    rename(args: {
        sessionId: string;
        title: string;
    }): Promise<{
        title: string;
        seq: number;
    }>;
    fork(args: {
        sessionId: string;
        atSeq?: number;
        allowMigration?: boolean;
    }): Promise<{
        sessionId: string;
    }>;
    page(args: {
        sessionId: string;
        throughSeq: number;
        beforeSeq?: number;
        maxMessages?: number;
        turnWindow?: unknown;
    }): Promise<{
        records: SessionRecord[];
        hasMore: boolean;
    }>;
    projections(args: {
        sessionId: string;
    }): Promise<unknown>;
    /** Prompt with bridge-side in-flight coalescing keyed by (sessionId, requestId). */
    prompt(args: {
        sessionId: string;
        requestId: string;
        mode: "queue" | "steer";
        content: readonly DsPromptContentPart[];
        /**
         * Stable, payload-free material for the idempotency hash (protocol §5.10.4).
         * The bridge passes the raw `SendContentPart[]` (attachment ids, not base64),
         * so a retry with the same requestId always hashes identically.
         */
        contentHashMaterial?: unknown;
        clientTimeZone?: string;
    }): Promise<{
        accepted: true;
        duplicate?: boolean;
    }>;
    cancel(args: {
        sessionId: string;
    }): Promise<{
        accepted: true;
    }>;
    resolveAgent(sessionId: string): Promise<unknown>;
    /** Open a follow stream; resolves with the opening snapshot and then pumps frames. */
    subscribe(conn: MobileSink, args: {
        sessionId: string;
        assistantStream?: boolean;
        maxMessages?: number;
        turnWindow?: unknown;
    }): Promise<{
        subId: string;
        snapshot: SessionSnapshot;
    }>;
    private pump;
    private sendSubEnd;
    /**
     * Build one live `event` frame under the same byte budget the transport
     * enforces. A single durable event can exceed the whole limit on its own
     * (a large tool result, a big `request/header`); sending it unclipped would
     * abort the connection, so the leaves are tightened until it fits.
     */
    private fitEventFrame;
    unsubscribe(connId: string, subId: string): Record<string, never>;
    /**
     * Forward one session's durable events to the bridge itself, with no phone
     * subscriber attached. Settlement evidence (`approval/decided`, `tool/result`,
     * user-question replies) lives in the session log, so a desktop-side answer is
     * only observable when somebody is following that session (protocol §7.5).
     *
     * Idempotent and self-limiting: at most `MAX_INTERNAL_WATCHES` sessions are
     * followed, each for `INTERNAL_WATCH_TTL_MS`, and the sink drops every frame
     * after feeding `onSessionEvent`.
     */
    watchInternal(sessionId: string): Promise<void>;
    private stopInternalWatch;
    /** Drop expired internal watches (called by the bridge maintenance timer). */
    maintainInternalWatches(): void;
    closeConnection(connId: string): void;
    /** Current open subscription ids (diagnostics/tests). */
    activeSubscriptionIds(): string[];
}
export type { ResFrame };
