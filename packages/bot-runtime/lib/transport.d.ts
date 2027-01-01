import type { LocalReviewAccess } from "./review-access.ts";
import { DispatchConfigService } from "./dispatch-config-service.ts";
import { type BotTaskPendingHintView } from "@dsh-mobile/protocol";
import type { TaskCall, TaskLookup } from "./task-command.ts";
import type { TaskExportReader, TaskFileStore } from "./task-files.ts";
import type { QueueSources } from "./task-queue.ts";
import type { TaskScope } from "./task-context.ts";
import { type BotActiveTurnSnapshot, type BotConnectorChangedFrame, type BotTurnTerminalStatus } from "@dsh-mobile/protocol";
import { type BotAdmissionController, type BotAuthenticatedSession, type BotSessionActor } from "./admission.ts";
import type { BotAppConnections } from "./app-connections.ts";
import type { BotSandboxFs } from "./capabilities/sandbox-fs.ts";
import type { BotCliConnections } from "./cli-connections.ts";
import type { ComputerBridgeServer } from "./computer-bridge.ts";
import type { BotDshDispatch } from "./dsh-dispatch.ts";
import type { BotConnectorStatusRegistry } from "./connector-status.ts";
import type { ConnectorAccessService } from "./connector-access.ts";
import { type BotMemoryConfig } from "./config.ts";
import type { BotEngine } from "./engine/types.ts";
import type { BotGoogleConnections } from "./google-connections.ts";
import type { BotMailConnections } from "./mail-connections.ts";
import type { BotMcpConnections } from "./mcp-connections.ts";
import { type BotLedger } from "./ledger.ts";
import type { BotSkillManager } from "./skills.ts";
import type { BotSpaceRuntime } from "./space-runtime.ts";
export interface BotWssServerOptions {
    readonly localReview?: Pick<LocalReviewAccess, "state">;
    readonly canStartWork?: () => boolean;
    readonly admission: BotAdmissionController;
    readonly engine: BotEngine;
    readonly ledger: BotLedger;
    readonly sandbox: BotSandboxFs;
    readonly host?: string;
    readonly port?: number;
    readonly maxFrameBytes?: number;
    readonly handshakeTimeoutMs?: number;
    readonly idleTimeoutMs?: number;
    readonly accessCheckIntervalMs?: number;
    readonly maxBufferedEventsPerTurn?: number;
    readonly maxRetainedTurnsPerUser?: number;
    readonly now?: () => number;
    readonly connectorAccess?: ConnectorAccessService;
    readonly google?: BotGoogleConnections;
    readonly cli?: BotCliConnections;
    readonly mcp?: BotMcpConnections;
    readonly mail?: BotMailConnections;
    readonly appConnections?: BotAppConnections;
    readonly privateGitlab?: import("./private-gitlab.ts").PrivateGitlab;
    readonly privateChat?: import("./config.ts").BotRuntimeConfig["privateChat"];
    readonly dshDispatch?: BotDshDispatch;
    readonly dispatchConfig?: DispatchConfigService;
    readonly accountDispatchConfigEnabled?: (accountId: string) => boolean;
    readonly coordPublisher?: () => import("./notifications.ts").BotNotificationPublisher | undefined;
    /** Node-config-only write switch (`dshTaskWritesEnabled(config)`). Default false. */
    readonly dshTaskWrites?: boolean;
    /** Node-config-only P5 queue switch (`dshTaskQueueEnabled(config)`). Gates `bot/task/queue/*`. Default false. */
    readonly dshTaskQueue?: boolean;
    /** Purely synchronous cached host reachability check (must never dial Tailnet). */
    readonly isHostOnline?: (hostId: string, session: BotSessionActor) => boolean | undefined;
    /** P4-D node-local snapshot store. `bot/task/file/*` is unavailable without it. */
    readonly taskFiles?: TaskFileStore;
    /** P4-D read-only Bridge export reader (`task/export/list`, `task/export/chunk`). */
    readonly createTaskExportReader?: (params: {
        readonly session: BotAuthenticatedSession;
        readonly scope: TaskScope;
        readonly authorize: () => void;
        readonly signal: AbortSignal;
    }) => TaskExportReader;
    readonly createTaskCall?: (params: {
        readonly session: BotAuthenticatedSession;
        readonly scope: TaskScope;
        readonly authorize: () => void;
        readonly signal: AbortSignal;
    }) => TaskCall;
    readonly createTaskLookup?: (params: {
        readonly session: BotAuthenticatedSession;
        readonly scope: TaskScope;
        readonly authorize: () => void;
        readonly signal: AbortSignal;
    }) => TaskLookup;
    readonly createTaskPendingReader?: (ctx: {
        readonly session: BotAuthenticatedSession;
        readonly scope: TaskScope;
        readonly authorize: () => void;
        readonly signal: AbortSignal;
    }) => (target: {
        readonly taskId: string;
        readonly hostId: string;
        readonly sessionId: string;
        readonly bindingRevision: number;
    }) => Promise<readonly BotTaskPendingHintView[] | null>;
    readonly computer?: ComputerBridgeServer;
    /**
     * P6/P7 space runtime (node `spaces.enabled`). Without it `bot/space/*` and `bot/knowledge/*` are
     * unavailable, `spaceTarget` is refused and topics bound to a space are refused.
     */
    readonly spaces?: BotSpaceRuntime;
    readonly skills?: BotSkillManager;
    readonly connectorStatusRegistry?: BotConnectorStatusRegistry;
    readonly groupMemoryConfig?: BotMemoryConfig;
    readonly isSkillConnectorAuthorized?: (connectorId: string, session: BotSessionActor) => boolean;
    readonly onTurnTerminal?: (event: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly turnId: string;
        readonly status: BotTurnTerminalStatus;
        readonly at: number;
        readonly hasActiveConnection: boolean;
    }) => void;
    readonly onConfirmRequest?: (event: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly turnId: string;
        readonly confirmId: string;
        readonly expiresAt: number;
        readonly at: number;
        readonly hasActiveConnection: boolean;
    }) => void;
    readonly onConfirmClosed?: (event: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly turnId: string;
        readonly confirmId: string;
        readonly at: number;
    }) => void;
    readonly onGroupMessageCreated?: (event: {
        readonly groupId: string;
        readonly groupKind: "personal" | "shared";
        readonly messageId: string;
        readonly senderAccountId: string;
        readonly mentionedAccountIds: readonly string[];
        readonly at: number;
        readonly onlineAccountIds: readonly string[];
    }) => void;
    readonly onGroupChainTerminal?: (event: {
        readonly groupId: string;
        readonly groupKind: "personal" | "shared";
        readonly ownerAccountId: string;
        readonly chainId: string;
        readonly status: "completed" | "cancelled" | "partial" | "failed";
        readonly at: number;
        readonly onlineAccountIds: readonly string[];
    }) => void;
    readonly onGroupConfirmRequest?: (event: {
        readonly groupId: string;
        readonly ownerAccountId: string;
        readonly confirmId: string;
        readonly expiresAt: number;
        readonly at: number;
        readonly onlineAccountIds: readonly string[];
    }) => void;
    readonly onGroupConfirmClosed?: (event: {
        readonly groupId: string;
        readonly confirmId: string;
        readonly at: number;
    }) => void;
}
/**
 * `/bot/v1` WebSocket transport server (designed to sit behind a TLS reverse proxy
 * on loopback or bind ephemeral loopback ports for testing).
 */
/** App-visible projection of execute results. Internal proof digests and channel facts never cross the wire. */
export declare function projectTaskExecuteValue(method: string, value: unknown, flags: {
    readonly taskRefusalSupported: boolean;
    readonly bindRefusalSupported: boolean;
}): unknown;
export declare class BotWssServer {
    #private;
    get hasActiveWork(): boolean | undefined;
    private track;
    constructor(options: BotWssServerOptions);
    get host(): string;
    get port(): number;
    get url(): string;
    get activeConnectionCount(): number;
    hasActiveUserConnection(botId: string, accountId: string): boolean;
    get listening(): boolean;
    get hasActiveChat(): boolean;
    getActiveGroupAccountIds(groupId: string): string[];
    getActiveTurnSnapshot(botId: string, accountId: string): BotActiveTurnSnapshot | null;
    listen(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    close(): Promise<void>;
    private userKey;
    private reqKey;
    private handleHttpRequest;
    private handleGoogleCallback;
    private handleMcpCallback;
    private handleNotionStart;
    private handleNotionCallback;
    private handleUpgrade;
    private canSeeDshHost;
    /** Broadcast CET-055 task state change strictly to sockets owning the same (node, account, bot). */
    broadcastDispatchTaskChanged(intent: {
        dispatchId: string;
        attemptId: string;
        revision: number;
        topic: {
            threadId: string;
        };
        owner: string;
    }): void;
    broadcastDispatchPreview(notice: {
        ownerKey: string;
        threadId: string;
        originRef: string;
        originRevision: number;
        previewId: string;
    }): void;
    private canSeeConfirmation;
    private sendFrame;
    private closeConnection;
    private attachConnection;
    /**
     * Immediately evaluates all connected clients against current admission policy.
     * Any revoked/expired connection receives `bot/access/revoked`, has in-flight streams
     * aborted, and is closed immediately.
     */
    enforcePolicyNow(): Promise<number>;
    broadcastConnectorChanged(accountId: string, nodeId: string, frame: BotConnectorChangedFrame): void;
    invalidateConnectorContexts(accountIds: ReadonlySet<string>): void;
    private enforceComputerPolicyNow;
    private broadcastComputerState;
    private assertComputerRpcAccess;
    drainPersonalUser(botId: string, accountId: string): Promise<void>;
    private revokeConnection;
    private sweepConnections;
    private onClientMessage;
    private resolveSessionThreadId;
    private buildSkillPermissionContext;
    private isGroupTurn;
    private assertGroupActor;
    private resolveGroupSpeaker;
    private isGroupViewer;
    private sharedGroupMember;
    private requireGroup;
    private assertGroupBotIds;
    private groupSummary;
    private groupDetail;
    private groupMessageForViewer;
    private groupHistory;
    /** Filter by current group scope at the point of emission. Multi-account fanout can supply a live member ACL here. */
    private broadcastGroupFrame;
    private refreshGroupWatches;
    private handleGroupRpc;
    /**
     * P6/P7 `bot/space/*` and `bot/knowledge/*`. Requires the negotiated capability; `threadId` must be
     * the session's own non-group topic. The live actor is node-built from the authenticated session;
     * `spaceId` in knowledge arguments only selects a space the live signed policy already allows.
     */
    private handleSpaceRpc;
    /**
     * P7 visibility of a topic for a session: topics bound to a space (and `ctx_…` temporary contexts)
     * exist only for sessions that negotiated `bot/v1/spaces`; everything else is unchanged.
     */
    private topicVisible;
    private assertTopicVisible;
    private assertScheduleVisible;
    /**
     * P7 replay/subscribe gate. A turn of a bound topic or a turn that ran in a space is visible only to a
     * spaces session whose live route to that topic still reaches the same space; others are unchanged.
     */
    private turnVisible;
    private confirmationFor;
    /** Pending confirmations a session may see: same rules as turn replay. */
    private visibleConfirmations;
    private taskScope;
    /**
     * Build the production TaskSources for one authenticated private session/thread, including synchronous
     * matchesSnapshot (live directory) and matchesLocal (persisted target + persisted messages, works offline).
     */
    createTaskSources(session: BotAuthenticatedSession, threadId: string, scope: TaskScope, assertAccess: () => void, signal?: AbortSignal): QueueSources;
    /**
     * P4-D `bot/task/file/*`. Reads, lists and changes stay node-local (never dial a host).
     * `exports` and `snapshot` use the read-only Bridge export reader, registered with
     * `BotDshDispatch.trackTaskOperation` so a revocation aborts them. A snapshot copy is fenced by the
     * grant (runtime access, DSH switch revision, host grant), not by this socket, so it may finish after the RPC replies.
     */
    private handleTaskFileRpc;
    private checkTopicGrant;
    private resetTopics;
    private topicReaders;
    /** Read only local grant revisions. Never open a connector, resolve a target or query a business source. */
    private traceGrant;
    private clearTraces;
    private notifyThreadReset;
    private workConnection;
    private handleRpc;
    private resolveTurnTools;
    private rpcTurnSend;
    private registerTurnBuffer;
    private emitTurnEvent;
    private pumpTurnStream;
    private rpcTurnStatus;
    private rpcTurnCancel;
    private rpcTurnSubscribe;
}
