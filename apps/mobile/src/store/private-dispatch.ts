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

export interface DispatchAnchorState {
  readonly messageId?: string;
  readonly draftSnapshot?: string;
  readonly onRestore?: () => void;
}

export type DispatchOptionStep = "host" | "workspace" | "target";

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
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly reselectingTarget: boolean;
  readonly modelsBusy: boolean;
  readonly modelsError?: string;
  readonly error?: string;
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
  readonly onOpenFile?: (coord: Extract<DispatchResolveResult, { kind: "file" }>) => void;
  readonly onOpenWorkbench?: (coord: Extract<DispatchResolveResult, { kind: "workbench" }>) => void;
}

export class PrivateDispatchController {
  #sheet: DispatchSheetState = { ...INITIAL_SHEET };
  #tasks = new Map<string, DispatchWireTask>();
  #expanded = new Set<string>();
  #extraCalls = new Map<string, DispatchActualCall[]>();
  #callsCursor = new Map<string, string | undefined>();
  #callsDone = new Map<string, boolean>();
  #callsBusy = new Map<string, boolean>();
  #callsError = new Map<string, string | undefined>();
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

  /** Clear account/topic-scoped UI state immediately on account, logout, or thread switch. */
  reset(): void {
    ++this.#scopeGen;
    ++this.#loadGen;
    this.#confirmInFlight = false;
    this.#sheet = { ...INITIAL_SHEET };
    this.#tasks.clear();
    this.#expanded.clear();
    this.#extraCalls.clear();
    this.#callsCursor.clear();
    this.#callsDone.clear();
    this.#callsBusy.clear();
    this.#callsError.clear();
    this.#personalQueue = null;
    this.#emit();
  }

  #patchSheet(patch: Partial<DispatchSheetState>): void {
    this.#sheet = { ...this.#sheet, ...patch };
    this.#emit();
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

  setSecondCheckConfirmed(checked: boolean): void {
    this.#patchSheet({ secondCheckConfirmed: checked });
  }

  toggleTaskExpanded(attemptId: string): void {
    if (this.#expanded.has(attemptId)) this.#expanded.delete(attemptId);
    else this.#expanded.add(attemptId);
    this.#emit();
  }

  /** Ingest task updates from `bot/private/records` monotonically without collapsing expanded cards. */
  ingestTasks(tasks: readonly DispatchWireTask[]): void {
    let changed = false;
    for (const next of tasks) {
      const prev = this.#tasks.get(next.attemptId);
      if (!prev || next.revision > prev.revision) {
        if (prev && next.revision > prev.revision) this.#clearAttemptCalls(next.attemptId);
        this.#tasks.set(next.attemptId, next);
        changed = true;
      }
    }
    if (changed) this.#emit();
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
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    const preservedExpanded = this.#sheet.instructionExpanded;
    const preservedScrollY = this.#sheet.instructionScrollY;
    this.#patchSheet({
      ...INITIAL_SHEET,
      open: true,
      busy: true,
      instructionExpanded: preservedExpanded,
      instructionScrollY: preservedScrollY,
      anchor,
    });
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "加载派发选项失败" });
    }
  }

  /** Open an already-created origin/preview returned by a `kind: "dispatch"` reply action. */
  async openFromActionResult(
    action: { readonly originRef: string; readonly originRevision: number; readonly previewId?: string },
    anchor?: DispatchAnchorState,
  ): Promise<void> {
    const scope = this.#captureScope();
    const gen = ++this.#loadGen;
    this.#patchSheet({
      ...INITIAL_SHEET,
      open: true,
      busy: true,
      originRef: action.originRef,
      originRevision: action.originRevision,
      instructionExpanded: this.#sheet.instructionExpanded,
      instructionScrollY: this.#sheet.instructionScrollY,
      anchor,
    });
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      if (action.previewId) {
        const res = await conn.rpc("bot/dispatch/preview", {
          schemaVersion: 1, ...topic, previewId: action.previewId,
        }) as { preview: DispatchPreview; expired?: true };
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
        this.#applyPreview(res.preview, action.originRef, action.originRevision);
        if (res.expired) this.#patchSheet({ expired: true });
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "打开派发核对失败" });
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "读取可选电脑失败" });
    }
  }

  cancelTargetReselect(): void {
    ++this.#loadGen;
    this.#patchSheet({ busy: false, reselectingTarget: false, error: undefined });
  }

  /** Step host -> workspace -> target while clearing downstream stale selections immediately. */
  async selectOption(option: DispatchTargetOption): Promise<void> {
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
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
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
        if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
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
          modelsError: "模型目录已更新，请更换目标或重新打开核对面板",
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
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      const stale = error instanceof BotError && error.code === "private/stale";
      this.#patchSheet({
        modelsBusy: false,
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
    this.#patchSheet({ busy: true, error: undefined, modelsError: undefined, warningCode: undefined, needsEffortScroll: false });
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
      this.#applyPreview(nextPreview, this.#sheet.originRef, this.#sheet.originRevision);
    } catch (error) {
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return;
      this.#patchSheet({ busy: false, error: error instanceof Error ? error.message : "更新模型配置失败" });
    }
  }

  #applyPreview(preview: DispatchPreview, originRef?: string, originRevision?: number): void {
    const expired = preview.expiresAt <= this.#now();
    const effortInvalid = preview.reasonCode === "effort_invalid";
    this.#patchSheet({
      busy: false,
      reselectingTarget: false,
      modelsBusy: false,
      modelsError: undefined,
      preview,
      originRef: originRef ?? preview.originRef,
      originRevision,
      expired,
      warningCode: preview.reasonCode,
      needsEffortScroll: effortInvalid,
      // Keep instructionExpanded and instructionScrollY strictly preserved!
    });
  }

  /** Single-flight confirm with mandatory durable journal write before network call. */
  async confirm(): Promise<DispatchWireTask | null> {
    if (this.#confirmInFlight) return null;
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
      const res = await conn.rpc("bot/dispatch/confirm", {
        schemaVersion: 1, ...topic, previewId: preview.previewId, confirmId: preview.confirmId,
        operationId: opId, expectedRevision: preview.revision, bindingDigest: preview.bindingDigest,
        choice: preview.choice, scope: "session",
        ...(preview.needsSecondCheck ? { secondCheckConfirmed: true as const } : {}),
      }) as { task: DispatchWireTask };
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return null;
      this.#tasks.set(res.task.attemptId, res.task);
      this.#expanded.add(res.task.attemptId);
      const anchor = this.#sheet.anchor;
      this.#sheet = { ...INITIAL_SHEET };
      this.#emit();
      anchor?.onRestore?.();
      return res.task;
    } catch (error) {
      if (!this.#sameScope(scope) || gen !== this.#loadGen) return null;
      this.#patchSheet({
        confirming: false,
        error: error instanceof Error ? error.message : "派发确认失败，请查证原单后再操作",
      });
      return null;
    } finally {
      this.#confirmInFlight = false;
    }
  }

  /** Cancel/back/swipe/backdrop dismissal: cancels un-claimed preview and restores original anchor & draft. */
  async dismiss(): Promise<void> {
    const scope = this.#captureScope();
    const { preview, originRef, originRevision, anchor } = this.#sheet;
    ++this.#loadGen;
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

  async inspectTask(dispatchId: string, attemptId: string): Promise<DispatchWireTask | null> {
    const scope = this.#captureScope();
    try {
      const conn = this.#activeConn();
      const topic = this.#topic();
      const res = await conn.rpc("bot/dispatch/inspect", { schemaVersion: 1, ...topic, dispatchId, attemptId }) as { task: DispatchWireTask };
      if (!this.#sameScope(scope)) return null;
      const prev = this.#tasks.get(attemptId);
      if (!prev || res.task.revision > prev.revision) {
        if (prev && res.task.revision > prev.revision) this.#clearAttemptCalls(attemptId);
        this.#tasks.set(attemptId, res.task);
        this.#emit();
      } else if (res.task.revision === prev.revision) {
        this.#tasks.set(attemptId, res.task);
        this.#emit();
      }
      return res.task;
    } catch {
      return null;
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

  async resolveFile(dispatchId: string, attemptId: string, fileRef: string): Promise<void> {
    const scope = this.#captureScope();
    const conn = this.#activeConn();
    const topic = this.#topic();
    const res = await conn.rpc("bot/private/resolve", {
      schemaVersion: 1, ...topic, kind: "file", ref: fileRef, dispatchId, attemptId,
    }) as DispatchResolveResult;
    if (!this.#sameScope(scope)) return;
    if (res.kind === "file") this.#opts.onOpenFile?.(res);
  }

  async resolveWorkbench(attemptId: string, workbenchRef: string): Promise<void> {
    const scope = this.#captureScope();
    const conn = this.#activeConn();
    const topic = this.#topic();
    const res = await conn.rpc("bot/private/resolve", {
      schemaVersion: 1, ...topic, kind: "workbench", ref: workbenchRef, attemptId,
    }) as DispatchResolveResult;
    if (!this.#sameScope(scope)) return;
    if (res.kind === "workbench") this.#opts.onOpenWorkbench?.(res);
  }

  async reconcilePending(): Promise<void> {
    const scope = this.#captureScope();
    const owner = this.#opts.getOwnerKeys();
    const topic = this.#opts.getTopic();
    const conn = this.#opts.getConnection();
    if (!owner || !topic || !conn || !conn.isOpen() || !supportsBotDispatchConfig(conn.context)) return;
    const entries = await this.#opts.requests.listDispatch(owner.scope);
    if (!this.#sameScope(scope)) return;
    for (const entry of entries) {
      if (entry.namespace !== "confirm" || entry.threadId !== topic.threadId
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
            await this.#opts.requests.retireDispatch(r => r.operationId === entry.operationId && r.scope === owner.scope);
          }
        }
      } catch { /* Keep journal entry until authoritatively resolved. */ }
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
