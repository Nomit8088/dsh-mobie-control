/** Phone authority for both local and remote control. No transport/model identity is trusted. */
import { assertDeviceControlFrameBudget, DEVICE_CONTROL_LIMITS, validateDeviceControlArgs, validateDeviceControlValue, validateDeviceControlOperation, isDeviceControlMethod } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import type {
  ControlAction, ControlAuditEntry, ControlContinuation, ControlEvent, ControlGrant, ControlOperationInput,
  ControlOperationName, ControlOperationRecord, ControlOwnerInput, ControlPermissionRequest, ControlResource,
  ControlServiceOptions, ControlSettings, ControlSnapshot, ControlTask, NativeControlContext,
  NativeControlOutcome, PermissionTarget, TrustedControlCaller, TrustedSourceInput,
} from "./control-types.ts";
import { iso, operationSummary, taskValue } from "./control-wire.ts";
export { projectControlEvent } from "./control-wire.ts";
export type * from "./control-types.ts";

const ACTIONS = new Set<ControlAction>(["read", "create", "modify", "rename", "move", "delete", "observe", "act"]);
const OPERATIONS = new Set<ControlOperationName>(["ui.observe", "ui.tap", "ui.longPress", "ui.scroll", "ui.setText", "ui.openApp", "ui.back", "file.list", "file.search", "file.read", "file.create", "file.modify", "file.rename", "file.move", "file.delete", "media.recent", "calendar.upcoming"]);
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "expired"]);
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const fail = (code: string, message: string): never => { throw new ControlError(code, message); };
export class ControlError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "ControlError"; this.code = code; }
}
function id(value: unknown, name = "id"): string {
  if (typeof value !== "string" || !value.trim() || value.length > 128) return fail("protocol/args-invalid", name + " invalid");
  return value;
}
function integer(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) return fail("protocol/args-invalid", "invalid integer");
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail("protocol/args-invalid", "object required");
  return value as Record<string, unknown>;
}
function owner(value: unknown): ControlOwnerInput {
  const v = record(value);
  return { ownerId: id(v.ownerId, "ownerId"), originInputId: id(v.originInputId, "originInputId"), ownerEpoch: integer(v.ownerEpoch, -1),
    ...(v.sessionId === undefined ? {} : { sessionId: id(v.sessionId) }), ...(v.agentId === undefined ? {} : { agentId: id(v.agentId) }),
    ...(v.hostBootId === undefined ? {} : { hostBootId: id(v.hostBootId) }) };
}
function actions(value: unknown): ControlAction[] {
  if (!Array.isArray(value) || !value.length || value.length > ACTIONS.size || value.some((v) => !ACTIONS.has(v))) return fail("protocol/args-invalid", "invalid actions");
  return [...new Set(value as ControlAction[])].sort();
}
function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object" && value !== null) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  return fail("protocol/args-invalid", "non JSON input");
}
const digest = (bytes: Uint8Array): string => [...sha256(bytes)].map((n) => n.toString(16).padStart(2, "0")).join("");
const hash = (v: unknown): string => digest(new TextEncoder().encode(canonical(v)));
const emptyState = (): ControlSnapshot => ({ schemaVersion: 2, revision: 0, settings: { schemaVersion: 2, paused: false, confirmFinalSubmission: false, revision: 0 }, sources: [], resources: [], grants: [], tasks: [], requests: [], continuations: [], operations: [], audit: [], fence: 0 });
interface CallerState extends TrustedSourceInput { connectionId: string; valid: boolean }
interface PendingInput { operation: ControlOperationName; input: Record<string, unknown> }
interface Artifact { taskId: string; sourceId: string; generation: number; policyEpoch: number; expiresAt: number; totalBytes: number; data?: Uint8Array; native?: boolean; sealed: boolean; sha256?: string; offset: number; chunks: Map<number, string>; mediaType: string }
interface Requirement { resource: ControlResource; actions: ControlAction[] }
export interface AccessRequestInput { taskId: string; taskGeneration?: number; requestKey: string; target: PermissionTarget; actions: ControlAction[]; purpose?: string }
export interface ContinueTaskInput { taskId: string; expectedGeneration: number; continuationId: string; decisionId: string; owner: ControlOwnerInput }

/** Single serialized snapshot: grants, task generations, decisions and ledger commit atomically. */
export class ControlService {
  private state = emptyState();
  private readonly callers = new WeakMap<TrustedControlCaller, CallerState>();
  private readonly connections = new Map<string, { handle: TrustedControlCaller; state: CallerState }>();
  private readonly blockedTasks = new Set<string>();
  /** Immediate pause barrier, including while a durable transaction is awaiting native/storage. */
  private readonly pausingTasks = new Map<string, symbol>();
  private readonly blockedSources = new Set<string>();
  private settingsChanging = false;
  private readonly listeners = new Set<(event: ControlEvent) => void>();
  private readonly pending = new Map<string, PendingInput>();
  private readonly results = new Map<string, unknown>();
  private readonly artifacts = new Map<string, Artifact>();
  private readonly observations = new Map<string, { taskId: string; sourceId: string; generation: number; resourceId: string; expiresAt: number; image?: { artifactId: string; width: number; height: number; imageToScreen: { scaleX: number; scaleY: number; offsetX: number; offsetY: number } } }>();
  private readonly workers = new Set<Promise<void>>();
  private queue: Promise<void> = Promise.resolve();
  private poisoned = false;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly sequences = new Map<string, number>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly key: string;
  private readonly taskTtl: number;
  private readonly requestTtl: number;
  private readonly leaseTtl: number;
  private readonly artifactTtl: number;
  private readonly artifactMax: number;
  private readonly artifactCount: number;
  private readonly options: ControlServiceOptions;
  constructor(options: ControlServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    // Capability secrets use the platform crypto RNG, never Math.random.
    this.newId = options.id ?? (() => { const crypto = globalThis.crypto; if (!crypto?.randomUUID) return fail("device/unavailable", "secure ID generator required"); return crypto.randomUUID(); });
    this.key = options.storageKey ?? "dsh-mobile/control/v2/snapshot";
    this.taskTtl = options.taskTtlMs ?? 15 * 60_000; this.requestTtl = options.requestTtlMs ?? 5 * 60_000;
    this.leaseTtl = options.leaseTtlMs ?? 30_000; this.artifactTtl = options.artifactTtlMs ?? 60_000;
    this.artifactMax = options.artifactMaxBytes ?? 4 * 1024 * 1024; this.artifactCount = options.artifactMaxCount ?? 8;
    if (options.onEvent) this.listeners.add(options.onEvent);
  }
  async initialize(): Promise<this> {
    const raw = await this.options.storage.get(this.key);
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as ControlSnapshot;
        if (parsed.schemaVersion !== 2 || !Array.isArray(parsed.tasks) || !Array.isArray(parsed.sources) || !Array.isArray(parsed.operations) || !Array.isArray(parsed.requests) || !Array.isArray(parsed.resources) || !Array.isArray(parsed.grants) || !Array.isArray(parsed.continuations) || !Array.isArray(parsed.audit) || parsed.settings?.schemaVersion !== 2) throw new Error("invalid snapshot");
        this.state = parsed;
      } catch { return fail("device/storage-corrupt", "控制授权存储损坏，未加载任何授权"); }
    }
    await this.change(async (s) => {
      for (const task of s.tasks) if (!TERMINAL.has(task.state)) await this.finish(s, task, "failed", "process_restarted");
      for (const op of s.operations) if (op.phase === "dispatched") { op.phase = "settled"; op.effect = "unknown"; op.error = { code: "device/result-unknown", retryable: false }; }
      s.grants = s.grants.filter((g) => g.lifetime === "persistent"); s.continuations = []; delete s.lease; s.fence++;
    });
    return this;
  }
  subscribe(listener: (event: ControlEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async snapshot(): Promise<ControlSnapshot> { return this.change((s) => { const view = clone(s); view.continuations = []; return view; }); }
  async registerSource(input: { sourceId: string; kind: "local" | "host"; displayName?: string }): Promise<void> {
    id(input.sourceId); if (input.kind !== "local" && input.kind !== "host") return fail("protocol/args-invalid", "invalid source kind");
    await this.change((s) => { const existing = s.sources.find((v) => v.sourceId === input.sourceId); if (existing) { if (existing.kind !== input.kind) return fail("device/identity-invalid", "source kind mismatch"); if (input.displayName !== undefined) existing.displayName = input.displayName.slice(0, 1024); } else s.sources.push({ ...input, enabled: true, policyEpoch: 0 }); });
  }
  /** Called only by authenticated transport binding or local UI/controller, never by rpc args. */
  async connectSource(input: TrustedSourceInput): Promise<TrustedControlCaller> {
    const sourceId = id(input.sourceId, "sourceId");
    if (input.kind !== "local" && input.kind !== "host") return fail("protocol/args-invalid", "source kind");
    if (input.kind === "host" && (!input.connectionId || !Number.isFinite(input.authLeaseExpiresAt))) return fail("device/identity-invalid", "remote authentication lease required");
    const connectionId = input.connectionId === undefined ? "local:" + this.newId() : id(input.connectionId, "connectionId");
    const handle = Object.freeze({ token: this.newId() });
    const current: CallerState = { ...input, sourceId, connectionId, valid: true };
    // Invalidate old handles before any awaited barrier; old results cannot escape during replacement.
    for (const entry of this.connections.values()) if (entry.state.sourceId === sourceId) entry.state.valid = false;
    await this.change(async (s) => {
      let source = s.sources.find((v) => v.sourceId === sourceId);
      if (!source) { source = { sourceId, kind: input.kind, enabled: true, policyEpoch: 0 }; s.sources.push(source); }
      if (source.kind !== input.kind) return fail("device/identity-invalid", "source kind changed");
      for (const task of s.tasks) if (task.sourceId === sourceId && !TERMINAL.has(task.state)) await this.finish(s, task, "failed", "connection_lost");
    });
    this.callers.set(handle, current); this.connections.set(connectionId, { handle, state: current }); this.armTimer();
    return handle;
  }
  /** Invalidates synchronously, then settles the durable task/native barriers. */
  disconnect(caller: TrustedControlCaller): Promise<void> {
    const c = this.callers.get(caller); if (!c) return Promise.resolve(); c.valid = false;
    const barriers = this.state.tasks.filter((t) => t.sourceId === c.sourceId && t.connectionId === c.connectionId && !TERMINAL.has(t.state)).map((t) => { this.blockedTasks.add(t.taskId); return this.options.native.revokeTask(t.taskId); });
    return this.change(async (s) => { await Promise.all(barriers); for (const task of s.tasks) if (task.sourceId === c.sourceId && task.connectionId === c.connectionId && !TERMINAL.has(task.state)) await this.finish(s, task, "failed", "connection_lost"); });
  }
  async open(caller: TrustedControlCaller, input: { deviceId: string; owner: ControlOwnerInput; description?: string; deadlineMs?: number }): Promise<ControlTask> {
    const o = owner(input.owner); const deviceId = id(input.deviceId, "deviceId");
    if (o.ownerEpoch < 0) return fail("protocol/args-invalid", "owner epoch required");
    return this.change(async (s) => {
      const c = this.caller(caller, s);
      const existing = s.tasks.find((t) => t.sourceId === c.sourceId && t.connectionId === c.connectionId && t.ownerId === o.ownerId && t.ownerEpoch === o.ownerEpoch);
      if (existing) { if (existing.originInputId !== o.originInputId || existing.deviceId !== deviceId) return fail("device/conflict", "owner binding changed"); if (TERMINAL.has(existing.state)) return fail("device/continuation-invalid", "owner terminated"); return { ...clone(existing), ...this.discovery(s, existing) }; }
      // A trusted controller has selected a new goal. Do not inherit same-session grants.
      for (const task of s.tasks) if (task.sourceId === c.sourceId && task.connectionId === c.connectionId && !TERMINAL.has(task.state) && (task.agentId ?? "") === (o.agentId ?? "")) await this.finish(s, task, "cancelled", "new_goal");
      const task: ControlTask = { ...o, taskId: this.makeId("task"), sourceId: c.sourceId, deviceId, connectionId: c.connectionId, generation: 1, policyEpoch: this.source(s, c.sourceId).policyEpoch, state: "ready", createdAt: this.now(), deadlineAt: this.now() + Math.max(1, Math.min(this.taskTtl, integer(input.deadlineMs, this.taskTtl))) };
      s.tasks.push(task); this.audit(s, { sourceId: task.sourceId, taskId: task.taskId, action: "task", decision: "opened" }); return { ...clone(task), ...this.discovery(s, task) };
    });
  }
  async status(caller: TrustedControlCaller, taskId: string, expectedOwner?: ControlOwnerInput): Promise<Record<string, unknown>> {
    return this.change((s) => {
      const { task } = this.lookup(caller, s, taskId, false);
      if (TERMINAL.has(task.state)) return { taskId: task.taskId, taskState: task.state, ...(task.reason ? { taskReason: task.reason } : {}), contentAvailable: false };
      const result: Record<string, unknown> = { ...this.taskSummary(task), ...this.discovery(s, task), deadlineAt: task.deadlineAt };
      if (expectedOwner && this.sameOwner(task, owner(expectedOwner))) {
        const receipt = s.continuations.find((r) => r.taskId === taskId && r.consumedGeneration === undefined && r.expiresAt > this.now());
        if (receipt) result.continuation = clone(receipt);
      }
      return result;
    });
  }
  async requestAccess(caller: TrustedControlCaller, input: AccessRequestInput): Promise<ControlPermissionRequest> {
    return this.change(async (s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration);
      if (task.state === "waiting_continuation" && task.reason === "user_resume") return fail("device/continuation-invalid", "等待原任务可信续接");
      const request = this.request(s, task, input.requestKey, input.target, actions(input.actions));
      await this.releaseLease(s, task); return clone(request);
    });
  }
  async continueTask(caller: TrustedControlCaller, input: ContinueTaskInput): Promise<Record<string, unknown>> {
    const o = owner(input.owner);
    return this.change(async (s) => {
      const { task } = this.lookup(caller, s, input.taskId);
      const receipt = s.continuations.find((r) => r.continuationId === input.continuationId && r.decisionId === input.decisionId && r.taskId === task.taskId);
      if (!receipt || !this.sameOwner(task, o) || receipt.ownerEpoch !== o.ownerEpoch || receipt.ownerId !== o.ownerId || receipt.connectionId !== task.connectionId || receipt.expiresAt <= this.now() || receipt.expectedGeneration !== input.expectedGeneration) return fail("device/continuation-invalid", "续接凭据或所有者无效");
      if (receipt.consumedGeneration !== undefined) return { ...this.taskSummary(task), generation: receipt.consumedGeneration, alreadyConsumed: true };
      if (task.state !== "waiting_continuation" || task.generation !== receipt.expectedGeneration) return fail("device/continuation-invalid", "task not waiting");
      await this.invalidate(task.taskId); this.activeTask(s, task.taskId); this.sourceEnabled(s, task.sourceId); this.assertLiveConnection(task);
      task.generation++; task.state = "ready"; delete task.reason; receipt.consumedGeneration = task.generation;
      this.clearTaskContent(task.taskId); if (s.lease?.taskId === task.taskId) { delete s.lease; s.fence++; }
      for (const op of s.operations) if (op.taskId === task.taskId && op.phase === "waiting" && op.operation.startsWith("ui.")) { this.settleNotStarted(op, "device/stale-observation", "observation_superseded"); this.pending.delete(this.opKey(op)); }
      // No execution here: the original trusted agent must re-observe/revalidate.
      return this.taskSummary(task);
    });
  }
  async execute(caller: TrustedControlCaller, input: ControlOperationInput): Promise<Record<string, unknown>> {
    id(input.operationId, "operationId"); if (!OPERATIONS.has(input.operation)) return fail("device/unknown-tool", "unsupported operation");
    const operationInput = clone(record(input.input));
    validateDeviceControlOperation(input.operation, operationInput);
    if (canonical(operationInput).length > 240_000) return fail("device/too-large", "operation input too large");
    // URI/path values can only come from the resource repository, never the model.
    for (const key of ["sourceId", "ownerId", "ownerEpoch", "policyEpoch", "lease", "leaseFence", "path", "uri", "dataBase64", "data"]) if (key in operationInput) return fail("protocol/args-invalid", "trusted field in model input: " + key);
    const requestHash = hash({ operation: input.operation, input: operationInput });
    let schedule = false;
    const response = await this.change(async (s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration);
      if (task.state === "waiting_continuation" && task.reason === "user_resume") return fail("device/continuation-invalid", "等待原任务可信续接");
      if (task.observeRequired && input.operation.startsWith("ui.") && input.operation !== "ui.observe") return fail("device/stale-observation", "恢复后必须重新观察界面");
      let op = s.operations.find((v) => v.taskId === task.taskId && v.operationId === input.operationId);
      if (op) {
        if (op.requestHash !== requestHash) return fail("device/conflict", "operationId parameters changed");
        if (op.phase !== "waiting" || task.state !== "ready") { if (this.results.has(this.opKey(op))) await this.checkRelease(s, task, op); return this.operationView(s, task, op); }
      } else {
        if (s.operations.filter((row) => row.taskId === task.taskId).length >= 200) return fail("device/too-large", "task operation budget exceeded");
        op = { operationId: input.operationId, taskId: task.taskId, requestHash, operation: input.operation, generation: task.generation, phase: "accepted", effect: "not_started", verification: "not_checked", createdAt: this.now(), resourceIds: [] };
        s.operations.push(op);
      }
      // A task owns one live UI step through post-action verification. File work is independent.
      if (input.operation.startsWith("ui.") && s.operations.some((row) => row.taskId === task.taskId && row.operationId !== input.operationId && row.operation.startsWith("ui.") && (row.phase === "ready" || row.phase === "dispatched"))) return fail("device/control-busy", "当前界面操作仍在核验，请等待结果后继续");
      const requirements = this.requirements(s, input.operation, operationInput, task); op.resourceIds = requirements.map((r) => r.resource.resourceId);
      const missing = requirements.filter((r) => !this.permits(s, task, r));
      if (missing.length) {
        const requests = missing.map((r) => this.request(s, task, "operation:" + input.operationId + ":" + r.resource.resourceId, { kind: "resource", resourceId: r.resource.resourceId }, r.actions));
        const denied = requests.find((r) => r.state === "denied" || r.state === "expired");
        if (denied) this.settleNotStarted(op, denied.state === "denied" ? "device/user-rejected" : "device/permission-expired");
        else { op.phase = "waiting"; op.waiting = { kind: "authorization", requestId: requests[0]!.requestId, resourceId: missing[0]!.resource.resourceId, actions: missing[0]!.actions, lifetime: "task" }; }
        this.pending.set(this.opKey(op), { operation: input.operation, input: operationInput }); await this.releaseLease(s, task); return this.operationView(s, task, op);
      }
      if (task.state !== "ready" && task.state !== "running") return fail("device/continuation-invalid", "等待可信续接后再执行");
      if (s.settings.confirmFinalSubmission && input.operation.startsWith("ui.") && input.operation !== "ui.observe") {
        op.phase = "waiting"; op.waiting = { kind: "confirmation" }; op.error = { code: "device/submission-checkpoint-required", message: "此流程尚无已验证提交适配器，请在手机接管", retryable: false }; task.state = "waiting_confirmation"; await this.releaseLease(s, task); return this.operationView(s, task, op);
      }
      this.validateVersion(input.operation, operationInput);
      if (input.operation.startsWith("ui.")) this.acquireLease(s, task);
      op.phase = "ready"; op.generation = task.generation; delete op.waiting; delete op.error;
      task.state = "running"; this.pending.set(this.opKey(op), { operation: input.operation, input: operationInput }); schedule = true;
      return this.operationView(s, task, op);
    });
    if (schedule) this.launch(caller, input.taskId, input.operationId);
    if (response.result !== undefined) await this.guardReturnedContent(caller, input.taskId);
    return response;
  }
  async operationGet(caller: TrustedControlCaller, taskId: string, operationId: string): Promise<Record<string, unknown>> {
    const value = await this.change(async (s) => {
      const { task } = this.lookup(caller, s, taskId, false); const op = s.operations.find((v) => v.taskId === taskId && v.operationId === operationId);
      if (!op) return fail("device/not-found", "operation not found");
      if (!TERMINAL.has(task.state) && this.results.has(this.opKey(op))) await this.checkRelease(s, task, op);
      return this.operationView(s, task, op);
    });
    if (value.result !== undefined) await this.guardReturnedContent(caller, taskId, true, Number(value.generation));
    return value;
  }
  async close(caller: TrustedControlCaller, taskId: string, reason = "completed"): Promise<Record<string, unknown>> {
    const ending = this.state.tasks.find((t) => t.taskId === taskId);
    const c = this.callers.get(caller);
    if (ending && c?.valid && c.sourceId === ending.sourceId && c.connectionId === ending.connectionId && (c.authLeaseExpiresAt === undefined || c.authLeaseExpiresAt > this.now()) && !TERMINAL.has(ending.state)) { this.blockedTasks.add(taskId); const barrier = this.options.native.revokeTask(taskId); barrier.catch(() => undefined); }
    return this.change(async (s) => { const { task } = this.lookup(caller, s, taskId, false); if (!TERMINAL.has(task.state)) await this.finish(s, task, reason === "completed" ? "succeeded" : "cancelled", reason); return this.taskSummary(task); });
  }
  async cancel(caller: TrustedControlCaller, taskId: string, operationId?: string): Promise<Record<string, unknown>> {
    if (operationId === undefined) return this.close(caller, taskId, "user_cancelled");
    return this.change(async (s) => {
      const { task } = this.lookup(caller, s, taskId); const op = s.operations.find((v) => v.taskId === taskId && v.operationId === operationId); if (!op) return fail("device/not-found", "operation not found");
      // A native barrier invalidates the task generation; no sibling old-context dispatch survives.
      await this.invalidate(taskId); task.generation++; await this.releaseLease(s, task); this.clearTaskContent(taskId);
      for (const row of s.operations) if (row.taskId === taskId && row.phase !== "settled") { if (row.phase === "dispatched") { row.phase = "settled"; row.effect = "unknown"; row.error = { code: "device/result-unknown", retryable: false }; } else this.settleNotStarted(row, "device/cancelled"); }
      task.state = "ready"; return this.operationView(s, task, op);
    });
  }
  /** Phone UI only: synchronously fence old work, then durably pause this exact generation. */
  async pauseTask(taskId: string, expectedGeneration: number): Promise<Record<string, unknown>> {
    id(taskId, "taskId"); integer(expectedGeneration, -1);
    const current = this.state.tasks.find((t) => t.taskId === taskId);
    const token = Symbol(taskId);
    const interrupted = new Map(this.state.operations.filter((op) => op.taskId === taskId && op.phase !== "settled").map((op) => [op.operationId, op.phase]));
    // A stale UI click must never invalidate a newer task generation.
    const mayPause = current && current.generation === expectedGeneration && !TERMINAL.has(current.state) && current.state !== "paused_user";
    if (mayPause) this.pausingTasks.set(taskId, token);
    const barrier = mayPause ? this.invalidate(taskId) : Promise.resolve();
    barrier.catch(() => undefined);
    try {
      return await this.change(async (s) => {
        const task = s.tasks.find((t) => t.taskId === taskId);
        if (!task || TERMINAL.has(task.state) || this.blockedTasks.has(taskId) || task.generation !== expectedGeneration) return fail("device/continuation-invalid", "暂停目标或代次已失效");
        if (task.state === "paused_user") return this.taskSummary(task);
        // A task first committed while this call was queued still needs its native barrier.
        if (mayPause) await barrier; else await this.invalidate(taskId);
        task.generation++; task.state = "paused_user"; task.reason = "user_paused";
        task.pausedGeneration = task.generation; task.observeRequired = true;
        s.continuations = s.continuations.filter((r) => r.taskId !== taskId);
        for (const request of s.requests) if (request.taskId === taskId && (request.state === "pending" || request.state === "superseded")) { request.state = "cancelled"; request.reason = "user_paused"; }
        for (const op of s.operations) if (op.taskId === taskId && (op.phase !== "settled" || interrupted.has(op.operationId))) {
          if (op.phase === "dispatched" || interrupted.get(op.operationId) === "dispatched") { op.phase = "settled"; op.effect = "unknown"; op.verification = "not_checked"; delete op.waiting; op.error = { code: "device/result-unknown", retryable: false }; }
          else this.settleNotStarted(op, "device/cancelled", "user_paused");
          this.pending.delete(this.opKey(op));
        }
        if (s.lease?.taskId === taskId) { delete s.lease; s.fence++; }
        this.clearTaskContent(taskId);
        this.audit(s, { sourceId: task.sourceId, taskId, action: "task", decision: "user_paused" });
        return this.taskSummary(task);
      });
    } finally { if (this.pausingTasks.get(taskId) === token) this.pausingTasks.delete(taskId); }
  }
  /** Phone UI only: issue a one-shot receipt to the original owner; never dispatch or extend TTL. */
  async resumeTask(taskId: string, expectedGeneration: number): Promise<Record<string, unknown>> {
    id(taskId, "taskId"); integer(expectedGeneration, -1);
    return this.change((s) => {
      const task = s.tasks.find((t) => t.taskId === taskId);
      if (!task || task.state !== "paused_user" || task.generation !== expectedGeneration || this.blockedTasks.has(taskId) || this.pausingTasks.has(taskId)) return fail("device/continuation-invalid", "恢复目标或代次已失效");
      this.sourceEnabled(s, task.sourceId); this.assertLiveConnection(task);
      if (task.policyEpoch !== this.source(s, task.sourceId).policyEpoch) return fail("device/permission-revoked", "任务授权策略已变化");
      // Effective resources are computed from the unchanged, still-live grants and OS capabilities.
      this.context(s, task);
      const receipt: ControlContinuation = { continuationId: this.makeId("continuation"), decisionId: this.makeId("resume-decision"), taskId, sourceId: task.sourceId, ownerId: task.ownerId, ownerEpoch: task.ownerEpoch, connectionId: task.connectionId, expectedGeneration: task.generation, expiresAt: Math.min(task.deadlineAt, this.now() + this.requestTtl), reason: "user_resume" };
      s.continuations.push(receipt); task.state = "waiting_continuation"; task.reason = "user_resume";
      this.audit(s, { sourceId: task.sourceId, taskId, action: "task", decision: "user_resume" });
      return this.taskSummary(task);
    });
  }
  async stopTask(taskId: string): Promise<void> {
    this.blockedTasks.add(taskId); const barrier = this.options.native.revokeTask(taskId);
    await this.change(async (s) => { await barrier; const task = s.tasks.find((t) => t.taskId === taskId); if (task && !TERMINAL.has(task.state)) await this.finish(s, task, "cancelled", "user_stopped"); });
  }
  async setSourceEnabled(sourceId: string, enabled: boolean): Promise<void> {
    this.blockedSources.add(sourceId); const barriers = this.barrierSource(sourceId);
    await this.change(async (s) => { await barriers; const source = this.source(s, sourceId); source.enabled = enabled; source.policyEpoch++; for (const task of s.tasks) if (task.sourceId === sourceId && !TERMINAL.has(task.state)) await this.finish(s, task, "cancelled", "source_revoked"); this.audit(s, { sourceId, action: "source", decision: enabled ? "enabled" : "revoked" }); });
    if (enabled) this.blockedSources.delete(sourceId);
  }
  async updateSettings(patch: { paused?: boolean; confirmFinalSubmission?: boolean }): Promise<ControlSettings> {
    this.settingsChanging = true;
    const barriers = Promise.all(this.state.tasks.filter((t) => !TERMINAL.has(t.state)).map((t) => { this.blockedTasks.add(t.taskId); return this.options.native.revokeTask(t.taskId); }));
    const result = await this.change(async (s) => {
      await barriers;
      if (patch.paused !== undefined && typeof patch.paused !== "boolean" || patch.confirmFinalSubmission !== undefined && typeof patch.confirmFinalSubmission !== "boolean") return fail("protocol/args-invalid", "invalid settings");
      s.settings = { ...s.settings, ...patch, revision: s.settings.revision + 1 };
      for (const task of s.tasks) if (!TERMINAL.has(task.state)) { await this.finish(s, task, "cancelled", s.settings.paused ? "access_paused" : "settings_changed"); }
      return clone(s.settings);
    });
    this.settingsChanging = false; return result;
  }
  /** Trusted OS/UI registration only. No model RPC can call it. */
  async registerResource(resource: ControlResource): Promise<ControlResource> { return this.change((s) => this.bindResource(s, resource)); }
  async grant(input: { sourceId: string; resourceId: string; actions: ControlAction[] }): Promise<ControlGrant> {
    return this.change(async (s) => {
      const source = this.source(s, input.sourceId); const resource = this.resource(s, input.resourceId); const list = this.resourceActions(resource, actions(input.actions));
      const existing = s.grants.find((g) => g.sourceId === source.sourceId && g.resourceId === resource.resourceId && g.lifetime === "persistent");
      const grant: ControlGrant = { grantId: existing?.grantId ?? this.makeId("grant"), sourceId: source.sourceId, resourceId: resource.resourceId, actions: list, lifetime: "persistent", createdAt: this.now() };
      s.grants = s.grants.filter((g) => g.grantId !== grant.grantId); s.grants.push(grant); await this.rotatePolicy(s, source.sourceId);
      this.audit(s, { sourceId: source.sourceId, resourceId: resource.resourceId, action: list.join(","), decision: "persistent_grant" }); return clone(grant);
    });
  }
  async revoke(input: { sourceId: string; resourceId?: string }): Promise<void> {
    this.blockedSources.add(input.sourceId); const barriers = this.barrierSource(input.sourceId);
    await this.change(async (s) => {
      await barriers;
      this.source(s, input.sourceId); s.grants = s.grants.filter((g) => !(g.sourceId === input.sourceId && (input.resourceId === undefined || g.resourceId === input.resourceId)));
      await this.rotatePolicy(s, input.sourceId);
      this.audit(s, { sourceId: input.sourceId, ...(input.resourceId ? { resourceId: input.resourceId } : {}), action: "grant", decision: "revoked" });
    });
    this.blockedSources.delete(input.sourceId);
  }
  /** Only the phone UI may obtain this picker context; it grants no new resource access. */
  prepareSelectionContext(requestId: string): Promise<NativeControlContext> { return this.prepareSelection(requestId); }
  async prepareSelection(requestId: string): Promise<NativeControlContext> {
    return this.change(async (s) => { const request = this.liveRequest(s, requestId); const task = this.activeTask(s, request.taskId); const context = this.context(s, task); await this.options.native.installContext(context); this.activeTask(s, task.taskId); this.sourceEnabled(s, task.sourceId); this.assertLiveConnection(task); return clone(context); });
  }
  async selectRequest(requestId: string, selection: ControlResource): Promise<ControlPermissionRequest> {
    return this.change((s) => {
      const request = this.liveRequest(s, requestId); const task = this.activeTask(s, request.taskId);
      const resource = this.bindResource(s, selection);
      if (request.target.kind === "resource" && request.target.resourceId !== resource.resourceId) request.selectionChanged = true;
      if (request.target.kind === "intent") {
        const intent = request.target.intent;
        request.selectionChanged = intent.kind === "app" ? resource.kind !== "app" || intent.packageHint !== undefined && resource.packageName !== intent.packageHint
          : resource.kind !== "file" || intent.displayNameHint !== undefined && resource.displayName !== intent.displayNameHint || (resource.selection ?? "existing") !== intent.selection || (intent.mimeTypes?.length ? !intent.mimeTypes.some((mime) => mime === "*/*" || resource.mimeType !== undefined && (mime === resource.mimeType || mime.endsWith("/*") && resource.mimeType.startsWith(mime.slice(0, -1)))) : false);
      }
      if (!request.selectionChanged) {
        const resolvedKey = hash({ taskId: task.taskId, sourceId: task.sourceId, target: { resourceId: resource.resourceId }, actions: request.actions });
        const existing = s.requests.find((r) => r.requestId !== request.requestId && r.taskId === task.taskId && r.sourceId === task.sourceId && !(r.state === "cancelled" && r.reason === "user_paused") && (r.dedupeKey === resolvedKey || r.resolvedDedupeKey === resolvedKey));
        if (existing) { request.state = "superseded"; request.reason = "merged:" + existing.requestId; request.resolvedResourceId = resource.resourceId; request.selectionRevision++; return clone(existing); }
        request.resolvedDedupeKey = resolvedKey;
      }
      request.resolvedResourceId = resource.resourceId; request.selectionRevision++;
      if (request.selectionChanged) { request.state = "superseded"; request.reason = "selection_changed"; }
      else task.state = "waiting_authorization";
      return clone(request);
    });
  }
  async decideRequest(input: { requestId: string; selectionRevision: number; decision: "approved" | "denied"; acceptSelectionChange?: boolean }): Promise<ControlPermissionRequest> {
    return this.change(async (s) => {
      let request = s.requests.find((r) => r.requestId === input.requestId); if (!request) return fail("device/not-found", "request not found");
      const task = this.activeTask(s, request.taskId); this.sourceEnabled(s, task.sourceId);
      this.assertLiveConnection(task); if (request.taskGeneration !== task.generation || request.policyEpoch !== this.source(s, task.sourceId).policyEpoch || request.deadlineAt <= this.now() || input.selectionRevision !== request.selectionRevision) return fail("device/permission-expired", "授权请求已失效");
      if (request.state === "superseded" && (input.acceptSelectionChange === true || input.decision === "denied") && request.resolvedResourceId) {
        // Keep the original immutable mismatch record; explicit UI acceptance creates a traced version.
        const previous = request;
        request = { ...clone(previous), requestId: this.makeId("permission"), requestKeys: [], target: { kind: "resource", resourceId: previous.resolvedResourceId! }, state: "pending", selectionChanged: false, reason: "selection_accepted:" + previous.requestId, dedupeKey: hash({ taskId: task.taskId, sourceId: task.sourceId, target: { resourceId: previous.resolvedResourceId }, actions: previous.actions }), createdAt: this.now() };
        s.requests.push(request);
      }
      if (request.state !== "pending") return fail("device/conflict", "request already settled");
      if (input.decision !== "approved" && input.decision !== "denied") return fail("protocol/args-invalid", "decision invalid");
      if (input.decision === "approved") {
        if (!request.resolvedResourceId) return fail("device/intent-not-resolved", "请先通过系统选择实际资源");
        const resource = this.resource(s, request.resolvedResourceId); this.resourceActions(resource, request.actions);
        const existing = s.grants.find((g) => g.sourceId === task.sourceId && g.taskId === task.taskId && g.resourceId === resource.resourceId && g.lifetime === "task");
        if (existing) existing.actions = [...new Set([...existing.actions, ...request.actions])];
        else s.grants.push({ grantId: this.makeId("grant"), sourceId: task.sourceId, taskId: task.taskId, resourceId: resource.resourceId, actions: [...request.actions], lifetime: "task", createdAt: this.now(), expiresAt: task.deadlineAt });
      }
      request.state = input.decision; request.decisionId = this.makeId("decision");
      // A single receipt can settle multiple cards of the same wait generation.
      let receipt = s.continuations.find((r) => r.taskId === task.taskId && r.expectedGeneration === task.generation && r.consumedGeneration === undefined);
      if (!receipt && !s.requests.some((r) => r.taskId === task.taskId && r.state === "pending")) { receipt = { continuationId: this.makeId("continuation"), decisionId: request.decisionId, taskId: task.taskId, sourceId: task.sourceId, ownerId: task.ownerId, ownerEpoch: task.ownerEpoch, connectionId: task.connectionId, expectedGeneration: task.generation, expiresAt: Math.min(task.deadlineAt, this.now() + this.requestTtl) }; s.continuations.push(receipt); }
      task.state = receipt ? "waiting_continuation" : "waiting_authorization"; await this.releaseLease(s, task);
      this.audit(s, { sourceId: task.sourceId, taskId: task.taskId, resourceId: request.resolvedResourceId, action: request.actions.join(","), decision: input.decision });
      return clone(request);
    });
  }
  async readArtifact(caller: TrustedControlCaller, input: { taskId: string; taskGeneration?: number; artifactId: string; offset?: number; maxBytes?: number }): Promise<Record<string, unknown>> {
    const value = await this.change(async (s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration);
      const a = this.artifact(task, input.artifactId); if (!a.sealed) return fail("device/conflict", "artifact not sealed");
      const offset = integer(input.offset, 0, a.totalBytes); const maxBytes = Math.max(1, integer(input.maxBytes, 64 * 1024, 64 * 1024));
      await this.checkRelease(s, task, undefined, a.native === true);
      if (a.native) {
        if (!this.options.native.readArtifact) return fail("device/unavailable", "native artifact unavailable");
        const result = await this.options.native.readArtifact(this.context(s, task), input.artifactId, offset, maxBytes);
        if (result.totalBytes !== a.totalBytes || result.offset !== offset || result.sha256 !== a.sha256 && a.sha256 !== undefined) return fail("device/conflict", "artifact identity/size changed");
        this.lookup(caller, s, input.taskId); await this.checkRelease(s, task); return { ...result, mediaType: a.mediaType };
      }
      const chunk = a.data!.slice(offset, offset + maxBytes);
      return { artifactId: input.artifactId, offset, data: encodeBase64(chunk), length: chunk.length, bytes: chunk.length, totalBytes: a.totalBytes, mediaType: a.mediaType, eof: offset + chunk.length >= a.totalBytes, sha256: a.sha256 };
    });
    const { task } = this.lookup(caller, this.state, input.taskId); const artifact = this.artifact(task, input.artifactId);
    await this.guardReturnedContent(caller, input.taskId, artifact.native === true);
    // A same-generation UI action can retire its screenshot while the release gate awaits native.
    const latest = this.lookup(caller, this.state, input.taskId).task;
    if (this.artifact(latest, input.artifactId) !== artifact) return fail("device/stale-observation", "artifact was replaced before content release");
    return value;
  }
  async artifactBegin(caller: TrustedControlCaller, input: { taskId: string; taskGeneration?: number; mediaType: string; totalBytes: number; sha256: string }): Promise<{ uploadId: string }> {
    return this.change((s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration);
      const bytes = integer(input.totalBytes, -1, this.artifactMax); if (bytes < 0 || !/^[a-f0-9]{64}$/.test(input.sha256) || typeof input.mediaType !== "string" || input.mediaType.length > 128) return fail("protocol/args-invalid", "invalid artifact metadata");
      this.pruneArtifacts(); if (this.artifacts.size >= this.artifactCount || [...this.artifacts.values()].reduce((n, a) => n + a.totalBytes, 0) + bytes > this.artifactMax) return fail("device/too-large", "artifact budget exceeded");
      const uploadId = this.makeId("upload"); this.artifacts.set(uploadId, { taskId: task.taskId, sourceId: task.sourceId, generation: task.generation, policyEpoch: task.policyEpoch, expiresAt: Math.min(task.deadlineAt, this.now() + this.artifactTtl), totalBytes: bytes, data: new Uint8Array(bytes), sealed: false, sha256: input.sha256, offset: 0, chunks: new Map(), mediaType: input.mediaType }); return { uploadId };
    });
  }
  async artifactChunk(caller: TrustedControlCaller, input: { taskId: string; taskGeneration?: number; uploadId: string; offset: number; data: string }): Promise<Record<string, unknown>> {
    return this.change((s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration); const a = this.artifact(task, input.uploadId);
      if (a.sealed) return fail("device/conflict", "sealed artifact immutable"); const offset = integer(input.offset, -1, a.totalBytes); const data = decodeBase64(input.data, 64 * 1024);
      const previous = a.chunks.get(offset); if (previous !== undefined) { if (previous !== digest(data)) return fail("device/conflict", "chunk content changed"); return { uploadId: input.uploadId, offset: a.offset, duplicate: true }; }
      if (offset !== a.offset || offset + data.length > a.totalBytes || !data.length) return fail("device/conflict", "chunk offset/size invalid");
      a.data!.set(data, offset); a.chunks.set(offset, digest(data)); a.offset += data.length; return { uploadId: input.uploadId, offset: a.offset };
    });
  }
  async artifactSeal(caller: TrustedControlCaller, input: { taskId: string; taskGeneration?: number; uploadId: string }): Promise<Record<string, unknown>> {
    return this.change((s) => {
      const { task } = this.lookup(caller, s, input.taskId); this.generation(task, input.taskGeneration); const a = this.artifact(task, input.uploadId);
      if (a.offset !== a.totalBytes || digest(a.data!) !== a.sha256) { this.artifacts.delete(input.uploadId); return fail("device/conflict", "artifact size/hash mismatch"); }
      a.sealed = true; return { artifactId: input.uploadId, bytes: a.totalBytes, sha256: a.sha256, mediaType: a.mediaType };
    });
  }
  /** Protocol dispatch has no policy/selection mutation or caller minting entry point. */
  async rpc(caller: TrustedControlCaller, method: string, args: Record<string, unknown>): Promise<unknown> {
    if (!isDeviceControlMethod(method)) return fail("device/unknown-tool", "unsupported control method");
    validateDeviceControlArgs(method, args);
    const raw = record(await this.rpcRaw(caller, method, args));
    let value: Record<string, unknown>;
    const suffix = method.replace(/^device\/control\//, "");
    if ((suffix === "status" || suffix === "operation/get") && TERMINAL.has(String(raw.taskState))) value = { taskId: raw.taskId, taskState: raw.taskState, ...(raw.taskReason ? { taskReason: raw.taskReason } : {}), contentAvailable: false, ...(raw.operationId ? { operation: operationSummary(raw) } : {}) };
    else if (["open", "status", "continue", "close"].includes(suffix) || suffix === "cancel" && raw.operationId === undefined) value = taskValue(raw);
    else if (["execute", "operation/get", "cancel"].includes(suffix)) value = { taskId: raw.taskId, accepted: true, ...operationSummary(raw), ...(raw.waiting ? { waiting: raw.waiting } : {}), ...(raw.result !== undefined && raw.effect === "executed" ? { result: raw.result } : {}) };
    else if (suffix === "permission/request") {
      const target = record(raw.target);
      value = { taskId: raw.taskId, requestId: raw.requestId, state: raw.state, target: target.kind === "resource" ? { kind: "resource", resourceId: target.resourceId } : { kind: "intent", intentId: target.intentId }, actions: raw.actions, lifetime: "task", deadlineAt: iso(raw.deadlineAt), waitingKind: target.kind === "intent" && !raw.resolvedResourceId ? "system_permission" : "authorization", ...(raw.resolvedResourceId ? { resolvedResourceId: raw.resolvedResourceId } : {}), selectionRevision: raw.selectionRevision, ...(raw.decisionId ? { decisionId: raw.decisionId } : {}) };
    } else if (suffix === "artifact/read") value = { artifactId: raw.artifactId, offset: raw.offset, data: raw.data, length: raw.length, bytes: raw.totalBytes, sha256: raw.sha256, eof: raw.eof };
    else if (suffix === "artifact/begin") { const artifact = this.artifacts.get(String(raw.uploadId))!; value = { uploadId: raw.uploadId, chunkBytes: 65536, expiresAt: iso(artifact.expiresAt) }; }
    else if (suffix === "artifact/chunk") value = { uploadId: raw.uploadId, received: raw.offset };
    else if (suffix === "artifact/seal") { const artifact = this.artifacts.get(String(raw.artifactId))!; value = { ...raw, expiresAt: iso(artifact.expiresAt) }; }
    else value = raw;
    return validateDeviceControlValue(method, value);
  }
  private async rpcRaw(caller: TrustedControlCaller, method: string, args: Record<string, unknown>): Promise<unknown> {
    const a = record(args);
    switch (method.replace(/^device\/control\//, "")) {
      case "open": return this.open(caller, { deviceId: id(a.deviceId), owner: owner(a.owner), ...(typeof a.description === "string" ? { description: a.description } : {}) });
      case "status": return this.status(caller, id(a.taskId), a.owner === undefined ? undefined : owner(a.owner));
      case "permission/request": return this.requestAccess(caller, a as unknown as AccessRequestInput);
      case "continue": return this.continueTask(caller, a as unknown as ContinueTaskInput);
      case "execute": return this.execute(caller, a as unknown as ControlOperationInput);
      case "operation/get": return this.operationGet(caller, id(a.taskId), id(a.operationId));
      case "cancel": return this.cancel(caller, id(a.taskId), a.operationId === undefined ? undefined : id(a.operationId));
      case "close": return this.close(caller, id(a.taskId), typeof a.reason === "string" ? a.reason : "completed");
      case "artifact/read": return this.readArtifact(caller, a as unknown as Parameters<ControlService["readArtifact"]>[1]);
      case "artifact/begin": return this.artifactBegin(caller, { ...a, totalBytes: a.bytes } as unknown as Parameters<ControlService["artifactBegin"]>[1]);
      case "artifact/chunk": return this.artifactChunk(caller, a as unknown as Parameters<ControlService["artifactChunk"]>[1]);
      case "artifact/seal": return this.artifactSeal(caller, a as unknown as Parameters<ControlService["artifactSeal"]>[1]);
      default: return fail("device/unknown-tool", "unsupported control method");
    }
  }
  async waitForIdle(): Promise<void> { while (this.workers.size) await Promise.all([...this.workers]); await this.queue; }
  async dispose(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    for (const entry of this.connections.values()) entry.state.valid = false;
    await this.change(async (s) => { for (const task of s.tasks) if (!TERMINAL.has(task.state)) await this.finish(s, task, "failed", "owner_disposed"); }); this.disposed = true;
  }
  private makeId(prefix: string): string { return id(prefix + ":" + this.newId()); }
  private source(s: ControlSnapshot, sourceId: string) { return s.sources.find((v) => v.sourceId === sourceId) ?? fail("device/identity-invalid", "unknown source"); }
  private barrierSource(sourceId: string): Promise<unknown[]> { return Promise.all(this.state.tasks.filter((t) => t.sourceId === sourceId && !TERMINAL.has(t.state)).map((t) => { this.blockedTasks.add(t.taskId); return this.options.native.revokeTask(t.taskId); })); }
  private sourceEnabled(s: ControlSnapshot, sourceId: string): void { if (this.settingsChanging || this.blockedSources.has(sourceId) || !this.source(s, sourceId).enabled || s.settings.paused) return fail("device/permission-revoked", "来源已撤销或全部访问已暂停"); }
  private caller(handle: TrustedControlCaller, s: ControlSnapshot): CallerState {
    const c = this.callers.get(handle); if (!c || !c.valid || c.authLeaseExpiresAt !== undefined && c.authLeaseExpiresAt <= this.now()) return fail("device/identity-invalid", "可信调用来源已失效");
    this.sourceEnabled(s, c.sourceId); return c;
  }
  private lookup(handle: TrustedControlCaller, s: ControlSnapshot, taskId: string, active = true): { task: ControlTask; caller: CallerState } {
    const c = this.caller(handle, s); const task = s.tasks.find((t) => t.taskId === taskId);
    if (!task || task.sourceId !== c.sourceId) return fail("device/identity-invalid", "task source mismatch");
    // Reconnected sources may only query old terminal summaries.
    if (!TERMINAL.has(task.state) && task.connectionId !== c.connectionId) return fail("device/identity-invalid", "task connection mismatch");
    if (active && (TERMINAL.has(task.state) || task.state === "paused_user" || this.pausingTasks.has(taskId) || this.blockedTasks.has(taskId))) return fail("device/continuation-invalid", "task terminated or paused");
    return { task, caller: c };
  }
  private assertLiveConnection(task: ControlTask): void {
    const c = this.connections.get(task.connectionId)?.state;
    if (!c || !c.valid || c.sourceId !== task.sourceId || c.authLeaseExpiresAt !== undefined && c.authLeaseExpiresAt <= this.now()) return fail("device/offline", "connection expired");
  }
  private activeTask(s: ControlSnapshot, taskId: string): ControlTask { const task = s.tasks.find((t) => t.taskId === taskId); if (!task || this.blockedTasks.has(taskId) || this.pausingTasks.has(taskId) || task.state === "paused_user" || TERMINAL.has(task.state) || task.deadlineAt <= this.now()) return fail("device/permission-expired", "task ended"); return task; }
  private generation(task: ControlTask, generation?: number): void { if (generation !== undefined && generation !== task.generation) return fail("device/stale-observation", "task generation changed"); }
  private sameOwner(task: ControlTask, value: ControlOwnerInput): boolean { return task.ownerId === value.ownerId && task.ownerEpoch === value.ownerEpoch && task.originInputId === value.originInputId && task.sessionId === value.sessionId && task.agentId === value.agentId && task.hostBootId === value.hostBootId; }
  private resource(s: ControlSnapshot, resourceId: unknown): ControlResource { return s.resources.find((r) => r.resourceId === resourceId) ?? fail(typeof resourceId === "string" && resourceId.startsWith("intent:") ? "device/intent-not-resolved" : "device/not-found", "resource must be registered by trusted selector"); }
  private bindResource(s: ControlSnapshot, input: ControlResource): ControlResource {
    const r = clone(input); id(r.resourceId); if (!["app", "file", "directory", "media", "calendar"].includes(r.kind) || typeof r.displayName !== "string" || r.displayName.length > 1024) return fail("protocol/args-invalid", "invalid resource");
    r.systemActions = actions(r.systemActions);
    if (r.kind === "app" && (!r.packageName || !r.userId)) return fail("device/identity-invalid", "app profile identity required");
    if (["file", "directory"].includes(r.kind) && (!r.locator || !r.locator.uri && !r.locator.path)) return fail("device/identity-invalid", "verified file identity required");
    if (r.locator?.path && /(^|[\\/])\.\.([\\/]|$)/.test(r.locator.path)) return fail("protocol/args-invalid", "path traversal");
    if (r.parentResourceId) { const parent = this.resource(s, r.parentResourceId); if (parent.kind !== "directory" || parent.resourceId === r.resourceId) return fail("device/identity-invalid", "invalid resource parent"); }
    const physical = s.resources.find((v) => v.kind === r.kind && (r.kind === "app" ? v.packageName === r.packageName && v.userId === r.userId : r.locator !== undefined && v.userId === r.userId && hash(v.locator ?? null) === hash(r.locator)));
    if (physical && physical.resourceId !== r.resourceId) return clone(physical);
    const existing = s.resources.find((v) => v.resourceId === r.resourceId);
    if (existing && hash({ kind: existing.kind, locator: existing.locator ?? null, packageName: existing.packageName ?? null, userId: existing.userId ?? null, parent: existing.parentResourceId ?? null }) !== hash({ kind: r.kind, locator: r.locator ?? null, packageName: r.packageName ?? null, userId: r.userId ?? null, parent: r.parentResourceId ?? null })) return fail("device/conflict", "resource identity cannot change");
    s.resources = s.resources.filter((v) => v.resourceId !== r.resourceId); s.resources.push(r); return clone(r);
  }
  private resourceActions(resource: ControlResource, requested: ControlAction[]): ControlAction[] {
    const valid = resource.kind === "app" ? ["observe", "act"] : ["read", "create", "modify", "rename", "move", "delete"];
    if (requested.some((a) => !valid.includes(a) || !resource.systemActions.includes(a))) return fail("device/permission-denied", "系统能力不满足请求");
    if (requested.includes("act") && !requested.includes("observe")) return fail("protocol/args-invalid", "act requires observe"); return requested;
  }
  private permits(s: ControlSnapshot, task: ControlTask, requirement: Requirement): boolean {
    if (requirement.actions.some((a) => !requirement.resource.systemActions.includes(a))) return false;
    return requirement.actions.every((a) => s.grants.some((g) => g.sourceId === task.sourceId && g.actions.includes(a) && (g.lifetime === "persistent" || g.taskId === task.taskId) && (g.expiresAt === undefined || g.expiresAt > this.now()) && this.covers(s, g.resourceId, requirement.resource.resourceId)));
  }
  private covers(s: ControlSnapshot, grantedId: string, resourceId: string): boolean {
    const seen = new Set<string>(); let r = this.resource(s, resourceId);
    while (!seen.has(r.resourceId)) { if (r.resourceId === grantedId) return true; seen.add(r.resourceId); if (!r.parentResourceId) return false; const parent = this.resource(s, r.parentResourceId); if (parent.kind !== "directory") return false; r = parent; }
    return false;
  }
  private requirements(s: ControlSnapshot, operation: ControlOperationName, input: Record<string, unknown>, task?: ControlTask): Requirement[] {
    let resourceId = input.resourceId;
    if (operation.startsWith("ui.") && operation !== "ui.observe" && operation !== "ui.openApp") {
      const observation = this.observations.get(id(input.observationId, "observationId"));
      if (!observation || !task || observation.taskId !== task.taskId || observation.sourceId !== task.sourceId || observation.generation !== task.generation || observation.expiresAt <= this.now()) return fail("device/stale-observation", "observation expired");
      if (resourceId !== undefined && resourceId !== observation.resourceId) return fail("device/stale-observation", "observation resource changed");
      resourceId = observation.resourceId;
    }
    const resource = this.resource(s, resourceId);
    if (operation.startsWith("ui.")) { if (resource.kind !== "app") return fail("protocol/args-invalid", "UI requires app resource"); return [{ resource, actions: operation === "ui.observe" ? ["observe"] : ["observe", "act"] }]; }
    if (operation === "media.recent" || operation === "calendar.upcoming") { if (resource.kind !== (operation === "media.recent" ? "media" : "calendar")) return fail("protocol/args-invalid", "capability resource mismatch"); return [{ resource, actions: ["read"] }]; }
    if (resource.kind !== "file" && resource.kind !== "directory") return fail("protocol/args-invalid", "file resource required");
    if (["file.list", "file.search"].includes(operation) && resource.kind !== "directory") return fail("protocol/args-invalid", "directory resource required");
    if (operation === "file.create" && resource.kind === "file" && (resource.selection !== "create" || input.name !== resource.displayName)) return fail("device/conflict", "create requires a new file from the trusted create selector with the same name");
    if (["file.read", "file.modify"].includes(operation) && resource.kind !== "file") return fail("protocol/args-invalid", "file resource required");
    if (operation === "file.move") { const target = this.resource(s, input.destinationResourceId); if (target.kind !== "directory") return fail("protocol/args-invalid", "move destination must be directory"); const requirements: Requirement[] = [{ resource, actions: ["read", "move"] }, { resource: target, actions: ["create"] }]; if (input.overwriteResourceId !== undefined) { const overwrite = this.resource(s, input.overwriteResourceId); if (overwrite.parentResourceId !== target.resourceId) return fail("device/identity-invalid", "overwrite outside destination"); requirements.push({ resource: overwrite, actions: ["modify"] }); } return requirements; }
    const action: ControlAction = ["file.list", "file.search", "file.read"].includes(operation) ? "read" : operation.slice(5) as ControlAction;
    return [{ resource, actions: [action] }];
  }
  private validateVersion(operation: string, input: Record<string, unknown>): void {
    if (["file.modify", "file.rename", "file.move", "file.delete"].includes(operation) && (typeof input.expectedVersion !== "string" || !input.expectedVersion)) return fail("device/conflict", "expectedVersion required");
    if (input.overwriteResourceId !== undefined && typeof input.destinationExpectedVersion !== "string") return fail("device/conflict", "destinationExpectedVersion required");
    if (["file.create", "file.rename"].includes(operation) && (typeof input.name !== "string" || !input.name || input.name.length > 255 || /[\\/\u0000]/.test(input.name) || input.name === "." || input.name === "..")) return fail("protocol/args-invalid", "single filename required");
  }
  private request(s: ControlSnapshot, task: ControlTask, requestKey: string, target: PermissionTarget, requested: ControlAction[]): ControlPermissionRequest {
    id(requestKey, "requestKey"); let normalized: ControlPermissionRequest["target"]; let resolvedResourceId: string | undefined;
    if (target?.kind === "resource") { const resource = this.resource(s, target.resourceId); normalized = { kind: "resource", resourceId: resource.resourceId }; resolvedResourceId = resource.resourceId; }
    else if (target?.kind === "intent") {
      const v = record(target.intent); if ((v.kind !== "file" && v.kind !== "app") || (v.selection !== "existing" && v.selection !== "create") || v.kind === "app" && v.selection !== "existing") return fail("protocol/args-invalid", "invalid resource intent");
      for (const field of ["displayNameHint", "locationHint", "packageHint"]) if (v[field] !== undefined && (typeof v[field] !== "string" || (v[field] as string).length > 1024)) return fail("protocol/args-invalid", "intent hint too large");
      if (v.mimeTypes !== undefined && (!Array.isArray(v.mimeTypes) || v.mimeTypes.length > 20 || v.mimeTypes.some((m) => typeof m !== "string" || m.length > 256))) return fail("protocol/args-invalid", "invalid mime types");
      const intent = { kind: v.kind, selection: v.selection, ...Object.fromEntries(["displayNameHint", "locationHint", "mimeTypes", "packageHint"].filter((k) => v[k] !== undefined).map((k) => [k, v[k]])) } as import("./control-types.ts").ResourceIntentInput;
      const permitted = intent.kind === "app" ? ["observe", "act"] : ["read", "create", "modify", "rename", "move", "delete"];
      if (requested.some((a) => !permitted.includes(a)) || requested.includes("act") && !requested.includes("observe") || intent.selection === "create" && !requested.includes("create")) return fail("protocol/args-invalid", "intent actions invalid");
      normalized = { kind: "intent", intentId: this.makeId("intent"), intent };
    } else return fail("protocol/args-invalid", "permission target required");
    const targetKey = normalized.kind === "resource" ? { resourceId: normalized.resourceId } : { intent: normalized.intent };
    const dedupeKey = hash({ taskId: task.taskId, sourceId: task.sourceId, target: targetKey, actions: requested });
    const keyed = s.requests.find((r) => r.taskId === task.taskId && r.requestKeys.includes(requestKey));
    if (keyed && (keyed.requestKeyHashes?.[requestKey] ?? keyed.dedupeKey) !== dedupeKey) return fail("device/conflict", "requestKey parameters changed");
    const reusable = (r: ControlPermissionRequest | undefined) => r?.state === "cancelled" && r.reason === "user_paused" ? undefined : r;
    const canonicalExisting = keyed?.reason?.startsWith("merged:") ? reusable(s.requests.find((r) => r.requestId === keyed.reason!.slice(7))) : undefined;
    const existing = canonicalExisting ?? reusable(keyed) ?? s.requests.find((r) => reusable(r) && (r.dedupeKey === dedupeKey || r.resolvedDedupeKey === dedupeKey));
    if (existing) { if (!canonicalExisting && !existing.requestKeys.includes(requestKey)) { existing.requestKeys.push(requestKey); existing.requestKeyHashes = { ...existing.requestKeyHashes, [requestKey]: dedupeKey }; } return existing; }
    if (s.requests.filter((r) => r.taskId === task.taskId).length >= 200) return fail("device/too-large", "task request budget exceeded");
    const request: ControlPermissionRequest = { requestId: this.makeId("permission"), taskId: task.taskId, sourceId: task.sourceId, requestKeys: [requestKey], requestKeyHashes: { [requestKey]: dedupeKey }, target: normalized, actions: requested, state: "pending", dedupeKey, taskGeneration: task.generation, policyEpoch: task.policyEpoch, selectionRevision: 0, ...(resolvedResourceId ? { resolvedResourceId } : {}), createdAt: this.now(), deadlineAt: Math.min(task.deadlineAt, this.now() + this.requestTtl) };
    s.requests.push(request); task.state = normalized.kind === "intent" ? "waiting_system_permission" : "waiting_authorization"; return request;
  }
  private liveRequest(s: ControlSnapshot, requestId: string): ControlPermissionRequest {
    const request = s.requests.find((r) => r.requestId === requestId); if (!request || request.state !== "pending") return fail("device/conflict", "request not pending"); const task = this.activeTask(s, request.taskId); this.sourceEnabled(s, task.sourceId); this.assertLiveConnection(task);
    if (request.taskGeneration !== task.generation || request.policyEpoch !== this.source(s, task.sourceId).policyEpoch || request.deadlineAt <= this.now()) return fail("device/permission-expired", "request expired"); return request;
  }
  private acquireLease(s: ControlSnapshot, task: ControlTask): void {
    if (s.lease && s.lease.expiresAt > this.now() && s.lease.taskId !== task.taskId) return fail("device/control-busy", "其他任务正在操作界面");
    if (!s.lease || s.lease.taskId !== task.taskId || s.lease.expiresAt <= this.now()) s.fence++;
    s.lease = { taskId: task.taskId, fence: s.fence, expiresAt: Math.min(task.deadlineAt, this.now() + this.leaseTtl) };
  }
  private async invalidate(taskId: string): Promise<void> {
    if (!this.options.native.invalidateTask) return fail("device/unavailable", "native generation invalidation required");
    await this.options.native.invalidateTask(taskId);
  }
  private async releaseLease(s: ControlSnapshot, task: ControlTask): Promise<void> { if (s.lease?.taskId === task.taskId) { await this.invalidate(task.taskId); task.generation++; for (const request of s.requests) if (request.taskId === task.taskId && request.state === "pending") request.taskGeneration = task.generation; delete s.lease; s.fence++; this.clearTaskContent(task.taskId); } }
  private async rotatePolicy(s: ControlSnapshot, sourceId: string): Promise<void> {
    const source = this.source(s, sourceId); source.policyEpoch++;
    for (const task of s.tasks) if (task.sourceId === sourceId && !TERMINAL.has(task.state)) await this.finish(s, task, "cancelled", "policy_changed");
  }
  private discovery(s: ControlSnapshot, task: ControlTask): { resources: Array<Record<string, unknown>>; requests: Array<Record<string, unknown>> } {
    const resources = this.context(s, task).resources.map((resource) => ({ resourceId: resource.resourceId, kind: resource.kind, displayName: resource.displayName, actions: resource.actions }));
    const requests = s.requests.filter((r) => r.taskId === task.taskId).map((r) => ({ requestId: r.requestId, state: r.state, actions: r.actions, ...(r.resolvedResourceId ? { resolvedResourceId: r.resolvedResourceId } : {}) }));
    if (resources.length > 200 || requests.length > 200) return fail("device/too-large", "任务授权元数据超过200项预算");
    return { resources, requests };
  }
  private context(s: ControlSnapshot, task: ControlTask): NativeControlContext {
    const resources = s.resources.map((resource) => ({ ...resource, actions: [...ACTIONS].filter((a) => this.permits(s, task, { resource, actions: [a] })) })).filter((r) => r.actions.length);
    return { sourceId: task.sourceId, sourceKind: this.source(s, task.sourceId).kind, taskId: task.taskId, ownerId: task.ownerId, ownerEpoch: task.ownerEpoch, generation: task.generation, policyEpoch: task.policyEpoch, settingsRevision: s.settings.revision, connectionId: task.connectionId, deadlineAt: Math.min(task.deadlineAt, this.connections.get(task.connectionId)?.state.authLeaseExpiresAt ?? task.deadlineAt), ...(s.lease?.taskId === task.taskId ? { leaseFence: s.lease.fence, leaseExpiresAt: s.lease.expiresAt } : {}), resources, allowedApps: resources.filter((r) => r.kind === "app").map((r) => ({ packageName: r.packageName!, userId: r.userId!, actions: r.actions })), confirmFinalSubmission: s.settings.confirmFinalSubmission };
  }
  private launch(caller: TrustedControlCaller, taskId: string, operationId: string): void {
    const worker = this.dispatch(caller, taskId, operationId).catch(() => undefined).finally(() => this.workers.delete(worker)); this.workers.add(worker);
  }
  private async dispatch(caller: TrustedControlCaller, taskId: string, operationId: string): Promise<void> {
    let context: NativeControlContext | undefined; let nativeInput: PendingInput | undefined;
    try {
      await this.change(async (s) => {
        const { task } = this.lookup(caller, s, taskId); const op = s.operations.find((v) => v.taskId === taskId && v.operationId === operationId);
        if (!op || op.phase !== "ready") return;
        const input = this.pending.get(this.opKey(op)); if (!input) return fail("device/cancelled", "pending input lost");
        for (const requirement of this.requirements(s, input.operation, input.input, task)) if (!this.permits(s, task, requirement)) return fail("device/permission-revoked", "grant changed before dispatch");
        if (input.operation.startsWith("ui.") && (!s.lease || s.lease.taskId !== taskId || s.lease.expiresAt <= this.now())) return fail("device/control-busy", "lease expired");
        context = this.context(s, task); nativeInput = clone(input);
        if (input.operation.startsWith("ui.") && input.operation !== "ui.observe" && input.operation !== "ui.openApp") {
          const observation = this.observations.get(String(input.input.observationId))!;
          nativeInput.input.resourceId = observation.resourceId;
          if (input.input.point !== undefined) {
            const point = record(input.input.point); const image = observation.image;
            if (!image || point.transformId !== image.artifactId || typeof point.x !== "number" || typeof point.y !== "number" || point.x < 0 || point.y < 0 || point.x >= image.width || point.y >= image.height) return fail("device/stale-observation", "coordinate transform is not bound to the observation image");
            // Native owns the final image-to-screen transform and checks the live window.
            // Preserve the observation-bound wire point; never accept caller-supplied scales.
            nativeInput.input.point = { x: point.x, y: point.y, transformId: image.artifactId };
          }
        }
        if (typeof input.input.artifactId === "string") { const artifact = this.artifact(task, input.input.artifactId); if (!artifact.sealed || !artifact.data) return fail("device/conflict", "write artifact must be sealed"); nativeInput.input.dataBase64 = encodeBase64(artifact.data); }
        await this.options.native.installContext(context);
        // Pause/stop/revoke can begin synchronously while installation awaits native.
        this.lookup(caller, s, taskId); this.activeTask(s, taskId); this.sourceEnabled(s, task.sourceId); this.assertLiveConnection(task);
        if (input.operation === "file.create") { const selected = this.resource(s, input.input.resourceId); if (selected.kind === "file") { selected.selection = "existing"; selected.systemActions = selected.systemActions.filter((action) => action !== "create"); } }
        op.phase = "dispatched"; op.effect = "unknown";
        // The copied native input retains its observation; callers cannot reuse it while effects settle.
        if (input.operation.startsWith("ui.") && input.operation !== "ui.observe") this.retireObservations(taskId);
      });
      if (!context || !nativeInput) return;
      // Storage may have yielded after journaling. Never enter native after a synchronous barrier.
      const live = this.lookup(caller, this.state, taskId).task; this.activeTask(this.state, taskId);
      if (live.generation !== context.generation || live.policyEpoch !== context.policyEpoch || this.state.settings.revision !== context.settingsRevision) return fail("device/permission-revoked", "dispatch context changed");
      // Ledger is durable before entering native; aborting JS never claims rollback.
      const outcome = await this.options.native.execute({ context, operationId, operation: nativeInput.operation, input: nativeInput.input });
      await this.settle(taskId, operationId, context, outcome);
    } catch (error) {
      await this.change((s) => { const op = s.operations.find((v) => v.taskId === taskId && v.operationId === operationId); if (op && op.phase !== "settled") { const dispatched = op.phase === "dispatched"; op.phase = "settled"; op.effect = dispatched ? "unknown" : "not_started"; op.error = { code: dispatched ? "device/result-unknown" : error instanceof ControlError ? error.code : "device/native-error", retryable: false }; } }).catch(() => undefined);
    }
  }
  private async settle(taskId: string, operationId: string, context: NativeControlContext, outcome: NativeControlOutcome): Promise<void> {
    await this.change(async (s) => {
      const task = s.tasks.find((t) => t.taskId === taskId); const op = s.operations.find((v) => v.taskId === taskId && v.operationId === operationId); if (!task || !op) return;
      // A paused generation is permanently retired, even if the task resumed or later terminated.
      if (task.pausedGeneration !== undefined && context.generation < task.pausedGeneration) { this.pending.delete(this.opKey(op)); return; }
      op.phase = "settled"; op.effect = ["not_started", "executed", "unknown"].includes(outcome.effect) ? outcome.effect : "unknown"; op.verification = outcome.verification ?? "not_checked";
      if (outcome.error) op.error = { code: outcome.error.code, retryable: false }; else delete op.error;
      if (!TERMINAL.has(task.state) && task.generation === context.generation && task.policyEpoch === context.policyEpoch && s.settings.revision === context.settingsRevision) {
        try { await this.checkRelease(s, task, op); if (outcome.result !== undefined && outcome.effect === "executed") { const result = this.bindNativeResult(s, task, op, outcome.result); this.registerNativeArtifacts(task, result); this.results.set(this.opKey(op), clone(result)); } }
        catch { this.results.delete(this.opKey(op)); }
        if (task.state === "running" && !s.operations.some((v) => v.taskId === taskId && v.phase !== "settled")) task.state = "ready";
      }
      this.pending.delete(this.opKey(op));
      // Late settlements of terminal tasks update only metadata, never emit old content.
    });
  }
  private bindNativeResult(s: ControlSnapshot, task: ControlTask, op: ControlOperationRecord, raw: unknown): unknown {
    const result = clone(record(raw));
    if (op.operation.startsWith("ui.") && op.operation !== "ui.observe") assertDeviceControlFrameBudget(result, DEVICE_CONTROL_LIMITS.maxOperationBytes);
    if (op.operation === "ui.observe") { this.bindObservation(task, op.resourceIds[0]!, result); delete task.observeRequired; }
    else if (op.operation.startsWith("ui.") && result.observation !== undefined) {
      const observation = record(result.observation), resource = this.resource(s, op.resourceIds[0]);
      // Post-action observations may only continue the same authorized app and Android user.
      if (observation.packageName !== resource.packageName || observation.userId !== resource.userId || observation.image !== undefined) return fail("device/capture-unavailable", "post-action observation identity changed");
      if (!Array.isArray(observation.nodes) || observation.nodes.length > 200 || observation.nodes.some((node) => {
        const value = record(node);
        id(value.nodeId, "nodeId");
        return ["text", "description", "role"].some((key) => value[key] !== undefined && value[key] !== null && (typeof value[key] !== "string" || (value[key] as string).length > 1024));
      })) return fail("device/capture-unavailable", "post-action nodes exceed budget");
      if (integer(observation.windowId, -1) < 0 || integer(observation.rotation, -1, 3) < 0 || !Number.isFinite(Date.parse(String(observation.capturedAt))) || !Number.isFinite(Date.parse(String(observation.expiresAt))) || Date.parse(String(observation.expiresAt)) <= Math.max(this.now(), Date.parse(String(observation.capturedAt)))) return fail("device/stale-observation", "post-action observation expired");
      this.bindObservation(task, resource.resourceId, observation);
      result.observeRequired = false;
    }
    if ((op.operation === "file.list" || op.operation === "file.search") && Array.isArray(result.entries)) {
      const parent = this.resource(s, op.resourceIds[0]);
      result.entries = result.entries.map((entry) => { const v = record(entry); const kind = v.kind === "directory" ? "directory" : "file"; const resource = this.bindResource(s, { resourceId: this.makeId(kind), kind, displayName: String(v.name ?? ""), locator: record(v.locator) as ControlResource["locator"], parentResourceId: parent.resourceId, ...(parent.userId ? { userId: parent.userId } : {}), systemActions: [...parent.systemActions] }); return { resourceId: resource.resourceId, name: resource.displayName, kind: resource.kind, ...(typeof v.bytes === "number" ? { bytes: v.bytes } : {}) }; });
    }
    if (op.operation.startsWith("file.") && result.locator) {
      const previous = this.resource(s, op.resourceIds[0]); const pending = this.pending.get(this.opKey(op));
      const parentResourceId = op.operation === "file.create" ? previous.kind === "directory" ? previous.resourceId : previous.parentResourceId : op.operation === "file.move" ? String(pending?.input.destinationResourceId) : previous.parentResourceId;
      const resource = this.bindResource(s, { resourceId: this.makeId("file"), kind: "file", displayName: typeof pending?.input.name === "string" ? pending.input.name : previous.displayName, locator: record(result.locator) as ControlResource["locator"], ...(parentResourceId ? { parentResourceId } : {}), ...(previous.userId ? { userId: previous.userId } : {}), systemActions: [...previous.systemActions], ...(typeof result.version === "string" ? { version: result.version } : {}) });
      result.resourceId = resource.resourceId; delete result.locator;
      if (op.operation !== "file.create") { const inherited = [...ACTIONS].filter((a) => this.permits(s, task, { resource: previous, actions: [a] })); if (inherited.length) s.grants.push({ grantId: this.makeId("grant"), sourceId: task.sourceId, resourceId: resource.resourceId, taskId: task.taskId, lifetime: "task", actions: inherited, createdAt: this.now(), expiresAt: task.deadlineAt }); }
    }
    return result;
  }
  private retireObservations(taskId: string): void {
    for (const [key, value] of this.observations) if (value.taskId === taskId) this.observations.delete(key);
    for (const [key, value] of this.artifacts) if (value.taskId === taskId && value.native) this.artifacts.delete(key);
  }
  private bindObservation(task: ControlTask, resourceId: string, result: Record<string, unknown>): void {
    const observationId = id(result.observationId, "observationId");
    const image = result.image === undefined ? undefined : record(result.image);
    let imageTransform: { artifactId: string; width: number; height: number; imageToScreen: { scaleX: number; scaleY: number; offsetX: number; offsetY: number } } | undefined;
    if (image) {
      const transform = record(image.imageToScreen);
      if (["scaleX", "scaleY", "offsetX", "offsetY"].some((key) => typeof transform[key] !== "number" || !Number.isFinite(transform[key])) || Number(transform.scaleX) <= 0 || Number(transform.scaleY) <= 0) return fail("device/capture-unavailable", "native image transform invalid");
      const width = integer(image.width, 0, 4096), height = integer(image.height, 0, 4096);
      if (!width || !height || width * height > 3_000_000) return fail("device/too-large", "native image dimensions exceed budget");
      imageTransform = { artifactId: id(image.artifactId), width, height, imageToScreen: transform as { scaleX: number; scaleY: number; offsetX: number; offsetY: number } };
    }
    const nativeExpiry = result.expiresAt === undefined ? Infinity : Date.parse(String(result.expiresAt));
    if (Number.isNaN(nativeExpiry) || nativeExpiry <= this.now()) return fail("device/stale-observation", "native observation expired");
    this.retireObservations(task.taskId);
    this.observations.set(observationId, { taskId: task.taskId, sourceId: task.sourceId, generation: task.generation, resourceId, expiresAt: Math.min(task.deadlineAt, this.now() + this.artifactTtl, nativeExpiry), ...(imageTransform ? { image: imageTransform } : {}) });
  }
  private registerNativeArtifacts(task: ControlTask, result: unknown): void {
    const image = result !== null && typeof result === "object" ? (result as Record<string, unknown>).image : undefined;
    if (!image || typeof image !== "object") return; const v = image as Record<string, unknown>;
    const artifactId = id(v.artifactId); const bytes = integer(v.bytes, -1, this.artifactMax); if (bytes < 0) return fail("device/too-large", "invalid native image bytes");
    this.pruneArtifacts(); if (this.artifacts.size >= this.artifactCount || [...this.artifacts.values()].reduce((n, a) => n + a.totalBytes, 0) + bytes > this.artifactMax) return fail("device/too-large", "image cache budget exceeded");
    this.artifacts.set(artifactId, { taskId: task.taskId, sourceId: task.sourceId, generation: task.generation, policyEpoch: task.policyEpoch, expiresAt: Math.min(task.deadlineAt, this.now() + this.artifactTtl), totalBytes: bytes, native: true, sealed: true, offset: bytes, chunks: new Map(), mediaType: typeof v.mediaType === "string" ? v.mediaType : "image/jpeg", ...(typeof v.sha256 === "string" ? { sha256: v.sha256 } : {}) });
  }
  private artifact(task: ControlTask, artifactId: string): Artifact { const a = this.artifacts.get(artifactId); if (!a || a.taskId !== task.taskId || a.sourceId !== task.sourceId || a.generation !== task.generation || a.policyEpoch !== task.policyEpoch || a.expiresAt <= this.now()) return fail("device/permission-expired", "artifact unavailable"); return a; }
  private pruneArtifacts(): void { for (const [key, a] of this.artifacts) if (a.expiresAt <= this.now()) this.artifacts.delete(key); }
  private async checkRelease(s: ControlSnapshot, task: ControlTask, op?: ControlOperationRecord, native = true): Promise<void> {
    this.sourceEnabled(s, task.sourceId); this.activeTask(s, task.taskId); this.assertLiveConnection(task);
    if (task.policyEpoch !== this.source(s, task.sourceId).policyEpoch) return fail("device/permission-revoked", "policy changed");
    if (op && op.generation !== task.generation) return fail("device/stale-observation", "old generation result");
    if (native) await this.options.native.checkContext?.(this.context(s, task));
    // A disconnect can occur while awaiting the native release gate.
    this.sourceEnabled(s, task.sourceId); this.activeTask(s, task.taskId); this.assertLiveConnection(task);
    if (task.policyEpoch !== this.source(s, task.sourceId).policyEpoch) return fail("device/permission-revoked", "policy changed during native release check");
  }
  /** Recheck after durable commit: revoke/stop may race storage or the asynchronous native gate. */
  private async guardReturnedContent(caller: TrustedControlCaller, taskId: string, native = true, expectedGeneration?: number): Promise<void> {
    const before = this.state; const { task } = this.lookup(caller, before, taskId);
    if (expectedGeneration !== undefined && task.generation !== expectedGeneration) return fail("device/permission-revoked", "content generation retired before return");
    const generation = task.generation, policyEpoch = task.policyEpoch, revision = before.settings.revision;
    await this.checkRelease(before, task, undefined, native);
    const current = this.state; const latest = this.lookup(caller, current, taskId).task;
    this.activeTask(current, taskId); this.sourceEnabled(current, latest.sourceId);
    if (latest.generation !== generation || latest.policyEpoch !== policyEpoch || current.settings.revision !== revision) return fail("device/permission-revoked", "policy changed before returning content");
  }
  private opKey(op: Pick<ControlOperationRecord, "taskId" | "operationId">): string { return op.taskId + "\0" + op.operationId; }
  private operationView(s: ControlSnapshot, task: ControlTask, op: ControlOperationRecord): Record<string, unknown> {
    const summary = { accepted: true, ...clone(op), ...this.taskSummary(task), contentAvailable: false }; delete (summary as Partial<ControlOperationRecord>).requestHash;
    if (!TERMINAL.has(task.state) && task.state !== "paused_user" && !this.pausingTasks.has(task.taskId) && task.generation === op.generation && !s.settings.paused && this.source(s, task.sourceId).enabled) {
      const result = this.results.get(this.opKey(op)); if (result !== undefined) return { ...summary, contentAvailable: true, result: clone(result) };
    }
    return summary;
  }
  private taskSummary(task: ControlTask): Record<string, unknown> { return { taskId: task.taskId, generation: task.generation, state: task.state, deadlineAt: task.deadlineAt, taskState: task.state, ...(task.reason ? { taskReason: task.reason } : {}) }; }
  private settleNotStarted(op: ControlOperationRecord, code: string, message?: string): void { op.phase = "settled"; op.effect = "not_started"; delete op.waiting; op.error = { code, ...(message ? { message } : {}), retryable: false }; }
  private clearTaskContent(taskId: string): void { for (const [key, observation] of this.observations) if (observation.taskId === taskId) this.observations.delete(key); for (const [key] of this.results) if (key.startsWith(taskId + "\0")) this.results.delete(key); for (const [key, a] of this.artifacts) if (a.taskId === taskId) this.artifacts.delete(key); }
  private async finish(s: ControlSnapshot, task: ControlTask, state: "failed" | "cancelled" | "expired" | "succeeded", reason: string): Promise<void> {
    if (TERMINAL.has(task.state)) return;
    await this.options.native.revokeTask(task.taskId); task.state = state; task.reason = reason; task.generation++;
    s.grants = s.grants.filter((g) => g.taskId !== task.taskId); s.continuations = s.continuations.filter((r) => r.taskId !== task.taskId);
    for (const r of s.requests) if (r.taskId === task.taskId && (r.state === "pending" || r.state === "superseded")) { r.state = state === "expired" ? "expired" : "cancelled"; r.reason = reason; }
    for (const op of s.operations) if (op.taskId === task.taskId && op.phase !== "settled") { if (op.phase === "dispatched") { op.phase = "settled"; op.effect = "unknown"; op.error = { code: "device/result-unknown", retryable: false }; } else this.settleNotStarted(op, "device/cancelled"); this.pending.delete(this.opKey(op)); }
    if (s.lease?.taskId === task.taskId) { delete s.lease; s.fence++; } this.clearTaskContent(task.taskId);
    this.audit(s, { sourceId: task.sourceId, taskId: task.taskId, action: "task", decision: reason });
  }
  private async sweep(s: ControlSnapshot): Promise<void> {
    const now = this.now(); this.pruneArtifacts();
    for (const task of s.tasks) if (!TERMINAL.has(task.state)) {
      const c = this.connections.get(task.connectionId)?.state;
      if (task.deadlineAt <= now) await this.finish(s, task, "expired", "deadline");
      else if (c && (!c.valid || c.authLeaseExpiresAt !== undefined && c.authLeaseExpiresAt <= now)) { c.valid = false; await this.finish(s, task, "failed", "connection_lost"); }
    }
    for (const request of s.requests) if (request.state === "pending" && request.deadlineAt <= now) { request.state = "expired"; const task = s.tasks.find((t) => t.taskId === request.taskId); if (task && !TERMINAL.has(task.state)) await this.finish(s, task, "expired", "authorization_deadline"); }
    if (s.lease && s.lease.expiresAt <= now) { const task = s.tasks.find((t) => t.taskId === s.lease!.taskId); if (task) await this.releaseLease(s, task); else { delete s.lease; s.fence++; } }
  }
  private audit(s: ControlSnapshot, input: Omit<ControlAuditEntry, "at">): void { s.audit.push({ at: this.now(), ...input }); s.audit = s.audit.slice(-500); }
  private change<T>(edit: (state: ControlSnapshot) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      if (this.poisoned || this.disposed) return fail("device/unavailable", "control service unavailable");
      const previous = this.state; const swept = clone(previous);
      await this.sweep(swept);
      const draft = clone(swept);
      let value: T;
      try { value = await edit(draft); }
      catch (error) {
        // Expiry/connection revocation must be committed even if the requested API now rejects.
        if (canonical(swept) !== canonical(previous)) await this.commit(previous, swept);
        throw error;
      }
      await this.commit(previous, draft); return value;
    });
    this.queue = next.then(() => undefined, () => undefined); return next;
  }
  private async commit(previous: ControlSnapshot, next: ControlSnapshot): Promise<void> {
    next.revision++;
    try { await this.options.storage.set(this.key, JSON.stringify(next)); }
    catch (error) { this.poisoned = true; for (const entry of this.connections.values()) entry.state.valid = false; for (const task of previous.tasks) if (!TERMINAL.has(task.state)) await this.options.native.revokeTask(task.taskId).catch(() => undefined); throw error; }
    this.state = next; this.publish(previous, next); this.armTimer();
  }
  private publish(previous: ControlSnapshot, next: ControlSnapshot): void {
    const events: ControlEvent[] = [];
    const emit = (task: ControlTask, event: Omit<ControlEvent, "taskId" | "sourceId" | "connectionId" | "generation" | "seq">) => { const seq = (this.sequences.get(task.taskId) ?? 0) + 1; this.sequences.set(task.taskId, seq); events.push({ taskId: task.taskId, sourceId: task.sourceId, connectionId: task.connectionId, generation: task.generation, seq, ...event }); };
    for (const task of next.tasks) {
      const before = previous.tasks.find((v) => v.taskId === task.taskId);
      if (!before || before.state !== task.state || before.generation !== task.generation) emit(task, { kind: "task", state: task.state });
    }
    for (const request of next.requests) {
      const before = previous.requests.find((v) => v.requestId === request.requestId); const task = next.tasks.find((v) => v.taskId === request.taskId)!;
      if (!before || before.state !== request.state || before.selectionRevision !== request.selectionRevision) {
        const receipt = next.continuations.find((r) => r.taskId === task.taskId && r.consumedGeneration === undefined);
        emit(task, { kind: "permission", state: request.state, requestId: request.requestId, ...(request.decisionId ? { decisionId: request.decisionId } : {}), ...(receipt && !TERMINAL.has(task.state) ? { continuation: clone(receipt) } : {}) });
      }
    }
    for (const receipt of next.continuations) if (receipt.reason === "user_resume" && receipt.consumedGeneration === undefined && !previous.continuations.some((r) => r.continuationId === receipt.continuationId)) {
      const task = next.tasks.find((t) => t.taskId === receipt.taskId)!;
      // Reuse the existing permission continuation envelope without creating an authorization card.
      emit(task, { kind: "permission", state: "waiting_continuation", requestId: receipt.decisionId, decisionId: receipt.decisionId, reason: "user_resume", continuation: clone(receipt) });
    }
    for (const op of next.operations) {
      const before = previous.operations.find((v) => v.taskId === op.taskId && v.operationId === op.operationId); const task = next.tasks.find((v) => v.taskId === op.taskId)!;
      if ((!before || before.phase !== op.phase || before.effect !== op.effect) && !TERMINAL.has(task.state)) emit(task, { kind: "operation", state: op.phase, operationId: op.operationId, operation: operationSummary(op) });
    }
    for (const event of events) for (const listener of this.listeners) { try { listener(clone(event)); } catch { /* UI/transport failures cannot roll back committed policy. */ } }
  }
  private armTimer(): void {
    if (this.timer) clearTimeout(this.timer); if (this.disposed || this.poisoned) return;
    const times = this.state.tasks.filter((t) => !TERMINAL.has(t.state)).map((t) => t.deadlineAt);
    times.push(...this.state.requests.filter((r) => r.state === "pending").map((r) => r.deadlineAt));
    for (const entry of this.connections.values()) if (entry.state.valid && entry.state.authLeaseExpiresAt !== undefined) times.push(entry.state.authLeaseExpiresAt);
    if (this.state.lease) times.push(this.state.lease.expiresAt);
    if (!times.length) return; const wait = Math.max(1, Math.min(2_147_483_647, Math.min(...times) - this.now()));
    this.timer = setTimeout(() => { this.change(() => undefined).catch(() => undefined); }, wait);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }
}
export async function createControlService(options: ControlServiceOptions): Promise<ControlService> { return new ControlService(options).initialize(); }
export function encodeBase64(bytes: Uint8Array): string {
  let out = ""; for (let i = 0; i < bytes.length; i += 3) { const a = bytes[i]!; const b = bytes[i + 1]; const c = bytes[i + 2]; out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? "=" : B64[c & 63]!); } return out;
}
export function decodeBase64(value: string, maxBytes: number): Uint8Array {
  if (typeof value !== "string" || value.length > Math.ceil(maxBytes / 3) * 4 || value.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return fail("protocol/args-invalid", "invalid base64");
  const bytes = new Uint8Array(value.length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0)); if (bytes.length > maxBytes) return fail("device/too-large", "chunk too large");
  let offset = 0; for (let i = 0; i < value.length; i += 4) { const n = B64.indexOf(value[i]!) << 18 | B64.indexOf(value[i + 1]!) << 12 | Math.max(0, B64.indexOf(value[i + 2]!)) << 6 | Math.max(0, B64.indexOf(value[i + 3]!)); if (offset < bytes.length) bytes[offset++] = n >> 16 & 255; if (offset < bytes.length) bytes[offset++] = n >> 8 & 255; if (offset < bytes.length) bytes[offset++] = n & 255; }
  if (encodeBase64(bytes) !== value) return fail("protocol/args-invalid", "noncanonical base64"); return bytes;
}
