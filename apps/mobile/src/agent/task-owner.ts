/** A logical phone goal outlives a single model request/turn. No owner is model input. */
import { sha256 } from "@noble/hashes/sha2.js";
import type { ControlService } from "../device/control-service.ts";
import type { ControlContinuation, ControlEvent, ControlOperationName, ControlOwnerInput, ControlTask, TrustedControlCaller } from "../device/control-types.ts";
import { runAgentTurn, withAbortSignal, type AgentMessage, type AgentOptions, type AgentResult } from "./loop.ts";
import { validateSkillArgs, type DeviceSkill, type SkillContext } from "./skills.ts";
import { ImageContentError, type ArtifactResolver } from "./content.ts";
import { isControlOperationInFlight } from "./tool-outcome.ts";

type LocalResumeReason = { reason: "permission_decision" | "user_resume" } | { reason: "operation_settled"; operationId: string };
export type LocalResumeContext = { taskId: string; generation: number; originInputId: string } & LocalResumeReason;
export interface LocalTaskOwnerOptions {
  service: Pick<ControlService, "connectSource" | "open" | "execute" | "requestAccess" | "status" | "operationGet" | "continueTask" | "close" | "readArtifact" | "artifactBegin" | "artifactChunk" | "artifactSeal" | "subscribe">;
  deviceId: string;
  createId(): string;
  onResume?(context: LocalResumeContext): void | Promise<void>;
  onError?(error: unknown): void;
  /** Short RPC wait only; human waiting is maintained by the service task deadline. */
  operationWaitMs?: number;
}
interface Goal {
  input: string; owner: ControlOwnerInput; task: ControlTask; abort: AbortController;
  history: AgentMessage[]; resumed: boolean; resumeReason?: string; waiting: boolean; paused?: boolean; turnAbort?: AbortController; turnSeed?: AgentMessage[];
  pendingOperations: Set<string>; checkingOperations: Set<string>; receipts: Set<string>; lastSeq: number;
}
const terminal = (state: unknown) => ["succeeded", "failed", "cancelled", "expired"].includes(String(state));
function safeProjection(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeProjection);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["continuation", "continuationId", "decisionId", "token", "owner", "ownerId", "ownerEpoch", "connectionId", "sourceId", "policyEpoch", "lease", "leaseFence"].includes(key)).map(([key, child]) => [key, safeProjection(child)]));
}
function expireHistoryImages(history: readonly AgentMessage[]): AgentMessage[] {
  return history.map((message) => ({ ...message, content: Array.isArray(message.content) ? message.content.map((part) => part.type === "image" ? { type: "text" as const, text: "[其他任务或旧代次的图片已失效，请重新观察]" } : { ...part }) : message.content }));
}
export class LocalTaskOwnerController {
  private readonly options: LocalTaskOwnerOptions;
  private caller?: Promise<TrustedControlCaller>;
  private goal?: Goal;
  private epoch = 0;
  private disposed = false;
  private imageSupported = false;
  private inTurn = false;
  private eventQueue: Promise<void> = Promise.resolve();
  private readonly queuedEvents: ControlEvent[] = [];
  private readonly unsubscribe: () => void;
  constructor(options: LocalTaskOwnerOptions) {
    this.options = options;
    if (!Number.isFinite(options.operationWaitMs ?? 1500) || (options.operationWaitMs ?? 1500) < 0 || (options.operationWaitMs ?? 1500) > 10_000) throw new Error("invalid operation wait budget");
    this.unsubscribe = options.service.subscribe((event) => {
      const goal = this.goal;
      if (!goal || event.taskId !== goal.task.taskId || event.sourceId !== goal.task.sourceId || event.connectionId !== goal.task.connectionId || event.seq <= goal.lastSeq) return;
      if (event.generation < goal.task.generation) return;
      goal.lastSeq = event.seq;
      if (terminal(event.state)) { goal.abort.abort(new Error("device/cancelled")); return; }
      if (event.kind === "task" && event.state === "paused_user") {
        goal.task.generation = event.generation; goal.task.state = "paused_user";
        goal.paused = true; goal.waiting = true; goal.resumed = false;
        goal.pendingOperations.clear(); this.queuedEvents.length = 0;
        goal.history = expireHistoryImages(goal.history.length ? goal.history : goal.turnSeed ?? [{ role: "user", content: goal.input }]);
        goal.turnAbort?.abort(new Error("device/paused"));
        return;
      }
      // Settlements caused by the pause barrier must never wake the model.
      if (goal.paused && !event.continuation) return;
      if (event.continuation || event.kind === "operation" && event.state === "settled" && goal.pendingOperations.has(event.operationId ?? "")) {
        this.queuedEvents.push(event); this.drainEvents();
      }
    });
  }
  /** Trusted UI submits a new user goal. Invalidate the old owner synchronously. */
  async startGoal(input: { originInputId: string; input: string }): Promise<{ taskId: string; generation: number }> {
    if (this.disposed) throw new Error("device/cancelled");
    if (!input.originInputId || input.originInputId.length > 128 || !input.input.trim() || input.input.length > 16_000) throw new Error("protocol/args-invalid");
    const epoch = ++this.epoch;
    const old = this.goal; this.goal = undefined; this.queuedEvents.length = 0;
    old?.abort.abort(new Error("device/cancelled"));
    const caller = await this.getCaller();
    if (old) await this.options.service.close(caller, old.task.taskId, "new_goal");
    if (epoch !== this.epoch || this.disposed) throw new Error("device/cancelled");
    const owner = { ownerId: "local-owner:" + this.options.createId(), ownerEpoch: epoch, originInputId: input.originInputId };
    const task = await this.options.service.open(caller, { deviceId: this.options.deviceId, owner, description: input.input.slice(0, 256) });
    if (epoch !== this.epoch || this.disposed) { await this.options.service.close(caller, task.taskId, "new_goal"); throw new Error("device/cancelled"); }
    this.goal = { input: input.input, owner, task, abort: new AbortController(), history: [], resumed: false, waiting: false, pendingOperations: new Set(), checkingOperations: new Set(), receipts: new Set(), lastSeq: 0 };
    return { taskId: task.taskId, generation: task.generation };
  }
  /** Exact-route capability is set only by trusted bootstrap/provider discovery. */
  setImageSupport(supported: boolean): void { this.imageSupported = supported === true; }
  get taskId(): string | undefined { return this.goal?.abort.signal.aborted ? undefined : this.goal?.task.taskId; }
  isCurrent(taskId: string, generation?: number): boolean {
    return this.taskId === taskId && (generation === undefined || (!this.goal?.paused && this.goal?.task.generation === generation));
  }
  get hasPending(): boolean { return Boolean(this.goal && !this.goal.abort.signal.aborted && (this.goal.waiting || this.goal.pendingOperations.size || this.queuedEvents.length)); }
  context(base: SkillContext): SkillContext {
    return { ...base, control: {
      execute: (operation, input, signal) => this.execute(operation, input, signal),
      requestAccess: async (input, signal) => {
        signal?.throwIfAborted(); const goal = this.current(); const generation = goal.task.generation;
        const caller = await this.getCaller(); signal?.throwIfAborted(); this.assertCurrent(goal);
        if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
        const response = await this.options.service.requestAccess(caller, { ...input, taskId: goal.task.taskId, taskGeneration: goal.task.generation });
        signal?.throwIfAborted(); this.assertCurrent(goal);
        if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
        goal.waiting = response.state === "pending";
        return safeProjection(response);
      },
      operationGet: async (operationId) => {
        const goal = this.current(); const value = await this.options.service.operationGet(await this.getCaller(), goal.task.taskId, operationId); this.assertCurrent(goal);
        if (value.phase === "settled") { goal.pendingOperations.delete(operationId); this.removeOperationEvent(operationId); }
        return safeProjection(value);
      },
      bufferText: async (text, mediaType = "text/plain", signal) => {
        signal?.throwIfAborted(); const goal = this.current(); const generation = goal.task.generation;
        if (typeof text !== "string" || !text.length || text.length > 16_000 || !/^[\w.+-]+\/[\w.+-]+$/.test(mediaType)) throw new Error("protocol/args-invalid");
        const data = new TextEncoder().encode(text); const caller = await this.getCaller(); this.assertCurrent(goal);
        const context = { taskId: goal.task.taskId, taskGeneration: generation };
        const begun = await this.options.service.artifactBegin(caller, { ...context, mediaType, totalBytes: data.length, sha256: [...sha256(data)].map((n) => n.toString(16).padStart(2, "0")).join("") });
        signal?.throwIfAborted(); this.assertCurrent(goal);
        await this.options.service.artifactChunk(caller, { ...context, uploadId: begun.uploadId, offset: 0, data: encodeBase64(data) });
        signal?.throwIfAborted(); this.assertCurrent(goal);
        const sealed = await this.options.service.artifactSeal(caller, { ...context, uploadId: begun.uploadId });
        this.assertCurrent(goal); return safeProjection(sealed);
      },
      status: async () => { const goal = this.current(); return safeProjection(await this.options.service.status(await this.getCaller(), goal.task.taskId)); },
    } };
  }
  async executeSkill(skill: DeviceSkill, args: Record<string, unknown>, base: SkillContext, signal?: AbortSignal): Promise<unknown> {
    this.current(); signal?.throwIfAborted();
    const valid = validateSkillArgs(skill, args); if (!valid.ok) throw new Error(valid.error);
    if (!skill.policyManaged) throw new Error("device/identity-invalid: legacy tools cannot bypass the control service");
    return skill.execute(args, this.context(base), signal);
  }
  async run(options: Omit<AgentOptions, "input" | "executeSkill" | "resumeContext"> & { expectedTaskId?: string }): Promise<AgentResult> {
    if (this.inTurn) throw new Error("device/control-busy");
    const goal = this.current();
    if (options.expectedTaskId !== undefined && options.expectedTaskId !== goal.task.taskId) throw new Error("device/continuation-invalid");
    const caller = await this.getCaller(); this.assertCurrent(goal);
    const status = await this.options.service.status(caller, goal.task.taskId, goal.owner); this.assertCurrent(goal);
    if (terminal(status.state)) throw new Error("device/cancelled");
    const wasResumed = goal.resumed;
    if (goal.paused || String(status.state).startsWith("waiting_") || status.state === "paused_user") throw new Error("device/waiting-authorization");
    if (this.inTurn) throw new Error("device/control-busy");
    this.inTurn = true;
    const turnAbort = new AbortController(); goal.turnAbort = turnAbort;
    goal.turnSeed = [...expireHistoryImages(options.history ?? []), { role: "user", content: goal.input }];
    const abortGoal = () => turnAbort.abort(goal.abort.signal.reason);
    const abortUser = () => { turnAbort.abort(options.signal?.reason); void this.cancel("user_cancelled").catch((error) => this.options.onError?.(error)); };
    goal.abort.signal.addEventListener("abort", abortGoal, { once: true });
    options.signal?.addEventListener("abort", abortUser, { once: true });
    if (options.signal?.aborted) abortUser(); if (goal.abort.signal.aborted) abortGoal();
    try {
      const result = await runAgentTurn({ ...options, input: goal.input, signal: turnAbort.signal, context: this.context(options.context),
        history: goal.history.length ? goal.history : options.history === undefined ? undefined : expireHistoryImages(options.history),
        ...(wasResumed ? { resumeContext: goal.resumeReason ?? "手机任务状态已更新" } : {}),
        executeSkill: (skill, args, signal) => this.executeSkill(skill, args, options.context, signal),
        onEvent: (event) => { if (this.goal === goal && !goal.abort.signal.aborted && !goal.paused && !turnAbort.signal.aborted) options.onEvent?.(event); },
        onHistory: (history) => { if (this.goal === goal && !goal.abort.signal.aborted && !goal.paused && !turnAbort.signal.aborted) { goal.history = history; options.onHistory?.(history); } },
      });
      turnAbort.signal.throwIfAborted(); this.assertCurrent(goal); goal.history = result.history; goal.resumed = false;
      const after = await this.options.service.status(caller, goal.task.taskId, goal.owner); turnAbort.signal.throwIfAborted(); this.assertCurrent(goal);
      // A normal model finale is not the end of a still-valid human/operation wait.
      if (!String(after.state).startsWith("waiting_") && after.state !== "paused_user" && !goal.pendingOperations.size && !this.queuedEvents.some((event) => event.taskId === goal.task.taskId)) {
        await this.options.service.close(caller, goal.task.taskId); if (this.goal === goal) this.goal = undefined;
      }
      goal.waiting = String(after.state).startsWith("waiting_") || after.state === "paused_user";
      return { ...result, pending: this.hasPending };
    } catch (error) {
      // Model request timeout is deliberately separate from logical task expiry.
      if (this.goal === goal && !goal.abort.signal.aborted && !goal.paused) {
        const generation = goal.task.generation;
        const after = await this.options.service.status(caller, goal.task.taskId, goal.owner);
        if (this.goal === goal && !goal.abort.signal.aborted && !goal.paused && goal.task.generation === generation && !String(after.state).startsWith("waiting_") && after.state !== "paused_user" && !goal.pendingOperations.size && !this.queuedEvents.length) await this.cancel("model_failed");
      }
      throw error;
    } finally {
      goal.abort.signal.removeEventListener("abort", abortGoal); options.signal?.removeEventListener("abort", abortUser);
      if (goal.turnAbort === turnAbort) { delete goal.turnAbort; delete goal.turnSeed; }
      this.inTurn = false; this.drainEvents();
    }
  }
  /** Close an offline skill's logical goal only after all service waits settled. */
  async finishIfIdle(): Promise<void> {
    const goal = this.goal; if (!goal || goal.abort.signal.aborted || goal.paused) return;
    const generation = goal.task.generation; const caller = await this.getCaller();
    if (this.goal !== goal || goal.abort.signal.aborted || goal.paused || goal.task.generation !== generation) return;
    const status = await this.options.service.status(caller, goal.task.taskId, goal.owner);
    if (this.goal !== goal || goal.abort.signal.aborted || goal.paused || goal.task.generation !== generation) return;
    goal.waiting = String(status.state).startsWith("waiting_") || status.state === "paused_user";
    if (this.hasPending || this.inTurn) return;
    await this.options.service.close(caller, goal.task.taskId); if (this.goal === goal) this.goal = undefined;
  }
  async cancel(reason = "user_cancelled"): Promise<void> {
    ++this.epoch; const goal = this.goal; this.goal = undefined; this.queuedEvents.length = 0;
    goal?.abort.abort(new Error("device/cancelled"));
    if (goal) await this.options.service.close(await this.getCaller(), goal.task.taskId, reason);
  }
  async dispose(): Promise<void> { this.disposed = true; this.unsubscribe(); await this.cancel("owner_disposed"); }
  /** The closure captures one exact owner/generation; a later goal cannot reuse it. */
  artifactResolver(): ArtifactResolver {
    const goal = this.current(); const generation = goal.task.generation;
    return async (image, signal) => {
      this.assertCurrent(goal); if (generation !== goal.task.generation) throw new Error("device/stale-observation");
      const caller = await this.getCaller(); let offset = 0; let total = -1; let checksum = ""; const parts: Uint8Array[] = [];
      do {
        signal?.throwIfAborted(); this.assertCurrent(goal);
        if (generation !== goal.task.generation) throw new Error("device/stale-observation");
        const part = await this.options.service.readArtifact(caller, { taskId: goal.task.taskId, taskGeneration: generation, artifactId: image.artifactId, offset, maxBytes: 64 * 1024 });
        signal?.throwIfAborted(); this.assertCurrent(goal);
        if (part.artifactId !== image.artifactId || part.offset !== offset || !Number.isSafeInteger(part.totalBytes) || Number(part.totalBytes) < 1 || Number(part.totalBytes) > 2 * 1024 * 1024 || part.mediaType !== image.mediaType || typeof part.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(part.sha256)) throw new ImageContentError("device/conflict", "图片分片元数据不匹配");
        if (total === -1) { total = Number(part.totalBytes); checksum = part.sha256; }
        if (part.totalBytes !== total || part.sha256 !== checksum) throw new ImageContentError("device/conflict", "图片分片身份发生变化");
        const bytes = decodeBase64(part.data);
        const chunkLength = part.length ?? part.bytes;
        if (!bytes.length || bytes.length > 64 * 1024 || chunkLength !== bytes.length || part.length !== undefined && part.bytes !== total && part.bytes !== bytes.length || offset + bytes.length > total || part.eof !== (offset + bytes.length === total)) throw new ImageContentError("device/conflict", "图片分片长度不匹配");
        parts.push(bytes); offset += bytes.length;
      } while (offset < total);
      const data = new Uint8Array(total); let at = 0; for (const part of parts) { data.set(part, at); at += part.length; }
      const actual = [...sha256(data)].map((n) => n.toString(16).padStart(2, "0")).join("");
      if (actual !== checksum) throw new ImageContentError("device/conflict", "图片完整性校验失败");
      this.assertCurrent(goal); if (generation !== goal.task.generation) throw new Error("device/stale-observation");
      // Final authority check immediately before returning bytes to model transport.
      await this.options.service.readArtifact(caller, { taskId: goal.task.taskId, taskGeneration: generation, artifactId: image.artifactId, offset: 0, maxBytes: 1 });
      signal?.throwIfAborted(); this.assertCurrent(goal); if (generation !== goal.task.generation) throw new Error("device/stale-observation");
      return { ...image, dataBase64: encodeBase64(data) };
    };
  }
  private async execute(operation: ControlOperationName, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    if (operation === "ui.observe" && input.image !== false && !this.imageSupported) throw new ImageContentError("device/model-unsupported", "当前模型路由不支持图片，请使用 image:false 的节点观察");
    const goal = this.current(); const generation = goal.task.generation;
    const caller = await this.getCaller(); signal?.throwIfAborted(); this.assertCurrent(goal);
    if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
    const operationId = "local-op:" + this.options.createId();
    let result = await this.options.service.execute(caller, { taskId: goal.task.taskId, taskGeneration: goal.task.generation, operationId, operation, input });
    signal?.throwIfAborted(); this.assertCurrent(goal);
    if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
    if (isControlOperationInFlight(result)) {
      goal.pendingOperations.add(operationId);
      goal.checkingOperations.add(operationId);
      const waitSignal = signal ?? goal.abort.signal;
      try {
        await withAbortSignal(() => new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout>;
          const done = () => { clearTimeout(timer); off(); waitSignal.removeEventListener("abort", done); resolve(); };
          const off = this.options.service.subscribe((event) => { if (event.taskId === goal.task.taskId && event.operationId === operationId && event.state === "settled") done(); });
          waitSignal.addEventListener("abort", done, { once: true }); timer = setTimeout(done, this.options.operationWaitMs ?? 1500);
        }), waitSignal);
        signal?.throwIfAborted(); this.assertCurrent(goal);
        if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
        result = await this.options.service.operationGet(caller, goal.task.taskId, operationId);
        signal?.throwIfAborted(); this.assertCurrent(goal);
        if (goal.paused || goal.task.generation !== generation) throw new Error("device/stale-observation");
        if (result.phase === "settled") { goal.pendingOperations.delete(operationId); this.removeOperationEvent(operationId); }
      } finally {
        goal.checkingOperations.delete(operationId);
        this.drainEvents();
      }
    }
    goal.waiting = result.phase === "waiting";
    return safeProjection(result);
  }
  private removeOperationEvent(operationId: string): void { for (let index = this.queuedEvents.length - 1; index >= 0; index--) if (this.queuedEvents[index]!.operationId === operationId) this.queuedEvents.splice(index, 1); }
  private getCaller(): Promise<TrustedControlCaller> { return this.caller ??= this.options.service.connectSource({ sourceId: "local:assistant", kind: "local" }); }
  private current(): Goal { const goal = this.goal; if (this.disposed || !goal || goal.abort.signal.aborted) throw new Error("device/identity-invalid: no active trusted local goal"); return goal; }
  private assertCurrent(goal: Goal): void { if (this.goal !== goal || this.disposed || goal.abort.signal.aborted || goal.owner.ownerEpoch !== this.epoch) throw new Error("device/cancelled"); }
  private drainEvents(): void {
    if (this.inTurn || this.goal?.checkingOperations.size || !this.queuedEvents.length) return;
    this.eventQueue = this.eventQueue.then(async () => {
      if (this.inTurn || this.goal?.checkingOperations.size) return;
      const event = this.queuedEvents.shift(); if (!event) return;
      const goal = this.goal;
      if (!goal || goal.abort.signal.aborted || event.taskId !== goal.task.taskId || event.connectionId !== goal.task.connectionId) return;
      const caller = await this.getCaller(); this.assertCurrent(goal);
      let outcome: LocalResumeReason;
      if (event.continuation) {
        const receipt: ControlContinuation = event.continuation;
        if (goal.receipts.has(receipt.continuationId) || receipt.ownerId !== goal.owner.ownerId || receipt.ownerEpoch !== goal.owner.ownerEpoch || receipt.expectedGeneration !== goal.task.generation || receipt.sourceId !== goal.task.sourceId) return;
        const result = await this.options.service.continueTask(caller, { taskId: goal.task.taskId, expectedGeneration: goal.task.generation, continuationId: receipt.continuationId, decisionId: receipt.decisionId, owner: goal.owner });
        this.assertCurrent(goal); goal.receipts.add(receipt.continuationId);
        if (result.alreadyConsumed === true) return;
        if (!Number.isSafeInteger(result.generation) || Number(result.generation) !== goal.task.generation + 1) throw new Error("device/continuation-invalid");
        goal.task.generation = Number(result.generation); goal.task.state = "ready";
        outcome = { reason: receipt.reason === "user_resume" ? "user_resume" : "permission_decision" };
        goal.paused = false;
        // Old observations and artifacts cannot enter the resumed request.
        goal.history = expireHistoryImages(goal.history);
      } else if (event.operationId) {
        if (!goal.pendingOperations.delete(event.operationId)) return;
        outcome = { reason: "operation_settled", operationId: event.operationId };
      } else return;
      this.assertCurrent(goal); goal.waiting = false; goal.resumed = true; goal.resumeReason = outcome.reason === "user_resume"
        ? "用户恢复了同一手机任务。暂停前的观察、图片和未完成动作均已失效；先检查当前资源并重新观察界面，不得重放旧操作。"
        : outcome.reason;
      await this.options.onResume?.({ taskId: goal.task.taskId, generation: goal.task.generation, originInputId: goal.owner.originInputId, ...outcome });
    }).catch((error) => this.options.onError?.(error)).finally(() => { if (this.queuedEvents.length && !this.inTurn) this.drainEvents(); });
  }
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeBase64(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length > 90_000 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new ImageContentError("device/conflict", "图片分片编码无效");
  const bytes = new Uint8Array(value.length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0)); let at = 0;
  for (let i = 0; i < value.length; i += 4) { const n = alphabet.indexOf(value[i]!) << 18 | alphabet.indexOf(value[i + 1]!) << 12 | Math.max(0, alphabet.indexOf(value[i + 2]!)) << 6 | Math.max(0, alphabet.indexOf(value[i + 3]!)); for (const shift of [16, 8, 0]) if (at < bytes.length) bytes[at++] = n >> shift & 255; }
  return bytes;
}
function encodeBase64(bytes: Uint8Array): string {
  let result = ""; for (let i = 0; i < bytes.length; i += 3) { const n = bytes[i]! << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0); result += alphabet[n >>> 18 & 63]! + alphabet[n >>> 12 & 63]! + (i + 1 < bytes.length ? alphabet[n >>> 6 & 63]! : "=") + (i + 2 < bytes.length ? alphabet[n & 63]! : "="); } return result;
}
