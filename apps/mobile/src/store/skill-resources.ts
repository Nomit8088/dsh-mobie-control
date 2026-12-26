/**
 * Gateway Skill resources for the current account, shown inside the managed-skill entry.
 *
 * - One in-flight request at a time; every entry point returns while busy, so double taps are ignored.
 * - Lifecycle writes are preview → user confirmation → commit with a new operationId, the item's
 *   revision and the preview's confirmationId. An expired confirmation is never sent.
 * - A commit whose response is lost keeps `{ method, operationId }` for `status` reconciliation and
 *   is never resubmitted with another operationId.
 * - Results are dropped when the login, registration, Gateway origin, client generation or the
 *   attached view changed while the request was in flight.
 */
import type { SkillDiff, SkillLibraryHostHealth, SkillRemoval, SkillRequestMap, SkillResponseMap, SkillStatus, SkillSummary, SkillTrack } from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformAccountFailure, PlatformAccountResult } from "../agent/platform-account-wire.ts";
import { skillListHasLifecycle, type AppSkillCommitMethod, type AppSkillMethod, type SkillResourceReply } from "../agent/skill-resources.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { botCacheOwnerKey, type BotCacheRegistration } from "./bot-cache.ts";
import { skillActionAllowed, type SkillLifecycleAction } from "./skill-resources-view.ts";

export type { SkillLifecycleAction } from "./skill-resources-view.ts";

const LIST_PAGE_LIMIT = 50;
const LIST_MAX_PAGES = 10;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface SkillConfirmation {
  readonly action: SkillLifecycleAction;
  readonly skillName: string;
  readonly expectedRevision: number;
  readonly confirmationId: string;
  readonly expiresAt: number;
  readonly diff: SkillDiff;
  readonly expired: boolean;
}

/** A commit whose result is unknown. Only `status` with this exact method and operationId may settle it. */
export interface SkillPendingCheck {
  readonly method: AppSkillCommitMethod;
  readonly operationId: string;
  readonly skillName: string;
}

export interface SkillResourcesSnapshot {
  readonly status: "idle" | "loading" | "ready" | "unsupported" | "error";
  readonly accountId: string | null;
  readonly items: readonly SkillSummary[];
  /** False when this Gateway predates lifecycle writes. Actions are hidden. */
  readonly lifecycle: boolean;
  readonly busy: boolean;
  readonly confirmation: SkillConfirmation | null;
  readonly pendingCheck: SkillPendingCheck | null;
  readonly message: string | null;
  readonly notice: string | null;
  /**
   * Present only while the Gateway reports personal library mode (`library: true` in the list body).
   * Items are then only personal skills, and the view hides copies, upstream, tracking, version switches and per-target actions.
   */
  readonly library?: true;
  /** Redacted per-host personal-library health snapshots, kept only while `library` is true. */
  readonly hostsHealth?: readonly SkillLibraryHostHealth[];
}

export const EMPTY_SKILL_RESOURCES: SkillResourcesSnapshot = {
  status: "idle", accountId: null, items: [], lifecycle: false, busy: false, confirmation: null, pendingCheck: null, message: null, notice: null,
};

export interface SkillResourcesOptions {
  readonly account: Pick<PlatformAccountClient, "getAuthorizedSession" | "currentGeneration"> & Partial<Pick<PlatformAccountClient, "skillResource">>;
  readonly crypto: Pick<DeviceCrypto, "randomBytes">;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

const DONE: Record<AppSkillCommitMethod, string> = { remove: "已在本机卸载", restore: "已恢复", rollback: "已切换版本", track: "已处理上游更新" };

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** A 4xx means the Gateway rejected the request. Anything else may have been applied. */
function definitive(failure: PlatformAccountFailure): boolean {
  if (failure.error === "invalid-input" || failure.error === "not-logged-in") return true;
  return failure.status !== undefined && failure.status >= 400 && failure.status < 500;
}

function commitMethod(action: SkillLifecycleAction): AppSkillCommitMethod {
  return action.kind;
}

type PreviewChange = SkillRemoval | SkillTrack | { skillId: string; releaseId: string };

function previewChange(action: SkillLifecycleAction): PreviewChange {
  switch (action.kind) {
    case "remove": case "restore": return { skillId: action.skillId, mode: "local", targetId: action.targetId };
    case "rollback": return { skillId: action.skillId, releaseId: action.releaseId };
    case "track": return { skillId: action.skillId, upstreamReleaseId: action.upstreamReleaseId, decision: action.decision };
  }
}

function commitBody(c: SkillConfirmation, operationId: string): SkillRequestMap[AppSkillCommitMethod] {
  const base = { operationId, expectedRevision: c.expectedRevision, confirmationId: c.confirmationId };
  return { ...base, ...previewChange(c.action) } as SkillRequestMap[AppSkillCommitMethod];
}

interface Run {
  readonly controller: AbortController;
  readonly scope: number;
  readonly ownerKey: string | null;
  readonly signal: AbortSignal;
  readonly current: () => boolean;
}

export class SkillResourcesStore {
  private readonly options: SkillResourcesOptions;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private snapshot: SkillResourcesSnapshot = EMPTY_SKILL_RESOURCES;
  private registration: BotCacheRegistration | null = null;
  private ownerKey: string | null = null;
  private scope = 0;
  private view = 0;
  private viewKey: object | null = null;
  private request: AbortController | null = null;
  private commit: SkillPendingCheck | null = null;
  private unsupportedWrites = false;

  constructor(options: SkillResourcesOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  readonly getSnapshot = (): SkillResourcesSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(patch: Partial<SkillResourcesSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  /** Called whenever the login or phone registration changes. Clears everything, including unsettled commits. */
  reset(registration: BotCacheRegistration | null): void {
    this.scope++;
    this.view++;
    this.abort(false);
    this.registration = registration;
    const owner = this.options.account.getAuthorizedSession();
    this.ownerKey = registration && owner ? botCacheOwnerKey(owner) : null;
    this.unsupportedWrites = false;
    this.snapshot = { ...EMPTY_SKILL_RESOURCES, accountId: this.ownerKey ? owner?.accountId ?? null : null };
    this.publish({});
    if (this.viewKey) void this.load(true);
  }

  /** Binds the section to one mounted view. A new key or the returned release drops in-flight results. */
  attach(key: object): () => void {
    if (this.viewKey !== key) {
      this.view++;
      this.abort(true);
      this.viewKey = key;
      this.publish({ confirmation: null, busy: false, message: null, notice: null });
      void this.refresh();
    }
    return () => {
      if (this.viewKey !== key) return;
      this.view++;
      this.abort(true);
      this.viewKey = null;
      const { hostsHealth: _previousHealth, ...rest } = this.snapshot;
      this.snapshot = rest;
      this.publish({ items: [], status: "idle", confirmation: null, busy: false, message: null, notice: null });
    };
  }

  /** Stops the in-flight request. An unsettled commit in the same scope becomes a pending check. */
  private abort(keepCommit: boolean): void {
    const commit = this.commit;
    this.commit = null;
    this.request?.abort();
    this.request = null;
    if (keepCommit && commit) this.publish({ pendingCheck: commit });
  }

  private sameOwner(ownerKey: string | null): boolean {
    const owner = this.options.account.getAuthorizedSession();
    return ownerKey !== null && ownerKey === this.ownerKey && !!owner && botCacheOwnerKey(owner) === ownerKey;
  }

  private begin(clear: boolean): Run | null {
    const registration = this.registration;
    if (this.snapshot.busy || !this.viewKey || !registration || !this.sameOwner(this.ownerKey) || !this.options.account.skillResource) return null;
    const scope = this.scope, view = this.view, ownerKey = this.ownerKey;
    const generation = this.options.account.currentGeneration();
    const controller = new AbortController();
    this.request = controller;
    this.publish(clear ? { busy: true, message: null, notice: null } : { busy: true });
    // A timeout aborts the signal but keeps this run current, so a commit becomes a pending check.
    const current = () => this.request === controller && scope === this.scope && view === this.view && this.registration === registration
      && this.sameOwner(ownerKey) && platformGenerationMatches(generation, this.options.account.currentGeneration());
    return { controller, scope, ownerKey, current, signal: controller.signal };
  }

  /** Ends a run. A run superseded by `attach`, a release or `reset` was already settled by `abort`. */
  private finish(run: Run): void {
    if (this.request !== run.controller) return;
    this.request = null;
    const commit = this.commit;
    this.commit = null;
    const keep = !!commit && run.scope === this.scope && this.sameOwner(run.ownerKey);
    if (this.snapshot.busy || keep) this.publish({ busy: false, ...(keep ? { pendingCheck: commit } : {}) });
  }

  private async call<M extends AppSkillMethod>(method: M, body: SkillRequestMap[M], signal: AbortSignal)
    : Promise<PlatformAccountResult<SkillResourceReply<SkillResponseMap[M]>>> {
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // Bounds the proof challenge and the request together. The transport also enforces timeoutMs per hop.
    const timer = setTimeout(() => { if (this.request?.signal === signal) this.request.abort(); }, timeoutMs * 2);
    try {
      return await this.options.account.skillResource!(method, this.registration!.registrationId, body, { signal, timeoutMs });
    } finally {
      clearTimeout(timer);
    }
  }

  private async operationId(): Promise<string> {
    return `operation_${hex(await this.options.crypto.randomBytes(16))}`;
  }

  refresh(): Promise<void> {
    return this.load(true);
  }

  private async load(clear: boolean): Promise<void> {
    if (!this.options.account.skillResource) {
      if (this.snapshot.status !== "unsupported") {
        const { hostsHealth: _previousHealth, ...rest } = this.snapshot;
        this.snapshot = rest;
        this.publish({ status: "unsupported", items: [] });
      }
      return;
    }
    const run = this.begin(clear);
    if (!run) return;
    if (this.snapshot.status !== "ready") this.publish({ status: "loading" });
    const items: SkillSummary[] = [];
    let latestHostsHealth: readonly SkillLibraryHostHealth[] | undefined;
    let cursor: string | undefined;
    let library = true;
    try {
      for (let page = 0; page < LIST_MAX_PAGES; page++) {
        const result = await this.call("list", { limit: LIST_PAGE_LIMIT, ...(cursor ? { cursor } : {}) }, run.signal);
        if (!run.current()) return;
        if (!result.ok) {
          const denied = result.status === 403;
          const nextStatus = denied || !this.snapshot.items.length ? "error" : "ready";
          if (nextStatus === "error") {
            const { hostsHealth: _previousHealth, ...rest } = this.snapshot;
            this.snapshot = rest;
          }
          this.publish({ busy: false, status: nextStatus, ...(denied ? { items: [], confirmation: null } : {}),
            message: denied ? "当前账号无权读取技能。" : "暂时无法读取技能，请稍后重试。" });
          return;
        }
        if (!result.value.supported) {
          const { hostsHealth: _previousHealth, ...rest } = this.snapshot;
          this.snapshot = rest;
          this.publish({ busy: false, status: "unsupported", items: [], confirmation: null });
          return;
        }
        const body = result.value.value;
        items.push(...body.items);
        library &&= body.library === true;
        if (body.library === true && Array.isArray(body.hostsHealth)) {
          latestHostsHealth = [...body.hostsHealth];
        }
        cursor = body.nextCursor;
        if (!cursor) break;
      }
      const shown = library ? items.filter(item => item.ownerKind === "personal") : items;
      const hostsHealth = library && latestHostsHealth?.length ? latestHostsHealth : undefined;
      const { library: _previous, hostsHealth: _previousHealth, ...rest } = this.snapshot;
      this.snapshot = rest;
      this.publish({ busy: false, status: "ready", items: shown, lifecycle: !this.unsupportedWrites && skillListHasLifecycle(shown),
        ...(library ? { library: true as const } : {}), ...(hostsHealth ? { hostsHealth } : {}) });
    } finally {
      this.finish(run);
    }
  }

  /** Requests a confirmation for one action the current list still allows. */
  async preview(action: SkillLifecycleAction): Promise<void> {
    const { items, lifecycle, pendingCheck, accountId, library } = this.snapshot;
    const item = items.find(entry => entry.skillId === action.skillId);
    if (!lifecycle || pendingCheck || !item || !accountId || !skillActionAllowed(item, accountId, action, library === true)) return;
    const run = this.begin(true);
    if (!run) return;
    try {
      const body = { operationId: await this.operationId(), expectedRevision: item.revision, action: action.kind, change: previewChange(action) } as SkillRequestMap["preview"];
      if (!run.current()) return;
      const result = await this.call("preview", body, run.signal);
      if (!run.current()) return;
      if (!result.ok) {
        await this.writeFailed(result, "暂时无法预览，请稍后重试。");
        return;
      }
      if (!result.value.supported) return this.writesUnsupported();
      const { confirmationId, expiresAt, diff } = result.value.value;
      this.publish({ busy: false, confirmation: { action, skillName: item.name, expectedRevision: item.revision, confirmationId, expiresAt, diff, expired: false } });
    } finally {
      this.finish(run);
    }
  }

  cancelConfirmation(): void {
    if (!this.snapshot.busy && this.snapshot.confirmation) this.publish({ confirmation: null, message: null });
  }

  async confirm(): Promise<void> {
    const confirmation = this.snapshot.confirmation;
    if (!confirmation || confirmation.expired || this.snapshot.busy || this.snapshot.pendingCheck) return;
    if (this.now() >= confirmation.expiresAt) {
      this.publish({ confirmation: { ...confirmation, expired: true }, message: "确认已过期，请重新预览。" });
      return;
    }
    const run = this.begin(true);
    if (!run) return;
    const method = commitMethod(confirmation.action);
    try {
      const operationId = await this.operationId();
      if (!run.current()) return;
      const pending: SkillPendingCheck = { method, operationId, skillName: confirmation.skillName };
      this.commit = pending;
      const result = await this.call(method, commitBody(confirmation, operationId), run.signal);
      // A stale result is dropped. `abort` already kept the operation for reconciliation when needed.
      if (!run.current() || this.commit !== pending) return;
      this.commit = null;
      if (!result.ok) {
        if (definitive(result)) {
          await this.writeFailed(result, "操作未完成，请稍后重试。");
          return;
        }
        this.publish({ busy: false, confirmation: null, pendingCheck: pending, message: "结果未知，请核对原操作。" });
        return;
      }
      if (!result.value.supported) return this.writesUnsupported();
      this.publish({ busy: false, confirmation: null, notice: DONE[method] });
    } finally {
      this.finish(run);
    }
    await this.load(false);
  }

  /** Reads the original operation by method and operationId. Never resubmits it. */
  async reconcile(): Promise<void> {
    const pending = this.snapshot.pendingCheck;
    if (!pending) return;
    const run = this.begin(true);
    if (!run) return;
    let reload = false;
    try {
      const result = await this.call("status", { method: pending.method, operationId: pending.operationId }, run.signal);
      if (!run.current() || this.snapshot.pendingCheck !== pending) return;
      if (!result.ok) {
        if (result.status === 403) {
          this.publish({ busy: false, pendingCheck: null, items: [], confirmation: null, message: "权限已变更，无法核对原操作。" });
          reload = true;
        } else {
          this.publish({ busy: false, message: "暂时无法核对，请稍后重试。" });
        }
        return;
      }
      if (!result.value.supported) {
        this.publish({ busy: false, message: "当前 Gateway 不支持核对原操作。" });
        return;
      }
      const status: SkillStatus = result.value.value;
      reload = status.state !== "pending";
      switch (status.state) {
        case "succeeded": this.publish({ busy: false, pendingCheck: null, notice: `原操作已完成：${DONE[pending.method]}` }); break;
        case "failed": this.publish({ busy: false, pendingCheck: null, message: "原操作未完成。" }); break;
        case "pending": this.publish({ busy: false, notice: "原操作仍在处理，请稍后再核对。" }); break;
        default: this.publish({ busy: false, pendingCheck: null, notice: "原操作未生效，可重新操作。" });
      }
    } finally {
      this.finish(run);
    }
    if (reload) await this.load(false);
  }

  private writesUnsupported(): void {
    this.unsupportedWrites = true;
    this.publish({ busy: false, lifecycle: false, confirmation: null, message: "当前 Gateway 不支持此操作。" });
  }

  private async writeFailed(failure: PlatformAccountFailure, fallback: string): Promise<void> {
    let message = fallback;
    let reload = false;
    if (failure.status === 403) {
      // Permission changed, or the confirmation was used or expired. Stale rows must not stay actionable.
      this.publish({ items: [] });
      message = "权限或确认已失效，已重新读取。";
      reload = true;
    } else if (failure.status === 409) {
      message = failure.code === "operation/conflict" ? "操作编号冲突，请重新预览。" : "技能已更新，请重新预览。";
      reload = true;
    } else if (failure.status === 401 || failure.error === "unauthorized") {
      message = "登录已失效，请重新登录。";
    }
    this.publish({ busy: false, confirmation: null, message });
    if (reload) await this.load(false);
  }
}
