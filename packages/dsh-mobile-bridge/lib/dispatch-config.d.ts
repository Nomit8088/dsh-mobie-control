import { type DispatchActualCall, type DispatchCatalog, type DispatchModelChoice, type DshConfigInspectFile, type DshConfigInspectReply, type DshConfigOpenReply, type DshConfigSendReply, type DshDispatchChangedEvent, type DshDispatchUnwatchReply, type DshDispatchWatchReply, type PlatformSigned } from "@dsh-mobile/protocol";
import type { BotDshRequestScope } from "./bot-dsh-transport.ts";
import type { SessionControllerLike, SessionService } from "./sessions.ts";
import type { TaskAgentLike, TaskSessionLike, CordisSessionEventLike } from "./task-cordis-host.ts";
import { traceTaskInput } from "./task-host-trace.ts";
import type { WorkspaceService } from "./workspaces.ts";
export interface DispatchConfigDeps {
    ctx: {
        get(name: string): unknown;
    };
    sessions: SessionService;
    controller: SessionControllerLike;
    workspaces: WorkspaceService;
    agent(id: string): TaskAgentLike | undefined;
    pending(id: string): boolean;
    jobs?(id?: string): readonly Record<string, unknown>[] | undefined;
    flush?(session: TaskSessionLike): Promise<boolean | void> | undefined;
    approval?(session: TaskSessionLike): boolean;
    readPersonalCursor?(scope: BotDshRequestScope, sessionId: string): Promise<string | undefined>;
    authorize(): void;
    now?: () => number;
    /** Internal test hook for crash injection between durable phase writes. */
    onPhaseWrite?: (phase: string, dispatchId: string) => void;
}
export declare function configOwnerKey(scope: BotDshRequestScope, lease: PlatformSigned<"bot-dsh-config-lease">): string;
export declare function dispatchOwnerDigest(accountId: string, nodeId: string, botId: string, hostId: string, route: "ordinary" | "personal", grantEpoch: number): string;
export declare function personalConfigOwnerKey(accountId: string, nodeId: string, botId: string, hostId: string, grantEpoch: number): string;
export declare function configRpcId(owner: string, route: "ordinary" | "personal", sendRequestId: string): string;
export declare function configRunId(rpcId: string, messageId: string, insertSeq: number): string;
/**
 * Inspect continuous session events for actual `request/header` → `assistant/attempt` / `assistant/message`
 * evidence tied strictly to `rpcId`. Never infers match from a lone header or broken history.
 */
export declare function collectActualCallsEvidence(events: readonly CordisSessionEventLike[], rpcId: string, textDigest: string, inherited: number, firstSeq: number, requested: DispatchModelChoice, route: "ordinary" | "personal"): {
    trace: ReturnType<typeof traceTaskInput>;
    actual: DispatchActualCall[];
    verification: "pending" | "matched" | "mismatch" | "unknown";
    runId?: string;
    executionEnded: boolean;
    turnOutcome?: "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
    files: DshConfigInspectFile[];
    reasonCode?: string;
};
export declare class DispatchConfigService {
    private readonly db;
    private readonly locks;
    private readonly nowFn;
    constructor(dataDir: string, now?: () => number);
    close(): void;
    private withLock;
    private getIntent;
    private getAnyIntent;
    /**
     * Read-only lookup used by PersonalHost.observe() to correlate a CET-055 personal
     * dispatch's `sendRequestId` with the exact `rpc_id` and `text_digest` written to `dispatch_config_intents`.
     */
    lookupPersonalIntent(owner: string, sessionId: string, sendRequestId: string, environmentIdentity: string): {
        rpcId: string;
        digest: string;
    } | undefined;
    /** Verify that an authenticated config scope owns the exact dispatch/session requested for watch. */
    verifyWatchTarget(owner: string, dispatchId: string, attemptId: string, sendRequestId: string, sessionId: string, deps: DispatchConfigDeps): boolean;
    private optionalService;
    private workspaceIdentity;
    private verifySession;
    private loadFullCatalog;
    private readColdOrLiveSelection;
    private assertConfigLease;
    catalog(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DispatchCatalog>;
    private validateChoiceOnHost;
    open(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigOpenReply>;
    send(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigSendReply>;
    inspect(scope: BotDshRequestScope, rawArgs: unknown, deps: DispatchConfigDeps): Promise<DshConfigInspectReply>;
}
/**
 * In-memory, lease-scoped watcher registry bridging live `session/event` and
 * `PendingService` transitions into zero-content `dispatch/changed` hint frames.
 * Never wakes cold sessions; Bot Runtime always follows a hint with authoritative `dispatch/inspect`.
 */
export declare class DispatchWatchRegistry {
    private readonly watchers;
    private readonly bySession;
    private readonly byConnection;
    private readonly sendEvent;
    private readonly nowFn;
    private syntheticSeq;
    constructor(sendEvent: (connectionId: string, event: DshDispatchChangedEvent) => boolean, now?: () => number);
    register(scope: BotDshRequestScope, rawArgs: unknown, verify: (owner: string, dispatchId: string, attemptId: string, sendRequestId: string, sessionId: string) => boolean, authorize: () => void): DshDispatchWatchReply;
    unregister(scope: BotDshRequestScope, rawArgs: unknown): DshDispatchUnwatchReply;
    removeConnection(connectionId: string): void;
    removeSession(sessionId: string): void;
    clear(): void;
    private removeKey;
    private emit;
    onSessionEvent(input: unknown, raw: unknown): void;
    onPendingChange(sessionId: string, state: "needs_user" | "pending_resolved"): void;
}
