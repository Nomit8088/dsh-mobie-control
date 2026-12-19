import { type BotCoordMethod } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession, BotAdmissionController } from "./admission.ts";
import type { BotLedger } from "./ledger.ts";
import type { BotDshDispatch } from "./dsh-dispatch.ts";
import type { BotSendTurnInput } from "./engine/types.ts";
import type { BotNotificationPublisher } from "./notifications.ts";
import type { CoordView } from "./coord-ledger.ts";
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
    private readonly checking;
    private readonly executing;
    private readonly stop;
    private draining;
    private nextCheck;
    constructor(ledger: BotLedger, admission: BotAdmissionController, dsh: BotDshDispatch, now: () => number, readText: (s: BotAuthenticatedSession, thread: string, id: string) => string | null, publisher: () => BotNotificationPublisher | undefined);
    private scope;
    private binding;
    private allowed;
    view(s: BotAuthenticatedSession, thread: string): CoordView;
    private valid;
    hooks(conn: Peer, session: BotAuthenticatedSession, thread: string, turnId: string, check: () => void): Pick<BotSendTurnInput, "coordStatus" | "detachDispatch" | "trackDispatch">;
    private decide;
    rpc(conn: Peer, session: BotAuthenticatedSession, method: BotCoordMethod, raw: unknown): Promise<{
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
    }>;
    private observe;
    tick(peers: Iterable<Peer>): void;
    private drain;
    close(): Promise<void>;
}
export {};
