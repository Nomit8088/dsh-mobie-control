import { randomUUID } from "node:crypto";
import {
  BridgeError, CAP_DEVICE_CONTROL_V2, DEVICE_CONTROL_LIMITS, assertDeviceControlFrameBudget,
  makeDeviceControlRequest, parseDeviceControlEvent, projectDeviceControlTask, validateDeviceControlContinuation,
  validateDeviceControlLedger, validateDeviceControlOperation, validateDeviceControlValue,
  type ClientResFrame, type DeviceControlEventFrame, type DeviceControlMethod,
  type DeviceControlMethodArgsMap, type DeviceControlMethodValueMap, type DeviceControlOperationValue,
  type DeviceControlTaskValue, type DeviceControlContinuation,
} from "@dsh-mobile/protocol";
import { assertSupportedSchemaLike, rawParams, type DeviceConnectionInfo, type ToolDefinitionLike, type ToolRunContextLike, type ToolRuntimeLike } from "./device-tools.ts";
import { DeviceTaskOwners, type HostAgent, type HostMessage, type OwnerState } from "./device-task-owners.ts";
import { assertDeviceImageRoute, receiveDeviceImage, type DeviceImageStore, type ModelInfoResolver } from "./device-images.ts";

interface RpcPending {
  connectionId: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  cleanup(): void;
}
export interface DeviceControlChannelOptions {
  tools: ToolRuntimeLike;
  hostBootId: string;
  authorize(connection: DeviceConnectionInfo): { ok: true } | { ok: false; code: string };
  getService(name: string): unknown;
  on(event: string, handler: (...args: any[]) => unknown): unknown;
  now?: () => number;
  log?(message: string): void;
}
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "expired"]);
const WAITING = new Set(["waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user"]);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new BridgeError("protocol/args-invalid", "Expected an object");
  return value as Record<string, unknown>;
}
function string(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 128) throw new BridgeError("protocol/args-invalid", key + " must be a bounded non-empty string");
  return value;
}
function taskValue(value: unknown): DeviceControlTaskValue {
  const row = object(value);
  string(row.taskId, "taskId");
  if (!Number.isSafeInteger(row.generation) || (row.generation as number) < 0 || typeof row.state !== "string" ||
      !["created", "ready", "running", ...WAITING, ...TERMINAL].includes(row.state) || typeof row.deadlineAt !== "string" || !Number.isFinite(Date.parse(row.deadlineAt))) {
    throw new BridgeError("protocol/args-invalid", "Invalid phone task response");
  }
  if (row.continuation !== undefined) validateDeviceControlContinuation(row.continuation);
  return row as unknown as DeviceControlTaskValue;
}
function summary(value: DeviceControlTaskValue): Record<string, unknown> { return projectDeviceControlTask(value); }

/**
 * SDK adapter: ordinary sessions see one discovery tool. The remaining tools are
 * registered on the actual agent context only after an explicit device binding.
 * No SDK runId, session==task inference, global registration toggling, or user-message synthesis.
 */
export class DeviceControlChannel {
  readonly owners: DeviceTaskOwners;
  readonly available: boolean;
  private readonly now: () => number;
  private readonly connections = new Map<string, DeviceConnectionInfo>();
  private readonly pending = new Map<string, RpcPending>();
  private readonly disposers: Array<() => void> = [];
  private readonly scoped = new Map<HostAgent, Array<() => void>>();
  private readonly sequences = new Map<string, number>();
  private readonly decisions = new Set<string>();
  private readonly continuations = new Map<string, Promise<void>>();
  private readonly operationIds = new Map<string, { operationId: string; generation: number }>();
  private readonly suspended = new WeakSet<OwnerState>();
  private readonly operations = new Map<OwnerState, Set<string>>();
  private readonly requests = new Map<OwnerState, Set<string>>();
  private readonly notices = new Set<OwnerState>();
  private readonly imageTransforms = new Map<OwnerState, Map<string, { artifactId: string; generation: number; width: number; height: number; scaleX: number; scaleY: number }>>();
  private readonly polling = new Set<OwnerState>();
  private readonly signals = new WeakSet<AbortSignal>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  private readonly options: DeviceControlChannelOptions;

  constructor(options: DeviceControlChannelOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.owners = new DeviceTaskOwners(options.hostBootId, (state, reason) => {
      for (const dispose of this.scoped.get(state.agent) ?? []) dispose();
      this.scoped.delete(state.agent);
      this.operations.delete(state); this.requests.delete(state); this.notices.delete(state); this.imageTransforms.delete(state);
      for (const key of this.operationIds.keys()) if (key.startsWith(state.owner.ownerId + ":")) this.operationIds.delete(key);
      for (const key of this.decisions) if (key.startsWith(state.owner.ownerId + ":")) this.decisions.delete(key);
      const task = state.task;
      if (task) {
        this.sequences.delete(task.taskId);
        const connection = this.connections.get(task.connectionId);
        if (connection) void this.rpc(connection, "device/control/close", { taskId: task.taskId, reason }).catch(() => {});
      }
    }, this.now);
    // Capability absence is explicit. A mere tools.register() is not enough.
    this.available = typeof options.on === "function" && typeof options.hostBootId === "string" && options.hostBootId.length > 0;
    this.register(options.tools, "device_control_discover", "Discover paired phones. Pass an explicit deviceId to open a phone task for the current user goal; this does not grant phone permissions.", rawParams({
      deviceId: { schema: { type: "string", description: "Exact phone deviceId to bind; omit to discover phones" } },
      description: { schema: { type: "string", description: "Short description of the current user goal" } },
      ledgerTaskId: { schema: { type: "string", description: "Old taskId for read-only terminal reconciliation; never resumes it" } },
      operationId: { schema: { type: "string", description: "Old operationId to reconcile; requires ledgerTaskId" } },
    }), async (args, exec) => this.discover(args, exec), this.disposers);
    if (!this.available) return;
    this.listen("agent/inbox/inserted", ({ agent, message }: { agent: HostAgent; message: HostMessage }) => this.owners.onInput(agent, message));
    this.listen("agent/pre-step", async (payload: { agent: HostAgent; messages: HostMessage[]; signal: AbortSignal }, next: () => Promise<{ kind: string; messages?: HostMessage[] }>) => {
      const decision = await next();
      if (decision.kind !== "enter" || payload.signal.aborted) return decision;
      const original = decision.messages ?? payload.messages;
      const messages = this.owners.filterMessages(payload.agent, original);
      if (original.length && !messages.length) return { kind: "reject" };
      const state = this.owners.admit(payload.agent, messages);
      if (state && messages.some((message) => message.source.kind === "dsh-mobile-control")) { this.notices.delete(state); this.updatePending(state); }
      if (state && !this.signals.has(payload.signal)) {
        this.signals.add(payload.signal);
        payload.signal.addEventListener("abort", () => { if (this.owners.current(payload.agent) === state) this.owners.end(payload.agent, "cancelled"); }, { once: true });
      }
      return { ...decision, messages };
    });
    this.listen("agent/turn-stopping", ({ agent, signal }: { agent: HostAgent; signal: AbortSignal }) => {
      if (signal.aborted) this.owners.end(agent, "cancelled"); else this.owners.turnStopping(agent);
    });
    this.listen("agent/disposed", ({ agent }: { agent: HostAgent }) => this.owners.end(agent, "agent_disposed"));
    this.listen("agent/error", ({ agent }: { agent: HostAgent }) => {
      if (!this.owners.current(agent)?.task?.pending) this.owners.end(agent, "agent_error");
    });
    this.timer = setInterval(() => { this.owners.expire(); for (const state of this.owners.all()) if (state.task?.pending) void this.reconcile(state); }, 5_000);
    this.timer.unref?.();
  }

  private listen(event: string, handler: (...args: any[]) => unknown): void {
    const dispose = this.options.on(event, handler);
    if (typeof dispose === "function") this.disposers.push(dispose as () => void);
  }
  private register(tools: ToolRuntimeLike, name: string, description: string, parameters: Record<string, unknown>, execute: ToolDefinitionLike["execute"], disposers: Array<() => void>): void {
    assertSupportedSchemaLike(parameters);
    disposers.push(tools.register({ name, description, parameters, output: {
      schema: { type: "object", properties: {}, additionalProperties: true },
      render: (_args, value) => {
        const result = object(value);
        const { attachment, ...text } = result;
        return [{ type: "text", text: JSON.stringify(text) }, ...(attachment === undefined ? [] : [{ type: "image" as const, attachment }])];
      },
    }, timeoutMs: 30_000, execute }));
  }

  /** Call only for a mutually negotiated, authenticated connection generation. */
  connect(connection: DeviceConnectionInfo): void {
    if (!this.available || !connection.capabilities?.includes(CAP_DEVICE_CONTROL_V2)) return;
    if (!connection.deviceId || !connection.bindingId || connection.generation === undefined) return;
    for (const old of [...this.connections.values()]) if (old.bindingId === connection.bindingId && old.id !== connection.id) this.disconnect(old.id);
    this.connections.set(connection.id, connection);
  }
  disconnect(connectionId: string): void {
    // Remove first: termination cannot emit an old close into a new connection.
    this.connections.delete(connectionId);
    this.owners.disconnect(connectionId);
    for (const [id, call] of [...this.pending]) if (call.connectionId === connectionId) {
      this.pending.delete(id); call.cleanup(); call.reject(new BridgeError("device/offline", "Connection ended; dispatched effects must be checked in the operation ledger"));
    }
  }
  private connection(deviceId: string): DeviceConnectionInfo {
    const matches = [...this.connections.values()].filter((connection) => connection.deviceId === deviceId);
    if (matches.length !== 1) throw new BridgeError(matches.length ? "device/conflict" : "device/offline", "An exact, unambiguous negotiated phone connection is required");
    this.assertConnection(matches[0]!);
    return matches[0]!;
  }
  private assertConnection(connection: DeviceConnectionInfo): void {
    if (this.disposed || this.connections.get(connection.id) !== connection) throw new BridgeError("device/offline");
    const decision = this.options.authorize(connection);
    if (!decision.ok) { this.disconnect(connection.id); throw new BridgeError(decision.code); }
    if (connection.authLeaseExpiresAt !== undefined && connection.authLeaseExpiresAt <= this.now()) { this.disconnect(connection.id); throw new BridgeError("auth/lease-expired"); }
  }
  private assertOwner(state: OwnerState): DeviceConnectionInfo {
    if (!this.owners.isCurrent(state)) throw new BridgeError("device/continuation-invalid");
    if (!state.task) throw new BridgeError("device/not-ready", "Open a task on an explicit phone first");
    const connection = this.connections.get(state.task.connectionId);
    if (!connection) throw new BridgeError("device/offline");
    this.assertConnection(connection);
    return connection;
  }

  private taskGuard(state: OwnerState, active = false): () => void {
    this.assertOwner(state);
    const task = state.task!, generation = task.generation;
    const current = (): void => {
      this.assertOwner(state);
      if (state.task !== task || task.generation !== generation || (active && this.suspended.has(state))) {
        throw new BridgeError("device/permission-revoked", "The phone task was paused or its generation changed; query status and use a fresh observation");
      }
    };
    current();
    return current;
  }

  private invalidateTaskContent(state: OwnerState): void {
    this.operations.delete(state); this.requests.delete(state); this.imageTransforms.delete(state); this.notices.delete(state);
    this.owners.clearDeliveries(state);
  }

  private async discover(args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown> {
    if (args.deviceId === undefined) return { available: this.available, devices: [...this.connections.values()].map((connection) => ({ deviceId: connection.deviceId })), trustedOwner: !!(exec.agent && this.owners.current(exec.agent)?.valid), requirement: "Choose an explicit deviceId; an admitted user goal and the real DSH agent scope are required" };
    if (!this.available) throw new BridgeError("device/owner-unavailable", "The Host SDK lacks trusted lifecycle hooks; device control is gated off");
    const state = this.owners.require(exec.agent);
    const deviceId = string(args.deviceId, "deviceId");
    if (args.ledgerTaskId !== undefined) {
      const connection = this.connection(deviceId), taskId = string(args.ledgerTaskId, "ledgerTaskId");
      const value = args.operationId === undefined
        ? await this.rpc(connection, "device/control/status", { taskId }, exec.signal)
        : await this.rpc(connection, "device/control/operation/get", { taskId, operationId: string(args.operationId, "operationId") }, exec.signal);
      this.owners.require(exec.agent);
      return validateDeviceControlLedger(value);
    }
    if (state.task) {
      this.assertOwner(state);
      if (state.task.deviceId !== deviceId) throw new BridgeError("device/conflict", "The current user goal is already bound to another phone");
      return { taskId: state.task.taskId, generation: state.task.generation, state: state.task.state, deviceId };
    }
    const connection = this.connection(deviceId);
    const candidate = state.agent.ctx.get("tools") as ToolRuntimeLike | undefined;
    if (!candidate || candidate === this.options.tools || typeof candidate.register !== "function") throw new BridgeError("device/owner-unavailable", "The actual agent-scoped tools service is unavailable; control integration is gated off");
    const value = taskValue(await this.rpc(connection, "device/control/open", { deviceId, owner: state.owner, ...(typeof args.description === "string" ? { description: args.description } : {}) }, exec.signal));
    if (!this.owners.isCurrent(state)) { void this.rpc(connection, "device/control/close", { taskId: value.taskId, reason: "owner_superseded" }).catch(() => {}); throw new BridgeError("device/cancelled"); }
    state.task = { taskId: value.taskId, generation: value.generation, state: value.state, deviceId, connectionId: connection.id, deadlineAt: Date.parse(value.deadlineAt), pending: WAITING.has(value.state) };
    if (value.state === "paused_user") this.suspended.add(state);
    this.registerScoped(state, candidate);
    return { ...summary(value), deviceId };
  }

  private registerScoped(state: OwnerState, tools: ToolRuntimeLike): void {
    if (this.scoped.has(state.agent)) return;
    const disposers: Array<() => void> = [];
    this.scoped.set(state.agent, disposers);
    const guarded = (run: (args: Record<string, unknown>, exec: ToolRunContextLike) => Promise<unknown>): ToolDefinitionLike["execute"] => async (args, exec) => {
      if (exec.agent !== state.agent || this.owners.require(exec.agent) !== state) throw new BridgeError("device/owner-unavailable");
      this.assertOwner(state);
      if (exec.signal.aborted) throw new BridgeError("device/cancelled");
      return run(args, exec);
    };
    this.register(tools, "device_request_access", "Request task-only phone authorization for an exact resource or a display-only app/file intent. Hints confer no access. Phone approval resumes only this user goal.", rawParams({
      requestKey: { schema: { type: "string" }, required: true }, target: { schema: {}, required: true },
      actions: { schema: { type: "array", items: { type: "string" } }, required: true }, purpose: { schema: { type: "string" } },
    }), guarded(async (args, exec) => {
      const current = this.taskGuard(state, true), task = state.task!;
      const value = await this.rpc(this.assertOwner(state), "device/control/permission/request", { taskId: task.taskId, taskGeneration: task.generation, requestKey: string(args.requestKey, "requestKey"), target: args.target as DeviceControlMethodArgsMap["device/control/permission/request"]["target"], actions: args.actions as DeviceControlMethodArgsMap["device/control/permission/request"]["actions"], ...(typeof args.purpose === "string" ? { purpose: args.purpose } : {}) }, exec.signal);
      current();
      const requests = this.requests.get(state) ?? new Set<string>();
      this.requests.set(state, requests);
      if (value.state === "pending") requests.add(value.requestId); else requests.delete(value.requestId);
      this.updatePending(state);
      return value;
    }), disposers);
    this.register(tools, "device_control_execute", "Execute a phone operation within the current task. ui.observe requires a resourceId; UI actions require a fresh observationId. file operations require real resourceIds, modify/delete/move/rename require expectedVersion. Missing grants become pending. Accepted/click dispatched does not prove the business goal succeeded. Never blindly replay unknown effects.", rawParams({
      operation: { schema: { type: "string", enum: ["ui.observe", "ui.tap", "ui.longPress", "ui.scroll", "ui.setText", "ui.openApp", "ui.back", "file.list", "file.search", "file.read", "file.create", "file.modify", "file.rename", "file.move", "file.delete", "media.recent", "calendar.upcoming"] }, required: true },
      input: { schema: {}, required: true },
    }), guarded(async (args, exec) => this.execute(state, args, exec)), disposers);
    this.register(tools, "device_control_status", "Get the current phone task or one operation; no continuation credentials are exposed.", rawParams({ operationId: { schema: { type: "string" } } }), guarded(async (args, exec) => {
      const current = this.taskGuard(state), connection = this.assertOwner(state), task = state.task!;
      if (args.operationId !== undefined) {
        const value = await this.rpc(connection, "device/control/operation/get", { taskId: task.taskId, operationId: string(args.operationId, "operationId") }, exec.signal);
        current();
        return this.releaseOperation(state, value, exec);
      }
      const seq = this.sequences.get(task.taskId);
      const value = await this.rpc(connection, "device/control/status", { taskId: task.taskId, owner: state.owner }, exec.signal);
      current();
      if (this.sequences.get(task.taskId) !== seq) throw new BridgeError("device/continuation-invalid", "Task status changed while the request was in flight");
      if ("contentAvailable" in value) return validateDeviceControlLedger(value);
      this.updateTask(state, taskValue(value));
      return summary(value);
    }), disposers);
    this.register(tools, "device_control_close", "Finish or cancel this phone task and revoke all of its temporary authorizations.", rawParams({ reason: { schema: { type: "string" } } }), guarded(async (args) => {
      const taskId = state.task!.taskId;
      this.owners.end(state.agent, typeof args.reason === "string" ? args.reason : "user_finished");
      return { taskId, closed: true };
    }), disposers);
    this.register(tools, "device_control_upload", "Buffer bounded file content for this phone task. This uploads no target file and grants no write access; use the returned artifactId in a separately authorized file operation.", rawParams({ data: { schema: { type: "string", description: "Canonical standard base64, bounded by negotiated artifact budget" }, required: true }, mediaType: { schema: { type: "string" }, required: true } }), guarded(async (args, exec) => {
      const current = this.taskGuard(state, true);
      const data = typeof args.data === "string" ? args.data : "";
      if (!data.length || data.length > 4 * Math.ceil(DEVICE_CONTROL_LIMITS.artifactMaxBytes / 3)) throw new BridgeError("device/too-large");
      const bytes = Buffer.from(data, "base64");
      if (bytes.toString("base64") !== data) throw new BridgeError("protocol/args-invalid", "Expected canonical base64");
      try {
        const { createHash } = await import("node:crypto");
        current();
        const context = { taskId: state.task!.taskId, taskGeneration: state.task!.generation };
        const begin = await this.rpc(this.assertOwner(state), "device/control/artifact/begin", { ...context, mediaType: string(args.mediaType, "mediaType"), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }, exec.signal);
        if (!Number.isSafeInteger(begin.chunkBytes) || begin.chunkBytes <= 0 || begin.chunkBytes > DEVICE_CONTROL_LIMITS.artifactChunkBytes) throw new BridgeError("protocol/args-invalid", "Invalid chunk budget");
        for (let offset = 0; offset < bytes.length; offset += begin.chunkBytes) {
          current();
          await this.rpc(this.assertOwner(state), "device/control/artifact/chunk", { ...context, uploadId: begin.uploadId, offset, data: bytes.subarray(offset, offset + begin.chunkBytes).toString("base64") }, exec.signal);
        }
        current();
        const value = await this.rpc(this.assertOwner(state), "device/control/artifact/seal", { ...context, uploadId: begin.uploadId }, exec.signal);
        current(); return value;
      } finally { bytes.fill(0); }
    }), disposers);
  }

  private async execute(state: OwnerState, args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown> {
    const current = this.taskGuard(state, true);
    const operation = args.operation as DeviceControlMethodArgsMap["device/control/execute"]["operation"];
    const input = { ...validateDeviceControlOperation(operation, args.input) };
    if (input.point !== undefined) {
      const point = object(input.point);
      const transform = this.imageTransforms.get(state)?.get(String(input.observationId));
      if (!transform || transform.generation !== state.task!.generation || point.transformId !== transform.artifactId ||
          (point.x as number) >= transform.width || (point.y as number) >= transform.height) throw new BridgeError("device/stale-observation", "Coordinates require the current verified Host image transform");
      input.point = { ...point, x: (point.x as number) * transform.scaleX, y: (point.y as number) * transform.scaleY };
    }
    if (operation === "ui.observe" && input.image !== false) {
      const store = this.options.getService("attachments") as DeviceImageStore | undefined;
      if (!store?.saveImage || !store.imageLimits) throw new BridgeError("device/model-unsupported", "The Host image attachment service is unavailable");
      await assertDeviceImageRoute(state.agent, this.options.getService("llm") as ModelInfoResolver | undefined, exec.signal);
    }
    current();
    const task = state.task!, generation = task.generation;
    const key = state.owner.ownerId + ":" + (exec.callId ?? randomUUID());
    const previous = this.operationIds.get(key);
    if (previous && previous.generation !== generation) throw new BridgeError("device/permission-revoked", "An old tool call cannot be replayed in a new task generation");
    const operationId = previous?.operationId ?? "operation:" + randomUUID();
    this.operationIds.set(key, { operationId, generation });
    const operations = this.operations.get(state) ?? new Set<string>();
    this.operations.set(state, operations); operations.add(operationId); this.updatePending(state);
    try {
      const value = await this.rpc(this.assertOwner(state), "device/control/execute", { taskId: task.taskId, taskGeneration: task.generation, operationId, operation, input }, exec.signal);
      current();
      return this.releaseOperation(state, value, exec);
    } catch (error) {
      if (error instanceof BridgeError && ["device/timeout", "device/cancelled", "device/offline"].includes(error.code)) {
        return { taskId: task.taskId, operationId, accepted: true, phase: "dispatched", effect: "unknown", verification: "not_checked",
          error: { code: "device/result-unknown", message: "Phone acknowledgement was lost. Query this operationId before deciding what to do; do not automatically replay it.", retryable: false } };
      }
      operations.delete(operationId); this.updatePending(state);
      throw error;
    }
  }
  private async releaseOperation(state: OwnerState, value: DeviceControlOperationValue | DeviceControlMethodValueMap["device/control/operation/get"], exec: ToolRunContextLike): Promise<unknown> {
    this.assertOwner(state);
    if ("contentAvailable" in value) return validateDeviceControlLedger(value);
    if (value.taskId !== state.task!.taskId || !["accepted", "waiting", "ready", "dispatched", "settled"].includes(value.phase)) throw new BridgeError("protocol/args-invalid", "Invalid operation response");
    const operations = this.operations.get(state) ?? new Set<string>();
    this.operations.set(state, operations);
    if (value.phase === "settled") operations.delete(value.operationId); else operations.add(value.operationId);
    if (value.waiting?.requestId) {
      const requests = this.requests.get(state) ?? new Set<string>(); this.requests.set(state, requests); requests.add(value.waiting.requestId);
    }
    this.updatePending(state);
    const result = value.result;
    if (!result?.image) return value;
    const valid = this.taskGuard(state, true), generation = state.task!.generation;
    const current = (): void => { valid(); if (exec.signal.aborted) throw new BridgeError("device/permission-revoked"); };
    const store = this.options.getService("attachments") as DeviceImageStore | undefined;
    if (!store) throw new BridgeError("device/model-unsupported");
    await assertDeviceImageRoute(state.agent, this.options.getService("llm") as ModelInfoResolver | undefined, exec.signal);
    current();
    const image = await receiveDeviceImage(result.image as Parameters<typeof receiveDeviceImage>[0], store, (offset, maxBytes) => this.rpc(this.assertOwner(state), "device/control/artifact/read", { taskId: state.task!.taskId, taskGeneration: generation, artifactId: object(result.image).artifactId as string, offset, maxBytes }, exec.signal), current);
    current();
    const originalImage = object(result.image);
    const transforms = this.imageTransforms.get(state) ?? new Map(); this.imageTransforms.set(state, transforms);
    transforms.clear();
    transforms.set(string(result.observationId, "observationId"), { artifactId: originalImage.artifactId as string, generation,
      width: image.attachment.width, height: image.attachment.height,
      scaleX: (originalImage.width as number) / image.attachment.width, scaleY: (originalImage.height as number) / image.attachment.height });
    return { ...value, result: { ...result, image: { ...object(result.image), width: image.attachment.width, height: image.attachment.height, imageToScreen: image.imageToScreen } }, attachment: image.attachment };
  }
  private updateTask(state: OwnerState, value: DeviceControlTaskValue): void {
    if (value.taskId !== state.task?.taskId || value.generation < state.task.generation) throw new BridgeError("device/continuation-invalid");
    if (value.generation !== state.task.generation) this.invalidateTaskContent(state);
    if (value.state === "paused_user" || (value.state === "waiting_continuation" && value.reason === "user_resume")) {
      this.suspended.add(state); this.invalidateTaskContent(state);
    }
    // Status can reconcile metadata, but only a consumed trusted receipt releases a phone pause.
    if (this.suspended.has(state) && !["paused_user", "waiting_continuation", ...TERMINAL].includes(value.state)) throw new BridgeError("device/continuation-invalid");
    state.task.generation = value.generation; state.task.state = value.state; state.task.deadlineAt = Date.parse(value.deadlineAt);
    if (value.requests) {
      this.requests.set(state, new Set(value.requests.filter((request) => request.state === "pending").map((request) => request.requestId)));
    }
    this.updatePending(state);
  }
  private updatePending(state: OwnerState): void {
    if (!state.task) return;
    state.task.pending = WAITING.has(state.task.state) || state.task.state === "running" ||
      (this.operations.get(state)?.size ?? 0) > 0 || (this.requests.get(state)?.size ?? 0) > 0 || this.notices.has(state);
  }
  private wake(state: OwnerState, text: string): void {
    if (this.suspended.has(state)) return;
    this.notices.add(state); this.updatePending(state);
    if (!this.owners.wake(state, text)) { this.notices.delete(state); this.updatePending(state); }
  }

  onClientRes(frame: ClientResFrame, connectionId: string): void {
    const call = this.pending.get(frame.id);
    if (!call || call.connectionId !== connectionId) return;
    this.pending.delete(frame.id); call.cleanup();
    if (!frame.ok) call.reject(new BridgeError(frame.error.code, frame.error.message));
    else call.resolve(frame.value);
  }
  async onEvent(input: DeviceControlEventFrame, connectionId: string): Promise<void> {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    this.assertConnection(connection);
    const frame = parseDeviceControlEvent(input, connection.capabilities ?? []);
    const state = this.owners.all().find((state) => state.task?.taskId === frame.taskId && state.task.connectionId === connectionId);
    if (!state || !this.owners.isCurrent(state) || frame.generation < state.task!.generation) return;
    const seq = this.sequences.get(frame.taskId) ?? -1;
    if (frame.seq <= seq) return;
    const pause = frame.event.type === "task" && frame.event.state === "paused_user";
    if (frame.generation !== state.task!.generation && !pause) {
      // Unsolicited generation changes cannot release a pause or authorize actions.
      await this.reconcile(state); return;
    }
    this.sequences.set(frame.taskId, frame.seq);
    if (pause) {
      this.invalidateTaskContent(state); this.suspended.add(state);
      state.task!.generation = frame.generation; state.task!.state = "paused_user";
      this.updatePending(state);
      await this.reconcile(state); return;
    }
    if (frame.event.type === "policy") { this.owners.end(state.agent, "policy_changed"); return; }
    if (seq >= 0 && frame.seq !== seq + 1) { await this.reconcile(state); return; }
    if (frame.event.type === "permission" && frame.event.requestId) this.requests.get(state)?.delete(frame.event.requestId);
    if (frame.event.continuation) {
      if (!this.suspended.has(state) || frame.event.reason === "user_resume") await this.continue(state, frame.event.continuation);
      return;
    }
    if (frame.event.state) {
      if (this.suspended.has(state) && !["paused_user", "waiting_continuation", ...TERMINAL].includes(frame.event.state)) return;
      state.task!.state = frame.event.state;
      this.updatePending(state);
      if (TERMINAL.has(frame.event.state)) { this.owners.end(state.agent, frame.event.reason ?? frame.event.state); return; }
    }
    if (frame.event.operation?.phase === "settled") {
      this.operations.get(state)?.delete(frame.event.operation.operationId);
      this.wake(state, "手机操作已结算，请先通过 device_control_status 核验 operationId=" + frame.event.operation.operationId + "，再判断业务结果。" );
    }
    this.updatePending(state);
  }
  private async reconcile(state: OwnerState): Promise<void> {
    if (this.polling.has(state) || !this.owners.isCurrent(state) || !state.task) return;
    this.polling.add(state);
    const taskId = state.task.taskId, generation = state.task.generation, seq = this.sequences.get(taskId);
    try {
      const value = await this.rpc(this.assertOwner(state), "device/control/status", { taskId, owner: state.owner });
      if (!this.owners.isCurrent(state) || state.task?.taskId !== taskId || state.task.generation !== generation || this.sequences.get(taskId) !== seq) return;
      if ("contentAvailable" in value) { validateDeviceControlLedger(value); this.owners.end(state.agent, value.taskState); return; }
      const task = taskValue(value);
      this.updateTask(state, task);
      if (TERMINAL.has(task.state)) { this.owners.end(state.agent, task.reason ?? task.state); return; }
      if (task.continuation) await this.continue(state, task.continuation);
    } catch (error) { this.options.log?.("device task reconciliation failed: " + (error instanceof Error ? error.message : String(error))); }
    finally { this.polling.delete(state); }
  }
  private async continue(state: OwnerState, raw: DeviceControlContinuation): Promise<void> {
    const receipt = validateDeviceControlContinuation(raw), task = state.task;
    if (!task || !this.owners.isCurrent(state) || receipt.taskId !== task.taskId || receipt.ownerId !== state.owner.ownerId || receipt.ownerEpoch !== state.owner.ownerEpoch || receipt.expectedGeneration !== task.generation || Date.parse(receipt.expiresAt) <= this.now()) return;
    const key = state.owner.ownerId + ":" + receipt.continuationId;
    if (this.decisions.has(key)) return;
    const running = this.continuations.get(key);
    if (running) return running;
    const work = (async () => {
      const connection = this.assertOwner(state);
      const value = taskValue(await this.rpc(connection, "device/control/continue", { taskId: task.taskId, owner: state.owner, expectedGeneration: receipt.expectedGeneration, continuationId: receipt.continuationId, decisionId: receipt.decisionId }));
      if (!this.owners.isCurrent(state) || state.task !== task || task.generation !== receipt.expectedGeneration || this.connections.get(connection.id) !== connection) return;
      if (value.taskId !== task.taskId || value.generation !== receipt.expectedGeneration + 1 || value.state !== "ready") throw new BridgeError("device/continuation-invalid");
      const resumed = this.suspended.delete(state);
      this.updateTask(state, value); this.decisions.add(key);
      // No old operation is replayed. The model must re-observe and create new actions.
      this.wake(state, (resumed ? "手机用户已恢复当前任务。" : "手机已完成当前任务的权限决定。") + "任务 generation=" + value.generation + "。这不是新的用户授权；重新核验实际资源并重新观察界面，禁止重放旧观察动作。请通过 device_control_status 查询实际决定与资源。");
    })();
    this.continuations.set(key, work);
    try { await work; } finally { this.continuations.delete(key); }
  }

  private rpc<M extends DeviceControlMethod>(connection: DeviceConnectionInfo, method: M, args: DeviceControlMethodArgsMap[M], signal?: AbortSignal): Promise<DeviceControlMethodValueMap[M]> {
    this.assertConnection(connection);
    if (signal?.aborted) return Promise.reject(new BridgeError("device/cancelled"));
    const id = "control:" + randomUUID();
    const frame = makeDeviceControlRequest(id, method, args, connection.capabilities ?? []);
    assertDeviceControlFrameBudget(frame);
    return new Promise((resolve, reject) => {
      const abort = (): void => finish(new BridgeError("device/cancelled"));
      const finish = (error: Error): void => { const call = this.pending.get(id); if (!call) return; this.pending.delete(id); call.cleanup(); reject(error); };
      const timer = setTimeout(() => finish(new BridgeError("device/timeout", "Phone RPC timed out; query operation status before retrying an effect")), Math.min(10_000, connection.authLeaseExpiresAt === undefined ? 10_000 : Math.max(1, connection.authLeaseExpiresAt - this.now())));
      const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      this.pending.set(id, { connectionId: connection.id, resolve: (value) => {
        try {
          this.assertConnection(connection);
          const result = validateDeviceControlValue(method, value);
          if ("taskId" in args && "taskId" in result && args.taskId !== result.taskId) throw new BridgeError("device/conflict", "Response task identity changed");
          resolve(result);
        } catch (error) { reject(error); }
      }, reject, timer, cleanup });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      if (!connection.send(frame)) finish(new BridgeError("device/offline"));
    });
  }
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.owners.dispose();
    this.disposed = true;
    for (const call of this.pending.values()) { call.cleanup(); call.reject(new BridgeError("device/offline")); }
    this.pending.clear(); this.connections.clear();
    for (const dispose of this.disposers.splice(0)) dispose();
    this.operationIds.clear(); this.decisions.clear();
  }
}
