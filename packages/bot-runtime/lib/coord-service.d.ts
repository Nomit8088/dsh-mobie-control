import { type BotCoordMethod } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession, BotAdmissionController } from "./admission.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotDshDispatch } from "./dsh-dispatch.ts";
import type { BotSendTurnInput } from "./engine/types.ts";
import type { BotNotificationPublisher } from "./notifications.ts";
import type { CoordScope, CoordView } from "./coord-ledger.ts";
interface Peer {
    session: BotAuthenticatedSession | null;
    closed: boolean;
    closedSignal: AbortController;
    coordWatch?: string;
    coordThread?: string;
}
export declare class CoordService {
    private readonly ledger;
    private readonly admission;
    private readonly dsh;
    private readonly now;
    private readonly readText;
    private readonly publisher;
    onArchived?: (owner: Pick<CoordScope, "accountId" | "botId" | "nodeId">, topicThreadId: string) => void;
    private readonly source;
    private readonly checking;
    private readonly executing;
    private readonly stop;
    private draining;
    get hasActiveWork(): boolean;
    private nextCheck;
    constructor(ledger: BotLedger, admission: BotAdmissionController, dsh: BotDshDispatch, now: () => number, readText: (s: BotAuthenticatedSession, thread: string, id: string) => string | null, publisher: () => BotNotificationPublisher | undefined);
    withSource<T>(conn: Peer, session: BotAuthenticatedSession, run: () => T, turnId?: string, text?: string): T;
    private topicsEnabled;
    private longTerm;
    private scope;
    private binding;
    private allowed;
    private goalPolicy;
    private visible;
    view(s: BotAuthenticatedSession, thread: string): CoordView;
    private topicView;
    listTopics(s: BotAuthenticatedSession, includeArchived?: boolean): import("@dsh-mobile/protocol").BotThreadSummary[];
    updateTopic(s: BotAuthenticatedSession, threadId: string, patch: {
        pinned?: boolean;
        archived?: boolean;
    }): import("@dsh-mobile/protocol").BotThreadSummary;
    deleteTopic(s: BotAuthenticatedSession, threadId: string): void;
    private valid;
    hooks(conn: Peer, session: BotAuthenticatedSession, thread: string, turnId: string, check: () => void, text?: string): Pick<BotSendTurnInput, "coordStatus" | "detachDispatch" | "trackDispatch">;
    private decide;
    rpc(conn: Peer, session: BotAuthenticatedSession, method: BotCoordMethod, raw: unknown): Promise<import("@dsh-mobile/protocol").BotCoordTopic | {
        goalId: string;
        events: import("@dsh-mobile/protocol").BotCoordEvent[];
        nextSeq: number;
        hasMore: boolean;
        resetRequired: boolean;
    } | {
        items: import("@dsh-mobile/protocol").BotDispatchPending[];
        nextCursor?: string;
    } | {
        goals: import("@dsh-mobile/protocol").BotCoordGoal[];
        nextCursor?: string;
        syncedAt: number;
    } | {
        confirmId: string;
        revision: number;
        state: import("@dsh-mobile/protocol").BotDispatchState;
    } | {
        goal: import("@dsh-mobile/protocol").BotCoordGoal;
        items: import("@dsh-mobile/protocol").BotCoordItem[];
        lastSeq: number;
        syncedAt: number;
    } | {
        enabled: boolean;
    } | {
        goalId: string;
        revision: number;
        items: import("@dsh-mobile/protocol").BotCoordPlanItem[];
        summary: import("@dsh-mobile/protocol").BotCoordPlanSummary;
        syncedAt: number;
    } | {
        goalId: string;
        revision: number;
        held: boolean;
    } | {
        goalId: string;
        itemId: string;
        revision: number;
        state: "cancelled" | "already-finished" | "unknown";
    }>;
    private observe;
    private archiveDue;
    tick(peers: Iterable<Peer>): void;
    private drain;
    close(): Promise<void>;
}
export {};
