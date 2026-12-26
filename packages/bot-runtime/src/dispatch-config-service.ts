/**
 * CET-055 Runtime orchestration service for model & reasoning-effort selection
 * prior to Bot → DSH dispatch (both ordinary and personal queue routes).
 *
 * Strictly separates:
 *   select target -> read-only catalog preview -> revise -> atomic confirm -> phased execution -> read-only inspect/calls/resolve.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DISPATCH_RECEIPTS,
  BOT_DISPATCH_ACTUAL_MAX_INLINE,
  BOT_DISPATCH_CATALOG_MAX_PAGE,
  BotError,
  computeDispatchBindingDigest,
  isBotDispatchConfigMethod,
  parseBotDispatchConfigResult,
  parseBotDispatchConfigRpcArgs,
  platformCanonicalJson,
  type BotDispatchConfigMethod,
  type BotDispatchLookupArgs,
  type BotDispatchLookupResult,
  type BotDispatchReceiptMeta,
  type BotDispatchReceiptMilestone,
  type BotDispatchRoute,
  type BotPrivateSource,
  type BotPrivateTopic,
  type DispatchCatalog,
  type DispatchModelChoice,
  type DispatchModelOption,
  type DispatchOptionPage,
  type DispatchPreview,
  type DispatchTarget,
  type DispatchTargetOption,
  type DispatchWireTask,
  type DshDispatchChangedEvent,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex, type BotAuthenticatedSession, type BotSessionActor } from "./admission.ts";
import type { BotDshDispatch, DshDispatchWatchHandle } from "./dsh-dispatch.ts";
import {
  dispatchOwnerKey,
  dispatchTopicKey,
  newDispatchOpaqueId,
  type DispatchOwner,
  type StoredFileCoord,
  type StoredIntent,
  type StoredOrigin,
  type StoredPreview,
} from "./dispatch-config-ledger.ts";
import type { BotLedger } from "./ledger.ts";
import { verifyPersonalHumanSource, type PersonalConfigConsumerHooks, type PersonalDispatchBinding } from "./personal-queue.ts";

const sha256 = (value: string) => nodeSha256Hex(Buffer.from(value));
export const DISPATCH_CONTEXT_RULES = "Rules: For progress, status, results or deliverable lists of a verified terminal task (result=succeeded and verification=matched, or verified failed/cancelled/interrupted), answer directly from the ledger without calling `bot_dsh_read`. Read only for running or unverified tasks (e.g. pending), or explicit requests for live session details or logs. NEVER claim a task is complete unless result=succeeded and verification=matched. NEVER call `bot_dsh_dispatch` again for an existing dispatch unless the user explicitly asks to start a new dispatch or retry after confirming.";

const PREVIEW_TTL_MS = 10 * 60_000;
const PERSONAL_EXECUTE_TTL_MS = 30 * 60_000;
const OPTION_TTL_MS = 10 * 60_000;

export function dispatchConfigEnabled(session: BotAuthenticatedSession): boolean {
  return !session.groupScope && session.context.dispatchConfig === true
    && session.context.negotiatedCaps.includes(BOT_CAP_DISPATCH_CONFIG);
}

export function dispatchReceiptsEnabled(session: BotAuthenticatedSession): boolean {
  return dispatchConfigEnabled(session)
    && session.context.negotiatedCaps.includes(BOT_CAP_DISPATCH_RECEIPTS);
}

export interface PersistedUserMessage {
  readonly text: string;
  readonly hasAttachments: boolean;
  readonly isQuoteEnvelope: boolean;
  readonly sourceKind: "user" | "action" | "assistant" | "system";
  readonly revision: number;
}

export interface PendingCoordDispatchInfo {
  readonly confirmId: string;
  readonly source: BotPrivateSource;
  readonly target: DispatchTarget;
  readonly hostName: string;
  readonly workspaceName: string;
  readonly sessionName?: string;
  readonly instruction: string;
  readonly expiresAt: number;
  readonly planGoalId?: string;
  readonly planItemId?: string;
}

export interface DispatchConfigServiceDeps {
  readonly ledger: BotLedger;
  readonly dsh: BotDshDispatch;
  readonly canStartWork?: () => boolean;
  readonly admission: {
    checkRuntimeAccess(session: BotAuthenticatedSession): { allowed: true; policy: { policyRevision: number; expiresAt: number } } | { allowed: false; code: string };
    getBotConfig?(botId: string): { ownerAccountId: string } | undefined;
  };
  readonly now?: () => number;
  /** Re-read authentic persisted user message text from Mastra store (never trust model text). */
  readonly readUserMessage?: (scope: { botId: string; accountId: string; threadId: string }, turnId: string, userMessageId: string) => PersistedUserMessage | null;
  /** Read an existing pending coord dispatch for `origin(kind:"pending")` without altering it. */
  readonly readPendingDispatch?: (session: BotAuthenticatedSession, threadId: string, confirmId: string) => PendingCoordDispatchInfo | null;
  /** Claim/invalidate a legacy coord pending dispatch inside the confirm/dismiss flow. */
  readonly settlePendingDispatch?: (confirmId: string, outcome: "claimed" | "denied" | "settled" | "unknown", now: number) => void;
  /** Optional check for whether account has CET-055 enforced even on sockets without the cap. */
  readonly accountDispatchConfigEnabled?: (accountId: string) => boolean;
  /** Push `bot/private/changed(kind:"task")` after committed intent updates. */
  readonly onTaskChanged?: (intent: StoredIntent) => void;
  /** Push `bot/private/changed(kind:"preview")` when a natural-language dispatch opens the sheet. */
  readonly onDispatchPreview?: (notice: { ownerKey: string; threadId: string; originRef: string; originRevision: number; previewId: string }) => void;
  /** Persist a controlled zero-LLM follow-up receipt message once per `(attemptId, milestone)`. */
  readonly onReceiptMilestone?: (info: {
    readonly owner: DispatchOwner;
    readonly session: BotAuthenticatedSession;
    readonly intent: StoredIntent;
    readonly milestone: BotDispatchReceiptMilestone;
    readonly messageId: string;
    readonly text: string;
    readonly meta: BotDispatchReceiptMeta;
    readonly at: number;
  }) => Promise<boolean> | boolean | Promise<void> | void;
  /** Emit a deduplicated, zero-content push notification once per `(attemptId, milestone)`. */
  readonly onDispatchNotification?: (info: {
    readonly session: BotAuthenticatedSession;
    readonly intent: StoredIntent;
    readonly milestone: BotDispatchReceiptMilestone;
    readonly at: number;
  }) => Promise<void> | void;
}

type StoredTargetChoice = {
  target: DispatchTarget;
  hostName: string;
  workspaceName: string;
  sessionName?: string;
};

function makeTopic(args: BotPrivateTopic): BotPrivateTopic {
  return {
    threadId: args.threadId,
    ...(args.spaceId ? { spaceId: args.spaceId } : {}),
    ...(args.contextId ? { contextId: args.contextId } : {}),
  };
}

function ownerOf(session: BotSessionActor): DispatchOwner {
  return { nodeId: session.nodeId, accountId: session.accountId, botId: session.botId };
}

function isPersonalOwner(admission: DispatchConfigServiceDeps["admission"], session: BotSessionActor): boolean {
  const cfg = admission.getBotConfig?.(session.botId);
  return !session.groupScope && session.context.personal === true && (!cfg || cfg.ownerAccountId === session.accountId);
}

function findRecommendedEntry(
  catalog: DispatchCatalog,
  recommended: { readonly provider?: string; readonly model: string },
): DispatchModelOption | undefined {
  const targetModel = recommended.model.trim().toLowerCase();
  const targetProvider = recommended.provider?.trim().toLowerCase();
  if (targetProvider) {
    const exact = catalog.models.find(m => m.provider.toLowerCase() === targetProvider && m.model.toLowerCase() === targetModel);
    if (exact) return exact;
  }
  const byId = catalog.models.find(m => m.model.toLowerCase() === targetModel);
  if (byId) return byId;
  const byCombined = catalog.models.find(m => `${m.provider}/${m.model}`.toLowerCase() === targetModel);
  if (byCombined) return byCombined;
  return catalog.models.find(m => m.name.toLowerCase() === targetModel);
}

function pickLegalFallbackModel(catalog: DispatchCatalog): { pick: { provider: string; model: string }; choice: DispatchModelChoice } | undefined {
  const preferred = catalog.models.find(m => m.effortSupport === "selectable" && Boolean(m.defaultEffort))
    ?? catalog.models.find(m => m.effortSupport === "selectable" && m.efforts.length > 0)
    ?? catalog.models.find(m => m.effortSupport === "unsupported");
  if (!preferred) return undefined;
  const pick = { provider: preferred.provider, model: preferred.model };
  if (preferred.effortSupport === "unsupported") {
    return { pick, choice: { ...pick, effortMode: "unsupported" } };
  }
  if (preferred.defaultEffort) {
    return { pick, choice: { ...pick, effortMode: "default", effectiveDefault: preferred.defaultEffort } };
  }
  const fallbackEffort = preferred.efforts.includes("medium") ? "medium" : preferred.efforts[0]!;
  return { pick, choice: { ...pick, effortMode: "explicit", reasoningEffort: fallbackEffort } };
}

function defaultChoiceFromCatalog(
  catalog: DispatchCatalog,
  recommended?: { readonly provider?: string; readonly model: string; readonly reasoningEffort?: string },
): { pick?: { provider: string; model: string }; choice?: DispatchModelChoice; ready: boolean; reasonCode?: string } {
  if (recommended?.model?.trim()) {
    const entry = findRecommendedEntry(catalog, recommended);
    if (entry) {
      const pick = { provider: entry.provider, model: entry.model };
      const reqEffort = recommended.reasoningEffort?.trim().toLowerCase();
      if (reqEffort) {
        const matchedEffort = entry.effortSupport === "selectable"
          ? entry.efforts.find(e => e.toLowerCase() === reqEffort)
          : undefined;
        if (matchedEffort) {
          return { pick, choice: { ...pick, effortMode: "explicit", reasoningEffort: matchedEffort }, ready: true };
        }
        return { pick, ready: false, reasonCode: "effort_invalid" };
      }
      if (entry.effortSupport === "unsupported") {
        return { pick, choice: { ...pick, effortMode: "unsupported" }, ready: true };
      }
      if (entry.defaultEffort) {
        return { pick, choice: { ...pick, effortMode: "default", effectiveDefault: entry.defaultEffort }, ready: true };
      }
      if (entry.effortSupport === "selectable" && entry.efforts.length > 0) {
        const effort = entry.efforts.includes("medium") ? "medium" : entry.efforts[0]!;
        return { pick, choice: { ...pick, effortMode: "explicit", reasoningEffort: effort }, ready: true };
      }
      return { pick, ready: false, reasonCode: "effort_invalid" };
    }
  }
  if (catalog.selected) {
    const entry = catalog.models.find(m => m.provider === catalog.selected!.provider && m.model === catalog.selected!.model);
    if (!entry) {
      const fallback = pickLegalFallbackModel(catalog);
      if (fallback) {
        return { ...fallback, ready: true, reasonCode: "default_fallback" };
      }
      return { ready: false, reasonCode: "model_unavailable" };
    }
    const pick = { provider: entry.provider, model: entry.model };
    if (catalog.selected.effortMode === "explicit") {
      if (entry.effortSupport === "selectable" && entry.efforts.includes(catalog.selected.reasoningEffort)) {
        return { pick, choice: catalog.selected, ready: true };
      }
      return { pick, ready: false, reasonCode: "effort_invalid" };
    }
    if (catalog.selected.effortMode === "unsupported") {
      return entry.effortSupport === "unsupported"
        ? { pick, choice: catalog.selected, ready: true }
        : { pick, ready: false, reasonCode: "effort_invalid" };
    }
    // effortMode === "default"
    if (entry.effortSupport === "unsupported") {
      return { pick, choice: { provider: entry.provider, model: entry.model, effortMode: "unsupported" }, ready: true };
    }
    if (entry.defaultEffort) {
      return { pick, choice: { provider: entry.provider, model: entry.model, effortMode: "default", effectiveDefault: entry.defaultEffort }, ready: true };
    }
    return { pick, ready: false, reasonCode: "effort_invalid" };
  }
  if (!catalog.partial) {
    const fallback = pickLegalFallbackModel(catalog);
    if (fallback) {
      return { ...fallback, ready: true, reasonCode: "default_fallback" };
    }
  }
  return { ready: false, reasonCode: catalog.partial ? "catalog_partial" : "model_required" };
}

function validateModelPick(
  catalog: DispatchCatalog,
  pick: { provider: string; model: string; choice?: DispatchModelChoice },
): { pick: { provider: string; model: string }; choice?: DispatchModelChoice; ready: boolean; reasonCode?: string } {
  const entry: DispatchModelOption | undefined = catalog.models.find(m => m.provider === pick.provider && m.model === pick.model);
  if (!entry) throw new BotError("dsh/target-changed", "model not found in catalog");
  const basePick = { provider: entry.provider, model: entry.model };
  if (!pick.choice) {
    if (entry.effortSupport === "unsupported") {
      return { pick: basePick, choice: { ...basePick, effortMode: "unsupported" }, ready: true };
    }
    if (entry.defaultEffort) {
      return { pick: basePick, choice: { ...basePick, effortMode: "default", effectiveDefault: entry.defaultEffort }, ready: true };
    }
    return { pick: basePick, ready: false, reasonCode: "effort_invalid" };
  }
  if (pick.choice.provider !== entry.provider || pick.choice.model !== entry.model) {
    throw new BotError("protocol/args-invalid", "choice model mismatch");
  }
  if (pick.choice.effortMode === "explicit") {
    if (entry.effortSupport !== "selectable" || !entry.efforts.includes(pick.choice.reasoningEffort)) {
      return { pick: basePick, ready: false, reasonCode: "effort_invalid" };
    }
    return { pick: basePick, choice: pick.choice, ready: true };
  }
  if (pick.choice.effortMode === "unsupported") {
    if (entry.effortSupport !== "unsupported") {
      return { pick: basePick, ready: false, reasonCode: "effort_invalid" };
    }
    return { pick: basePick, choice: pick.choice, ready: true };
  }
  // default mode
  if (entry.effortSupport === "unsupported" || !entry.defaultEffort || pick.choice.effectiveDefault !== entry.defaultEffort) {
    return { pick: basePick, ready: false, reasonCode: "effort_invalid" };
  }
  return { pick: basePick, choice: pick.choice, ready: true };
}

function summarizeTitle(text: string): string {
  const line = text.replace(/[\r\n\t]+/g, " ").trim();
  return line.slice(0, 64) || "电脑任务";
}

function makeFileRef(attemptId: string, seq: number, index: number): string {
  return `f_${sha256(`${attemptId}:${seq}:${index}`).slice(0, 20)}`;
}

function computeBinding(
  preview: Pick<DispatchPreview, "previewId" | "originRef" | "confirmId" | "target" | "instructionDigest" | "catalog" | "choice" | "executeBy" | "humanSource">,
  owner: DispatchOwner,
  threadId: string,
  meta: { policyRevision: number; grantEpoch: number; switchRevision: number },
): string {
  if (!preview.choice) return sha256(platformCanonicalJson(["incomplete", preview.previewId, preview.catalog.configRevision, preview.catalog.catalogRevision]));
  return computeDispatchBindingDigest({
    previewId: preview.previewId,
    originRef: preview.originRef,
    confirmId: preview.confirmId,
    accountId: owner.accountId,
    nodeId: owner.nodeId,
    botId: owner.botId,
    threadId,
    target: preview.target,
    instructionDigest: preview.instructionDigest,
    catalogRevision: preview.catalog.catalogRevision,
    configRevision: preview.catalog.configRevision,
    choice: preview.choice,
    scope: "session",
    ...(preview.executeBy !== undefined ? { executeBy: preview.executeBy } : {}),
    ...(preview.humanSource ? { humanSourceDigest: sha256(platformCanonicalJson(preview.humanSource)) } : {}),
    policyRevision: meta.policyRevision,
    grantEpoch: meta.grantEpoch,
    switchRevision: meta.switchRevision,
  }, sha256);
}

const MILESTONE_RESULTS = new Set<BotDispatchReceiptMilestone>([
  "needs_user",
  "succeeded",
  "turn_end",
  "failed",
  "interrupted",
  "cancelled",
]);

function formatChoiceCompact(choice: DispatchModelChoice): string {
  const effort = choice.effortMode === "explicit"
    ? choice.reasoningEffort
    : choice.effortMode === "default"
      ? `default(${choice.effectiveDefault})`
      : "unsupported";
  return `${choice.provider}/${choice.model} (${effort})`;
}

function buildReceiptText(intent: StoredIntent, milestone: BotDispatchReceiptMilestone): string {
  const shortSession = intent.boundSessionId ? intent.boundSessionId.slice(-8) : "未知";
  const target = `${intent.hostName} · ${intent.workspaceName}（会话 ${shortSession}）`;
  const filesNote = intent.files.length
    ? `，已核实交付文件：${intent.files.slice(0, 5).map(f => f.name).join("、")}${intent.files.length > 5 ? ` 等 ${intent.files.length} 个` : ""}`
    : "";
  switch (milestone) {
    case "needs_user":
      return `电脑任务等待你的操作：${target}。请在工作台处理审批或提问。`;
    case "succeeded":
      return `电脑任务已完成（已核实执行证据）：${target}${filesNote}。可查看下方状态卡或前往工作台核对结果。`;
    case "turn_end":
      return `电脑任务本轮已结束，任务结果待核实：${target}${filesNote}。请查看原会话或刷新状态确认。`;
    case "failed":
      return `电脑任务执行失败：${target}。请前往工作台查看原会话错误详情。`;
    case "interrupted":
      return `电脑任务本轮已中断，任务结果待核实：${target}。请前往工作台确认进度。`;
    case "cancelled":
      return `电脑任务已取消：${target}。`;
  }
}

interface WatchTargetEntry {
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly sessionId: string;
  readonly topic: BotPrivateTopic;
}

interface WatchPool {
  readonly key: string;
  readonly owner: DispatchOwner;
  readonly hostId: string;
  readonly route: BotDispatchRoute;
  session: BotAuthenticatedSession;
  readonly targets: Map<string, WatchTargetEntry>;
  readonly watchedKeys: Set<string>;
  handle: DshDispatchWatchHandle | null;
  opening: Promise<void> | null;
  abort: AbortController;
  reconnectTimer?: ReturnType<typeof setTimeout>;
  retryMs: number;
  unsupportedUntil: number;
  grantEpoch: number;
  startedAt: number;
  closed: boolean;
}

const WATCH_UNSUPPORTED_COOLDOWN_MS = 5 * 60_000;
const WATCH_MAX_IDLE_MS = 10 * 60_000;

export class DispatchConfigService {
  readonly #now: () => number;
  readonly #targetMeta = new Map<string, StoredTargetChoice>();
  readonly #watchPools = new Map<string, WatchPool>();
  readonly #inspectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #inspectInFlight = new Map<string, Promise<void>>();
  readonly #notifications = new Set<Promise<void>>();
  readonly #inspectPendingRerun = new Map<string, { pool: WatchPool; target: WatchTargetEntry }>();
  readonly #closed = new AbortController();

  constructor(private readonly deps: DispatchConfigServiceDeps) {
    this.#now = deps.now ?? Date.now;
    this.deps.ledger.dispatchConfig.onTaskChanged = intent => {
      this.deps.onTaskChanged?.(intent);
    };
    this.deps.ledger.personal.configConsumer = this.createPersonalConsumer();
  }

  get hasActiveWork() { return this.#inspectInFlight.size > 0 || this.#notifications.size > 0; }

  close(): void {
    this.#closed.abort();
    for (const timer of this.#inspectTimers.values()) clearTimeout(timer);
    this.#inspectTimers.clear();
    for (const pool of this.#watchPools.values()) {
      pool.closed = true;
      if (pool.reconnectTimer) clearTimeout(pool.reconnectTimer);
      pool.abort.abort();
      pool.handle?.close();
    }
    this.#watchPools.clear();
  }

  #isWatchable(intent: StoredIntent): boolean {
    return Boolean(
      intent.boundSessionId
      && intent.delivery === "accepted"
      && (intent.result === "running" || intent.result === "pending" || intent.result === "needs_user"),
    );
  }

  #poolKey(owner: DispatchOwner, hostId: string, route: BotDispatchRoute): string {
    return `${dispatchOwnerKey(owner)}\0${hostId}\0${route}`;
  }

  #syncWatchForIntent(session: BotAuthenticatedSession, owner: DispatchOwner, intent: StoredIntent, detachedPersonal = false): void {
    if (this.#closed.signal.aborted) return;
    // Detached personal queue actors are revoked immediately when withConfigActor returns;
    // rely on `personal_inspect_outbox` for detached personal runs rather than opening doomed watch sockets.
    if (detachedPersonal) return;
    if (!this.#isWatchable(intent)) {
      this.#unwatchIntent(owner, intent);
      return;
    }
    const now = this.#now();
    const hostEpoch = this.deps.dsh.authorizedHosts(session).find(h => h.hostId === intent.target.hostId)?.grantEpoch ?? 0;
    const sessionId = intent.boundSessionId!;
    const poolKey = this.#poolKey(owner, intent.target.hostId, intent.route);
    let pool = this.#watchPools.get(poolKey);
    if (!pool) {
      pool = {
        key: poolKey,
        owner,
        hostId: intent.target.hostId,
        route: intent.route,
        session,
        targets: new Map(),
        watchedKeys: new Set(),
        handle: null,
        opening: null,
        abort: new AbortController(),
        retryMs: 1_000,
        unsupportedUntil: 0,
        grantEpoch: hostEpoch,
        startedAt: now,
        closed: false,
      };
      this.#watchPools.set(poolKey, pool);
    } else {
      pool.session = session;
      if (hostEpoch !== pool.grantEpoch) {
        pool.grantEpoch = hostEpoch;
        pool.unsupportedUntil = 0;
        pool.retryMs = 1_000;
        pool.startedAt = now;
      }
    }
    const targetKey = `${intent.dispatchId}\0${intent.attemptId}`;
    const prev = pool.targets.get(targetKey);
    const entry: WatchTargetEntry = {
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      sendRequestId: intent.sendRequestId,
      sessionId,
      topic: intent.topic,
    };
    pool.targets.set(targetKey, entry);
    if (prev && prev.sessionId !== sessionId) pool.watchedKeys.delete(targetKey);
    if (pool.handle && !pool.watchedKeys.has(targetKey)) {
      const handle = pool.handle;
      void handle.watch({
        schemaVersion: 1,
        dispatchId: entry.dispatchId,
        attemptId: entry.attemptId,
        sendRequestId: entry.sendRequestId,
        sessionId: entry.sessionId,
      }).then(() => {
        if (!pool!.closed && pool!.handle === handle && pool!.targets.has(targetKey)) {
          pool!.watchedKeys.add(targetKey);
        }
      }).catch(() => {
        // Leave out of `watchedKeys` so subsequent syncs retry cleanly.
        pool!.watchedKeys.delete(targetKey);
      });
      return;
    }
    if (!pool.handle && !pool.opening && now >= pool.unsupportedUntil && now - pool.startedAt < WATCH_MAX_IDLE_MS) {
      this.#openPool(pool);
    }
  }

  #unwatchIntent(owner: DispatchOwner, intent: StoredIntent): void {
    const poolKey = this.#poolKey(owner, intent.target.hostId, intent.route);
    const pool = this.#watchPools.get(poolKey);
    if (!pool) return;
    const targetKey = `${intent.dispatchId}\0${intent.attemptId}`;
    if (!pool.targets.delete(targetKey)) return;
    pool.watchedKeys.delete(targetKey);
    this.#inspectPendingRerun.delete(targetKey);
    const timer = this.#inspectTimers.get(targetKey);
    if (timer) {
      clearTimeout(timer);
      this.#inspectTimers.delete(targetKey);
    }
    if (pool.handle) {
      void pool.handle.unwatch({ schemaVersion: 1, dispatchId: intent.dispatchId, attemptId: intent.attemptId }).catch(() => {});
    }
    if (pool.targets.size === 0) {
      pool.closed = true;
      if (pool.reconnectTimer) clearTimeout(pool.reconnectTimer);
      pool.abort.abort();
      pool.handle?.close();
      this.#watchPools.delete(poolKey);
    }
  }

  #openPool(pool: WatchPool): void {
    if (pool.closed || pool.opening || this.#closed.signal.aborted || !this.deps.dsh.openDispatchWatch) return;
    if (!this.deps.admission.checkRuntimeAccess(pool.session).allowed) {
      pool.closed = true;
      pool.abort.abort();
      this.#watchPools.delete(pool.key);
      return;
    }
    const signal = AbortSignal.any([this.#closed.signal, pool.abort.signal]);
    const onEvent = (ev: DshDispatchChangedEvent) => {
      if (pool.closed) return;
      const targetKey = `${ev.dispatchId}\0${ev.attemptId}`;
      const target = pool.targets.get(targetKey);
      if (!target || target.sessionId !== ev.sessionId) return;
      const delayMs = ev.eventKind === "turn_end" || ev.eventKind === "needs_user" || ev.eventKind === "pending_resolved" ? 0 : 120;
      const existingTimer = this.#inspectTimers.get(targetKey);
      if (existingTimer) {
        if (delayMs === 0) {
          clearTimeout(existingTimer);
          this.#inspectTimers.delete(targetKey);
        } else {
          return;
        }
      }
      if (delayMs === 0) {
        this.#inspectTargetSerialized(pool, target);
      } else {
        const timer = setTimeout(() => {
          this.#inspectTimers.delete(targetKey);
          if (!pool.closed) this.#inspectTargetSerialized(pool, target);
        }, delayMs);
        timer.unref?.();
        this.#inspectTimers.set(targetKey, timer);
      }
    };
    const openedAt = this.#now();
    pool.opening = (async () => {
      try {
        const handle = await this.deps.dsh.openDispatchWatch!(pool.session, pool.hostId, pool.route, signal, onEvent);
        if (pool.closed || signal.aborted) {
          handle?.close();
          return;
        }
        if (!handle) {
          pool.unsupportedUntil = this.#now() + WATCH_UNSUPPORTED_COOLDOWN_MS;
          return;
        }
        pool.handle = handle;
        pool.watchedKeys.clear();
        for (const entry of [...pool.targets.values()]) {
          const targetKey = `${entry.dispatchId}\0${entry.attemptId}`;
          try {
            await handle.watch({
              schemaVersion: 1,
              dispatchId: entry.dispatchId,
              attemptId: entry.attemptId,
              sendRequestId: entry.sendRequestId,
              sessionId: entry.sessionId,
            });
            if (!pool.closed && pool.handle === handle && pool.targets.has(targetKey)) {
              pool.watchedKeys.add(targetKey);
            }
          } catch {
            // Reconcile immediately below; target may already have ended or changed.
          }
          // Catch up any transitions that occurred while the watch socket was opening/reconnecting.
          this.#inspectTargetSerialized(pool, entry);
        }
        await handle.closed;
        // Only reset backoff when the socket stayed healthy long enough to prove stability.
        if (this.#now() - openedAt >= 5_000) pool.retryMs = 1_000;
      } catch {
        // Retry with bounded backoff while active watch targets remain.
      } finally {
        pool.handle = null;
        pool.watchedKeys.clear();
        pool.opening = null;
        const now = this.#now();
        if (!pool.closed && now >= pool.unsupportedUntil && now - pool.startedAt < WATCH_MAX_IDLE_MS
          && !signal.aborted && pool.targets.size > 0) {
          if (!this.deps.admission.checkRuntimeAccess(pool.session).allowed) {
            pool.closed = true;
            this.#watchPools.delete(pool.key);
          } else {
            const base = pool.retryMs;
            const jitter = Math.floor(Math.random() * Math.min(500, base / 2));
            pool.retryMs = Math.min(30_000, pool.retryMs * 2);
            pool.reconnectTimer = setTimeout(() => {
              delete pool.reconnectTimer;
              this.#openPool(pool);
            }, base + jitter);
            pool.reconnectTimer.unref?.();
          }
        }
      }
    })();
  }

  #inspectTargetSerialized(pool: WatchPool, target: WatchTargetEntry): void {
    if (pool.closed || this.#closed.signal.aborted || this.deps.canStartWork?.() === false) return;
    const targetKey = `${target.dispatchId}\0${target.attemptId}`;
    if (this.#inspectInFlight.has(targetKey)) {
      // Queue one follow-up inspect so late `turn_end` / `needs_user` hints are never dropped.
      this.#inspectPendingRerun.set(targetKey, { pool, target });
      return;
    }
    if (!this.deps.admission.checkRuntimeAccess(pool.session).allowed) {
      pool.closed = true;
      pool.abort.abort();
      pool.handle?.close();
      this.#watchPools.delete(pool.key);
      return;
    }
    const task = this.handleInspect(
      pool.session,
      pool.owner,
      { ...target.topic, dispatchId: target.dispatchId, attemptId: target.attemptId },
      this.#now(),
      AbortSignal.any([this.#closed.signal, AbortSignal.timeout(15_000)]),
    ).then(() => undefined, () => undefined).finally(() => {
      this.#inspectInFlight.delete(targetKey);
      const rerun = this.#inspectPendingRerun.get(targetKey);
      if (rerun && !rerun.pool.closed && !this.#closed.signal.aborted && rerun.pool.targets.has(targetKey)) {
        this.#inspectPendingRerun.delete(targetKey);
        this.#inspectTargetSerialized(rerun.pool, rerun.target);
      } else {
        this.#inspectPendingRerun.delete(targetKey);
      }
    });
    this.#inspectInFlight.set(targetKey, task);
  }

  async #maybeEmitMilestone(session: BotAuthenticatedSession, owner: DispatchOwner, intent: StoredIntent, now: number): Promise<void> {
    if (intent.delivery !== "accepted" || !intent.boundSessionId) return;
    if (!MILESTONE_RESULTS.has(intent.result as BotDispatchReceiptMilestone)) return;
    const milestone = intent.result as BotDispatchReceiptMilestone;
    if (intent.notifiedMilestones?.includes(milestone)) return;
    const messageId = `drec:${intent.attemptId}:${milestone}`;
    if (messageId.length > 128) return;
    const meta: BotDispatchReceiptMeta = {
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      milestone,
      hostId: intent.target.hostId,
      hostName: intent.hostName,
      workspaceName: intent.workspaceName,
      sessionId: intent.boundSessionId,
      ...(intent.files.length ? { files: intent.files.map(f => ({ ref: f.ref, name: f.name })) } : {}),
      ...(intent.verifiedAt ? { verifiedAt: intent.verifiedAt } : {}),
    };
    const text = buildReceiptText(intent, milestone);
    // Persist the controlled receipt message FIRST so `receiptMessageId` never dangles and
    // transient storage errors remain retryable on the next inspect.
    if (this.deps.onReceiptMilestone) {
      let persisted = true;
      try {
        const res = await Promise.resolve(this.deps.onReceiptMilestone({
          owner,
          session,
          intent,
          milestone,
          messageId,
          text,
          meta,
          at: now,
        }));
        if (res === false) persisted = false;
      } catch {
        persisted = false;
      }
      if (!persisted) return;
    }
    const claimed = this.deps.ledger.dispatchConfig.claimReceiptMilestoneAtomic(
      owner,
      intent.dispatchId,
      milestone,
      messageId,
      meta,
      now,
    );
    if (!claimed?.claimed) return;
    if (this.deps.onDispatchNotification) {
      const report = Promise.resolve(this.deps.onDispatchNotification({
        session,
        intent: claimed.intent,
        milestone,
        at: now,
      })).catch(() => {}).finally(() => this.#notifications.delete(report));
      this.#notifications.add(report);
    }
  }

  private createPersonalConsumer(): PersonalConfigConsumerHooks {
    return {
      active: actor => this.deps.accountDispatchConfigEnabled?.(actor.accountId) ?? (actor.context.dispatchConfig === true),
      inspectHost: (actor, binding) => this.deps.ledger.dispatchConfig
        .getIntentByIds(ownerOf(actor), binding.dispatchId, binding.attemptId)?.target.hostId,
      isSessionOccupied: (hostId, sessionId, nextDispatchId) =>
        this.deps.ledger.dispatchConfig.isSessionOccupiedByOther(hostId, sessionId, nextDispatchId),
      onPhase: (binding, phase, reasonCode, actor) => {
        const rows = this.deps.ledger.dispatchConfig;
        const found = actor ? ownerOf(actor) : this.#findOwnerByDispatch(binding.dispatchId);
        if (!found) return;
        const patch =
          phase === "sending" ? { delivery: "sending" as const, result: "pending" as const }
          : phase === "accepted" ? { delivery: "accepted" as const, result: "running" as const, freshness: "current" as const, reasonCode: undefined }
          : phase === "paused" ? { delivery: "queued" as const, result: "paused" as const, reasonCode }
          : { delivery: "unknown" as const, result: "unknown" as const, freshness: "stale" as const, reasonCode };
        try {
          rows.updateIntentPhase(found, binding.dispatchId, patch, this.#now());
        } catch (error) {
          if (phase === "sending" && error instanceof BotError && error.code === "turn/busy") return;
          throw error;
        }
      },
      onRemoved: (binding, actor) => {
        const found = actor ? ownerOf(actor) : this.#findOwnerByDispatch(binding.dispatchId);
        if (!found) return;
        this.deps.ledger.dispatchConfig.updateIntentPhase(found, binding.dispatchId, {
          delivery: "denied",
          result: "cancelled",
          reasonCode: "queue_removed",
        }, this.#now());
      },
      onEnded: async (actor, binding) => {
        const owner = ownerOf(actor);
        this.#rememberOwner(owner);
        try {
          const res = await this.handleInspect(
            actor as BotAuthenticatedSession,
            owner,
            { threadId: binding.humanSource.threadId, dispatchId: binding.dispatchId, attemptId: binding.attemptId },
            this.#now(),
            AbortSignal.timeout(15_000),
          );
          const task = res.task;
          if (task.freshness === "offline" || task.result === "running" || task.result === "pending" || task.result === "needs_user") {
            return "retry";
          }
          if (task.delivery === "unknown" || task.result === "unknown") {
            return "retry";
          }
          return "settled";
        } catch (error) {
          if (error instanceof BotError && error.code === "confirm/not-found") return "settled";
          return "retry";
        }
      },
      verifyAndSend: async ({ actor, hostId, sessionId, text, cursor, binding, now }) => {
        const owner = ownerOf(actor);
        const intent = this.deps.ledger.dispatchConfig.getIntentByIds(owner, binding.dispatchId, binding.attemptId);
        if (!intent) return { outcome: "paused", reasonCode: "missing_intent" };
        if (binding.executeBy <= now) {
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, binding.dispatchId, {
            delivery: "queued", result: "paused", reasonCode: "config_expired",
          }, now);
          return { outcome: "paused", reasonCode: "config_expired" };
        }
        const human = verifyPersonalHumanSource(text);
        if (!human.ok || human.textDigest !== binding.humanSource.textDigest) {
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, binding.dispatchId, {
            delivery: "queued", result: "paused", reasonCode: "source_invalid",
          }, now);
          return { outcome: "paused", reasonCode: "source_invalid" };
        }
        // Issue 5 + Round 3 Issue 2: re-verify authentic persisted user message & revision right before dequeue/send.
        if (!this.#verifyLiveUserSource(actor, binding.humanSource)) {
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, binding.dispatchId, {
            delivery: "queued", result: "paused", reasonCode: "source_invalid",
          }, now);
          return { outcome: "paused", reasonCode: "source_invalid" };
        }
        if (!this.deps.dsh.supportsDispatchConfig) {
          return { outcome: "paused", reasonCode: "config_unavailable" };
        }
        const signal = AbortSignal.timeout(15_000);
        try {
          const { catalog } = await this.deps.dsh.configCatalog(actor, {
            schemaVersion: 1,
            target: { hostId, workspaceId: intent.target.workspaceId, route: "personal", mode: "continue", sessionId },
          }, signal);
          if (catalog.busy) {
            return { outcome: "paused", reasonCode: "session_busy" };
          }
          // Issue 3: created personal sessions bind their post-create `boundConfigRevision`
          // as the baseline for subsequent dequeue verification, NOT the pre-create host default.
          const expectedConfigRevision = intent.target.mode === "create" && binding.boundConfigRevision
            ? binding.boundConfigRevision
            : binding.configRevision;
          if (catalog.catalogRevision !== binding.catalogRevision || catalog.configRevision !== expectedConfigRevision) {
            this.deps.ledger.dispatchConfig.updateIntentPhase(owner, binding.dispatchId, {
              delivery: "queued", result: "paused", reasonCode: "config_drifted",
            }, now);
            return { outcome: "paused", reasonCode: "config_drifted" };
          }
          const acquired = this.deps.ledger.dispatchConfig.acquireExecutionOccupancy(
            owner, intent.dispatchId, intent.attemptId, hostId, intent.target.workspaceId, sessionId, "sending", now,
          );
          if (!acquired) return { outcome: "paused", reasonCode: "resource_busy" };
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
            delivery: "sending", result: "pending",
          }, now);
          const sent = await this.deps.dsh.configSend(actor, {
            schemaVersion: 1,
            bound: {
              dispatchId: intent.dispatchId,
              attemptId: intent.attemptId,
              sendRequestId: intent.sendRequestId,
              target: intent.target,
              choice: binding.requestedChoice,
              catalogRevision: binding.catalogRevision,
              configRevision: binding.configRevision,
              instructionDigest: intent.instructionDigest,
              bindingDigest: binding.bindingDigest,
              executeBy: binding.executeBy,
              originRevision: binding.originRevision,
              sourceRevision: binding.sourceRevision,
            },
            sessionId,
            text,
            cursor,
            ...(binding.boundConfigRevision ? { boundConfigRevision: binding.boundConfigRevision } : {}),
          }, signal, undefined, undefined, true);
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
            delivery: "accepted",
            result: "running",
            applied: sent.applied,
            freshness: "current",
            reasonCode: undefined,
          }, this.#now());
          this.#recordTimelineAttempt(actor, intent, sessionId);
          // Detached personal queue actors are revoked immediately when verifyAndSend returns;
          // `personal_inspect_outbox` tracks completion safely without a phone-leased watch socket.
          return { outcome: "accepted" };
        } catch (error) {
          const code = error instanceof BotError ? error.code : "dsh/result-unknown";
          if (code === "dsh/target-changed" || code === "permission/denied") {
            this.deps.ledger.dispatchConfig.releaseExecutionOccupancy(intent.dispatchId, hostId, sessionId);
            this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
              delivery: "queued", result: "paused", reasonCode: "config_conflict",
            }, this.#now());
            return { outcome: "paused", reasonCode: "config_conflict" };
          }
          // Unknown outcome: keep persistent occupancy locked until reconciled via inspect!
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
            delivery: "unknown", result: "unknown", freshness: "stale", reasonCode: "send_unknown",
          }, this.#now());
          return { outcome: "unknown", reasonCode: "send_unknown" };
        }
      },
    };
  }

  #verifyLiveUserSource(
    session: Pick<BotSessionActor, "botId" | "accountId">,
    humanSource: StoredOrigin["humanSource"] | undefined,
  ): boolean {
    if (!humanSource || humanSource.origin !== "user_message") return true;
    if (!this.deps.readUserMessage) return false;
    const liveMsg = this.deps.readUserMessage(
      { botId: session.botId, accountId: session.accountId, threadId: humanSource.threadId },
      humanSource.turnId,
      humanSource.userMessageId,
    );
    if (!liveMsg || liveMsg.sourceKind !== "user" || liveMsg.hasAttachments || liveMsg.isQuoteEnvelope) return false;
    if (liveMsg.revision !== humanSource.revision) return false;
    const liveHuman = verifyPersonalHumanSource(liveMsg.text);
    return liveHuman.ok && liveHuman.textDigest === humanSource.textDigest;
  }

  #findOwnerByDispatch(dispatchId: string): DispatchOwner | null {
    // Only invoked by internal personal consumer hooks holding a trusted binding created on this node.
    for (const key of this.#ownerCache.values()) {
      if (this.deps.ledger.dispatchConfig.getIntentByDispatch(key, dispatchId)) return key;
    }
    return null;
  }

  readonly #ownerCache = new Map<string, DispatchOwner>();
  #rememberOwner(owner: DispatchOwner): void {
    this.#ownerCache.set(dispatchOwnerKey(owner), owner);
  }

  #recordTimelineAttempt(session: BotSessionActor, intent: StoredIntent, sessionId: string): void {
    try {
      const spaceId = this.deps.dsh.resolveTimelineSpaceId?.(session);
      if (!spaceId || !intent.topic.threadId) return;
      this.deps.ledger.recordDshDispatchAttemptInTx({
        attemptId: intent.attemptId,
        requestId: intent.sendRequestId,
        accountId: session.accountId,
        nodeId: session.nodeId,
        botId: session.botId,
        spaceId,
        threadId: intent.topic.threadId,
        hostId: intent.target.hostId,
        workspaceId: intent.target.workspaceId,
        sessionId,
        grantEpoch: this.deps.dsh.authorizedHosts(session).find(h => h.hostId === intent.target.hostId)?.grantEpoch ?? 1,
        switchRevision: this.deps.dsh.switchRevision(session).revision,
        createdAt: intent.createdAt,
      });
    } catch { /* Attempt row already exists or scope unavailable; never block accepted delivery. */ }
  }

  private assertAccess(session: BotAuthenticatedSession) {
    if (!dispatchConfigEnabled(session)) throw new BotError("capability/unavailable");
    const access = this.deps.admission.checkRuntimeAccess(session);
    if (!access.allowed) throw new BotError(access.code as ConstructorParameters<typeof BotError>[0]);
    if (session.context.dshDispatch !== true || session.scope.permissions.dshDispatch !== true) {
      throw new BotError("permission/denied");
    }
    return access.policy;
  }

  /** Lookup helper for `bot/private/lookup` dispatch namespaces. */
  lookup(session: BotAuthenticatedSession, args: BotDispatchLookupArgs): BotDispatchLookupResult {
    this.assertAccess(session);
    const owner = ownerOf(session);
    this.#rememberOwner(owner);
    const ref = this.deps.ledger.dispatchConfig.lookup(owner, makeTopic(args), args.namespace, args.operationId);
    if (!ref) return { schemaVersion: 1, state: "unknown" };
    return { schemaVersion: 1, state: "recorded", ref };
  }

  /** Tasks projection embedded in `bot/private/records` when `dispatchConfig` is negotiated. */
  tasksForRecords(session: BotAuthenticatedSession, topic: BotPrivateTopic, limit = 50): DispatchWireTask[] {
    if (!dispatchConfigEnabled(session)) return [];
    const owner = ownerOf(session);
    this.#rememberOwner(owner);
    const canOpenWorkbench = session.context.dshDispatch === true && this.deps.dsh.usable(session);
    const includeReceipt = dispatchReceiptsEnabled(session);
    return this.deps.ledger.dispatchConfig
      .listTasksForTopic(owner, makeTopic(topic), Math.min(50, Math.max(1, limit)))
      .map(intent => this.deps.ledger.dispatchConfig.toWireTask(intent, canOpenWorkbench, includeReceipt));
  }

  async rpc(session: BotAuthenticatedSession, method: BotDispatchConfigMethod, raw: unknown, signal: AbortSignal): Promise<unknown> {
    if (!isBotDispatchConfigMethod(method)) throw new BotError("protocol/unknown-method");
    const policy = this.assertAccess(session);
    const args = parseBotDispatchConfigRpcArgs(method, raw);
    if (!args) throw new BotError("protocol/args-invalid");
    const owner = ownerOf(session);
    this.#rememberOwner(owner);
    const now = this.#now();

    let result: unknown;
    switch (method) {
      case "bot/dispatch/origin":
        result = this.handleOrigin(session, owner, args as never, policy.expiresAt, now);
        break;
      case "bot/dispatch/options":
        result = await this.handleOptions(session, owner, args as never, policy.policyRevision, policy.expiresAt, now, signal);
        break;
      case "bot/dispatch/prepare":
        result = await this.handlePrepare(session, owner, args as never, policy.policyRevision, policy.expiresAt, now, signal);
        break;
      case "bot/dispatch/preview":
        result = this.handlePreview(owner, args as never, now);
        break;
      case "bot/dispatch/models":
        result = await this.handleModels(session, owner, args as never, now, signal);
        break;
      case "bot/dispatch/revise":
        result = await this.handleRevise(session, owner, args as never, policy.policyRevision, now, signal);
        break;
      case "bot/dispatch/confirm":
        result = await this.handleConfirm(session, owner, args as never, policy.policyRevision, now, signal);
        break;
      case "bot/dispatch/dismiss":
        result = this.handleDismiss(owner, args as never, now);
        break;
      case "bot/dispatch/inspect":
        result = await this.handleInspect(session, owner, args as never, now, signal);
        break;
      case "bot/dispatch/calls":
        result = await this.handleCalls(session, owner, args as never, signal);
        break;
      case "bot/dispatch/personal/inspect":
        result = this.handlePersonalInspect(session, args as never);
        break;
      case "bot/private/resolve":
        result = this.handleResolve(session, owner, args as never);
        break;
    }

    const validated = parseBotDispatchConfigResult(method, result);
    if (!validated) throw new BotError("internal/error", `invalid result for ${method}`);
    return validated;
  }

  /** Public helper used by `reply-action-service.ts` to issue a real `kind: "dispatch"` origin. */
  createDispatchOriginFromMessage(
    session: BotAuthenticatedSession,
    topic: BotPrivateTopic,
    operationId: string,
    turnId: string,
    userMessageId: string,
  ): { originRef: string; originRevision: number; expiresAt: number; previewId?: string } {
    const policy = this.assertAccess(session);
    const owner = ownerOf(session);
    this.#rememberOwner(owner);
    return this.handleOrigin(session, owner, {
      schemaVersion: 1,
      ...topic,
      operationId,
      kind: "message",
      turnId,
      userMessageId,
    } as never, policy.expiresAt, this.#now());
  }

  /** Read-only summary of any active unconfirmed preview in this topic for multi-turn continuity. */
  pendingContextSummary(session: BotAuthenticatedSession, topic: BotPrivateTopic): string | undefined {
    if (!dispatchConfigEnabled(session)) return undefined;
    const owner = ownerOf(session);
    const pending = this.deps.ledger.dispatchConfig.getLatestPendingPreview(owner, makeTopic(topic), this.#now());
    if (!pending) return undefined;
    const p = pending.preview;
    const mode = p.target.mode === "continue" ? `continue session ${p.sessionName ?? p.target.sessionId}` : "create new session";
    const model = p.choice ? `${p.choice.provider}/${p.choice.model}` : "unset";
    return `Active pending DSH dispatch preview in this thread (not yet confirmed by user): host="${p.hostName}" (${p.target.hostId}), workspace="${p.workspaceName}" (${p.target.workspaceId}), mode=${mode}, model=${model}, instruction="${p.instruction.slice(0, 400)}". If the user asks to adjust host, workspace, session, model, or effort, call bot_dsh_dispatch with the updated parameters and full task instruction to refresh the confirmation card. If the user asks to cancel, acknowledge cancellation without dispatching.`;
  }

  /**
   * Read-only summary of recent confirmed DSH dispatches in this topic so the Bot knows
   * when a user confirmed dispatch, its target session, and its verified status/files.
   */
  dispatchContextSummary(session: BotAuthenticatedSession, topic: BotPrivateTopic): string | undefined {
    if (!dispatchConfigEnabled(session)) return undefined;
    const owner = ownerOf(session);
    const sanitizePromptLabel = (raw: string) => JSON.stringify(raw.replace(/[\r\n\t\x00-\x1f\x7f-\x9f]+/gu, " ").trim().slice(0, 128));
    const tasks = this.deps.ledger.dispatchConfig
      .listTasksForTopic(owner, makeTopic(topic), 5)
      .filter(intent => intent.delivery !== "prepared" && this.deps.dsh.canSee(session, intent.target.hostId));
    if (tasks.length === 0) return undefined;
    const lines = tasks.map(intent => {
      const files = intent.files.length ? `[${intent.files.slice(0, 5).map(f => sanitizePromptLabel(f.name)).join(", ")}]` : "[]";
      const applied = intent.applied ? formatChoiceCompact(intent.applied) : "pending";
      const req = formatChoiceCompact(intent.requested);
      const sess = intent.boundSessionId ?? "unassigned";
      return `- attemptId=${intent.attemptId} dispatchId=${intent.dispatchId} host=${sanitizePromptLabel(intent.hostName)} (${intent.target.hostId}) workspace=${sanitizePromptLabel(intent.workspaceName)} session=${sess} mode=${intent.target.mode} delivery=${intent.delivery} result=${intent.result} verification=${intent.verification} requested=${sanitizePromptLabel(req)} applied=${sanitizePromptLabel(applied)} evidenceRef=${intent.evidenceRef ?? "none"} files=${files} updatedAt=${new Date(intent.updatedAt).toISOString()}`;
    });
    return [
      "Recent confirmed DSH dispatches in this thread (authoritative ledger facts, isolated to this Bot & topic):",
      ...lines,
      DISPATCH_CONTEXT_RULES,
    ].join("\n");
  }

  /** Return the newest active non-expired pending preview for reconnect recovery, if any. */
  latestPendingPreview(session: BotAuthenticatedSession, topic: BotPrivateTopic): { originRef: string; originRevision: number; previewId: string } | null {
    if (!dispatchConfigEnabled(session)) return null;
    const owner = ownerOf(session);
    const pending = this.deps.ledger.dispatchConfig.getLatestPendingPreview(owner, makeTopic(topic), this.#now());
    if (!pending) return null;
    const origin = this.deps.ledger.dispatchConfig.getOrigin(owner, pending.preview.originRef);
    return {
      originRef: pending.preview.originRef,
      originRevision: origin?.revision ?? 1,
      previewId: pending.preview.previewId,
    };
  }

  /** Open the adjustable confirmation sheet for a target the turn already verified. Does not create a session. */
  async presentVerified(
    session: BotAuthenticatedSession,
    topic: BotPrivateTopic,
    turnId: string,
    userMessageId: string,
    choice: StoredTargetChoice & {
      instruction?: string;
      title?: string;
      recommendedPick?: { provider?: string; model: string; reasoningEffort?: string };
    },
    signal: AbortSignal,
  ): Promise<
    | { status: "opened"; originRef: string; originRevision: number; previewId: string; confirmId: string; ready: boolean; choice?: DispatchModelChoice; reasonCode?: string }
    | { status: "existing_task"; dispatchId: string; attemptId: string; delivery: string; result: string; hostName: string; workspaceName: string }
  > {
    const policy = this.assertAccess(session);
    const owner = ownerOf(session);
    const normTopic = makeTopic(topic);
    const now = this.#now();
    this.#rememberOwner(owner);

    // T22: If an earlier dispatch on this exact host/workspace/session is in-flight or unknown,
    // surface it for verification instead of creating a duplicate dispatch.
    const existingTasks = this.deps.ledger.dispatchConfig.listTasksForTopic(owner, normTopic, 50);
    const unknownOrInFlight = existingTasks.find(t =>
      (t.delivery === "unknown" || t.result === "unknown" || t.delivery === "sending" || t.delivery === "creating" || t.delivery === "configuring")
      && t.target.hostId === choice.target.hostId
      && t.target.workspaceId === choice.target.workspaceId
      && (choice.target.mode === "create" || t.boundSessionId === choice.target.sessionId),
    );
    if (unknownOrInFlight) {
      return {
        status: "existing_task",
        dispatchId: unknownOrInFlight.dispatchId,
        attemptId: unknownOrInFlight.attemptId,
        delivery: unknownOrInFlight.delivery,
        result: unknownOrInFlight.result,
        hostName: unknownOrInFlight.hostName,
        workspaceName: unknownOrInFlight.workspaceName,
      };
    }

    const compiled = (choice.instruction ?? "").trim().slice(0, 16_000);
    if (!compiled) throw new BotError("protocol/args-invalid", "dispatch instruction cannot be empty");

    // Supersede any stale unconfirmed preview in the same topic so edits update the active configuration cleanly.
    this.deps.ledger.dispatchConfig.cancelPendingPreviewsForTopic(owner, normTopic, now);

    const originRef = newDispatchOpaqueId("orig");
    const expiresAt = Math.min(now + PREVIEW_TTL_MS, session.leaseExpiresAt, policy.expiresAt);
    const record = !normTopic.spaceId && !normTopic.contextId
      && !this.deps.ledger.spaces.threadScope(session.botId, session.accountId, normTopic.threadId)
      ? this.deps.readUserMessage?.({ botId: session.botId, accountId: session.accountId, threadId: normTopic.threadId }, turnId, userMessageId)
      : null;
    const verifiedHuman = record && record.sourceKind === "user" && !record.hasAttachments && !record.isQuoteEnvelope && record.text.trim() === compiled
      ? verifyPersonalHumanSource(record.text)
      : null;
    const finalInstruction = verifiedHuman?.ok && record ? record.text : compiled;
    const originEntry: StoredOrigin = {
      originRef,
      owner: dispatchOwnerKey(owner),
      topic: normTopic,
      kind: verifiedHuman?.ok ? "message" : "direct",
      source: {
        ...normTopic,
        turnId,
        requestId: `req_${originRef}`,
        sourceKind: "user",
        sourceMessageId: userMessageId,
        sourceRevision: record?.revision ?? 1,
      },
      ...(verifiedHuman?.ok && record ? {
        humanSource: {
          ...normTopic,
          turnId,
          userMessageId,
          textDigest: verifiedHuman.textDigest,
          origin: "user_message" as const,
          revision: record.revision,
        },
      } : {}),
      instruction: finalInstruction,
      instructionDigest: sha256(finalInstruction),
      revision: 1,
      expiresAt,
      executeBy: now + PERSONAL_EXECUTE_TTL_MS,
      state: "active",
      needsSecondCheck: false,
    };
    const opId = `op_${randomBytes(16).toString("base64url")}`;
    const origin = this.deps.ledger.dispatchConfig.saveOrigin(owner, opId, sha256(opId), originEntry, now);
    const preview = await this.materializePreview(
      session,
      owner,
      normTopic,
      origin,
      choice,
      policy.policyRevision,
      policy.expiresAt,
      now,
      signal,
      `op_${randomBytes(16).toString("base64url")}`,
      choice.recommendedPick,
    );
    const refreshedOrigin = this.deps.ledger.dispatchConfig.getOrigin(owner, origin.originRef) ?? origin;
    this.deps.onDispatchPreview?.({
      ownerKey: dispatchOwnerKey(owner),
      threadId: normTopic.threadId,
      originRef: refreshedOrigin.originRef,
      originRevision: refreshedOrigin.revision,
      previewId: preview.previewId,
    });
    return {
      status: "opened",
      originRef: refreshedOrigin.originRef,
      originRevision: refreshedOrigin.revision,
      previewId: preview.previewId,
      confirmId: preview.confirmId,
      ready: preview.ready,
      ...(preview.choice ? { choice: preview.choice } : {}),
      ...(preview.reasonCode ? { reasonCode: preview.reasonCode } : {}),
    };
  }

  /** Check whether a persisted user message is eligible for a `kind: "dispatch"` reply action. */
  canDispatchMessage(session: BotAuthenticatedSession, topic: BotPrivateTopic, turnId: string, userMessageId: string): boolean {
    if (!dispatchConfigEnabled(session) || topic.spaceId || topic.contextId) return false;
    if (this.deps.ledger.spaces.threadScope(session.botId, session.accountId, topic.threadId)) return false;
    const record = this.deps.readUserMessage?.({ botId: session.botId, accountId: session.accountId, threadId: topic.threadId }, turnId, userMessageId);
    if (!record || record.sourceKind !== "user" || record.hasAttachments || record.isQuoteEnvelope) return false;
    return verifyPersonalHumanSource(record.text).ok;
  }

  private handleOrigin(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: Extract<NonNullable<ReturnType<typeof parseBotDispatchConfigRpcArgs>>, { operationId: string }>,
    policyExpiresAt: number,
    now: number,
  ) {
    const topic = makeTopic(args);
    const argsDigest = sha256(platformCanonicalJson(args));
    const ok = dispatchOwnerKey(owner);
    const originRef = newDispatchOpaqueId("orig");
    const expiresAt = Math.min(now + PREVIEW_TTL_MS, session.leaseExpiresAt, policyExpiresAt);

    let origin: StoredOrigin;
    const kind = (args as { kind: "message" | "pending" | "direct" | "recheck" }).kind;
    if (kind === "message") {
      const m = args as { kind: "message"; turnId: string; userMessageId: string };
      if (topic.spaceId || topic.contextId || this.deps.ledger.spaces.threadScope(session.botId, session.accountId, topic.threadId)) {
        throw new BotError("permission/denied", "space-bound messages cannot dispatch via private chat");
      }
      const record = this.deps.readUserMessage?.({ botId: session.botId, accountId: session.accountId, threadId: topic.threadId }, m.turnId, m.userMessageId);
      if (!record || record.sourceKind !== "user" || record.hasAttachments || record.isQuoteEnvelope) {
        throw new BotError("private/stale", "origin message cannot be verified as plain user text");
      }
      const human = verifyPersonalHumanSource(record.text);
      if (!human.ok) throw new BotError("private/stale", `origin invalid: ${human.reason}`);
      origin = {
        originRef, owner: ok, topic, kind: "message",
        source: { threadId: topic.threadId, turnId: m.turnId, requestId: `req_${originRef}`, sourceKind: "user", sourceMessageId: m.userMessageId, sourceRevision: record.revision },
        humanSource: { ...topic, turnId: m.turnId, userMessageId: m.userMessageId, textDigest: human.textDigest, origin: "user_message", revision: record.revision },
        instruction: record.text,
        instructionDigest: human.textDigest,
        revision: 1,
        expiresAt,
        executeBy: now + PERSONAL_EXECUTE_TTL_MS,
        state: "active",
        needsSecondCheck: false,
      };
    } else if (kind === "direct") {
      const d = args as { kind: "direct"; text: string; replace?: { itemId: string; queueRevision: number } };
      const human = verifyPersonalHumanSource(d.text);
      if (!human.ok) throw new BotError("protocol/args-invalid", `direct text invalid: ${human.reason}`);
      const turnId = `direct_${originRef}`;
      const userMessageId = `dir_${originRef}`;
      origin = {
        originRef, owner: ok, topic, kind: "direct",
        source: { ...topic, turnId, requestId: `req_${originRef}`, sourceKind: "user", sourceMessageId: userMessageId, sourceRevision: 1 },
        humanSource: { ...topic, turnId, userMessageId, textDigest: human.textDigest, origin: "direct_entry", revision: 1 },
        instruction: d.text,
        instructionDigest: human.textDigest,
        ...(d.replace ? { replaceItemId: d.replace.itemId, replaceQueueRevision: d.replace.queueRevision } : {}),
        revision: 1,
        expiresAt,
        executeBy: now + PERSONAL_EXECUTE_TTL_MS,
        state: "active",
        needsSecondCheck: true,
      };
    } else if (kind === "pending") {
      const p = args as { kind: "pending"; confirmId: string };
      const info = this.deps.readPendingDispatch?.(session, topic.threadId, p.confirmId);
      if (!info || info.expiresAt <= now) throw new BotError("confirm/expired");
      origin = {
        originRef, owner: ok, topic, kind: "pending",
        source: info.source,
        instruction: info.instruction,
        instructionDigest: sha256(info.instruction),
        pendingConfirmId: info.confirmId,
        ...(info.planGoalId ? { planGoalId: info.planGoalId } : {}),
        ...(info.planItemId ? { planItemId: info.planItemId } : {}),
        revision: 1,
        expiresAt: Math.min(expiresAt, info.expiresAt),
        state: "active",
        needsSecondCheck: false,
      };
    } else {
      const r = args as { kind: "recheck"; dispatchId: string; attemptId: string; queueRevision?: number };
      const prior = this.deps.ledger.dispatchConfig.getIntentByIds(owner, r.dispatchId, r.attemptId);
      if (!prior || dispatchTopicKey(prior.topic) !== dispatchTopicKey(topic)) throw new BotError("confirm/not-found");
      if (prior.delivery === "accepted" || prior.delivery === "sending" || prior.delivery === "unknown") {
        throw new BotError("dsh/target-changed", "cannot recheck an already sent or unknown dispatch");
      }
      if (!prior.boundSessionId || !prior.queueItemId) throw new BotError("dsh/target-changed");
      // Verify verbatim instruction directly from persisted personal queue (never synthesize).
      const inspected = this.deps.ledger.personal.inspect(session, prior.target.hostId, prior.boundSessionId);
      const qItem = inspected.items.find(i => i.itemId === prior.queueItemId);
      if (!qItem || qItem.textDigest !== prior.instructionDigest) throw new BotError("dsh/target-changed");
      if (r.queueRevision !== undefined && inspected.queueRevision !== r.queueRevision) throw new BotError("private/stale");
      origin = {
        originRef, owner: ok, topic, kind: "recheck",
        source: prior.source,
        ...(prior.humanSource ? { humanSource: prior.humanSource } : {}),
        instruction: qItem.text,
        instructionDigest: qItem.textDigest,
        replaceItemId: prior.queueItemId,
        replaceQueueRevision: inspected.queueRevision,
        recheckDispatchId: prior.dispatchId,
        recheckAttemptId: prior.attemptId,
        recheckQueueRevision: inspected.queueRevision,
        revision: 1,
        expiresAt,
        executeBy: Math.max(now + 1, Math.min(prior.executeBy, now + PERSONAL_EXECUTE_TTL_MS)),
        state: "active",
        needsSecondCheck: prior.route === "personal",
      };
    }

    const saved = this.deps.ledger.dispatchConfig.saveOrigin(owner, args.operationId, argsDigest, origin, now);
    return {
      schemaVersion: 1,
      originRef: saved.originRef,
      originRevision: saved.revision,
      expiresAt: saved.expiresAt,
      ...(saved.previewId ? { previewId: saved.previewId } : {}),
    };
  }

  private async handleOptions(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: { threadId: string; spaceId?: string; contextId?: string; originRef?: string; previewId?: string; parentOptionId?: string; expectedRevision?: number; cursor?: string; limit?: number },
    policyRevision: number,
    policyExpiresAt: number,
    now: number,
    signal: AbortSignal,
  ) {
    const refKey = args.previewId ? `preview:${args.previewId}` : args.originRef ? `origin:${args.originRef}` : "root";
    const expiresAt = Math.min(now + OPTION_TTL_MS, session.leaseExpiresAt, policyExpiresAt);
    const limit = Math.min(BOT_DISPATCH_CATALOG_MAX_PAGE, Math.max(1, args.limit ?? 20));
    let offset = 0;
    if (args.cursor !== undefined) {
      const m = /^opt_(\d+)$/u.exec(args.cursor);
      if (!m) throw new BotError("protocol/args-invalid", "invalid options cursor");
      offset = Number.parseInt(m[1]!, 10);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new BotError("protocol/args-invalid");
    }
    const revision = (args.expectedRevision ?? 0) + Math.floor(offset / limit) + 1;
    const allItems: DispatchTargetOption[] = [];
    const personalAllowed = isPersonalOwner(this.deps.admission, session);
    const originForOptions = args.previewId
      ? (() => {
        const pv = this.deps.ledger.dispatchConfig.getPreview(owner, args.previewId);
        return pv ? this.deps.ledger.dispatchConfig.getOrigin(owner, pv.preview.originRef) : null;
      })()
      : args.originRef
        ? this.deps.ledger.dispatchConfig.getOrigin(owner, args.originRef)
        : null;
    const allowPersonalRoute = personalAllowed && (!(args.previewId || args.originRef) || Boolean(originForOptions?.humanSource));

    if (!args.parentOptionId) {
      for (const host of this.deps.dsh.authorizedHosts(session)) {
        allItems.push({ kind: "host", optionId: host.hostId, label: host.displayAlias ?? host.displayName, revision, expiresAt });
      }
    } else if (!args.parentOptionId.includes("::")) {
      const hostId = args.parentOptionId;
      const host = this.deps.dsh.authorizedHosts(session).find(h => h.hostId === hostId);
      if (!host) throw new BotError("permission/denied");
      const res = await this.deps.dsh.read(session, { action: "list_workspaces", hostId }, signal, undefined, false, true) as { workspaces: { workspaceId: string; title: string }[] };
      for (const ws of res.workspaces) {
        allItems.push({ kind: "workspace", optionId: `${hostId}::${ws.workspaceId}`, label: ws.title, revision, expiresAt });
      }
    } else {
      const [hostId, workspaceId] = args.parentOptionId.split("::");
      if (!hostId || !workspaceId) throw new BotError("protocol/args-invalid");
      const host = this.deps.dsh.authorizedHosts(session).find(h => h.hostId === hostId);
      if (!host) throw new BotError("permission/denied");
      const wsRes = await this.deps.dsh.read(session, { action: "list_workspaces", hostId }, signal, undefined, false, true) as { workspaces: { workspaceId: string; title: string }[] };
      const ws = wsRes.workspaces.find(w => w.workspaceId === workspaceId);
      if (!ws) throw new BotError("dsh/target-changed");
      const sessRes = await this.deps.dsh.read(session, { action: "list_sessions", hostId, workspaceId }, signal, undefined, false, true) as { configRoute?: BotDispatchRoute; sessions: { sessionId: string; title: string }[] };
      const hostName = host.displayAlias ?? host.displayName;
      const pushTarget = (route: BotDispatchRoute, mode: "create" | "continue", sessionId?: string, sessionName?: string) => {
        const ref = `t_${sha256(`${hostId}:${workspaceId}:${route}:${mode}:${sessionId ?? ""}`).slice(0, 20)}`;
        const target: DispatchTarget = mode === "continue"
          ? { hostId, workspaceId, route, mode: "continue", sessionId: sessionId! }
          : { hostId, workspaceId, route, mode: "create" };
        this.#targetMeta.set(ref, { target, hostName, workspaceName: ws.title, ...(sessionName ? { sessionName } : {}) });
        allItems.push({
          kind: "target",
          targetRef: ref,
          mode,
          route,
          ...(sessionId ? { sessionId } : {}),
          label: mode === "create"
            ? `${ws.title} · 新建${route === "personal" ? "（个人队列）" : ""}`
            : `${sessionName ?? sessionId} · 续发${route === "personal" ? "（个人队列）" : ""}`,
          revision,
          expiresAt,
        });
      };
      const ordinary = sessRes.configRoute !== 'personal';
      const personal = allowPersonalRoute && sessRes.configRoute !== 'ordinary';
      if (ordinary) pushTarget("ordinary", "create");
      if (personal) pushTarget("personal", "create");
      for (const s of sessRes.sessions) {
        if (ordinary) pushTarget("ordinary", "continue", s.sessionId, s.title);
        if (personal) pushTarget("personal", "continue", s.sessionId, s.title);
      }
    }

    const slice = allItems.slice(offset, offset + limit);
    const nextCursor = offset + slice.length < allItems.length ? `opt_${offset + slice.length}` : undefined;
    const page: DispatchOptionPage = { items: slice, revision, ...(nextCursor ? { nextCursor } : {}) };
    this.deps.ledger.dispatchConfig.saveOptionPage(owner, `${refKey}:${args.parentOptionId ?? ""}`, revision, policyRevision, page, expiresAt);
    return { schemaVersion: 1, ...page };
  }

  private resolveTargetRef(owner: DispatchOwner, refKey: string, optionsRevision: number, policyRevision: number, targetRef: string, now: number): StoredTargetChoice {
    const meta = this.#targetMeta.get(targetRef);
    if (!meta) throw new BotError("dsh/target-changed", "unknown targetRef");
    // Validate against persisted option page bound to current policyRevision & expiry.
    const parentKey = `${refKey}:${meta.target.hostId}::${meta.target.workspaceId}`;
    const found = this.deps.ledger.dispatchConfig.findOptionRef(owner, parentKey, optionsRevision, policyRevision, targetRef, now);
    if (!found) throw new BotError("dsh/target-changed", "target option expired or policy changed");
    return meta;
  }

  private async handlePrepare(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { operationId: string; originRef: string; originRevision: number; targetRef?: string; optionsRevision?: number },
    policyRevision: number,
    policyExpiresAt: number,
    now: number,
    signal: AbortSignal,
  ) {
    const topic = makeTopic(args);
    const origin = this.deps.ledger.dispatchConfig.getOrigin(owner, args.originRef);
    if (!origin || dispatchTopicKey(origin.topic) !== dispatchTopicKey(topic)) throw new BotError("confirm/not-found");
    if (origin.expiresAt <= now) throw new BotError("confirm/expired");
    if (origin.previewId) {
      const existing = this.deps.ledger.dispatchConfig.getPreview(owner, origin.previewId);
      if (existing) return { schemaVersion: 1, kind: "preview" as const, preview: existing.preview };
    }
    if (origin.revision !== args.originRevision) throw new BotError("private/stale");

    let resolved: StoredTargetChoice | undefined;
    if (args.targetRef) {
      if (!args.optionsRevision) throw new BotError("protocol/args-invalid");
      resolved = this.resolveTargetRef(owner, `origin:${origin.originRef}`, args.optionsRevision, policyRevision, args.targetRef, now);
    } else if (origin.kind === "pending" && origin.pendingConfirmId) {
      const info = this.deps.readPendingDispatch?.(session, topic.threadId, origin.pendingConfirmId);
      if (!info) throw new BotError("confirm/expired");
      resolved = { target: info.target, hostName: info.hostName, workspaceName: info.workspaceName, ...(info.sessionName ? { sessionName: info.sessionName } : {}) };
    } else if (origin.kind === "recheck" && origin.recheckDispatchId && origin.recheckAttemptId) {
      const prior = this.deps.ledger.dispatchConfig.getIntentByIds(owner, origin.recheckDispatchId, origin.recheckAttemptId);
      if (!prior || !prior.boundSessionId) throw new BotError("dsh/target-changed");
      resolved = {
        target: { hostId: prior.target.hostId, workspaceId: prior.target.workspaceId, route: prior.route, mode: "continue", sessionId: prior.boundSessionId },
        hostName: prior.hostName,
        workspaceName: prior.workspaceName,
        ...(prior.sessionName ? { sessionName: prior.sessionName } : {}),
      };
    }

    if (!resolved) {
      const page = await this.handleOptions(session, owner, { ...topic, originRef: origin.originRef }, policyRevision, policyExpiresAt, now, signal);
      return { schemaVersion: 1, kind: "select" as const, originRef: origin.originRef, originRevision: origin.revision, page: { items: page.items, revision: page.revision, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) } };
    }

    const preview = await this.materializePreview(session, owner, topic, origin, resolved, policyRevision, policyExpiresAt, now, signal, args.operationId);
    return { schemaVersion: 1, kind: "preview" as const, preview };
  }

  private async materializePreview(
    session: BotSessionActor,
    owner: DispatchOwner,
    topic: BotPrivateTopic,
    origin: StoredOrigin,
    resolved: StoredTargetChoice,
    policyRevision: number,
    policyExpiresAt: number,
    now: number,
    signal: AbortSignal,
    operationId: string,
    recommendedPick?: { provider?: string; model: string; reasoningEffort?: string },
  ): Promise<DispatchPreview> {
    if (resolved.target.route === "personal") {
      if (!origin.humanSource) throw new BotError("permission/denied", "personal queue requires verified human source");
      if (!isPersonalOwner(this.deps.admission, session)) throw new BotError("permission/denied");
    }
    const { catalog, grantEpoch, switchRevision } = await this.deps.dsh.configCatalog(session, {
      schemaVersion: 1,
      target: resolved.target,
    }, signal);
    const defaults = defaultChoiceFromCatalog(catalog, recommendedPick);
    const previewId = newDispatchOpaqueId("pv");
    const confirmId = newDispatchOpaqueId("cfm");
    // Preview lifetime follows the user confirmation window (clamped by origin, session lease, and policy)
    // rather than an ephemeral ~25s Bridge read-lease; confirm always re-acquires a live config lease and
    // re-checks catalogRevision/configRevision on the target host.
    const expiresAt = Math.min(origin.expiresAt, session.leaseExpiresAt, policyExpiresAt, now + PREVIEW_TTL_MS);
    const executeBy = resolved.target.route === "personal" ? (origin.executeBy ?? now + PERSONAL_EXECUTE_TTL_MS) : undefined;
    const partialPreview: DispatchPreview = {
      previewId,
      originRef: origin.originRef,
      source: origin.source,
      confirmId,
      target: resolved.target,
      hostName: resolved.hostName,
      workspaceName: resolved.workspaceName,
      ...(resolved.sessionName ? { sessionName: resolved.sessionName } : {}),
      instruction: origin.instruction,
      instructionDigest: origin.instructionDigest,
      catalog,
      ...(defaults.pick ? { pick: defaults.pick } : {}),
      ...(defaults.choice ? { choice: defaults.choice } : {}),
      scope: "session",
      revision: 1,
      bindingDigest: "",
      expiresAt,
      ready: defaults.ready && !catalog.busy,
      ...(resolved.target.route === "personal" && origin.humanSource ? { humanSource: origin.humanSource } : {}),
      ...(executeBy !== undefined ? { executeBy } : {}),
      ...(defaults.reasonCode ? { reasonCode: defaults.reasonCode } : catalog.busy ? { reasonCode: "session_busy" } : {}),
      ...(origin.needsSecondCheck || resolved.target.route === "personal" ? { needsSecondCheck: true } : {}),
    };
    const bindingDigest = computeBinding(partialPreview, owner, topic.threadId, {
      policyRevision, grantEpoch, switchRevision,
    });
    const entry: StoredPreview = {
      preview: { ...partialPreview, bindingDigest },
      owner: dispatchOwnerKey(owner),
      topic,
      grantEpoch,
      policyRevision,
      switchRevision,
      state: "pending",
      createdAt: now,
      updatedAt: now,
    };
    return this.deps.ledger.dispatchConfig.savePreview(owner, operationId, sha256(operationId), entry, now).preview;
  }

  private handlePreview(owner: DispatchOwner, args: BotPrivateTopic & { previewId: string }, now: number) {
    const entry = this.deps.ledger.dispatchConfig.getPreview(owner, args.previewId);
    if (!entry || dispatchTopicKey(entry.topic) !== dispatchTopicKey(makeTopic(args))) throw new BotError("confirm/not-found");
    const expired = entry.state === "expired" || entry.preview.expiresAt <= now;
    return { schemaVersion: 1, preview: entry.preview, ...(expired ? { expired: true as const } : {}) };
  }

  private async handleModels(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { previewId: string; expectedRevision: number; catalogRevision: string; cursor?: string; limit?: number },
    now: number,
    signal: AbortSignal,
  ) {
    const entry = this.deps.ledger.dispatchConfig.getPreview(owner, args.previewId);
    if (!entry || dispatchTopicKey(entry.topic) !== dispatchTopicKey(makeTopic(args))) throw new BotError("confirm/not-found");
    if (entry.preview.expiresAt <= now) throw new BotError("confirm/expired");
    if (entry.preview.revision !== args.expectedRevision || entry.preview.catalog.catalogRevision !== args.catalogRevision) {
      throw new BotError("private/stale");
    }
    const { catalog } = await this.deps.dsh.configCatalog(session, {
      schemaVersion: 1,
      target: entry.preview.target,
      ...(args.cursor ? { cursor: args.cursor } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
    }, signal, entry.grantEpoch, entry.switchRevision);
    return { schemaVersion: 1, catalog };
  }

  private async handleRevise(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { previewId: string; operationId: string; expectedRevision: number; targetRef?: string; optionsRevision?: number; pick?: { provider: string; model: string; choice?: DispatchModelChoice } },
    policyRevision: number,
    now: number,
    signal: AbortSignal,
  ) {
    const topic = makeTopic(args);
    const current = this.deps.ledger.dispatchConfig.getPreview(owner, args.previewId);
    if (!current || dispatchTopicKey(current.topic) !== dispatchTopicKey(topic)) throw new BotError("confirm/not-found");
    if (current.preview.expiresAt <= now) throw new BotError("confirm/expired");
    if (current.preview.revision !== args.expectedRevision) throw new BotError("private/stale");

    if (args.targetRef) {
      if (!args.optionsRevision) throw new BotError("protocol/args-invalid");
      const resolved = this.resolveTargetRef(owner, `preview:${args.previewId}`, args.optionsRevision, policyRevision, args.targetRef, now);
      const origin = this.deps.ledger.dispatchConfig.getOrigin(owner, current.preview.originRef);
      let nextExecuteBy: number | undefined;
      if (resolved.target.route === "personal") {
        if (!isPersonalOwner(this.deps.admission, session)) throw new BotError("permission/denied");
        if (!origin?.humanSource) throw new BotError("permission/denied", "personal queue requires verified human source");
        if (!this.#verifyLiveUserSource(session, origin.humanSource)) {
          throw new BotError("private/stale", "origin message withdrawn or changed");
        }
        const computed = Math.min(current.preview.executeBy ?? Infinity, origin.executeBy ?? Infinity, now + PERSONAL_EXECUTE_TTL_MS);
        if (!Number.isFinite(computed) || computed <= now) throw new BotError("confirm/expired");
        nextExecuteBy = computed;
      }
      const { catalog, grantEpoch, switchRevision } = await this.deps.dsh.configCatalog(session, {
        schemaVersion: 1,
        target: resolved.target,
      }, signal);
      const defaults = defaultChoiceFromCatalog(catalog);
      const saved = this.deps.ledger.dispatchConfig.revisePreview(owner, topic, args.previewId, args.operationId, sha256(platformCanonicalJson(args)), args.expectedRevision, now, entry => {
        const {
          sessionName: _prevSessionName,
          pick: _prevPick,
          choice: _prevChoice,
          reasonCode: _prevReason,
          humanSource: _prevHuman,
          executeBy: _prevExecBy,
          needsSecondCheck: _prevSecond,
          ...basePreview
        } = entry.preview;
        const resolvedReason = defaults.reasonCode ?? (catalog.busy ? "session_busy" : undefined);
        const routeFields = resolved.target.route === "personal"
          ? {
            humanSource: origin!.humanSource!,
            executeBy: Math.min(entry.preview.executeBy ?? Infinity, origin?.executeBy ?? Infinity, nextExecuteBy ?? Infinity),
            needsSecondCheck: true,
          }
          : origin?.needsSecondCheck
            ? { needsSecondCheck: true }
            : {};
        const nextPreview: DispatchPreview = {
          ...basePreview,
          target: resolved.target,
          hostName: resolved.hostName,
          workspaceName: resolved.workspaceName,
          ...(resolved.sessionName ? { sessionName: resolved.sessionName } : {}),
          catalog,
          ...(defaults.pick ? { pick: defaults.pick } : {}),
          ...(defaults.choice ? { choice: defaults.choice } : {}),
          ready: defaults.ready && !catalog.busy,
          ...(resolvedReason ? { reasonCode: resolvedReason } : {}),
          // NEVER extend expiresAt or executeBy, and don't truncate to a short read-lease TTL.
          expiresAt: entry.preview.expiresAt,
          ...routeFields,
        };
        const bindingDigest = computeBinding(nextPreview, owner, topic.threadId, { policyRevision, grantEpoch, switchRevision });
        const candidate: DispatchPreview = { ...nextPreview, bindingDigest };
        if (!parseBotDispatchConfigResult("bot/dispatch/revise", { schemaVersion: 1, preview: candidate })) {
          throw new BotError("internal/error", "invalid revised preview");
        }
        return { ...entry, preview: candidate, grantEpoch, policyRevision, switchRevision };
      });
      return { schemaVersion: 1, preview: saved.preview };
    }

    if (!args.pick) throw new BotError("protocol/args-invalid");
    let catalogForPick = current.preview.catalog;
    const alreadyLoaded = catalogForPick.models.some(m => m.provider === args.pick!.provider && m.model === args.pick!.model);
    if (!alreadyLoaded && catalogForPick.nextCursor) {
      const merged = [...catalogForPick.models];
      const seen = new Set(merged.map(m => `${m.provider}\0${m.model}`));
      let cursor: string | undefined = catalogForPick.nextCursor;
      for (let pageNo = 0; cursor && pageNo < 20; pageNo++) {
        const { catalog: nextPage } = await this.deps.dsh.configCatalog(session, {
          schemaVersion: 1,
          target: current.preview.target,
          cursor,
        }, signal, current.grantEpoch, current.switchRevision);
        if (nextPage.catalogRevision !== current.preview.catalog.catalogRevision) {
          throw new BotError("dsh/target-changed", "model catalog changed");
        }
        for (const m of nextPage.models) {
          const k = `${m.provider}\0${m.model}`;
          if (!seen.has(k)) { seen.add(k); merged.push(m); }
        }
        if (seen.has(`${args.pick.provider}\0${args.pick.model}`)) break;
        cursor = nextPage.nextCursor;
      }
      catalogForPick = { ...catalogForPick, models: merged };
    }
    const picked = validateModelPick(catalogForPick, args.pick);
    const saved = this.deps.ledger.dispatchConfig.revisePreview(owner, topic, args.previewId, args.operationId, sha256(platformCanonicalJson(args)), args.expectedRevision, now, entry => {
      const nextPreview: DispatchPreview = {
        ...entry.preview,
        pick: picked.pick,
        choice: picked.choice,
        ready: picked.ready && !entry.preview.catalog.busy,
        reasonCode: picked.reasonCode ?? (entry.preview.catalog.busy ? "session_busy" : undefined),
      };
      if (!nextPreview.choice) delete (nextPreview as { choice?: unknown }).choice;
      if (!nextPreview.reasonCode) delete (nextPreview as { reasonCode?: string }).reasonCode;
      const bindingDigest = computeBinding(nextPreview, owner, topic.threadId, {
        policyRevision: entry.policyRevision, grantEpoch: entry.grantEpoch, switchRevision: entry.switchRevision,
      });
      return { ...entry, preview: { ...nextPreview, bindingDigest } };
    });
    return { schemaVersion: 1, preview: saved.preview };
  }

  private async handleConfirm(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { previewId: string; confirmId: string; operationId: string; expectedRevision: number; bindingDigest: string; choice: DispatchModelChoice; scope: "session"; secondCheckConfirmed?: true },
    policyRevision: number,
    now: number,
    signal: AbortSignal,
  ) {
    const topic = makeTopic(args);
    const entry = this.deps.ledger.dispatchConfig.getPreview(owner, args.previewId);
    if (!entry) throw new BotError("confirm/not-found");
    if (entry.policyRevision !== policyRevision) throw new BotError("dsh/target-changed", "policy changed since preview");
    const host = this.deps.dsh.authorizedHosts(session).find(h => h.hostId === entry.preview.target.hostId);
    if (!host || host.grantEpoch !== entry.grantEpoch) throw new BotError("permission/denied");
    if (this.deps.dsh.switchRevision(session).revision !== entry.switchRevision) throw new BotError("dsh/target-changed");
    const preOrigin = this.deps.ledger.dispatchConfig.getOrigin(owner, entry.preview.originRef);
    const liveHumanSource = entry.preview.humanSource ?? preOrigin?.humanSource;
    if (!this.#verifyLiveUserSource(session, liveHumanSource)) {
      throw new BotError("private/stale", "origin message withdrawn or changed");
    }

    const { intent, origin, replayed } = this.deps.ledger.dispatchConfig.confirmAtomic({
      owner,
      topic,
      previewId: args.previewId,
      confirmId: args.confirmId,
      operationId: args.operationId,
      argsDigest: sha256(platformCanonicalJson(args)),
      expectedRevision: args.expectedRevision,
      bindingDigest: args.bindingDigest,
      choice: args.choice,
      secondCheckConfirmed: args.secondCheckConfirmed,
      now,
      title: summarizeTitle(entry.preview.instruction),
      extraCheck: orig => {
        if (entry.preview.target.route === "personal" && !isPersonalOwner(this.deps.admission, session)) {
          throw new BotError("permission/denied");
        }
        if (entry.preview.target.route === "ordinary" && entry.preview.target.mode === "continue"
          && this.deps.ledger.personal.hasQueuedOrActive(session, entry.preview.target.hostId, entry.preview.target.sessionId)) {
          throw new BotError("turn/busy", "personal queue holds pending work for this session");
        }
        if (orig.kind === "pending" && orig.pendingConfirmId) {
          if (this.deps.readPendingDispatch && !this.deps.readPendingDispatch(session, topic.threadId, orig.pendingConfirmId)) {
            throw new BotError("confirm/already-consumed");
          }
          this.deps.settlePendingDispatch?.(orig.pendingConfirmId, "claimed", now);
        }
      },
    });

    const canOpenWorkbench = session.context.dshDispatch === true && this.deps.dsh.usable(session);
    const includeReceipt = dispatchReceiptsEnabled(session);
    if (replayed) {
      return {
        schemaVersion: 1,
        operationId: args.operationId,
        dispatchId: intent.dispatchId,
        attemptId: intent.attemptId,
        task: this.deps.ledger.dispatchConfig.toWireTask(intent, canOpenWorkbench, includeReceipt),
      };
    }

    const bound = {
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      sendRequestId: intent.sendRequestId,
      target: intent.target,
      choice: intent.requested,
      catalogRevision: intent.catalogRevision,
      configRevision: intent.configRevision,
      instructionDigest: intent.instructionDigest,
      bindingDigest: intent.bindingDigest,
      executeBy: intent.executeBy,
      originRevision: intent.originRevision,
      sourceRevision: intent.sourceRevision,
    };

    if (intent.target.route === "personal") {
      await this.executeConfirmedPersonal(session, owner, intent, origin, entry.preview.instruction, bound, signal);
    } else {
      await this.executeConfirmedOrdinary(session, owner, intent, origin, entry.preview.instruction, bound, signal);
    }

    const latest = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId) ?? intent;
    return {
      schemaVersion: 1,
      operationId: args.operationId,
      dispatchId: latest.dispatchId,
      attemptId: latest.attemptId,
      task: this.deps.ledger.dispatchConfig.toWireTask(latest, canOpenWorkbench, includeReceipt),
    };
  }

  private async executeConfirmedOrdinary(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    intent: StoredIntent,
    origin: StoredOrigin,
    text: string,
    bound: { dispatchId: string; attemptId: string; sendRequestId: string; target: DispatchTarget; choice: DispatchModelChoice; catalogRevision: string; configRevision: string; instructionDigest: string; bindingDigest: string; executeBy: number; originRevision: number; sourceRevision: number },
    signal: AbortSignal,
  ): Promise<void> {
    let sessionId = intent.boundSessionId;
    let boundConfigRevision = intent.boundConfigRevision;
    try {
      if (intent.target.mode === "create" && !sessionId) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { delivery: "creating", result: "pending" }, this.#now());
        const opened = await this.deps.dsh.configOpen(session, { schemaVersion: 1, bound }, signal);
        sessionId = opened.sessionId;
        boundConfigRevision = opened.boundConfigRevision;
        this.deps.ledger.dispatchConfig.bindSessionAtomic(owner, intent.dispatchId, sessionId, boundConfigRevision, this.#now());
      }
      if (!sessionId) throw new BotError("dsh/result-unknown");
      this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { delivery: "configuring", result: "pending" }, this.#now());
      const sent = await this.deps.dsh.configSend(session, {
        schemaVersion: 1,
        bound,
        sessionId,
        text,
        ...(boundConfigRevision ? { boundConfigRevision } : {}),
      }, signal);
      this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
        delivery: "accepted",
        result: "running",
        applied: sent.applied,
        freshness: "current",
      }, this.#now());
      const acceptedIntent = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId) ?? intent;
      this.#recordTimelineAttempt(session, acceptedIntent, sessionId);
      this.#syncWatchForIntent(session, owner, acceptedIntent);
      if (origin.pendingConfirmId) this.deps.settlePendingDispatch?.(origin.pendingConfirmId, "settled", this.#now());
    } catch (error) {
      const code = error instanceof BotError ? error.code : "dsh/result-unknown";
      const explicitPreSendFail = code === "dsh/target-changed" || code === "permission/denied" || code === "dispatch/config-mismatch";
      if (explicitPreSendFail && !sessionId) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "denied", result: "not_sent", reasonCode: code.replace("/", "_"),
        }, this.#now());
      } else if (explicitPreSendFail && sessionId) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "configured", result: "not_sent", reasonCode: code.replace("/", "_"),
        }, this.#now());
      } else {
        // Keep persistent occupancy locked; NEVER auto-resend or open another session.
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "unknown", result: "unknown", freshness: "stale", reasonCode: "result_unknown",
        }, this.#now());
      }
      if (origin.pendingConfirmId) this.deps.settlePendingDispatch?.(origin.pendingConfirmId, "unknown", this.#now());
    }
  }

  private async executeConfirmedPersonal(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    intent: StoredIntent,
    origin: StoredOrigin,
    text: string,
    bound: { dispatchId: string; attemptId: string; sendRequestId: string; target: DispatchTarget; choice: DispatchModelChoice; catalogRevision: string; configRevision: string; instructionDigest: string; bindingDigest: string; executeBy: number; originRevision: number; sourceRevision: number },
    signal: AbortSignal,
  ): Promise<void> {
    if (!intent.humanSource) throw new BotError("permission/denied");
    const binding: PersonalDispatchBinding = {
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      sendRequestId: intent.sendRequestId,
      humanSource: intent.humanSource,
      requestedChoice: intent.requested,
      catalogRevision: intent.catalogRevision,
      configRevision: intent.configRevision,
      ...(intent.boundConfigRevision ? { boundConfigRevision: intent.boundConfigRevision } : {}),
      bindingDigest: intent.bindingDigest,
      executeBy: intent.executeBy,
      originRevision: intent.originRevision,
      sourceRevision: intent.sourceRevision,
    };

    try {
      if (!this.#verifyLiveUserSource(session, intent.humanSource)) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "denied", result: "not_sent", reasonCode: "source_invalid",
        }, this.#now());
        return;
      }
      if (origin.kind === "recheck" && origin.replaceItemId && intent.boundSessionId) {
        // Recheck rebinds the exact existing waiting/paused item without opening a session or duplicate enqueue.
        const rebound = this.deps.ledger.personal.rebindItem(
          session, intent.target.hostId, intent.boundSessionId, origin.replaceItemId, origin.recheckQueueRevision, binding, this.#now(),
        );
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "queued", result: "pending", queueItemId: rebound.itemId, queueRevision: rebound.queueRevision,
        }, this.#now());
        return;
      }
      if (origin.replaceItemId && origin.replaceQueueRevision !== undefined && intent.boundSessionId) {
        const replaced = this.deps.ledger.personal.replaceBoundItem(
          session, intent.target.hostId, intent.boundSessionId, origin.replaceItemId, origin.replaceQueueRevision, text, binding, this.#now(),
        );
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "queued", result: "pending", queueItemId: replaced.itemId, queueRevision: replaced.queueRevision,
        }, this.#now());
        return;
      }

      let sessionId = intent.boundSessionId;
      if (intent.target.mode === "create" && !sessionId) {
        const dest = sha256(platformCanonicalJson([intent.target.hostId, intent.target.workspaceId, intent.dispatchId]));
        this.deps.ledger.personalOpen.reserve(session.accountId, session.botId, intent.originRef, dest);
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { delivery: "creating", result: "pending" }, this.#now());
        const opened = await this.deps.dsh.configOpen(session, { schemaVersion: 1, bound }, signal);
        sessionId = opened.sessionId;
        binding.boundConfigRevision = opened.boundConfigRevision;
        this.deps.ledger.dispatchConfig.bindSessionAtomic(owner, intent.dispatchId, sessionId, opened.boundConfigRevision, this.#now());
        this.deps.ledger.personalOpen.bind(session.accountId, session.botId, intent.originRef, dest, sessionId);
      }
      if (!sessionId) throw new BotError("dsh/result-unknown");
      // Round 3 Issue 2: re-check authentic user source after async session creation, immediately before enqueue.
      if (!this.#verifyLiveUserSource(session, intent.humanSource)) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "denied", result: "not_sent", reasonCode: "source_invalid",
        }, this.#now());
        return;
      }
      const itemId = `pq_${sha256(intent.dispatchId).slice(0, 20)}`;
      const enqueued = this.deps.ledger.personal.enqueueBound(session, intent.target.hostId, sessionId, itemId, text, binding, this.#now());
      this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
        delivery: "queued", result: "pending", queueItemId: enqueued.itemId, queueRevision: enqueued.queueRevision,
      }, this.#now());
    } catch (error) {
      const code = error instanceof BotError ? error.code : "dsh/result-unknown";
      if (code === "dsh/target-changed" || code === "confirm/expired" || code === "permission/denied") {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "denied", result: "not_sent", reasonCode: code.replace("/", "_"),
        }, this.#now());
      } else {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: "unknown", result: "unknown", freshness: "stale", reasonCode: "enqueue_unknown",
        }, this.#now());
      }
    }
  }

  private handleDismiss(
    owner: DispatchOwner,
    args: BotPrivateTopic & { operationId: string; expectedRevision: number; previewId?: string; originRef?: string },
    now: number,
  ) {
    const out = this.deps.ledger.dispatchConfig.dismissAtomic({
      owner,
      topic: makeTopic(args),
      operationId: args.operationId,
      argsDigest: sha256(platformCanonicalJson(args)),
      expectedRevision: args.expectedRevision,
      previewId: args.previewId,
      originRef: args.originRef,
      now,
      onCancelled: origin => {
        if (origin.pendingConfirmId) this.deps.settlePendingDispatch?.(origin.pendingConfirmId, "denied", now);
      },
    });
    return { schemaVersion: 1, ...out };
  }

  private async handleInspect(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { dispatchId: string; attemptId: string },
    now: number,
    signal: AbortSignal,
  ) {
    const intent = this.deps.ledger.dispatchConfig.getIntentByIds(owner, args.dispatchId, args.attemptId);
    if (!intent || dispatchTopicKey(intent.topic) !== dispatchTopicKey(makeTopic(args))) {
      throw new BotError("confirm/not-found");
    }
    const canOpenWorkbench = session.context.dshDispatch === true && this.deps.dsh.usable(session);
    const includeReceipt = dispatchReceiptsEnabled(session);
    if (!this.deps.dsh.supportsDispatchConfig) {
      return { schemaVersion: 1, task: this.deps.ledger.dispatchConfig.toWireTask(intent, canOpenWorkbench, includeReceipt) };
    }
    try {
      const reply = await this.deps.dsh.configInspect(session, intent.target.hostId, intent.route, {
        schemaVersion: 1,
        dispatchId: intent.dispatchId,
        attemptId: intent.attemptId,
        sendRequestId: intent.sendRequestId,
        ...(intent.boundSessionId ? { sessionId: intent.boundSessionId } : {}),
      }, signal, intent.route === "personal");

      const files: StoredFileCoord[] = (reply.files ?? []).map(f => ({
        ref: makeFileRef(intent.attemptId, f.seq, f.index),
        name: f.name,
        hostId: intent.target.hostId,
        sessionId: reply.sessionId ?? intent.boundSessionId ?? "",
        seq: f.seq,
        index: f.index,
      })).filter(f => f.sessionId.length > 0);

      const evidenceRef = reply.runId && reply.verification === "matched" && reply.actual?.length
        ? `ev_${sha256(`${intent.attemptId}:${reply.runId}:${reply.actual[0]!.headerSeq}`).slice(0, 16)}`
        : intent.evidenceRef;

      const nextResult = reply.executionEnded
        ? (reply.turnOutcome === "failed" ? "failed"
          : reply.turnOutcome === "cancelled" ? "cancelled"
          : reply.turnOutcome === "interrupted" ? "interrupted"
          : reply.turnOutcome === "completed" && reply.delivery === "accepted" && reply.verification === "matched" && reply.runId && evidenceRef ? "succeeded"
          : "turn_end")
        : reply.pendingInteraction === true ? "needs_user"
        : reply.delivery === "accepted" ? ((reply.sessionBusy || (intent.result === "needs_user" && reply.pendingInteraction === false)) ? "running" : intent.result)
        : reply.delivery === "unknown" ? "unknown"
        : intent.result;

      const reasonCode = reply.reasonCode
        ?? (nextResult === "failed" ? "turn_failed"
          : nextResult === "cancelled" ? "turn_cancelled"
          : nextResult === "interrupted" ? "turn_interrupted"
          : nextResult === "needs_user" ? "pending_interaction"
          : undefined);

      const updated = this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
        delivery: reply.delivery,
        result: nextResult,
        ...(reply.sessionId && !intent.boundSessionId ? { boundSessionId: reply.sessionId } : {}),
        ...(reply.boundConfigRevision && !intent.boundConfigRevision ? { boundConfigRevision: reply.boundConfigRevision } : {}),
        ...(reply.applied ? { applied: reply.applied } : {}),
        ...(reply.actual ? { actual: reply.actual.slice(0, BOT_DISPATCH_ACTUAL_MAX_INLINE) } : {}),
        ...(reply.actualTruncated !== undefined ? { actualTruncated: reply.actualTruncated } : {}),
        verification: reply.verification,
        ...(reply.runId ? { runId: reply.runId } : {}),
        ...(evidenceRef ? { evidenceRef } : {}),
        reasonCode,
        freshness: "current",
        verifiedAt: Math.max(now, reply.observedAt),
        ...(files.length ? { files } : {}),
      }, now);
      await this.#maybeEmitMilestone(session, owner, updated, now);
      this.#syncWatchForIntent(session, owner, updated, intent.route === "personal" && !session.leaseExpiresAt);
      const latest = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId) ?? updated;
      return { schemaVersion: 1, task: this.deps.ledger.dispatchConfig.toWireTask(latest, canOpenWorkbench, includeReceipt) };
    } catch {
      const updated = this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
        freshness: "offline",
      }, now);
      return { schemaVersion: 1, task: this.deps.ledger.dispatchConfig.toWireTask(updated, canOpenWorkbench, includeReceipt) };
    }
  }

  private async handleCalls(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { dispatchId: string; attemptId: string; expectedRevision: number; cursor?: string; limit?: number },
    signal: AbortSignal,
  ) {
    const intent = this.deps.ledger.dispatchConfig.getIntentByIds(owner, args.dispatchId, args.attemptId);
    if (!intent || dispatchTopicKey(intent.topic) !== dispatchTopicKey(makeTopic(args))) {
      throw new BotError("confirm/not-found");
    }
    if (intent.revision !== args.expectedRevision) throw new BotError("private/stale");
    const reply = await this.deps.dsh.configInspect(session, intent.target.hostId, intent.route, {
      schemaVersion: 1,
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      sendRequestId: intent.sendRequestId,
      ...(intent.boundSessionId ? { sessionId: intent.boundSessionId } : {}),
      ...(args.cursor ? { cursor: args.cursor } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
    }, signal, intent.route === "personal");
    return {
      schemaVersion: 1,
      items: reply.actual ?? [],
      ...(reply.nextCursor ? { nextCursor: reply.nextCursor } : {}),
    };
  }

  private handlePersonalInspect(session: BotAuthenticatedSession, args: BotPrivateTopic & { hostId: string; sessionId: string }) {
    if (!isPersonalOwner(this.deps.admission, session)) throw new BotError("permission/denied");
    // Pure read-only: NEVER calls poll(), observe(), ack(), creates rows, or sends!
    return this.deps.ledger.personal.inspect(session, args.hostId, args.sessionId);
  }

  private handleResolve(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { ref: string; kind: "navigate" | "file" | "workbench"; dispatchId?: string; attemptId?: string },
  ) {
    const topic = makeTopic(args);
    if (args.kind === "file") {
      if (!args.dispatchId || !args.attemptId) throw new BotError("protocol/args-invalid");
      const intent = this.deps.ledger.dispatchConfig.getIntentByIds(owner, args.dispatchId, args.attemptId);
      if (!intent || dispatchTopicKey(intent.topic) !== dispatchTopicKey(topic)) throw new BotError("confirm/not-found");
      if (!this.deps.dsh.canSee(session, intent.target.hostId)) throw new BotError("permission/denied");
      const file = intent.files.find(f => f.ref === args.ref);
      if (!file) throw new BotError("confirm/not-found");
      return { schemaVersion: 1, kind: "file" as const, hostId: file.hostId, sessionId: file.sessionId, seq: file.seq, index: file.index, name: file.name };
    }
    if (args.kind === "workbench") {
      const attemptId = args.ref.startsWith("wb_") ? args.ref.slice(3) : args.attemptId;
      const tasks = this.deps.ledger.dispatchConfig.listTasksForTopic(owner, topic, 200);
      const intent = tasks.find(t => t.attemptId === attemptId);
      if (!intent || !intent.boundSessionId) throw new BotError("confirm/not-found");
      if (!this.deps.dsh.canSee(session, intent.target.hostId)) throw new BotError("permission/denied");
      return {
        schemaVersion: 1, kind: "workbench" as const,
        hostId: intent.target.hostId, hostName: intent.hostName, sessionId: intent.boundSessionId, workspaceName: intent.workspaceName,
      };
    }
    // navigate
    const tasks = this.deps.ledger.dispatchConfig.listTasksForTopic(owner, topic, 200);
    if (tasks.some(t => t.dispatchId === args.ref || t.attemptId === args.ref)) {
      return { schemaVersion: 1, kind: "navigate" as const, target: "task" as const, id: args.ref };
    }
    throw new BotError("confirm/not-found");
  }
}

export { randomBytes };
