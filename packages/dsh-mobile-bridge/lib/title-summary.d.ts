import type { SessionSummary } from "@dsh-mobile/protocol";
/** Structural subset of the official sessionPersistence API; never takes write ownership. */
export interface SessionSummaryPersistenceLike {
    stat(id: string, options?: {
        signal?: AbortSignal;
    }): Promise<{
        readonly header: unknown;
        readonly revision: string;
        readonly sizeBytes?: number;
    } | undefined>;
    open(id: string, access: "read", options?: {
        signal?: AbortSignal;
    }): Promise<{
        readonly header: unknown;
        read(offset?: number, length?: number, options?: {
            signal?: AbortSignal;
        }): Promise<{
            readonly events: readonly unknown[];
        }>;
        close(): Promise<void>;
    }>;
}
export interface TitleSummaryOptions {
    dataDir: string;
    persistence?: SessionSummaryPersistenceLike;
    log?: (level: string, message: string) => void;
    /** Total wait per enrich call, including metadata checks. Default 200 ms. */
    waitBudgetMs?: number;
    /** Hard upper bound is two, including metadata checks and open handles. */
    concurrency?: number;
    maxQueue?: number;
    maxCacheEntries?: number;
    chunkSize?: number;
    scanTimeoutMs?: number;
    negativeTtlMs?: number;
    fallbackMaxChars?: number;
    /** Injectable clock for short negative-cache expiry tests. */
    now?: () => number;
}
/**
 * Bounded, read-only cold-title recovery for the current list page.
 *
 * Two kinds of work, deliberately separated:
 *
 *  - **validation** — one `stat` confirms that a remembered entry still
 *    describes the stored session. It never touches the log, so it does not
 *    consume a scan slot;
 *  - **scan** — open + read to EOF recovers a title for a session that has none.
 *    At most two scans run at once and the queue is bounded, so a page full of
 *    untitled history can never stall the list.
 *
 * The list stays usable while recovery runs; callers may poll while `pending`
 * is true. A recovered title is published only after the host confirmed the
 * stored revision, so a stale title is never shown.
 */
export declare class TitleSummaryService {
    readonly filePath: string;
    private readonly options;
    private readonly cache;
    private readonly negative;
    private readonly tasks;
    private readonly queue;
    private readonly workers;
    private readonly invalidatedBeforeLoad;
    /** Per-session invalidation counter; an older in-flight result may not publish. */
    private readonly invalidations;
    private readonly loading;
    private writeChain;
    private disposed;
    /** Set once the final flush completed; later writes are refused. */
    private writeClosed;
    private active;
    private readonly concurrency;
    private readonly maxQueue;
    private readonly maxCache;
    private readonly now;
    constructor(options: TitleSummaryOptions);
    enrich(items: readonly SessionSummary[]): Promise<{
        items: SessionSummary[];
        pending: boolean;
    }>;
    invalidate(sessionId: string): void;
    dispose(): Promise<void>;
    private createTask;
    private finish;
    private pump;
    /**
     * Confirm a remembered entry against the host. Returns the entry when it is
     * still current, or `undefined` when the stored session changed and the row
     * has to be scanned again.
     */
    private confirm;
    private run;
    private scan;
    private load;
    private persist;
}
