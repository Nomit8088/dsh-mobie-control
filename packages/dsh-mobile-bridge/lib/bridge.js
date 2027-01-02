/**
 * The P1 bridge: owns durable state, the owner event client, the pending
 * registry, the mobile transport and the loopback admin surface. The Cordis
 * plugin entry (index.ts) only adapts the host context into this class.
 */
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstatSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { parsePublicPlatformOrigin, BRIDGE_CAPABILITIES, CAP_ATTACHMENT, CAP_DEVICE, CAP_FILE, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE, CAP_PENDING_INTERACTION_KEY, CAP_SESSION_QUEUE, DEFAULT_LIMITS, DEFAULT_SNAPSHOT_MAX_BYTES } from "@dsh-mobile/protocol";
import { BOT_DSH_KNOWLEDGE_METHOD, BridgeError, parsePersonalHostRequest, toWireError } from "@dsh-mobile/protocol";
import { KnowledgeHost } from "./knowledge-host.js";
import { PersonalHost, personalHostScope } from "./personal-host.js";
import { DispatchConfigService, DispatchWatchRegistry, personalConfigOwnerKey } from "./dispatch-config.js";
import { DispatchObservation, dispatchRpcId } from "./dispatch-observation.js";
import { parseDshWorkObserveRequest } from '@dsh-mobile/protocol';
import { workPending } from "./work-pending.js";
import { inspectOriginalFiles } from "./work-original-files.js";
import { BOT_TASK_EXPORT_CHUNK_BYTES, isBotDshConfigAllowedForRoute, isBotDshConfigMethod, isBotDshDispatchWatchMethod, isBotTaskReadMethod } from "@dsh-mobile/protocol";
import { BOT_DSH_METHODS, botDshTimelineConnectionScopeDigest, botDshTimelineScopeDigest, isTailnetHost, makeResError, makeResOk, parseDshTimelineLocateRequest, parseDshTimelineSummaryRequest, platformCanonicalJson } from "@dsh-mobile/protocol";
import { CAP_NAS, NAS_LIMITS, parseNasTarget, parseNasReadRequest } from "@dsh-mobile/protocol";
import { b64urlEncode, deriveHostId, newHostBootId, nowMs } from "@dsh-mobile/protocol";
import { generateEd25519Identity } from "@dsh-mobile/protocol";
import { parseSessionGoalUpdateArgs, CAP_SESSION_GOAL_GET, CAP_SESSION_GOAL_UPDATE } from "@dsh-mobile/protocol";
import { CAP_SESSION_ATTACHMENT, parseSessionAttachmentArgs } from "@dsh-mobile/protocol";
import { CAP_SESSION_RESUME, isSessionResume } from "@dsh-mobile/protocol";
import { SessionAttachmentService } from "./session-attachment.js";
import { CAP_SESSION_TURN_DIFF, TURN_DIFF_LIMITS, parseTurnDiffArgs } from "@dsh-mobile/protocol";
import { TurnDiffService } from "./turn-diff.js";
import { CAP_WORKSPACE_GIT_DIFF, CAP_WORKSPACE_TREE, WORKSPACE_REVIEW_LIMITS, parseWorkspaceFileReadArgs, parseWorkspaceGitDiffPatchArgs, parseWorkspaceGitDiffSummaryArgs, parseWorkspaceTreeArgs, } from "@dsh-mobile/protocol";
import { WorkspaceReviewService } from "./workspace-review.js";
import { CAP_DEV_PREVIEW, CAP_FORGE_REVIEW, CAP_TERMINAL, isForgeMethod, isTerminalMethod } from "@dsh-mobile/protocol";
import { DevPreviewService, HARD_DENIED_INFRA_PORTS, extractPortFromOrigin } from "./dev-preview.js";
import { ForgeBridgeService } from "./forge.js";
import { TerminalBridgeService } from "./terminal.js";
import { NotificationService } from "./notifications.js";
import { CAP_NOTIFICATION_PENDING, CAP_NOTIFICATION_SUBSCRIBE, PUSH_CAPABILITY, PUSH_EVENT_LIFETIME_MS } from "@dsh-mobile/protocol";
import { hostPushEventId } from "./push.js";
import { GoalService } from "./goals.js";
import { CollaborationService, collaborationMethods } from "./collaboration.js";
import { ScheduleService } from "./schedules.js";
import { PluginActionRegistry } from "./plugin-interactions.js";
import { CAP_PLUGIN_INTERACTIONS, SCHEDULE_CAPABILITIES } from "@dsh-mobile/protocol";
import { ActivityService } from "./activity.js";
import { AdminServer, isLoopback } from "./admin.js";
import { createPersonalAdmin } from "./personal-admin.js";
import { PersonalService } from "./personal-service.js";
import { loadOrCreateAdminToken } from "./admin-token.js";
import { AttachmentService } from "./attachments.js";
import { DeviceToolChannel } from "./device-tools.js";
import { DeviceControlChannel } from "./device-control.js";
import { CAP_DEVICE_CONTROL_V2 } from "@dsh-mobile/protocol";
import { FileService } from "./files.js";
import { TaskExportService } from "./task-export.js";
import { FilePreviewService } from "./file-preview.js";
import { PendingManager } from "./pending.js";
import { PendingFreshness } from "./pending-freshness.js";
import { bridgeObservation } from "./upgrade-observation.js";
import { OwnerEventClient } from "./owner-client.js";
import { hostCreationErrorSessionId, SessionService } from "./sessions.js";
import { TitleSummaryService } from "./title-summary.js";
import { CommandCatalogService } from "./command-catalog.js";
import { CAP_SESSION_REFERENCES } from "@dsh-mobile/protocol";
import { SessionReferenceService } from "./session-references.js";
import { ControlSettingsService } from "./control-settings.js";
import { WorkspaceService } from "./workspaces.js";
import { CAP_SESSION_TIMELINE_OVERVIEW, isWorkspaceManagementMethod } from "@dsh-mobile/protocol";
import { WorkspaceManagement, workspaceMethods } from "./workspace-management.js";
import { scopedCreationError } from "./sessions-organization.js";
import { captureSubagentEnvironment, directoryIdentity } from "./workspace-environment.js";
import { BridgeStore, identityFromStored, newStoreData } from "./store.js";
import { generateTlsMaterial, localTailnetAddresses, pickTailnetAddress, validateTlsMaterial } from "./tls.js";
import { BRIDGE_VERSION, plainBridgeConfig } from "./types.js";
import { MobileTransport } from "./transport.js";
import { IrohMobileTransport } from "./iroh-transport.js";
import { isTaskCommand, taskHash, TASK_CONTEXT_MAX_PARTS, TASK_CONTEXT_PART_BYTES } from "@dsh-mobile/protocol/task-journal";
import { HostContext } from "./task-host.js";
import { CordisTaskHost, } from "./task-cordis-host.js";
import { assembleSyntheticTaskResourceClaims, createInProcessDshObserver, } from "./task-resource-adapter.js";
import { botDshEndpointFor, BotDshTransport } from "./bot-dsh-transport.js";
import { sha256Hex } from "./platform-http.js";
import { PlatformPlane } from "./platform-plane.js";
import { sessionReady, taskEnvironments } from "./task-environment.js";
import { startEnvironmentSync } from "./platform-environments.js";
import { startEnvironmentSetup } from "./platform-environment-setup.js";
import { parseSetupMapping, previewSetup, statfsFreeBytes } from "./environment-setup-preview.js";
import { unknownOccupancy } from "./environment-setup-host.js";
import { startHostSkills } from "./platform-skills.js";
import { disabledSkillLibraryStatus, resolveSkillLibraryConfigDetailed, startHostLibrary, } from "./platform-skill-library.js";
import { PlatformNasFiles } from "./platform-nas.js";
import { PlatformSessionError, platformSessionHostRequestId } from "./platform-session-service.js";
import { CAP_PLATFORM_SESSION_ACCESS, SESSION_ACCESS_REVOKED_EVENT, isPlatformBusinessOperationId, parseSessionAccessSetArgs } from "@dsh-mobile/protocol";
import { bindPlatformProvider, currentSessionController, serviceName } from "./platform-provider.js";
import { bindPersonalDomain } from "./personal-domain.js";
import { withManagedAdmission } from "./personal-transition.js";
import { dispatchExtensionRpc } from "./bridge-rpc-extensions.js";
import { ORGANIZATION_CAPS, PLATFORM_COLLECTION_METHODS, PLATFORM_SESSION_METHODS, PLATFORM_SHARED_METHODS, optionalBoolean, optionalNumber, optionalString, parseArchivedFilter, parsePendingResponse, parseQueueAction, parseSendArgs, parseSettingsPatch, platformBusinessEndpointReport, platformBusinessError, preExecuteAdapter, requireString, } from "./bridge-rpc-helpers.js";
export { preExecuteAdapter, platformBusinessEndpointReport };
const validTaskId = (v) => typeof v === "string" && /^[\w.:@+-]{1,256}$/.test(v);
/**
 * Code for a read target that no longer exists (unbound, archived, moved out of its workspace, read window over).
 * It must not read as a revocation on the node, which would evict the task and revoke its snapshots.
 */
const TASK_READ_TARGET_GONE = "dsh/target-changed";
/** Exact argument keys (sorted) for the read-only `/mobile/bot-v2` methods. */
const TASK_READ_ARG_KEYS = {
    "task/pending": "bindingRevision,scope,sessionId,taskId",
    "task/export/list": "bindingRevision,scope,sessionId,taskId",
    "task/export/chunk": "bindingRevision,length,offset,scope,sessionId,source,sourceVersion,taskId",
};
const isExportSource = (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v))
        return false;
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null)
        return false;
    const s = v;
    return Object.keys(s).sort().join(",") === "index,seq"
        && [s.seq, s.index].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
};
/** Short-lived context buffers for one authenticated actor, task and command. Never persisted.
 * Quotas are charged to the (accountId, nodeId) pair, so other session, device or Bot fields cannot multiply them.
 * One pair holds at most a quarter of the global count, so it takes four pairs to fill the Bridge.
 * Byte reservations follow the part count and stay as a second guard; with these values the count limits bind first. */
const TASK_CONTEXT_PAIR_BYTES = 2 * TASK_CONTEXT_MAX_PARTS * TASK_CONTEXT_PART_BYTES;
export const TASK_CONTEXT_LIMITS = { contexts: 8, perAccountNode: 2, bytes: 4 * TASK_CONTEXT_PAIR_BYTES, accountNodeBytes: TASK_CONTEXT_PAIR_BYTES,
    partBytes: TASK_CONTEXT_PART_BYTES, maxParts: TASK_CONTEXT_MAX_PARTS, ttlMs: 120_000 };
function isContextManifest(v) {
    if (!v || typeof v !== "object" || Array.isArray(v))
        return false;
    const m = v;
    return Object.keys(m).length === 4 && validTaskId(m.taskId) && validTaskId(m.contextId)
        && typeof m.digest === "string" && /^[a-f0-9]{64}$/.test(m.digest)
        && Number.isSafeInteger(m.partCount) && Number(m.partCount) >= 1 && Number(m.partCount) <= TASK_CONTEXT_MAX_PARTS;
}
function taskActor(scope, value) {
    const lease = scope.taskLease?.payload;
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new BridgeError("protocol/bad-frame");
    const actor = value;
    botDshArgs(actor, "platformId", "accountId", "nodeId", "botId", "spaceId", "threadId", "deviceId", "deviceEpoch", "accountEpoch", "nodeEpoch", "botGrantEpoch");
    if (!lease || ![actor.botId, actor.spaceId, actor.threadId, actor.deviceId].every(validTaskId)
        || actor.accountEpoch !== lease.authEpoch.account || actor.nodeEpoch !== lease.authEpoch.node
        || ![actor.deviceEpoch, actor.botGrantEpoch].every(value => Number.isSafeInteger(value) && Number(value) >= 0)
        || taskHash(actor) !== lease.scopeDigest || actor.accountId !== scope.accountId || actor.nodeId !== scope.nodeId
        || actor.platformId !== scope.taskLease?.issuer || typeof actor.threadId !== "string" || actor.threadId.startsWith("group:")) {
        throw new BridgeError("permission/denied");
    }
    return actor;
}
const BOT_DSH_METHOD_SET = new Set(BOT_DSH_METHODS);
const READ_CAPABILITIES = new Map([
    ['session/history', 'session/history'], [CAP_SESSION_REFERENCES, CAP_SESSION_REFERENCES],
    ['workspace/tree', CAP_WORKSPACE_TREE], ['workspace/file/read', CAP_WORKSPACE_TREE],
    ['workspace/git-diff/summary', CAP_WORKSPACE_GIT_DIFF], ['workspace/git-diff/patch', CAP_WORKSPACE_GIT_DIFF],
    ['session/turn-diff/summary', CAP_SESSION_TURN_DIFF], ['session/turn-diff/patch', CAP_SESSION_TURN_DIFF],
]);
const ENVIRONMENT_METHODS = new Set([
    "session/send", "session/queue/update", "session/settings/update", "command/execute",
    "session/goal/update", "session/turn-diff/summary", "session/turn-diff/patch",
    "workspace/git-diff/summary", "workspace/git-diff/patch", "workspace/tree", "workspace/file/read", CAP_SESSION_REFERENCES,
    "file/list", "file/stat", "file/read", "file/preview/stat", "file/preview/read", "file/resource/stat", "file/resource/read",
    "terminal/list", "terminal/environment", "terminal/shells", "terminal/create",
    "terminal/rename", "terminal/close", "terminal/hand-back", "terminal/attach",
]);
function botDshArgs(args, ...allowed) {
    if (Object.keys(args).some(key => !allowed.includes(key)))
        throw new BridgeError("protocol/args-invalid");
}
async function botDshWrite(dispatch) {
    try {
        return await dispatch();
    }
    catch (error) {
        if (error instanceof BridgeError) {
            if (error.code === "workspace/attach-failed") {
                const sessionId = hostCreationErrorSessionId(error);
                throw new BridgeError("operation/unknown", undefined, sessionId === null ? undefined : { sessionId });
            }
            if (!["internal/upstream-error", "internal/bridge-error", "session/create-failed", "session/stop-failed"].includes(error.code))
                throw error;
        }
        throw new BridgeError("operation/unknown");
    }
}
function botDshSummary({ sessionId, title, running, updatedAt, workspaceId, archived, pinned }) {
    return { sessionId, title, running, updatedAt, workspaceId, archived, pinned };
}
function botDshHistory(records) {
    return records.flatMap(({ event: { type, seq, time, data }, truncated, originalBytes }) => {
        if (!data || typeof data !== "object")
            return [];
        const event = data;
        const turn = typeof event.turn === "number" ? event.turn : undefined;
        if (type === "turn/start" || type === "turn/end") {
            const kind = event.reason?.kind;
            const reason = typeof event.reason === 'string' ? event.reason : typeof kind === 'string'
                && ['completed', 'aborted', 'error', 'blocked', 'interrupted', 'max-tokens', 'forked'].includes(kind) ? kind : undefined;
            return [{ type: "event", event: { type, seq, time, data: { turn, reason } } }];
        }
        const user = type === "user/message";
        if (!user && type !== "assistant/message")
            return [];
        const message = user ? event : event.message;
        if (!Array.isArray(message?.content))
            return [];
        const content = message.content.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [{ type: "text", text: part.text }] : []);
        if (content.length === 0)
            return [];
        const step = typeof event.step === "number" ? event.step : undefined;
        const projected = user ? { role: "user", content } : { turn, step, message: { role: "assistant", content } };
        return [{ type: "event", event: { type, seq, time, data: projected },
                ...(truncated === undefined ? {} : { truncated }), ...(originalBytes === undefined ? {} : { originalBytes }) }];
    });
}
/** Resolve existing ancestors before the first mkdir, including junctions pointing into the history root. */
function storagePath(path) {
    let existing = resolve(path);
    const tail = [];
    while (!lstatSync(existing, { throwIfNoEntry: false })) {
        if (dirname(existing) === existing)
            throw new BridgeError('permission/denied');
        tail.unshift(basename(existing));
        existing = dirname(existing);
    }
    return join(realpathSync.native(existing), ...tail);
}
function checkStorageRoot(home, dataDir) {
    const history = join(home, 'sessions');
    for (const path of [relative(history, dataDir), relative(storagePath(history), storagePath(dataDir))]) {
        if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
            throw new BridgeError('permission/denied');
    }
}
function localWebOrigin(ctx) {
    try {
        const value = ctx.webServer.getOrigin();
        const url = new URL(value);
        if (url.origin === value && ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', '[::1]'].includes(url.hostname))
            return value;
    }
    catch { /* No local owner channel on this host. */ }
    return undefined;
}
/** Use the same scoped contribution as dsh web. Never log an entry or forward it to another origin. */
export function ownerEntry(ctx, server, origin) {
    const entries = [];
    ctx.emit(server, "webserver/entry-url", origin, entries);
    const selected = entries.filter(entry => entry.label === "dsh web" && entry.open === true);
    if (selected.length !== 1 || new URL(selected[0].url).origin !== new URL(origin).origin) {
        throw new BridgeError("interaction/unavailable");
    }
    return selected[0].url;
}
export class Bridge {
    sessionAttachments;
    activity;
    collaboration;
    sessionReferences;
    goals;
    schedules;
    pluginInteractions = new PluginActionRegistry();
    pluginInteractionsProvided = false;
    pluginSessionAgents = new WeakMap();
    ctx;
    controller;
    config;
    dataDir;
    store;
    sessions;
    /** Cold-title recovery for historical sessions without a cached projection. */
    titleSummaries;
    attachments;
    files;
    taskExports;
    filePreviews;
    deviceTools;
    deviceControl;
    notifications;
    push;
    pendingFreshness;
    owner;
    pending;
    workspaces;
    workspaceManagement;
    controls;
    commandCatalog;
    transport;
    irohTransport;
    platformPlane;
    stopEnvironmentSync;
    stopEnvironmentSetup;
    stopHostSkills;
    skillLibraryResolution;
    nas;
    knowledgeHost;
    admin;
    direct;
    unregisterDirect;
    directPending = new Set();
    localOrigin;
    /** Bearer token guarding every /admin/* route (docs/shared/security.md). */
    adminToken = "";
    hostIdentity;
    hostId = "";
    hostName = "";
    hostBootId = "";
    wsUrl = "";
    maintenanceTimer;
    ownerRetryTimer;
    shutdownDisposers = [];
    stopped = false;
    started = false;
    recentLogs = [];
    responseFences = new WeakMap();
    sessionLifetimes = new Map();
    turnDiffs = new TurnDiffService(() => this.optionalService("workspaceChanges"));
    workspaceReview;
    devPreview;
    forge;
    terminal;
    boundBridgePort = 3780;
    boundAdminPort = 3781;
    platformTest;
    taskCommands;
    taskContexts = new Map();
    taskInventory;
    cordisTaskHost;
    taskResourceAdapter;
    constructor(ctx, config, platformTest, inventory, taskCommands) {
        this.taskCommands = taskCommands;
        this.taskInventory = inventory;
        this.platformTest = platformTest;
        this.ctx = ctx;
        this.controller = ctx.sessionController;
        this.goals = new GoalService(ctx, ctx.sessionController);
        this.sessionReferences = new SessionReferenceService(ctx.sessionController, name => this.optionalService(name));
        this.schedules = new ScheduleService();
        // Volatile schema fields arrive as `{ get() }` accessors; snapshot them so
        // every read below is a plain value. See plainBridgeConfig().
        this.config = { dispatchConfigEnabled: true, dispatchConfigMandatory: false, ...plainBridgeConfig(config) };
        this.nas = new PlatformNasFiles(this.config.platformNasRoots);
        this.sessionAttachments = new SessionAttachmentService(ctx.sessionController, this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes);
        this.activity = new ActivityService(ctx.sessionController, {
            getService: (name) => this.optionalService(name),
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
        });
        this.collaboration = new CollaborationService(ctx.sessionController, name => this.optionalService(name), this.activity, this.config.outboundMaxBytes, (level, message) => this.log(level, message));
        this.forge = new ForgeBridgeService({
            getService: (name) => this.optionalService(name),
            controller: ctx.sessionController,
            listOwnerSessions: async () => {
                if (!this.sessions)
                    return [];
                const res = await this.sessions.list({ archived: "show" });
                return res.items;
            },
            workspaceTitle: (workspaceId) => this.workspaces?.list([]).items.find((w) => w.workspaceId === workspaceId)?.title,
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
        });
        this.terminal = new TerminalBridgeService({
            getService: (name) => this.optionalService(name),
            getConnection: () => this.ctx.connection,
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
            log: (level, message) => this.log(level, message),
        });
        const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
        this.dataDir = this.config.dataDir ?? join(dshHome, "mobile-bridge");
        this.knowledgeHost = new KnowledgeHost(this.dataDir, this.config.knowledgeRepositories);
    }
    get hostDescriptor() {
        return {
            hostId: this.hostId,
            name: this.hostName,
            platform: process.platform,
            dshVersion: this.config.dshVersion ?? process.env.DSH_VERSION ?? "unknown",
            bridgeVersion: BRIDGE_VERSION,
        };
    }
    /** Host-local dependencies only. Admission and every publication still require a live domain and device grant. */
    personalDependencies() {
        if (!this.started || this.stopped || !this.sessions || !this.workspaces)
            throw new BridgeError("permission/denied");
        const ctx = this.ctx, sessions = this.sessions, workspaces = this.workspaces;
        const controller = this.controller, dataDir = this.dataDir, bridge = this;
        return Object.freeze({ ctx, controller, sessions, workspaces, dataDir,
            get files() { return bridge.direct ? bridge.files : undefined; },
            get terminal() { return bridge.direct ? bridge.terminal : undefined; },
            get pending() { return bridge.direct && bridge.localOrigin ? bridge.pending : undefined; },
            get ownerReady() {
                return !!bridge.direct && !!bridge.localOrigin && bridge.localOrigin === localWebOrigin(ctx)
                    && bridge.pendingFreshness?.available === true && bridge.owner?.ready === true && !bridge.stopped;
            },
            onPending(listener) {
                bridge.directPending.add(listener);
                return () => { bridge.directPending.delete(listener); };
            },
            enableLocal: () => {
                const origin = localWebOrigin(ctx);
                if (!origin || !this.direct || this.stopped || this.localOrigin || typeof ctx.emit !== 'function'
                    || typeof ctx.userQuestions?.answer !== 'function')
                    return;
                const source = this.optionalService('typertGateway');
                if (typeof source?.getPendingRemoteEvents !== 'function' || typeof ctx.on !== 'function')
                    return;
                this.localOrigin = origin;
                this.initPending(sessions, workspaces, origin);
                this.startOwnerWithRetry();
            },
            disableLocal: async () => {
                if (!this.localOrigin)
                    return;
                this.localOrigin = undefined;
                this.directPending.clear();
                this.pendingFreshness?.disconnect();
                const owner = this.owner, pending = this.pending;
                this.owner = this.pending = undefined;
                pending?.onOwnerDisconnect('personal-disabled');
                pending?.dispose();
                await owner?.stop();
            },
            domain: () => bindPersonalDomain({ reader: ctx, dataDir, config: this.config,
                active: () => this.started && !this.stopped && !this.platformPlane && !this.hostIdentity
                    && sessions === this.sessions && workspaces === this.workspaces && currentSessionController(ctx, controller) }), });
    }
    async start() {
        if (this.started)
            return;
        const home = this.optionalService('profileContext')?.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
        checkStorageRoot(home, this.dataDir);
        this.started = true;
        let bindHost;
        try {
            bindHost = pickTailnetAddress(this.config.host);
        }
        catch {
            this.log("warn", this.config.host ? "bridge host must be a local Tailscale IP address" : "no local Tailscale IP address; Tailnet listener disabled");
        }
        const store = bindHost && this.config.platformOrigin !== undefined && this.config.platformId !== undefined
            ? await withManagedAdmission(this.ctx, this.dataDir, () => this.initializeStore()) : undefined;
        if (store) {
            this.store = store;
            const data = store.current;
            this.hostIdentity = identityFromStored(data.host);
            this.hostId = data.host.hostId;
            this.hostName = data.host.hostName;
            this.hostBootId = newHostBootId();
        }
        const adminToken = await loadOrCreateAdminToken(this.dataDir);
        this.adminToken = adminToken.token;
        const port = this.config.port ?? 3780;
        this.boundBridgePort = port;
        this.boundAdminPort = this.config.adminPort ?? 3781;
        /**
         * Bridge-owned manual session order (protocol §5.8.4). DSH's registry array
         * carries membership, not display order — its own list sorts by `updatedAt`
         * and its manual-order mode is browser-local — so the order the user drags on
         * the phone has no host-side home and is persisted here instead.
         */
        const manualOrder = store ? {
            get: (key) => store.current.manualOrders?.[key],
            set: async (key, sessionIds, authorize) => {
                await store.mutate((state) => {
                    authorize?.();
                    const orders = state.manualOrders ?? {};
                    orders[key] = [...sessionIds];
                    state.manualOrders = orders;
                });
            },
        } : undefined;
        const workspaces = new WorkspaceService(this.optionalService("workspaceRegistry"), this.optionalService("workspaceController"), {
            host: this.ctx,
            ...(this.config.defaultWorkspacePath === undefined ? {} : { defaultWorkspacePath: this.config.defaultWorkspacePath }),
            ...(this.config.ensureDefaultWorkspace === undefined ? {} : { ensureDefaultWorkspace: this.config.ensureDefaultWorkspace }),
            manualOrder,
            log: (level, message) => this.log(level, message),
        });
        this.workspaces = workspaces;
        if (typeof this.ctx.on === "function")
            this.registerWorkspaceLifecycle();
        if (store && typeof this.ctx.on === "function") {
            const notifications = new NotificationService({
                hostBootId: this.hostBootId,
                hostId: this.hostId,
                onLiveTurn: (event) => {
                    if (!event.pushEventId)
                        return;
                    this.enqueuePush({ eventId: event.pushEventId, kind: event.kind, sessionId: event.sessionId,
                        occurredAt: event.at, expiresAt: event.at + PUSH_EVENT_LIFETIME_MS });
                },
                authorize: (sink) => this.notificationConnectionCurrent(sink),
                isScoped: (sink) => sink.platformAuthorization?.mode === "shared",
                scopedRecipient: (sink) => {
                    const connection = sink;
                    const principal = connection.platformPrincipal;
                    const plane = this.platformPlane;
                    if (!principal || !plane || connection.platformAuthorization?.mode !== "shared")
                        return undefined;
                    const { accountId, authEpoch } = principal;
                    const key = JSON.stringify([principal.hostId, accountId, principal.registrationId, principal.deviceId,
                        principal.bindingId, principal.loginSessionId, authEpoch.account, authEpoch.host, authEpoch.registration,
                        authEpoch.membership, authEpoch.grant]);
                    const actor = { principal, validate: () => plane.authority.current.policy?.mode === "shared"
                            && plane.admission.recheck(principal).admit };
                    return { key, accountId, sessionVersion: (sessionId) => plane.sessions.versionFor(actor, sessionId) };
                },
                authorizeSession: (sink, sessionId) => this.platformCanRead(sink, sessionId),
                ...(workspaces.available ? { workspaceIdForSession: (id) => workspaces.workspaceIdFor(id) } : {}),
            });
            this.notifications = notifications;
            // Public live append event, with its actual two-argument signature. No
            // history/follow scan and no dependency on the phone's selected session.
            this.ctx.on("session/event", ((session, event) => {
                notifications.onSessionEvent(session, event);
                this.dispatchWatch?.onSessionEvent(session, event);
            }));
        }
        if (store)
            this.initializePluginInteractions();
        this.controls = new ControlSettingsService(this.ctx, this.ctx.sessionController);
        this.commandCatalog = new CommandCatalogService(this.ctx, this.ctx.sessionController);
        if (workspaces.available) {
            this.log("info", "workspace grouping enabled (workspace/list advertised)");
            // Materialize the configured default Workspace up front. `workspace/list`
            // reports it without side effects, so without this eager resolve a fresh
            // host would advertise a default it cannot yet name, and the phone's first
            // "new session" would have to discover it (protocol §5.9.2).
            if (store && workspaces.configured) {
                void workspaces
                    .resolveDefault()
                    .then(() => this.log("info", "default workspace resolved"))
                    .catch(() => this.log("warn", "configured default workspace is unavailable"));
            }
        }
        else {
            this.log("info", "no workspace registry on this host: workspace/list will not be advertised");
        }
        // Cold history has no title projection, so the list would show it as an
        // unnamed session. The recovery service reads the stored log read-only and
        // only for the rows the phone actually asked for; a host without session
        // persistence simply keeps the unnamed rows.
        const titleSummaries = store ? new TitleSummaryService({
            dataDir: this.dataDir,
            persistence: this.optionalService("sessionPersistence"),
            log: (level, message) => this.log(level, message),
        }) : undefined;
        this.titleSummaries = titleSummaries;
        const sessions = new SessionService(this.controller, {
            scopedSearch: () => this.optionalService("sessionSearch"),
            maxMessages: this.config.maxMessages ?? 50,
            // Keep the subscribe snapshot under the same ceiling the transport
            // enforces; without this an oversized session aborts the connection.
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
            // Opening a session is interactive, so the opening window gets its own,
            // much smaller budget than the frame ceiling allows: a ~1 MiB snapshot is
            // what makes a tap on the session list feel like a hang on cellular.
            snapshotMaxBytes: this.config.snapshotMaxBytes ?? DEFAULT_SNAPSHOT_MAX_BYTES,
            log: (level, message) => this.log(level, message),
            onSessionEvent: (sessionId, event) => this.pending?.onSessionEvent(sessionId, event),
            summaryEnricher: titleSummaries ? {
                enrich: (items) => titleSummaries.enrich(items),
                invalidate: (sessionId) => titleSummaries.invalidate(sessionId),
            } : undefined,
            ...(workspaces.available
                ? {
                    workspaceOwnership: () => workspaces.ownershipIndex(),
                    archivedSessionIds: () => workspaces.archivedSessionIds(),
                    pinnedSessionIds: () => workspaces.pinnedSessionIds(),
                }
                : {}),
            manualOrder,
        });
        this.sessions = sessions;
        const workspaceRoot = async (id) => (await workspaces.captureSessionEnvironment(id)).path;
        const fs = this.initFiles(sessions, workspaceRoot);
        if (!store || !bindHost) {
            if (this.config.platformOrigin === undefined && this.config.platformId === undefined && !this.config.platformProviderEnabled) {
                const direct = this.direct = new PersonalService(this.personalDependencies(), this.config.hostName ?? 'DSH');
                this.unregisterDirect = createPersonalAdmin(this.ctx, direct);
                await direct.restore();
            }
            await this.startAdmin();
            if (bindHost) {
                // Keep the old, unconfigured Tailnet 404 without minting a platform identity or mounting business routes.
                const { material: tls } = await generateTlsMaterial(this.config.hostName ?? "DSH Host", [bindHost]);
                this.transport = new MobileTransport({ tls, bindHost, port, platformRequired: false, isPlatformAvailable: () => false }, {
                    onRequest: () => { throw new BridgeError("permission/denied"); }, onClose: () => { },
                }, () => { });
                this.boundBridgePort = (await this.transport.start()).port;
                this.log("info", "unconfigured Tailnet bridge listening with business routes disabled");
            }
            return;
        }
        const tls = store.current.tls;
        this.workspaceReview = new WorkspaceReviewService({ resolveSessionCwd: workspaceRoot });
        this.devPreview = new DevPreviewService({
            enabled: this.config.devPreviewEnabled !== false,
            ...(this.config.devPreviewAllowedPorts === undefined ? {} : { allowedPorts: this.config.devPreviewAllowedPorts }),
            ...(this.config.devPreviewBlockedPorts === undefined ? {} : { blockedPorts: this.config.devPreviewBlockedPorts }),
            hardDeniedPorts: () => {
                const denied = new Set(HARD_DENIED_INFRA_PORTS);
                denied.add(this.boundBridgePort);
                denied.add(this.boundAdminPort);
                if (this.config.port !== undefined)
                    denied.add(this.config.port);
                if (this.config.adminPort !== undefined)
                    denied.add(this.config.adminPort);
                const hostWebPort = extractPortFromOrigin(this.ctx.webServer?.getOrigin?.());
                if (hostWebPort !== undefined)
                    denied.add(hostWebPort);
                const platformPort = extractPortFromOrigin(this.config.platformOrigin);
                if (platformPort !== undefined)
                    denied.add(platformPort);
                return denied;
            },
            resolveSessionExists: async (sessionId) => {
                const { items } = await sessions.list({ archived: "show" });
                return items.some((item) => item.sessionId === sessionId);
            },
            log: (level, message) => this.log(level, message),
        });
        // `fileUploads` is a Host service that exists wherever `sessionController`
        // does (implementation-facts.md §A4/§5.10). It stays optional structurally so
        // an older/partial profile still loads; the attachment capability is then
        // withheld instead of promising a dead method.
        const fileUploadsCandidate = this.optionalService("fileUploads");
        const fileUploads = fileUploadsCandidate !== undefined && typeof fileUploadsCandidate.uploadStream === "function"
            ? fileUploadsCandidate
            : undefined;
        if (fileUploadsCandidate !== undefined && fileUploads === undefined) {
            this.log("warn", "fileUploads service exposes no uploadStream(): file attachments withheld");
        }
        this.attachments = new AttachmentService({
            ...(fileUploads === undefined ? {} : { fileUploads }),
            limits: {
                maxBytes: DEFAULT_LIMITS.attachmentMaxBytes,
                chunkBytes: DEFAULT_LIMITS.attachmentChunkBytes,
                maxCount: DEFAULT_LIMITS.attachmentMaxCount,
                ttlMs: DEFAULT_LIMITS.attachmentTtlMs,
            },
            log: (level, message) => this.log(level, message),
        });
        if (!this.attachments.available) {
            this.log("warn", "no fileUploads service on this host: file attachments unavailable and the attachment capability is withheld");
        }
        this.filePreviews = fs && this.files ? new FilePreviewService(this.files, fs, () => this.optionalService('officeKit')) : undefined;
        // Device tool channel (protocol §5.12): optional `tools` runtime by the
        // same lazy-lookup rule — a profile without it loads fine and the `device`
        // capability is simply withheld.
        //
        // The channel is constructed here, inside start(), so a bad registration
        // (unsupported schema, a `register()` that throws) must not be allowed to
        // abort the rest of start(): that would leave the transport, the in-GUI
        // pages unregistered while index.ts only logs one line.
        // Degrading to "no device capability" keeps the bridge usable.
        this.deviceTools = undefined;
        const toolsCandidate = this.optionalService("tools");
        const toolsRuntime = toolsCandidate !== undefined && typeof toolsCandidate.register === "function" ? toolsCandidate : undefined;
        if (toolsCandidate !== undefined && toolsRuntime === undefined) {
            this.log("warn", "tools service exposes no register(): device tool channel withheld");
        }
        if (toolsRuntime !== undefined) {
            const authorizeDevice = (connection) => {
                const live = this.transport?.readyConnections().find((item) => item.id === connection.id);
                if (!live)
                    return { ok: false, code: "protocol/not-authenticated" };
                try {
                    live.capturePublicationGuard()();
                    return { ok: true };
                }
                catch (error) {
                    return { ok: false, code: error instanceof BridgeError ? error.code : "auth/binding-revoked" };
                }
            };
            try {
                this.deviceTools = new DeviceToolChannel({
                    tools: toolsRuntime,
                    store,
                    // Write tools are opt-in (config default false): read-only unless the
                    // operator explicitly enables the mutating surface.
                    writeEnabled: this.config.deviceWriteEnabled === true,
                    authorize: authorizeDevice,
                    // DSH approval hook for write tools: `{kind:'ask'}` per call (the
                    // official pre-execute waterfall calls ctx.approval.request).
                    registerPreExecute: typeof this.ctx.on === "function"
                        ? (handler) => {
                            this.ctx.on?.("tools/pre-execute", preExecuteAdapter(handler));
                        }
                        : undefined,
                    log: (level, message) => this.log(level, message),
                });
                this.deviceControl = new DeviceControlChannel({
                    tools: toolsRuntime,
                    hostBootId: this.hostBootId,
                    authorize: authorizeDevice,
                    getService: (name) => this.optionalService(name),
                    on: (event, handler) => this.ctx.on(event, handler),
                    log: (message) => this.log("warn", message),
                });
            }
            catch (error) {
                this.deviceControl?.dispose();
                this.deviceControl = undefined;
                this.deviceTools?.dispose();
                this.deviceTools = undefined;
                this.log("error", "device tool channel disabled");
            }
        }
        const { owner, pending } = this.initPending(sessions, workspaces);
        const platformPlane = await this.startPlatformPlane();
        this.platformPlane = platformPlane;
        let environments;
        if (platformPlane && this.config.platformControlEnabled !== false && this.config.platformEnvironmentFile) {
            const channel = platformPlane.environmentChannel();
            const pathFor = (id) => this.requireWorkspaces().pathFor(id);
            const sync = startEnvironmentSync(channel, this.config.platformEnvironmentFile, pathFor);
            this.stopEnvironmentSync = sync;
            environments = taskEnvironments(channel, sync.refresh, this.config.platformEnvironmentFile, pathFor, sessionReady(() => this.optionalService("sessionQuery"), this.ctx.sessionController, () => this.optionalService("workspaceRegistry"), this.ctx));
            // P8 preview only: no executor, toolbox or occupancy holder is wired, so approved runs stay untouched.
            if (this.config.platformEnvironmentSetupPreview === true) {
                this.stopEnvironmentSetup = startEnvironmentSetup(platformPlane.environmentChannel(), {
                    mappingFile: this.config.platformEnvironmentFile, parseMapping: parseSetupMapping, preview: previewSetup,
                    workspaces: { pathFor: id => this.requireWorkspaces().pathFor(id) }, occupancy: unknownOccupancy,
                    host: { freeBytes: statfsFreeBytes },
                });
            }
        }
        // Personal library mode replaces the provider and the edit copies. Off: the original path below, unchanged.
        const skillLibraryResolution = resolveSkillLibraryConfigDetailed({ ...this.config, platformPlaneAvailable: platformPlane !== undefined }, (level, message) => this.log(level, message));
        this.skillLibraryResolution = skillLibraryResolution;
        if (platformPlane && skillLibraryResolution.config) {
            this.stopHostSkills = startHostLibrary(platformPlane, skillLibraryResolution.config, {
                ...(toolsRuntime ? { tools: toolsRuntime } : {}),
                ...(typeof this.ctx.on === "function" ? { on: (event, handler) => this.ctx.on(event, handler) } : {}),
                platformControlEnabled: this.config.platformControlEnabled !== false,
                log: (level, message) => this.log(level, message),
            });
        }
        else if (platformPlane && this.config.platformControlEnabled !== false && this.config.platformSkillRoot) {
            this.stopHostSkills = startHostSkills(this.ctx, platformPlane, this.config.platformSkillRoot, () => this.log('warn', 'managed skill synchronization unavailable'), { edit: this.config.platformSkillEditEnabled === true, log: (level, message) => this.log(level, message) });
        }
        if (platformPlane && this.config.platformPushEnabled === true && this.config.platformControlEnabled !== false) {
            this.push = platformPlane.createPushReporter(() => this.readyRegistrations(), (id) => pending?.reminderCurrent(id) === true, () => this.readyAccounts());
            this.push.start();
        }
        const configTaskWrites = this.config.platformTaskWritesEnabled === true;
        // No production resource fence exists. Configuration alone can only enable discovery.
        if (configTaskWrites)
            this.log("warn", "platformTaskWritesEnabled ignored: no production exclusive resource fence; discovery only");
        if (platformPlane && this.taskDiscoveryConfigured && (!this.taskInventory || (!this.taskCommands && configTaskWrites))) {
            const authorityReady = () => platformPlane.available
                && !platformPlane.trust.isHalted()
                && platformPlane.authority.isLoaded
                && platformPlane.authority.unavailable === undefined;
            // R2 N-1: three-state grant classification for CordisTaskHost.
            // - `unavailable`: authority not ready, untrusted time, a pending restriction fence, no committed policy, or a
            //   policy outside its signed window. These are temporary; live work stops but roots are never tombstoned.
            // - `revoked`: a committed, in-window policy that no longer authorizes this owner/node (definite).
            const grantStateFor = (accountId, nodeId) => {
                if (!authorityReady())
                    return { state: "unavailable" };
                const t = platformPlane.time();
                if (!t.trusted)
                    return { state: "unavailable" };
                const snapshot = platformPlane.authority.current;
                if (snapshot.pendingRestrictionRevision !== undefined)
                    return { state: "unavailable" };
                const active = platformPlane.authority.effectivePolicy();
                if (!active || t.now < active.issuedAt || t.now >= active.expiresAt)
                    return { state: "unavailable" };
                if (active.mode !== "exclusive" || active.hostStatus !== "enabled" || active.hostApproval !== "approved")
                    return { state: "revoked" };
                if (active.exclusiveOwnerAccountId !== accountId)
                    return { state: "revoked" };
                const member = active.members.find(m => m.accountId === accountId);
                if (member?.status !== "enabled")
                    return { state: "revoked" };
                const epoch = active.botHostGrants?.find(g => g.accountId === accountId && g.nodeId === nodeId)?.grantEpoch;
                return typeof epoch === "number" ? { state: "granted", epoch } : { state: "revoked" };
            };
            // M1-C: only a synthetic test injection composes resource claims; a bad assembly throws (start fails closed).
            let hostRef;
            const taskResources = this.composeTaskResourceClaims(() => hostRef);
            this.taskResourceAdapter = taskResources;
            const host = new CordisTaskHost({
                host: this.ctx,
                sessionQuery: () => this.optionalService("sessionQuery"),
                ...(taskResources ? { resourceClaims: taskResources.resourceClaims } : {}),
                actions: [],
                taskEnvironments: environments,
                tools: this.optionalService("tools"),
                dbPath: join(this.dataDir, "task-host.sqlite"),
                hostId: this.hostId,
                sessionController: this.ctx.sessionController,
                sessions: () => this.optionalService("sessions"),
                agents: () => this.optionalService("agents"),
                sessionPersistence: () => this.optionalService("sessionPersistence"),
                workspaceRegistry: () => this.optionalService("workspaceRegistry"),
                authorityReady,
                time: () => platformPlane.time(),
                grant: (accountId, nodeId) => {
                    const state = grantStateFor(accountId, nodeId);
                    return state.state === "granted" ? state.epoch : undefined;
                },
                // R2 N-1: distinguish a definite revocation (tombstone) from a temporary authority fence (stop live work only).
                grantState: (accountId, nodeId) => grantStateFor(accountId, nodeId),
                controlPollAgeMs: () => platformPlane.controlPollAgeMs,
                policyExpiresAt: () => {
                    if (!authorityReady())
                        return null;
                    const t = platformPlane.time();
                    if (!t.trusted)
                        return null;
                    const active = platformPlane.authority.effectivePolicy();
                    if (!active || t.now < active.issuedAt || t.now >= active.expiresAt)
                        return null;
                    return active.expiresAt;
                },
                catalogRevision: () => platformPlane.observedCatalogRevision ?? 0,
                onError: (phase) => {
                    this.log("warn", `cordis task ${phase} failed`);
                },
            });
            hostRef = host;
            this.cordisTaskHost = host;
            await host.recover();
            if (host.isRecovered) {
                await host.reconcileGrants().catch(() => {
                    this.log("warn", "cordis task startup grant reconciliation failed");
                });
            }
            host.startLoops();
        }
        const botDns = this.config.botDshTailnetHost;
        const botEndpointConfigured = botDns === undefined || (botDns.endsWith(".ts.net") && isTailnetHost(botDns));
        if (!botEndpointConfigured)
            this.log("warn", "botDshTailnetHost must be a .ts.net DNS name");
        const dispatchConfigEnabled = this.config.dispatchConfigEnabled === true && !this.taskModeActive;
        const expectedConfigRoute = this.dispatchConfigRoute;
        const botDshTransport = platformPlane && botEndpointConfigured ? new BotDshTransport({
            timelineAvailable: () => this.collaboration.supports("session/timeline/get"),
            allowObserve: !this.config.personalBot && !this.taskModeActive && !!this.optionalService('agents')?.get
                && !!this.optionalService('sessions')?.flush,
            allowConfig: dispatchConfigEnabled,
            allowKnowledge: dispatchConfigEnabled && this.knowledgeHost.enabled,
            allowDispatchWatch: dispatchConfigEnabled,
            configRoute: expectedConfigRoute,
            admission: platformPlane.admission,
            available: () => !this.stopped && platformPlane.businessAvailable,
            createHandshake: () => platformPlane.createBotDshHandshake(false, false, dispatchConfigEnabled ? expectedConfigRoute : undefined),
            maxFrameBytes: this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes,
            onRequest: (scope, frame) => this.handleBotDshRequest(scope, frame),
            onClose: (connectionId) => {
                this.dispatchWatch?.removeConnection(connectionId);
                this.sessions?.closeConnection(connectionId);
            },
        }) : undefined;
        if (botDshTransport && dispatchConfigEnabled) {
            this.dispatchWatch = new DispatchWatchRegistry((connectionId, event) => botDshTransport.sendDispatchEvent(connectionId, event));
        }
        if (platformPlane && botDshTransport) {
            this.shutdownDisposers.push(platformPlane.authority.onPolicyChange(() => botDshTransport.recheckConnections()));
        }
        if (platformPlane) {
            this.shutdownDisposers.push(platformPlane.authority.onPolicyChange(() => this.terminal.recheckAll()));
        }
        const botTaskTransport = this.taskModeActive && platformPlane && botEndpointConfigured ? new BotDshTransport({
            admission: platformPlane.admission,
            available: () => !this.stopped && platformPlane.businessAvailable,
            createHandshake: () => platformPlane.createBotDshHandshake(true, this.bindRefusalEnabled),
            maxFrameBytes: this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes,
            onRequest: (scope, frame) => this.handleTaskRequest(scope, frame),
            onClose: id => this.sessions?.closeConnection(id),
        }) : undefined;
        if (platformPlane && botTaskTransport) {
            this.shutdownDisposers.push(platformPlane.authority.onPolicyChange(() => {
                try {
                    const active = platformPlane.authority.isLoaded && platformPlane.authority.unavailable === undefined
                        ? platformPlane.authority.effectivePolicy()
                        : null;
                    this.reconcileTaskContexts(active);
                    if (this.cordisTaskHost) {
                        const host = this.cordisTaskHost;
                        const run = async () => {
                            if (!host.isRecovered)
                                await host.recover();
                            await host.reconcileGrants();
                        };
                        void run().catch(() => {
                            this.log("warn", "cordis task grant reconciliation failed");
                        });
                    }
                }
                finally {
                    botTaskTransport.recheckConnections();
                }
            }));
        }
        const transport = new MobileTransport({
            tls,
            ...(botDshTransport ? { botDshTransport } : {}),
            ...(botTaskTransport ? { botTaskTransport } : {}),
            bindHost,
            port,
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
            ...(platformPlane === undefined
                ? {}
                : {
                    platformTransport: {
                        origin: platformPlane.origin,
                        createSession: () => platformPlane.createHandshakeSession(),
                        admission: platformPlane.admission,
                        capabilities: (context) => this.platformCapabilities(context.mode === "shared", context),
                    },
                }),
            platformRequired: this.config.platformOrigin !== undefined && this.config.platformId !== undefined,
            // Business (mobile/v3) WS admission is gated on the *verified-provider*
            // availability, not merely a running control loop: in production there is
            // no verified provider, so `businessAvailable` is false and /mobile/v3 is
            // refused at the upgrade (it answers HTTP 503 until a provider verifies).
            isPlatformAvailable: () => platformPlane !== undefined && platformPlane.businessAvailable,
            platformUnavailableReason: () => platformPlane?.businessAvailabilityDiagnostics().reason ?? "platform-plane-uninitialized",
            onPlatformUnavailableUpgrade: (reason) => {
                if (reason === 'checkpoint-stale')
                    platformPlane?.wakeControlLoop();
                else
                    void platformPlane?.tryRecoverProvider().catch(() => undefined);
            },
            devPreviewHttp: (request, response) => this.devPreview?.handleHttpRequest(request, response) ?? false,
            devPreviewUpgrade: (request, socket, head) => this.devPreview?.handleUpgrade(request, socket, head) ?? false,
        }, {
            onPlatformReady: (connection, _principal, context) => {
                this.log("info", "platform business authenticated mode=" + context.mode);
                pending?.sendSnapshotTo(connection, context.mode === "shared" ? (id) => this.platformCanRead(connection, id) : undefined);
                this.push?.recheck();
                if (context.mode === "exclusive")
                    this.deviceControl?.connect(this.deviceConnection(connection));
            },
            authorizeResponse: (_connection, frame) => this.responseFences.get(frame)?.(),
            onRequest: (connection, frame) => this.handleRequest(connection, frame),
            onClose: (connection, code) => this.onConnectionClosed(connection, code),
            onDeviceRes: (connection, frame) => { this.deviceTools?.onClientRes(frame, connection.id); this.deviceControl?.onClientRes(frame, connection.id); },
            onDeviceControlEvent: (connection, frame) => { void this.deviceControl?.onEvent(frame, connection.id).catch(() => this.log("warn", "device control event rejected")); },
            onDeviceResult: (connection, frame) => this.deviceTools?.onResult(frame, connection.id),
            onDeviceProgress: (_connection, frame) => {
                this.log("info", "device progress seq=" + frame.seq);
            },
        }, (level, message) => this.log(level, message));
        this.transport = transport;
        const started = await transport.start();
        this.boundBridgePort = started.port;
        this.wsUrl = started.wsUrl;
        // The business WS URL only exists after the listener binds, so report the
        // endpoint now: the platform plane needs it to register a fixed-owner host
        // (the gateway rejects a domain without the endpoint it fences). Skip when
        // there is no verified provider identity or no business endpoint was
        // advertised; a reporting failure is warn-only and must never block the
        // rest of start().
        // While the platform business path is not yet authorized the transport
        // advertises an empty `wsUrl`, but a verified provider still needs its
        // endpoint reported so the first fixed-owner claim can be fenced. In that
        // bootstrap case derive the endpoint from the bound listener instead.
        const providerPresent = platformPlane !== undefined
            && (platformPlane.providerIdentity !== undefined || this.platformTest?.coordinatedTest !== undefined);
        let endpointReport = platformBusinessEndpointReport({
            available: providerPresent,
            wsUrl: this.wsUrl,
            spkiFingerprint: tls.spkiFingerprint,
        });
        if (endpointReport === null && providerPresent && started.port !== undefined
            && tls.spkiFingerprint !== "" && started.listenAddress !== ""
            && started.listenAddress !== "0.0.0.0" && started.listenAddress !== "::") {
            const host = started.listenAddress.includes(":") ? "[" + started.listenAddress + "]" : started.listenAddress;
            endpointReport = {
                socketUrl: "wss://" + host + ":" + started.port + "/mobile/v3",
                tlsSpkiSha256B64: Buffer.from(tls.spkiFingerprint, "base64url").toString("base64"),
            };
        }
        // Advertise the derived endpoint even before business authorization is first
        // granted: the transport fixed its `wsUrl` at start() while
        // `businessAvailable` was still false, so mirror the reported socket here.
        // Actual admission is still decided per connection by `hasDomainAuthority()`.
        // Start native iroh QUIC v4 listener when platform plane is configured and native addon is present.
        let irohDescriptor = null;
        if (platformPlane !== undefined && process.env.CETUS_IROH_DISABLED !== "1") {
            try {
                const irohTransport = new IrohMobileTransport({
                    stateDir: join(this.dataDir, "iroh"),
                    ...(process.env.CETUS_IROH_RELAY_URL ? { relayUrl: process.env.CETUS_IROH_RELAY_URL } : {}),
                    handshakeDeps: () => platformPlane.handshakeDeps(),
                    admission: platformPlane.admission,
                    isPlatformAvailable: () => platformPlane.businessAvailable,
                    buildHostInfo: (context) => ({
                        hostId: this.hostId,
                        hostBootId: this.hostBootId,
                        bridgeVersion: BRIDGE_VERSION,
                        ...(this.hostDescriptor.dshVersion ? { dshVersion: this.hostDescriptor.dshVersion } : {}),
                        caps: [...this.platformCapabilities(context.mode === "shared", context)],
                    }),
                    onRequest: (connection, frame) => this.handleRequest(connection, frame),
                    onReady: (connection, _principal, context) => {
                        this.log("info", "iroh v4 authenticated mode=" + context.mode + " peer=" + connection.remoteEndpointId.slice(0, 12));
                        pending?.sendSnapshotTo(connection, context.mode === "shared" ? (id) => this.platformCanRead(connection, id) : undefined);
                        this.push?.recheck();
                    },
                    onClose: (connection, code) => this.onConnectionClosed(connection, code),
                    log: (level, message) => this.log(level, message),
                });
                irohDescriptor = await irohTransport.start();
                this.irohTransport = irohTransport;
            }
            catch (err) {
                this.log("warn", "iroh v4 transport unavailable (continuing): " + (err instanceof Error ? err.message : String(err)));
            }
        }
        let finalEndpointReport = endpointReport;
        if (finalEndpointReport !== null && irohDescriptor !== null) {
            finalEndpointReport = { ...finalEndpointReport, iroh: irohDescriptor };
        }
        else if (finalEndpointReport === null && providerPresent && irohDescriptor !== null) {
            finalEndpointReport = { socketUrl: "", tlsSpkiSha256B64: "", iroh: irohDescriptor };
        }
        if (finalEndpointReport !== null && this.wsUrl === "") {
            this.wsUrl = finalEndpointReport.socketUrl;
        }
        if (platformPlane !== undefined && finalEndpointReport !== null) {
            try {
                const botEndpoint = botDshTransport && finalEndpointReport.socketUrl ? botDshEndpointFor(finalEndpointReport.socketUrl, botDns) : null;
                await platformPlane.reportBusinessEndpoint(finalEndpointReport, botEndpoint ?? undefined);
            }
            catch (error) {
                this.log("warn", "platform business endpoint report failed");
            }
        }
        await this.startAdmin();
        if (this.config.platformControlEnabled !== false) {
            platformPlane?.startObservations(health => bridgeObservation({
                health, capabilities: this.capabilities(), ownerReady: owner.ready,
                mobile: transport.readyConnections().length > 0,
                bot: botDshTransport?.busy ?? false, task: botTaskTransport?.busy ?? false,
                pending: this.requirePending().botSnapshot().items,
                agents: () => this.optionalService('agents')?.list?.(),
                claims: () => this.taskResourceAdapter ? this.taskResourceAdapter.ledger.active().length > 0
                    : configTaskWrites || this.taskWritesEnabled ? undefined : false,
                setupPreview: this.stopEnvironmentSetup !== undefined,
            }));
        }
        this.maintenanceTimer = setInterval(() => {
            void platformPlane?.reportObservation();
            this.sessions?.maintainInternalWatches();
            this.attachments?.maintain();
            this.devPreview?.maintain();
        }, 30_000);
        this.maintenanceTimer.unref?.();
        this.startOwnerWithRetry();
        this.log("info", "tailnet bridge ready on port " + this.boundBridgePort);
    }
    initFiles(sessions, workspaceRoot) {
        const fs = this.optionalService('fs');
        if (!fs)
            return;
        if (typeof fs.resolve !== 'function' || typeof fs.lstat !== 'function' || typeof fs.readByteRange !== 'function'
            || typeof fs.stat !== 'function' || typeof fs.contains !== 'function' || typeof fs.processPath !== 'function') {
            this.log('warn', 'fs service lacks resolve/readByteRange/lstat/stat/contains/processPath: deliverable file reads withheld');
            return;
        }
        this.files = new FileService({ fs, sessions, workspaceRoot, limits: {
                chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, maxBytes: DEFAULT_LIMITS.fileMaxBytes,
                previewMaxBytes: DEFAULT_LIMITS.filePreviewMaxBytes, maxInFlight: DEFAULT_LIMITS.fileReadMaxInFlight,
                listMaxItems: DEFAULT_LIMITS.fileListMaxItems,
            }, log: (level, message) => this.log(level, message) });
        return fs;
    }
    initPending(sessions, workspaces, localOrigin) {
        const webServer = this.ctx.webServer;
        const personal = localOrigin !== undefined;
        const source = this.optionalService('typertGateway');
        if (!this.pendingFreshness && typeof source?.getPendingRemoteEvents === 'function' && typeof this.ctx.on === 'function') {
            this.pendingFreshness = new PendingFreshness(source, (event, handler, options) => this.ctx.on(event, handler, options));
        }
        const freshness = this.pendingFreshness;
        const owner = new OwnerEventClient({
            getOrigin: () => {
                if (!personal)
                    return webServer.getOrigin();
                if (localWebOrigin(this.ctx) !== localOrigin || this.localOrigin !== localOrigin || this.stopped)
                    throw new BridgeError('interaction/unavailable');
                return localOrigin;
            },
            authenticatedUrl: baseUrl => ownerEntry(this.ctx, webServer, baseUrl),
            log: (level, message) => this.log(level, message),
        }, {
            beforeStreamOpen: () => freshness?.beforeOpen(),
            onReady: info => {
                this.log('info', 'owner $events ready (generation ' + info.generation + ')');
                freshness?.onReady();
                pending.onOwnerReady({ clientId: info.clientId, generation: info.generation });
            },
            onWaterfall: frame => pending.onWaterfall(frame), onCancel: eventId => pending.onCancel(eventId),
            onDisconnect: reason => { freshness?.disconnect(); pending.onOwnerDisconnect(reason); },
        });
        const pending = new PendingManager({
            owner, userQuestions: this.ctx.userQuestions, sessions,
            activeAgent: id => this.optionalService('agents')?.get(id),
            broadcast: (frame, sessionId) => {
                if (personal) {
                    if (this.pending === pending)
                        for (const listener of this.directPending)
                            listener(frame, sessionId);
                    return;
                }
                for (const connection of this.transport?.readyConnections() ?? []) {
                    if (connection.platformAuthorization?.mode === 'shared') {
                        if (sessionId !== undefined)
                            pending.sendScoped(connection, frame, sessionId, id => this.platformCanRead(connection, id));
                    }
                    else
                        connection.send(frame);
                }
            },
            strictApprovalEvidence: personal || (this.config.platformOrigin !== undefined && this.config.platformId !== undefined),
            ...(freshness ? { claimFreshRequest: frame => freshness.claim(frame) } : {}),
            ...(personal ? { personal: true } : {
                ...(freshness ? { onReminder: (record, state, expiresAt) => this.publishPendingReminder(record, state, expiresAt) } : {}),
                onSessionPendingChange: (sessionId, state) => this.dispatchWatch?.onPendingChange(sessionId, state),
                watchSession: sessionId => {
                    void sessions.watchInternal(sessionId).catch(() => this.log('warn', 'cannot watch session for settlement evidence'));
                },
            }),
            sendTo: (connection, frame) => { connection.send(frame); },
            log: (level, message) => this.log(level, message),
            ...(workspaces.available ? { workspaceIdForSession: (sessionId) => workspaces.workspaceIdFor(sessionId) } : {}),
        });
        this.owner = owner;
        this.pending = pending;
        return { owner, pending };
    }
    async startAdmin() {
        const adminHost = this.config.adminHost ?? "127.0.0.1";
        if (!isLoopback(adminHost)) {
            this.log("error", "adminHost must be a loopback address; local admin disabled");
            return;
        }
        const admin = new AdminServer({
            info: async () => this.adminInfo(),
            debug: () => this.adminDebug(),
            token: () => this.adminToken,
            log: (level, message) => this.log(level, message),
        });
        this.admin = admin;
        try {
            await admin.start(adminHost, this.boundAdminPort);
            this.log("info", "loopback admin ready on port " + this.boundAdminPort);
        }
        catch {
            this.log("error", "loopback admin unavailable on port " + this.boundAdminPort + ". Check adminPort in the plugin configuration.");
        }
    }
    async initializeStore() {
        await mkdir(this.dataDir, { recursive: true });
        const store = new BridgeStore({ dataDir: this.dataDir });
        let data;
        try {
            data = await store.load();
            if (!validateTlsMaterial(data.tls).ok) {
                this.log("warn", "stored TLS material is invalid or expired; regenerating (existing phone pins become stale)");
                const hostName = data.host.hostName;
                const generated = await generateTlsMaterial(hostName, localTailnetAddresses());
                await store.mutate((state) => {
                    state.tls = { ...generated.material, createdAt: generated.material.createdAt };
                });
                data = store.current;
            }
        }
        catch (error) {
            if (!(error instanceof Error) || !/does not exist/.test(error.message))
                throw error;
            const identity = await generateEd25519Identity();
            const hostPubKey = b64urlEncode(identity.publicKey);
            const hostId = await deriveHostId(identity.publicKey);
            const hostName = this.config.hostName ?? "DSH Host";
            const generated = await generateTlsMaterial(hostName, localTailnetAddresses());
            const dataInit = newStoreData({
                host: {
                    hostId,
                    hostName,
                    publicKey: hostPubKey,
                    privateKey: b64urlEncode(identity.privateKey),
                    createdAt: nowMs(),
                },
                tls: generated.material,
            });
            await store.initialize(dataInit);
            data = store.current;
            this.log("info", "initialized bridge state");
        }
        // Persist the boot count so hostBootCount is observable across restarts.
        await store.mutate((state) => {
            state.hostBootCount += 1;
        });
        return store;
    }
    startOwnerWithRetry() {
        const owner = this.owner;
        if (owner === undefined || this.stopped)
            return;
        owner.start().catch(() => {
            this.log("warn", "owner $events client first connect failed, retrying in the background");
        });
    }
    async bindProviderOnce() {
        if (this.config.platformProviderEnabled !== true || !this.hostIdentity)
            return undefined;
        if (!this.config.platformHistoryRoot) {
            this.log("warn", "platform provider identity unavailable: platformHistoryRoot is not configured");
            return undefined;
        }
        try {
            return await bindPlatformProvider({
                root: this.config.platformHistoryRoot,
                reader: this.ctx,
                publicKey: this.hostIdentity.publicKey,
                hostId: this.hostId,
                bootId: this.hostBootId,
            });
        }
        catch (error) {
            this.log("warn", "platform provider identity unavailable");
            return undefined;
        }
    }
    /**
     * Build and start the platform plane when a trusted public HTTPS origin is
     * configured. Trust bootstrap is best-effort: a network failure halts new
     * platform authorization (the handshake then rejects with
     * `authority/unavailable`); it never prevents the `/mobile/v3` transport
     * from starting (upgrades then answer 503 until a provider is verified).
     */
    async startPlatformPlane() {
        const configuredOrigin = this.config.platformOrigin;
        const platformId = this.config.platformId;
        if (!configuredOrigin || !platformId || !this.hostIdentity)
            return undefined;
        const origin = parsePublicPlatformOrigin(configuredOrigin);
        if (!origin)
            throw new Error("bridge platformOrigin requires a public HTTPS DNS origin");
        let provider;
        if (this.config.platformProviderEnabled === true) {
            if (this.config.platformHistoryRoot) {
                // The provider row can be mounted by a later patch layer than this bridge
                // row, so its service may not exist at bridge start. Wait briefly for it
                // rather than permanently disabling the whole business plane.
                const deadline = Date.now() + 5000;
                while (this.ctx.get(serviceName) === undefined && Date.now() < deadline) {
                    await new Promise((resolve) => setTimeout(resolve, 25));
                }
            }
            provider = await this.bindProviderOnce();
        }
        const { taskBindingVerifier: _taskBindingVerifier, timelineBindingVerifier: _timelineBindingVerifier, taskResources: _taskResources, ...planeTest } = this.platformTest ?? {};
        const plane = new PlatformPlane({
            hostId: this.hostId,
            hostName: this.hostName,
            hostIdentity: this.hostIdentity,
            origin,
            platformId,
            dataDir: this.dataDir,
            dshVersion: this.hostDescriptor.dshVersion,
            bridgeVersion: BRIDGE_VERSION,
            log: (level, message) => this.log(level, message),
            ...(provider ? { provider } : {}),
            ...(this.config.platformProviderEnabled === true ? { rebindProvider: () => this.bindProviderOnce() } : {}),
            ...planeTest,
            taskDiscovery: this.taskDiscoveryEnabled,
            taskWrites: this.taskWritesEnabled,
            taskInteractions: this.taskModeActive && this.pending !== undefined,
            taskExports: this.taskModeActive && this.config.platformTaskExportsEnabled === true && this.files !== undefined,
            dispatchConfigMandatory: this.config.dispatchConfigMandatory === true,
            dispatchConfigRoute: this.dispatchConfigRoute,
            onRecipientRetired: (sessionId, accountId) => this.retireSessionRecipient(accountId, sessionId),
        });
        try {
            await plane.start();
        }
        catch (error) {
            this.log("warn", "platform plane start failed");
        }
        if (this.config.platformControlEnabled !== false) {
            plane.startNasReporting(this.nas);
            const initialPoll = plane.startControlLoop();
            if (plane.available) {
                let initialPollTimer;
                try {
                    await Promise.race([
                        initialPoll,
                        new Promise((_, reject) => {
                            initialPollTimer = setTimeout(() => reject(new Error("initial control poll timed out")), 2_000);
                            initialPollTimer.unref?.();
                        }),
                    ]);
                }
                catch {
                    this.log("warn", "initial platform control poll deferred");
                }
                finally {
                    if (initialPollTimer !== undefined)
                        clearTimeout(initialPollTimer);
                }
            }
            // Bounded keyset + trusted-time refresh so long-running planes do not rely on
            // a single boot-time bootstrap. Each refresh is independently fail-closed
            // (updateKeyset halts trust on a bad rotation; time falls back to untrusted).
            plane.startRefreshLoop();
        }
        return plane;
    }
    get taskDiscoveryConfigured() {
        return this.config.platformTaskDiscoveryEnabled === true || this.config.platformTaskWritesEnabled === true;
    }
    get taskDiscoveryEnabled() {
        return Boolean(this.taskInventory) || this.taskDiscoveryConfigured;
    }
    get taskWritesEnabled() {
        return Boolean(this.taskCommands) && this.platformTest?.taskWrites === true;
    }
    get taskModeActive() {
        return this.taskDiscoveryEnabled || this.taskWritesEnabled;
    }
    /** Bind refusal is advertised only when the configured writer can take a negotiated pre-create decision. */
    get bindRefusalEnabled() {
        return this.taskWritesEnabled && typeof this.taskCommands?.runNegotiatedBind === "function";
    }
    runTaskCommand(commands, scope, command, payload, statusOnly, actor) {
        if (scope.bindChannel && command.kind === "bind" && typeof commands.runNegotiatedBind === "function") {
            return commands.runNegotiatedBind(command, payload, statusOnly, scope.authorize, actor, scope.bindChannel);
        }
        return commands.run(command, payload, statusOnly, scope.authorize, actor);
    }
    get activeTaskInventory() {
        if (this.taskInventory)
            return this.taskInventory;
        if (this.taskDiscoveryConfigured && this.cordisTaskHost) {
            return (scope, args) => this.cordisTaskHost.discover(scope, args);
        }
        return undefined;
    }
    async handleTaskRequest(scope, frame) {
        scope.authorize();
        const lease = scope.taskLease?.payload;
        const args = frame.args;
        if (lease?.purpose === "task") {
            if (isBotTaskReadMethod(frame.method)) {
                const method = frame.method;
                // Exports stay unreachable unless the operator opted in; the plane also refuses their leases.
                if (method !== "task/pending" && this.config.platformTaskExportsEnabled !== true)
                    throw new BridgeError("permission/denied");
                if (lease.requestedCaps.length !== 1 || lease.requestedCaps[0] !== method
                    || !args || typeof args !== "object" || Array.isArray(args)
                    || (Object.getPrototypeOf(args) !== Object.prototype && Object.getPrototypeOf(args) !== null)
                    || Object.keys(args).sort().join(",") !== TASK_READ_ARG_KEYS[method]) {
                    throw new BridgeError("permission/denied");
                }
                let actor;
                try {
                    actor = taskActor(scope, args.scope);
                }
                catch {
                    throw new BridgeError("permission/denied");
                }
                if (actor.accountId !== lease.accountId || actor.nodeId !== lease.nodeId
                    || args.taskId !== lease.taskId || !validTaskId(args.sessionId)
                    || typeof args.bindingRevision !== "number" || !Number.isSafeInteger(args.bindingRevision) || args.bindingRevision < 1) {
                    throw new BridgeError("permission/denied");
                }
                const taskId = lease.taskId, sessionId = args.sessionId;
                // A cold target needs a fresh environment cut. Reject revoked grants before opening that cut.
                const admission = this.cordisTaskHost?.taskSessionReadState(actor, taskId, sessionId);
                if (admission === 'denied')
                    throw new BridgeError('permission/denied');
                if (admission === 'unavailable')
                    throw new BridgeError('authority/unavailable');
                const local = await this.captureLocalScope(sessionId, scope.authorize).catch(error => {
                    if (!this.cordisTaskHost)
                        throw error;
                    scope.authorize();
                    const state = this.cordisTaskHost.taskSessionReadState(actor, taskId, sessionId);
                    if (state === 'denied')
                        throw new BridgeError('permission/denied');
                    if (state === 'gone')
                        throw new BridgeError(TASK_READ_TARGET_GONE);
                    if (state === 'unavailable')
                        throw new BridgeError('authority/unavailable');
                    throw error;
                });
                // Read methods use the read-only binding gate: it outlives the execution/route expiry, and it separates a
                // definite authority failure (permission/denied) from a target that no longer exists (non-destructive).
                const requireReadable = () => {
                    local.check();
                    const state = this.cordisTaskHost
                        ? this.cordisTaskHost.taskSessionReadState(actor, taskId, sessionId, local.environment.identity)
                        : this.platformTest?.taskBindingVerifier?.(actor, taskId, sessionId) === true ? "readable" : "denied";
                    if (state === "readable")
                        return;
                    if (state === "gone")
                        throw new BridgeError(TASK_READ_TARGET_GONE);
                    if (state === "unavailable")
                        throw new BridgeError("authority/unavailable");
                    throw new BridgeError("permission/denied");
                };
                requireReadable();
                if (method === "task/pending") {
                    const value = this.requirePending().taskPendingHints(taskId, sessionId);
                    scope.authorize();
                    return makeResOk(frame.id, value);
                }
                // Every host step re-checks the connection and the task binding, so revocation stops a copy mid-way.
                const fileScope = {
                    deviceId: String(actor.deviceId),
                    bindingId: "task:" + taskId,
                    authorize: (target) => {
                        if (target !== sessionId)
                            throw new BridgeError("permission/denied");
                        scope.authorize();
                        requireReadable();
                    },
                };
                const exports = this.requireTaskExports();
                let value;
                if (method === "task/export/list") {
                    value = await exports.list(fileScope, { taskId, sessionId });
                }
                else {
                    const { source, sourceVersion, offset, length } = args;
                    if (!isExportSource(source) || typeof sourceVersion !== "string" || sourceVersion.length < 1 || sourceVersion.length > 256
                        || /[\u0000-\u001f]/.test(sourceVersion)
                        || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0
                        || typeof length !== "number" || !Number.isSafeInteger(length) || length < 1 || length > BOT_TASK_EXPORT_CHUNK_BYTES) {
                        throw new BridgeError("permission/denied");
                    }
                    value = await exports.chunk(fileScope, scope.connectionId ?? "task:" + taskId, { sessionId, source, sourceVersion, offset, length });
                }
                await local.recheck();
                requireReadable();
                return makeResOk(frame.id, value);
            }
            const commands = this.taskCommands;
            if (scope.taskWrites !== true || !commands)
                throw new BridgeError("permission/denied");
            if (lease.requestedCaps.length !== 1 || lease.requestedCaps[0] !== frame.method
                || !args || typeof args !== "object" || Array.isArray(args))
                throw new BridgeError("permission/denied");
            const keys = Object.keys(args).sort().join(",");
            const put = frame.method === "task/context/put";
            const statusMethod = frame.method === "task/status";
            const viaManifest = !put && keys === "command,manifest,scope";
            const digestOnly = statusMethod && keys === "command,scope";
            if (!(put ? keys === "command,manifest,part,scope" : viaManifest || digestOnly || keys === "command,payload,scope")) {
                throw new BridgeError("permission/denied");
            }
            let actor;
            try {
                actor = taskActor(scope, args.scope);
            }
            catch {
                throw new BridgeError("permission/denied");
            }
            const { command } = args;
            if (!isTaskCommand(command) || command.hostId !== lease.hostId || command.taskId !== lease.taskId
                || command.platformId !== actor.platformId || command.accountId !== actor.accountId || command.nodeId !== actor.nodeId
                || command.botId !== actor.botId || command.spaceId !== actor.spaceId
                || (!put && !statusMethod && frame.method !== (command.kind === "bind" ? "task/bind" : "task/submit"))) {
                throw new BridgeError("permission/denied");
            }
            if (put) {
                const value = this.putTaskContext(scope, actor, command, args.manifest, args.part);
                scope.authorize();
                return makeResOk(frame.id, value);
            }
            if (digestOnly) {
                const value = await this.runTaskCommand(commands, scope, command, undefined, true, actor);
                scope.authorize();
                return makeResOk(frame.id, value);
            }
            // A manifest replaces the inline payload only with a complete, verified buffer for this exact command.
            const payload = viaManifest ? this.takeTaskContext(scope, actor, command, args.manifest) : args.payload;
            try {
                if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Object.hasOwn(payload, "scope")
                    || platformCanonicalJson(payload.scope) !== platformCanonicalJson(actor)) {
                    throw new BridgeError("permission/denied");
                }
            }
            catch {
                throw new BridgeError("permission/denied");
            }
            const value = await this.runTaskCommand(commands, scope, command, payload, statusMethod, actor);
            scope.authorize();
            return makeResOk(frame.id, value);
        }
        const inventory = this.activeTaskInventory;
        if (!inventory || !lease || lease.purpose !== "discover" || frame.method !== "task/discover"
            || !lease.requestedCaps.includes(frame.method))
            throw new BridgeError("permission/denied");
        botDshArgs(args, "scope", "filter", "cursor", "limit");
        const filter = args.filter;
        if (!filter || typeof filter !== "object" || Array.isArray(filter))
            throw new BridgeError("protocol/bad-frame");
        taskActor(scope, args.scope);
        botDshArgs(filter, "hostId", "projectId", "versionFamily", "workspaceId", "sessionId");
        if (!Object.values(filter).every(validTaskId)
            || (filter.hostId !== undefined && filter.hostId !== lease.hostId) || (args.cursor !== undefined && !validTaskId(args.cursor))
            || typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50) {
            throw new BridgeError("permission/denied");
        }
        const value = await inventory(scope, args);
        scope.authorize();
        return makeResOk(frame.id, value);
    }
    /** Number of currently buffered chunked task contexts in memory (diagnostics/tests). */
    get activeTaskContextCount() {
        return this.taskContexts.size;
    }
    /** Active Bridge-native Plan 1 CordisTaskHost when task mode is configured (diagnostics/tests). */
    /**
     * M1-C: compose the P5 resource adapter from the synthetic test injection, adding the in-process DSH observer.
     * Undefined without the injection (the plugin entry never passes one). Throws when the assembly is refused.
     */
    composeTaskResourceClaims(host) {
        const options = this.platformTest?.taskResources;
        if (!options)
            return undefined;
        const workspaceRegistry = () => this.optionalService("workspaceRegistry");
        const runOf = (runId) => {
            const record = host()?.resourceClaimRecords().find(r => r.requestId === runId);
            return record && { sessionId: record.sessionId, settled: record.releasable };
        };
        return assembleSyntheticTaskResourceClaims({
            ...options,
            host: this.ctx,
            agents: () => this.optionalService("agents"),
            workspaceRegistry,
            observers: [
                createInProcessDshObserver({ host: this.ctx, workspaceRegistry, agents: () => this.optionalService("agents"), runOf }),
                ...(options.observers ?? []),
            ],
        });
    }
    get activeCordisTaskHost() {
        return this.cordisTaskHost;
    }
    /** Immediately purge buffered task contexts whose grant or policy revision is no longer active. */
    reconcileTaskContexts(policy) {
        const active = policy === undefined
            ? (this.platformPlane?.authority.unavailable === undefined ? this.platformPlane?.authority.effectivePolicy() ?? null : null)
            : policy;
        const planeTime = active ? this.platformPlane?.time() : undefined;
        let dropped = 0;
        const now = performance.now();
        for (const [key, entry] of this.taskContexts) {
            const member = active?.members.find(m => m.accountId === entry.accountId);
            const grant = active?.botHostGrants?.find(g => g.accountId === entry.accountId && g.nodeId === entry.nodeId);
            const timeValid = !planeTime || (planeTime.trusted && !!active && planeTime.now >= active.issuedAt && planeTime.now < active.expiresAt);
            const stillAuthorized = !!active && timeValid && active.mode === "exclusive"
                && active.hostStatus === "enabled" && active.hostApproval === "approved"
                && active.exclusiveOwnerAccountId === entry.accountId
                && active.policyRevision === entry.policyRevision
                && member?.status === "enabled"
                && !!grant && grant.grantEpoch === entry.grantEpoch;
            if (!stillAuthorized || now >= entry.deadline) {
                this.dropTaskContext(key);
                dropped++;
            }
        }
        return dropped;
    }
    taskContextKey(actor, command) {
        return taskHash([taskHash(actor), command.taskId, command.commandId]);
    }
    dropTaskContext(key) {
        const entry = this.taskContexts.get(key);
        if (!entry)
            return;
        clearTimeout(entry.timer);
        entry.context?.close();
        this.taskContexts.delete(key);
    }
    scheduleTaskContextExpiry(key, entry) {
        clearTimeout(entry.timer);
        const delayMs = Math.max(1, Math.ceil(entry.deadline - performance.now()));
        entry.timer = setTimeout(() => this.dropTaskContext(key), delayMs).unref();
    }
    taskTrustedNow(scope) {
        if (scope.trustedNow)
            return scope.trustedNow();
        if (this.platformPlane) {
            const t = this.platformPlane.time();
            if (!t.trusted)
                throw new BridgeError("permission/denied");
            return t.now;
        }
        if (this.platformTest?.now)
            return this.platformTest.now();
        throw new BridgeError("permission/denied");
    }
    /** Remaining lease/policy time on the trusted clock, projected onto the monotonic clock (never local wall clock). */
    taskContextDeadlines(scope, entry, nowMono) {
        const lease = scope.taskLease.payload;
        const trusted = this.taskTrustedNow(scope);
        if (trusted < lease.issuedAt || trusted >= lease.expiresAt)
            throw new BridgeError("permission/denied");
        const policy = this.platformPlane?.authority.unavailable === undefined ? this.platformPlane?.authority.effectivePolicy() : null;
        if (this.platformPlane && !policy)
            throw new BridgeError("permission/denied");
        const effectiveExpiresAt = policy ? Math.min(lease.expiresAt, policy.expiresAt) : lease.expiresAt;
        let remaining = Math.min(effectiveExpiresAt - trusted, lease.expiresAt - lease.issuedAt);
        if (scope.leaseRemainingMs)
            remaining = Math.min(remaining, scope.leaseRemainingMs());
        if (!(remaining > 0))
            throw new BridgeError("permission/denied");
        const leaseDeadline = nowMono + remaining;
        const deadline = Math.min(entry.created + TASK_CONTEXT_LIMITS.ttlMs, leaseDeadline);
        if (!(deadline > nowMono))
            throw new BridgeError("permission/denied");
        return { deadline, leaseDeadline };
    }
    putTaskContext(scope, actor, command, manifest, part) {
        if (!isContextManifest(manifest) || manifest.taskId !== command.taskId || manifest.digest !== command.payloadDigest) {
            throw new BridgeError("permission/denied");
        }
        const lease = scope.taskLease.payload;
        const now = performance.now();
        for (const [id, entry] of this.taskContexts)
            if (now >= entry.deadline)
                this.dropTaskContext(id);
        const key = this.taskContextKey(actor, command), quota = taskHash([actor.accountId, actor.nodeId]);
        let entry = this.taskContexts.get(key);
        // A new manifest on the same key releases the unfinished buffer at once. The owner must start again.
        if (entry && (entry.command !== taskHash(command) || entry.manifest !== taskHash(manifest)
            || entry.grantEpoch !== lease.botHostGrantEpoch || entry.policyRevision !== lease.policyRevision)) {
            this.dropTaskContext(key);
            throw new BridgeError("permission/denied");
        }
        if (!entry) {
            // Reclaim this pair's unfinished buffers whose last lease has ended before charging a new one.
            for (const [id, e] of this.taskContexts) {
                if (e.quota === quota && (now >= e.deadline || (now >= e.leaseDeadline && !e.complete)))
                    this.dropTaskContext(id);
            }
            const reserved = manifest.partCount * TASK_CONTEXT_LIMITS.partBytes;
            const live = [...this.taskContexts.values()], mine = live.filter(e => e.quota === quota);
            if (live.length >= TASK_CONTEXT_LIMITS.contexts || mine.length >= TASK_CONTEXT_LIMITS.perAccountNode
                || mine.reduce((sum, e) => sum + e.reserved, reserved) > TASK_CONTEXT_LIMITS.accountNodeBytes
                || live.reduce((sum, e) => sum + e.reserved, reserved) > TASK_CONTEXT_LIMITS.bytes) {
                // Capacity, not authority: the connection passed scope.authorize() and nothing was buffered.
                // Time and policy windows are checked after this, so a full Bridge may answer an out-of-window request this way.
                throw new BridgeError("transport/rate-limited");
            }
            const created = {
                quota, accountId: lease.accountId, nodeId: lease.nodeId, grantEpoch: lease.botHostGrantEpoch,
                policyRevision: lease.policyRevision, command: taskHash(command), manifest: taskHash(manifest),
                reserved, created: now, deadline: now, leaseDeadline: now, complete: false, check: scope.authorize,
            };
            const bounds = this.taskContextDeadlines(scope, created, now);
            created.deadline = bounds.deadline;
            created.leaseDeadline = bounds.leaseDeadline;
            created.context = new HostContext(manifest, () => {
                if (performance.now() >= created.deadline)
                    throw new BridgeError("permission/denied");
                created.check();
            }, TASK_CONTEXT_LIMITS.ttlMs);
            this.taskContexts.set(key, created);
            this.scheduleTaskContextExpiry(key, created);
            entry = created;
        }
        else {
            entry.check = scope.authorize;
            try {
                const bounds = this.taskContextDeadlines(scope, entry, now);
                entry.deadline = bounds.deadline;
                entry.leaseDeadline = bounds.leaseDeadline;
                this.scheduleTaskContextExpiry(key, entry);
            }
            catch (error) {
                this.dropTaskContext(key);
                throw error;
            }
        }
        try {
            const result = entry.context.put(part);
            entry.complete = result.verified;
            return result;
        }
        catch {
            // Any rejected part releases the slot and its bytes immediately.
            this.dropTaskContext(key);
            throw new BridgeError("permission/denied");
        }
    }
    takeTaskContext(scope, actor, command, manifest) {
        const lease = scope.taskLease.payload;
        const key = this.taskContextKey(actor, command), entry = this.taskContexts.get(key);
        this.taskContexts.delete(key);
        clearTimeout(entry?.timer);
        try {
            if (!entry || performance.now() >= entry.deadline || !isContextManifest(manifest)
                || entry.command !== taskHash(command) || entry.manifest !== taskHash(manifest)
                || entry.grantEpoch !== lease.botHostGrantEpoch || entry.policyRevision !== lease.policyRevision
                || manifest.digest !== command.payloadDigest)
                throw new BridgeError("permission/denied");
            entry.check = scope.authorize;
            const payload = entry.context.read();
            if (!payload || typeof payload !== "object" || Array.isArray(payload)
                || payload.contextId !== manifest.contextId)
                throw new BridgeError("permission/denied");
            return payload;
        }
        catch {
            throw new BridgeError("permission/denied");
        }
        finally {
            entry?.context?.close();
        }
    }
    personalHost;
    dispatchConfig;
    dispatchWatch;
    observations;
    observationHost(sessions) {
        return {
            resolve: (id) => sessions.resolveAgent(id),
            agent: (id) => this.optionalService('agents')?.get(id),
            flush: (session) => this.optionalService('sessions')?.flush?.(session),
        };
    }
    personalAuthorized(scope, botId) {
        const config = this.config.personalBot;
        const plane = this.platformPlane;
        if (this.stopped || this.taskModeActive || !plane?.businessAvailable || !config || config.hostApprovalRequired !== true
            || !config.projectRoot || !config.worktreeRoot || !botId || config.botId !== botId || this.hostId !== config.hostId
            || scope !== personalHostScope(config))
            return false;
        try {
            const time = plane.time();
            if (!time.trusted || !plane.authority.isLoaded || plane.authority.unavailable !== undefined
                || plane.authority.current.pendingRestrictionRevision !== undefined || plane.trust.isHalted())
                return false;
            const policy = plane.authority.effectivePolicy();
            return !!policy && policy.hostId === this.hostId && policy.hostStatus === 'enabled' && policy.hostApproval === 'approved'
                && policy.issuedAt <= time.now && time.now < policy.expiresAt && policy.mode === 'exclusive'
                && policy.exclusiveOwnerAccountId === config.accountId
                && policy.members.some(m => m.accountId === config.accountId && m.status === 'enabled')
                && policy.botHostGrants?.some(g => g.accountId === config.accountId && g.nodeId === config.nodeId
                    && g.grantEpoch === config.grantEpoch) === true;
        }
        catch {
            return false;
        }
    }
    timelineBindingAllowed(scope, binding) {
        return binding.bindingRevision > 0 && this.timelineOwnerAllowed(scope, binding);
    }
    timelineOwnerAllowed(scope, binding) {
        if (this.platformTest?.timelineBindingVerifier)
            return this.platformTest.timelineBindingVerifier(binding);
        const plane = this.platformPlane;
        if (!plane)
            return false;
        try {
            const time = plane.time();
            const policy = plane.authority.effectivePolicy();
            const registry = this.optionalService("workspaceRegistry");
            const workspace = registry?.resolveBySession(binding.sessionId);
            const grant = policy?.botHostGrants?.find(item => item.accountId === binding.accountId && item.nodeId === binding.nodeId);
            return time.trusted && plane.authority.isLoaded && plane.authority.unavailable === undefined
                && policy !== null && policy !== undefined && policy.hostId === binding.hostId
                && policy.policyRevision === binding.policyRevision && policy.mode === "exclusive"
                && policy.hostStatus === "enabled" && policy.hostApproval === "approved"
                && policy.exclusiveOwnerAccountId === binding.accountId
                && policy.issuedAt <= time.now && time.now < policy.expiresAt
                && binding.accountId === scope.accountId && binding.nodeId === scope.nodeId
                && binding.hostId === scope.hostId && binding.grantEpoch === scope.grantEpoch
                && grant?.grantEpoch === binding.grantEpoch
                && policy.members.some(item => item.accountId === binding.accountId && item.status === "enabled")
                && workspace?.id === binding.workspaceId;
        }
        catch {
            return false;
        }
    }
    workObservationScope(scope, { sessionId, work }) {
        const { accountId, nodeId, hostId, grantEpoch, timelineAuthEpoch: authEpoch, timelineLeaseId: leaseId, timelinePolicyRevision: policyRevision } = scope;
        const { botId, spaceId, threadId, workspaceId, botGrantEpoch, switchRevision } = work;
        if (work.detail && !scope.workDetailClient || !scope.workObserveClient || !scope.timelineScope || !scope.observeScope || !authEpoch || !leaseId || !policyRevision
            || !hostId || !grantEpoch)
            throw new BridgeError('capability/unavailable');
        const binding = { accountId, nodeId, botId, spaceId, threadId, hostId, grantEpoch, policyRevision, workspaceId, sessionId };
        // Neither negotiated digest on its own proves that the two grants address the same Bot and thread.
        const observe = taskHash([nodeId, accountId, botId, threadId, botGrantEpoch, hostId, grantEpoch, switchRevision]);
        const timeline = botDshTimelineScopeDigest({ ...binding, leaseId, authEpoch }, sha256Hex);
        if (scope.observeScope !== taskHash([authEpoch, observe]) || scope.timelineScope !== botDshTimelineConnectionScopeDigest(authEpoch, timeline, sha256Hex)) {
            throw new BridgeError('permission/denied');
        }
        const current = this.sessionLifetime(sessionId);
        const check = () => {
            scope.authorize();
            if (!current() || !this.timelineOwnerAllowed(scope, binding) || this.requireWorkspaces().archivedSessionIds().includes(sessionId)) {
                throw new BridgeError('permission/denied');
            }
            if (!this.collaboration.supports('session/timeline/get'))
                throw new BridgeError('capability/unavailable');
        };
        const verifyVisible = async () => {
            check();
            const visible = await this.controller.list({}, AbortSignal.timeout(5_000));
            check();
            if (!visible.items.some(item => item.sessionId === sessionId && item.origin !== 'subagent' && item.blank !== true)) {
                throw new BridgeError('session/not-found');
            }
        };
        return { check, verifyVisible, workspaceId, detail: work.detail,
            pending: (session, events, trace) => {
                check();
                return work.detail && this.owner?.ready && this.pendingFreshness?.available && this.pending
                    ? workPending(this.pending, session, events, trace, workspaceId, scope.trustedNow()) : undefined;
            },
            settlementRoot: (session) => {
                check();
                if (!work.detail || !this.owner?.ready || !this.pendingFreshness?.available || !this.pending || this.pending.botSnapshot().items.some(item => item.sessionId === sessionId))
                    return;
                return this.requireWorkspaces().localSessionEnvironment(sessionId, session)?.path;
            },
            authorize: (session, identity) => {
                check();
                const environment = this.requireWorkspaces().localSessionEnvironment(sessionId, session);
                if (environment?.identity !== identity || environment.workspaceId !== workspaceId)
                    throw new BridgeError('permission/denied');
                const service = this.optionalService('timeline');
                if (!service)
                    throw new BridgeError('capability/unavailable');
                return service;
            } };
    }
    get dispatchConfigRoute() {
        return this.config.personalBot ? "personal" : "ordinary";
    }
    checkDispatchRoute(scope, route) {
        const lease = scope.configLease?.payload;
        if (lease?.route !== route || (route === "personal" && !this.personalAuthorized(personalHostScope(scope), lease.botId))) {
            throw new BridgeError("permission/denied");
        }
    }
    dispatchHostDeps(sessions, authorize) {
        return {
            sessions,
            controller: this.ctx.sessionController,
            workspaces: this.requireWorkspaces(),
            agent: id => this.optionalService("agents")?.get(id),
            agents: () => this.optionalService("agents")?.list?.() ?? [],
            pending: id => this.requirePending().botSnapshot().items.some(item => item.sessionId === id),
            jobs: id => this.optionalService("jobs")?.list(id),
            flush: session => this.optionalService("sessions")?.flush?.(session),
            approval: session => {
                const presets = this.optionalService("permissionPresets");
                const mode = presets?.current(session);
                if (!presets || (mode !== "read-only" && mode !== "workspace-write"))
                    return false;
                const spec = presets.resolve(mode);
                return spec.sandbox === mode && spec.approval === "ask"
                    && typeof this.optionalService("approval")?.request === "function";
            },
            authorize,
        };
    }
    async handleBotDshRequest(scope, frame) {
        if (this.taskModeActive || scope.taskLease)
            throw new BridgeError("permission/denied");
        scope.authorize();
        const mandatory = Boolean(this.config.dispatchConfigMandatory || scope.configMandatory);
        if (mandatory && (!this.config.dispatchConfigEnabled || !scope.configScope || !scope.configLease)) {
            throw new BridgeError("permission/denied");
        }
        if (frame.method === BOT_DSH_KNOWLEDGE_METHOD || scope.knowledgeScope) {
            if (frame.method !== BOT_DSH_KNOWLEDGE_METHOD || !this.config.dispatchConfigEnabled || !scope.knowledgeScope
                || !scope.configScope || !scope.configLease)
                throw new BridgeError("capability/unavailable");
            this.checkDispatchRoute(scope, this.dispatchConfigRoute);
            const reply = await this.knowledgeHost.handle(scope, frame.args);
            scope.authorize();
            return makeResOk(frame.id, reply);
        }
        const sessions = this.requireSessions();
        // CET-055 `dispatch/config-v1` exact route-separated dispatch before legacy method table.
        if (isBotDshConfigMethod(frame.method)) {
            if (this.config.dispatchConfigEnabled !== true || !scope.configScope || !scope.configLease) {
                throw new BridgeError("capability/unavailable");
            }
            const expectedRoute = this.dispatchConfigRoute;
            if (!isBotDshConfigAllowedForRoute(expectedRoute, frame.method))
                throw new BridgeError("permission/denied");
            this.checkDispatchRoute(scope, expectedRoute);
            const service = this.dispatchConfig ??= new DispatchConfigService(this.dataDir);
            const hostDeps = this.dispatchHostDeps(sessions, () => {
                scope.authorize();
                this.checkDispatchRoute(scope, expectedRoute);
            });
            const deps = { ctx: this.ctx, ...hostDeps };
            if (expectedRoute === "personal" && frame.method === "dispatch/send") {
                deps.readPersonalCursor = async (_s, sessionId) => {
                    const grant = this.config.personalBot;
                    const host = this.personalHost ??= new PersonalHost(this.dataDir);
                    const reply = await host.control(personalHostScope(scope), grant, { botId: grant.botId, action: "observe", sessionId }, hostDeps);
                    return "observation" in reply && !reply.observation.nativePending
                        && !["waiting", "running", "conflict", "unknown"].includes(reply.observation.state) ? reply.observation.cursor : undefined;
                };
            }
            let cfgValue;
            if (frame.method === "dispatch/catalog")
                cfgValue = await service.catalog(scope, frame.args, deps);
            else if (frame.method === "dispatch/open")
                cfgValue = await service.open(scope, frame.args, deps);
            else if (frame.method === "dispatch/send")
                cfgValue = await service.send(scope, frame.args, deps);
            else if (frame.args && typeof frame.args === 'object' && Object.hasOwn(frame.args, 'files')) {
                if (!scope.workDetailClient || expectedRoute !== 'ordinary' || Object.keys(frame.args).length !== 1
                    || !scope.configLease.payload.allowedMethods.includes('dispatch/inspect'))
                    throw new BridgeError('capability/unavailable');
                const authorized = (sessionId) => {
                    scope.authorize();
                    this.checkDispatchRoute(scope, 'ordinary');
                    const plane = this.platformPlane, policy = plane?.authority.effectivePolicy(), time = plane?.time();
                    return !!time?.trusted && !!plane?.businessAvailable && !this.stopped && !this.taskModeActive
                        && !!this.files?.available && policy?.mode === 'exclusive' && policy.exclusiveOwnerAccountId === scope.accountId
                        && policy.issuedAt <= time.now && time.now < policy.expiresAt && policy.hostId === scope.hostId
                        && policy.policyRevision === scope.configLease?.payload.policyRevision
                        && policy.members.some(m => m.accountId === scope.accountId && m.status === 'enabled')
                        && !this.requireWorkspaces().archivedSessionIds().includes(sessionId);
                };
                cfgValue = await inspectOriginalFiles(scope, frame.args.files, service, deps, this.requireFiles(), authorized);
            }
            else
                cfgValue = await service.inspect(scope, frame.args, deps);
            scope.authorize();
            return makeResOk(frame.id, cfgValue);
        }
        if (isBotDshDispatchWatchMethod(frame.method)) {
            if (this.config.dispatchConfigEnabled !== true || !this.dispatchWatch || !scope.configScope || !scope.configLease) {
                throw new BridgeError("capability/unavailable");
            }
            const expectedRoute = this.dispatchConfigRoute;
            if (!scope.configLease.payload.allowedMethods?.includes("dispatch/inspect"))
                throw new BridgeError("permission/denied");
            const authorizeWatch = () => {
                scope.authorize();
                this.checkDispatchRoute(scope, expectedRoute);
            };
            authorizeWatch();
            if (frame.method === "dispatch/unwatch") {
                return makeResOk(frame.id, this.dispatchWatch.unregister(scope, frame.args));
            }
            const service = this.dispatchConfig ??= new DispatchConfigService(this.dataDir);
            const reply = this.dispatchWatch.register(scope, frame.args, (owner, dispatchId, attemptId, sendRequestId, sessionId) => service.verifyWatchTarget(owner, dispatchId, attemptId, sendRequestId, sessionId, { ctx: this.ctx, ...this.dispatchHostDeps(sessions, authorizeWatch) }), authorizeWatch);
            authorizeWatch();
            return makeResOk(frame.id, reply);
        }
        if (!BOT_DSH_METHOD_SET.has(frame.method))
            throw new BridgeError("protocol/unknown-method");
        const method = frame.method;
        const args = frame.args;
        const listScope = { key: JSON.stringify([scope.accountId, scope.nodeId, scope.hostId, scope.connectionId]),
            connectionId: scope.connectionId, authorizationRevision: scope.grantEpoch ?? 0,
            canRead: () => true, authorize: scope.authorize };
        let value;
        if (this.config.personalBot && ['session/create', 'session/send', 'session/stop'].includes(method)) {
            throw new BridgeError('permission/denied');
        }
        if (mandatory && (method === "session/create" || method === "session/send")) {
            throw new BridgeError("permission/denied");
        }
        switch (method) {
            case "session/timeline/summary": {
                if (!scope.timelineScope || !scope.timelineLeaseId || !scope.timelineAuthEpoch || !scope.timelinePolicyRevision) {
                    throw new BridgeError("capability/unavailable");
                }
                botDshArgs(args, "schemaVersion", "taskId", "attemptId", "sourceRef", "binding");
                const request = parseDshTimelineSummaryRequest({ schemaVersion: 1, ...args });
                if (!request || request.binding.accountId !== scope.accountId || request.binding.nodeId !== scope.nodeId
                    || request.binding.hostId !== scope.hostId || request.binding.grantEpoch !== scope.grantEpoch
                    || request.binding.policyRevision !== scope.timelinePolicyRevision || !scope.hostId || scope.grantEpoch === undefined
                    || scope.timelineScope !== botDshTimelineConnectionScopeDigest(scope.timelineAuthEpoch, botDshTimelineScopeDigest({
                        leaseId: scope.timelineLeaseId, accountId: request.binding.accountId, nodeId: request.binding.nodeId,
                        botId: request.binding.botId, spaceId: request.binding.spaceId, threadId: request.binding.threadId,
                        hostId: request.binding.hostId, grantEpoch: request.binding.grantEpoch,
                        policyRevision: request.binding.policyRevision, authEpoch: scope.timelineAuthEpoch,
                    }, sha256Hex), sha256Hex) || !this.timelineBindingAllowed(scope, request.binding))
                    throw new BridgeError("permission/denied");
                value = await this.collaboration.readTimelineSummary({ sessionId: request.binding.sessionId, taskId: request.taskId,
                    attemptId: request.attemptId, treeId: request.binding.treeId, binding: request.binding }, { authorize: scope.authorize, archived: id => this.workspaces?.archivedSessionIds().includes(id) === true,
                    accountId: scope.accountId, signal: AbortSignal.timeout(10_000), verifyTimelineBinding: binding => {
                        if (!this.timelineBindingAllowed(scope, binding))
                            throw new BridgeError("permission/denied");
                    } });
                break;
            }
            case "session/timeline/locate": {
                if (!scope.timelineScope || !scope.timelineLeaseId || !scope.timelineAuthEpoch || !scope.timelinePolicyRevision) {
                    throw new BridgeError("capability/unavailable");
                }
                botDshArgs(args, "schemaVersion", "binding");
                const request = parseDshTimelineLocateRequest({ schemaVersion: 1, ...args });
                if (!request || request.binding.accountId !== scope.accountId || request.binding.nodeId !== scope.nodeId
                    || request.binding.hostId !== scope.hostId || request.binding.grantEpoch !== scope.grantEpoch
                    || request.binding.policyRevision !== scope.timelinePolicyRevision || !scope.hostId || scope.grantEpoch === undefined
                    || scope.timelineScope !== botDshTimelineConnectionScopeDigest(scope.timelineAuthEpoch, botDshTimelineScopeDigest({
                        leaseId: scope.timelineLeaseId, accountId: request.binding.accountId, nodeId: request.binding.nodeId,
                        botId: request.binding.botId, spaceId: request.binding.spaceId, threadId: request.binding.threadId,
                        hostId: request.binding.hostId, grantEpoch: request.binding.grantEpoch,
                        policyRevision: request.binding.policyRevision, authEpoch: scope.timelineAuthEpoch,
                    }, sha256Hex), sha256Hex) || !this.timelineBindingAllowed(scope, request.binding))
                    throw new BridgeError("permission/denied");
                value = await this.collaboration.locateTimeline({ sessionId: request.binding.sessionId, binding: request.binding }, {
                    authorize: scope.authorize,
                    archived: id => this.workspaces?.archivedSessionIds().includes(id) === true,
                    accountId: scope.accountId,
                    signal: AbortSignal.timeout(10_000),
                    verifyTimelineBinding: binding => {
                        if (!this.timelineBindingAllowed(scope, binding))
                            throw new BridgeError("permission/denied");
                    },
                });
                break;
            }
            case 'personal/control': {
                const request = parsePersonalHostRequest(args);
                const grant = this.config.personalBot;
                if (!request || !grant)
                    throw new BridgeError('permission/denied');
                if (scope.configLease && (scope.configLease.payload.route !== 'personal' || scope.configLease.payload.botId !== request.botId)) {
                    throw new BridgeError('permission/denied');
                }
                // Under mandatory dispatch-config policy, legacy personal writes cannot bypass dispatch/open or dispatch/send.
                if (mandatory && (request.action === 'open' || request.action === 'send' || request.action === 'workspace')) {
                    throw new BridgeError('permission/denied');
                }
                const identity = personalHostScope(scope);
                const authorize = () => {
                    scope.authorize();
                    if (!this.personalAuthorized(identity, request.botId))
                        throw new BridgeError('permission/denied');
                };
                authorize();
                if (request.action === 'discover') {
                    const workspaces = this.requireWorkspaces();
                    const { defaultWorkspaceId } = workspaces.list([]);
                    value = defaultWorkspaceId && workspaces.localWorkspaceEnvironment(defaultWorkspaceId) ? { personal: true, defaultWorkspaceId } : { personal: true };
                    break;
                }
                value = await botDshWrite(async () => {
                    const host = this.personalHost ??= new PersonalHost(this.dataDir);
                    return host.control(identity, grant, request, {
                        ...this.dispatchHostDeps(sessions, authorize),
                        lookupConfigIntent: this.config.dispatchConfigEnabled === true
                            ? (sendRequestId, targetSessionId, environmentIdentity) => {
                                if (typeof scope.hostId !== "string" || typeof scope.grantEpoch !== "number")
                                    return undefined;
                                const svc = this.dispatchConfig ??= new DispatchConfigService(this.dataDir);
                                return svc.lookupPersonalIntent(personalConfigOwnerKey(scope.accountId, scope.nodeId, grant.botId, scope.hostId, scope.grantEpoch), targetSessionId, sendRequestId, environmentIdentity);
                            }
                            : undefined,
                    });
                });
                authorize();
                break;
            }
            case "workspace/list": {
                botDshArgs(args);
                const workspaces = this.requireWorkspaces();
                const visible = await sessions.listVisible(listScope);
                scope.authorize();
                value = workspaces.list(visible);
                break;
            }
            case "session/list": {
                botDshArgs(args, "archived");
                const archived = parseArchivedFilter(args);
                const result = await sessions.list(archived === undefined ? {} : { archived }, listScope);
                value = { items: result.items.map(botDshSummary) };
                break;
            }
            case "session/list/page": {
                botDshArgs(args, "archived", "workspaceId", "query", "cursor", "limit");
                const archived = parseArchivedFilter(args);
                const result = await sessions.listPage({
                    ...(archived === undefined ? {} : { archived }),
                    ...(args.workspaceId === undefined ? {} : { workspaceId: requireString(args, "workspaceId") }),
                    ...(args.query === undefined ? {} : { query: optionalString(args, "query") }),
                    ...(args.cursor === undefined ? {} : { cursor: requireString(args, "cursor") }),
                    ...(args.limit === undefined ? {} : { limit: optionalNumber(args, "limit") }),
                }, listScope);
                value = { ...result, items: result.items.map(botDshSummary) };
                break;
            }
            case "session/search": {
                botDshArgs(args, "query", "archived", "cursor");
                const archived = parseArchivedFilter(args);
                const result = await sessions.search({ query: requireString(args, "query"), ...(archived === undefined ? {} : { archived }),
                    ...(args.cursor === undefined ? {} : { cursor: requireString(args, "cursor") }) }, { ...listScope, fullAccess: true });
                value = { ...result, items: result.items.map(botDshSummary) };
                break;
            }
            case "session/history": {
                botDshArgs(args, "sessionId", "throughSeq", "beforeSeq", "maxMessages");
                const throughSeq = optionalNumber(args, "throughSeq");
                const beforeSeq = optionalNumber(args, "beforeSeq");
                const maxMessages = optionalNumber(args, "maxMessages") ?? 20;
                if ((throughSeq ?? 0) < 0 || (beforeSeq ?? 0) < 0 || maxMessages < 1 || maxMessages > 100) {
                    throw new BridgeError("protocol/args-invalid");
                }
                const page = await sessions.page({ sessionId: requireString(args, "sessionId"), maxMessages,
                    ...(throughSeq === undefined ? {} : { throughSeq }), ...(beforeSeq === undefined ? {} : { beforeSeq }) });
                value = { records: botDshHistory(page.records), hasMore: page.hasMore };
                break;
            }
            case "session/activity": {
                botDshArgs(args, "sessionId");
                const activity = await this.activity.list({ sessionId: requireString(args, "sessionId") }, listScope);
                value = { ...activity, support: { ...activity.support, jobOutput: false, jobKill: false },
                    jobs: activity.jobs.map(({ detail: _detail, progress: _progress, ...job }) => job) };
                break;
            }
            case "session/settings/get":
                botDshArgs(args, "sessionId");
                value = await this.requireControls().get({ sessionId: requireString(args, "sessionId") }, scope.authorize);
                break;
            case "pending/snapshot":
                botDshArgs(args);
                value = this.requirePending().botSnapshot();
                break;
            case "session/create": {
                botDshArgs(args, "workspaceId", "cwd", "title");
                const explicitWorkspace = optionalString(args, "workspaceId");
                const cwd = optionalString(args, "cwd");
                const title = optionalString(args, "title");
                if ((explicitWorkspace === undefined) === (cwd === undefined)) {
                    throw new BridgeError("protocol/args-invalid", "select exactly one registered workspaceId or cwd");
                }
                if (title !== undefined && (title.trim().length === 0 || title.length > 256 || /[\p{Cc}\p{Cs}]/u.test(title))) {
                    throw new BridgeError("protocol/args-invalid", "invalid session title");
                }
                const workspaces = this.requireWorkspaces();
                const workspaceId = cwd === undefined ? explicitWorkspace : workspaces.idForRegisteredPath(cwd);
                const created = await botDshWrite(() => this.createLocalSession({ workspaceId }, true, scope.authorize));
                if (title === undefined)
                    value = { sessionId: created.sessionId, workspaceId };
                else {
                    scope.authorize();
                    try {
                        const renamed = await sessions.rename({ sessionId: created.sessionId, title }, scope.authorize);
                        value = { sessionId: created.sessionId, workspaceId, title: renamed.title };
                    }
                    catch {
                        scope.authorize();
                        throw new BridgeError("operation/unknown", "session created but title not confirmed", { sessionId: created.sessionId });
                    }
                }
                break;
            }
            case 'coord/observe': {
                if (!scope.observeScope || this.config.personalBot)
                    throw new BridgeError('permission/denied');
                const observations = this.observations ??= new DispatchObservation(this.dataDir);
                const request = parseDshWorkObserveRequest(args);
                if (request) {
                    const work = this.workObservationScope(scope, request);
                    value = await observations.read(scope, { sessionId: request.sessionId, requestId: request.requestId }, this.observationHost(sessions), work);
                    work.check();
                }
                else
                    value = await observations.read(scope, args, this.observationHost(sessions));
                break;
            }
            case "session/send": {
                botDshArgs(args, "sessionId", "requestId", "mode", "content");
                const send = parseSendArgs(args);
                if (send.mode !== "queue" || !send.content.every(part => part.type === "text")
                    || !args.content.every(part => Object.keys(part).length === 2)) {
                    throw new BridgeError("protocol/args-invalid", "Bot DSH sends support queued plain text");
                }
                const requestId = dispatchRpcId(scope, send.requestId);
                const local = await this.captureLocalScope(send.sessionId, scope.authorize);
                const content = send.content.flatMap(part => part.type === "text" ? [{ type: "text", text: part.text }] : []);
                if (scope.observeScope) {
                    if (content.length !== 1)
                        throw new BridgeError('protocol/args-invalid');
                    const observations = this.observations ??= new DispatchObservation(this.dataDir);
                    await observations.reserve(scope, { sessionId: send.sessionId, requestId: send.requestId }, content[0].text, this.observationHost(sessions), local.environment);
                    scope.authorize();
                }
                value = await botDshWrite(() => sessions.prompt({ sessionId: send.sessionId, requestId, mode: "queue", content }, local.check));
                break;
            }
            case "session/stop": {
                botDshArgs(args, "sessionId");
                const sessionId = requireString(args, "sessionId");
                value = await botDshWrite(() => sessions.cancel({ sessionId }, scope.authorize));
                break;
            }
        }
        scope.authorize();
        return makeResOk(frame.id, value);
    }
    async handleRequest(connection, frame) {
        const id = frame.id;
        if (this.store === undefined)
            return makeResError(id, new BridgeError("internal/bridge-error", "store not ready").toWire());
        const principal = connection.platformPrincipal;
        if (principal === undefined) {
            return makeResError(id, new BridgeError("protocol/not-authenticated", "platform principal required").toWire());
        }
        if (this.platformPlane === undefined) {
            return makeResError(id, new BridgeError("auth/role-forbidden", "platform admission denied: authority/unavailable").toWire());
        }
        const authorization = connection.platformAuthorization;
        if (authorization === undefined) {
            return makeResError(id, new BridgeError("protocol/not-authenticated", "platform authorization required").toWire());
        }
        const decision = this.platformPlane.admission.recheckConnection(authorization);
        if (!decision.admit) {
            return makeResError(id, new BridgeError("auth/role-forbidden", "platform admission denied: " + decision.code).toWire());
        }
        try {
            const args = frame.args;
            const shared = authorization.mode === "shared";
            if (isForgeMethod(frame.method) && (shared || !this.canUseForge(connection.platformContext))) {
                throw new BridgeError("permission/denied", "forge requires exclusive owner");
            }
            if (isTerminalMethod(frame.method) && (shared || !this.canUseTerminal(connection.platformContext))) {
                throw new BridgeError("permission/denied", "terminal requires exclusive owner");
            }
            if (shared && !PLATFORM_SHARED_METHODS.has(frame.method))
                throw new BridgeError("protocol/unknown-method");
            if (["control/catalog", "session/settings/get", "session/settings/update", "command/list", "command/execute", "skill/list"].includes(frame.method)
                && !connection.negotiatedCapabilities.includes(frame.method))
                throw new BridgeError("protocol/unsupported-capability");
            const guard = connection.capturePublicationGuard();
            if (isWorkspaceManagementMethod(frame.method)) {
                const method = frame.method;
                const context = connection.platformContext;
                const plane = this.platformPlane;
                const negotiated = connection.negotiatedCapabilities;
                const authorize = () => {
                    guard();
                    if (this.stopped || authorization.mode !== "exclusive" || !context || context.principal !== principal
                        || authorization.principal !== principal || connection.platformContext !== context
                        || connection.platformAuthorization !== authorization || this.platformPlane !== plane)
                        throw new BridgeError("permission/denied");
                    if (!this.managementMethods(context, negotiated).includes(method))
                        throw new BridgeError("protocol/unsupported-capability");
                };
                authorize();
                const list = this.platformListScope(connection);
                const check = () => { authorize(); list.authorize(); };
                this.responseFences.set(frame, check);
                const owner = sha256Hex(platformCanonicalJson([this.config.platformId, principal.hostId, principal.accountId,
                    principal.loginSessionId, principal.deviceId, principal.registrationId, principal.bindingId, principal.authEpoch,
                    plane.authority.effectivePolicy()?.fixedOwnerDomainId]));
                try {
                    const manager = this.workspaceManagement ??= new WorkspaceManagement(this.ctx, this.dataDir, () => new Set(this.requirePending().botSnapshot().items.map(item => item.sessionId)));
                    const value = await manager.request(method, args, { owner, negotiated, authorize: check, canRead: list.canRead,
                        budget: (this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes) - 256,
                        now: () => {
                            const time = plane.time();
                            if (!time.trusted)
                                throw new BridgeError("auth/time-untrusted");
                            return time.now;
                        } });
                    check();
                    return makeResOk(id, value);
                }
                catch (error) {
                    if (error instanceof BridgeError)
                        throw error;
                    throw new BridgeError("operation/unknown");
                }
                finally {
                    if (args.operationId !== undefined && !method.endsWith("/status"))
                        this.sessions?.invalidateList();
                }
            }
            let objectGuard = guard;
            const readCap = READ_CAPABILITIES.get(frame.method);
            if (readCap) {
                objectGuard = () => {
                    guard();
                    if (!connection.negotiatedCapabilities.includes(readCap)
                        || (readCap === 'session/history' && typeof this.ctx.sessionController?.events !== 'function')
                        || (readCap === CAP_SESSION_TURN_DIFF && !this.turnDiffs.available)
                        || ((readCap === CAP_WORKSPACE_TREE || readCap === CAP_WORKSPACE_GIT_DIFF) && !this.workspaceReview)) {
                        throw new BridgeError('protocol/unsupported-capability');
                    }
                };
                objectGuard();
                this.responseFences.set(frame, objectGuard);
            }
            if (frame.method === 'session/queue/update') {
                objectGuard = () => {
                    guard();
                    if (!connection.negotiatedCapabilities.includes(CAP_SESSION_QUEUE) || typeof this.ctx.sessionController?.updateQueue !== 'function') {
                        throw new BridgeError('protocol/unsupported-capability');
                    }
                };
                objectGuard();
            }
            const captureSession = (sessionId) => {
                if (!shared)
                    return objectGuard;
                const fence = this.platformSessionFence(connection, sessionId);
                const previous = objectGuard;
                objectGuard = () => { previous(); fence(); };
                this.responseFences.set(frame, objectGuard);
                return objectGuard;
            };
            const listScope = shared && PLATFORM_COLLECTION_METHODS.has(frame.method) ? this.platformListScope(connection) : undefined;
            if (listScope)
                this.responseFences.set(frame, listScope.authorize);
            if (shared && PLATFORM_SESSION_METHODS.has(frame.method)
                && !(frame.method === "skill/list" && args.sessionId === undefined && args.draft === true)) {
                captureSession(requireString(args, "sessionId"));
            }
            if (shared && frame.method === "session/reorder" && args.beforeSessionId !== undefined) {
                captureSession(requireString(args, "beforeSessionId"));
            }
            if (frame.method.startsWith('file/') && !frame.method.endsWith('/abort')) {
                const previous = objectGuard;
                const cap = frame.method.startsWith('file/preview/') ? CAP_FILE_PREVIEW
                    : frame.method.startsWith('file/resource/') ? CAP_FILE_RESOURCE : CAP_FILE;
                const generation = this.filePreviews?.generation;
                objectGuard = () => {
                    previous();
                    if (!connection.negotiatedCapabilities.includes(cap))
                        throw new BridgeError('protocol/unsupported-capability');
                    if (cap === CAP_FILE_PREVIEW && (!generation || generation !== this.filePreviews?.generation))
                        throw new BridgeError('file/unavailable');
                };
                objectGuard();
            }
            if (frame.method === "session/job/output" || frame.method === "session/job/kill") {
                const previous = objectGuard;
                objectGuard = () => {
                    previous();
                    const support = this.activity.support;
                    if (!connection.negotiatedCapabilities.includes(frame.method)
                        || !(frame.method === "session/job/output" ? support.jobOutput : support.jobKill))
                        throw new BridgeError("protocol/unsupported-capability");
                };
                objectGuard();
                this.responseFences.set(frame, objectGuard);
            }
            const local = ENVIRONMENT_METHODS.has(frame.method)
                ? await this.captureLocalScope(requireString(args, "sessionId"), objectGuard) : undefined;
            if (local) {
                objectGuard = local.check;
                this.responseFences.set(frame, objectGuard);
            }
            if (shared) {
                const handled = await this.handleSharedBusiness(connection, frame, captureSession);
                if (handled)
                    return handled;
                objectGuard();
            }
            const scopedAggregate = shared && ["session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder", "session/activity"].includes(frame.method)
                ? this.platformListScope(connection) : undefined;
            const organization = scopedAggregate && {
                canRead: scopedAggregate.canRead,
                authorize: () => { objectGuard(); scopedAggregate.authorize(); },
            };
            if (organization)
                this.responseFences.set(frame, organization.authorize);
            const attachmentFences = new Map();
            const attachmentScope = () => {
                if (!connection.negotiatedCapabilities.includes(CAP_ATTACHMENT) || this.attachments?.available !== true) {
                    throw new BridgeError("attachment/unavailable");
                }
                return { ...this.connectionScope(connection),
                    ...(shared ? { accountId: principal.accountId,
                        authorize: (sessionId) => {
                            guard();
                            let fence = attachmentFences.get(sessionId);
                            if (!fence) {
                                fence = captureSession(sessionId);
                                attachmentFences.set(sessionId, fence);
                            }
                            fence();
                        } } : { authorize: guard }),
                };
            };
            const fileScope = () => ({ ...this.connectionScope(connection), requireWorkspace: shared, authorize: objectGuard });
            switch (frame.method) {
                case "host/info":
                    return makeResOk(id, {
                        host: this.hostDescriptor,
                        caps: this.platformCapabilities(shared, connection.platformContext, connection.negotiatedCapabilities),
                        limits: { ...DEFAULT_LIMITS },
                        authEpoch: connection.authEpoch ?? 0,
                    });
                case "workspace/list": {
                    const workspaceService = this.requireWorkspaces();
                    return makeResOk(id, workspaceService.list(await this.requireSessions().listVisible(listScope), listScope?.canRead));
                }
                case "workspace/create":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().create({ path: requireString(args, "path") })));
                case "workspace/rename":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().rename({ workspaceId: requireString(args, "workspaceId"), title: requireString(args, "title") })));
                case "workspace/remove":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().remove({ workspaceId: requireString(args, "workspaceId") })));
                case "control/catalog":
                    return makeResOk(id, { ...await this.requireControls().catalog(), canManageWorkspaces: !shared && this.workspaces?.managementAvailable === true });
                case "command/list":
                    return makeResOk(id, await this.requireCommandCatalog().listCommands({ sessionId: requireString(args, "sessionId") }));
                case "skill/list":
                    return makeResOk(id, await this.requireCommandCatalog().listSkills(await this.skillListRequest(args)));
                case CAP_SESSION_REFERENCES: {
                    if (!connection.negotiatedCapabilities.includes(CAP_SESSION_REFERENCES))
                        throw new BridgeError("protocol/unsupported-capability");
                    const authorize = () => {
                        objectGuard();
                        if (connection.platformAuthorization?.mode !== "exclusive" || !this.canListSessionReferences(connection.platformContext)) {
                            throw new BridgeError("protocol/unsupported-capability");
                        }
                    };
                    authorize();
                    this.responseFences.set(frame, authorize);
                    const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(5_000)]);
                    return makeResOk(id, await this.sessionReferences.list(args, signal, authorize));
                }
                case "command/execute":
                case "session/settings/update": {
                    const { operationId, ...parameters } = args;
                    if (operationId !== undefined && !isPlatformBusinessOperationId(operationId))
                        throw new BridgeError("request/invalid");
                    let settingsDispatched = false;
                    try {
                        if (frame.method === "command/execute") {
                            return makeResOk(id, await this.requireCommandCatalog().execute(parameters, {
                                authorize: objectGuard, unknownOnError: true, requestScope: principal.accountId,
                            }));
                        }
                        const patch = parseSettingsPatch(parameters);
                        return makeResOk(id, await this.requireControls().update(patch, objectGuard, () => { settingsDispatched = true; }));
                    }
                    catch (error) {
                        if (settingsDispatched || error instanceof BridgeError && error.code === "operation/unknown") {
                            throw new BridgeError("operation/unknown", undefined, operationId === undefined ? undefined : { operationId });
                        }
                        throw error;
                    }
                }
                case "session/settings/get":
                    return makeResOk(id, await this.requireControls().get({ sessionId: requireString(args, "sessionId") }));
                case "session/list/page": {
                    const archived = parseArchivedFilter(args);
                    return makeResOk(id, await this.requireSessions().listPage({
                        ...(archived === undefined ? {} : { archived }),
                        ...(args.workspaceId === undefined ? {} : { workspaceId: requireString(args, "workspaceId") }),
                        ...(args.query === undefined ? {} : { query: optionalString(args, "query") }),
                        ...(args.cursor === undefined ? {} : { cursor: optionalString(args, "cursor") }),
                        ...(args.limit === undefined ? {} : { limit: optionalNumber(args, "limit") }),
                    }, listScope));
                }
                case "session/list": {
                    const archived = parseArchivedFilter(args);
                    return makeResOk(id, await this.requireSessions().list({ ...(archived === undefined ? {} : { archived }) }, listScope));
                }
                case "session/search": {
                    const archived = parseArchivedFilter(args);
                    if (!connection.negotiatedCapabilities.includes("session/search"))
                        throw new BridgeError("protocol/unsupported-capability");
                    const cursor = optionalString(args, "cursor");
                    const searchScope = listScope ?? { key: JSON.stringify([principal.accountId, principal.registrationId,
                            principal.loginSessionId, connection.id, connection.generation]), connectionId: connection.id,
                        authorizationRevision: principal.policyRevision, fullAccess: true, canRead: () => true, authorize: guard };
                    this.responseFences.set(frame, () => {
                        searchScope.authorize();
                        if (!connection.negotiatedCapabilities.includes('session/search') ||
                            !(shared ? this.sessions?.scopedSearchAvailable : this.sessions?.searchAvailable))
                            throw new BridgeError('capability/unavailable');
                    });
                    return makeResOk(id, await this.requireSessions().search({ query: requireString(args, "query"),
                        ...(archived === undefined ? {} : { archived }), ...(cursor === undefined ? {} : { cursor }) }, searchScope));
                }
                case "session/create": {
                    const cwd = optionalString(args, "cwd");
                    const agentPreset = optionalString(args, "agentPreset");
                    const explicitWorkspaceId = optionalString(args, "workspaceId");
                    const allowUngrouped = optionalBoolean(args, "allowUngrouped") === true;
                    if (explicitWorkspaceId !== undefined && cwd !== undefined) {
                        throw new BridgeError("protocol/args-invalid", "workspaceId and cwd are mutually exclusive");
                    }
                    const workspaceId = await this.resolveCreateWorkspace(explicitWorkspaceId, cwd, allowUngrouped);
                    return makeResOk(id, await this.createLocalSession({
                        ...(workspaceId === undefined ? {} : { workspaceId }),
                        ...(cwd === undefined ? {} : { cwd }),
                        ...(agentPreset === undefined ? {} : { agentPreset }),
                    }, false, guard));
                }
                case "session/rename":
                    return makeResOk(id, await this.requireSessions().rename({ sessionId: requireString(args, "sessionId"), title: requireString(args, "title") }));
                case "session/fork": {
                    const atSeq = optionalNumber(args, "atSeq");
                    const allowMigration = optionalBoolean(args, "allowMigration");
                    return makeResOk(id, await this.forkLocalSession({ sessionId: requireString(args, "sessionId"), ...(atSeq === undefined ? {} : { atSeq }), ...(allowMigration === undefined ? {} : { allowMigration }) }, false, objectGuard));
                }
                case "session/archive": {
                    const archiveSessionId = requireString(args, "sessionId");
                    this.pluginInteractions.revokeSession(archiveSessionId);
                    this.devPreview?.revokeSession(archiveSessionId);
                    const stopActivity = optionalBoolean(args, "stopActivity");
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().archiveSession({
                        sessionId: archiveSessionId,
                        ...(stopActivity === undefined ? {} : { stopActivity }),
                    }, organization)));
                }
                case "session/unarchive":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().unarchiveSession({ sessionId: requireString(args, "sessionId") }, organization)));
                case "session/pin":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().pinSession({ sessionId: requireString(args, "sessionId") }, organization)));
                case "session/unpin":
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().unpinSession({ sessionId: requireString(args, "sessionId") }, organization)));
                case "session/reorder": {
                    // Validate before the membership lookup: a malformed request must not
                    // trigger an upstream list call.
                    const sessionId = requireString(args, "sessionId");
                    const beforeSessionId = optionalString(args, "beforeSessionId");
                    const requestedWorkspaceId = optionalString(args, "workspaceId");
                    // Container membership is the COMPLETE membership (`show`), not the
                    // caller's current filter: the saved order has to be stable no matter
                    // which archive view the drag happened in, and a member the caller
                    // cannot see would otherwise be dropped from the container.
                    const containerSessions = await this.requireSessions().list({ archived: "show" });
                    objectGuard();
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().reorderSession({
                        sessionId,
                        ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
                        ...(requestedWorkspaceId === undefined ? {} : { workspaceId: requestedWorkspaceId }),
                    }, containerSessions.items, organization)));
                }
                case "session/turn-diff/summary":
                case "session/turn-diff/patch": {
                    if (!this.turnDiffs.available)
                        throw new BridgeError("protocol/unsupported-capability");
                    const context = this.previewContext(connection, CAP_SESSION_TURN_DIFF, objectGuard);
                    const generation = connection.generation;
                    const authorize = () => {
                        context.authorize();
                        if (connection.generation !== generation)
                            throw new BridgeError("protocol/not-authenticated");
                    };
                    this.responseFences.set(frame, authorize);
                    const maxBytes = Math.min(TURN_DIFF_LIMITS.patchBytes, (this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes) -
                        Buffer.byteLength(JSON.stringify(makeResOk(id, null))));
                    const value = frame.method === "session/turn-diff/summary"
                        ? this.turnDiffs.summary(parseTurnDiffArgs(args, false), maxBytes)
                        : await this.turnDiffs.patch(parseTurnDiffArgs(args, true), maxBytes, AbortSignal.any([connection.signal, AbortSignal.timeout(10_000)]));
                    await local.recheck();
                    authorize();
                    return makeResOk(id, value);
                }
                case "workspace/git-diff/summary":
                case "workspace/git-diff/patch": {
                    if (!this.workspaceReview)
                        throw new BridgeError("protocol/unsupported-capability");
                    const context = this.previewContext(connection, CAP_WORKSPACE_GIT_DIFF, objectGuard);
                    const generation = connection.generation;
                    const authorize = () => {
                        context.authorize();
                        if (connection.generation !== generation)
                            throw new BridgeError("protocol/not-authenticated");
                    };
                    this.responseFences.set(frame, authorize);
                    const maxBytes = Math.min(TURN_DIFF_LIMITS.patchBytes, (this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes) -
                        Buffer.byteLength(JSON.stringify(makeResOk(id, null))) - 64);
                    const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(WORKSPACE_REVIEW_LIMITS.gitTimeoutMs + 2_000)]);
                    const value = frame.method === "workspace/git-diff/summary"
                        ? await this.workspaceReview.gitDiffSummary(parseWorkspaceGitDiffSummaryArgs(args), maxBytes, signal, authorize)
                        : await this.workspaceReview.gitDiffPatch(parseWorkspaceGitDiffPatchArgs(args), maxBytes, signal, authorize);
                    await local.recheck();
                    authorize();
                    return makeResOk(id, value);
                }
                case "workspace/tree":
                case "workspace/file/read": {
                    if (!this.workspaceReview)
                        throw new BridgeError("protocol/unsupported-capability");
                    const context = this.previewContext(connection, CAP_WORKSPACE_TREE, objectGuard);
                    const generation = connection.generation;
                    const authorize = () => {
                        context.authorize();
                        if (connection.generation !== generation)
                            throw new BridgeError("protocol/not-authenticated");
                    };
                    this.responseFences.set(frame, authorize);
                    const maxBytes = (this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes) -
                        Buffer.byteLength(JSON.stringify(makeResOk(id, null))) - 64;
                    const value = frame.method === "workspace/tree"
                        ? await this.workspaceReview.tree(parseWorkspaceTreeArgs(args), maxBytes, authorize)
                        : await this.workspaceReview.readFile(parseWorkspaceFileReadArgs(args), maxBytes, authorize);
                    await local.recheck();
                    authorize();
                    return makeResOk(id, value);
                }
                case "session/attachment": {
                    if (!this.sessionAttachments.available)
                        throw new BridgeError("session/attachment-unavailable");
                    const generation = connection.generation;
                    const context = this.previewContext(connection, CAP_SESSION_ATTACHMENT, objectGuard);
                    const authorize = () => {
                        context.authorize();
                        if (!this.sessionAttachments.available)
                            throw new BridgeError("session/attachment-unavailable");
                        if (connection.generation !== generation || connection.deviceId !== context.scope.deviceId || connection.bindingId !== context.scope.bindingId) {
                            throw new BridgeError("protocol/not-authenticated");
                        }
                    };
                    this.responseFences.set(frame, authorize);
                    return makeResOk(id, await this.sessionAttachments.read({ ...context, generation, requestId: id, authorize }, parseSessionAttachmentArgs(args)));
                }
                case "session/history": {
                    const throughSeq = optionalNumber(args, "throughSeq");
                    if (throughSeq === undefined)
                        throw new BridgeError("protocol/args-invalid", "throughSeq is required");
                    const beforeSeq = optionalNumber(args, "beforeSeq");
                    const maxMessages = optionalNumber(args, "maxMessages");
                    const { records, hasMore } = await this.requireSessions().page({ sessionId: requireString(args, "sessionId"),
                        ...(throughSeq === Number.MAX_SAFE_INTEGER && beforeSeq === undefined ? {} : { throughSeq }), ...(beforeSeq === undefined ? {} : { beforeSeq }),
                        ...(maxMessages === undefined ? {} : { maxMessages }), ...(args.turnWindow === undefined ? {} : { turnWindow: args.turnWindow }) });
                    objectGuard();
                    return makeResOk(id, { records, hasMore });
                }
                case "session/send": {
                    const send = parseSendArgs(args);
                    // Attachments are resolved *before* the idempotency table in
                    // SessionService.prompt: the raw content (ids only) is what makes a
                    // retry hash identical, while DSH receives the resolved bytes/receipt.
                    const scope = send.content.some((part) => part.type !== "text") ? attachmentScope() : this.connectionScope(connection);
                    const content = this.resolveSendContent(send, scope);
                    return makeResOk(id, await this.requireSessions().prompt({
                        sessionId: send.sessionId,
                        requestId: send.requestId,
                        mode: send.mode,
                        content,
                        contentHashMaterial: send.content,
                        ...(send.clientTimeZone === undefined ? {} : { clientTimeZone: send.clientTimeZone }),
                    }, objectGuard));
                }
                case "session/stop":
                    return makeResOk(id, await this.requireSessions().cancel({ sessionId: requireString(args, "sessionId") }, objectGuard));
                case "session/goal/get":
                    return makeResOk(id, await this.goals.get({ sessionId: requireString(args, "sessionId") }));
                case "session/goal/update":
                    return makeResOk(id, await this.goals.update(parseSessionGoalUpdateArgs(args), objectGuard));
                case "session/queue/update": {
                    const action = parseQueueAction(args);
                    return makeResOk(id, await this.requireSessions().updateQueue({
                        sessionId: requireString(args, "sessionId"),
                        itemId: requireString(args, "itemId"),
                        action,
                    }, objectGuard));
                }
                case "session/subscribe": {
                    if (args.turnWindow !== undefined)
                        throw new BridgeError("protocol/args-invalid");
                    const sessionId = requireString(args, "sessionId");
                    const assistantStream = optionalBoolean(args, "assistantStream");
                    const maxMessages = optionalNumber(args, "maxMessages");
                    const value = await this.requireSessions().subscribe(connection, {
                        sessionId,
                        ...(assistantStream === undefined ? {} : { assistantStream }),
                        ...(maxMessages === undefined ? {} : { maxMessages }),
                        ...(connection.negotiatedCapabilities.includes(CAP_SESSION_RESUME) && isSessionResume(args.resume) && { resume: args.resume }),
                    }, objectGuard);
                    return makeResOk(id, value);
                }
                case "session/unsubscribe":
                    return makeResOk(id, this.requireSessions().unsubscribe(connection.id, requireString(args, "subId")));
                case "session/activity":
                    return makeResOk(id, await this.activity.list({ sessionId: requireString(args, "sessionId") }, organization));
                case CAP_SESSION_TIMELINE_OVERVIEW:
                case "session/timeline/get":
                case "session/timeline/update":
                case "session/team/get":
                case "session/team/update":
                case "session/activity/send": {
                    const authorize = () => {
                        objectGuard();
                        if (connection.platformAuthorization?.mode !== "exclusive" || connection.platformContext?.principal.accountId !== principal.accountId) {
                            throw new BridgeError("permission/denied", undefined, { reason: "not-exclusive" });
                        }
                        const rejection = this.collaborationRejection(connection.platformContext, frame.method, connection.negotiatedCapabilities);
                        if (rejection) {
                            this.log("warn", `${frame.method} rejected code=${rejection.code} reason=${String(rejection.details?.reason ?? "unknown")}`);
                            throw rejection;
                        }
                    };
                    const captureLocal = async () => {
                        objectGuard = (await this.captureLocalScope(requireString(args, 'sessionId'), objectGuard)).check;
                    };
                    authorize();
                    const overview = frame.method === CAP_SESSION_TIMELINE_OVERVIEW ? this.platformListScope(connection) : undefined;
                    const checked = new Set();
                    if (overview) {
                        const previous = objectGuard;
                        objectGuard = () => {
                            previous();
                            overview.authorize();
                            for (const id of checked)
                                if (!overview.canRead(id) || this.workspaces?.archivedSessionIds().includes(id)) {
                                    throw new BridgeError("session/not-found");
                                }
                        };
                    }
                    else if (frame.method === "session/timeline/get" || frame.method === "session/timeline/update") {
                        const sessionFence = this.platformSessionFence(connection, requireString(args, "sessionId"));
                        objectGuard = () => { guard(); sessionFence(); };
                    }
                    if (frame.method === 'session/timeline/update' || frame.method === 'session/team/update') {
                        await captureLocal();
                        authorize();
                    }
                    this.responseFences.set(frame, authorize);
                    const value = await this.collaboration.request(frame.method, args, {
                        authorize, accountId: principal.accountId, signal: connection.signal,
                        canRead: id => {
                            if (!overview?.canRead(id))
                                return false;
                            checked.add(id);
                            return true;
                        },
                        captureBlankTeamRead: captureLocal,
                        captureSubagent: async (children) => {
                            authorize();
                            const root = requireString(args, 'sessionId');
                            const targets = [root, ...children].map(id => this.sessionLifetime(id));
                            const current = await captureSubagentEnvironment(this.ctx, root, children);
                            const check = () => {
                                authorize();
                                if (!current() || !targets.every(valid => valid()))
                                    throw new BridgeError('permission/denied');
                            };
                            check();
                            this.responseFences.set(frame, check);
                            return check;
                        },
                        archived: sessionId => this.workspaces?.archivedSessionIds().includes(sessionId) === true,
                    });
                    authorize();
                    return makeResOk(id, value);
                }
                case "session/activity/history": {
                    const childSessionId = requireString(args, "childSessionId");
                    if (shared)
                        captureSession(childSessionId);
                    const authorize = () => {
                        objectGuard();
                        if (!connection.negotiatedCapabilities.includes("session/activity/history") || !this.activity.canReadSubagentHistory) {
                            throw new BridgeError("protocol/unsupported-capability");
                        }
                    };
                    authorize();
                    const canRead = shared ? (relatedId) => {
                        try {
                            captureSession(relatedId)();
                            return true;
                        }
                        catch {
                            return false;
                        }
                    } : undefined;
                    const history = await this.activity.history({ sessionId: requireString(args, "sessionId"), childSessionId,
                        throughSeq: optionalNumber(args, "throughSeq"), beforeSeq: optionalNumber(args, "beforeSeq"), maxMessages: optionalNumber(args, "maxMessages"),
                    }, authorize, canRead);
                    authorize();
                    this.responseFences.set(frame, authorize);
                    return makeResOk(id, history);
                }
                case "session/job/output":
                    return makeResOk(id, await this.activity.output({ sessionId: requireString(args, "sessionId"), jobId: requireString(args, "jobId"), from: optionalNumber(args, "from"), maxBytes: optionalNumber(args, "maxBytes") }, objectGuard));
                case "session/job/kill":
                    return makeResOk(id, await this.activity.kill({ sessionId: requireString(args, "sessionId"), jobId: requireString(args, "jobId"), reason: optionalString(args, "reason") }, objectGuard));
                case "session/projections":
                    return makeResOk(id, await this.requireSessions().projections({ sessionId: requireString(args, "sessionId") }));
                default: {
                    const extensionResponse = await dispatchExtensionRpc({
                        shared,
                        captureLocalScope: (sessionId, authorize) => this.captureLocalScope(sessionId, authorize),
                        listScope,
                        objectGuard,
                        handleNasRequest: (conn, reqFrame) => this.handleNasRequest(conn, reqFrame),
                        interactionGuard: (conn, cap) => this.interactionGuard(conn, cap),
                        pluginSessionGuard: (conn, sessionId, g, allowArchived) => this.pluginSessionGuard(conn, sessionId, g, allowArchived),
                        attachmentScope,
                        fileScope,
                        previewContext: (conn, cap, g) => this.previewContext(conn, cap, g),
                        deviceConnection: (conn) => this.deviceConnection(conn),
                        schedules: this.schedules,
                        pluginInteractions: this.pluginInteractions,
                        notifications: this.notifications,
                        attachments: () => this.requireAttachments(),
                        files: () => this.requireFiles(),
                        filePreviews: () => this.requireFilePreviews(),
                        deviceTools: () => this.requireDeviceTools(),
                        pending: () => this.requirePending(),
                        devPreview: () => this.devPreview,
                        forge: () => this.forge,
                        canUseForge: (conn) => this.canUseForge(conn.platformContext),
                        terminal: () => this.terminal,
                        canUseTerminal: (conn) => this.canUseTerminal(conn.platformContext),
                        setResponseFence: (reqFrame, fence) => this.responseFences.set(reqFrame, fence),
                    }, connection, frame);
                    if (extensionResponse?.ok)
                        await local?.recheck();
                    if (extensionResponse !== undefined)
                        return extensionResponse;
                    throw new BridgeError("protocol/unknown-method", "unknown method " + frame.method);
                }
            }
        }
        catch (error) {
            const businessError = error instanceof PlatformSessionError
                ? error.operationId ? new BridgeError("operation/unknown", undefined, { operationId: error.operationId }) : platformBusinessError(error.code)
                : error;
            return makeResError(id, toWireError(businessError));
        }
    }
    async handleNasRequest(connection, { id, method, args }) {
        if (!connection.negotiatedCapabilities.includes(CAP_NAS) || !this.nas.configured || this.config.platformControlEnabled === false) {
            throw new BridgeError("protocol/unsupported-capability");
        }
        const plane = this.platformPlane;
        const authorization = connection.platformAuthorization;
        const context = connection.platformContext;
        const lease = authorization?.signedLease;
        if (!plane || !context || !lease || context.principal !== authorization.principal)
            throw new BridgeError("protocol/not-authenticated");
        const guard = connection.capturePublicationGuard();
        const assertCurrent = () => {
            guard();
            if (this.platformPlane !== plane || connection.platformAuthorization !== authorization || connection.platformContext !== context) {
                throw new BridgeError("protocol/not-authenticated");
            }
        };
        const maxFrameBytes = this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes;
        const availableBytes = (value) => maxFrameBytes - Buffer.byteLength(JSON.stringify(makeResOk(id, value)));
        const authorize = async (resourceId) => {
            assertCurrent();
            const result = await plane.control.authorizeNas({ lease, resourceId });
            assertCurrent();
            return result.resources;
        };
        return this.nas.run(async () => {
            if (method === "nas/list") {
                if (Object.keys(args).length !== 0)
                    throw new BridgeError("protocol/args-invalid");
                const initial = await authorize(null);
                const readable = new Set();
                for (const { resourceId } of initial) {
                    assertCurrent();
                    if (await this.nas.readable(resourceId))
                        readable.add(resourceId);
                }
                const current = await authorize(null);
                const value = { resources: current.filter(({ resourceId }) => readable.has(resourceId)) };
                if (availableBytes(value) < 0)
                    throw new BridgeError("transport/frame-too-large");
                return makeResOk(id, value);
            }
            if (method === "nas/directory") {
                const target = parseNasTarget(args);
                if (!target)
                    throw new BridgeError("protocol/args-invalid");
                const authorizeTarget = async () => { await authorize(target.resourceId); };
                await authorizeTarget();
                const value = await this.nas.directory(target, assertCurrent, authorizeTarget, availableBytes({ entries: [], truncated: false }));
                assertCurrent();
                return makeResOk(id, value);
            }
            const request = parseNasReadRequest(args);
            if (!request)
                throw new BridgeError("protocol/args-invalid");
            const authorizeTarget = async () => { await authorize(request.resourceId); };
            await authorizeTarget();
            const base64Budget = availableBytes({ bytesBase64: "", offset: request.offset, size: NAS_LIMITS.fileBytes, version: "0".repeat(64) });
            const value = await this.nas.read(request, assertCurrent, authorizeTarget, base64Budget);
            assertCurrent();
            return makeResOk(id, value);
        });
    }
    notificationConnectionCurrent(connection) {
        return this.platformCurrent(connection);
    }
    readyRegistrations() {
        const registrations = new Set();
        for (const connection of this.transport?.readyConnections() ?? []) {
            if (connection.platformPrincipal && this.platformCurrent(connection))
                registrations.add(connection.platformPrincipal.registrationId);
        }
        return registrations;
    }
    readyAccounts() {
        const accounts = new Set();
        for (const connection of this.transport?.readyConnections() ?? []) {
            if (connection.platformPrincipal && this.platformCurrent(connection))
                accounts.add(connection.platformPrincipal.accountId);
        }
        return accounts;
    }
    enqueuePush(event) {
        this.push?.enqueue(event, this.readyRegistrations(), this.readyAccounts());
    }
    publishPendingReminder(record, state, expiresAt) {
        const kind = record.kind === "approval" ? "approval/request" : "question/request";
        const id = hostPushEventId(this.hostId, kind, record.sessionId, record.pendingId);
        if (!id)
            return;
        if (state === "opened")
            this.enqueuePush({ eventId: id, kind, sessionId: record.sessionId, pendingId: record.pendingId,
                occurredAt: record.createdAt, expiresAt });
        else
            this.push?.revoke(id);
        const event = { id, kind: record.kind, state, sessionId: record.sessionId, pendingId: record.pendingId,
            at: state === "opened" ? record.createdAt : Date.now(), expiresAt };
        for (const connection of this.transport?.readyConnections() ?? []) {
            if (!connection.negotiatedCapabilities.includes(CAP_NOTIFICATION_PENDING) || !this.notificationConnectionCurrent(connection))
                continue;
            if (!this.platformCanRead(connection, record.sessionId))
                continue;
            connection.send({ t: "notification/pending", event });
        }
    }
    platformCurrent(connection) {
        try {
            connection.capturePublicationGuard()();
            return true;
        }
        catch {
            return false;
        }
    }
    platformActor(connection) {
        const authorization = connection.platformAuthorization;
        if (!authorization)
            throw new BridgeError("protocol/not-authenticated");
        const guard = connection.capturePublicationGuard();
        return { principal: authorization.principal, ...(authorization.signedLease && { lease: authorization.signedLease }),
            validate: () => { try {
                guard();
                return true;
            }
            catch {
                return false;
            } } };
    }
    platformCanRead(connection, sessionId) {
        return !!this.platformPlane?.sessions.versionFor(this.platformActor(connection), sessionId);
    }
    platformSessionFence(connection, sessionId) {
        const service = this.platformPlane?.sessions;
        const actor = this.platformActor(connection);
        const version = service?.versionFor(actor, sessionId);
        if (!version)
            throw new BridgeError("session/not-found");
        return () => {
            if (service?.versionFor(actor, sessionId) !== version)
                throw new BridgeError("session/not-found");
        };
    }
    platformListScope(connection) {
        const service = this.platformPlane.sessions;
        const actor = this.platformActor(connection);
        const authorizationRevision = service.listRevision(actor);
        return {
            key: JSON.stringify([actor.principal.accountId, actor.principal.registrationId, actor.principal.loginSessionId, connection.id, connection.generation]),
            connectionId: connection.id,
            authorizationRevision,
            canRead: (sessionId) => !!service.versionFor(actor, sessionId),
            authorize: () => {
                if (service.listRevision(actor) !== authorizationRevision)
                    throw new BridgeError("session/not-found");
            },
        };
    }
    retireSessionRecipient(accountId, sessionId) {
        this.attachments?.retireSession(accountId, sessionId);
        this.notifications?.retireRecipientSession(accountId, sessionId);
        this.devPreview?.revokeSession(sessionId, accountId);
        this.push?.recheck(sessionId);
        for (const connection of this.transport?.readyConnections() ?? []) {
            if (connection.platformPrincipal?.accountId !== accountId)
                continue;
            this.sessions?.retireSession(connection.id, sessionId);
            this.pending?.retireSession(connection.id, sessionId);
            this.notifications?.retireSession(connection.id, sessionId);
            this.files?.retireSession(connection.id, sessionId);
            this.filePreviews?.retireSession(connection.id, sessionId);
            this.sessionAttachments.retireSession(connection.id, sessionId);
            connection.send({ t: SESSION_ACCESS_REVOKED_EVENT, sessionId });
        }
    }
    registerWorkspaceLifecycle() {
        const release = (id) => {
            // Only host stop events allocate entries. Rotate the whole table conservatively at capacity.
            if (this.sessionLifetimes.size >= 4096)
                this.sessionLifetimes = new Map();
            this.sessionLifetimes.set(id, {});
            this.pluginInteractions.revokeSession(id);
            this.devPreview?.revokeSession(id);
            this.attachments?.retireSession(undefined, id);
            for (const connection of this.transport?.readyConnections() ?? []) {
                this.files?.retireSession(connection.id, id);
                this.filePreviews?.retireSession(connection.id, id);
                this.sessionAttachments.retireSession(connection.id, id);
            }
        };
        this.ctx.on("workspace/session-stop", ({ sessionIds }) => {
            for (const id of sessionIds) {
                release(id);
                this.sessions?.stopSessionWork(id);
            }
        });
        this.ctx.on("workspace/session-deleted", async ({ sessionIds }) => {
            // A failed or partial deletion leaves the other members readable. Never infer this set from stop.
            for (const id of sessionIds) {
                release(id);
                this.sessions?.retireDeletedSession(id);
                this.dispatchWatch?.removeSession(id);
                this.pending?.onSessionDeleted(id);
                this.notifications?.retireDeletedSession(id);
                this.push?.recheck(id);
            }
            this.platformPlane?.sessions.retireDeletedSessions(sessionIds);
            if (this.store?.current.manualOrders) {
                const gone = new Set(sessionIds);
                await this.store.mutate(state => {
                    const orders = state.manualOrders;
                    if (orders)
                        for (const [key, ids] of Object.entries(orders))
                            orders[key] = ids.filter(id => !gone.has(id));
                });
            }
        });
    }
    sessionLifetime(sessionId) {
        const table = this.sessionLifetimes;
        const token = table.get(sessionId);
        return () => !this.stopped && table === this.sessionLifetimes && token === table.get(sessionId);
    }
    /** Pin exactly the host, effective roots and physical directory checked for this operation. */
    async captureLocalScope(sessionId, authorize) {
        authorize();
        const workspaces = this.requireWorkspaces();
        const live = this.sessionLifetime(sessionId);
        const environment = await workspaces.captureSessionEnvironment(sessionId);
        const check = () => {
            authorize();
            if (!live() || !workspaces.environmentCurrent(sessionId, environment)) {
                throw new BridgeError("permission/denied");
            }
        };
        check();
        return { environment, check, recheck: async () => {
                check();
                const current = await workspaces.captureSessionEnvironment(sessionId);
                check();
                if (current.identity !== environment.identity)
                    throw new BridgeError("permission/denied");
            } };
    }
    async forkLocalSession(args, preserve, authorize) {
        const source = await this.captureLocalScope(args.sessionId, authorize);
        const result = await this.requireSessions().fork(args, preserve);
        try {
            await source.recheck();
            const target = await this.captureLocalScope(result.sessionId, source.check);
            if (target.environment.identity !== source.environment.identity)
                throw new BridgeError('permission/denied');
            return result;
        }
        catch {
            if (preserve)
                throw scopedCreationError({ code: 'session/workspace-attach-failed', details: result }, new BridgeError('operation/unknown'));
            throw new BridgeError('operation/unknown');
        }
    }
    async createLocalSession(args, preserve, authorize) {
        authorize();
        const directory = args.cwd === undefined ? undefined : directoryIdentity(args.cwd);
        if (args.cwd !== undefined && (!directory || args.workspaceId !== undefined))
            throw new BridgeError('protocol/args-invalid');
        const workspaces = this.requireWorkspaces();
        const expected = args.workspaceId === undefined ? undefined : workspaces.localWorkspaceEnvironment(args.workspaceId);
        if (args.workspaceId !== undefined && !expected)
            throw new BridgeError("workspace/not-found");
        const result = await this.requireSessions().create(args, preserve, authorize);
        try {
            const { environment } = await this.captureLocalScope(result.sessionId, authorize);
            if (environment.workspaceId !== args.workspaceId || (expected && expected.identity !== environment.identity)
                || (args.cwd !== undefined && (args.cwd !== environment.path || directoryIdentity(args.cwd) !== directory)))
                throw new BridgeError("permission/denied");
            return result;
        }
        catch {
            // The host may already have created a session. Keep its ID for the ledger, never replay the write.
            if (preserve)
                throw scopedCreationError({ code: "session/workspace-attach-failed", details: result }, new BridgeError("operation/unknown"));
            throw new BridgeError("operation/unknown");
        }
    }
    canListSessionReferences(context) {
        if (context?.mode !== "exclusive" || !context.actions.includes("session.read"))
            return false;
        const policy = this.platformPlane?.authority.effectivePolicy();
        return !!policy?.fixedOwnerDomainId && policy.mode === "exclusive"
            && policy.exclusiveOwnerAccountId === context.principal.accountId;
    }
    canUseForge(context) {
        if (context?.mode !== "exclusive" || !context.actions.includes("session.read"))
            return false;
        const policy = this.platformPlane?.authority.effectivePolicy();
        if (!policy)
            return false;
        return policy.mode === "exclusive" && policy.exclusiveOwnerAccountId === context.principal.accountId;
    }
    canUseTerminal(context) {
        if (context?.mode !== "exclusive" || !context.actions.includes("session.read"))
            return false;
        const policy = this.platformPlane?.authority.effectivePolicy();
        if (!policy)
            return false;
        return policy.mode === "exclusive" && policy.exclusiveOwnerAccountId === context.principal.accountId;
    }
    collaborationRejection(context, method, negotiatedCaps) {
        if (context?.mode !== "exclusive")
            return new BridgeError("permission/denied", undefined, { reason: "not-exclusive" });
        const policy = this.platformPlane?.authority.effectivePolicy();
        if (policy?.mode !== "exclusive")
            return new BridgeError("permission/denied", undefined, { reason: "not-exclusive" });
        if (policy.exclusiveOwnerAccountId !== context.principal.accountId)
            return new BridgeError("permission/denied", undefined, { reason: "not-owner" });
        if (!context.actions.includes("session.read") || (!method.endsWith("/get") && !context.actions.includes("session.create"))) {
            return new BridgeError("permission/denied", undefined, { reason: "missing-permission" });
        }
        if (negotiatedCaps !== undefined && (!negotiatedCaps.includes(method)
            || (method === CAP_SESSION_TIMELINE_OVERVIEW && !negotiatedCaps.includes("session/timeline/get")))) {
            return new BridgeError("protocol/unsupported-capability", undefined, { reason: "not-negotiated" });
        }
        if (!this.collaboration.supports(method)) {
            return new BridgeError("protocol/unsupported-capability", undefined, { reason: "service-unavailable" });
        }
        return null;
    }
    managementMethods(context, negotiated) {
        if (!context || !this.workspaces?.managementAvailable || !this.controls || !this.pending
            || !this.canListSessionReferences(context) || !context.actions.includes("session.create")
            || (negotiated && (!negotiated.includes("workspace/list") || !negotiated.includes("control/catalog"))))
            return [];
        return workspaceMethods(this.ctx, negotiated);
    }
    platformCapabilities(shared, context, negotiatedCaps) {
        const base = this.capabilities();
        if (!shared) {
            base.push(...this.managementMethods(context, negotiatedCaps));
            base.push(...collaborationMethods.filter(method => this.collaborationRejection(context, method, negotiatedCaps) === null));
        }
        if (!shared && this.canListSessionReferences(context) && this.sessionReferences.available)
            base.push(CAP_SESSION_REFERENCES);
        if (!shared && this.canUseForge(context) && this.forge.available)
            base.push(CAP_FORGE_REVIEW);
        if (!shared && this.canUseTerminal(context) && this.terminal.available)
            base.push(CAP_TERMINAL);
        const allowed = shared ? base.filter((cap) => PLATFORM_SHARED_METHODS.has(cap) || [CAP_FILE, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE,
            CAP_SESSION_QUEUE, CAP_SESSION_ATTACHMENT, CAP_SESSION_RESUME, CAP_NOTIFICATION_SUBSCRIBE, CAP_NOTIFICATION_PENDING, CAP_PENDING_INTERACTION_KEY, CAP_PLUGIN_INTERACTIONS, CAP_ATTACHMENT,
            ...SCHEDULE_CAPABILITIES].includes(cap)) : base;
        const nasCaps = this.nas.configured && this.config.platformControlEnabled !== false ? [CAP_NAS] : [];
        return [...new Set([CAP_PLATFORM_SESSION_ACCESS, ...(this.push?.available ? [PUSH_CAPABILITY] : []), ...nasCaps, ...allowed])]
            .filter((cap) => cap !== CAP_SESSION_RESUME || negotiatedCaps === undefined || negotiatedCaps.includes(cap))
            .filter((cap) => cap !== "session/search" || ((negotiatedCaps === undefined || negotiatedCaps.includes(cap))
            && (shared ? this.sessions?.scopedSearchAvailable : this.sessions?.searchAvailable)));
    }
    async handleSharedBusiness(connection, frame, captureSession) {
        const { id, args, method } = frame;
        const service = this.platformPlane.sessions;
        const actor = this.platformActor(connection);
        const operationId = () => {
            if (!isPlatformBusinessOperationId(args.operationId))
                throw new BridgeError("request/invalid");
            return args.operationId;
        };
        const committed = (result) => {
            if (result.status === "failed")
                throw platformBusinessError(result.error ?? "authority/unavailable");
            if (result.status !== "committed")
                throw new BridgeError("operation/unknown", undefined, { operationId: result.operationId });
            if (result.sessionId)
                captureSession(result.sessionId)?.();
            return result;
        };
        switch (method) {
            case "session/access/get":
            case "session/access/set": {
                const sessionId = requireString(args, "sessionId");
                const parsed = method === "session/access/set" ? parseSessionAccessSetArgs(args) : undefined;
                if (method === "session/access/set" && !parsed)
                    throw new BridgeError("request/invalid");
                const authorize = this.responseFences.get(frame);
                if (parsed) {
                    const access = await service.setAccess(actor, parsed, (check) => {
                        this.responseFences.set(frame, () => {
                            authorize?.();
                            if (!check())
                                throw new BridgeError("session/not-found");
                        });
                    });
                    return makeResOk(id, access);
                }
                const access = service.getAccess(actor, sessionId);
                this.responseFences.set(frame, () => {
                    authorize?.();
                    if (service.getAccess(actor, sessionId).accessRevision !== access.accessRevision)
                        throw new BridgeError("revision/conflict");
                });
                return makeResOk(id, access);
            }
            case "session/operation/get": {
                const original = operationId();
                let result = service.operation(actor, original);
                if (result && result.sessionId === null && ["intent", "host_dispatched", "host_recorded", "unknown"].includes(result.status)) {
                    result = service.reconcileCreation(actor, original);
                }
                else if (result?.status === "unknown" && this.pending) {
                    result = service.reconcileBusiness(actor, original, (attempt) => this.pending?.settledAnswerEvidence(attempt.deviceId, attempt.bindingId, attempt.pendingId, attempt.kind, attempt.operationId, attempt.matchesPayload));
                }
                if (!result)
                    throw new BridgeError("session/not-found");
                if (result.sessionId)
                    captureSession(result.sessionId)?.();
                return makeResOk(id, result);
            }
            case "session/settings/update":
            case "command/execute": {
                const original = operationId();
                const { operationId: _operationId, ...parameters } = args;
                const sessionId = requireString(parameters, "sessionId");
                const fence = this.responseFences.get(frame);
                const authorize = () => {
                    fence?.();
                    if (service.getAccess(actor, sessionId).ownerAccountId !== actor.principal.accountId)
                        throw new BridgeError("permission/denied");
                };
                authorize();
                const patch = method === "session/settings/update" ? parseSettingsPatch(parameters) : undefined;
                let dispatched = false;
                let value;
                const onDispatch = () => { dispatched = true; };
                const result = await service.run(actor, { operationId: original, action: method, sessionId, input: patch ?? parameters }, async (request) => {
                    if (method === "session/settings/update") {
                        value = await this.requireControls().update(request, authorize, onDispatch);
                    }
                    else {
                        const execution = await this.requireCommandCatalog().execute(request, {
                            authorize, onDispatch, unknownOnError: true, requestScope: actor.principal.accountId,
                        });
                        value = execution;
                        if (execution.kind === "error")
                            throw new BridgeError("command/failed");
                    }
                }, {
                    error: (error) => error instanceof BridgeError && (value !== undefined || !dispatched && error.code !== "operation/unknown") ? error.code : null,
                });
                authorize();
                if (result.status === "failed" && value !== undefined)
                    return makeResOk(id, value);
                committed(result);
                if (value !== undefined)
                    return makeResOk(id, value);
                // A committed replay confirms the write without re-running it. Settings
                // are read back live and command output is available from host history.
                return makeResOk(id, patch !== undefined ? await this.requireControls().get({ sessionId }) : { kind: "success", duplicate: true });
            }
            case "session/create": {
                const cwd = optionalString(args, "cwd");
                const agentPreset = optionalString(args, "agentPreset");
                const workspaceId = optionalString(args, "workspaceId");
                const allowUngrouped = optionalBoolean(args, "allowUngrouped") ?? false;
                if (workspaceId !== undefined && cwd !== undefined)
                    throw new BridgeError("protocol/args-invalid");
                const input = { cwd: cwd ?? null, agentPreset: agentPreset ?? null, workspaceId: workspaceId ?? null, allowUngrouped };
                const result = await service.create(actor, { operationId: operationId(), kind: "create", input }, async (request) => {
                    const workspace = await this.resolveCreateWorkspace(request.workspaceId ?? undefined, request.cwd ?? undefined, request.allowUngrouped);
                    if (!actor.validate())
                        throw new BridgeError("permission/denied");
                    return this.createLocalSession({ ...(workspace === undefined ? {} : { workspaceId: workspace }),
                        ...(request.cwd === null ? {} : { cwd: request.cwd }), ...(request.agentPreset === null ? {} : { agentPreset: request.agentPreset }) }, true, () => { if (!actor.validate())
                        throw new BridgeError("permission/denied"); });
                }, undefined, hostCreationErrorSessionId);
                return makeResOk(id, { sessionId: committed(result).sessionId });
            }
            case "session/fork": {
                const sessionId = requireString(args, "sessionId");
                const authorize = captureSession(sessionId);
                const input = { sessionId, atSeq: optionalNumber(args, "atSeq") ?? null, allowMigration: optionalBoolean(args, "allowMigration") ?? null };
                const result = await service.create(actor, { operationId: operationId(), kind: "fork", sourceSessionId: sessionId, input }, (request) => {
                    return this.forkLocalSession({ sessionId: request.sessionId, ...(request.atSeq === null ? {} : { atSeq: request.atSeq }),
                        ...(request.allowMigration === null ? {} : { allowMigration: request.allowMigration }) }, true, authorize);
                }, undefined, hostCreationErrorSessionId);
                return makeResOk(id, { sessionId: committed(result).sessionId });
            }
            case "session/send": {
                const send = parseSendArgs(args);
                const authorize = captureSession(send.sessionId);
                // Keep the original ID in the business ledger and scope host deduplication to the actor.
                const original = operationId();
                const hostRequestId = platformSessionHostRequestId(actor.principal, original);
                const result = await service.run(actor, { operationId: original, action: "session.send", sessionId: send.sessionId, input: send }, async (request) => {
                    authorize?.();
                    if (request.content.some((part) => part.type !== "text") && !connection.negotiatedCapabilities.includes(CAP_ATTACHMENT))
                        throw new BridgeError("attachment/unavailable");
                    const scope = { ...this.connectionScope(connection), accountId: actor.principal.accountId, authorize };
                    const receipt = await this.requireSessions().prompt({ ...request, requestId: hostRequestId,
                        content: this.resolveSendContent(request, scope), contentHashMaterial: request.content }, authorize);
                    return { ...receipt, requestId: hostRequestId };
                });
                return makeResOk(id, { accepted: true, requestId: committed(result).requestId ?? hostRequestId });
            }
            case "session/stop":
            case "session/queue/update": {
                const sessionId = requireString(args, "sessionId");
                const authorize = captureSession(sessionId);
                const queue = method === "session/queue/update" ? { sessionId, itemId: requireString(args, "itemId"), action: parseQueueAction(args) } : null;
                committed(await service.run(actor, { operationId: operationId(), action: method, sessionId, input: queue }, (request) => {
                    authorize?.();
                    return request ? this.requireSessions().updateQueue(request, authorize) : this.requireSessions().cancel({ sessionId }, authorize);
                }));
                return makeResOk(id, { accepted: true });
            }
            case "approval/respond":
            case "question/respond": {
                const pending = this.requirePending();
                const pendingId = requireString(args, "pendingId");
                const storedSession = pending.sessionIdFor(pendingId);
                const sessionId = optionalString(args, "sessionId") ?? storedSession;
                if (!sessionId || (storedSession !== undefined && sessionId !== storedSession))
                    throw new BridgeError("session/not-found");
                let authorize = captureSession(sessionId);
                const { kind, payload } = parsePendingResponse(method, args, "shared");
                const original = operationId();
                if (storedSession === undefined && !service.operation(actor, original))
                    throw new BridgeError("session/not-found");
                const result = await service.run(actor, { operationId: original, action: method, sessionId, input: { pendingId, payload } }, (request) => pending.respond(actor.principal.deviceId, actor.principal.bindingId, request.pendingId, kind, request.payload, (actual) => {
                    if (actual !== sessionId)
                        throw new BridgeError("session/not-found");
                    authorize?.();
                }, original, kind === "approval" && payload.value === "rejected" ? undefined : async (actual) => {
                    if (actual !== sessionId)
                        throw new BridgeError('session/not-found');
                    authorize = (await this.captureLocalScope(sessionId, authorize)).check;
                    this.responseFences.set(frame, authorize);
                }), {
                    result: (answer) => answer.settleState === "settled" ? "committed" : "unknown",
                    error: (error) => error instanceof BridgeError && error.code === "interaction/conflict" ? "operation/conflict" : null,
                });
                committed(result);
                return makeResOk(id, { submitted: true, settleState: "settled" });
            }
            default:
                return undefined;
        }
    }
    /**
     * Look up an optional Host service by name. Returns undefined when the profile
     * does not compose it; never throws (a missing optional service is a normal
     * deployment shape, not an error).
     */
    optionalService(name) {
        try {
            const value = this.ctx.get(name);
            return value === undefined || value === null ? undefined : value;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Capabilities this host can actually serve. `workspace/list` is conditional
     * (protocol §3.5): a profile without a workspace controller must not advertise
     * it, so the phone falls back to a flat list instead of calling a dead method.
     */
    deviceConnection(connection) {
        return { id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch,
            get generation() { return connection.generation; },
            get capabilities() { return connection.negotiatedCapabilities; },
            send: (frame) => connection.send(frame),
        };
    }
    capabilities() {
        const caps = [];
        const activity = this.activity.support;
        for (const cap of BRIDGE_CAPABILITIES) {
            // Negotiated only for the authenticated platform owner, never generic/Bot connections.
            if (collaborationMethods.some(method => method === cap))
                continue;
            if (cap === CAP_FORGE_REVIEW)
                continue;
            if (cap === CAP_TERMINAL)
                continue;
            if (cap === CAP_PLUGIN_INTERACTIONS && !this.pluginInteractionsProvided)
                continue;
            if (SCHEDULE_CAPABILITIES.includes(cap) && !this.scheduleCapabilityAvailable(cap))
                continue;
            if (cap === CAP_NOTIFICATION_SUBSCRIBE && !this.notifications)
                continue;
            if (cap === CAP_NOTIFICATION_PENDING && !this.pendingFreshness)
                continue;
            if (cap === "session/activity/history" && !this.activity.canReadSubagentHistory)
                continue;
            if (cap === "session/history" && typeof this.ctx.sessionController?.events !== 'function')
                continue;
            if (cap === "session/search" && !this.sessions?.searchAvailable && !this.sessions?.scopedSearchAvailable)
                continue;
            if (cap === "session/job/output" && !activity.jobOutput)
                continue;
            if (cap === "session/job/kill" && !activity.jobKill)
                continue;
            if (cap === "workspace/list" && this.workspaces?.available !== true)
                continue;
            if (["workspace/create", "workspace/rename", "workspace/remove"].includes(cap) && this.workspaces?.managementAvailable !== true)
                continue;
            if (ORGANIZATION_CAPS.includes(cap) && this.workspaces?.organizationAvailable !== true)
                continue;
            if (cap === "control/catalog" && this.controls?.available !== true && this.workspaces?.managementAvailable !== true)
                continue;
            if ((cap === "command/list" || cap === "command/execute") && this.commandCatalog?.commandsAvailable !== true)
                continue;
            if (cap === "skill/list" && this.commandCatalog?.skillsAvailable !== true)
                continue;
            if (["session/settings/get", "session/settings/update"].includes(cap) && this.controls?.settingsAvailable !== true)
                continue;
            if (cap === CAP_SESSION_ATTACHMENT && !this.sessionAttachments.available)
                continue;
            if (cap === CAP_SESSION_TURN_DIFF && !this.turnDiffs.available)
                continue;
            if ((cap === CAP_WORKSPACE_GIT_DIFF || cap === CAP_WORKSPACE_TREE) && !this.workspaceReview)
                continue;
            if (cap === CAP_DEV_PREVIEW && this.devPreview?.available !== true)
                continue;
            if (cap === CAP_ATTACHMENT && this.attachments?.available !== true)
                continue;
            if (cap === CAP_FILE && this.files?.available !== true)
                continue;
            if (cap === CAP_FILE_RESOURCE && !this.filePreviews)
                continue;
            if (cap === CAP_FILE_PREVIEW && !this.filePreviews?.pdfAvailable)
                continue;
            if (cap === CAP_DEVICE && this.deviceTools === undefined)
                continue;
            // Pending-inbox mutation (protocol §5.13) is gated on the Host actually
            // exposing the verb. Checked against the live controller every time rather
            // than cached, so a host that gains/loses the service is reported honestly.
            if (cap === CAP_SESSION_GOAL_GET && !this.goals.readAvailable)
                continue;
            if (cap === CAP_SESSION_GOAL_UPDATE && !this.goals.updateAvailable)
                continue;
            if (cap === CAP_SESSION_QUEUE && typeof this.ctx.sessionController?.updateQueue !== "function")
                continue;
            caps.push(cap);
        }
        if (this.deviceControl?.available)
            caps.push(CAP_DEVICE_CONTROL_V2);
        return caps;
    }
    /**
     * Identity every attachment operation is scoped to (protocol §5.10.2). The
     * transport only calls request handlers on authenticated connections, but the
     * guard keeps an unauthenticated path from reaching the staging
     * area with an empty scope.
     */
    connectionScope(connection) {
        if (connection.deviceId === undefined || connection.bindingId === undefined) {
            throw new BridgeError("protocol/not-authenticated");
        }
        return { deviceId: connection.deviceId, bindingId: connection.bindingId };
    }
    /**
     * Resolve `session/send` content into DSH prompt parts. A host with no
     * attachment service (or before start in tests) still accepts text-only sends,
     * but never an attachment reference it cannot map.
     */
    resolveSendContent(send, scope) {
        const attachments = this.attachments;
        if (attachments !== undefined) {
            return attachments.resolvePromptContent({ sessionId: send.sessionId, content: send.content }, scope);
        }
        const parts = [];
        for (const part of send.content) {
            if (part.type !== "text")
                throw new BridgeError("attachment/unavailable");
            parts.push({ type: "text", text: part.text });
        }
        return parts;
    }
    requireAttachments() {
        if (this.attachments === undefined)
            throw new BridgeError("attachment/unavailable");
        return this.attachments;
    }
    onConnectionClosed(connection, code) {
        this.pluginInteractions.revokeConnection(connection);
        this.pluginSessionAgents.delete(connection);
        this.deviceControl?.disconnect(connection.id);
        this.notifications?.unsubscribe(connection.id);
        this.pending?.closeConnection(connection.id);
        if (connection.platformPrincipal)
            this.push?.recheck();
        this.sessions?.closeConnection(connection.id);
        this.files?.releaseConnection(connection.id);
        this.filePreviews?.releaseConnection(connection.id);
        this.sessionAttachments.releaseConnection(connection.id);
        this.deviceTools?.clearConnection(connection.id);
        this.devPreview?.revokeConnection(connection.id);
        this.terminal.revokeConnection(connection.id);
        this.log("info", "phone disconnected code=" + code);
    }
    initializePluginInteractions() {
        if (this.pluginInteractionsProvided || typeof this.ctx.provide !== "function")
            return;
        const dispose = this.ctx.provide("mobileInteractions", this.pluginInteractions.service);
        this.pluginInteractionsProvided = true;
        this.shutdownDisposers.push(() => { this.pluginInteractionsProvided = false; dispose(); });
    }
    scheduleCapabilityAvailable(capability) {
        switch (capability) {
            case "schedule/read": return this.schedules.readAvailable;
            case "schedule/history": return this.schedules.historyAvailable;
            case "schedule/update": return this.schedules.updateAvailable;
            case "schedule/delete": return this.schedules.deleteAvailable;
            case "schedule/pause": return this.schedules.pauseAvailable;
            case "schedule/resume": return this.schedules.resumeAvailable;
            case "schedule/run": return this.schedules.runAvailable;
            default: return false;
        }
    }
    interactionGuard(connection, capability) {
        const scope = this.connectionScope(connection);
        const { id, generation, authEpoch } = connection;
        const connectionGuard = connection.capturePublicationGuard();
        const guard = () => {
            if (this.stopped || connection.id !== id || connection.generation !== generation || connection.authEpoch !== authEpoch ||
                connection.deviceId !== scope.deviceId || connection.bindingId !== scope.bindingId || connection.state !== "ready" ||
                !this.transport?.readyConnections().includes(connection))
                throw new BridgeError("protocol/not-authenticated");
            if (!connection.negotiatedCapabilities.includes(capability) || !this.capabilities().includes(capability))
                throw new BridgeError("protocol/unsupported-capability");
            connectionGuard();
        };
        guard();
        return guard;
    }
    pluginSessionGuard(connection, sessionId, guard, issuing) {
        let agents = this.pluginSessionAgents.get(connection);
        if (!agents) {
            agents = new Map();
            this.pluginSessionAgents.set(connection, agents);
        }
        if (!issuing && !agents.has(sessionId))
            throw new BridgeError("plugin/view-expired");
        let expectedAgent = issuing ? undefined : agents.get(sessionId);
        let resolved = !issuing;
        return async () => {
            guard();
            try {
                // Use Host resolution and the same authoritative visible-session
                // projection as the phone. Neither tool metadata nor a plugin-provided
                // session id grants authority to a hidden/deleted/archived session.
                const result = await this.ctx.sessionController.resolveAgent(sessionId);
                guard();
                if (!("agent" in result) || result.agent === undefined || (resolved && result.agent !== expectedAgent))
                    throw new BridgeError("session/not-found");
                if (!resolved && agents.has(sessionId) && agents.get(sessionId) !== result.agent)
                    this.pluginInteractions.revokeSession(sessionId);
                expectedAgent = result.agent;
                resolved = true;
                // Authorization must not use the UI list's short-lived cache.
                const visible = await this.ctx.sessionController.list({}, AbortSignal.timeout(5_000));
                guard();
                if (this.workspaces?.archivedSessionIds().includes(sessionId) || !visible.items.some(item => item.sessionId === sessionId && item.origin !== "subagent" && item.blank !== true))
                    throw new BridgeError("session/not-found");
                agents.set(sessionId, expectedAgent);
            }
            catch (error) {
                if (!(error instanceof BridgeError) || (!error.code.startsWith("auth/") && !error.code.startsWith("protocol/")))
                    this.pluginInteractions.revokeSession(sessionId);
                throw error;
            }
        };
    }
    previewContext(connection, capability, objectGuard) {
        const scope = { ...this.connectionScope(connection), requireWorkspace: connection.platformAuthorization?.mode === 'shared' };
        const authorize = () => {
            if (connection.state !== "ready" || !connection.negotiatedCapabilities.includes(capability))
                throw new BridgeError("protocol/unsupported-capability");
            objectGuard?.();
        };
        authorize();
        return { connectionId: connection.id, scope, authorize };
    }
    requireFilePreviews() {
        if (!this.filePreviews)
            throw new BridgeError("file/unavailable");
        return this.filePreviews;
    }
    requireFiles() {
        if (this.files === undefined)
            throw new BridgeError("file/unavailable");
        return this.files;
    }
    /** One export service per FileService, so the bounded digest cache survives across chunk requests. */
    requireTaskExports() {
        const files = this.requireFiles();
        if (this.taskExports?.files !== files)
            this.taskExports = new TaskExportService(files);
        return this.taskExports;
    }
    requireDeviceTools() {
        if (this.deviceTools === undefined)
            throw new BridgeError("device/unavailable");
        return this.deviceTools;
    }
    requireCommandCatalog() {
        if (this.commandCatalog === undefined)
            throw new BridgeError("command/unavailable");
        return this.commandCatalog;
    }
    /** A live session and a not-yet-created draft are different skill scopes. */
    async skillListRequest(args) {
        const sessionId = optionalString(args, "sessionId");
        const workspaceId = optionalString(args, "workspaceId");
        const preset = optionalString(args, "preset");
        const draft = args.draft === true;
        if ((sessionId !== undefined && (draft || workspaceId !== undefined || preset !== undefined))
            || ((workspaceId !== undefined || preset !== undefined) && !draft)
            || (args.draft !== undefined && args.draft !== true)) {
            throw new BridgeError("protocol/args-invalid", "skill/list accepts either sessionId or a draft");
        }
        if (sessionId !== undefined)
            return { sessionId };
        if (!draft)
            throw new BridgeError("protocol/args-invalid", "sessionId is required");
        if (preset !== undefined && (preset.length === 0 || preset.length > 128 || preset.trim() !== preset || /[\u0000-\u001f\u007f]/.test(preset))) {
            throw new BridgeError("protocol/args-invalid", "invalid preset");
        }
        if (workspaceId === undefined)
            return preset === undefined ? {} : { preset };
        if (this.workspaces?.available !== true)
            throw new BridgeError("workspace/unavailable");
        const cwd = this.workspaces.pathFor(workspaceId);
        if (cwd === undefined)
            throw new BridgeError("workspace/not-found");
        return preset === undefined ? { cwd } : { cwd, preset };
    }
    requireControls() {
        if (this.controls === undefined)
            throw new BridgeError("control/unavailable", "电脑尚未提供配置控制");
        return this.controls;
    }
    async withListInvalidation(operation) {
        const value = await operation;
        this.sessions?.invalidateList?.();
        return value;
    }
    requireSessions() {
        if (this.sessions === undefined)
            throw new BridgeError("internal/bridge-error", "session service not ready");
        return this.sessions;
    }
    requireWorkspaces() {
        if (this.workspaces === undefined || !this.workspaces.available)
            throw new BridgeError("workspace/unavailable");
        return this.workspaces;
    }
    /**
     * Decide which Workspace a new session joins (protocol §5.9.2), in order:
     *  1. an explicit `workspaceId` from the phone;
     *  2. an explicit `cwd` (the caller opted out of grouping by naming a path);
     *  3. `allowUngrouped:true` — an explicit request to stay ungrouped;
     *  4. the bridge-configured default Workspace;
     *  5. nothing, which lands the session in Ungrouped.
     *
     * Step 4 fails loudly (`workspace/default-unavailable`) rather than silently
     * falling through to Ungrouped: a broken host configuration must not look like
     * normal operation.
     */
    async resolveCreateWorkspace(explicitWorkspaceId, cwd, allowUngrouped) {
        if (explicitWorkspaceId !== undefined)
            return explicitWorkspaceId;
        if (cwd !== undefined)
            return undefined;
        if (allowUngrouped)
            return undefined;
        const workspaceService = this.workspaces;
        if (workspaceService === undefined || !workspaceService.available)
            return undefined;
        if (!workspaceService.configured)
            return undefined;
        return workspaceService.resolveDefault();
    }
    requirePending() {
        if (this.pending === undefined)
            throw new BridgeError("internal/bridge-error", "pending service not ready");
        return this.pending;
    }
    /** Redacted personal skill library status for /debug and the owner Web panel (always present, never carries paths/tokens). */
    skillLibraryStatus() {
        if (this.stopHostSkills?.library)
            return this.stopHostSkills.library();
        const resolution = this.skillLibraryResolution;
        return disabledSkillLibraryStatus({
            configState: resolution?.configState === 'invalid' ? 'invalid' : 'disabled',
            ...(resolution?.configIssue ? { configIssue: resolution.configIssue } : {}),
            platformControlEnabled: resolution?.platformControlEnabled ?? this.config.platformControlEnabled !== false,
        });
    }
    adminDebug() {
        return {
            logs: [...this.recentLogs],
            owner: this.owner?.diagnostics() ?? null,
            pending: this.pending?.debugState() ?? null,
            subscriptions: this.sessions?.activeSubscriptionIds() ?? [],
            platform: this.platformPlane?.businessAvailabilityDiagnostics() ?? null,
            // Redacted: slugs, IDs, states and reason categories only.
            managedSkillEdits: this.stopHostSkills?.edits?.() ?? null,
            // Always reported (including when disabled/invalid/missing platform plane or control disabled); no paths or contents.
            managedSkillLibrary: this.skillLibraryStatus(),
        };
    }
    adminInfo() {
        return {
            host: this.hostIdentity ? this.hostDescriptor : undefined,
            hostPubKey: this.hostIdentity ? b64urlEncode(this.hostIdentity.publicKey) : undefined,
            tlsFp: this.store?.current.tls.spkiFingerprint ?? "",
            wsUrl: this.wsUrl,
            adminUrl: this.admin?.url ?? "",
            caps: this.hostIdentity ? this.capabilities() : [],
            pending: this.pending?.debugState() ?? null,
            startedAt: this.store?.current.hostBootCount ?? 0,
        };
    }
    log(level, message) {
        this.recentLogs.push(new Date().toISOString() + " " + level + " " + message);
        if (this.recentLogs.length > 500)
            this.recentLogs.shift();
        try {
            if (level === "error")
                this.ctx.logger.error("[mobile-bridge] " + message);
            else if (level === "warn")
                this.ctx.logger.warn("[mobile-bridge] " + message);
            else
                this.ctx.logger.info("[mobile-bridge] " + message);
        }
        catch {
            // Logging must never break the bridge.
        }
    }
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        this.unregisterDirect?.();
        await this.direct?.stop();
        this.personalHost?.close();
        this.dispatchWatch?.clear();
        this.dispatchConfig?.close();
        this.observations?.close();
        this.workspaceManagement?.close();
        // C-03 lifecycle: (1) stop admission FIRST — from this instant no new
        // platform business may start and every publication fence denies, so a
        // deferred callback/stream cannot publish after the host starts closing.
        try {
            this.platformPlane?.admission.stopAdmission();
        }
        catch {
            // A failed gate stop must not block the rest of shutdown; the gate is
            // fail-closed anyway once `stopped` is set on the connection.
        }
        // (2) drain: dispose every producer/queue before the durable authority is
        // drained, so no in-flight producer can enqueue new work.
        for (const key of [...this.taskContexts.keys()])
            this.dropTaskContext(key);
        this.cordisTaskHost?.close();
        this.cordisTaskHost = undefined;
        this.taskResourceAdapter?.close();
        this.taskResourceAdapter = undefined;
        this.pluginInteractions.dispose();
        if (this.ownerRetryTimer !== undefined)
            clearTimeout(this.ownerRetryTimer);
        if (this.maintenanceTimer !== undefined)
            clearInterval(this.maintenanceTimer);
        // Release the Web routes before the listeners die, otherwise a restart would
        // race the old registration and fail with a duplicate-path error.
        for (const dispose of this.shutdownDisposers.splice(0)) {
            try {
                dispose();
            }
            catch {
                // A disposer that fails must not block shutdown of the rest.
            }
        }
        this.filePreviews?.dispose();
        this.devPreview?.dispose();
        this.terminal.stop();
        this.sessionAttachments.dispose();
        this.notifications?.dispose();
        this.pendingFreshness?.disconnect();
        this.push?.dispose();
        const environmentsStopped = this.stopEnvironmentSync?.();
        const setupStopped = this.stopEnvironmentSetup?.();
        const skillsStopped = this.stopHostSkills?.().catch(() => undefined);
        this.deviceControl?.dispose();
        this.pending?.dispose();
        this.sessions?.dispose();
        await this.owner?.stop().catch(() => undefined);
        // (3) flush/drain the platform plane: an in-flight durable commit/ACK round
        // finishes and the authority file is fsynced per commit (nothing buffered),
        // then (4) the listeners/transport are closed last.
        await environmentsStopped;
        await setupStopped;
        await skillsStopped;
        await this.platformPlane?.stop().catch(() => undefined);
        this.platformPlane = undefined;
        await this.irohTransport?.stop().catch(() => undefined);
        this.irohTransport = undefined;
        await this.transport?.stop().catch(() => undefined);
        await this.admin?.stop().catch(() => undefined);
        this.attachments?.dispose();
        this.deviceTools?.dispose();
        await this.titleSummaries?.dispose().catch(() => undefined);
        this.started = false;
        this.log("info", "mobile bridge stopped");
    }
}
