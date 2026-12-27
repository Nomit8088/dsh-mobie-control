/**
 * Session list projection, container ordering, summary mapping, and search cursor helpers
 * extracted from sessions.ts to keep SessionService focused on orchestration and streams.
 */
import { BridgeError, type SessionSummary } from "@dsh-mobile/protocol";
export declare const RAW_LIST_TTL_MS = 30000;
export declare const MAX_RAW_LIST_CACHE_ROWS = 20000;
export declare const LIST_SNAPSHOT_TTL_MS = 60000;
export declare const MAX_LIST_SNAPSHOTS = 32;
export declare function asDetails(value: unknown): Record<string, unknown> | undefined;
export declare function mapUpstreamError(error: unknown): BridgeError;
export declare function mapCreateError(error: unknown): BridgeError;
export declare function hostCreationErrorSessionId(error: unknown): string | null;
export declare function scopedCreationError(error: unknown, mapped: BridgeError): BridgeError;
export declare function boundSummary(item: SessionSummary): SessionSummary;
export declare function mapSessionSummary(row: Record<string, unknown>, workspaceId?: string): SessionSummary;
export declare const UNGROUPED_CONTAINER_KEY = "__ungrouped__";
export interface ManualOrderStore {
    get(key: string): readonly string[] | undefined;
    set(key: string, sessionIds: readonly string[], authorize?: () => void): Promise<void>;
}
export declare function containerKeyFor(workspaceId: string | undefined): string;
export declare function effectiveContainerOrder(members: readonly string[], saved: readonly string[] | undefined): string[];
export declare function reorderContainer(members: readonly string[], sessionId: string, beforeSessionId: string | undefined): string[];
export declare function projectSessionOrder(items: readonly SessionSummary[], pinnedSessionIds: readonly string[] | undefined, savedOrders?: Record<string, readonly string[]> | undefined): SessionSummary[];
export interface ListSnapshot {
    key: string;
    scopeKey?: string;
    connectionId?: string;
    signature: string;
    epoch: number;
    expiresAt: number;
    items: SessionSummary[];
    cursors: Map<string, number>;
}
export declare class SessionSearchCursorError extends BridgeError {
    readonly retryable = true;
    constructor();
}
export declare class SessionListCursorError extends BridgeError {
    readonly retryable = true;
    constructor();
}
