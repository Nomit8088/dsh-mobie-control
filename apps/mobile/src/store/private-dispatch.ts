/**
 * CET-055 state controller for the pre-dispatch model & reasoning-effort confirmation sheet,
 * monotonic task receipts, read-only personal queue inspection, and permission-checked file/workbench resolution.
 *
 * Pure TypeScript (zero React Native imports) so all state transitions, stale-response fencing,
 * single-flight confirm locking, and journal persistence are directly testable under Node.
 */
import {
  BOT_DISPATCH_DISCLOSURE,
  BotError,
  type BotPrivateTopic,
  type DispatchActualCall,
  type DispatchModelChoice,
  type DispatchModelOption,
  type DispatchOptionPage,
  type DispatchPersonalInspectResult,
  type DispatchPreview,
  type DispatchResolveResult,
  type DispatchTarget,
  type DispatchTargetOption,
  type DispatchWireTask,
} from "@dsh-mobile/protocol";
import { supportsBotDispatchConfig, type BotConnectionHandle } from "../transport/bot-connection.ts";
import type { PrivateRequests } from "./private-requests.ts";

function sameTarget(a: DispatchTarget, b: DispatchTarget): boolean {
  return a.hostId === b.hostId
    && a.workspaceId === b.workspaceId
    && a.route === b.route
    && a.mode === b.mode
    && (a.mode === "create" || (b.mode === "continue" && a.sessionId === b.sessionId));
}

/** A declaration can be resolved for this run. The workbench still has to stat and read the file. */
export function dispatchFiles(task: DispatchWireTask): DispatchWireTask["files"] {
  return task.canOpenWorkbench && task.freshness === "current" && task.delivery === "accepted" && task.runId && task.boundSessionId
    ? task.files : [];
}

/** A receipt, its header and TalkBack must describe the same observation. */
export function dispatchTaskStatus(task: DispatchWireTask): {
  tone: "ok" | "accent" | "warn" | "danger" | "muted";
  running: boolean;
  liveLabel: string;
  leaves?: { done: number; total: number };
} {
  const { delivery, result, freshness, progress } = task;
  if (freshness !== "current") return { tone: "warn", running: false,
    liveLabel: freshness === "offline" ? "已断线 · 状态待核实" : "进度已过期 · 待核实" };
  if (delivery === "unknown" || result === "unknown") return { tone: "warn", running: false, liveLabel: "结果待核实" };
  if (delivery === "denied") return { tone: "danger", running: false, liveLabel: "派发被拒绝" };
  if (result === "failed") return { tone: "danger", running: false, liveLabel: "执行失败" };
  if (result === "cancelled") return { tone: "muted", running: false,
    liveLabel: delivery === "accepted" ? "电脑已受理 · 本轮已取消" : delivery === "queued" ? "等待项已取消" : "已取消" };
  if (result === "turn_end") return { tone: "warn", running: false, liveLabel: "本轮已结束 · 结果待核实" };
  if (result === "interrupted") return { tone: "warn", running: false, liveLabel: "执行已中断 · 结果待核实" };
  if (result === "not_sent") return { tone: "muted", running: false, liveLabel: "尚未发送" };
  const counts = progress?.leaves;
  const leaves = counts && counts.total > 0 && counts.done >= 0 && counts.done <= counts.total ? counts : undefined;
  if (result === "paused") return { tone: "warn", running: false, liveLabel: "已暂停", leaves };
  if (result === "needs_user") return { tone: "warn", running: false, liveLabel: "需要你处理", leaves };
  if (result === "succeeded") return { tone: "ok", running: false, liveLabel: "本轮执行成功 · 整项任务待核实" };
  if (delivery === "accepted" && result === "running") {
    return { tone: "accent", running: true, liveLabel: progress?.stage || "正在电脑端执行", leaves };
  }
  const label = {
    prepared: "等待你确认", creating: "正在创建会话", created: "已创建会话", configuring: "正在配置会话",
    configured: "会话已配置", sending: "正在提交到电脑", accepted: "电脑已受理，等待执行", queued: "已排队，等待电脑受理",
  }[delivery];
  return { tone: delivery === "prepared" ? "warn" : "muted", running: false, liveLabel: label };
}

export interface DispatchAnchorState {
  readonly messageId?: string;
  readonly draftSnapshot?: string;
  readonly onRestore?: () => void;
}

export type DispatchOptionStep = "host" | "workspace" | "target";
export type DispatchInlinePicker = "host" | "workspace" | "session" | "model";

export interface DispatchSheetState {
  readonly open: boolean;
  readonly originRef?: string;
  readonly originRevision?: number;
  readonly preview?: DispatchPreview;
  readonly expired: boolean;
  readonly optionStep: DispatchOptionStep;
  readonly options: readonly DispatchTargetOption[];
  readonly optionsRevision: number;
  readonly optionsNextCursor?: string;
  readonly selectedHostId?: string;
  readonly selectedWorkspaceOptionId?: string;
  readonly activePicker?: DispatchInlinePicker | null;
  readonly fieldBusy?: DispatchInlinePicker | null;
  readonly hostOptions?: readonly DispatchTargetOption[];
  readonly workspaceOptions?: readonly DispatchTargetOption[];
  readonly sessionOptions?: readonly DispatchTargetOption[];
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly unverifiedOperationId?: string;
  readonly reselectingTarget: boolean;
  readonly modelsBusy: boolean;
  readonly modelsError?: string;
  readonly error?: string;
  readonly needsRefresh?: boolean;
  readonly warningCode?: string;
  readonly needsEffortScroll: boolean;
  readonly secondCheckConfirmed: boolean;
  readonly instructionExpanded: boolean;
  readonly instructionScrollY: number;
  readonly disclosure: typeof BOT_DISPATCH_DISCLOSURE;
  readonly anchor?: DispatchAnchorState;
}

export interface DispatchControllerState {
  readonly sheet: DispatchSheetState;
  readonly tasks: Readonly<Record<string, DispatchWireTask>>;
  readonly expandedTaskIds: readonly string[];
  readonly extraCalls: Readonly<Record<string, readonly DispatchActualCall[]>>;
  readonly callsCursor: Readonly<Record<string, string | undefined>>;
  readonly callsDone: Readonly<Record<string, boolean>>;
  readonly callsBusy: Readonly<Record<string, boolean>>;
  readonly callsError: Readonly<Record<string, string | undefined>>;
  readonly inspectingTaskIds?: readonly string[];
  readonly resolvingWorkbenchId?: string | null;
  readonly personalQueue: DispatchPersonalInspectResult | null;
}

const INITIAL_SHEET: DispatchSheetState = {
  open: false,
  expired: false,
  optionStep: "host",
  options: [],
  optionsRevision: 0,
  busy: false,
  confirming: false,
  reselectingTarget: false,
  modelsBusy: false,
  needsEffortScroll: false,
  secondCheckConfirmed: false,
  instructionExpanded: false,
  instructionScrollY: 0,
  disclosure: BOT_DISPATCH_DISCLOSURE,
};

interface ScopeToken {
  readonly scopeGen: number;
  readonly conn: BotConnectionHandle | null;
  readonly ownerScope: string | null;
  readonly login: string | null;
  readonly topicKey: string;
}

function topicKeyOf(topic: BotPrivateTopic | null): string {
  return topic ? JSON.stringify([topic.threadId, topic.spaceId ?? "", topic.contextId ?? ""]) : "";
}

function actualCallKey(call: DispatchActualCall): string {
  return `${call.step}:${call.attempt}:${call.headerSeq}:${call.eventSeq}`;
}

function makeOperationId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function"
    ? btoa(bin)
    : Buffer.from(bytes).toString("base64");
  return `op_${b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export interface PrivateDispatchOptions {
  readonly requests: PrivateRequests;
  readonly getConnection: () => BotConnectionHandle | null;
  readonly getOwnerKeys: () => { readonly scope: string; readonly login: string } | null;
  readonly getTopic: () => BotPrivateTopic | null;
  readonly now?: () => number;
  readonly onOpenFile?: (coord: Extract<DispatchResolveResult, { kind: "file" }>, retry: () => Promise<void>, current: () => boolean) => void;
  readonly onOpenWorkbench?: (coord: Extract<DispatchResolveResult, { kind: "workbench" }>) => void;
  readonly onError?: (message: string) => void;
  /** Fired when a task with a new revision or receipt message id is ingested or inspected. */
  readonly onTaskUpdated?: (task: DispatchWireTask) => void;
}

export class PrivateDispatchController {
  #sheet: DispatchSheetState = { ...INITIAL_SHEET };
  #tasks = new Map<string, DispatchWireTask>();
  #hosts?: ReadonlySet<string>;
  #loadingHosts?: { gen: number; hosts: ReadonlySet<string> };
  #expanded = new Set<string>();
  #extraCalls = new Map<string, DispatchActualCall[]>();
  #callsCursor = new Map<string, string | undefined>();
  #callsDone = new Map<string, boolean>();
  #callsBusy = new Map<string, boolean>();
  #callsError = new Map<string, string | undefined>();
  #inspectingIds = new Set<string>();
  #resolvingWorkbenchId: string | null = null;
  #minimizedPreviewId: string | null = null;
  #personalQueue: DispatchPersonalInspectResult | null = null;
  #loadGen = 0;
  #scopeGen = 0;
  #confirmInFlight = false;
  #listeners = new Set<() => void>();
  #snapshot: DispatchControllerState;
  readonly #opts: PrivateDispatchOptions;
  readonly #now: () => number;

  constructor(opts: PrivateDispatchOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
    this.#snapshot = this.#buildSnapshot();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #buildSnapshot(): DispatchControllerState {
    return {
      sheet: this.#sheet,
      tasks: Object.fromEntries(this.#tasks.entries()),
      expandedTaskIds: [...this.#expanded],
      extraCalls: Object.fromEntries(this.#extraCalls.entries()),
      callsCursor: Object.fromEntries(this.#callsCursor.entries()),
      callsDone: Object.fromEntries(this.#callsDone.entries()),
      callsBusy: Object.fromEntries(this.#callsBusy.entries()),
      callsError: Object.fromEntries(this.#callsError.entries()),
      inspectingTaskIds: [...this.#inspectingIds],
      resolvingWorkbenchId: this.#resolvingWorkbenchId,
      personalQueue: this.#personalQueue,
    };
  }

  getSnapshot(): DispatchControllerState {
    return this.#snapshot;
  }

  #emit(): void {
    this.#snapshot = this.#buildSnapshot();
    for (const l of this.#listeners) l();
  }

  #captureScope(): ScopeToken {
    const owner = this.#opts.getOwnerKeys();
    return {
      scopeGen: this.#scopeGen,
      conn: this.#opts.getConnection(),
      ownerScope: owner?.scope ?? null,
      login: owner?.login ?? null,
      topicKey: topicKeyOf(this.#opts.getTopic()),
    };
  }

  #sameScope(cap: ScopeToken): boolean {
    const owner = this.#opts.getOwnerKeys();
    return this.#scopeGen === cap.scopeGen
      && this.#opts.getConnection() === cap.conn
      && (owner?.scope ?? null) === cap.ownerScope
      && (owner?.login ?? null) === cap.login
      && topicKeyOf(this.#opts.getTopic()) === cap.topicKey;
  }

  #clearAttemptCalls(attemptId: string): void {
    this.#extraCalls.delete(attemptId);
    this.#callsCursor.delete(attemptId);
    this.#callsDone.delete(attemptId);
    this.#callsBusy.delete(attemptId);
    this.#callsError.delete(attemptId);
  }

  /** Invalidate receipts on every reconnect. A same-scope preview must be checked again before use. */
  reset(keepPreview = false): void {
    ++this.#scopeGen;
    ++this.#loadGen;
    this.#confirmInFlight = false;
    if (keepPreview && this.#sheet.preview && !this.#sheet.confirming) {
      this.#sheet = { ...this.#sheet, busy: false, needsRefresh: true, secondCheckConfirmed: false };
    } else {
      this.#sheet = { ...INITIAL_SHEET };
      this.#minimizedPreviewId = null;
    }
    this.#tasks.clear();
    this.#hosts = undefined;
    this.#loadingHosts = undefined;
    this.#expanded.clear();
    this.#extraCalls.clear();
    this.#callsCursor.clear();
    this.#callsDone.clear();
    this.#callsBusy.clear();
    this.#callsError.clear();
    this.#inspectingIds.clear();
    this.#resolvingWorkbenchId = null;
    this.#personalQueue = null;
    this.#emit();
  }

  #patchSheet(patch: Partial<DispatchSheetState>): void {
    this.#sheet = { ...this.#sheet, ...patch };
    if (this.#hosts && (patch.hostOptions || patch.options)) this.#filterHostOptions(this.#hosts);
    this.#emit();
  }

  // Local removal only. A pending confirmation must still be recoverable by its original operation ID.
  #forgetPreview(): void {
    ++this.#loadGen;
    this.#minimizedPreviewId = null;
    this.#sheet = { ...INITIAL_SHEET };
  }

  #handleSheetDenial(scope: ScopeToken, gen: number, error: unknown): boolean {
    if (!this.#sameScope(scope) || gen !== this.#loadGen) return true;
    if (!(error instanceof BotError) || error.code !== "permission/denied") return false;
    this.#forgetPreview();
    this.#emit();
    this.#opts.onError?.("当前电脑或账号授权状态已变更，请重新核对授权。");
    return true;
  }

  #filterHostOptions(hosts: ReadonlySet<string>): boolean {
    const { options, hostOptions } = this.#sheet;
    const allowed = (item: DispatchTargetOption) => item.kind !== "host" || hosts.has(item.optionId);
    if (options.every(allowed) && (!hostOptions || hostOptions.every(allowed))) return false;
    this.#sheet = { ...this.#sheet, options: options.filter(allowed), hostOptions: hostOptions?.filter(allowed) };
    return true;
  }

  #activeConn(): BotConnectionHandle {
    const conn = this.#opts.getConnection();
    if (!conn || !conn.isOpen() || !supportsBotDispatchConfig(conn.context)) {
      throw new BotError("capability/unavailable", "当前连接不支持派发前模型配置");
    }
    return conn;
  }

  #topic(): BotPrivateTopic {
    const topic = this.#opts.getTopic();
    if (!topic) throw new BotError("permission/denied", "缺少当前对话上下文");
    return {
      threadId: topic.threadId,
      ...(topic.spaceId ? { spaceId: topic.spaceId } : {}),
      ...(topic.contextId ? { contextId: topic.contextId } : {}),
    };
  }

  /** Toggle collapsible full instruction text (retained across re-selections and target changes). */
  setInstructionExpanded(expanded: boolean): void {
    this.#patchSheet({ instructionExpanded: expanded });
  }

  setInstructionScrollY(scrollY: number): void {
    this.#sheet = { ...this.#sheet, instructionScrollY: Math.max(0, scrollY) };
  }

  setSecondCheckConfirmed(checked: boolean, shown = this.#sheet.preview): void {
    const { preview, confirming, busy, needsRefresh, expired, unverifiedOperationId } = this.#sheet;
    if (!preview || shown !== preview || confirming || busy || needsRefresh || expired || unverifiedOperationId
      || !preview.ready || !preview.choice || preview.expiresAt <= this.#now()) return;
    this.#patchSheet({ secondCheckConfirmed: checked });
  }

  toggleTaskExpanded(attemptId: string): void {
    if (this.#expanded.has(attemptId)) this.#expanded.delete(attemptId);
    else this.#expanded.add(attemptId);
    this.#emit();
  }

  #withoutLinks(task: DispatchWireTask): DispatchWireTask {
    return { ...task, files: [], canOpenWorkbench: false, workbenchRef: undefined };
  }

  #visibleTask(task: DispatchWireTask): DispatchWireTask {
    return this.#hosts && !this.#hosts.has(task.target.hostId) ? this.#withoutLinks(task) : task;
  }

  /** A new grant needs a fresh receipt. Never revive a previous viewer or retry. */
  restrictHosts(hosts: ReadonlySet<string>): void {
    // The target of a first preview is unknown until it arrives. A later grant cannot validate an earlier response.
    if (this.#sheet.busy) {
      const previous = this.#loadingHosts?.gen === this.#loadGen ? this.#loadingHosts.hosts : this.#hosts;
      this.#loadingHosts = { gen: this.#loadGen, hosts: previous ? new Set([...previous].filter(id => hosts.has(id))) : hosts };
    }
    this.#hosts = hosts;
    const hostId = this.#sheet.preview?.target.hostId ?? this.#sheet.selectedHostId;
    let changed = this.#filterHostOptions(hosts);
    if (hostId && !hosts.has(hostId)) {
      this.#forgetPreview();
      changed = true;
    }
    for (const [id, task] of this.#tasks) {
      if (hosts.has(task.target.hostId) || !(task.canOpenWorkbench || task.files.length || task.workbenchRef)) continue;
      this.#tasks.set(id, this.#withoutLinks(task));
      changed = true;
    }
    if (changed) this.#emit();
  }

  #retireDeniedTask(task: DispatchWireTask | undefined, error: unknown): void {
    if (task && error instanceof BotError && error.code === "permission/denied" && this.#tasks.get(task.attemptId) === task) {
      this.#tasks.set(task.attemptId, this.#withoutLinks(task));
      this.#emit();
    }
  }

  /** Ingest task updates from `bot/private/records` monotonically without collapsing expanded cards. */
  ingestTasks(tasks: readonly DispatchWireTask[]): void {
    let changed = false;
    const updated: DispatchWireTask[] = [];
    for (const task of tasks) {
      const next = this.#visibleTask(task);
      const prev = this.#tasks.get(next.attemptId);
      if (!prev || next.revision > prev.revision) {
        if (prev && next.revision > prev.revision) this.#clearAttemptCalls(next.attemptId);
        this.#tasks.set(next.attemptId, next);
        updated.push(next);
        changed = true;
      } else if (next.revision === prev.revision && next.receiptMessageId && next.receiptMessageId !== prev.receiptMessageId) {
        this.#tasks.set(next.attemptId, next);
        updated.push(next);
        changed = true;
      } else if (next.revision === prev.revision && (next.canOpenWorkbench !== prev.canOpenWorkbench
        || next.workbenchRef !== prev.workbenchRef || next.freshness !== prev.freshness || next.runId !== prev.runId
        || next.files?.length !== prev.files?.length || next.files?.some((f, i) => f.ref !== prev.files[i]?.ref || f.name !== prev.files[i]?.name))) {
        // Host visibility can change without a new task revision or receipt.
        this.#tasks.set(next.attemptId, next);
        changed = true;
      }
    }
    if (changed) {
      this.#emit();
      for (const task of updated) this.#opts.onTaskUpdated?.(task);
    }
  }

  /** Open the pre-dispatch sheet for a verified user message, direct input, pending coord card, or recheck. */
  async openFromOrigin(
    input:
      | { readonly kind: "message"; readonly turnId: string; readonly userMessageId: string }
      | { readonly kind: "direct"; readonly text: string; readonly replace?: { readonly itemId: string; readonly queueRevision: number } }
      | { readonly kind: "pending"; readonly confirmId: string }
      | { readonly kind: "recheck"; readonly dispatchId: string; readonly attemptId: string; readonly queueRevision?: number },
    anchor?: DispatchAnchorState,
  ): Promise<void> {
    if (this.#confirmInFlight) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const preservedExpanded = this.#sheet.instructionExpanded;
    const preservedScrollY = this.#sheet.instructionScrollY;
    this.#sheet = {
      ...INITIAL_SHEET,
      open: true,
      busy: true,
      instructionExpanded: preservedExpanded,
      instructionScrollY: preservedScrollY,
      anchor,
    };
    this.#emit();
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const originOp = makeOperationId();
      if (owner) {
        const persisted = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "origin", operationId: originOp, createdAt: this.#now(),
        });
        if (!persisted) throw new BotError("internal/error", "无法持久记录派发操作，已阻止发起");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const orig = await conn.rpc("bot/dispatch/origin", {
        schemaVersion: 1, ...topic, operationId: originOp, ...input,
      }) as { originRef: string; originRevision: number; expiresAt: number; previewId?: string };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;

      const prepOp = makeOperationId();
      if (owner) {
        const persisted = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "prepare", operationId: prepOp, originRef: orig.originRef, createdAt: this.#now(),
        });
        if (!persisted) throw new BotError("internal/error", "无法持久记录预览操作");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const prep = await conn.rpc("bot/dispatch/prepare", {
        schemaVersion: 1, ...topic, operationId: prepOp, originRef: orig.originRef, originRevision: orig.originRevision,
      }) as
        | { kind: "preview"; preview: DispatchPreview }
        | { kind: "select"; originRef: string; originRevision: number; page: DispatchOptionPage };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      if (prep.kind === "preview") {
        this.#applyPreview(prep.preview, orig.originRef, orig.originRevision);
      } else {
        this.#patchSheet({
          busy: false,
          reselectingTarget: false,
          originRef: prep.originRef,
          originRevision: prep.originRevision,
          optionStep: "host",
          options: prep.page.items,
          optionsRevision: prep.page.revision,
          optionsNextCursor: prep.page.nextCursor,
        });
      }
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "加载派发选项失败" });
    }
  }

  /** Humanize wire error codes so users never see raw English protocol errors like `policy changed since preview`. */
  #formatDispatchError(error: unknown, fallback: string): { message: string; needsRefresh: boolean; expired?: boolean } {
    if (error instanceof BotError) {
      if (error.code === "confirm/expired") {
        return { message: "派发预览已过期，请点击「重新核对」刷新配置后再确认。", needsRefresh: true, expired: true };
      }
      if (error.code === "dsh/target-changed") {
        return { message: "目标配置或权限快照已更新，请点击「重新核对」刷新后再确认。", needsRefresh: true };
      }
      if (error.code === "private/stale" || error.code === "confirm/not-found") {
        return { message: "当前预览已失效，请点击「重新核对」生成最新配置。", needsRefresh: true };
      }
      if (error.code === "permission/denied") {
        return { message: "当前电脑或账号授权状态已变更，请重新核对授权。", needsRefresh: true };
      }
      if (error.code === "dsh/host-offline" || error.code === "dsh/unavailable") {
        return { message: "目标电脑暂时离线或 Bridge 未就绪，请稍后重试。", needsRefresh: false };
      }
      if (error.code === "capability/unavailable") {
        return { message: "目标电脑尚未支持派发前配置协议，请先更新该电脑上的 DSH Bridge 插件。", needsRefresh: false };
      }
    }
    const raw = error instanceof Error ? error.message : "";
    if (/policy changed|target.*changed|expired|stale/iu.test(raw)) {
      return { message: "配置预览已过期或目标有更新，请点击「重新核对」刷新后再确认。", needsRefresh: true };
    }
    return { message: raw || fallback, needsRefresh: false };
  }

  /** Collapse the modal sheet to an inline compact card in the chat stream without cancelling the preview. */
  minimize(): void {
    const preview = this.#sheet.preview;
    if (!preview) {
      void this.dismiss();
      return;
    }
    this.#minimizedPreviewId = preview.previewId;
    const anchor = this.#sheet.anchor;
    this.#patchSheet({ open: false, activePicker: null, fieldBusy: null });
    anchor?.onRestore?.();
  }

  /** Re-open the minimized inline pending dispatch card; automatically refreshes if expired or stale. */
  async reopen(): Promise<void> {
    this.#minimizedPreviewId = null;
    const preview = this.#sheet.preview;
    if (!preview) return;
    const isExpired = this.#sheet.expired || preview.expiresAt <= this.#now();
    this.#patchSheet({ open: true, expired: isExpired });
    if (!this.#sheet.unverifiedOperationId && (isExpired || this.#sheet.needsRefresh)) {
      await this.refreshPreview();
    }
  }

  /** Re-prepare a fresh preview for the current task & target when expired or policy/config changed. */
  async refreshPreview(): Promise<void> {
    const prev = this.#sheet.preview;
    if (!prev || this.#sheet.unverifiedOperationId || this.#confirmInFlight) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#minimizedPreviewId = null;
    this.#patchSheet({
      open: true,
      busy: true,
      secondCheckConfirmed: false,
      error: undefined,
      modelsError: undefined,
      needsRefresh: false,
      activePicker: null,
      fieldBusy: null,
    });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const originOp = makeOperationId();
      if (owner) {
        const ok = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "origin", operationId: originOp, createdAt: this.#now(),
        });
        if (!ok) throw new BotError("internal/error", "无法持久记录派发操作");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const orig = await conn.rpc("bot/dispatch/origin", {
        schemaVersion: 1, ...topic, operationId: originOp, kind: "direct", text: prev.instruction,
      }) as { originRef: string; originRevision: number; expiresAt: number; previewId?: string };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;

      const hostPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, originRef: orig.originRef,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const hostOpt = hostPage.items.find(
        (o): o is Extract<DispatchTargetOption, { kind: "host" | "workspace" }> => o.kind === "host" && o.optionId === prev.target.hostId,
      );
      if (!hostOpt) {
        this.#patchSheet({
          busy: false,
          originRef: orig.originRef,
          originRevision: orig.originRevision,
          optionStep: "host",
          options: hostPage.items,
          optionsRevision: hostPage.revision,
          optionsNextCursor: hostPage.nextCursor,
          reselectingTarget: true,
          error: "原目标电脑暂不可用，请重新选择目标电脑。",
        });
        return;
      }
      const wsPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, originRef: orig.originRef, parentOptionId: hostOpt.optionId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const wsOpt = wsPage.items.find(
        (o): o is Extract<DispatchTargetOption, { kind: "host" | "workspace" }> =>
          o.kind === "workspace" && (o.optionId === `${prev.target.hostId}::${prev.target.workspaceId}` || o.optionId === prev.target.workspaceId),
      );
      if (!wsOpt) {
        this.#patchSheet({
          busy: false,
          originRef: orig.originRef,
          originRevision: orig.originRevision,
          optionStep: "workspace",
          options: wsPage.items,
          optionsRevision: wsPage.revision,
          optionsNextCursor: wsPage.nextCursor,
          reselectingTarget: true,
          error: "原工作区不可用，请重新选择工作区。",
        });
        return;
      }
      const targetPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, originRef: orig.originRef, parentOptionId: wsOpt.optionId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const targets = targetPage.items.filter((o): o is Extract<DispatchTargetOption, { kind: "target" }> => o.kind === "target");
      const matchedTarget = targets.find(t =>
        t.mode === prev.target.mode
        && t.route === prev.target.route
        && (prev.target.mode === "create" || t.sessionId === prev.target.sessionId),
      ) ?? targets.find(t => t.mode === prev.target.mode && (prev.target.mode === "create" || t.sessionId === prev.target.sessionId))
        ?? targets.find(t => t.mode === "create")
        ?? targets[0];
      if (!matchedTarget) {
        this.#patchSheet({ busy: false, error: "当前工作区无可派发目标，请检查电脑端 DSH 状态。" });
        return;
      }
      const prepOp = makeOperationId();
      if (owner) {
        const ok = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "prepare", operationId: prepOp, originRef: orig.originRef, createdAt: this.#now(),
        });
        if (!ok) throw new BotError("internal/error", "无法持久记录预览操作");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const prep = await conn.rpc("bot/dispatch/prepare", {
        schemaVersion: 1, ...topic, operationId: prepOp, originRef: orig.originRef, originRevision: orig.originRevision,
        targetRef: matchedTarget.targetRef, optionsRevision: matchedTarget.revision,
      }) as { kind: "preview"; preview: DispatchPreview };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      if (prep.kind === "preview") {
        if (!this.#applyPreview(prep.preview, orig.originRef, orig.originRevision)) return;
        const wanted = prev.choice;
        const matchModel = wanted ? prep.preview.catalog.models.find(m => m.provider === wanted.provider && m.model === wanted.model) : undefined;
        if (wanted && matchModel && (!prep.preview.choice || prep.preview.choice.provider !== wanted.provider || prep.preview.choice.model !== wanted.model)) {
          await this.reviseModel(matchModel, wanted);
        }
      }
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      const formatted = this.#formatDispatchError(error, "重新核对配置失败");
      this.#patchSheet({ busy: false, error: formatted.message, needsRefresh: formatted.needsRefresh, ...(formatted.expired ? { expired: true } : {}) });
    }
  }

  /** Open an already-created origin/preview returned by a `kind: "dispatch"` reply action. */
  async openFromActionResult(
    action: { readonly originRef: string; readonly originRevision: number; readonly previewId?: string },
    anchor?: DispatchAnchorState,
    opts?: { readonly autoOpen?: boolean; readonly expectedRevision?: number; readonly current?: () => boolean },
  ): Promise<void> {
    if (this.#confirmInFlight || (this.#sheet.unverifiedOperationId && this.#sheet.preview?.previewId === action.previewId)) return;
    if (opts?.expectedRevision !== undefined && (!action.previewId || this.#sheet.unverifiedOperationId)) return;
    if (opts?.current && !opts.current()) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const shouldOpen = opts?.autoOpen ?? !(action.previewId && this.#minimizedPreviewId === action.previewId);
    if (shouldOpen) this.#minimizedPreviewId = null;
    this.#sheet = {
      ...(opts?.expectedRevision === undefined && action.previewId && this.#sheet.preview?.previewId === action.previewId
        ? this.#sheet : INITIAL_SHEET),
      open: shouldOpen,
      busy: true,
      originRef: action.originRef,
      originRevision: action.originRevision,
      instructionExpanded: this.#sheet.instructionExpanded,
      instructionScrollY: this.#sheet.instructionScrollY,
      anchor: anchor ?? (action.originRef === this.#sheet.originRef ? this.#sheet.anchor : undefined),
    };
    this.#emit();
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      if (action.previewId) {
        const res = await conn.rpc("bot/dispatch/preview", {
          schemaVersion: 1, ...topic, previewId: action.previewId,
        }) as { preview: DispatchPreview; expired?: true };
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        if (opts?.current && !opts.current() || res.preview.previewId !== action.previewId || res.preview.originRef !== action.originRef
          || opts?.expectedRevision !== undefined && (res.preview.revision !== opts.expectedRevision || res.expired || res.preview.expiresAt <= this.#now())
          || res.preview.source && (res.preview.source.threadId !== topic.threadId || res.preview.source.spaceId !== topic.spaceId
            || res.preview.source.contextId !== topic.contextId)) {
          this.#forgetPreview();
          this.#emit();
          if (!opts?.current || opts.current()) this.#opts.onError?.("原预览已变更，请回原话题核对。");
          return;
        }
        if (!this.#applyPreview(res.preview, action.originRef, action.originRevision)) return;
        if (res.expired) this.#patchSheet({ expired: true, needsRefresh: true });
        return;
      }
      const owner = this.#opts.getOwnerKeys();
      const prepOp = makeOperationId();
      if (owner) {
        const persisted = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "prepare", operationId: prepOp, originRef: action.originRef, createdAt: this.#now(),
        });
        if (!persisted) throw new BotError("internal/error", "无法持久记录预览操作");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const prep = await conn.rpc("bot/dispatch/prepare", {
        schemaVersion: 1, ...topic, operationId: prepOp, originRef: action.originRef, originRevision: action.originRevision,
      }) as
        | { kind: "preview"; preview: DispatchPreview }
        | { kind: "select"; originRef: string; originRevision: number; page: DispatchOptionPage };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      if (prep.kind === "preview") this.#applyPreview(prep.preview, action.originRef, action.originRevision);
      else this.#patchSheet({ busy: false, reselectingTarget: false, originRef: prep.originRef, originRevision: prep.originRevision, optionStep: "host", options: prep.page.items, optionsRevision: prep.page.revision, optionsNextCursor: prep.page.nextCursor });
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      if (opts?.expectedRevision !== undefined) {
        this.#forgetPreview();
        this.#emit();
        return;
      }
      const formatted = this.#formatDispatchError(error, "打开派发核对失败");
      this.#patchSheet({ busy: false, error: formatted.message, needsRefresh: formatted.needsRefresh, ...(formatted.expired ? { expired: true } : {}) });
    }
  }

  /** Enter target re-selection mode on an existing preview without discarding instruction expand/scroll or extending expiry. */
  async startTargetReselect(): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({
      busy: true, reselectingTarget: true, optionStep: "host",
      options: [], optionsRevision: 0, optionsNextCursor: undefined,
      selectedHostId: undefined, selectedWorkspaceOptionId: undefined,
      error: undefined, modelsError: undefined, secondCheckConfirmed: false,
    });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const page = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, previewId: preview.previewId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      this.#patchSheet({
        busy: false, options: page.items, optionsRevision: page.revision, optionsNextCursor: page.nextCursor,
      });
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "读取可选电脑失败" });
    }
  }

  cancelTargetReselect(): void {
    ++this.#loadGen;
    this.#patchSheet({ busy: false, reselectingTarget: false, activePicker: null, fieldBusy: null, error: undefined });
  }

  closeFieldPicker(): void {
    this.#patchSheet({ activePicker: null, fieldBusy: null });
  }

  /** Toggle an inline single-field selector inside the unified V2 DispatchSheet without resetting other fields. */
  async openFieldPicker(field: DispatchInlinePicker): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    if (this.#sheet.activePicker === field) {
      this.#patchSheet({ activePicker: null, fieldBusy: null });
      return;
    }
    if (field === "model") {
      this.#patchSheet({ activePicker: "model", fieldBusy: null, error: undefined });
      return;
    }
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ activePicker: field, fieldBusy: field, error: undefined });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const parentOptionId =
        field === "host" ? undefined
        : field === "workspace" ? preview.target.hostId
        : `${preview.target.hostId}::${preview.target.workspaceId}`;
      const page = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1,
        ...topic,
        previewId: preview.previewId,
        ...(parentOptionId ? { parentOptionId } : {}),
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      if (field === "host") {
        this.#patchSheet({ fieldBusy: null, hostOptions: page.items });
      } else if (field === "workspace") {
        this.#patchSheet({ fieldBusy: null, workspaceOptions: page.items });
      } else {
        this.#patchSheet({ fieldBusy: null, sessionOptions: page.items });
      }
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({
        fieldBusy: null,
        error: error instanceof Error ? error.message : "加载候选项失败",
      });
    }
  }

  async #reviseToTargetOption(
    targetOption: Extract<DispatchTargetOption, { kind: "target" }>,
    scope: ScopeToken,
    gen: number,
  ): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    const conn = this.#activeConn();
    const topic = this.#topic();
    const owner = this.#opts.getOwnerKeys();
    const opId = makeOperationId();
    if (owner) {
      const ok = await this.#opts.requests.reserveDispatch({
        scope: owner.scope, login: owner.login, ...topic, namespace: "revise", operationId: opId, previewId: preview.previewId, createdAt: this.#now(),
      });
      if (!ok) throw new BotError("internal/error", "无法持久记录目标变更");
    }
    if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
    const res = await conn.rpc("bot/dispatch/revise", {
      schemaVersion: 1, ...topic, previewId: preview.previewId, operationId: opId,
      expectedRevision: preview.revision, targetRef: targetOption.targetRef, optionsRevision: targetOption.revision,
    }) as { preview: DispatchPreview };
    if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
    this.#applyPreview(res.preview, this.#sheet.originRef, this.#sheet.originRevision);
  }

  /** Switch host in place, automatically matching the same-named workspace on the new host when present (T06). */
  async switchHost(hostId: string): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview || (this.#hosts && !this.#hosts.has(hostId))) return;
    if (preview.target.hostId === hostId) {
      this.#patchSheet({ activePicker: null, fieldBusy: null });
      return;
    }
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ busy: true, activePicker: null, fieldBusy: null, error: undefined, modelsError: undefined, secondCheckConfirmed: false });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const wsPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, parentOptionId: hostId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const workspaces = wsPage.items.filter((i): i is Extract<DispatchTargetOption, { kind: "host" | "workspace" }> => i.kind === "workspace");
      const matched = workspaces.find(w => w.label.trim().toLowerCase() === preview.workspaceName.trim().toLowerCase())
        ?? (workspaces.length === 1 ? workspaces[0] : undefined);
      if (!matched) {
        this.#patchSheet({
          busy: false,
          activePicker: "workspace",
          workspaceOptions: workspaces,
          error: workspaces.length ? "目标电脑没有同名工作区，请选择工作区" : "目标电脑暂无可用工作区",
        });
        return;
      }
      const targetPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, parentOptionId: matched.optionId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const targets = targetPage.items.filter((i): i is Extract<DispatchTargetOption, { kind: "target" }> => i.kind === "target");
      const preferred = targets.find(t => t.route === preview.target.route && t.mode === "create")
        ?? targets.find(t => t.mode === "create")
        ?? targets[0];
      if (!preferred) throw new BotError("dsh/target-changed", "目标工作区暂无可用派发目标");
      this.#patchSheet({ workspaceOptions: workspaces, sessionOptions: targets });
      await this.#reviseToTargetOption(preferred, scope, gen);
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "切换电脑失败" });
    }
  }

  /** Switch workspace in place, cascading sessions and model catalog automatically (T07). */
  async switchWorkspace(workspaceOptionId: string): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    if (workspaceOptionId === `${preview.target.hostId}::${preview.target.workspaceId}`) {
      this.#patchSheet({ activePicker: null, fieldBusy: null });
      return;
    }
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ busy: true, activePicker: null, fieldBusy: null, error: undefined, modelsError: undefined, secondCheckConfirmed: false });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const targetPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, parentOptionId: workspaceOptionId,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const targets = targetPage.items.filter((i): i is Extract<DispatchTargetOption, { kind: "target" }> => i.kind === "target");
      const preferred = targets.find(t => t.route === preview.target.route && t.mode === "create")
        ?? targets.find(t => t.mode === "create")
        ?? targets[0];
      if (!preferred) throw new BotError("dsh/target-changed", "该工作区暂无可用派发目标");
      this.#patchSheet({ sessionOptions: targets });
      await this.#reviseToTargetOption(preferred, scope, gen);
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "切换工作区失败" });
    }
  }

  /** Toggle between 新建会话 and 已有会话 in place (T08). */
  async switchSessionMode(mode: "create" | "continue"): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    if (mode === "create" && preview.target.mode === "create") {
      this.#patchSheet({ activePicker: null });
      return;
    }
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ busy: mode === "create", fieldBusy: mode === "continue" ? "session" : null, activePicker: mode === "continue" ? "session" : null,
      ...(mode === "create" ? { secondCheckConfirmed: false } : {}), error: undefined });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const targetPage = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic, previewId: preview.previewId,
        parentOptionId: `${preview.target.hostId}::${preview.target.workspaceId}`,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const targets = targetPage.items.filter((i): i is Extract<DispatchTargetOption, { kind: "target" }> => i.kind === "target");
      if (mode === "create") {
        const createTarget = targets.find(t => t.route === preview.target.route && t.mode === "create")
          ?? targets.find(t => t.mode === "create");
        if (!createTarget) throw new BotError("dsh/target-changed", "当前工作区不支持新建会话");
        this.#patchSheet({ sessionOptions: targets });
        await this.#reviseToTargetOption(createTarget, scope, gen);
      } else {
        const existing = targets.filter(t => t.route === preview.target.route && t.mode === "continue");
        const fallbackExisting = existing.length ? existing : targets.filter(t => t.mode === "continue");
        this.#patchSheet({
          busy: false,
          fieldBusy: null,
          activePicker: "session",
          sessionOptions: fallbackExisting,
          error: fallbackExisting.length ? undefined : "当前工作区暂无可续发的已有会话",
        });
      }
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, fieldBusy: null, error: error instanceof Error ? error.message : "读取会话选项失败" });
    }
  }

  /** Select a specific existing session option in place (T08). */
  async switchSession(option: Extract<DispatchTargetOption, { kind: "target" }>): Promise<void> {
    if (!this.#sheet.preview) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ busy: true, activePicker: null, fieldBusy: null, error: undefined, modelsError: undefined, secondCheckConfirmed: false });
    try {
      await this.#reviseToTargetOption(option, scope, gen);
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "切换会话失败" });
    }
  }

  /** Step host -> workspace -> target while clearing downstream stale selections immediately. */
  async selectOption(option: DispatchTargetOption): Promise<void> {
    if (option.kind === "host" && this.#hosts && !this.#hosts.has(option.optionId)) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const { originRef, originRevision, preview } = this.#sheet;
    if (!originRef && !preview) return;
    if (option.kind === "host") {
      // Switching host clears workspace, session, and prior model/effort selection immediately!
      this.#patchSheet({
        busy: true, error: undefined, modelsError: undefined, warningCode: undefined, needsEffortScroll: false,
        selectedHostId: option.optionId, selectedWorkspaceOptionId: undefined,
        optionStep: "workspace", options: [], optionsNextCursor: undefined,
        secondCheckConfirmed: false,
      });
      try {
        const conn = this.#activeConn();
        const topic = this.#topic();
        const page = await conn.rpc("bot/dispatch/options", {
          schemaVersion: 1, ...topic, ...(preview ? { previewId: preview.previewId } : { originRef }),
          parentOptionId: option.optionId,
        }) as DispatchOptionPage;
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        this.#patchSheet({ busy: false, options: page.items, optionsRevision: page.revision, optionsNextCursor: page.nextCursor });
      } catch (error) {
        if (this.#handleSheetDenial(scope, gen, error)) return;
        this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "读取工作区失败" });
      }
      return;
    }
    if (option.kind === "workspace") {
      this.#patchSheet({
        busy: true, error: undefined, modelsError: undefined, warningCode: undefined, needsEffortScroll: false,
        selectedWorkspaceOptionId: option.optionId,
        optionStep: "target", options: [], optionsNextCursor: undefined,
        secondCheckConfirmed: false,
      });
      try {
        const conn = this.#activeConn();
        const topic = this.#topic();
        const page = await conn.rpc("bot/dispatch/options", {
          schemaVersion: 1, ...topic, ...(preview ? { previewId: preview.previewId } : { originRef }),
          parentOptionId: option.optionId,
        }) as DispatchOptionPage;
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        this.#patchSheet({ busy: false, options: page.items, optionsRevision: page.revision, optionsNextCursor: page.nextCursor });
      } catch (error) {
        if (this.#handleSheetDenial(scope, gen, error)) return;
        this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "读取会话列表失败" });
      }
      return;
    }

    if (option.kind !== "target") return;
    // Target selected: prepare new preview or revise existing preview (never extending expiry!).
    const targetOption = option;
    const optionsRevision = targetOption.revision;
    this.#patchSheet({ busy: true, error: undefined, modelsError: undefined, warningCode: undefined, needsEffortScroll: false, secondCheckConfirmed: false });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const opId = makeOperationId();
      if (preview) {
        if (owner) {
          const ok = await this.#opts.requests.reserveDispatch({
            scope: owner.scope, login: owner.login, ...topic, namespace: "revise", operationId: opId, previewId: preview.previewId, createdAt: this.#now(),
          });
          if (!ok) throw new BotError("internal/error", "无法持久记录目标变更");
        }
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        const res = await conn.rpc("bot/dispatch/revise", {
          schemaVersion: 1, ...topic, previewId: preview.previewId, operationId: opId,
          expectedRevision: preview.revision, targetRef: targetOption.targetRef, optionsRevision,
        }) as { preview: DispatchPreview };
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        this.#applyPreview(res.preview, originRef, originRevision);
      } else {
        if (!originRef || originRevision === undefined) throw new BotError("private/stale");
        if (owner) {
          const ok = await this.#opts.requests.reserveDispatch({
            scope: owner.scope, login: owner.login, ...topic, namespace: "prepare", operationId: opId, originRef, createdAt: this.#now(),
          });
          if (!ok) throw new BotError("internal/error", "无法持久记录预览操作");
        }
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        const prep = await conn.rpc("bot/dispatch/prepare", {
          schemaVersion: 1, ...topic, operationId: opId, originRef, originRevision,
          targetRef: targetOption.targetRef, optionsRevision,
        }) as { kind: "preview"; preview: DispatchPreview };
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        this.#applyPreview(prep.preview, originRef, originRevision);
      }
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "生成预览失败" });
    }
  }

  /** Load the next page of hosts, workspaces, or target sessions using the server cursor. */
  async loadMoreOptions(): Promise<void> {
    const { optionsNextCursor, options, optionsRevision, optionStep, selectedHostId, selectedWorkspaceOptionId, originRef, preview } = this.#sheet;
    if (!optionsNextCursor || (!originRef && !preview)) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const parentOptionId = optionStep === "workspace" ? selectedHostId : optionStep === "target" ? selectedWorkspaceOptionId : undefined;
    this.#patchSheet({ busy: true, error: undefined });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const page = await conn.rpc("bot/dispatch/options", {
        schemaVersion: 1, ...topic,
        ...(preview ? { previewId: preview.previewId } : { originRef }),
        ...(parentOptionId ? { parentOptionId } : {}),
        cursor: optionsNextCursor,
        expectedRevision: optionsRevision,
      }) as DispatchOptionPage;
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const optionKey = (item: DispatchTargetOption) => (item.kind === "target" ? `t:${item.targetRef}` : `o:${item.optionId}`);
      const seen = new Set(options.map(optionKey));
      const mergedOptions = [...options];
      for (const item of page.items) {
        const key = optionKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          mergedOptions.push(item);
        }
      }
      this.#patchSheet({
        busy: false,
        options: mergedOptions,
        optionsRevision: page.revision,
        optionsNextCursor: page.nextCursor,
      });
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "加载更多选项失败" });
    }
  }

  /** Load the next page of models via `bot/dispatch/models` while verifying revision & catalogRevision. */
  async loadMoreModels(): Promise<void> {
    const preview = this.#sheet.preview;
    const cursor = preview?.catalog.nextCursor;
    if (!preview || !cursor || this.#sheet.modelsBusy) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const expectedPreviewId = preview.previewId;
    const expectedRevision = preview.revision;
    const expectedCatalogRev = preview.catalog.catalogRevision;
    this.#patchSheet({ modelsBusy: true, modelsError: undefined });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const res = await conn.rpc("bot/dispatch/models", {
        schemaVersion: 1, ...topic,
        previewId: expectedPreviewId,
        expectedRevision,
        catalogRevision: expectedCatalogRev,
        cursor,
      }) as { catalog: DispatchPreview["catalog"] };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const livePreview = this.#sheet.preview;
      if (!livePreview || livePreview.previewId !== expectedPreviewId || livePreview.revision !== expectedRevision) return;
      if (res.catalog.catalogRevision !== expectedCatalogRev) {
        this.#patchSheet({
          modelsBusy: false,
          needsRefresh: true,
          secondCheckConfirmed: false,
          modelsError: "模型目录已更新，请重新核对配置",
        });
        return;
      }
      const seen = new Set(livePreview.catalog.models.map(m => `${m.provider}\0${m.model}`));
      const merged = [...livePreview.catalog.models];
      for (const m of res.catalog.models) {
        const key = `${m.provider}\0${m.model}`;
        if (!seen.has(key)) { seen.add(key); merged.push(m); }
      }
      this.#patchSheet({
        modelsBusy: false,
        modelsError: undefined,
        preview: {
          ...livePreview,
          catalog: {
            ...livePreview.catalog,
            models: merged,
            nextCursor: res.catalog.nextCursor,
            partial: livePreview.catalog.partial || res.catalog.partial,
          },
        },
      });
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      const stale = error instanceof BotError && error.code === "private/stale";
      this.#patchSheet({
        modelsBusy: false,
        ...(stale ? { needsRefresh: true, secondCheckConfirmed: false } : {}),
        modelsError: stale ? "模型目录游标已失效，请重新打开核对面板" : (error instanceof Error ? error.message : "加载更多模型失败"),
      });
    }
  }

  /** Re-select model or reasoning effort on the current preview (never extends expiresAt/executeBy). */
  async reviseModel(model: DispatchModelOption, choice?: DispatchModelChoice): Promise<void> {
    const preview = this.#sheet.preview;
    if (!preview) return;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ busy: true, error: undefined, modelsError: undefined, warningCode: undefined, needsEffortScroll: false, secondCheckConfirmed: false });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const opId = makeOperationId();
      if (owner) {
        const ok = await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "revise", operationId: opId, previewId: preview.previewId, createdAt: this.#now(),
        });
        if (!ok) throw new BotError("internal/error", "无法持久记录模型变更");
      }
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const res = await conn.rpc("bot/dispatch/revise", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, operationId: opId,
        expectedRevision: preview.revision,
        pick: { provider: model.provider, model: model.model, ...(choice ? { choice } : {}) },
      }) as { preview: DispatchPreview };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      let nextPreview = res.preview;
      if (
        sameTarget(preview.target, res.preview.target)
        && preview.catalog.catalogRevision === res.preview.catalog.catalogRevision
      ) {
        const seen = new Set(preview.catalog.models.map(m => `${m.provider}\0${m.model}`));
        const mergedModels = [...preview.catalog.models];
        for (const m of res.preview.catalog.models) {
          const key = `${m.provider}\0${m.model}`;
          if (!seen.has(key)) {
            seen.add(key);
            mergedModels.push(m);
          }
        }
        const nextCursor = preview.catalog.models.length >= res.preview.catalog.models.length
          ? preview.catalog.nextCursor
          : res.preview.catalog.nextCursor;
        const mergedCatalog: DispatchPreview["catalog"] = {
          ...res.preview.catalog,
          models: mergedModels,
          partial: preview.catalog.partial || res.preview.catalog.partial,
          ...(nextCursor !== undefined ? { nextCursor } : {}),
        };
        if (nextCursor === undefined) delete (mergedCatalog as { nextCursor?: string }).nextCursor;
        nextPreview = { ...res.preview, catalog: mergedCatalog };
      }
      this.#applyPreview(nextPreview, this.#sheet.originRef, this.#sheet.originRevision, { keepModelPicker: true });
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "更新模型配置失败" });
    }
  }

  #applyPreview(
    preview: DispatchPreview,
    originRef?: string,
    originRevision?: number,
    opts?: { readonly keepModelPicker?: boolean },
  ): boolean {
    const hosts = this.#loadingHosts?.gen === this.#loadGen ? this.#loadingHosts.hosts : this.#hosts;
    this.#loadingHosts = undefined;
    if (hosts && !hosts.has(preview.target.hostId)) {
      this.#forgetPreview();
      this.#emit();
      return false;
    }
    const expired = preview.expiresAt <= this.#now();
    const effortInvalid = preview.reasonCode === "effort_invalid";
    const previous = this.#sheet.preview;
    // Read-only refreshes and model pagination may keep the same preview. Never carry a check to a new binding.
    const samePreview = previous?.previewId === preview.previewId && previous.revision === preview.revision
      && previous.bindingDigest === preview.bindingDigest && previous.confirmId === preview.confirmId
      && previous.originRef === preview.originRef && previous.source?.sourceRevision === preview.source?.sourceRevision
      && previous.catalog.catalogRevision === preview.catalog.catalogRevision && previous.instruction === preview.instruction
      && sameTarget(previous.target, preview.target) && previous.pick?.provider === preview.pick?.provider && previous.pick?.model === preview.pick?.model
      && JSON.stringify(previous.choice) === JSON.stringify(preview.choice);
    this.#patchSheet({
      busy: false,
      reselectingTarget: false,
      activePicker: opts?.keepModelPicker && this.#sheet.activePicker === "model" ? "model" : null,
      fieldBusy: null,
      modelsBusy: false,
      modelsError: undefined,
      error: undefined,
      needsRefresh: expired,
      preview,
      originRef: originRef ?? preview.originRef,
      originRevision,
      expired,
      warningCode: preview.reasonCode,
      needsEffortScroll: effortInvalid,
      secondCheckConfirmed: !expired && samePreview && this.#sheet.secondCheckConfirmed,
      // Keep instructionExpanded and instructionScrollY strictly preserved!
    });
    return true;
  }

  /** Single-flight confirm with mandatory durable journal write before network call. */
  async confirm(shown = this.#sheet.preview): Promise<DispatchWireTask | null> {
    if (this.#confirmInFlight || this.#sheet.busy || this.#sheet.modelsBusy || this.#sheet.needsRefresh || this.#sheet.expired
      || this.#sheet.unverifiedOperationId || this.#sheet.reselectingTarget || this.#sheet.preview !== shown) return null;
    const { preview, secondCheckConfirmed } = this.#sheet;
    if (!preview || !preview.ready || !preview.choice || preview.expiresAt <= this.#now()) {
      this.#patchSheet({ expired: !!preview && preview.expiresAt <= this.#now(), error: "当前预览不可确认，请检查目标与思考强度" });
      return null;
    }
    if (preview.needsSecondCheck && !secondCheckConfirmed) {
      this.#patchSheet({ error: "请先勾选确认提示后再派发" });
      return null;
    }
    this.#confirmInFlight = true;
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({ confirming: true, error: undefined });
    let dispatched: string | undefined;
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const opId = makeOperationId();
      if (!owner) throw new BotError("permission/denied", "缺少登录作用域，已阻止提交");
      const persisted = await this.#opts.requests.reserveDispatch({
        scope: owner.scope, login: owner.login, ...topic, namespace: "confirm", operationId: opId, previewId: preview.previewId, createdAt: this.#now(),
      });
      if (!persisted) throw new BotError("internal/error", "无法持久记录确认操作，已阻止发送");
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return null;
      dispatched = opId;
      const res = await conn.rpc("bot/dispatch/confirm", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, confirmId: preview.confirmId,
        operationId: opId, expectedRevision: preview.revision, bindingDigest: preview.bindingDigest,
        choice: preview.choice, scope: "session",
        ...(preview.needsSecondCheck ? { secondCheckConfirmed: true as const } : {}),
      }) as { task: DispatchWireTask };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return null;
      const task = this.#visibleTask(res.task);
      this.#tasks.set(task.attemptId, task);
      const anchor = this.#sheet.anchor;
      this.#sheet = { ...INITIAL_SHEET };
      this.#emit();
      anchor?.onRestore?.();
      return task;
    } catch (error) {
      if (this.#handleSheetDenial(scope, gen, error)) return null;
      const formatted = this.#formatDispatchError(error, "派发确认失败，请查证原单后再操作");
      const unknown = dispatched && (!(error instanceof BotError) || error.code === "transport/internal" || error.code === "transport/idle-timeout"
        || error.code.endsWith("/result-unknown") || error.code === "internal/error" || error.code === "protocol/bad-frame");
      this.#patchSheet({
        confirming: false,
        secondCheckConfirmed: false,
        unverifiedOperationId: unknown ? dispatched : undefined,
        error: unknown ? "未收到派发回执，请核实原请求，避免重复派发。" : formatted.message,
        needsRefresh: !unknown && formatted.needsRefresh,
        ...(formatted.expired ? { expired: true } : {}),
      });
      return null;
    } finally {
      this.#confirmInFlight = false;
    }
  }

  /** Explicit cancel: cancels un-claimed preview on server and removes the inline pending card. */
  async dismiss(): Promise<void> {
    if (this.#sheet.unverifiedOperationId || this.#confirmInFlight) return;
    const scope = this.#captureScope();
    const { preview, originRef, originRevision, anchor } = this.#sheet;
    ++this.#loadGen;
    this.#minimizedPreviewId = null;
    this.#sheet = { ...INITIAL_SHEET, instructionExpanded: this.#sheet.instructionExpanded, instructionScrollY: this.#sheet.instructionScrollY };
    this.#emit();
    anchor?.onRestore?.();
    if (!preview && !originRef) return;
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const owner = this.#opts.getOwnerKeys();
      const opId = makeOperationId();
      if (owner) {
        await this.#opts.requests.reserveDispatch({
          scope: owner.scope, login: owner.login, ...topic, namespace: "dismiss", operationId: opId,
          ...(preview ? { previewId: preview.previewId } : { originRef }), createdAt: this.#now(),
        });
      }
      if (!this.#sameScope(scope)) return;
      if (preview) {
        await conn.rpc("bot/dispatch/dismiss", {
          schemaVersion: 1, ...topic, operationId: opId, expectedRevision: preview.revision, previewId: preview.previewId,
        });
      } else if (originRef && originRevision !== undefined) {
        await conn.rpc("bot/dispatch/dismiss", {
          schemaVersion: 1, ...topic, operationId: opId, expectedRevision: originRevision, originRef,
        });
      }
    } catch { /* Server expiry/already_claimed settles safely without re-opening or losing anchor. */ }
  }

  async inspectTask(dispatchId: string, attemptId: string, options?: { silent?: boolean }): Promise<DispatchWireTask | null> {
    if (this.#inspectingIds.has(attemptId)) return this.#tasks.get(attemptId) ?? null;
    const scope = this.#captureScope();
    const original = this.#tasks.get(attemptId);
    this.#inspectingIds.add(attemptId);
    if (!options?.silent) this.#emit();
    let notifyTask: DispatchWireTask | null = null;
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const res = await conn.rpc("bot/dispatch/inspect", { schemaVersion: 1, ...topic, dispatchId, attemptId }) as { task: DispatchWireTask };
      if (!this.#sameScope(scope)) return null;
      const prev = this.#tasks.get(attemptId);
      if (prev && (res.task.revision < prev.revision || (prev !== original && (!prev.canOpenWorkbench || res.task.revision === prev.revision)))) return prev;
      const task = this.#visibleTask(res.task);
      if (prev && task.revision > prev.revision) this.#clearAttemptCalls(attemptId);
      this.#tasks.set(attemptId, task);
      if (!prev || task.revision > prev.revision || (task.receiptMessageId && task.receiptMessageId !== prev.receiptMessageId)) notifyTask = task;
      return task;
    } catch (error) {
      if (this.#sameScope(scope)) this.#retireDeniedTask(original, error);
      if (!options?.silent && this.#sameScope(scope)) {
        this.#opts.onError?.(this.#formatDispatchError(error, "刷新任务状态失败，请稍后重试").message);
      }
      return null;
    } finally {
      this.#inspectingIds.delete(attemptId);
      if (this.#sameScope(scope)) {
        this.#emit();
        if (notifyTask) this.#opts.onTaskUpdated?.(notifyTask);
      }
    }
  }

  async loadMoreCalls(dispatchId: string, attemptId: string, explicitCursor?: string): Promise<void> {
    const task = this.#tasks.get(attemptId);
    if (!task || this.#callsBusy.get(attemptId)) return;
    const cursor = explicitCursor ?? this.#callsCursor.get(attemptId) ?? (task.actualTruncated ? `c_${task.actual?.length ?? 0}` : undefined);
    const scope = this.#captureScope();
    const expectedRevision = task.revision;
    this.#callsBusy.set(attemptId, true);
    this.#callsError.delete(attemptId);
    this.#emit();
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const res = await conn.rpc("bot/dispatch/calls", {
        schemaVersion: 1, ...topic, dispatchId, attemptId, expectedRevision, ...(cursor ? { cursor } : {}),
      }) as { items: DispatchActualCall[]; nextCursor?: string };
      if (!this.#sameScope(scope)) return;
      const liveTask = this.#tasks.get(attemptId);
      if (!liveTask || liveTask.revision !== expectedRevision) return;
      const existing = this.#extraCalls.get(attemptId) ?? [];
      const seen = new Set([
        ...(liveTask.actual ?? []).map(actualCallKey),
        ...existing.map(actualCallKey),
      ]);
      const appended = [...existing];
      for (const item of res.items) {
        const k = actualCallKey(item);
        if (!seen.has(k)) { seen.add(k); appended.push(item); }
      }
      this.#extraCalls.set(attemptId, appended);
      this.#callsCursor.set(attemptId, res.nextCursor);
      this.#callsDone.set(attemptId, !res.nextCursor);
      this.#callsBusy.set(attemptId, false);
      this.#callsError.delete(attemptId);
      this.#emit();
    } catch (error) {
      if (!this.#sameScope(scope)) return;
      const stale = error instanceof BotError && error.code === "private/stale";
      this.#callsBusy.set(attemptId, false);
      if (stale) this.#callsCursor.delete(attemptId);
      this.#callsError.set(
        attemptId,
        stale ? "任务证据已更新，请先点“重新核实”再翻页" : (error instanceof Error ? error.message : "加载调用证据失败"),
      );
      this.#emit();
    }
  }

  async inspectPersonalQueue(hostId: string, sessionId: string): Promise<DispatchPersonalInspectResult | null> {
    const scope = this.#captureScope();
    const conn = this.#activeConn();
    const topic = this.#topic();
    const res = await conn.rpc("bot/dispatch/personal/inspect", {
      schemaVersion: 1, ...topic, hostId, sessionId,
    }) as DispatchPersonalInspectResult;
    if (!this.#sameScope(scope)) return null;
    this.#personalQueue = res;
    this.#emit();
    return res;
  }

  async resolveFile(dispatchId: string, attemptId: string, fileRef: string, stillVisible = () => true): Promise<void> {
    const scope = this.#captureScope();
    const conn = this.#activeConn();
    const task = this.#tasks.get(attemptId);
    const file = task && dispatchFiles(task).find(f => f.ref === fileRef);
    if (!task || task.dispatchId !== dispatchId || !file) throw new BotError("private/stale");
    const current = () => stillVisible() && this.#sameScope(scope) && conn.isOpen() && this.#tasks.get(attemptId) === task;
    let res: DispatchResolveResult;
    try {
      res = await conn.rpc("bot/private/resolve", {
        schemaVersion: 1, ...this.#topic(), kind: "file", ref: fileRef, dispatchId, attemptId,
      }) as DispatchResolveResult;
    } catch (error) {
      if (current()) this.#retireDeniedTask(task, error);
      throw error;
    }
    if (!current()) return;
    if (res.kind !== "file" || res.hostId !== task.target.hostId || res.sessionId !== task.boundSessionId
      || res.name !== file.name) throw new BotError("confirm/not-found");
    if (!this.#opts.onOpenFile) throw new BotError("internal/error", "当前入口不支持读取交付文件");
    this.#opts.onOpenFile(res, async () => {
      if (current()) await this.openFile(dispatchId, attemptId, fileRef, stillVisible);
    }, current);
  }

  /** UI actions report errors here. Callers awaiting resolveFile retain the original RPC rejection. */
  async openFile(dispatchId: string, attemptId: string, fileRef: string, stillVisible = () => true): Promise<void> {
    const scope = this.#captureScope();
    try {
      await this.resolveFile(dispatchId, attemptId, fileRef, stillVisible);
    } catch (error) {
      if (!this.#sameScope(scope)) return;
      this.#opts.onError?.(this.#formatDispatchError(error, "无法读取交付文件，请稍后重试").message);
    }
  }

  async resolveWorkbench(attemptId: string, workbenchRef: string): Promise<void> {
    if (this.#resolvingWorkbenchId === attemptId) return;
    const task = this.#tasks.get(attemptId);
    if (!task?.canOpenWorkbench || task.workbenchRef !== workbenchRef) return;
    const scope = this.#captureScope();
    this.#resolvingWorkbenchId = attemptId;
    this.#emit();
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const res = await conn.rpc("bot/private/resolve", {
        schemaVersion: 1, ...topic, kind: "workbench", ref: workbenchRef, attemptId,
      }) as DispatchResolveResult;
      if (!this.#sameScope(scope) || !conn.isOpen() || this.#tasks.get(attemptId) !== task) return;
      if (res.kind === "workbench" && res.hostId === task.target.hostId && res.sessionId === task.boundSessionId) {
        if (!this.#opts.onOpenWorkbench) this.#opts.onError?.("当前入口不支持打开工作台会话");
        else this.#opts.onOpenWorkbench(res);
      } else {
        this.#opts.onError?.("未找到可打开的工作台会话");
      }
    } catch (error) {
      if (!this.#sameScope(scope)) return;
      this.#retireDeniedTask(task, error);
      this.#opts.onError?.(this.#formatDispatchError(error, "无法打开工作台会话，请检查电脑连接和授权").message);
    } finally {
      if (this.#resolvingWorkbenchId === attemptId) {
        this.#resolvingWorkbenchId = null;
        if (this.#sameScope(scope)) this.#emit();
      }
    }
  }

  async reconcilePending(operationId?: string): Promise<void> {
    const scope = this.#captureScope();
    const owner = this.#opts.getOwnerKeys();
    const topic = this.#opts.getTopic();
    const conn = this.#opts.getConnection();
    if (!owner || !topic || !conn || !conn.isOpen() || !supportsBotDispatchConfig(conn.context)) return;
    const entries = await this.#opts.requests.listDispatch(owner.scope);
    if (!this.#sameScope(scope)) return;
    for (const entry of entries) {
      if ((operationId && entry.operationId !== operationId) || entry.namespace !== "confirm" || entry.threadId !== topic.threadId
        || entry.spaceId !== topic.spaceId || entry.contextId !== topic.contextId) continue;
      try {
        const res = await conn.rpc("bot/private/lookup", {
          schemaVersion: 1, threadId: entry.threadId,
          ...(entry.spaceId ? { spaceId: entry.spaceId } : {}),
          ...(entry.contextId ? { contextId: entry.contextId } : {}),
          namespace: "confirm", operationId: entry.operationId,
        }) as { state: string; ref?: { kind: string; dispatchId?: string; attemptId?: string } };
        if (!this.#sameScope(scope)) return;
        if (res.state === "recorded" && res.ref?.kind === "task" && res.ref.dispatchId && res.ref.attemptId) {
          const task = await this.inspectTask(res.ref.dispatchId, res.ref.attemptId);
          // Only retire the local recovery record once inspect succeeded for the exact task in the same scope!
          if (task && this.#sameScope(scope) && task.dispatchId === res.ref.dispatchId && task.attemptId === res.ref.attemptId) {
            if (this.#sheet.unverifiedOperationId === entry.operationId) {
              const anchor = this.#sheet.anchor;
              this.#sheet = { ...INITIAL_SHEET };
              this.#emit();
              anchor?.onRestore?.();
            }
            await this.#opts.requests.retireDispatch(r => r.operationId === entry.operationId && r.scope === owner.scope);
          }
        }
      } catch { /* Keep journal entry until authoritatively resolved. */ }
    }
    // T13: If a preview exists (open OR minimized to inline card) across disconnect/reconnect,
    // re-fetch its live server state without auto-confirming or losing the user's expanded instruction.
    if (!operationId && this.#sheet.preview && !this.#sheet.busy && !this.#confirmInFlight && !this.#sheet.unverifiedOperationId) {
      const tracked = this.#sheet.preview;
      const gen = this.#loadGen;
      try {
        const refreshed = await conn.rpc("bot/dispatch/preview", {
          schemaVersion: 1, ...topic, previewId: tracked.previewId,
        }) as { preview: DispatchPreview; expired?: true };
        if (this.#sameScope(scope) && this.#loadGen === gen && this.#sheet.preview === tracked && refreshed.preview.revision >= tracked.revision) {
          if (!this.#applyPreview(refreshed.preview, this.#sheet.originRef, this.#sheet.originRevision)) return;
          if (refreshed.expired) this.#patchSheet({ expired: true, needsRefresh: true });
        }
      } catch (error) {
        if (this.#sheet.preview === tracked) this.#handleSheetDenial(scope, gen, error);
      }
    }
  }

  /** Remove a waiting personal queue item (only while waiting/paused) without destroying its session. */
  async removeWaitingPersonalItem(hostId: string, sessionId: string, itemId: string, revision: number): Promise<boolean> {
    const scope = this.#captureScope();
    try {
      const conn = this.#activeConn();
      await conn.rpc("bot/personal", { action: "remove", hostId, sessionId, id: itemId, revision });
      if (!this.#sameScope(scope)) return false;
      await this.inspectPersonalQueue(hostId, sessionId);
      return true;
    } catch {
      return false;
    }
  }
}
