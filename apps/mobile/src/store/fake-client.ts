/**
 * Fake AppClient for store/UI unit tests and for local UI work before the real
 * mobile/v1 client is wired. It implements contracts/client.ts only; it never
 * touches the network. The store treats it exactly like the real facade.
 *
 * Tests drive it through the `emit*` helpers (frames that a real bridge would
 * push) and assert on the recorded `calls` log.
 */
import type {
  AppClient,
  ClientEvents,
  CreateSessionOptions,
  CreateSessionResult,
  GatewayHostPresence,
  PairingApi,
  UploadAttachmentInput,
} from "../contracts/client.ts";
import type { AttachmentLimits } from "../attachments/types.ts";
import { DEFAULT_ATTACHMENT_LIMITS } from "../attachments/limits.ts";
import type { ChatReducer, ChatViewState } from "../contracts/chat.ts";
import { normalizeSessionMetrics, sessionProjectionAsOfSeq, unwrapSessionProjections } from "../ui/codex/session-metrics.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
// Runtime value (not a type): the fake's declared limits reuse the host defaults.
import { DEFAULT_LIMITS } from "@dsh-mobile/protocol";
import { preserveHostPreferences } from "./host-store.ts";
import type { ConnectionPhase, HostBinding, HostStore } from "../contracts/host.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { AppDependencies } from "./deps.ts";
import { deviceCryptoStub, pairingApiStub } from "./fakes.ts";
import type {
  AnswerValue,
  ApprovalRequestFrame,
  ArchivedFilter,
  AssistantFrame,
  AssistantInnerFrame,
  BindingRevokedFrame,
  ByeFrame,
  EventFrame,
  HelloOkFrame,
  InteractionClosedFrame,
  Limits,
  MethodValueMap,
  MethodArgsMap,
  PendingItem,
  QuestionAnswerItem,
  QuestionRequestFrame,
  RawSessionEvent,
  RespondValue,
  SendContentPart,
  SessionPage,
  SessionSnapshot,
  SessionSummary,
  SessionListPageArgs,
  SessionListPageValue,
  SubEndFrame,
  UploadedAttachment,
  ControlCatalog,
  SessionControlSettings,
  SessionSettingsPatch,
  ProjectionValue,
  WorkspaceListValue,
  WorkspaceSummary,
} from "@dsh-mobile/protocol";

export interface FakeCall {
  method: string;
  args: unknown;
}

export interface FakeClientOptions {
  hosts?: HostBinding[];
  sessions?: SessionSummary[];
  pending?: PendingItem[];
  now?: () => number;
  respondSettleState?: RespondValue["settleState"];
  autoSettle?: boolean;
  failConnect?: Error;
  failSend?: Error;
  failCreate?: Error;
  failWorkspaces?: Error;
  snapshots?: Record<string, SessionSnapshot>;
  /** Stubbed Gateway presence results for C5 tests. */
  gatewayPresence?: GatewayHostPresence[];
  /** When false the fake behaves like a host without a workspace controller. */
  workspaceCapability?: boolean;
  workspaces?: WorkspaceSummary[];
  archivedSessionIds?: string[];
  /**
   * Pin set projected by `workspace/list`. Undefined models an older host that
   * exposes no pin set at all (the phone must then hide every pin affordance).
   */
  pinnedSessionIds?: string[];
  defaultWorkspaceId?: string;
  capabilities?: string[];
  controlCatalog?: ControlCatalog | null;
  sessionSettings?: Record<string, SessionControlSettings>;
  projections?: Record<string, ProjectionValue>;
  failSettingsUpdate?: Error;
  /** When false the fake behaves like a host without the `attachment` cap. */
  attachmentCapability?: boolean;
  /** Overrides merged over DEFAULT_ATTACHMENT_LIMITS. */
  attachmentLimits?: Partial<AttachmentLimits>;
  /** Thrown by uploadAttachment (retryable test paths). */
  failUpload?: Error;
  /** Thrown by sendContent (attachment prompt failures). */
  failSendContent?: Error;
  activity?: Record<string, MethodValueMap["session/activity"]>;
  subagentHistories?: Record<string, MethodValueMap["session/activity/history"]>;
  jobOutputs?: Record<string, MethodValueMap["session/job/output"]>;
  /**
   * Session ids the fake host reports as running (`session.running`). Archiving
   * one without `stopActivity` is refused with `session/active`, exactly like
   * the host verb (§1.4).
   */
  organizationSessionActive?: string[];
  /** Thrown by every organization mutation (archive/unarchive/pin/unpin/reorder). */
  failOrganization?: Error;
  /** Thrown by `forkSession` only. */
  failFork?: Error;
  /**
   * Projection value returned by `sessionProjections`. The queue tests set this
   * to drive the `inbox` projection through the reducer, exactly as a real host
   * would; leaving a session out models the cold/unattached case where `inbox`
   * is absent from `values`.
   */
  sessionQueue?: Record<string, ProjectionValue>;
  /** Thrown by `updateSessionQueue` (protocol §5.13 failure paths). */
  sessionGoals?: Record<string, MethodValueMap["session/goal/get"]>;
  failGoalRead?: Error;
  failGoalUpdate?: Error;
  failSessionQueue?: Error;
}

export interface FakeClient extends AppClient {
  readonly capabilities: string[];
  readonly attachmentLimits: AttachmentLimits;
  uploadAttachment(
    sessionId: string,
    input: UploadAttachmentInput,
    onProgress?: (received: number, total: number) => void,
  ): Promise<UploadedAttachment>;
  sendContent(
    sessionId: string,
    requestId: string,
    content: SendContentPart[],
    mode: "queue" | "steer",
  ): Promise<MethodValueMap["session/send"]>;
  controlCatalog(): Promise<ControlCatalog | null>;
  sessionSettings(sessionId: string): Promise<SessionControlSettings | null>;
  updateSessionSettings(patch: SessionSettingsPatch): Promise<SessionControlSettings>;
  sessionProjections(sessionId: string): Promise<ProjectionValue>;
  sessionGoal(sessionId: string): Promise<MethodValueMap["session/goal/get"]>;
  updateSessionGoal(args: MethodArgsMap["session/goal/update"]): Promise<MethodValueMap["session/goal/update"]>;
  setSessionGoal(sessionId: string, value: MethodValueMap["session/goal/get"]): void;
  /** Pending-inbox mutation (protocol §5.13); records the call for assertions. */
  updateSessionQueue(args: MethodArgsMap["session/queue/update"]): Promise<MethodValueMap["session/queue/update"]>;
  /** Replace the projection for one session (drives the queue through the reducer). */
  setSessionQueue(sessionId: string, value: ProjectionValue | undefined): void;
  /** Session organization (protocol §5.8.2/§5.8.4); mutates the fake host sets. */
  archiveSession(sessionId: string, options?: { stopActivity?: boolean }): Promise<string[]>;
  unarchiveSession(sessionId: string): Promise<string[]>;
  pinSession(sessionId: string): Promise<string[]>;
  unpinSession(sessionId: string): Promise<string[]>;
  reorderSession(sessionId: string, beforeSessionId?: string): Promise<{ workspaceId: string; sessionIds: string[] }>;
  forkSession(sessionId: string): Promise<{ sessionId: string }>;
  /** Replace the handler bag (the store calls this when available). */
  setEvents(events: ClientEvents): void;
  readonly calls: FakeCall[];
  readonly hosts: HostBinding[];
  setSessions(sessions: SessionSummary[]): void;
  /** Replace the workspace list (tests simulating a host-side add/remove). */
  setWorkspaces(
    workspaces: WorkspaceSummary[],
    options?: { defaultWorkspaceId?: string; archivedSessionIds?: string[]; pinnedSessionIds?: string[] },
  ): void;
  setPending(items: PendingItem[], revision?: number): void;
  /** Flip send failure for retry-semantics tests. */
  setFailCreate(error: Error | undefined): void;
  setFailSend(error: Error | undefined): void;
  /** Flip attachment upload failure for retry-semantics tests. */
  setFailUpload(error: Error | undefined): void;
  /** Flip attachment prompt (sendContent) failure for retry tests. */
  setFailSendContent(error: Error | undefined): void;
  /** Flip the pending-inbox mutation failure (protocol §5.13 test paths). */
  setFailSessionQueue(error: Error | undefined): void;
  setGatewayPresence(items: GatewayHostPresence[]): void;
  emitPhase(phase: ConnectionPhase): void;
  emitBye(frame: ByeFrame): void;
  emitEvent(sessionId: string, event: RawSessionEvent): void;
  emitEventFrame(frame: EventFrame): void;
  emitAssistant(sessionId: string, frame: AssistantInnerFrame): void;
  emitAssistantFrame(frame: AssistantFrame): void;
  emitSubEnd(frame: SubEndFrame): void;
  emitApproval(frame: ApprovalRequestFrame): void;
  emitQuestion(frame: QuestionRequestFrame): void;
  /** Emit the authoritative pending/list reconciliation (protocol §7.6, A5). */
  emitPendingReconciled(list: { revision: number; items: PendingItem[]; scopeReset: boolean }): void;
  emitClosed(frame: InteractionClosedFrame): void;
  emitRevoked(frame: BindingRevokedFrame): void;
  emitResyncRequired(sessionId: string, reason: string): void;
  emitAssistantRebaseline(sessionId: string, attemptId: string, reason: string): void;
}

const FAKE_LIMITS: Limits = {
  maxFrameBytes: 1024 * 1024,
  pingIntervalMs: 25_000,
  pongTimeoutMs: 10_000,
  idleTimeoutMs: 75_000,
  reqTimeoutMs: 15_000,
  maxInFlight: 16,
  pendingRetentionMs: 3_600_000,
  attachmentMaxBytes: DEFAULT_ATTACHMENT_LIMITS.maxBytes,
  attachmentChunkBytes: DEFAULT_ATTACHMENT_LIMITS.chunkBytes,
  attachmentMaxCount: DEFAULT_ATTACHMENT_LIMITS.maxCount,
  attachmentTtlMs: DEFAULT_ATTACHMENT_LIMITS.ttlMs,
  // Deliverable-file caps (protocol §5.11) are not exercised by the fake's
  // attachment path, so they mirror the host's declared defaults rather than
  // inventing a second set of numbers the tests would then freeze.
  fileReadChunkBytes: DEFAULT_LIMITS.fileReadChunkBytes,
  fileMaxBytes: DEFAULT_LIMITS.fileMaxBytes,
  filePreviewMaxBytes: DEFAULT_LIMITS.filePreviewMaxBytes,
  fileReadMaxInFlight: DEFAULT_LIMITS.fileReadMaxInFlight,
  fileListMaxItems: DEFAULT_LIMITS.fileListMaxItems,
};

export function makeFakeHost(overrides: Partial<HostBinding> = {}): HostBinding {
  const hostId = overrides.hostId ?? "h_0123456789abcdef0123456789abcdef";
  const hostName = overrides.hostName ?? "书房 PC";
  const hostPubKey = overrides.hostPubKey ?? "B".repeat(43);
  const tlsFp = overrides.tlsFp ?? "A".repeat(43);
  const bindingId = overrides.bindingId ?? "b_00112233445566778899aabbccddeeff";
  const authEpoch = overrides.authEpoch ?? 1;
  return {
    hostId,
    hostName,
    platform: overrides.platform ?? "windows",
    dshVersion: overrides.dshVersion ?? "0.2.1-rc.2",
    bridgeVersion: overrides.bridgeVersion ?? "0.1.0",
    wsUrl: overrides.wsUrl ?? "wss://192.168.1.8:3780/mobile/v1",
    tlsFp,
    hostPubKey,
    bindingId,
    role: "operator",
    authEpoch,
    certificate: {
      v: "mobile/v1",
      kind: "binding-certificate",
      hostId,
      hostName,
      hostPubKey,
      deviceId: "d_0123456789abcdef0123456789abcdef",
      devicePubKey: "C".repeat(43),
      bindingId,
      role: "operator",
      authEpoch,
      tlsFp,
      issuedAt: 1_760_000_000_000,
      expiresAt: 1_776_000_000_000,
      sig: { alg: "Ed25519", sig: "D".repeat(86) },
    },
    addedAt: overrides.addedAt ?? 1_760_000_000_000,
    lastSeenAt: overrides.lastSeenAt,
    lastUsedAt: overrides.lastUsedAt,
    ...(overrides.gatewayUrl === undefined ? {} : { gatewayUrl: overrides.gatewayUrl }),
    ...(overrides.gatewayPin === undefined ? {} : { gatewayPin: overrides.gatewayPin }),
    ...(overrides.hidden === undefined ? {} : { hidden: overrides.hidden }),
    ...(overrides.preferredTransport === undefined ? {} : { preferredTransport: overrides.preferredTransport }),
  };
}

export function makeFakeSession(overrides: Partial<SessionSummary> & { sessionId: string }): SessionSummary {
  return { title: "会话 " + overrides.sessionId, running: false, updatedAt: 1_760_000_000_000, ...overrides };
}

/**
 * Simplified bridge projection (protocol §2.2): pinned sessions first in pin
 * order (most recently pinned first), then everything else in upstream order.
 * Sessions with no pin set keep the upstream order untouched.
 */
function sortedSessionList<Row>(
  rows: readonly Row[],
  pinnedSessionIds: readonly string[] | undefined,
  sessionIdOf: (row: Row) => string,
): Row[] {
  if (pinnedSessionIds === undefined || pinnedSessionIds.length === 0) return [...rows];
  const byId = new Map(rows.map((row) => [sessionIdOf(row), row]));
  const pinned: Row[] = [];
  for (const sessionId of pinnedSessionIds) {
    const row = byId.get(sessionId);
    if (row !== undefined && !pinned.includes(row)) pinned.push(row);
  }
  const pinnedSet = new Set(pinned);
  return [...pinned, ...rows.filter((row) => !pinnedSet.has(row))];
}

function emptyEvents(): ClientEvents {
  return {
    onPhase: () => undefined,
    onEvent: () => undefined,
    onAssistant: () => undefined,
    onSubEnd: () => undefined,
    onApproval: () => undefined,
    onQuestion: () => undefined,
    onInteractionClosed: () => undefined,
    onBindingRevoked: () => undefined,
    onResyncRequired: () => undefined,
    onAssistantRebaseline: () => undefined,
    onPendingReconciled: () => undefined,
  };
}

export class FakeClientImpl implements FakeClient {
  events: ClientEvents = emptyEvents();
  currentHost: HostBinding | null = null;
  phase: ConnectionPhase = { kind: "offline" };
  reconnecting = false;
  activeSessionId: string | null = null;
  hello: HelloOkFrame | undefined = undefined;
  limits: Limits | undefined = undefined;
  readonly calls: FakeCall[] = [];

  private readonly options: FakeClientOptions;
  private readonly settingsBySession: Record<string, SessionControlSettings>;
  private readonly fakeCatalog: ControlCatalog | null;
  private readonly now: () => number;
  private readonly respondSettleState: RespondValue["settleState"];
  private readonly autoSettle: boolean;
  private readonly failConnect: Error | undefined;
  private failSend: Error | undefined;
  private failCreate: Error | undefined;
  private readonly failWorkspaces: Error | undefined;
  private readonly attachmentCapability: boolean;
  private readonly attachmentLimitsValue: AttachmentLimits;
  private failUpload: Error | undefined;
  private failSendContent: Error | undefined;
  private readonly snapshots: Record<string, SessionSnapshot>;
  private readonly bufferedEvents: Record<string, EventFrame[]> = {};
  private readonly workspaceCapability: boolean;
  private workspaceList: WorkspaceSummary[];
  private archivedSessionIds: string[];
  private pinnedSessionIds: string[] | undefined;
  private runningSessionIds: Set<string>;
  private defaultWorkspaceId: string | undefined;
  private hostList: HostBinding[];
  private sessionList: SessionSummary[];
  private pendingItems: PendingItem[];
  private pendingRevision = 1;
  private generation = 0;
  private subCounter = 0;
  private createdCounter = 0;
  private lastSubId: string | null = null;
  private gatewayPresence: GatewayHostPresence[];

  constructor(options: FakeClientOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.respondSettleState = options.respondSettleState ?? "submitted";
    this.autoSettle = options.autoSettle ?? false;
    this.failConnect = options.failConnect;
    this.failSend = options.failSend;
    this.failCreate = options.failCreate;
    this.failWorkspaces = options.failWorkspaces;
    this.attachmentCapability = options.attachmentCapability ?? true;
    this.attachmentLimitsValue = { ...DEFAULT_ATTACHMENT_LIMITS, ...options.attachmentLimits };
    this.failUpload = options.failUpload;
    this.failSendContent = options.failSendContent;
    this.snapshots = options.snapshots ?? {};
    this.workspaceCapability = options.workspaceCapability ?? true;
    this.workspaceList = options.workspaces ?? [];
    this.archivedSessionIds = options.archivedSessionIds ?? [];
    this.pinnedSessionIds = options.pinnedSessionIds;
    this.runningSessionIds = new Set(options.organizationSessionActive ?? []);
    this.defaultWorkspaceId = options.defaultWorkspaceId;
    this.hostList = options.hosts ?? [];
    this.sessionList = options.sessions ?? [];
    this.pendingItems = options.pending ?? [];
    this.options = options;
    this.settingsBySession = { ...options.sessionSettings };
    this.fakeCatalog = options.controlCatalog === undefined ? {
      models: [{ id: "fake-default", label: "Fake model", provider: "fake", model: "default", reasoningEfforts: ["low", "high"] }],
      presets: [{ id: "default", label: "Default" }], permissions: [{ id: "ask", label: "Ask" }, { id: "auto", label: "Auto" }],
      canSelectModel: true, canSelectPreset: true, canSelectPermission: true, canManageWorkspaces: this.workspaceCapability,
    } : options.controlCatalog;
    this.gatewayPresence = options.gatewayPresence ?? [];
  }

  get hosts(): HostBinding[] {
    return this.hostList;
  }

  setEvents(events: ClientEvents): void {
    this.events = { ...this.events, ...events };
  }

  setSessions(sessions: SessionSummary[]): void {
    this.sessionList = sessions;
  }

  /** Replace the workspace list (tests simulating a host-side add/remove). */
  setWorkspaces(
    workspaces: WorkspaceSummary[],
    options: { defaultWorkspaceId?: string; archivedSessionIds?: string[]; pinnedSessionIds?: string[] } = {},
  ): void {
    this.workspaceList = workspaces;
    if (options.defaultWorkspaceId !== undefined) this.defaultWorkspaceId = options.defaultWorkspaceId;
    if (options.archivedSessionIds !== undefined) this.archivedSessionIds = options.archivedSessionIds;
    if (options.pinnedSessionIds !== undefined) this.pinnedSessionIds = options.pinnedSessionIds;
  }

  setPending(items: PendingItem[], revision?: number): void {
    this.pendingItems = items;
    this.pendingRevision = revision ?? this.pendingRevision + 1;
  }

  setFailCreate(error: Error | undefined): void {
    this.failCreate = error;
  }

  setFailSend(error: Error | undefined): void {
    this.failSend = error;
  }

  setFailUpload(error: Error | undefined): void {
    this.failUpload = error;
  }

  setFailSendContent(error: Error | undefined): void {
    this.failSendContent = error;
  }

  /** Flip the pending-inbox mutation failure (protocol §5.13 test paths). */
  setFailSessionQueue(error: Error | undefined): void {
    (this.options as { failSessionQueue?: Error }).failSessionQueue = error;
  }

  // -- connection ---------------------------------------------------------

  private pushPhase(phase: ConnectionPhase): void {
    this.phase = phase;
    this.events.onPhase(phase);
  }

  emitPhase(phase: ConnectionPhase): void {
    this.pushPhase(phase);
  }

  private readyFrame(host: HostBinding): HelloOkFrame {
    this.generation += 1;
    return {
      t: "hello_ok",
      v: "mobile/v1",
      hostBootId: "boot-1",
      generation: this.generation,
      host: {
        hostId: host.hostId,
        name: host.hostName,
        platform: host.platform,
        dshVersion: host.dshVersion ?? "0.2.1-rc.2",
        bridgeVersion: host.bridgeVersion ?? "0.1.0",
      },
      binding: {
        bindingId: host.bindingId,
        role: "operator",
        authEpoch: host.authEpoch,
        certificateExpiresAt: host.certificate.expiresAt,
        authMode: "lan-local",
      },
      caps: this.capabilities,
      limits: { ...FAKE_LIMITS },
      time: this.now(),
    };
  }

  async connectHost(host: HostBinding): Promise<HelloOkFrame> {
    this.calls.push({ method: "connectHost", args: host.hostId });
    if (this.failConnect !== undefined) {
      this.pushPhase({ kind: "fatal", message: this.failConnect.message });
      throw this.failConnect;
    }
    this.currentHost = host;
    this.pushPhase({ kind: "connecting", attempt: 1 });
    this.pushPhase({ kind: "handshaking" });
    const frame = this.readyFrame(host);
    this.hello = frame;
    this.limits = FAKE_LIMITS;
    this.pushPhase({ kind: "ready", generation: frame.generation, hostBootId: frame.hostBootId, since: this.now() });
    return frame;
  }

  async switchHost(host: HostBinding): Promise<void> {
    this.calls.push({ method: "switchHost", args: host.hostId });
    this.activeSessionId = null;
    await this.connectHost(host);
  }

  async disconnect(options?: { reason?: string; stopReconnect?: boolean }): Promise<void> {
    this.calls.push({ method: "disconnect", args: options ?? {} });
    this.activeSessionId = null;
    this.reconnecting = false;
    this.pushPhase({ kind: "offline" });
  }

  setForeground(foreground: boolean): void {
    this.calls.push({ method: "setForeground", args: foreground });
  }

  retryNow(): void {
    this.calls.push({ method: "retryNow", args: {} });
  }

  // -- sessions -----------------------------------------------------------

  /**
   * `session/list` with the request's archived-row visibility (§5.8.2), so the
   * store's filter plumbing is exercised end to end. Ordering is a simplified
   * version of the bridge projection (§2.2): pinned sessions first in pin order,
   * then the rest in insertion order.
   */
  private sessionListFor(archived: ArchivedFilter): SessionSummary[] {
    const isArchived = (sessionId: string): boolean => this.archivedSessionIds.includes(sessionId);
    const visible = this.sessionList.filter((session) => {
      const archivedRow = isArchived(session.sessionId);
      if (archived === "hide") return !archivedRow;
      return archived === "only" ? archivedRow : true;
    });
    const ordered = sortedSessionList(visible, this.pinnedSessionIds, (session) => session.sessionId);
    const pinnedSet = new Set(this.pinnedSessionIds ?? []);
    return ordered.map((session) => {
      const archivedRow = isArchived(session.sessionId);
      return {
        ...session,
        // The real bridge omits `archived` for non-archived rows and only sets
        // it to true when the row is in the archived set, so the double must do
        // the same instead of fabricating `archived: false` (§1.1).
        ...(archived === "hide" || !archivedRow ? {} : { archived: true as const }),
        ...(this.pinnedSessionIds === undefined ? {} : { pinned: pinnedSet.has(session.sessionId) }),
      };
    });
  }

  async refreshSessions(options: { archived?: ArchivedFilter } = {}): Promise<SessionSummary[]> {
    const archived = options.archived ?? "hide";
    // Record the raw payload, not the normalized mode: tests assert on what a
    // caller actually puts on the wire (an omitted `archived` stays omitted).
    this.calls.push({ method: "refreshSessions", args: { ...options } });
    return this.sessionListFor(archived);
  }

  /**
   * A host mutation retires the in-flight list reads: their answer describes
   * the state before the mutation.
   */
  invalidateSessionLists(): void {
    this.calls.push({ method: "invalidateSessionLists", args: {} });
  }

  async refreshSessionPage(options: SessionListPageArgs = {}): Promise<SessionListPageValue> {
    this.requireCapability("session/list/page");
    this.calls.push({ method: "refreshSessionPage", args: { ...options } });
    const query = options.query?.trim().toLocaleLowerCase() ?? "";
    const items = this.sessionListFor(options.archived ?? "hide").filter((session) =>
      (options.workspaceId === undefined || (session.workspaceId ?? "__ungrouped__") === options.workspaceId) &&
      (query.length === 0 || [session.title, session.cwd, session.sessionId].some((value) => value?.toLocaleLowerCase().includes(query))));
    const offset = options.cursor === undefined ? 0 : Number(options.cursor);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("session/cursor-invalid");
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    const next = offset + limit;
    return { items: items.slice(offset, next), total: items.length, hasMore: next < items.length,
      ...(next < items.length ? { nextCursor: String(next) } : {}) };
  }

  async refreshWorkspaces(): Promise<WorkspaceListValue | null> {
    this.calls.push({ method: "refreshWorkspaces", args: {} });
    if (this.failWorkspaces !== undefined) throw this.failWorkspaces;
    if (!this.workspaceCapability) return null;
    return {
      // Mirror the real bridge (§5.8.1): `runningCount` is derived from the same
      // visible-session scan that produces `sessionCount`, so the double cannot
      // drift into reporting a count the host would never send. An explicit
      // value on the row still wins, which is how a test simulates a host that
      // publishes no count at all by omitting it from an idle workspace.
      items: this.workspaceList.map((workspace) => {
        const visible = this.sessionListFor("hide").filter(
          (session) => session.workspaceId === workspace.workspaceId,
        );
        return {
          ...workspace,
          runningCount: workspace.runningCount ?? visible.filter((session) => session.running === true).length,
        };
      }),
      archivedSessionIds: [...this.archivedSessionIds],
      // §5.8.4: an absent pin set stays absent — never fabricate an empty array.
      ...(this.pinnedSessionIds === undefined ? {} : { pinnedSessionIds: [...this.pinnedSessionIds] }),
      ...(this.defaultWorkspaceId === undefined ? {} : { defaultWorkspaceId: this.defaultWorkspaceId }),
    };
  }

  get attachmentLimits(): AttachmentLimits {
    return { ...this.attachmentLimitsValue };
  }

  get capabilities(): string[] {
    return [...(this.options.capabilities ?? [
      "session/list", "session/list/page", "session/create", "session/subscribe", "session/send", "session/stop", "session/history", "pending/list",
      "session/activity", "session/activity/history", "session/job/output", "session/job/kill",
      ...(this.attachmentCapability ? ["attachment"] : []),
      ...(this.fakeCatalog === null ? [] : ["control/catalog", "session/settings/get", "session/settings/update", "session/projections", "command/list", "command/execute", "skill/list"]),
      // Pending-inbox mutation (protocol §5.13) is a separate conditional bit: a
      // host can project the queue without being able to mutate it, so tests that
      // want the read-only case pass an explicit `capabilities` array instead.
      "session/queue",
      ...(this.workspaceCapability ? ["workspace/list", "workspace/create", "workspace/rename", "workspace/remove"] : []),
      "session/rename",
      // Forks need no Workspace registry, so the fake always advertises it.
      "session/fork",
      // The five organization verbs are gated on the registry (§2.3): a host
      // without one must not advertise them.
      ...(this.workspaceCapability
        ? ["session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder"]
        : []),
    ])];
  }
  private requireCapability(cap: string): void {
    if (this.phase.kind !== "ready") throw new Error("fake client: not connected");
    if (!this.capabilities.includes(cap)) throw new Error(`unsupported capability: ${cap}`);
  }
  async controlCatalog(): Promise<ControlCatalog | null> {
    this.calls.push({ method: "controlCatalog", args: {} });
    if (!this.capabilities.includes("control/catalog")) return null;
    return this.fakeCatalog;
  }
  async commandList(sessionId: string): Promise<MethodValueMap["command/list"] | null> {
    this.calls.push({ method: "commandList", args: { sessionId } });
    if (!this.capabilities.includes("command/list")) return null;
    return { commands: [] };
  }
  async skillList(target: string | { draft: true; workspaceId?: string }): Promise<MethodValueMap["skill/list"] | null> {
    this.calls.push({ method: "skillList", args: typeof target === "string" ? { sessionId: target } : target });
    if (!this.capabilities.includes("skill/list")) return null;
    return { skills: [] };
  }
  async executeCommand(args: MethodArgsMap["command/execute"]): Promise<MethodValueMap["command/execute"]> {
    this.requireCapability("command/execute");
    this.calls.push({ method: "executeCommand", args });
    return { kind: "success" };
  }
  async sessionSettings(sessionId: string): Promise<SessionControlSettings | null> {
    this.calls.push({ method: "sessionSettings", args: { sessionId } });
    if (!this.capabilities.includes("session/settings/get")) return null;
    return this.settingsBySession[sessionId] ?? { sessionId, blank: false, running: false };
  }
  async updateSessionSettings(patch: SessionSettingsPatch): Promise<SessionControlSettings> {
    this.requireCapability("session/settings/update");
    this.calls.push({ method: "updateSessionSettings", args: patch });
    if (this.options.failSettingsUpdate !== undefined) throw this.options.failSettingsUpdate;
    const previous = await this.sessionSettings(patch.sessionId) ?? { sessionId: patch.sessionId, blank: true, running: false };
    const value = { ...previous, ...patch };
    this.settingsBySession[patch.sessionId] = value;
    return value;
  }
  async sessionProjections(sessionId: string): Promise<ProjectionValue> {
    this.requireCapability("session/projections");
    this.calls.push({ method: "sessionProjections", args: { sessionId } });
    const explicit = this.options.sessionQueue?.[sessionId];
    if (explicit !== undefined) return explicit;
    return this.options.projections?.[sessionId] ?? null;
  }

  async updateSessionQueue(args: MethodArgsMap["session/queue/update"]): Promise<MethodValueMap["session/queue/update"]> {
    this.requireCapability("session/queue");
    this.calls.push({ method: "updateSessionQueue", args });
    if (this.options.failSessionQueue !== undefined) throw this.options.failSessionQueue;
    return { accepted: true };
  }

  /** Replace the queue projection a test host reports (undefined drops the key). */
  setSessionQueue(sessionId: string, value: ProjectionValue | undefined): void {
    const next = { ...(this.options.sessionQueue ?? {}) };
    if (value === undefined) delete next[sessionId];
    else next[sessionId] = value;
    (this.options as { sessionQueue?: Record<string, ProjectionValue> }).sessionQueue = next;
  }

  setSessionGoal(sessionId: string, value: MethodValueMap["session/goal/get"]): void {
    this.options.sessionGoals = { ...(this.options.sessionGoals ?? {}), [sessionId]: value };
  }
  async sessionGoal(sessionId: string): Promise<MethodValueMap["session/goal/get"]> {
    this.requireCapability("session/goal/get");
    this.calls.push({ method: "sessionGoal", args: { sessionId } });
    if (this.options.failGoalRead) throw this.options.failGoalRead;
    const value = this.options.sessionGoals?.[sessionId];
    return { goal: value?.goal ? { ...value.goal } : null };
  }
  async updateSessionGoal(args: MethodArgsMap["session/goal/update"]): Promise<MethodValueMap["session/goal/update"]> {
    this.requireCapability("session/goal/update");
    this.calls.push({ method: "updateSessionGoal", args });
    if (this.options.failGoalUpdate) throw this.options.failGoalUpdate;
    const current = this.options.sessionGoals?.[args.sessionId]?.goal;
    if (!current) throw Object.assign(new Error("目标已不存在"), { code: "goal/not-found" });
    if (current.id !== args.ref.id || current.revision !== args.ref.revision) throw Object.assign(new Error("目标已变化"), { code: "goal/stale-revision" });
    const action = args.action;
    if (action.kind === "clear") {
      this.setSessionGoal(args.sessionId, { goal: null });
      return { goal: null, cleared: { id: current.id, revision: current.revision + 1 } };
    }
    if (action.kind === "pause" && current.phase !== "active" || action.kind === "resume" && (current.phase === "complete" || current.roundsStarted >= current.maxGoalRounds)) {
      throw Object.assign(new Error("目标当前不能执行此操作"), { code: "goal/invalid-transition" });
    }
    const goal = { ...current, revision: current.revision + 1, updatedAt: this.now() };
    if (action.kind === "edit") {
      if (action.objective !== undefined) goal.objective = action.objective.trim();
      if (action.maxGoalRounds !== undefined) goal.maxGoalRounds = action.maxGoalRounds;
    } else {
      goal.phase = action.kind === "pause" ? "paused" : "active";
      goal.activation = action.kind === "pause" ? "disarmed" : "armed";
      delete goal.blockedReason;
    }
    this.setSessionGoal(args.sessionId, { goal });
    return { goal: { ...goal } };
  }

  async sessionActivity(sessionId: string): Promise<MethodValueMap["session/activity"]> {
    this.requireCapability("session/activity");
    this.calls.push({ method: "sessionActivity", args: { sessionId } });
    return this.options.activity?.[sessionId] ?? { sessionId, support: { subagents: true, jobs: true, jobOutput: true, jobKill: true }, subagents: [], jobs: [], truncated: false };
  }
  async subagentHistory(args: MethodArgsMap["session/activity/history"]): Promise<MethodValueMap["session/activity/history"]> {
    this.requireCapability("session/activity/history");
    this.calls.push({ method: "subagentHistory", args });
    const value = this.options.subagentHistories?.[args.childSessionId];
    if (value === undefined) return { sessionId: args.sessionId, childSessionId: args.childSessionId, cursor: args.throughSeq ?? 0, records: [], hasMore: false, truncated: false };
    const records = value.records.filter((record) => record.event.seq <= (args.throughSeq ?? value.cursor) && (args.beforeSeq === undefined || record.event.seq < args.beforeSeq));
    const count = args.maxMessages ?? 50;
    return { ...value, cursor: args.throughSeq ?? value.cursor, records: records.slice(-count), hasMore: records.length > count };
  }
  async jobOutput(args: MethodArgsMap["session/job/output"]): Promise<MethodValueMap["session/job/output"]> {
    this.requireCapability("session/job/output");
    this.calls.push({ method: "jobOutput", args });
    const value = this.options.jobOutputs?.[args.jobId];
    if (value === undefined) throw new Error("后台任务不存在");
    return { ...value, chunks: value.chunks.filter((chunk) => chunk.at >= (args.from ?? 0)) };
  }
  async killJob(args: MethodArgsMap["session/job/kill"]): Promise<MethodValueMap["session/job/kill"]> {
    this.requireCapability("session/job/kill");
    this.calls.push({ method: "killJob", args });
    const job = this.options.jobOutputs?.[args.jobId]?.job ?? this.options.activity?.[args.sessionId]?.jobs.find((item) => item.id === args.jobId);
    if (job === undefined || job.owner !== args.sessionId) throw new Error("后台任务不存在");
    return { sessionId: args.sessionId, jobId: args.jobId, status: job.status === "running" || job.status === "stopping" ? "requested" : "already-finished" };
  }

  async createSession(options: CreateSessionOptions = {}): Promise<CreateSessionResult> {
    this.calls.push({ method: "createSession", args: options });
    if (this.failCreate !== undefined) throw this.failCreate;
    const sessionId = `s_created_${String(this.createdCounter + 1)}`;
    this.createdCounter += 1;
    this.runningSessionIds.delete(sessionId);
    this.sessionList = [
      {
        sessionId,
        title: "新会话",
        running: false,
        updatedAt: this.now(),
        ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
      },
      ...this.sessionList,
    ];
    this.settingsBySession[sessionId] = { sessionId, blank: true, running: false, ...(options.agentPreset === undefined ? {} : { preset: options.agentPreset }) };
    return {
      sessionId,
      ...(options.agentPreset === undefined ? {} : { agentPreset: options.agentPreset }),
      ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
    };
  }

  private snapshotFor(sessionId: string): SessionSnapshot {
    const configured = this.snapshots[sessionId];
    if (configured !== undefined) return configured;
    return {
      cursor: 2,
      records: [
        {
          type: "event",
          event: { type: "user/message", seq: 1, time: this.now() - 60_000, data: { text: "你好，帮我看看构建" } },
        },
        {
          type: "event",
          event: { type: "assistant/message", seq: 2, time: this.now() - 55_000, data: { text: "好的，我先看构建日志。" } },
        },
      ],
      hasMore: false,
      projections: {},
    };
  }

  async openSession(sessionId: string): Promise<{ subId: string; snapshot: SessionSnapshot; bufferedEvents?: EventFrame[] }> {
    this.calls.push({ method: "openSession", args: sessionId });
    if (this.phase.kind !== "ready") throw new Error("fake client: not connected");
    this.subCounter += 1;
    const subId = `sub_${this.subCounter}_${sessionId}`;
    this.activeSessionId = sessionId;
    this.lastSubId = subId;
    const snapshot = this.snapshotFor(sessionId);
    const bufferedEvents = this.bufferedEvents[sessionId];
    return bufferedEvents === undefined ? { subId, snapshot } : { subId, snapshot, bufferedEvents };
  }

  /**
   * Recovery-window events the next openSession() must return alongside the
   * (older) buffered snapshot (contracts/client.ts openSession, A4).
   */
  setBufferedEvents(sessionId: string, frames: EventFrame[] | undefined): void {
    if (frames === undefined) {
      delete this.bufferedEvents[sessionId];
      return;
    }
    this.bufferedEvents[sessionId] = [...frames];
  }

  async closeSession(sessionId: string): Promise<void> {
    this.calls.push({ method: "closeSession", args: sessionId });
    if (this.activeSessionId === sessionId) this.activeSessionId = null;
  }

  async loadHistory(sessionId: string, beforeSeq: number): Promise<SessionPage> {
    this.calls.push({ method: "loadHistory", args: { sessionId, beforeSeq } });
    return { records: [], hasMore: false };
  }

  async sendMessage(
    sessionId: string,
    text: string,
    mode: "queue" | "steer",
    requestId?: string,
  ): Promise<MethodValueMap["session/send"]> {
    this.calls.push({ method: "sendMessage", args: { sessionId, text, mode, requestId } });
    if (this.failSend !== undefined) throw this.failSend;
    return { accepted: true };
  }

  async sendContent(
    sessionId: string,
    requestId: string,
    content: SendContentPart[],
    mode: "queue" | "steer",
  ): Promise<MethodValueMap["session/send"]> {
    this.calls.push({ method: "sendContent", args: { sessionId, requestId, content, mode } });
    if (this.failSendContent !== undefined) throw this.failSendContent;
    if (this.failSend !== undefined) throw this.failSend;
    return { accepted: true };
  }

  async uploadAttachment(
    sessionId: string,
    input: UploadAttachmentInput,
    onProgress?: (received: number, total: number) => void,
  ): Promise<UploadedAttachment> {
    this.calls.push({
      method: "uploadAttachment",
      args: {
        sessionId,
        localId: input.localId,
        kind: input.kind,
        name: input.name,
        mediaType: input.mediaType,
        byteLength: input.byteLength,
        bytesLength: input.bytes.length,
      },
    });
    if (this.failUpload !== undefined) throw this.failUpload;
    const total = input.byteLength;
    onProgress?.(0, total);
    const half = Math.ceil(total / 2);
    if (half > 0 && half < total) onProgress?.(half, total);
    onProgress?.(total, total);
    return {
      attachmentId: "att_" + input.localId,
      kind: input.kind,
      name: input.name,
      ...(input.mediaType === undefined ? {} : { mediaType: input.mediaType }),
      byteLength: total,
      expiresAt: this.now() + this.attachmentLimitsValue.ttlMs,
    };
  }

  async stopSession(sessionId: string): Promise<MethodValueMap["session/stop"]> {
    this.calls.push({ method: "stopSession", args: sessionId });
    return { accepted: true };
  }

  // -- pending ------------------------------------------------------------

  async refreshPending(): Promise<{ revision: number; items: PendingItem[] }> {
    this.calls.push({ method: "refreshPending", args: {} });
    return { revision: this.pendingRevision, items: [...this.pendingItems] };
  }

  private respond(pendingId: string, value: AnswerValue | QuestionAnswerItem[]): RespondValue {
    const result: RespondValue = { submitted: true, settleState: this.respondSettleState };
    if (this.respondSettleState === "settled") {
      result.outcome = { value: Array.isArray(value) ? "answers" : value };
    } else if (this.autoSettle) {
      this.events.onInteractionClosed({
        t: "interaction/closed",
        pendingId,
        kind: Array.isArray(value) ? "question" : "approval",
        reason: "settled",
        outcome: { value: Array.isArray(value) ? "answers" : value },
        outcomeSource: "durable",
        at: this.now(),
      });
    }
    return result;
  }

  async answerApproval(pendingId: string, value: AnswerValue): Promise<RespondValue> {
    this.calls.push({ method: "answerApproval", args: { pendingId, value } });
    return this.respond(pendingId, value);
  }

  async answerQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<RespondValue> {
    this.calls.push({ method: "answerQuestion", args: { pendingId, answers } });
    return this.respond(pendingId, answers);
  }

  async renameSession(sessionId: string, title: string): Promise<MethodValueMap["session/rename"]> {
    this.calls.push({ method: "renameSession", args: { sessionId, title } });
    this.sessionList = this.sessionList.map((session) =>
      session.sessionId === sessionId ? { ...session, title } : session,
    );
    return { title, seq: 1 };
  }

  // -- session organization (protocol §5.8.2/§5.8.4) ----------------------

  private requireOrganization(): void {
    this.requireCapability("workspace/list");
  }

  private organizationMutation(method: string, args: unknown): void {
    this.calls.push({ method, args });
    if (this.options.failOrganization !== undefined) throw this.options.failOrganization;
  }

  /** The session id a host would order/report; missing ids stay "not-found". */
  private knownSession(sessionId: string): boolean {
    return this.sessionList.some((session) => session.sessionId === sessionId);
  }

  private markStopped(sessionId: string): void {
    this.runningSessionIds.delete(sessionId);
    this.sessionList = this.sessionList.map((session) =>
      session.sessionId === sessionId ? { ...session, running: false } : session,
    );
  }

  async archiveSession(sessionId: string, options: { stopActivity?: boolean } = {}): Promise<string[]> {
    this.requireOrganization();
    this.organizationMutation("archiveSession", { sessionId, ...(options.stopActivity === true ? { stopActivity: true } : {}) });
    if (!this.knownSession(sessionId)) throw new Error("session/not-found");
    const running = this.runningSessionIds.has(sessionId);
    if (running && options.stopActivity !== true) {
      // §1.4: the host refuses unless the caller stops the activity in the same call.
      throw Object.assign(new Error("session/active"), { code: "session/active" });
    }
    if (running) this.markStopped(sessionId);
    if (!this.archivedSessionIds.includes(sessionId)) this.archivedSessionIds = [...this.archivedSessionIds, sessionId];
    return [...this.archivedSessionIds];
  }

  async unarchiveSession(sessionId: string): Promise<string[]> {
    this.requireOrganization();
    this.organizationMutation("unarchiveSession", { sessionId });
    if (!this.knownSession(sessionId)) throw new Error("session/not-found");
    this.archivedSessionIds = this.archivedSessionIds.filter((id) => id !== sessionId);
    return [...this.archivedSessionIds];
  }

  async pinSession(sessionId: string): Promise<string[]> {
    this.requireOrganization();
    this.organizationMutation("pinSession", { sessionId });
    if (!this.knownSession(sessionId)) throw new Error("session/not-found");
    // §5.8.4: most recently pinned first.
    this.pinnedSessionIds = [sessionId, ...(this.pinnedSessionIds ?? []).filter((id) => id !== sessionId)];
    return [...this.pinnedSessionIds];
  }

  async unpinSession(sessionId: string): Promise<string[]> {
    this.requireOrganization();
    this.organizationMutation("unpinSession", { sessionId });
    if (!this.knownSession(sessionId)) throw new Error("session/not-found");
    this.pinnedSessionIds = (this.pinnedSessionIds ?? []).filter((id) => id !== sessionId);
    return [...this.pinnedSessionIds];
  }

  /**
   * `session/reorder`. The container is the session's Workspace id, or the
   * `"__ungrouped__"` sentinel — exactly the shape the bridge returns (§2.2).
   */
  async reorderSession(sessionId: string, beforeSessionId?: string): Promise<{ workspaceId: string; sessionIds: string[] }> {
    this.requireOrganization();
    this.organizationMutation("reorderSession", {
      sessionId,
      ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
    });
    const target = this.sessionList.find((session) => session.sessionId === sessionId);
    if (target === undefined) throw new Error("session/not-found");
    const workspaceId = target.workspaceId ?? "__ungrouped__";
    const members = this.sessionList
      .filter((session) => (session.workspaceId ?? "__ungrouped__") === workspaceId)
      .map((session) => session.sessionId)
      .filter((id) => id !== sessionId);
    const before = beforeSessionId === undefined ? -1 : members.indexOf(beforeSessionId);
    const insertAt = before === -1 ? members.length : before;
    const ordered = [...members.slice(0, insertAt), sessionId, ...members.slice(insertAt)];
    const byId = new Map(this.sessionList.map((session) => [session.sessionId, session]));
    const rest = this.sessionList.filter((session) => !ordered.includes(session.sessionId));
    const reordered = ordered.map((id) => byId.get(id)).filter((row): row is SessionSummary => row !== undefined);
    this.sessionList = [...reordered, ...rest];
    return { workspaceId, sessionIds: ordered };
  }

  async forkSession(sessionId: string): Promise<{ sessionId: string }> {
    this.calls.push({ method: "forkSession", args: { sessionId } });
    if (this.options.failFork !== undefined) throw this.options.failFork;
    if (!this.knownSession(sessionId)) throw new Error("session/not-found");
    const source = this.sessionList.find((session) => session.sessionId === sessionId);
    this.createdCounter += 1;
    const newSessionId = `s_fork_${String(this.createdCounter)}`;
    this.sessionList = [
      {
        sessionId: newSessionId,
        title: source?.title === undefined ? "分叉会话" : `${source.title}（分叉）`,
        running: false,
        updatedAt: this.now(),
        ...(source?.workspaceId === undefined ? {} : { workspaceId: source.workspaceId }),
      },
      ...this.sessionList,
    ];
    return { sessionId: newSessionId };
  }

  async refreshGatewayPresence(hosts: HostBinding[]): Promise<GatewayHostPresence[]> {
    this.calls.push({ method: "refreshGatewayPresence", args: hosts.map((host) => host.hostId) });
    return [...this.gatewayPresence];
  }

  setGatewayPresence(items: GatewayHostPresence[]): void {
    this.gatewayPresence = items;
  }

  // -- test helpers -------------------------------------------------------

  emitBye(frame: ByeFrame): void {
    this.events.onBye?.(frame);
  }

  emitEvent(sessionId: string, event: RawSessionEvent): void {
    this.emitEventFrame({
      t: "event",
      subId: this.lastSubId ?? `sub_${this.subCounter}_${sessionId}`,
      sessionId,
      seq: event.seq,
      event,
    });
  }

  emitEventFrame(frame: EventFrame): void {
    this.events.onEvent(frame);
  }

  emitAssistant(sessionId: string, frame: AssistantInnerFrame): void {
    this.emitAssistantFrame({
      t: "assistant",
      subId: this.lastSubId ?? `sub_${this.subCounter}_${sessionId}`,
      sessionId,
      frame,
    });
  }

  emitAssistantFrame(frame: AssistantFrame): void {
    this.events.onAssistant(frame);
  }

  emitSubEnd(frame: SubEndFrame): void {
    this.events.onSubEnd(frame);
  }

  emitApproval(frame: ApprovalRequestFrame): void {
    const { t: _t, ...rest } = frame;
    void _t;
    this.pendingItems = [...this.pendingItems.filter((item) => item.pendingId !== frame.pendingId), { ...rest, kind: "approval" }];
    this.pendingRevision += 1;
    this.events.onApproval(frame);
  }

  emitQuestion(frame: QuestionRequestFrame): void {
    const { t: _t, ...rest } = frame;
    void _t;
    this.pendingItems = [
      ...this.pendingItems.filter((item) => item.pendingId !== frame.pendingId),
      { ...rest, kind: "question", questions: frame.questions },
    ];
    this.pendingRevision += 1;
    this.events.onQuestion(frame);
  }

  emitPendingReconciled(list: { revision: number; items: PendingItem[]; scopeReset: boolean }): void {
    this.pendingItems = [...list.items];
    this.pendingRevision = list.revision;
    this.events.onPendingReconciled?.(list);
  }

  emitClosed(frame: InteractionClosedFrame): void {
    // A real bridge drops closed interactions from pending/list (revision bump).
    this.pendingItems = this.pendingItems.filter((item) => item.pendingId !== frame.pendingId);
    this.pendingRevision += 1;
    this.events.onInteractionClosed(frame);
  }

  emitRevoked(frame: BindingRevokedFrame): void {
    this.events.onBindingRevoked(frame);
  }

  emitResyncRequired(sessionId: string, reason: string): void {
    this.events.onResyncRequired(sessionId, reason);
  }

  emitAssistantRebaseline(sessionId: string, attemptId: string, reason: string): void {
    this.events.onAssistantRebaseline(sessionId, attemptId, reason);
  }
}

export function createFakeClient(options?: FakeClientOptions): FakeClient {
  return new FakeClientImpl(options);
}

/**
 * Minimal ChatReducer used by store tests. Chat semantics themselves are
 * covered by src/chat's tests; here it just tracks items so the store can be
 * driven end to end.
 */
export function createTestChatReducer(sessionId?: string): ChatReducer {
  let state: ChatViewState = {
    sessionId: sessionId ?? "",
    metrics: null,
    items: [],
    lastSeq: null,
    cursor: 0,
    hasMore: false,
    loadingHistory: false,
    resyncRequired: 0,
    truncatedEvents: 0,
    unknownEvents: 0,
  };
  const listeners = new Set<(value: ChatViewState) => void>();
  const notify = (): void => {
    for (const listener of listeners) listener(state);
  };
  return {
    applyProjections(value) {
      const projections = unwrapSessionProjections(value);
      if (projections === undefined) return;
      const asOfSeq = sessionProjectionAsOfSeq(value);
      if (asOfSeq !== undefined && state.projectionAsOfSeq !== undefined && asOfSeq < state.projectionAsOfSeq) return;
      state = { ...state, projections, projectionAsOfSeq: asOfSeq, metrics: normalizeSessionMetrics(projections) };
      notify();
    },
    applySnapshot(snapshot, id) {
      state = {
        ...state,
        sessionId: id,
        items: snapshot.records.map((record, index) => ({
          kind: "assistant" as const,
          id: `i${String(index)}`,
          seq: record.event.seq,
          time: record.event.time,
          text: record.event.type,
        })),
        lastSeq: snapshot.cursor,
        cursor: snapshot.cursor,
        hasMore: snapshot.hasMore,
      };
      notify();
    },
    applyEvent(event) {
      state = {
        ...state,
        lastSeq: event.seq,
        items: [...state.items, { kind: "unknown" as const, id: `e${String(event.seq)}`, seq: event.seq, time: event.time, eventType: event.type }],
      };
      notify();
    },
    applyAssistant() {
      notify();
    },
    prependHistory(page) {
      state = { ...state, hasMore: page.hasMore };
      notify();
    },
    markResyncRequired(reason) {
      state = { ...state, resyncRequired: state.resyncRequired + 1, lastError: reason };
      notify();
    },
    getState() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hasSettlement(eventType, seq) {
      return state.items.some((item) => item.seq === seq && item.kind === "assistant");
    },
  };
}

/** Full fake AppDependencies for store tests, with in-memory host store. */
export interface FakeDeps extends AppDependencies {
  client: FakeClient;
  hostStore: HostStore;
  pairing: PairingApi;
  crypto: DeviceCrypto;
}

export interface FakeDepsOptions extends FakeClientOptions {
  currentHostId?: string | null;
  claimError?: Error;
}

export function createFakeDeps(options: FakeDepsOptions = {}): FakeDeps {
  const hosts = options.hosts ?? [makeFakeHost()];
  let hostMap = new Map(hosts.map((host) => [host.hostId, host]));
  let currentHostId = options.currentHostId === undefined ? hosts[0]?.hostId ?? null : options.currentHostId;
  const memory = new Map<string, string>();
  const client = createFakeClient(options);
  const settingsStore: KeyValueStore = {
    async get(key) {
      return memory.get(key) ?? null;
    },
    async set(key, value) {
      memory.set(key, value);
    },
    async delete(key) {
      memory.delete(key);
    },
    async keys(prefix) {
      return [...memory.keys()].filter((key) => prefix === undefined || key.startsWith(prefix));
    },
  };
  return {
    client,
    hostStore: {
      async list() {
        return [...hostMap.values()];
      },
      async get(hostId) {
        return hostMap.get(hostId) ?? null;
      },
      async upsert(host, preservePreferences = false) {
        hostMap.set(host.hostId, preservePreferences ? preserveHostPreferences(host, hostMap.get(host.hostId) ?? null) : host);
      },
      async update(hostId, bindingId, patch) {
        const previous = hostMap.get(hostId);
        if (previous === undefined || previous.bindingId !== bindingId) return null;
        const next = { ...previous, ...patch };
        hostMap.set(hostId, next);
        return next;
      },
      async remove(hostId, bindingId) {
        const previous = hostMap.get(hostId);
        if (bindingId !== undefined && previous !== undefined && previous.bindingId !== bindingId) {
          throw Object.assign(new Error("电脑配对已更新，未删除新的凭据"), { code: "host/binding-changed" });
        }
        hostMap.delete(hostId);
        if (currentHostId === hostId) currentHostId = null;
      },
      /**
       * Mirrors host-store.ts: `hostIds` must be a permutation of the stored ids,
       * and the new order is what `list()` returns afterwards — so a reorder
       * really moves the chip rail in tests.
       */
      async reorder(hostIds) {
        const next = [...hostIds];
        const known = [...hostMap.keys()];
        if (next.some((hostId) => typeof hostId !== "string" || hostId.length === 0)) {
          throw Object.assign(new Error("电脑顺序包含无效标识"), { code: "host/reorder-invalid" });
        }
        if (next.length !== known.length || new Set(next).size !== next.length) {
          throw Object.assign(new Error("电脑顺序与已配对电脑数量不一致"), { code: "host/reorder-invalid" });
        }
        const remaining = new Set(known);
        for (const hostId of next) {
          if (!remaining.has(hostId)) {
            throw Object.assign(new Error("电脑顺序包含未知的电脑"), { code: "host/reorder-invalid" });
          }
          remaining.delete(hostId);
        }
        hostMap = new Map(next.map((hostId) => [hostId, hostMap.get(hostId)!]));
      },
      async getCurrentHostId() {
        return currentHostId;
      },
      async setCurrentHostId(hostId) {
        currentHostId = hostId;
      },
    },
    pairing: pairingApiStub({ ...(options.claimError === undefined ? {} : { claimError: options.claimError }) }),
    crypto: deviceCryptoStub(),
    createChatReducer: (sessionId: string) => createTestChatReducer(sessionId),
    settingsStore,
    subscribeClientEvents(handlers) {
      const merged = { ...client.events, ...handlers };
      client.setEvents(merged);
      return () => {
        // Restore the no-op defaults for the keys this subscriber installed.
        const restored = { ...client.events };
        for (const key of Object.keys(handlers) as Array<keyof typeof handlers>) {
          delete (restored as Record<string, unknown>)[key];
        }
        client.setEvents({ ...emptyEvents(), ...restored });
      };
    },
  };
}
