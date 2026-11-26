/**
 * The P1 bridge: owns durable state, the owner event client, the pending
 * registry, the mobile transport and the loopback admin surface. The Cordis
 * plugin entry (index.ts) only adapts the host context into this class.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { parsePublicPlatformOrigin, BRIDGE_CAPABILITIES, CAP_ATTACHMENT, CAP_DEVICE, CAP_FILE, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE, CAP_SESSION_QUEUE, DEFAULT_LIMITS, DEFAULT_SNAPSHOT_MAX_BYTES } from "@dsh-mobile/protocol";
import { BridgeError, toWireError } from "@dsh-mobile/protocol";
import { makeResError, makeResOk } from "@dsh-mobile/protocol";
import { CAP_NAS, NAS_LIMITS, parseNasTarget, parseNasReadRequest } from "@dsh-mobile/protocol";
import { b64urlEncode, deriveHostId, newHostBootId, nowMs } from "@dsh-mobile/protocol";
import { generateEd25519Identity } from "@dsh-mobile/protocol";
import { parseSessionGoalUpdateArgs, CAP_SESSION_GOAL_GET, CAP_SESSION_GOAL_UPDATE } from "@dsh-mobile/protocol";
import { CAP_SESSION_ATTACHMENT, parseSessionAttachmentArgs } from "@dsh-mobile/protocol";
import { SessionAttachmentService } from "./session-attachment.js";
import { CAP_SESSION_TURN_DIFF, TURN_DIFF_LIMITS, parseTurnDiffArgs } from "@dsh-mobile/protocol";
import { TurnDiffService } from "./turn-diff.js";
import { NotificationService } from "./notifications.js";
import { CAP_NOTIFICATION_PENDING, CAP_NOTIFICATION_SUBSCRIBE, PUSH_CAPABILITY, PUSH_EVENT_LIFETIME_MS, parseNotificationSubscribeArgs } from "@dsh-mobile/protocol";
import { hostPushEventId } from "./push.js";
import { GoalService } from "./goals.js";
import { ScheduleService } from "./schedules.js";
import { PluginActionRegistry } from "./plugin-interactions.js";
import { CAP_PLUGIN_INTERACTIONS, SCHEDULE_CAPABILITIES, parsePluginInteractionsListArgs, parsePluginInteractionsInvokeArgs, parsePluginInteractionsCancelArgs } from "@dsh-mobile/protocol";
import { ActivityService } from "./activity.js";
import { AdminServer } from "./admin.js";
import { loadOrCreateAdminToken } from "./admin-token.js";
import { AttachmentService } from "./attachments.js";
import { DeviceToolChannel } from "./device-tools.js";
import { DeviceControlChannel } from "./device-control.js";
import { CAP_DEVICE_CONTROL_V2 } from "@dsh-mobile/protocol";
import { FileService } from "./files.js";
import { FilePreviewService } from "./file-preview.js";
import { checkConnectionAuthorization } from "./auth.js";
import { PendingManager } from "./pending.js";
import { PendingFreshness } from "./pending-freshness.js";
import { OwnerEventClient } from "./owner-client.js";
import { hostCreationErrorSessionId, SessionService } from "./sessions.js";
import { TitleSummaryService } from "./title-summary.js";
import { CommandCatalogService } from "./command-catalog.js";
import { CAP_SESSION_REFERENCES } from "@dsh-mobile/protocol";
import { SessionReferenceService } from "./session-references.js";
import { ControlSettingsService } from "./control-settings.js";
import { WorkspaceService } from "./workspaces.js";
import { AccountAuthority } from "./account-authority.js";
import { BridgeStore, identityFromStored, newStoreData } from "./store.js";
import { generateTlsMaterial, localTailnetAddresses, pickTailnetAddress, validateTlsMaterial } from "./tls.js";
import { BRIDGE_VERSION, plainBridgeConfig } from "./types.js";
import { MobileTransport } from "./transport.js";
import { PlatformPlane } from "./platform-plane.js";
import { PlatformNasFiles } from "./platform-nas.js";
import { PlatformSessionError, platformSessionHostRequestId } from "./platform-session-service.js";
import { CAP_PLATFORM_SESSION_ACCESS, SESSION_ACCESS_REVOKED_EVENT, isPlatformBusinessOperationId, parseSessionAccessSetArgs } from "@dsh-mobile/protocol";
import { bindPlatformProvider, serviceName } from "./platform-provider.js";
import { registerWebPages, WEB_PAGES_PATH } from "./web-pages.js";
/** Client-minted upload ids are URL-safe and stable across reconnects. */
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
/** Bridge-minted attachment ids cited by prompt content parts. */
const ATTACHMENT_ID_PATTERN = /^att_[A-Za-z0-9_-]{8,96}$/;
/** Guard rail for malformed clients; the 256 KiB inbound frame is the real cap. */
const MAX_SEND_CONTENT_PARTS = 64;
const IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const ARCHIVED_FILTERS = ["hide", "show", "only"];
/**
 * Capabilities that need the whole Workspace-organization surface (protocol
 * §2.3): the archive and pin sets live in the registry, and reorder needs the
 * registry session-move verb. Advertised only when all of them exist, so the
 * phone never renders an affordance that would call a dead method.
 */
const ORGANIZATION_CAPS = [
    "session/archive",
    "session/unarchive",
    "session/pin",
    "session/unpin",
    "session/reorder",
];
function asObject(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new BridgeError("protocol/args-invalid");
    return value;
}
function requireString(args, key) {
    const value = args[key];
    if (typeof value !== "string" || value.length === 0)
        throw new BridgeError("protocol/args-invalid", key + " must be a non-empty string");
    return value;
}
function optionalString(args, key) {
    const value = args[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== "string")
        throw new BridgeError("protocol/args-invalid", key + " must be a string");
    return value;
}
function optionalNumber(args, key) {
    const value = args[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value))
        throw new BridgeError("protocol/args-invalid", key + " must be a safe integer");
    return value;
}
function optionalBoolean(args, key) {
    const value = args[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== "boolean")
        throw new BridgeError("protocol/args-invalid", key + " must be a boolean");
    return value;
}
/**
 * Optional `archived` argument of `session/list` and `session/search`
 * (protocol §5.8.2). Absent keeps the v1 behaviour of hiding archived rows; an
 * unknown value is a client bug and must not be silently downgraded to the
 * default, because that would hide rows the caller explicitly asked to see.
 */
function parseArchivedFilter(args) {
    const value = args.archived;
    if (value === undefined)
        return undefined;
    if (typeof value !== "string" || !ARCHIVED_FILTERS.includes(value)) {
        throw new BridgeError("protocol/args-invalid", "archived must be hide, show or only");
    }
    return value;
}
/** Bound on one queue edit, matching the shared inbound-prompt shape. */
const MAX_QUEUE_EDIT_CHARS = 32_000;
/**
 * Validate one `session/queue/update` action (protocol §5.13).
 *
 * Closed union: an unknown `kind` is a client bug, never something to forward to
 * the host. `edit` is restricted to text blocks here as well as upstream
 * (`session/attachment-invalid`), so the phone gets `protocol/args-invalid`
 * before an attachment path could ever reach the queue.
 */
function parseQueueAction(args) {
    const raw = asObject(args.action);
    if (raw.kind === "remove")
        return { kind: "remove" };
    if (raw.kind === "steer")
        return { kind: "steer" };
    if (raw.kind !== "edit")
        throw new BridgeError("protocol/args-invalid", "action.kind must be edit, remove or steer");
    const rawContent = raw.content;
    if (!Array.isArray(rawContent) || rawContent.length === 0)
        throw new BridgeError("protocol/args-invalid", "action.content must be a non-empty array");
    let chars = 0;
    const content = [];
    for (const part of rawContent) {
        const block = asObject(part);
        if (block.type !== "text" || typeof block.text !== "string") {
            throw new BridgeError("protocol/args-invalid", "queue edits accept text blocks only");
        }
        chars += block.text.length;
        if (chars > MAX_QUEUE_EDIT_CHARS)
            throw new BridgeError("protocol/args-invalid", "queue edit content is too long");
        content.push({ type: "text", text: block.text });
    }
    if (!content.some((block) => block.text.trim().length > 0)) {
        throw new BridgeError("protocol/args-invalid", "action.content must include non-whitespace text");
    }
    return { kind: "edit", content };
}
function platformBusinessError(code) {
    if (code === "resource/not-found")
        return new BridgeError("session/not-found");
    return new BridgeError(code);
}
function parseSendArgs(args) {
    const sessionId = requireString(args, "sessionId");
    const requestId = requireString(args, "requestId");
    if (!/^[A-Za-z0-9._-]{8,128}$/.test(requestId))
        throw new BridgeError("protocol/args-invalid", "requestId must be 8-128 URL-safe characters");
    const mode = args.mode === undefined ? "queue" : args.mode;
    if (mode !== "queue" && mode !== "steer")
        throw new BridgeError("protocol/args-invalid", "mode must be queue or steer");
    const rawContent = args.content;
    if (!Array.isArray(rawContent) || rawContent.length === 0)
        throw new BridgeError("protocol/args-invalid", "content must be a non-empty array");
    if (rawContent.length > MAX_SEND_CONTENT_PARTS)
        throw new BridgeError("protocol/args-invalid", "content has too many parts");
    const content = [];
    let sendable = false;
    for (const part of rawContent) {
        const item = asObject(part);
        if (item.type === "text") {
            if (typeof item.text !== "string")
                throw new BridgeError("protocol/args-invalid", "text content part requires a string text");
            content.push({ type: "text", text: item.text });
            if (item.text.trim().length > 0)
                sendable = true;
            continue;
        }
        if (item.type === "image" || item.type === "file") {
            if (typeof item.attachmentId !== "string" || !ATTACHMENT_ID_PATTERN.test(item.attachmentId)) {
                throw new BridgeError("protocol/args-invalid", "attachmentId must match att_[A-Za-z0-9_-]{8,96}");
            }
            content.push(item.type === "image" ? { type: "image", attachmentId: item.attachmentId } : { type: "file", attachmentId: item.attachmentId });
            sendable = true;
            continue;
        }
        throw new BridgeError("protocol/args-invalid", "unsupported content part type");
    }
    if (!sendable)
        throw new BridgeError("protocol/args-invalid", "content must contain non-whitespace text or an attachment");
    const clientTimeZone = optionalString(args, "clientTimeZone");
    return { sessionId, requestId, mode, content, ...(clientTimeZone === undefined ? {} : { clientTimeZone }) };
}
function parseUploadId(args, key = "uploadId") {
    const uploadId = requireString(args, key);
    if (!UPLOAD_ID_PATTERN.test(uploadId)) {
        throw new BridgeError("protocol/args-invalid", key + " must be 8-128 URL-safe characters");
    }
    return uploadId;
}
/**
 * Deliverable coordinates (protocol §5.11): `{seq, index}` only. The phone
 * never supplies a path — the host resolves it from its own durable log.
 */
function parseDeliverableTarget(args) {
    const target = args.target;
    if (typeof target !== "object" || target === null || Array.isArray(target)) {
        throw new BridgeError("protocol/args-invalid", "target must be {seq, index}");
    }
    const { seq, index } = target;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
        throw new BridgeError("protocol/args-invalid", "target.seq must be a non-negative integer");
    }
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
        throw new BridgeError("protocol/args-invalid", "target.index must be a non-negative integer");
    }
    return { seq, index };
}
function previewVersions(args) {
    const expectedVersion = optionalString(args, "expectedVersion");
    const expectedSourceVersion = optionalString(args, "expectedSourceVersion");
    return { ...(expectedVersion === undefined ? {} : { expectedVersion }), ...(expectedSourceVersion === undefined ? {} : { expectedSourceVersion }) };
}
function previewWindow(args) {
    const offset = optionalNumber(args, "offset");
    const length = optionalNumber(args, "length");
    return { ...(offset === undefined ? {} : { offset }), ...(length === undefined ? {} : { length }) };
}
function parseFilePurpose(value) {
    if (value !== "preview" && value !== "download") {
        throw new BridgeError("protocol/args-invalid", "purpose must be preview or download");
    }
    return value;
}
function parseAttachmentBeginArgs(args) {
    const uploadId = parseUploadId(args);
    const sessionId = requireString(args, "sessionId");
    const kind = requireString(args, "kind");
    if (kind !== "image" && kind !== "file")
        throw new BridgeError("protocol/args-invalid", "kind must be image or file");
    const byteLength = args.byteLength;
    if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
        throw new BridgeError("protocol/args-invalid", "byteLength must be a positive safe integer");
    }
    const name = optionalString(args, "name");
    if (name !== undefined && name.length === 0) {
        throw new BridgeError("protocol/args-invalid", "name must be a non-empty display name");
    }
    let mediaType;
    if (kind === "image") {
        const raw = requireString(args, "mediaType");
        if (!IMAGE_MEDIA_TYPES.includes(raw)) {
            throw new BridgeError("protocol/args-invalid", "image mediaType must be image/png, image/jpeg, image/webp or image/gif");
        }
        mediaType = raw;
    }
    else if (args.mediaType !== undefined) {
        throw new BridgeError("protocol/args-invalid", "file attachments must not carry a mediaType");
    }
    return {
        uploadId,
        sessionId,
        kind,
        ...(name === undefined ? {} : { name }),
        ...(mediaType === undefined ? {} : { mediaType }),
        byteLength,
    };
}
function parseAttachmentChunkArgs(args) {
    const uploadId = parseUploadId(args);
    const index = args.index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
        throw new BridgeError("protocol/args-invalid", "index must be a non-negative safe integer");
    }
    const data = requireString(args, "data");
    return { uploadId, index, data };
}
function parseSettingsPatch(args) {
    if (Object.keys(args).some((key) => !["sessionId", "model", "preset", "permission"].includes(key))) {
        throw new BridgeError("protocol/args-invalid", "unknown session setting");
    }
    const sessionId = requireString(args, "sessionId");
    const preset = optionalString(args, "preset");
    const permission = optionalString(args, "permission");
    if ([preset, permission].some((value) => value !== undefined && (value.trim().length === 0 || value.length > 256))) {
        throw new BridgeError("protocol/args-invalid", "setting id must be 1-256 characters");
    }
    let model;
    if (args.model !== undefined) {
        const value = asObject(args.model);
        if (Object.keys(value).some((key) => !["provider", "model", "reasoningEffort"].includes(key))) {
            throw new BridgeError("protocol/args-invalid", "unknown model selection field");
        }
        const provider = requireString(value, "provider");
        const modelId = requireString(value, "model");
        const reasoningEffort = optionalString(value, "reasoningEffort");
        if (provider.length > 256 || modelId.length > 512 || (reasoningEffort !== undefined && (reasoningEffort.length === 0 || reasoningEffort.length > 128))) {
            throw new BridgeError("protocol/args-invalid", "model selection too long or empty");
        }
        model = { provider, model: modelId, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
    }
    if (model === undefined && preset === undefined && permission === undefined)
        throw new BridgeError("protocol/args-invalid", "empty setting change");
    return { sessionId, ...(model === undefined ? {} : { model }), ...(preset === undefined ? {} : { preset }), ...(permission === undefined ? {} : { permission }) };
}
/**
 * Adapter between the cordis `tools/pre-execute` waterfall and the device
 * channel's single-argument gate handler.
 *
 * Cordis runs waterfall listeners outermost-first and a listener that does not
 * call `next()` vetoes the rest of the chain; dsh-tools then reads the gate as
 * `gate.kind`, so returning `undefined` is not a pass-through — it is a
 * TypeError. Every tool this bridge does not gate (including tools owned by
 * other plugins) must therefore be delegated with `next()`.
 *
 * Exported so the delegation contract is testable without booting a bridge.
 */
export function preExecuteAdapter(handler) {
    return (exec, next) => {
        const record = (typeof exec === "object" && exec !== null ? exec : {});
        const result = handler(String(record.name ?? ""), (typeof record.arguments === "object" && record.arguments !== null ? record.arguments : {}));
        return result === undefined ? next() : result;
    };
}
/**
 * Build the late business-endpoint report once `transport.start()` knows the
 * advertised WS URL (`wsUrl`). Returns null when there is nothing to report: no
 * trusted platform plane / verified provider identity, or no advertised business
 * endpoint (the transport advertises `/mobile/v3` only while the platform is
 * business-available, otherwise it returns an empty `wsUrl`). The TLS material
 * keeps the SPKI fingerprint base64url; the gateway stores a standard-base64
 * SHA-256 pin, so it is re-encoded here.
 *
 * Exported so the "skip when there is nothing to report" contract is testable
 * without booting a bridge.
 */
export function platformBusinessEndpointReport(input) {
    if (!input.available || input.wsUrl === "" || input.spkiFingerprint === "")
        return null;
    return { socketUrl: input.wsUrl, tlsSpkiSha256B64: Buffer.from(input.spkiFingerprint, "base64url").toString("base64") };
}
const PLATFORM_SESSION_METHODS = new Set([
    "session/access/get", "session/access/set", "session/history", "session/subscribe", "session/projections",
    "session/attachment", "session/activity", "session/activity/history", "session/job/output", "session/job/kill",
    "session/send", "session/stop", "session/queue/update", "session/rename", "session/goal/get", "session/goal/update",
    "session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder",
    "session/settings/get", "session/settings/update", "command/list", "command/execute", "skill/list",
    "schedule/get", "schedule/history", "schedule/update", "schedule/delete", "schedule/pause", "schedule/resume", "schedule/run",
    "plugin/interactions/list", "plugin/interactions/invoke", "plugin/interactions/cancel",
    "file/list", "file/stat", "file/read", "file/read/abort", "file/preview/stat", "file/preview/read", "file/preview/abort",
    "file/resource/stat", "file/resource/read", "file/resource/abort", "attachment/begin",
]);
const PLATFORM_COLLECTION_METHODS = new Set([
    "session/list", "session/list/page", "session/search", "workspace/list", "pending/list", "notification/subscribe",
]);
const PLATFORM_SHARED_METHODS = new Set([
    ...PLATFORM_SESSION_METHODS, ...PLATFORM_COLLECTION_METHODS,
    "host/info", "control/catalog", "session/create", "session/fork", "session/operation/get", "session/unsubscribe",
    "notification/unsubscribe", "approval/respond", "question/respond", "attachment/chunk", "attachment/commit", "attachment/abort",
    "schedule/catalog", "nas/list", "nas/directory", "nas/read",
]);
export class Bridge {
    sessionAttachments;
    activity;
    sessionReferences;
    goals;
    schedules;
    pluginInteractions = new PluginActionRegistry();
    pluginInteractionsProvided = false;
    pluginSessionAgents = new WeakMap();
    ctx;
    config;
    dataDir;
    store;
    sessions;
    /** Cold-title recovery for historical sessions without a cached projection. */
    titleSummaries;
    attachments;
    files;
    filePreviews;
    deviceTools;
    deviceControl;
    notifications;
    push;
    pendingFreshness;
    owner;
    pending;
    workspaces;
    controls;
    commandCatalog;
    transport;
    platformPlane;
    nas;
    admin;
    /** Bearer token guarding every /admin/* route (docs/shared/security.md). */
    adminToken = "";
    adminTokenPath = "";
    adminTokenCreated = false;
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
    turnDiffs = new TurnDiffService(() => this.optionalService("workspaceChanges"));
    platformTest;
    constructor(ctx, config, platformTest) {
        this.platformTest = platformTest;
        this.ctx = ctx;
        this.goals = new GoalService(ctx, ctx.sessionController);
        this.sessionReferences = new SessionReferenceService(ctx.sessionController, name => this.optionalService(name));
        this.schedules = new ScheduleService(ctx);
        // Volatile schema fields arrive as `{ get() }` accessors; snapshot them so
        // every read below is a plain value. See plainBridgeConfig().
        this.config = plainBridgeConfig(config);
        this.nas = new PlatformNasFiles(this.config.platformNasRoots);
        this.sessionAttachments = new SessionAttachmentService(ctx.sessionController, this.config.outboundMaxBytes ?? DEFAULT_LIMITS.maxFrameBytes);
        this.activity = new ActivityService(ctx.sessionController, {
            getService: (name) => this.optionalService(name),
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
        });
        const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
        this.dataDir = this.config.dataDir ?? join(dshHome, "mobile-bridge");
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
    async start() {
        if (this.started)
            return;
        this.started = true;
        const store = await this.initializeStore();
        this.store = store;
        const data = store.current;
        this.hostIdentity = identityFromStored(data.host);
        this.hostId = data.host.hostId;
        this.hostName = data.host.hostName;
        this.hostBootId = newHostBootId();
        const adminToken = await loadOrCreateAdminToken(this.dataDir);
        this.adminToken = adminToken.token;
        this.adminTokenPath = adminToken.path;
        this.adminTokenCreated = adminToken.created;
        const tls = data.tls;
        const bindHost = pickTailnetAddress(this.config.host);
        const port = this.config.port ?? 3780;
        const adminHost = this.config.adminHost ?? "127.0.0.1";
        const adminPort = this.config.adminPort ?? 3781;
        let pending;
        /**
         * Bridge-owned manual session order (protocol §5.8.4). DSH's registry array
         * carries membership, not display order — its own list sorts by `updatedAt`
         * and its manual-order mode is browser-local — so the order the user drags on
         * the phone has no host-side home and is persisted here instead.
         */
        const manualOrder = {
            get: (key) => store.current.manualOrders?.[key],
            set: async (key, sessionIds, authorize) => {
                await store.mutate((state) => {
                    authorize?.();
                    const orders = state.manualOrders ?? {};
                    orders[key] = [...sessionIds];
                    state.manualOrders = orders;
                });
            },
        };
        const workspaces = new WorkspaceService(this.optionalService("workspaceRegistry"), this.optionalService("workspaceController"), {
            ...(this.config.defaultWorkspacePath === undefined ? {} : { defaultWorkspacePath: this.config.defaultWorkspacePath }),
            ...(this.config.ensureDefaultWorkspace === undefined ? {} : { ensureDefaultWorkspace: this.config.ensureDefaultWorkspace }),
            manualOrder,
            log: (level, message) => this.log(level, message),
        });
        this.workspaces = workspaces;
        if (typeof this.ctx.on === "function") {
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
                isScoped: (sink) => sink.platformMode && sink.platformAuthorization?.mode === "shared",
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
            this.ctx.on("session/event", ((session, event) => notifications.onSessionEvent(session, event)));
        }
        this.initializePluginInteractions();
        this.controls = new ControlSettingsService(this.ctx, this.ctx.sessionController);
        this.commandCatalog = new CommandCatalogService(this.ctx, this.ctx.sessionController);
        if (workspaces.available) {
            this.log("info", "workspace grouping enabled (workspace/list advertised)");
            // Materialize the configured default Workspace up front. `workspace/list`
            // reports it without side effects, so without this eager resolve a fresh
            // host would advertise a default it cannot yet name, and the phone's first
            // "new session" would have to discover it (protocol §5.9.2).
            if (workspaces.configured) {
                void workspaces
                    .resolveDefault()
                    .then((workspaceId) => this.log("info", "default workspace resolved: " + workspaceId))
                    .catch((error) => {
                    this.log("warn", "configured default workspace is unavailable: " +
                        (error instanceof Error ? error.message : String(error)));
                });
            }
        }
        else {
            this.log("info", "no workspace registry on this host: workspace/list will not be advertised");
        }
        // Cold history has no title projection, so the list would show it as an
        // unnamed session. The recovery service reads the stored log read-only and
        // only for the rows the phone actually asked for; a host without session
        // persistence simply keeps the unnamed rows.
        const titleSummaries = new TitleSummaryService({
            dataDir: this.dataDir,
            persistence: this.optionalService("sessionPersistence"),
            log: (level, message) => this.log(level, message),
        });
        this.titleSummaries = titleSummaries;
        const scopedSearch = this.optionalService("sessionQuery");
        const sessions = new SessionService(this.ctx.sessionController, {
            ...(scopedSearch === undefined ? {} : { scopedSearch }),
            maxMessages: this.config.maxMessages ?? 50,
            // Keep the subscribe snapshot under the same ceiling the transport
            // enforces; without this an oversized session aborts the connection.
            ...(this.config.outboundMaxBytes === undefined ? {} : { maxFrameBytes: this.config.outboundMaxBytes }),
            // Opening a session is interactive, so the opening window gets its own,
            // much smaller budget than the frame ceiling allows: a ~1 MiB snapshot is
            // what makes a tap on the session list feel like a hang on cellular.
            snapshotMaxBytes: this.config.snapshotMaxBytes ?? DEFAULT_SNAPSHOT_MAX_BYTES,
            log: (level, message) => this.log(level, message),
            onSessionEvent: (sessionId, event) => pending?.onSessionEvent(sessionId, event),
            summaryEnricher: {
                enrich: (items) => titleSummaries.enrich(items),
                invalidate: (sessionId) => titleSummaries.invalidate(sessionId),
            },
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
        // The Host `fs` service backs deliverable file reads (protocol §5.11).
        // Optional for the same reason as `fileUploads`: a partial profile still
        // loads, the `file` capability is simply withheld instead of promising a
        // dead method.
        const fsCandidate = this.optionalService("fs");
        const fs = fsCandidate !== undefined &&
            typeof fsCandidate.resolve === "function" &&
            typeof fsCandidate.readByteRange === "function" &&
            typeof fsCandidate.stat === "function" &&
            typeof fsCandidate.contains === "function" &&
            typeof fsCandidate.processPath === "function"
            ? fsCandidate
            : undefined;
        if (fsCandidate !== undefined && fs === undefined) {
            this.log("warn", "fs service lacks resolve/readByteRange/stat/contains/processPath: deliverable file reads withheld");
        }
        this.files =
            fs === undefined
                ? undefined
                : new FileService({
                    fs,
                    sessions,
                    limits: {
                        chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes,
                        maxBytes: DEFAULT_LIMITS.fileMaxBytes,
                        previewMaxBytes: DEFAULT_LIMITS.filePreviewMaxBytes,
                        maxInFlight: DEFAULT_LIMITS.fileReadMaxInFlight,
                        listMaxItems: DEFAULT_LIMITS.fileListMaxItems,
                    },
                    log: (level, message) => this.log(level, message),
                });
        const officeCandidate = this.optionalService("officeToPdf");
        const office = officeCandidate && typeof officeCandidate.convert === "function" && typeof officeCandidate.generation === "string" ? officeCandidate : undefined;
        this.filePreviews = fs && this.files ? new FilePreviewService(this.files, fs, office) : undefined;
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
            try {
                this.deviceTools = new DeviceToolChannel({
                    tools: toolsRuntime,
                    store,
                    // Write tools are opt-in (config default false): read-only unless the
                    // operator explicitly enables the mutating surface.
                    writeEnabled: this.config.deviceWriteEnabled === true,
                    authorize: (connection) => {
                        const result = checkConnectionAuthorization(store.current, connection.bindingId, connection.authEpoch);
                        return result.ok ? { ok: true } : { ok: false, code: result.code };
                    },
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
                    authorize: (connection) => {
                        const result = checkConnectionAuthorization(store.current, connection.bindingId, connection.authEpoch);
                        return result.ok ? { ok: true } : { ok: false, code: result.code };
                    },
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
                this.log("error", "device tool channel disabled: " + (error instanceof Error ? error.message : String(error)));
            }
        }
        // Capture the injected services while this plugin activation owns them.
        // Asynchronous owner callbacks must not resolve an inactive context.
        const webServer = this.ctx.webServer;
        const connection = this.ctx.connection;
        const pendingSource = this.optionalService("typertGateway");
        const freshness = typeof pendingSource?.getPendingRemoteEvents === "function" && typeof this.ctx.on === "function"
            ? new PendingFreshness(pendingSource, (event, handler, prepend) => this.ctx.on(event, handler, prepend)) : undefined;
        this.pendingFreshness = freshness;
        const owner = new OwnerEventClient({
            getOrigin: () => webServer.getOrigin(),
            authenticatedUrl: (baseUrl) => connection.authenticatedUrl(baseUrl),
            log: (level, message) => this.log(level, message),
        }, {
            beforeStreamOpen: () => freshness?.beforeOpen(),
            onReady: (info) => {
                this.log("info", "owner $events ready (clientId " + info.clientId.slice(0, 8) + "…)");
                freshness?.onReady();
                pending?.onOwnerReady({ clientId: info.clientId, generation: info.generation });
            },
            onWaterfall: (frame) => pending?.onWaterfall(frame),
            onCancel: (eventId) => pending?.onCancel(eventId),
            onDisconnect: (reason) => {
                freshness?.disconnect();
                pending?.onOwnerDisconnect(reason);
            },
        });
        this.owner = owner;
        pending = new PendingManager({
            owner,
            userQuestions: this.ctx.userQuestions,
            sessions,
            broadcast: (frame, sessionId) => {
                for (const connection of this.transport?.readyConnections() ?? []) {
                    if (connection.platformMode && connection.platformAuthorization?.mode === "shared") {
                        if (sessionId !== undefined)
                            pending?.sendScoped(connection, frame, sessionId, (id) => this.platformCanRead(connection, id));
                    }
                    else {
                        connection.send(frame);
                    }
                }
            },
            strictApprovalEvidence: this.config.platformOrigin !== undefined && this.config.platformId !== undefined,
            ...(freshness ? {
                claimFreshRequest: (frame) => freshness.claim(frame),
                onReminder: (record, state, expiresAt) => this.publishPendingReminder(record, state, expiresAt),
            } : {}),
            sendTo: (connection, frame) => {
                connection.send(frame);
            },
            log: (level, message) => this.log(level, message),
            ...(workspaces.available ? { workspaceIdForSession: (sessionId) => workspaces.workspaceIdFor(sessionId) } : {}),
            watchSession: (sessionId) => {
                void sessions.watchInternal(sessionId).catch((error) => {
                    this.log("warn", "cannot watch session " + sessionId + " for settlement evidence: " + (error instanceof Error ? error.message : String(error)));
                });
            },
        });
        this.pending = pending;
        const platformPlane = await this.startPlatformPlane();
        this.platformPlane = platformPlane;
        if (platformPlane && this.config.platformPushEnabled === true && this.config.platformControlEnabled !== false) {
            this.push = platformPlane.createPushReporter(() => this.readyRegistrations(), (id) => pending?.reminderCurrent(id) === true);
            this.push.start();
        }
        const transport = new MobileTransport({
            store,
            hostIdentity: this.hostIdentity,
            hostId: this.hostId,
            hostName: this.hostName,
            platform: process.platform,
            dshVersion: this.hostDescriptor.dshVersion,
            bridgeVersion: BRIDGE_VERSION,
            tls,
            caps: this.capabilities(),
            hostBootId: this.hostBootId,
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
            // refused at the upgrade. Legacy /mobile/v2 is unaffected when unconfigured.
            isPlatformAvailable: () => platformPlane !== undefined && platformPlane.businessAvailable,
            platformUnavailableReason: () => platformPlane?.businessAvailabilityDiagnostics().reason ?? "platform-plane-uninitialized",
            onPlatformUnavailableUpgrade: () => { void platformPlane?.tryRecoverProvider().catch(() => undefined); },
        }, {
            onReady: (connection) => {
                this.log("info", "phone authenticated: device=" +
                    (connection.deviceId ?? "?") +
                    " binding=" +
                    (connection.bindingId ?? "?") +
                    " transport=" +
                    connection.transportKind);
                pending?.sendSnapshotTo(connection);
                this.deviceControl?.connect(this.deviceConnection(connection));
            },
            onPlatformReady: (connection, principal, context) => {
                this.log("info", "platform business authenticated: account=" + principal.accountId + " device=" + principal.deviceId + " mode=" + context.mode);
                pending?.sendSnapshotTo(connection, context.mode === "shared" ? (id) => this.platformCanRead(connection, id) : undefined);
                this.push?.recheck();
                if (context.mode === "exclusive")
                    this.deviceControl?.connect(this.deviceConnection(connection));
            },
            authorizeResponse: (_connection, frame) => this.responseFences.get(frame)?.(),
            onRequest: (connection, frame) => this.handleRequest(connection, frame),
            onClose: (connection, code, reason) => this.onConnectionClosed(connection, code, reason),
            onDeviceRes: (connection, frame) => { this.deviceTools?.onClientRes(frame, connection.id); this.deviceControl?.onClientRes(frame, connection.id); },
            onDeviceControlEvent: (connection, frame) => { void this.deviceControl?.onEvent(frame, connection.id).catch((error) => this.log("warn", "device control event rejected: " + (error instanceof Error ? error.message : String(error)))); },
            onDeviceResult: (connection, frame) => this.deviceTools?.onResult(frame, connection.id),
            onDeviceProgress: (connection, frame) => {
                this.log("info", "device progress callId=" + frame.callId + " seq=" + frame.seq + " phase=" + String(frame.phase ?? "?") + " from " + connection.id);
            },
        }, (level, message) => this.log(level, message));
        this.transport = transport;
        const started = await transport.start();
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
        if (endpointReport !== null && this.wsUrl === "") {
            this.wsUrl = endpointReport.socketUrl;
        }
        if (platformPlane !== undefined && endpointReport !== null) {
            try {
                await platformPlane.reportBusinessEndpoint(endpointReport);
            }
            catch (error) {
                this.log("warn", "platform business endpoint report failed: " + (error instanceof Error ? error.message : String(error)));
            }
        }
        const admin = new AdminServer({
            info: async () => this.adminInfo(),
            accountStatus: () => this.adminAccountStatus(),
            initializeAccount: (input) => this.adminInitializeAccount(input),
            bindings: () => this.adminBindings(),
            revoke: (input) => this.adminRevoke(input),
            debug: () => this.adminDebug(),
            token: () => this.adminToken,
            log: (level, message) => this.log(level, message),
        });
        this.admin = admin;
        // The admin listener must never be able to take the rest of the bridge down
        // with it. It binds a configurable port, and a second DSH instance (or a
        // leftover probe) on that port would otherwise throw EADDRINUSE here and
        // abort start() — which is exactly how the in-GUI pages
        // used to become unreachable without a single visible error.
        try {
            await admin.start(adminHost, adminPort);
            // Printed exactly once per start so the operator can click through to the
            // device list. It is a local-only secret; §17.1 keeps it out of evidence
            // logs (probe/e2e redact `token=`), and the token file is 0600 best-effort.
            //
            // `ctx.logger.info` has NO visible sink in DSH 0.2.1-rc.2: cordis's default
            // exporter only buffers, and app-boot forwards warn/error into its startup
            // report. An info line is therefore invisible in a normal `dsh web` run —
            // which is exactly how the operator ended up with a plugin they could not
            // enter. Anything the user must SEE goes through console.log.
            this.announce("mobile-bridge admin (loopback only): " + admin.browserUrl);
            if (this.adminTokenCreated)
                this.log("info", "generated new admin token at " + this.adminTokenPath);
        }
        catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.log("error", "admin port " + adminHost + ":" + adminPort + " is unavailable (" + detail + "); " +
                "the loopback admin page is off. The in-GUI pages under /mobile-bridge keep working, " +
                "and another DSH may be holding that port. Change adminPort in the plugin configuration if this one needs it.");
        }
        // Registered OUTSIDE the block above on purpose: the GUI entry point is the
        // primary way in, and it does not depend on the loopback listener binding.
        this.registerGuiPages();
        this.maintenanceTimer = setInterval(() => {
            this.sessions?.maintainInternalWatches();
            this.attachments?.maintain();
        }, 30_000);
        this.maintenanceTimer.unref?.();
        this.startOwnerWithRetry();
        this.log("info", "tailnet bridge ready: " + (this.wsUrl || "(no business endpoint)") + " hostId=" + this.hostId + " tlsFp=" + tls.spkiFingerprint);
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
            this.log("info", "initialized bridge state in " + this.dataDir + " (hostId " + hostId + ")");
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
        owner.start().catch((error) => {
            this.log("warn", "owner $events client first connect failed: " + (error instanceof Error ? error.message : String(error)) + "; the client keeps retrying in the background");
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
            this.log("warn", "platform provider identity unavailable: " + (error instanceof Error ? error.message : String(error)));
            return undefined;
        }
    }
    /**
     * Build and start the platform plane when a trusted public HTTPS origin is
     * configured. Trust bootstrap is best-effort: a network failure halts new
     * platform authorization (the handshake then rejects with
     * `authority/unavailable`) but never prevents the legacy mobile/v2 bridge
     * from starting.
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
            ...this.platformTest,
            onRecipientRetired: (sessionId, accountId) => this.retireSessionRecipient(accountId, sessionId),
        });
        try {
            await plane.start();
        }
        catch (error) {
            this.log("warn", "platform plane start failed: " + (error instanceof Error ? error.message : String(error)));
        }
        if (this.config.platformControlEnabled !== false) {
            plane.startNasReporting(this.nas);
            let startLoopImmediate = true;
            if (plane.available) {
                let initialPollTimer;
                const initialPoll = plane.pollOnce(0);
                try {
                    await Promise.race([
                        initialPoll,
                        new Promise((_, reject) => {
                            initialPollTimer = setTimeout(() => reject(new Error("initial control poll timed out")), 2_000);
                            initialPollTimer.unref?.();
                        }),
                    ]);
                }
                catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    this.log("warn", "initial platform control poll deferred: " + message);
                    if (message === "initial control poll timed out") {
                        startLoopImmediate = false;
                        void initialPoll.catch(() => undefined).finally(() => {
                            if (!this.stopped)
                                plane.startControlLoop();
                        });
                    }
                }
                finally {
                    if (initialPollTimer !== undefined)
                        clearTimeout(initialPollTimer);
                }
            }
            if (startLoopImmediate)
                plane.startControlLoop();
            // Bounded keyset + trusted-time refresh so long-running planes do not rely on
            // a single boot-time bootstrap. Each refresh is independently fail-closed
            // (updateKeyset halts trust on a bad rotation; time falls back to untrusted).
            plane.startRefreshLoop();
        }
        return plane;
    }
    async handleRequest(connection, frame) {
        const id = frame.id;
        const store = this.store;
        if (store === undefined)
            return makeResError(id, new BridgeError("internal/bridge-error", "store not ready").toWire());
        // Legacy pairing-store authorization applies ONLY to mobile/v2 connections.
        // A mobile/v3 platform connection is authorized by its durable platform
        // principal + admission gate below — never by the legacy devices/bindings.
        let legacyAuthorization;
        if (!connection.platformMode) {
            const authorization = checkConnectionAuthorization(store.current, connection.bindingId, connection.authEpoch);
            if (!authorization.ok) {
                // docs/shared/protocol.md §8.3/§8.5 #4: every request re-checks revocation/epoch.
                // Pending answers get the specific interaction/revoked code (§8.5 #5);
                // every method then closes the still-open socket.
                const isInteractionAnswer = frame.method === "approval/respond" || frame.method === "question/respond";
                const failure = isInteractionAnswer && authorization.code === "auth/binding-revoked"
                    ? new BridgeError("interaction/revoked")
                    : new BridgeError(authorization.code);
                setImmediate(() => {
                    const closeCode = authorization.code === "auth/binding-revoked"
                        ? 4001
                        : 4003;
                    connection.close(closeCode, authorization.code, true);
                });
                return makeResError(id, failure.toWire());
            }
            legacyAuthorization = {
                role: authorization.binding.role,
                deviceId: authorization.binding.deviceId,
                certificateExpiresAt: authorization.binding.certificateExpiresAt,
            };
        }
        // Branch-level role/device/certificate checks below work for both transports:
        // a v3 platform connection is an exclusive owner (operator-equivalent) whose
        // device identity is already the verified principal, and whose binding is
        // authorized by the admission gate rather than a legacy certificate.
        const effectiveRole = connection.platformMode ? "operator" : legacyAuthorization.role;
        const effectiveDeviceId = connection.platformMode ? connection.deviceId : legacyAuthorization.deviceId;
        const effectiveCertExpiry = connection.platformMode ? Number.POSITIVE_INFINITY : legacyAuthorization.certificateExpiresAt;
        // Platform business connections run every request through the durable
        // admission gate: a principal that is not the current confirmed exclusive
        // owner (or whose policy/lease/login is no longer valid) is refused before
        // any business branch runs. Admin never gets an implicit business pass.
        // Fail-closed: a platform/v3 connection with no verified principal, or a
        // plane that is not healthy/trusted, is denied rather than skipped.
        if (connection.platformMode) {
            if (connection.platformPrincipal === undefined) {
                return makeResError(id, new BridgeError("protocol/not-authenticated", "platform principal required").toWire());
            }
            if (this.platformPlane === undefined) {
                return makeResError(id, new BridgeError("auth/role-forbidden", "platform admission denied: authority/unavailable").toWire());
            }
            // C-01: every request re-runs the FULL connection authorization — current
            // platform binding, binding certificate, lease and login-absolute deadlines
            // against trusted time, then the durable principal/policy/revocation
            // recheck. A merely-"accepted" connection therefore cannot keep acting on
            // stale authority after a supersede/revoke/re-bind/expiry.
            const authorization = connection.platformAuthorization;
            if (authorization === undefined) {
                return makeResError(id, new BridgeError("protocol/not-authenticated", "platform authorization required").toWire());
            }
            const decision = this.platformPlane.admission.recheckConnection(authorization);
            if (!decision.admit) {
                return makeResError(id, new BridgeError("auth/role-forbidden", "platform admission denied: " + decision.code).toWire());
            }
        }
        try {
            const args = frame.args;
            const shared = connection.platformMode && connection.platformAuthorization?.mode === "shared";
            if (shared && !PLATFORM_SHARED_METHODS.has(frame.method))
                throw new BridgeError("protocol/unknown-method");
            if (connection.platformMode && ["control/catalog", "session/settings/get", "session/settings/update", "command/list", "command/execute", "skill/list"].includes(frame.method)
                && !connection.negotiatedCapabilities.includes(frame.method))
                throw new BridgeError("protocol/unsupported-capability");
            const guard = connection.platformMode ? connection.capturePublicationGuard() : undefined;
            let objectGuard = guard;
            const captureSession = (sessionId) => {
                if (!shared)
                    return guard;
                const fence = this.platformSessionFence(connection, sessionId);
                const previous = objectGuard;
                objectGuard = () => { previous?.(); fence(); };
                this.responseFences.set(frame, objectGuard);
                return fence;
            };
            const listScope = shared && PLATFORM_COLLECTION_METHODS.has(frame.method) ? this.platformListScope(connection) : undefined;
            if (listScope)
                this.responseFences.set(frame, listScope.authorize);
            if (shared && PLATFORM_SESSION_METHODS.has(frame.method))
                captureSession(requireString(args, "sessionId"));
            if (shared && frame.method === "session/reorder" && args.beforeSessionId !== undefined) {
                captureSession(requireString(args, "beforeSessionId"));
            }
            if (shared) {
                const handled = await this.handleSharedBusiness(connection, frame, captureSession);
                if (handled)
                    return handled;
                objectGuard?.();
            }
            const scopedAggregate = shared && ["session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder", "session/activity"].includes(frame.method)
                ? this.platformListScope(connection) : undefined;
            const organization = scopedAggregate && {
                canRead: scopedAggregate.canRead,
                authorize: () => { objectGuard?.(); scopedAggregate.authorize(); },
            };
            if (organization)
                this.responseFences.set(frame, organization.authorize);
            const attachmentFences = new Map();
            const attachmentScope = () => {
                if (connection.platformMode && (!connection.negotiatedCapabilities.includes(CAP_ATTACHMENT) || this.attachments?.available !== true)) {
                    throw new BridgeError("attachment/unavailable");
                }
                return { ...this.connectionScope(connection),
                    ...(shared ? { accountId: connection.platformPrincipal.accountId,
                        authorize: (sessionId) => {
                            guard?.();
                            let fence = attachmentFences.get(sessionId);
                            if (!fence) {
                                fence = captureSession(sessionId);
                                if (fence)
                                    attachmentFences.set(sessionId, fence);
                            }
                            fence?.();
                        } } : guard ? { authorize: guard } : {}),
                };
            };
            const fileScope = () => ({ ...this.connectionScope(connection),
                ...(objectGuard ? { authorize: objectGuard } : {}),
            });
            switch (frame.method) {
                case "nas/list":
                case "nas/directory":
                case "nas/read":
                    return await this.handleNasRequest(connection, frame);
                case "host/info":
                    return makeResOk(id, {
                        host: this.hostDescriptor,
                        caps: connection.platformMode ? this.platformCapabilities(shared, connection.platformContext) : this.capabilities(),
                        limits: { ...DEFAULT_LIMITS },
                        authEpoch: connection.authEpoch ?? 0,
                    });
                case "schedule/catalog":
                case "schedule/get":
                case "schedule/history":
                case "schedule/update":
                case "schedule/delete":
                case "schedule/pause":
                case "schedule/resume":
                case "schedule/run": {
                    const method = frame.method;
                    const read = method === "schedule/catalog" || method === "schedule/get" || method === "schedule/history";
                    const cap = method === "schedule/catalog" || method === "schedule/get" ? "schedule/read" : method;
                    const guard = this.interactionGuard(connection, cap, !read);
                    const operations = {
                        "schedule/catalog": () => this.schedules.catalog(args), "schedule/get": () => this.schedules.get(args),
                        "schedule/history": () => this.schedules.history(args), "schedule/update": () => this.schedules.update(args),
                        "schedule/delete": () => this.schedules.delete(args), "schedule/pause": () => this.schedules.pause(args),
                        "schedule/resume": () => this.schedules.resume(args), "schedule/run": () => this.schedules.run(args),
                    };
                    const value = await operations[method]();
                    // A durable Host mutation may have committed. Do not replay it or
                    // deliver its result after the initiating connection loses authority.
                    guard();
                    return makeResOk(id, value);
                }
                case "plugin/interactions/list":
                case "plugin/interactions/invoke":
                case "plugin/interactions/cancel": {
                    const parsed = frame.method === "plugin/interactions/list" ? parsePluginInteractionsListArgs(args)
                        : frame.method === "plugin/interactions/invoke" ? parsePluginInteractionsInvokeArgs(args) : parsePluginInteractionsCancelArgs(args);
                    const guard = this.interactionGuard(connection, CAP_PLUGIN_INTERACTIONS, true);
                    const session = this.pluginSessionGuard(connection, parsed.sessionId, guard, frame.method === "plugin/interactions/list");
                    await session();
                    guard();
                    const owner = { deviceId: connection.deviceId, connection, assertCurrent: guard };
                    const value = frame.method === "plugin/interactions/list" ? this.pluginInteractions.list(owner, args)
                        : frame.method === "plugin/interactions/cancel" ? this.pluginInteractions.cancel(owner, args)
                            : await this.pluginInteractions.invoke(owner, args);
                    guard();
                    await session();
                    guard();
                    return makeResOk(id, value);
                }
                case "notification/subscribe": {
                    if (effectiveRole !== "operator")
                        throw new BridgeError("auth/role-forbidden");
                    if (effectiveDeviceId !== connection.deviceId)
                        throw new BridgeError("auth/unknown-binding");
                    if (effectiveCertExpiry <= Date.now())
                        throw new BridgeError("auth/certificate-expired");
                    if (!this.notifications || !connection.negotiatedCapabilities.includes(CAP_NOTIFICATION_SUBSCRIBE))
                        throw new BridgeError("protocol/unknown-method");
                    return makeResOk(id, this.notifications.subscribe(connection, parseNotificationSubscribeArgs(args)));
                }
                case "notification/unsubscribe": {
                    if (!this.notifications || !connection.negotiatedCapabilities.includes(CAP_NOTIFICATION_SUBSCRIBE))
                        throw new BridgeError("protocol/unknown-method");
                    this.notifications.unsubscribe(connection.id, true);
                    return makeResOk(id, {});
                }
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
                    if (!connection.platformMode)
                        throw new BridgeError("protocol/unknown-method");
                    if (!connection.negotiatedCapabilities.includes(CAP_SESSION_REFERENCES))
                        throw new BridgeError("protocol/unsupported-capability");
                    const authorize = () => {
                        guard?.();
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
                    if (effectiveRole !== "operator")
                        throw new BridgeError("auth/role-forbidden");
                    const { operationId, ...parameters } = args;
                    if (connection.platformMode && operationId !== undefined && !isPlatformBusinessOperationId(operationId))
                        throw new BridgeError("request/invalid");
                    let settingsDispatched = false;
                    try {
                        if (frame.method === "command/execute") {
                            return makeResOk(id, await this.requireCommandCatalog().execute(parameters, {
                                authorize: guard, unknownOnError: connection.platformMode,
                                ...(connection.platformPrincipal ? { requestScope: connection.platformPrincipal.accountId } : {}),
                            }));
                        }
                        const patch = parseSettingsPatch(connection.platformMode ? parameters : args);
                        return makeResOk(id, await this.requireControls().update(patch, guard, () => { settingsDispatched = true; }));
                    }
                    catch (error) {
                        if (connection.platformMode && (settingsDispatched || error instanceof BridgeError && error.code === "operation/unknown")) {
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
                    const cursor = shared ? optionalString(args, "cursor") : undefined;
                    return makeResOk(id, await this.requireSessions().search({ query: requireString(args, "query"),
                        ...(archived === undefined ? {} : { archived }), ...(cursor === undefined ? {} : { cursor }) }, listScope));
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
                    return makeResOk(id, await this.requireSessions().create({
                        ...(workspaceId === undefined ? {} : { workspaceId }),
                        ...(cwd === undefined ? {} : { cwd }),
                        ...(agentPreset === undefined ? {} : { agentPreset }),
                    }));
                }
                case "session/rename":
                    return makeResOk(id, await this.requireSessions().rename({ sessionId: requireString(args, "sessionId"), title: requireString(args, "title") }));
                case "session/fork": {
                    const atSeq = optionalNumber(args, "atSeq");
                    const allowMigration = optionalBoolean(args, "allowMigration");
                    return makeResOk(id, await this.requireSessions().fork({ sessionId: requireString(args, "sessionId"), ...(atSeq === undefined ? {} : { atSeq }), ...(allowMigration === undefined ? {} : { allowMigration }) }));
                }
                case "session/archive": {
                    this.pluginInteractions.revokeSession(requireString(args, "sessionId"));
                    const stopActivity = optionalBoolean(args, "stopActivity");
                    return makeResOk(id, await this.withListInvalidation(this.requireWorkspaces().archiveSession({
                        sessionId: requireString(args, "sessionId"),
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
                    objectGuard?.();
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
                        if (connection.generation !== generation || connection.deviceId !== context.scope.deviceId || connection.bindingId !== context.scope.bindingId) {
                            throw new BridgeError("protocol/not-authenticated");
                        }
                    };
                    return makeResOk(id, await this.sessionAttachments.read({ ...context, generation, requestId: id, authorize }, parseSessionAttachmentArgs(args)));
                }
                case "session/history": {
                    const throughSeq = optionalNumber(args, "throughSeq");
                    if (throughSeq === undefined)
                        throw new BridgeError("protocol/args-invalid", "throughSeq is required");
                    const beforeSeq = optionalNumber(args, "beforeSeq");
                    const maxMessages = optionalNumber(args, "maxMessages");
                    return makeResOk(id, await this.requireSessions().page({ sessionId: requireString(args, "sessionId"), throughSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(maxMessages === undefined ? {} : { maxMessages }), ...(args.turnWindow === undefined ? {} : { turnWindow: args.turnWindow }) }));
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
                    }, guard));
                }
                case "session/stop":
                    return makeResOk(id, await this.requireSessions().cancel({ sessionId: requireString(args, "sessionId") }));
                case "session/goal/get":
                    return makeResOk(id, await this.goals.get({ sessionId: requireString(args, "sessionId") }));
                case "session/goal/update":
                    if (effectiveRole !== "operator")
                        throw new BridgeError("auth/role-forbidden");
                    return makeResOk(id, await this.goals.update(parseSessionGoalUpdateArgs(args), shared ? objectGuard : undefined));
                case "session/queue/update": {
                    const action = parseQueueAction(args);
                    return makeResOk(id, await this.requireSessions().updateQueue({
                        sessionId: requireString(args, "sessionId"),
                        itemId: requireString(args, "itemId"),
                        action,
                    }));
                }
                case "session/subscribe": {
                    const sessionId = requireString(args, "sessionId");
                    const assistantStream = optionalBoolean(args, "assistantStream");
                    const maxMessages = optionalNumber(args, "maxMessages");
                    const value = await this.requireSessions().subscribe(connection, {
                        sessionId,
                        ...(assistantStream === undefined ? {} : { assistantStream }),
                        ...(maxMessages === undefined ? {} : { maxMessages }),
                    }, objectGuard);
                    return makeResOk(id, value);
                }
                case "session/unsubscribe":
                    return makeResOk(id, this.requireSessions().unsubscribe(connection.id, requireString(args, "subId")));
                case "session/activity":
                    return makeResOk(id, await this.activity.list({ sessionId: requireString(args, "sessionId") }, organization));
                case "session/activity/history": {
                    const childSessionId = requireString(args, "childSessionId");
                    if (shared)
                        captureSession(childSessionId);
                    const authorize = shared ? () => objectGuard?.() : undefined;
                    const canRead = shared ? (relatedId) => {
                        try {
                            captureSession(relatedId)?.();
                            return true;
                        }
                        catch {
                            return false;
                        }
                    } : undefined;
                    return makeResOk(id, await this.activity.history({ sessionId: requireString(args, "sessionId"), childSessionId,
                        throughSeq: optionalNumber(args, "throughSeq"), beforeSeq: optionalNumber(args, "beforeSeq"), maxMessages: optionalNumber(args, "maxMessages"),
                    }, authorize, canRead));
                }
                case "session/job/output":
                    return makeResOk(id, await this.activity.output({ sessionId: requireString(args, "sessionId"), jobId: requireString(args, "jobId"), from: optionalNumber(args, "from"), maxBytes: optionalNumber(args, "maxBytes") }, objectGuard));
                case "session/job/kill":
                    return makeResOk(id, await this.activity.kill({ sessionId: requireString(args, "sessionId"), jobId: requireString(args, "jobId"), reason: optionalString(args, "reason") }, objectGuard));
                case "session/projections":
                    return makeResOk(id, await this.requireSessions().projections({ sessionId: requireString(args, "sessionId") }));
                case "attachment/begin":
                    return makeResOk(id, this.requireAttachments().begin(parseAttachmentBeginArgs(args), attachmentScope()));
                case "attachment/chunk":
                    return makeResOk(id, this.requireAttachments().chunk(parseAttachmentChunkArgs(args), attachmentScope()));
                case "attachment/commit":
                    return makeResOk(id, await this.requireAttachments().commit({ uploadId: parseUploadId(args) }, attachmentScope()));
                case "attachment/abort":
                    return makeResOk(id, this.requireAttachments().abort({ uploadId: parseUploadId(args) }, attachmentScope()));
                case "file/list":
                    return makeResOk(id, await this.requireFiles().list(fileScope(), {
                        sessionId: requireString(args, "sessionId"),
                        ...(optionalNumber(args, "turnWindow") === undefined ? {} : { turnWindow: optionalNumber(args, "turnWindow") }),
                        ...(optionalNumber(args, "maxItems") === undefined ? {} : { maxItems: optionalNumber(args, "maxItems") }),
                    }));
                case "file/stat":
                    return makeResOk(id, await this.requireFiles().stat(fileScope(), {
                        sessionId: requireString(args, "sessionId"),
                        target: parseDeliverableTarget(args),
                        ...(optionalString(args, "expectedVersion") === undefined ? {} : { expectedVersion: optionalString(args, "expectedVersion") }),
                    }));
                case "file/read":
                    return makeResOk(id, await this.requireFiles().read(fileScope(), connection.id, {
                        sessionId: requireString(args, "sessionId"),
                        target: parseDeliverableTarget(args),
                        ...(optionalNumber(args, "offset") === undefined ? {} : { offset: optionalNumber(args, "offset") }),
                        ...(optionalNumber(args, "length") === undefined ? {} : { length: optionalNumber(args, "length") }),
                        ...(args.purpose === undefined ? {} : { purpose: parseFilePurpose(args.purpose) }),
                        ...(optionalString(args, "expectedVersion") === undefined ? {} : { expectedVersion: optionalString(args, "expectedVersion") }),
                    }));
                case "file/read/abort":
                    return makeResOk(id, this.requireFiles().abort(fileScope(), connection.id, {
                        sessionId: requireString(args, "sessionId"),
                        target: parseDeliverableTarget(args),
                    }));
                case "file/preview/stat":
                case "file/preview/read": {
                    const ctx = this.previewContext(connection, CAP_FILE_PREVIEW, objectGuard);
                    if (args.format !== "pdf")
                        throw new BridgeError("protocol/args-invalid");
                    const parsed = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), format: "pdf", ...previewVersions(args) };
                    const service = this.requireFilePreviews();
                    return makeResOk(id, frame.method === "file/preview/stat" ? await service.previewStat(ctx, parsed) : await service.previewRead(ctx, { ...parsed, ...previewWindow(args) }));
                }
                case "file/preview/abort": {
                    const ctx = this.previewContext(connection, CAP_FILE_PREVIEW, objectGuard);
                    if (args.format !== "pdf")
                        throw new BridgeError("protocol/args-invalid");
                    return makeResOk(id, this.requireFilePreviews().abort(ctx, { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "pdf"));
                }
                case "file/resource/stat":
                case "file/resource/read": {
                    const ctx = this.previewContext(connection, CAP_FILE_RESOURCE, objectGuard);
                    const parsed = { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args), relativePath: requireString(args, "relativePath"), ...previewVersions(args) };
                    const service = this.requireFilePreviews();
                    return makeResOk(id, frame.method === "file/resource/stat" ? await service.resourceStat(ctx, parsed) : await service.resourceRead(ctx, { ...parsed, ...previewWindow(args) }));
                }
                case "file/resource/abort":
                    return makeResOk(id, this.requireFilePreviews().abort(this.previewContext(connection, CAP_FILE_RESOURCE, objectGuard), { sessionId: requireString(args, "sessionId"), target: parseDeliverableTarget(args) }, "resource"));
                case "device/capabilities": {
                    if (!Array.isArray(args.tools))
                        throw new BridgeError("protocol/args-invalid", "tools must be an array");
                    const reports = args.tools.map((entry) => {
                        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
                            throw new BridgeError("protocol/args-invalid", "tools[] entries must be objects");
                        }
                        const record = entry;
                        const state = requireString(record, "state");
                        if (state !== "granted" && state !== "partial" && state !== "denied" && state !== "unavailable" && state !== "unsupported") {
                            throw new BridgeError("protocol/args-invalid", "tools[].state is not a known state");
                        }
                        const version = optionalNumber(record, "v");
                        const granted = record.granted;
                        return {
                            id: requireString(record, "id"),
                            v: version ?? 1,
                            ...(granted === undefined || !Array.isArray(granted) ? {} : { granted: granted }),
                            state,
                        };
                    });
                    const value = await this.requireDeviceTools().setCapabilities(this.deviceConnection(connection), reports);
                    return makeResOk(id, value);
                }
                case "device/tools/list":
                    return makeResOk(id, { grants: this.requireDeviceTools().listGrants() });
                case "device/grant":
                    return makeResOk(id, await this.requireDeviceTools().grant({ id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (frame) => connection.send(frame) }, { toolId: requireString(args, "toolId"), scope: requireString(args, "scope"), ...(optionalNumber(args, "expiresAt") === undefined ? {} : { expiresAt: optionalNumber(args, "expiresAt") }) }));
                case "device/revoke":
                    await this.requireDeviceTools().revoke({ id: connection.id, deviceId: connection.deviceId, bindingId: connection.bindingId, authEpoch: connection.authEpoch, send: (frame) => connection.send(frame) }, { ...(args.toolId === undefined ? {} : { toolId: requireString(args, "toolId") }), ...(args.scope === undefined ? {} : { scope: requireString(args, "scope") }) });
                    return makeResOk(id, {});
                case "pending/list":
                    return makeResOk(id, this.requirePending().list(shared ? connection : undefined, listScope?.canRead));
                case "approval/respond": {
                    const value = requireString(args, "value");
                    if (value !== "allowed-once" && value !== "rejected")
                        throw new BridgeError("protocol/args-invalid", "approval value must be allowed-once or rejected");
                    return makeResOk(id, await this.requirePending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "approval", { value }));
                }
                case "question/respond": {
                    if (!Array.isArray(args.answers))
                        throw new BridgeError("protocol/args-invalid", "answers must be an array");
                    return makeResOk(id, await this.requirePending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "question", { answers: args.answers }));
                }
                default:
                    throw new BridgeError("protocol/unknown-method", "unknown method " + frame.method);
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
        if (!connection.platformMode)
            throw new BridgeError("protocol/unknown-method");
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
        if (connection.platformMode)
            return this.platformCurrent(connection);
        if (!this.store)
            return false;
        const authorization = checkConnectionAuthorization(this.store.current, connection.bindingId, connection.authEpoch);
        return authorization.ok && authorization.binding.role === "operator" && authorization.binding.deviceId === connection.deviceId
            && authorization.binding.certificateExpiresAt > Date.now();
    }
    readyRegistrations() {
        const registrations = new Set();
        for (const connection of this.transport?.readyConnections() ?? []) {
            if (connection.platformPrincipal && this.platformCurrent(connection))
                registrations.add(connection.platformPrincipal.registrationId);
        }
        return registrations;
    }
    enqueuePush(event) {
        this.push?.enqueue(event, this.readyRegistrations());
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
            if (connection.platformMode && !this.platformCanRead(connection, record.sessionId))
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
    canListSessionReferences(context) {
        if (context?.mode !== "exclusive" || !context.actions.includes("session.read"))
            return false;
        const policy = this.platformPlane?.authority.effectivePolicy();
        return !!policy?.fixedOwnerDomainId && policy.mode === "exclusive"
            && policy.exclusiveOwnerAccountId === context.principal.accountId;
    }
    platformCapabilities(shared, context) {
        const base = this.capabilities();
        if (!shared && this.canListSessionReferences(context) && this.sessionReferences.available)
            base.push(CAP_SESSION_REFERENCES);
        const allowed = shared ? base.filter((cap) => PLATFORM_SHARED_METHODS.has(cap) || [CAP_FILE, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE,
            CAP_SESSION_QUEUE, CAP_SESSION_ATTACHMENT, CAP_NOTIFICATION_SUBSCRIBE, CAP_NOTIFICATION_PENDING, CAP_PLUGIN_INTERACTIONS, CAP_ATTACHMENT,
            ...SCHEDULE_CAPABILITIES].includes(cap)) : base;
        const nasCaps = this.nas.configured && this.config.platformControlEnabled !== false ? [CAP_NAS] : [];
        return [...new Set([CAP_PLATFORM_SESSION_ACCESS, ...(this.push?.available ? [PUSH_CAPABILITY] : []), ...nasCaps, ...allowed])]
            .filter((cap) => cap !== "session/search" || !shared || this.sessions?.scopedSearchAvailable);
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
                    return this.requireSessions().create({ ...(workspace === undefined ? {} : { workspaceId: workspace }),
                        ...(request.cwd === null ? {} : { cwd: request.cwd }), ...(request.agentPreset === null ? {} : { agentPreset: request.agentPreset }) }, true);
                }, undefined, hostCreationErrorSessionId);
                return makeResOk(id, { sessionId: committed(result).sessionId });
            }
            case "session/fork": {
                const sessionId = requireString(args, "sessionId");
                const authorize = captureSession(sessionId);
                const input = { sessionId, atSeq: optionalNumber(args, "atSeq") ?? null, allowMigration: optionalBoolean(args, "allowMigration") ?? null };
                const result = await service.create(actor, { operationId: operationId(), kind: "fork", sourceSessionId: sessionId, input }, (request) => {
                    authorize?.();
                    return this.requireSessions().fork({ sessionId: request.sessionId, ...(request.atSeq === null ? {} : { atSeq: request.atSeq }),
                        ...(request.allowMigration === null ? {} : { allowMigration: request.allowMigration }) }, true);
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
                    const scope = { ...this.connectionScope(connection), accountId: actor.principal.accountId, ...(authorize && { authorize }) };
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
                const authorize = captureSession(sessionId);
                const kind = method === "approval/respond" ? "approval" : "question";
                const value = kind === "approval" ? requireString(args, "value") : null;
                if (kind === "approval" && value !== "allowed-once" && value !== "rejected")
                    throw new BridgeError("protocol/args-invalid");
                if (kind === "question" && !Array.isArray(args.answers))
                    throw new BridgeError("protocol/args-invalid");
                const payload = value === "allowed-once" || value === "rejected" ? { value } : { answers: args.answers };
                const original = operationId();
                if (storedSession === undefined && !service.operation(actor, original))
                    throw new BridgeError("session/not-found");
                const result = await service.run(actor, { operationId: original, action: method, sessionId, input: { pendingId, payload } }, (request) => pending.respond(actor.principal.deviceId, actor.principal.bindingId, request.pendingId, kind, request.payload, (actual) => {
                    if (actual !== sessionId)
                        throw new BridgeError("session/not-found");
                    authorize?.();
                }, original), {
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
            if (cap === CAP_PLUGIN_INTERACTIONS && !this.pluginInteractionsProvided)
                continue;
            if (SCHEDULE_CAPABILITIES.includes(cap) && !this.scheduleCapabilityAvailable(cap))
                continue;
            if (cap === CAP_NOTIFICATION_SUBSCRIBE && !this.notifications)
                continue;
            if (cap === CAP_NOTIFICATION_PENDING && !this.pendingFreshness)
                continue;
            if (cap === "session/activity/history" && !activity.subagents)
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
    onConnectionClosed(connection, code, reason) {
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
        this.log("info", "phone disconnected: " + (connection.deviceId ?? "unauthenticated") + " code=" + code + " reason=" + reason);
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
    interactionGuard(connection, capability, operator) {
        const scope = this.connectionScope(connection);
        const { id, generation, authEpoch } = connection;
        const guard = () => {
            if (this.stopped || connection.id !== id || connection.generation !== generation || connection.authEpoch !== authEpoch ||
                connection.deviceId !== scope.deviceId || connection.bindingId !== scope.bindingId || connection.state !== "ready" ||
                !this.transport?.readyConnections().includes(connection))
                throw new BridgeError("protocol/not-authenticated");
            if (!connection.negotiatedCapabilities.includes(capability) || !this.capabilities().includes(capability))
                throw new BridgeError("protocol/unsupported-capability");
            const result = this.store && checkConnectionAuthorization(this.store.current, scope.bindingId, authEpoch);
            if (!result || !result.ok)
                throw new BridgeError(result && !result.ok ? result.code : "protocol/not-authenticated");
            if (result.binding.deviceId !== scope.deviceId || result.binding.bindingId !== scope.bindingId)
                throw new BridgeError("auth/unknown-binding");
            if (operator && result.binding.role !== "operator")
                throw new BridgeError("auth/role-forbidden");
            if (result.binding.certificateExpiresAt <= Date.now())
                throw new BridgeError("auth/certificate-expired");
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
        const scope = this.connectionScope(connection);
        const authorize = () => {
            if (connection.state !== "ready" || !connection.negotiatedCapabilities.includes(capability))
                throw new BridgeError("protocol/unsupported-capability");
            if (connection.platformMode) {
                objectGuard?.();
                return;
            }
            const result = this.store && checkConnectionAuthorization(this.store.current, connection.bindingId, connection.authEpoch);
            if (!result || !result.ok)
                throw new BridgeError(result && !result.ok ? result.code : "protocol/not-authenticated");
            if (result.binding.role !== "operator")
                throw new BridgeError("auth/role-forbidden");
            if (result.binding.deviceId !== scope.deviceId || result.binding.bindingId !== scope.bindingId)
                throw new BridgeError("auth/unknown-binding");
            if (result.binding.certificateExpiresAt <= Date.now())
                throw new BridgeError("auth/certificate-expired");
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
        const draft = args.draft === true;
        if ((sessionId !== undefined && (draft || workspaceId !== undefined)) || (workspaceId !== undefined && !draft) || args.draft !== undefined && args.draft !== true) {
            throw new BridgeError("protocol/args-invalid", "skill/list accepts either sessionId or a draft");
        }
        if (sessionId !== undefined)
            return { sessionId };
        if (!draft)
            throw new BridgeError("protocol/args-invalid", "sessionId is required");
        if (workspaceId === undefined)
            return {};
        if (this.workspaces?.available !== true)
            throw new BridgeError("workspace/unavailable");
        const cwd = this.workspaces.pathFor(workspaceId);
        if (cwd === undefined)
            throw new BridgeError("workspace/not-found");
        return { cwd };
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
    adminDebug() {
        return {
            logs: [...this.recentLogs],
            owner: this.owner?.diagnostics() ?? null,
            pending: this.pending?.debugState() ?? null,
            subscriptions: this.sessions?.activeSubscriptionIds() ?? [],
            platform: this.platformPlane?.businessAvailabilityDiagnostics() ?? null,
        };
    }
    adminInfo() {
        return {
            host: this.hostDescriptor,
            hostPubKey: b64urlEncode(this.hostIdentity?.publicKey ?? new Uint8Array(32)),
            tlsFp: this.store?.current.tls.spkiFingerprint ?? "",
            wsUrl: this.wsUrl,
            adminUrl: this.admin?.url ?? "",
            caps: this.capabilities(),
            pending: this.pending?.debugState() ?? null,
            startedAt: this.store?.current.hostBootCount ?? 0,
        };
    }
    accountAuthority() {
        if (this.store === undefined)
            throw new BridgeError("internal/bridge-error", "bridge store not loaded");
        return new AccountAuthority(this.store, nowMs);
    }
    adminAccountStatus() {
        return this.accountAuthority().status();
    }
    async adminInitializeAccount(input) {
        const owner = await this.accountAuthority().initialize(input);
        return { initialized: true, owner };
    }
    adminBindings() {
        const data = this.store?.current;
        if (data === undefined)
            return { items: [] };
        return {
            hostId: this.hostId,
            items: Object.values(data.bindings).map((binding) => {
                const device = data.devices[binding.deviceId];
                return {
                    bindingId: binding.bindingId,
                    deviceId: binding.deviceId,
                    deviceName: device?.name ?? null,
                    platform: device?.platform ?? null,
                    role: binding.role,
                    authEpoch: binding.authEpoch,
                    createdAt: binding.createdAt,
                    certificateExpiresAt: binding.certificateExpiresAt,
                    revokedAt: binding.revokedAt ?? null,
                };
            }),
        };
    }
    async adminRevoke(input) {
        const body = asObject(input);
        const bindingId = optionalString(body, "bindingId");
        const deviceId = optionalString(body, "deviceId");
        if (bindingId === undefined && deviceId === undefined)
            throw new BridgeError("protocol/args-invalid", "bindingId or deviceId required");
        // Test/diagnostic hatch: keep sockets open so the per-request authorization
        // check (§8.5 #4) can be exercised deterministically. It never skips the
        // revocation itself; a revoked device's next request is still rejected.
        const closeConnections = optionalBoolean(body, "closeConnections") !== false;
        const store = this.store;
        if (store === undefined)
            throw new BridgeError("internal/bridge-error", "store not ready");
        const revokedBindings = [];
        const revokedDevices = [];
        const revokedEpochs = new Map();
        await store.mutate((state) => {
            if (bindingId !== undefined) {
                const binding = state.bindings[bindingId];
                if (binding === undefined)
                    throw new BridgeError("auth/unknown-binding");
                // Repeating a revoke must not increment the epoch again.
                if (binding.revokedAt === undefined) {
                    binding.revokedAt = nowMs();
                    binding.authEpoch += 1;
                    revokedEpochs.set(bindingId, binding.authEpoch);
                }
                revokedBindings.push(bindingId);
            }
            if (deviceId !== undefined) {
                const device = state.devices[deviceId];
                if (device === undefined)
                    throw new BridgeError("auth/unknown-binding");
                device.revokedAt = nowMs();
                revokedDevices.push(deviceId);
                for (const binding of Object.values(state.bindings)) {
                    if (binding.deviceId !== deviceId || binding.revokedAt !== undefined)
                        continue;
                    binding.revokedAt = nowMs();
                    binding.authEpoch += 1;
                    revokedBindings.push(binding.bindingId);
                    revokedEpochs.set(binding.bindingId, binding.authEpoch);
                }
            }
        });
        let closedConnections = 0;
        const revokeConnections = (bindingIdForFrame, connections, reason) => {
            const epoch = revokedEpochs.get(bindingIdForFrame) ?? store.current.bindings[bindingIdForFrame]?.authEpoch ?? 0;
            for (const connection of connections) {
                this.pluginInteractions.revokeConnection(connection);
                connection.send({
                    t: "binding/revoked",
                    bindingId: connection.bindingId ?? bindingIdForFrame,
                    authEpoch: revokedEpochs.get(connection.bindingId ?? bindingIdForFrame) ?? epoch,
                    reason,
                    at: nowMs(),
                });
                if (closeConnections) {
                    connection.close(4001, "revoked");
                    closedConnections += 1;
                }
            }
        };
        for (const revokedDevice of revokedDevices) {
            const connections = this.transport?.activeConnectionsForDevice(revokedDevice) ?? [];
            this.pending?.onDeviceRevoked(revokedDevice, connections);
            const deviceBindings = Object.values(store.current.bindings).filter((binding) => binding.deviceId === revokedDevice);
            for (const binding of deviceBindings)
                revokeConnections(binding.bindingId, connections.filter((connection) => connection.bindingId === binding.bindingId), "device-revoked");
        }
        const deviceBound = new Set(revokedDevices.flatMap((revokedDevice) => Object.values(store.current.bindings).filter((binding) => binding.deviceId === revokedDevice).map((binding) => binding.bindingId)));
        for (const revokedBinding of revokedBindings) {
            if (deviceBound.has(revokedBinding))
                continue;
            const connections = this.transport?.activeConnectionsForBinding(revokedBinding) ?? [];
            this.pending?.onBindingRevoked(revokedBinding, connections);
            revokeConnections(revokedBinding, connections, "binding-revoked");
        }
        return { revoked: true, bindings: revokedBindings, devices: revokedDevices, closeConnections, closedConnections };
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
    /**
     * Print an operator-facing line to the process stdout.
     *
     * `ctx.logger.info` is invisible in a default `dsh web` run (cordis buffers it
     * and app-boot only surfaces warn/error), so anything the user is expected to
     * read — above all the entry point they cannot otherwise discover — must go
     * through `console.log`, the same way `dsh web:` announces its own URL.
     */
    announce(message) {
        this.recentLogs.push(new Date().toISOString() + " info " + message);
        if (this.recentLogs.length > 500)
            this.recentLogs.shift();
        try {
            console.log("[mobile-bridge] " + message);
        }
        catch {
            // Never let a closed stdout break start-up.
        }
    }
    /**
     * Serve the legacy device bindings pages from the DSH Web server, so the GUI has
     * an entry point a user can actually click (see web-pages.ts for why). Both
     * halves are optional: without a route registry or the browser-session guard
     * the plugin keeps working through the loopback admin listener alone.
     */
    registerGuiPages() {
        const candidate = { webServer: this.ctx.webServer, connection: this.ctx.connection };
        if (typeof candidate.webServer.register !== "function" || typeof candidate.connection.authorizeIndex !== "function") {
            this.log("warn", "host has no web route registry or browser-session guard: /mobile-bridge pages are not registered (use the loopback admin URL)");
            return;
        }
        // Prefer the real service object as the receiver (prototype methods read
        // private state off `this`); only widen the static type where the optional
        // checks above have already proven the member exists.
        const webServer = candidate.webServer;
        const connection = candidate.connection;
        let base;
        try {
            base = this.ctx.webServer.getOrigin();
        }
        catch (error) {
            this.log("warn", "web server has no origin yet: /mobile-bridge pages are not registered (" + (error instanceof Error ? error.message : String(error)) + ")");
            return;
        }
        try {
            const dispose = registerWebPages({
                // Pass the SERVICE objects, not lifted methods: `register`/`authorizeIndex`
                // are prototype methods that read `this.exact` / `this.prefixes` /
                // `this.secret`, so calling them off a `{ register }` wrapper throws
                // "Cannot read properties of undefined (reading 'has')" at register time.
                webServer,
                connection,
                // `getOrigin`'s protocol is the listener's own, never a forwarded
                // header, so it is the only honest source for the cookie's Secure flag.
                secure: base.startsWith("https:"),
                deps: {
                    accountStatus: () => this.adminAccountStatus(),
                    initializeAccount: (input) => this.adminInitializeAccount(input),
                    bindings: () => this.adminBindings(),
                    revoke: (input) => this.adminRevoke(input),
                    hostInfo: () => this.adminInfo(),
                    log: (level, message) => this.log(level, message),
                },
            });
            this.shutdownDisposers.push(dispose);
            const url = base + WEB_PAGES_PATH + "/bindings";
            this.announce("mobile-bridge bindings in the DSH Web UI: " + url);
        }
        catch (error) {
            // A duplicate route means another bridge instance already claimed the
            // prefix; the admin listener below is still a working fallback.
            this.log("warn", "could not register /mobile-bridge pages: " + (error instanceof Error ? error.message : String(error)));
        }
    }
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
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
        this.sessionAttachments.dispose();
        this.notifications?.dispose();
        this.pendingFreshness?.disconnect();
        this.push?.dispose();
        this.deviceControl?.dispose();
        this.pending?.dispose();
        this.sessions?.dispose();
        await this.owner?.stop().catch(() => undefined);
        // (3) flush/drain the platform plane: an in-flight durable commit/ACK round
        // finishes and the authority file is fsynced per commit (nothing buffered),
        // then (4) the listeners/transport are closed last.
        await this.platformPlane?.stop().catch(() => undefined);
        this.platformPlane = undefined;
        await this.transport?.stop().catch(() => undefined);
        await this.admin?.stop().catch(() => undefined);
        this.attachments?.dispose();
        this.deviceTools?.dispose();
        await this.titleSummaries?.dispose().catch(() => undefined);
        this.started = false;
        this.log("info", "mobile bridge stopped");
    }
}
