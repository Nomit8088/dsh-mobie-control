/**
 * DSH session adapter: maps mobile/v1 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/protocol.md §5–§6).
 */
import { BridgeError, type OutboundFrame, type RawSessionEvent, type ResFrame, type SessionRecord, type SessionSnapshot, type SessionSummary } from "@dsh-mobile/protocol";
export interface MobileSink {
    readonly id: string;
    send(frame: OutboundFrame): boolean;
}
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
        content: Array<{
            type: "text";
            text: string;
        }>;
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
