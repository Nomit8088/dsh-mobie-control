import type { WorkSource } from "./work-read.ts";
import type { WorkRecord } from "./work-evidence.ts";
import type { WorkNoticeHint } from "./work-notice.ts";
import { type BotCoordMethod } from "@dsh-mobile/protocol";
import type { DispatchConfigService } from "./dispatch-config-service.ts";
import type { BotAuthenticatedSession, BotAdmissionController } from "./admission.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotDshDispatch } from "./dsh-dispatch.ts";
import type { BotEngine, BotSendTurnInput } from "./engine/types.ts";
import type { BotNotificationPublisher } from "./notifications.ts";
import type { CoordRow, CoordScope, CoordView } from "./coord-ledger.ts";
interface Peer {
    session: BotAuthenticatedSession | null;
    closed: boolean;
    closedSignal: AbortController;
    coordWatch?: string;
    coordThread?: string;
    followWatch?: {
        since: number;
    };
}
export declare class CoordService {
    private readonly ledger;
    private readonly admission;
    private readonly dsh;
    private readonly now;
    private readonly readText;
    private readonly publisher;
    private readonly readOrigin?;
    onFollowChanged?: (session: BotAuthenticatedSession, revision: number, thread?: string, sender?: Peer) => void;
    followTasks?: DispatchConfigService["tasksForFollow"];
    onArchived?: (owner: Pick<CoordScope, "accountId" | "botId" | "nodeId">, topicThreadId: string) => void;
    private readonly source;
    private readonly checking;
    private readonly executing;
    private readonly following;
    private readonly stop;
    private draining;
    get hasActiveWork(): boolean;
    private nextCheck;
    constructor(ledger: BotLedger, admission: BotAdmissionController, dsh: BotDshDispatch, now: () => number, readText: (s: BotAuthenticatedSession, thread: string, id: string) => string | null, publisher: () => BotNotificationPublisher | undefined, readOrigin?: BotEngine['readDispatchOriginMessage']);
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
    /** Read the authorized projection directly. rpc/get may settle and notify. */
    workSource(s: BotAuthenticatedSession, includesDispatch?: boolean): WorkSource;
    listTopics(s: BotAuthenticatedSession, includeArchived?: boolean): import("@dsh-mobile/protocol").BotThreadSummary[];
    updateTopic(s: BotAuthenticatedSession, threadId: string, patch: {
        pinned?: boolean;
        archived?: boolean;
    }): import("@dsh-mobile/protocol").BotThreadSummary;
    deleteTopic(s: BotAuthenticatedSession, threadId: string): void;
    private valid;
    private checkFollowSwitch;
    private follows;
    /** Local, authenticated event adapter. A hint cannot address a different thread or supply an outcome. */
    workEvent(conn: Peer, s: BotAuthenticatedSession, hint: WorkNoticeHint, latest: (row: CoordRow) => WorkRecord | undefined): Promise<void>;
    hooks(conn: Peer, session: BotAuthenticatedSession, thread: string, turnId: string, check: () => void, text?: string): Pick<BotSendTurnInput, "coordStatus" | "workFollow" | "verifyDelivery" | "detachDispatch" | "trackDispatch">;
    private decide;
    rpc(conn: Peer, session: BotAuthenticatedSession, method: BotCoordMethod, raw: unknown): Promise<import("@dsh-mobile/protocol").BotCoordTopic | import("@dsh-mobile/protocol").BotFollowSnapshot | {
        goalId: string;
        events: import("@dsh-mobile/protocol").BotCoordEvent[];
        nextSeq: number;
        hasMore: boolean;
        resetRequired: boolean;
    } | {
        goals: import("@dsh-mobile/protocol").BotCoordGoal[];
        nextCursor?: string;
        syncedAt: number;
    } | {
        items: import("@dsh-mobile/protocol").BotDispatchPending[];
        nextCursor?: string;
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
