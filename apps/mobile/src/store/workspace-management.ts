import { sha256 } from "@noble/hashes/sha2.js";
import { b64urlEncode, isWorkspaceOperationId, parseWorkspaceManagementArgs, parseWorkspaceManagementValue,
  platformCanonicalJson, utf8 } from "@dsh-mobile/protocol";
import type { WorkspaceArchivePreview, WorkspaceArchiveReceipt, WorkspaceManagementMethod, WorkspaceManagementValue,
  WorkspaceOperationStatus, WorkspaceManagementMethodArgsMap as Args, WorkspaceManagementMethodValueMap as Values } from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";
import { businessRecord, PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { parseControlCatalog } from "./platform-business/parsers.ts";
import { badFrame, denied, unavailable, type ActiveSessionState as Active, type PlatformBusinessState, type PlatformWorkspace } from "./platform-business/types.ts";
import type { PlatformRecentSessions } from "./platform-recent.ts";
import { platformScopeKey, type PlatformScope } from "./platform-scope.ts";

export interface WorkspaceOperation {
  readonly workspaceId: string;
  readonly operationId: string;
  readonly action: "rename" | "remove" | "reorder" | "archive";
  readonly createdAt: number;
}

const prefix = "dsh-mobile.workspace-operation.v1.";
const digest = (text: string) => b64urlEncode(sha256(utf8(text)));
const scopePrefix = (scope: PlatformScope) => `${prefix}${scope.hostId}.${digest(platformScopeKey(scope))}.`;
function operationKey(active: Active): string {
  const { platformId, platformOrigin, loginSessionId, registrationEpoch } = active.connection.subject;
  return scopePrefix(active.identity) + digest(platformCanonicalJson([
    platformId, platformOrigin, loginSessionId, registrationEpoch, active.context.principal.authEpoch,
  ]));
}

const conflict = () => new PlatformBusinessRpcError("revision/conflict");
const unknown = () => new PlatformBusinessRpcError("operation/unknown");
const storageFailure = () => new PlatformBusinessRpcError("workspace/storage");

export function matchesRegistry(info: WorkspaceManagementValue, rows: readonly PlatformWorkspace[]) {
  return rows.length === info.workspaceIds.length && rows.every((row, index) => row.workspaceId === info.workspaceIds[index])
    && rows.some(row => row.workspaceId === info.workspaceId && row.title === info.title);
}

export function archiveReady(info: WorkspaceManagementValue, plan: WorkspaceArchivePreview, now: number):
  plan is WorkspaceArchivePreview & { previewId: string; expiresAt: number } {
  return info.actions.preview && info.actions.archive && info.workspaceId === plan.workspaceId
    && info.revision === plan.revision && info.removeImpact.complete && info.removeImpact.unarchived === plan.unarchived
    && plan.complete && plan.eligible > 0 && !!plan.previewId && plan.expiresAt !== undefined && plan.expiresAt > now;
}

export function workspaceErrorMessage(error: unknown): string {
  switch (businessRecord(error)?.code) {
    case "workspace/not-found":
    case "revision/conflict": return "工作区或预览已变化，请刷新后重新选择";
    case "permission/denied": return "当前连接未获准执行此操作";
    case "workspace/storage": return "无法核实本机操作记录，请检查安全存储";
    case "workspace/refresh": return "已收到操作结果，列表尚未刷新，请核对原操作";
    case "operation/conflict":
    case "operation/unknown": return "结果待核实，请只查询原操作，不要重新提交";
    case "workspace/invalid-params":
    case "protocol/args-invalid": return "请核对工作区、名称和操作选项";
    default: return "暂时无法核实工作区状态，请检查电脑连接和权限";
  }
}

/** A single unresolved intent per binding. No titles, preview contents or request payloads on disk. */
export class WorkspaceOperations {
  private readonly storage: KeyValueStore;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStore) { this.storage = storage; }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.catch(() => {});
    return result;
  }

  read(active: Active): Promise<WorkspaceOperation | null> {
    return this.serial<WorkspaceOperation | null>(async () => {
      const raw = await this.storage.get(operationKey(active));
      if (raw === null) return null;
      const row = businessRecord(JSON.parse(raw));
      if (!row || Object.keys(row).length !== 4 || typeof row.createdAt !== "number" || !Number.isSafeInteger(row.createdAt)
        || row.createdAt <= 0 || !isWorkspaceOperationId(row.operationId) || typeof row.workspaceId !== "string"
        || (row.action !== "rename" && row.action !== "remove" && row.action !== "reorder" && row.action !== "archive")) throw storageFailure();
      parseWorkspaceManagementArgs("workspace/management/get", { workspaceId: row.workspaceId });
      return { workspaceId: row.workspaceId, operationId: row.operationId, action: row.action, createdAt: row.createdAt };
    }).catch(() => { throw storageFailure(); });
  }

  reserve(active: Active, operation: WorkspaceOperation, current: () => boolean): Promise<void> {
    return this.serial(async () => {
      const key = operationKey(active);
      if (await this.storage.get(key) !== null) throw unknown();
      if (!current()) throw unavailable();
      const raw = JSON.stringify(operation);
      try {
        await this.storage.set(key, raw);
        if (await this.storage.get(key) !== raw) throw storageFailure();
      } catch {
        // An interrupted local save precedes dispatch. Only this exact unissued intent can be cleared.
        if (await this.storage.get(key) === raw) await this.storage.delete(key);
        throw storageFailure();
      }
    });
  }

  settle(active: Active, operation: WorkspaceOperation): Promise<void> {
    return this.serial(async () => {
      const key = operationKey(active);
      const raw = await this.storage.get(key);
      if (raw === JSON.stringify(operation)) {
        await this.storage.delete(key);
        if (await this.storage.get(key) !== null) throw storageFailure();
      }
    });
  }

  retireLogin(): Promise<void> { return this.retire(prefix); }
  retireScope(scope: PlatformScope): Promise<void> { return this.retire(scopePrefix(scope)); }
  forgetHost(hostId: string): Promise<void> { return this.retire(`${prefix}${hostId}.`); }
  reconcileHosts(hostIds: readonly string[]): Promise<void> {
    const allowed = new Set(hostIds);
    return this.retire(prefix, key => !allowed.has(key.slice(prefix.length).split(".")[0]!));
  }

  private retire(start: string, matches = (_key: string) => true): Promise<void> {
    return this.serial(async () => {
      for (const key of await this.storage.keys(start)) if (key.startsWith(start) && matches(key)) await this.storage.delete(key);
    });
  }
}

interface Options {
  active(): Active | null;
  snapshot(): PlatformBusinessState;
  operations?: WorkspaceOperations;
  now(): number;
  operationId(): Promise<string>;
  refresh(): Promise<void>;
  select(workspaceId: string | null): void;
  recent?: Pick<PlatformRecentSessions, "setPreferredWorkspace" | "reconcileLists">;
}

interface Visit {
  active: Active;
  current(): boolean;
}

type WriteMethod = "workspace/reorder" | "workspace/rename/checked" | "workspace/remove/checked" | "workspace/archive/commit";
type Receipt = WorkspaceArchiveReceipt | WorkspaceOperationStatus;

export class WorkspaceManagement {
  private readonly options: Options;
  private foreground = false;
  private generation = 0;
  private request = 0;
  private reviewed?: WorkspaceManagementValue;
  private plan?: WorkspaceArchivePreview;
  private readonly visits = new WeakMap<object, Visit>();

  constructor(options: Options) { this.options = options; }

  now(): number { return this.options.now(); }

  setForeground(value: boolean): void {
    this.foreground = value;
    if (!value) this.reset();
  }

  reset(): void {
    ++this.generation;
    this.reviewed = undefined;
    this.plan = undefined;
  }

  isEnabled(): boolean {
    const { active, caps, mode } = this.options.snapshot();
    const host = this.options.active();
    return !!host && host.identity === active && host.isCurrent() && mode === "exclusive" && host.context.mode === "exclusive"
      && host.context.actions.includes("session.read") && host.context.actions.includes("session.create")
      && caps.includes("workspace/list") && caps.includes("control/catalog")
      && (caps.includes("workspace/management/get") || caps.includes("workspace/operation/status") || caps.includes("workspace/archive/status"));
  }

  private visit(): Visit {
    const active = this.options.active();
    const generation = this.generation;
    if (!active || !this.foreground || !this.isEnabled()) throw denied();
    return { active, current: () => this.generation === generation && this.options.active() === active && this.isEnabled() };
  }

  private async authorize(visit: Visit): Promise<void> {
    if (!visit.current()) throw unavailable();
    const catalog = await visit.active.rpc.request("control/catalog", {}, { isCurrent: visit.current });
    if (!visit.current()) throw unavailable();
    if (!parseControlCatalog(catalog).canManageWorkspaces) throw denied();
  }

  async canManage(): Promise<boolean> {
    if (!this.isEnabled()) return false;
    try { await this.authorize(this.visit()); return true; }
    catch (error) {
      if (error instanceof PlatformBusinessRpcError && error.code === "permission/denied") return false;
      throw error;
    }
  }

  private async rpc<M extends WorkspaceManagementMethod>(visit: Visit, method: M, args: Args[M]): Promise<Values[M]> {
    if (!visit.current() || !this.options.snapshot().caps.includes(method)) throw denied();
    const checked = parseWorkspaceManagementArgs(method, args);
    const result = await visit.active.rpc.request<WorkspaceManagementMethod>(method, checked, { isCurrent: visit.current }).catch(async error => {
      if (!("operationId" in args) && error instanceof PlatformBusinessRpcError && ["revision/conflict", "workspace/not-found"].includes(error.code)) {
        await this.reload(visit).catch(() => {});
      }
      throw error;
    });
    if (!visit.current()) throw unavailable();
    return parseWorkspaceManagementValue(method, result, checked);
  }

  private async reload(visit: Visit, removed?: string): Promise<void> {
    if (!visit.current()) throw unavailable();
    const selected = this.options.snapshot().workspaceId;
    await this.options.refresh();
    if (!visit.current()) throw unavailable();
    const { active, workspaces, workspaceId, archivedFilter, sessionId } = this.options.snapshot();
    if (!active || !workspaces) throw unavailable();
    // The ordinary directory refresh already reconciles the default, unarchived view.
    if (archivedFilter !== "hide") this.options.recent?.reconcileLists(active, null, workspaces);
    if (removed && selected === removed && workspaceId === null && sessionId === null) {
      const next = workspaces[0]?.workspaceId ?? null;
      this.options.select(next);
      this.options.recent?.setPreferredWorkspace(active, next, false);
    }
  }

  async get(workspaceId: string): Promise<WorkspaceManagementValue> {
    const visit = this.visit();
    const request = ++this.request;
    this.reviewed = undefined;
    this.plan = undefined;
    if (!this.options.snapshot().workspaces?.some(row => row.workspaceId === workspaceId)) throw denied();
    await this.authorize(visit);
    const info = await this.rpc(visit, "workspace/management/get", { workspaceId });
    if (request !== this.request || !visit.current()) throw unavailable();
    if (!matchesRegistry(info, this.options.snapshot().workspaces ?? [])) {
      await this.reload(visit);
      throw conflict();
    }
    const { caps } = this.options.snapshot();
    const change = !!this.options.operations && caps.includes("workspace/operation/status");
    const preview = info.actions.preview && caps.includes("workspace/archive/preview");
    info.actions = Object.freeze({
      rename: change && info.actions.rename && caps.includes("workspace/rename/checked"),
      remove: change && info.actions.remove && caps.includes("workspace/remove/checked"),
      reorder: change && info.actions.reorder && caps.includes("workspace/reorder"),
      preview,
      archive: preview && info.actions.archive && !!this.options.operations && caps.includes("workspace/archive/commit") && caps.includes("workspace/archive/status"),
    });
    Object.freeze(info.workspaceIds);
    Object.freeze(info.removeImpact.blockedBy);
    Object.freeze(info.removeImpact);
    this.reviewed = Object.freeze(info);
    this.visits.set(info, visit);
    return info;
  }

  async preview(workspaceId: string, includePinned: boolean): Promise<WorkspaceArchivePreview> {
    const info = this.reviewed;
    const visit = info && this.visits.get(info);
    if (!info || !visit || !info.actions.preview || info.workspaceId !== workspaceId || !matchesRegistry(info, this.options.snapshot().workspaces ?? [])) throw denied();
    const request = ++this.request;
    this.plan = undefined;
    await this.authorize(visit);
    const plan = await this.rpc(visit, "workspace/archive/preview", { workspaceId, includePinned });
    if (!visit.current() || request !== this.request || info !== this.reviewed || !matchesRegistry(info, this.options.snapshot().workspaces ?? [])) throw conflict();
    if (!info.actions.archive) {
      delete plan.previewId;
      delete plan.expiresAt;
    } else if (plan.previewId && (plan.revision !== info.revision || plan.unarchived !== info.removeImpact.unarchived)) {
      this.reviewed = undefined;
      await this.reload(visit);
      throw conflict();
    }
    Object.freeze(plan.skippedByReason);
    this.plan = Object.freeze(plan);
    return plan;
  }

  async rename(info: WorkspaceManagementValue, title: string, current?: () => boolean): Promise<void> {
    await this.submit(info, "rename", "workspace/rename/checked", { revision: info.revision, title }, current);
  }

  async remove(info: WorkspaceManagementValue, current?: () => boolean): Promise<void> {
    await this.submit(info, "remove", "workspace/remove/checked", { revision: info.revision }, current);
  }

  async reorder(info: WorkspaceManagementValue, beforeWorkspaceId?: string, current?: () => boolean): Promise<void> {
    if (beforeWorkspaceId !== undefined && !info.workspaceIds.includes(beforeWorkspaceId)) throw conflict();
    await this.submit(info, "reorder", "workspace/reorder", { orderRevision: info.orderRevision,
      ...(beforeWorkspaceId !== undefined && { beforeWorkspaceId }) }, current);
  }

  async archive(plan: WorkspaceArchivePreview, current?: () => boolean): Promise<WorkspaceArchiveReceipt> {
    const info = this.reviewed;
    if (this.plan !== plan || !info || !plan.previewId) throw denied();
    if (!archiveReady(info, plan, this.options.now())) throw conflict();
    return this.submit(info, "archive", "workspace/archive/commit", {
      previewId: plan.previewId, revision: plan.revision, includePinned: plan.includePinned,
    }, current, plan);
  }

  private async submit<M extends WriteMethod>(info: WorkspaceManagementValue, action: WorkspaceOperation["action"], method: M,
    fields: Omit<Args[M], "workspaceId" | "operationId">, current = () => true, plan?: WorkspaceArchivePreview): Promise<Values[M]> {
    const visit = this.visits.get(info);
    const journal = this.options.operations;
    if (!journal || !visit || !visit.current() || info !== this.reviewed || !info.actions[action] || !current()) throw denied();
    // Consume this exact confirmation synchronously. A second press can never enqueue another write.
    const request = ++this.request;
    this.reviewed = undefined;
    this.plan = undefined;
    const valid = () => visit.current() && current() && request === this.request && matchesRegistry(info, this.options.snapshot().workspaces ?? [])
      && (!plan || archiveReady(info, plan, this.options.now())) && this.options.snapshot().caps.includes(method)
      && this.options.snapshot().caps.includes(plan ? "workspace/archive/status" : "workspace/operation/status");
    await this.authorize(visit);
    const operationId = await this.options.operationId();
    const { workspaceId } = info;
    const args = parseWorkspaceManagementArgs(method, { workspaceId, operationId, ...fields });
    if (!valid()) throw conflict();
    const op: WorkspaceOperation = { workspaceId, operationId, action, createdAt: this.options.now() };
    await journal.reserve(visit.active, op, valid);
    if (!valid()) {
      await journal.settle(visit.active, op);
      throw conflict();
    }
    let result: Values[M];
    try {
      result = await this.rpc(visit, method, args);
      if (plan && (!("unarchivedAtPreview" in result) || result.unarchivedAtPreview !== plan.unarchived
        || result.counts.skipped < plan.unarchived - plan.eligible
        || (result.state === "completed" && result.counts.archived !== plan.eligible))) throw badFrame();
    } catch (error) {
      if (error instanceof PlatformBusinessRpcError && ["revision/conflict", "workspace/not-found", "protocol/args-invalid"].includes(error.code)) {
        await journal.settle(visit.active, op);
        await this.reload(visit).catch(() => {});
        throw error;
      }
      throw unknown();
    }
    await this.record(visit, op, result, current);
    return result;
  }

  async recover(): Promise<WorkspaceOperation | null> {
    const visit = this.visit();
    if (!this.options.operations) return null;
    await this.authorize(visit);
    const operation = await this.options.operations.read(visit.active);
    if (!visit.current()) throw unavailable();
    return operation && Object.freeze(operation);
  }

  async status(op: WorkspaceOperation, current = () => true): Promise<Receipt> {
    const visit = this.visit();
    await this.authorize(visit);
    const pending = await this.options.operations?.read(visit.active);
    if (!current() || !pending || pending.operationId !== op.operationId || pending.workspaceId !== op.workspaceId || pending.action !== op.action) throw denied();
    const args = { workspaceId: op.workspaceId, operationId: op.operationId };
    const receipt = op.action === "archive" ? await this.rpc(visit, "workspace/archive/status", args)
      : await this.rpc(visit, "workspace/operation/status", args);
    if ("action" in receipt && receipt.action !== pending.action) throw badFrame();
    await this.record(visit, pending, receipt, current);
    return receipt;
  }

  private async record(visit: Visit, op: WorkspaceOperation, result: Receipt, current: () => boolean): Promise<void> {
    // If the sheet closed after dispatch, retain the lookup key for the next visit.
    if (!visit.current() || !current()) throw unknown();
    const removed = op.action === "remove" && result.state === "completed" ? op.workspaceId : undefined;
    if (result.state !== "unknown") await this.reload(visit, removed).catch(() => { throw new PlatformBusinessRpcError("workspace/refresh"); });
    if (!visit.current() || !current()) throw unknown();
    if (result.state === "completed" || result.state === "failed" || result.state === "partial") {
      await this.options.operations?.settle(visit.active, op);
    }
    if (!visit.current()) throw unavailable();
    if ("counts" in result) this.rememberPage(visit, result);
  }

  private rememberPage(visit: Visit, page: WorkspaceArchiveReceipt): void {
    Object.freeze(page.counts);
    this.visits.set(Object.freeze(page), visit);
  }

  async archivePage(previous: WorkspaceArchiveReceipt): Promise<WorkspaceArchiveReceipt> {
    const visit = this.visits.get(previous);
    if (!visit || !previous.nextCursor) throw denied();
    await this.authorize(visit);
    const page = await this.rpc(visit, "workspace/archive/status", {
      workspaceId: previous.workspaceId, operationId: previous.operationId, cursor: previous.nextCursor,
    });
    if (page.unarchivedAtPreview !== previous.unarchivedAtPreview || page.state !== previous.state
      || platformCanonicalJson(page.counts) !== platformCanonicalJson(previous.counts)) throw conflict();
    this.rememberPage(visit, page);
    return page;
  }
}
