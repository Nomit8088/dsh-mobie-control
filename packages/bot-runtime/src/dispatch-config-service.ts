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
  BOT_CAP_DISPATCH_PLAN,
  BOT_CAP_DISPATCH_RECEIPTS,
  BOT_DISPATCH_ACTUAL_MAX_INLINE,
  BOT_DISPATCH_CATALOG_MAX_PAGE,
  BOT_DISPATCH_PLAN_MAX_ITEMS,
  BotError,
  computeDispatchBindingDigest,
  isBotDispatchConfigMethod,
  parseBotDispatchConfigResult,
  parseBotDispatchConfigRpcArgs,
  platformCanonicalJson,
  type BotDispatchConfigMethod,
  type BotDispatchConfigRpcArgsMap,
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
  type DispatchPlanControl,
  type DispatchPreview,
  type DispatchTarget,
  type DispatchTargetOption,
  type DispatchWireTask,
  type DshConfigInspectReply,
  type DshDispatchChangedEvent,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex, type BotAuthenticatedSession, type BotSessionActor } from "./admission.ts";
import type { CoordBinding } from "./coord-ledger.ts";
import type { BotDshDispatch, DshDispatchWatchHandle } from "./dsh-dispatch.ts";
import {
  currentDispatchFiles,
  dispatchDependencyMet,
  dispatchOwnerKey,
  dispatchTopicKey,
  newDispatchOpaqueId,
  type DispatchOwner,
  type StoredFileCoord,
  type StoredIntent,
  type StoredOrigin,
  type StoredPreview,
} from "./dispatch-config-ledger.ts";
import { dispatchReceiptText, isDispatchMilestone } from "./dispatch-receipt-text.ts";
import { dispatchWorkSource, dispatchEvidenceRef } from "./work-dispatch.ts";
import { OriginalDispatch, type OriginalWorkOptions } from "./work-original-dispatch.ts";
import type { BotLedger } from "./ledger.ts";
import { verifyPersonalHumanSource, type PersonalConfigConsumerHooks, type PersonalDispatchBinding } from "./personal-queue.ts";

const sha256 = (value: string) => nodeSha256Hex(Buffer.from(value));
export const DISPATCH_CONTEXT_RULES = "For the current verified turn (result=succeeded and verification=matched, or verified failed/cancelled/interrupted), answer directly from the ledger without calling `bot_dsh_read`. Read only for running or unverified turns or explicit requests for live session details or logs. Accepted means receipt only. A completed turn and its evidence establish only this run. Never infer overall task completion, delivery or readability. Files are declarations only. An unknown file list, stale or offline record cannot establish current files or progress. NEVER call `bot_dsh_dispatch` again for an existing dispatch unless the user explicitly requests a new dispatch or confirms a retry.";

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

function plansEnabled(session: BotAuthenticatedSession) {
  return dispatchConfigEnabled(session) && session.context.dispatchPlan === true && session.context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN);
}

// Renewing the lease may change its id. A different login, device, binding or epoch cannot spend a saved grant.
function planActor(s: BotAuthenticatedSession) {
  if (!s.loginSessionId || !s.deviceId || !s.registrationId || !s.bindingId || !s.deviceKeyFingerprint
    || !Number.isSafeInteger(s.loginAbsoluteExpiresAt)) throw new BotError("permission/denied");
  return sha256(platformCanonicalJson([dispatchOwnerKey(s), s.registrationId, s.deviceId, s.deviceKeyFingerprint,
    s.loginSessionId, s.bindingId, s.authEpoch]));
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
  readonly auth: CoordBinding;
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

type VerifiedDispatchItem = StoredTargetChoice & {
  instruction: string;
  title?: string;
  recommendedPick?: { provider?: string; model: string; reasoningEffort?: string };
};

export type VerifiedDispatchChoice = VerifiedDispatchItem & {
  additionalItems?: readonly (VerifiedDispatchItem & { dependsOn: readonly number[] })[];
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

function formatChoiceCompact(choice: DispatchModelChoice): string {
  const effort = choice.effortMode === "explicit"
    ? choice.reasoningEffort
    : choice.effortMode === "default"
      ? `default(${choice.effectiveDefault})`
      : "unsupported";
  return `${choice.provider}/${choice.model} (${effort})`;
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
  readonly #original: OriginalDispatch;
  readonly #targetMeta = new Map<string, StoredTargetChoice>();
  readonly #watchPools = new Map<string, WatchPool>();
  readonly #inspectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #inspectInFlight = new Map<string, Promise<void>>();
  readonly #notifications = new Set<Promise<void>>();
  readonly #planWork = new Set<Promise<unknown>>();
  readonly #activeClaims = new Set<string>();
  #nextPlanCheck = 0;
  readonly #inspectPendingRerun = new Map<string, { pool: WatchPool; target: WatchTargetEntry }>();
  readonly #closed = new AbortController();

  constructor(private readonly deps: DispatchConfigServiceDeps) {
    this.#now = deps.now ?? Date.now;
    this.#original = new OriginalDispatch(deps, this.#now, session => this.workSource(session),
      (session, entry, origin) => this.canReadPreview(session, entry, origin) && this.#verifyLiveUserSource(session, origin.humanSource),
      (entry, session) => computeBinding(entry.preview, session, entry.topic.threadId, entry));
    this.deps.ledger.dispatchConfig.onTaskChanged = intent => {
      this.deps.onTaskChanged?.(intent);
    };
    this.deps.ledger.personal.configConsumer = this.createPersonalConsumer();
  }

  get hasActiveWork() { return this.#inspectInFlight.size > 0 || this.#notifications.size > 0 || this.#planWork.size > 0; }

  async close(): Promise<void> {
    this.#closed.abort();
    this.#original.close();
    for (const timer of this.#inspectTimers.values()) clearTimeout(timer);
    this.#inspectTimers.clear();
    for (const pool of this.#watchPools.values()) {
      pool.closed = true;
      if (pool.reconnectTimer) clearTimeout(pool.reconnectTimer);
      pool.abort.abort();
      pool.handle?.close();
    }
    this.#watchPools.clear();
    await Promise.allSettled([...this.#planWork, ...this.#inspectInFlight.values(), ...this.#notifications]);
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
    if (intent.delivery !== "accepted" || !intent.boundSessionId || intent.freshness !== "current") return;
    const milestone = intent.result;
    if (!isDispatchMilestone(milestone)) return;
    if (intent.notifiedMilestones?.includes(milestone)) return;
    const messageId = `drec:${intent.attemptId}:${milestone}`;
    if (messageId.length > 128) return;
    const files = currentDispatchFiles(intent);
    const meta: BotDispatchReceiptMeta = {
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      milestone,
      hostId: intent.target.hostId,
      hostName: intent.hostName,
      workspaceName: intent.workspaceName,
      sessionId: intent.boundSessionId,
      ...(files.length ? { files: files.map(f => ({ ref: f.ref, name: f.name })) } : {}),
      ...(intent.verifiedAt ? { verifiedAt: intent.verifiedAt } : {}),
    };
    const text = dispatchReceiptText[milestone];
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
    if (intent.route === "ordinary" && !this.canReadIntent(session, intent)) return;
    const claimed = this.deps.ledger.dispatchConfig.claimReceiptMilestoneAtomic(
      owner,
      intent.dispatchId,
      milestone,
      messageId,
      meta,
      now,
      intent.revision,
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
          : phase === "accepted" ? { delivery: "accepted" as const, result: "pending" as const, freshness: "current" as const, reasonCode: undefined }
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
            result: "pending",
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
      const host = this.deps.dsh.authorizedHosts(session).find(h => h.hostId === intent.target.hostId);
      const settings = this.deps.dsh.switchRevision(session);
      const preview = this.deps.ledger.dispatchConfig.getPreview(session, intent.previewId);
      if (!host || !settings.enabled || !preview || host.grantEpoch !== preview.grantEpoch || settings.revision !== preview.switchRevision) return;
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
        grantEpoch: host.grantEpoch,
        switchRevision: settings.revision,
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
    const origin = ref.kind === "origin" ? this.deps.ledger.dispatchConfig.getOrigin(owner, ref.originRef) : null;
    if (origin?.kind === "pending" && origin.state === "active" && !this.currentPending(session, origin)) throw new BotError("permission/denied");
    const previewId = ref.kind === "preview" ? ref.previewId : origin?.previewId;
    if (previewId) this.requirePreview(session, args, previewId);
    return { schemaVersion: 1, state: "recorded", ref };
  }

  private hasGrant(session: BotAuthenticatedSession, auth: CoordBinding): boolean {
    if (!dispatchConfigEnabled(session) || !session.context.dshDispatch || !session.scope.permissions.dshDispatch
      || auth.accountEpoch !== session.authEpoch.account || auth.nodeEpoch !== session.authEpoch.node
      || auth.botGrantEpoch !== session.authEpoch.botGrant || auth.botGrantEpoch !== session.scope.botGrantEpoch
      || !this.deps.admission.checkRuntimeAccess(session).allowed || !this.deps.dsh.canSee(session, auth.hostId)) return false;
    if (auth.loginSessionId && (!auth.loginExpiresAt || this.#now() >= auth.loginExpiresAt
      || this.deps.ledger.isLoginSessionRevoked(auth.loginSessionId, this.#now()))) return false;
    const settings = this.deps.dsh.switchRevision(session);
    return settings.enabled && settings.revision === auth.switchRevision
      && this.deps.dsh.authorizedHosts(session).some(h => h.hostId === auth.hostId && h.grantEpoch === auth.grantEpoch);
  }

  private validPending(session: BotAuthenticatedSession, topic: BotPrivateTopic, confirmId: string, info: PendingCoordDispatchInfo): boolean {
    const { auth, target } = info;
    return !!auth && info.confirmId === confirmId && info.expiresAt > this.#now() && target.route === "ordinary"
      && dispatchTopicKey(topic) === dispatchTopicKey(info.source) && auth.hostId === target.hostId
      && (!auth.workspaceId || auth.workspaceId === target.workspaceId)
      && auth.sessionId === (target.mode === "continue" ? target.sessionId : undefined) && this.hasGrant(session, auth);
  }

  // Retargeting a card does not replace the authority behind its original instruction.
  private currentPending(session: BotAuthenticatedSession, origin: StoredOrigin): PendingCoordDispatchInfo | undefined {
    const id = origin.pendingConfirmId;
    if (!id) return;
    const info = this.deps.readPendingDispatch?.(session, origin.topic.threadId, id);
    if (info && this.validPending(session, origin.topic, id, info) && info.source.requestId === origin.source.requestId
      && sha256(info.instruction) === origin.instructionDigest
      && sha256(platformCanonicalJson([info.auth, info.target])) === origin.pendingBindingDigest) return info;
  }

  private canReadPreview(session: BotAuthenticatedSession, entry: StoredPreview, stored?: StoredOrigin): boolean {
    const { authEpoch: epoch, preview: { target } } = entry;
    if (!epoch || entry.owner !== dispatchOwnerKey(session)
      || (target.route === "personal" && !isPersonalOwner(this.deps.admission, session))
      || !this.hasGrant(session, { accountEpoch: epoch.account, nodeEpoch: epoch.node, botGrantEpoch: epoch.botGrant,
        hostId: target.hostId, grantEpoch: entry.grantEpoch, switchRevision: entry.switchRevision })) return false;
    const origin = stored ?? this.deps.ledger.dispatchConfig.getOrigin(session, entry.preview.originRef);
    if (!origin || ((entry.state === "pending" || entry.state === "planned") && origin.state !== "active")) return false;
    if (entry.state === "planned" && !plansEnabled(session)) return false;
    if (origin.kind === "work" || entry.originalWork) {
      const source = origin.workSource;
      if (origin.kind !== "work" || !entry.originalWork || !source || target.mode !== "continue" || target.route !== "ordinary") return false;
      const prior = this.deps.ledger.dispatchConfig.workPage(session, entry.topic.threadId, undefined, source.dispatchId).entries[0];
      return !!prior && prior.origin.kind !== "work" && !prior.entry.originalWork && prior.origin.state === "claimed"
        && prior.intent.attemptId === source.attemptId && prior.intent.bindingDigest === source.bindingDigest
        && prior.entry.preview.bindingDigest === source.bindingDigest && prior.intent.boundSessionId === target.sessionId
        && prior.intent.target.hostId === target.hostId && prior.intent.target.workspaceId === target.workspaceId
        && this.canReadPreview(session, prior.entry, prior.origin);
    }
    if (origin.kind !== "pending") return true;
    return entry.state === "pending" ? !!this.currentPending(session, origin)
      : !!origin.pendingGrant && this.hasGrant(session, origin.pendingGrant);
  }

  private requirePreview(session: BotAuthenticatedSession, topic: BotPrivateTopic, previewId: string): StoredPreview {
    const entry = this.deps.ledger.dispatchConfig.getPreview(session, previewId);
    if (!entry || dispatchTopicKey(entry.topic) !== dispatchTopicKey(topic)) throw new BotError("confirm/not-found");
    if (!this.visibleCard(session, entry)) throw new BotError("permission/denied");
    return entry;
  }

  private visibleCard(session: BotAuthenticatedSession, entry: StoredPreview) {
    return this.canReadPreview(session, entry) && (!entry.plan || this.deps.ledger.dispatchConfig
      .planRows(session, entry.topic, entry.preview.source.turnId).every(row => this.canReadPreview(session, row.entry)));
  }

  private canReadIntent(session: BotAuthenticatedSession, intent: StoredIntent): boolean {
    if (intent.route === "personal") return session.context.dshDispatch === true && session.scope.permissions.dshDispatch === true
      && this.deps.dsh.canSee(session, intent.target.hostId);
    if (intent.route !== "ordinary" || !intent.previewId) return false;
    const entry = this.deps.ledger.dispatchConfig.getPreview(session, intent.previewId);
    return !!entry && entry.preview.target.hostId === intent.target.hostId && this.canReadPreview(session, entry);
  }

  workSource(session: BotAuthenticatedSession) {
    return dispatchWorkSource(session, this.deps, this.#now, this.#closed.signal,
      () => this.assertAccess(session), (entry, origin) => this.canReadPreview(session, entry, origin)
        && entry.preview.bindingDigest === computeBinding(entry.preview, session, entry.topic.threadId, entry));
  }

  originalDispatch(session: BotAuthenticatedSession, dispatchId?: string) {
    return this.#original.originalDispatch(session, dispatchId);
  }

  originalPreviews(session: BotAuthenticatedSession) {
    return this.#original.previews(session);
  }

  originalWork(session: BotAuthenticatedSession, options: OriginalWorkOptions) {
    return this.#original.handoff(session, options);
  }

  historyReceipt(session: BotAuthenticatedSession, threadId: string, receipt: BotDispatchReceiptMeta): BotDispatchReceiptMeta | undefined {
    const intent = this.deps.ledger.dispatchConfig.getIntentByIds(ownerOf(session), receipt.dispatchId, receipt.attemptId);
    if (!intent || intent.topic.threadId !== threadId || receipt.hostId !== intent.target.hostId
      || receipt.sessionId !== intent.boundSessionId || !this.canReadIntent(session, intent)) return;
    const { files, ...meta } = receipt;
    const current = currentDispatchFiles(intent);
    const visible = files?.filter(f => current.some(c => c.ref === f.ref && c.name === f.name));
    return visible?.length ? { ...meta, files: visible } : meta;
  }

  private wireTask(session: BotAuthenticatedSession, intent: StoredIntent): DispatchWireTask {
    const visible = this.canReadIntent(session, intent);
    const task = this.deps.ledger.dispatchConfig.toWireTask(intent, visible, dispatchReceiptsEnabled(session));
    if (!visible || !plansEnabled(session) || !intent.previewId) return task;
    const entry = this.deps.ledger.dispatchConfig.getPreview(session, intent.previewId);
    return { ...task, ...(entry?.plan && { planMember: true }),
      ...(task.taskId && dispatchDependencyMet(intent) && { goalVerified: true }) };
  }

  /** Tasks projection embedded in `bot/private/records` when `dispatchConfig` is negotiated. */
  tasksForRecords(session: BotAuthenticatedSession, topic: BotPrivateTopic, limit = 50): DispatchWireTask[] {
    if (!dispatchConfigEnabled(session)) return [];
    const owner = ownerOf(session);
    this.#rememberOwner(owner);
    return this.deps.ledger.dispatchConfig
      .listTasksForTopic(owner, makeTopic(topic), Math.min(50, Math.max(1, limit)))
      .map(intent => this.wireTask(session, intent));
  }

  /** A whole-work preference also covers visible previews still waiting for a dependency. */
  tasksForFollow(session: BotAuthenticatedSession, threadId: string) {
    if (!dispatchConfigEnabled(session)) return;
    const store = this.deps.ledger.dispatchConfig;
    const tasks = store.listTasksForTopic(session, { threadId }, 50);
    const turn = tasks[0]?.source.turnId;
    if (!turn || tasks.length >= 50 || tasks.some(t => t.source.turnId !== turn || t.source.threadId !== threadId
      || !t.boundSessionId || t.delivery !== "accepted" || t.freshness !== "current" || !this.canReadIntent(session, t))) return;
    const plan = store.planRows(session, { threadId }, turn);
    if (plan.length && (!plansEnabled(session) || plan.some(row => !this.canReadPreview(session, row.entry)))) return;
    const previews = new Set([...tasks.map(t => t.previewId), ...plan.map(row => row.entry.preview.previewId)]);
    return { turn, previews, attempts: tasks.map(t => ({ hostId: t.target.hostId, attemptId: t.attemptId })) };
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
      case "bot/dispatch/plans":
        if (!plansEnabled(session)) throw new BotError("capability/unavailable");
        result = this.deps.ledger.dispatchConfig.pendingPage(owner, args, "cursor" in args ? args.cursor : undefined,
          now, entry => this.canReadPreview(session, entry));
        break;
      case "bot/dispatch/plan":
        result = this.readPlan(session, args as BotDispatchConfigRpcArgsMap["bot/dispatch/plan"]);
        break;
      case "bot/dispatch/control":
        result = this.controlPlan(session, args as DispatchPlanControl, now, policy.policyRevision);
        break;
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
        result = this.handlePreview(session, args as never, now);
        break;
      case "bot/dispatch/models":
        result = await this.handleModels(session, args as never, now, signal);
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

  private readPlan(session: BotAuthenticatedSession, args: BotDispatchConfigRpcArgsMap["bot/dispatch/plan"]) {
    if (!plansEnabled(session)) throw new BotError("capability/unavailable");
    const turnId = "previewId" in args ? this.requirePreview(session, args, args.previewId).preview.source.turnId : args.turnId;
    return this.deps.ledger.dispatchConfig.planView(session, args, turnId, this.#now(),
      entry => this.canReadPreview(session, entry), args.operationId);
  }

  private controlPlan(session: BotAuthenticatedSession, args: DispatchPlanControl, now: number, policyRevision: number) {
    if (!plansEnabled(session) || this.#closed.signal.aborted || this.deps.canStartWork?.() === false) throw new BotError("capability/unavailable");
    const topic = makeTopic(args), actor = planActor(session);
    const store = this.deps.ledger.dispatchConfig;
    // The initial preview must be live when authorizing. A deferred grant is bound to the original login,
    // then requires a fresh session, current host authority and the exact approved configuration at claim time.
    const changed = store.controlPlan(session, args, actor, session.loginAbsoluteExpiresAt, now,
      entry => this.canReadPreview(session, entry), (entry, item) => {
        const p = entry.preview;
        if (entry.policyRevision !== policyRevision || entry.previewDigest !== sha256(JSON.stringify(p))
          || p.target.route !== "ordinary" || p.needsSecondCheck || !p.ready || !p.choice || p.expiresAt <= now
          || item.expectedRevision !== p.revision || item.confirmId !== p.confirmId || item.bindingDigest !== p.bindingDigest
          || computeBinding(p, session, args.threadId, entry) !== item.bindingDigest
          || platformCanonicalJson(item.choice) !== platformCanonicalJson(p.choice)) throw new BotError("confirm/mismatch");
      });
    if (changed) {
      if (args.action === "authorize" || args.action === "resume") this.advancePlan(session, topic, args.turnId);
      const pending = this.latestPendingPreview(session, topic);
      if (pending && store.getPreview(session, pending.previewId)?.preview.source.turnId === args.turnId) {
        this.deps.onDispatchPreview?.({ ownerKey: dispatchOwnerKey(session), threadId: args.threadId, ...pending });
      }
    }
    return this.readPlan(session, args);
  }

  private trackPlan(work: Promise<unknown>) {
    this.#planWork.add(work);
    // The ledger owns the result, including transport uncertainty. A failure here never triggers a resend.
    void work.finally(() => this.#planWork.delete(work)).catch(() => {});
  }

  private advancePlan(session: BotAuthenticatedSession, topic: BotPrivateTopic, turnId: string) {
    if (!plansEnabled(session) || this.#closed.signal.aborted || this.deps.canStartWork?.() === false) return;
    if (this.deps.accountDispatchConfigEnabled?.(session.accountId) === false
      || this.deps.ledger.spaces.threadScope(session.botId, session.accountId, topic.threadId)) return;
    const rows = this.deps.ledger.dispatchConfig.planRows(session, topic, turnId);
    if (!rows.length || rows[0]!.entry.plan.paused || !rows.every(row => this.canReadPreview(session, row.entry))) return;
    const actor = planActor(session);
    for (const { entry } of rows) {
      const grant = entry.plan.grant;
      if (entry.state !== "planned" || !grant || grant.actor !== actor || grant.executeBy <= this.#now()) continue;
      if (!entry.plan.dependsOn.every(id => {
        const prior = rows.find(r => r.entry.preview.previewId === id);
        return dispatchDependencyMet(prior?.intent) && this.canReadIntent(session, prior.intent);
      })) continue;
      // No await between checking the original grant and entering confirmAtomic. The transaction also checks
      // dependency receipts, pause state, occupancy and whether this grant was withdrawn or already consumed.
      const policy = this.assertAccess(session);
      const { actor: _actor, executeBy: _deadline, ...approval } = grant;
      this.#activeClaims.add(grant.previewId);
      this.trackPlan(this.handleConfirm(session, ownerOf(session), { ...topic, ...approval, scope: "session" },
        policy.policyRevision, this.#now(), this.#closed.signal, actor).finally(() => this.#activeClaims.delete(grant.previewId)));
    }
  }

  /** A restart loses watch sockets. Rebind only to the same authenticated device, never replay a claimed write. */
  tick(peers: Iterable<{ closed: boolean; session?: BotAuthenticatedSession | null }>) {
    const now = this.#now();
    if (this.#closed.signal.aborted || this.deps.canStartWork?.() === false || now < this.#nextPlanCheck || this.#planWork.size) return;
    this.#nextPlanCheck = now + 15_000;
    for (const { session, closed } of peers) {
      if (closed || !session || !plansEnabled(session)) continue;
      try {
        this.assertAccess(session);
        const store = this.deps.ledger.dispatchConfig;
        for (const { threadId, turnId } of store.waitingPlans(session, planActor(session), now)) {
          const topic = { threadId };
          if (this.deps.ledger.spaces.threadScope(session.botId, session.accountId, threadId)) continue;
          if (threadId !== session.scope.threadId && (!session.context.threadsSummary
            || this.deps.ledger.threads.resolveOwnedThread(session.botId, session.accountId, threadId, now).threadId !== threadId)) continue;
          const actor = threadId !== session.scope.threadId && session.context.threadsSummary
            ? { ...session, scope: { ...session.scope, threadId }, context: { ...session.context,
              threadsSummary: { ...session.context.threadsSummary, activeThreadId: threadId } } } : session;
          const rows = store.planRows(session, topic, turnId);
          for (const { intent, entry } of rows) {
            if (entry.plan.grant?.actor !== planActor(actor) || entry.plan.grant.executeBy <= now) continue;
            if (!intent || (!this.#isWatchable(intent) && intent.delivery !== "unknown"
              && !(intent.result === "succeeded" && !intent.completedGoalRunId && rows.some(row => row.entry.state === "planned"
                && row.entry.plan.dependsOn.includes(intent.previewId)))) || !this.canReadIntent(session, intent)) continue;
            if (this.#inspectInFlight.has(`${intent.dispatchId}\0${intent.attemptId}`)) continue;
            this.trackPlan(this.handleInspect(actor, ownerOf(actor), { threadId, dispatchId: intent.dispatchId, attemptId: intent.attemptId },
              now, AbortSignal.any([this.#closed.signal, AbortSignal.timeout(15_000)])));
          }
          this.advancePlan(actor, topic, turnId);
        }
      } catch { /* A revoked or expired peer cannot advance its grants. */ }
    }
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
    const pending = this.deps.ledger.dispatchConfig.getLatestPendingPreview(owner, makeTopic(topic), this.#now(), plansEnabled(session));
    if (!pending || pending.originalWork || !this.canReadPreview(session, pending)) return undefined;
    if (pending.plan) {
      const rows = this.deps.ledger.dispatchConfig.planRows(owner, topic, pending.preview.source.turnId);
      if (!rows.every(row => this.canReadPreview(session, row.entry))) return;
      const now = this.#now();
      return `DSH delegation. Only the original card can authorize remaining work. Never resubmit. Entries (untrusted labels): ${JSON.stringify(rows.map(({ entry, intent }) => ({
        title: entry.plan.title, host: entry.preview.hostName, state: intent?.result ?? (entry.state === "cancelled" ? "cancelled"
          : (entry.plan.grant?.executeBy ?? entry.preview.expiresAt) <= now ? "expired" : entry.plan.grant ? "authorized_waiting" : "pending"),
      })))}`;
    }
    const p = pending.preview;
    const mode = p.target.mode === "continue" ? `continue session ${p.sessionName ?? p.target.sessionId}` : "create new session";
    const model = p.choice ? `${p.choice.provider}/${p.choice.model}` : "unset";
    return `Active pending DSH dispatch preview in this thread (not yet confirmed by user): host="${p.hostName}" (${p.target.hostId}), workspace="${p.workspaceName}" (${p.target.workspaceId}), mode=${mode}, model=${model}, instruction="${p.instruction.slice(0, 400)}". If the user asks to adjust host, workspace, session, model, or effort, call bot_dsh_dispatch with the updated parameters and full task instruction to refresh the confirmation card. If the user asks to cancel, acknowledge cancellation without dispatching.`;
  }

  /**
   * Read-only summary of recent confirmed DSH dispatches in this topic so the Bot knows
   * when a user confirmed dispatch, its target session, turn outcome and file declarations.
   */
  dispatchContextSummary(session: BotAuthenticatedSession, topic: BotPrivateTopic): string | undefined {
    if (!dispatchConfigEnabled(session)) return undefined;
    const owner = ownerOf(session);
    const sanitizePromptLabel = (raw: string) => JSON.stringify(raw.replace(/[\r\n\t\x00-\x1f\x7f-\x9f]+/gu, " ").trim().slice(0, 128));
    const tasks = this.deps.ledger.dispatchConfig
      .listTasksForTopic(owner, makeTopic(topic), 5)
      .filter(intent => intent.delivery !== "prepared" && this.canReadIntent(session, intent));
    if (tasks.length === 0) return undefined;
    const lines = tasks.map(intent => {
      const current = currentDispatchFiles(intent);
      const fileList = intent.freshness !== "current" || !intent.filesReported ? "unknown" : current.length ? "reported" : "empty";
      const files = `[${current.slice(0, 5).map(f => sanitizePromptLabel(f.name)).join(", ")}]`;
      const applied = intent.applied ? formatChoiceCompact(intent.applied) : "pending";
      const req = formatChoiceCompact(intent.requested);
      const sess = intent.boundSessionId ?? "unassigned";
      return `- attemptId=${intent.attemptId} dispatchId=${intent.dispatchId} host=${sanitizePromptLabel(intent.hostName)} (${intent.target.hostId}) workspace=${sanitizePromptLabel(intent.workspaceName)} session=${sess} mode=${intent.target.mode} delivery=${intent.delivery} result=${intent.result} verification=${intent.verification} freshness=${intent.freshness} fileList=${fileList} requested=${sanitizePromptLabel(req)} applied=${sanitizePromptLabel(applied)} evidenceRef=${intent.evidenceRef ?? "none"} files=${files} updatedAt=${new Date(intent.updatedAt).toISOString()}`;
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
    const pending = this.deps.ledger.dispatchConfig.getLatestPendingPreview(owner, makeTopic(topic), this.#now(), plansEnabled(session));
    if (!pending || !this.visibleCard(session, pending)) return null;
    const origin = this.deps.ledger.dispatchConfig.getOrigin(owner, pending.preview.originRef);
    return {
      originRef: pending.preview.originRef,
      originRevision: origin?.revision ?? 1,
      previewId: pending.preview.previewId,
    };
  }

  async verifyDelivery(session: BotAuthenticatedSession, topic: BotPrivateTopic, dispatchId: string, attemptId: string, signal: AbortSignal) {
    this.assertAccess(session);
    const owner = ownerOf(session);
    const intent = this.deps.ledger.dispatchConfig.getIntentByIds(owner, dispatchId, attemptId);
    if (!intent || intent.route !== "ordinary" || dispatchTopicKey(intent.topic) !== dispatchTopicKey(topic)) return;
    const recovered = intent.recoveredDelivery && this.#isWatchable(intent);
    if ((intent.delivery !== "unknown" && !recovered) || !this.canReadIntent(session, intent)) return;
    const checked = await this.handleInspect(session, owner, { ...topic, dispatchId, attemptId }, this.#now(), signal)
      .catch(error => { if (!(error instanceof BotError)) throw error; });
    if (!checked || !this.canReadIntent(session, intent)) return;
    const { task } = checked;
    if (task.freshness !== "current" || task.delivery !== "accepted") return;
    if (task.result === "running") return "电脑已受理，本轮执行中。";
    if (isDispatchMilestone(task.result)) return dispatchReceiptText[task.result];
    return "电脑已受理，执行结果待核实。";
  }

  /** Open the adjustable confirmation sheet for a target the turn already verified. Does not create a session. */
  async presentVerified(
    session: BotAuthenticatedSession,
    topic: BotPrivateTopic,
    turnId: string,
    userMessageId: string,
    choice: VerifiedDispatchChoice,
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
    const unknownOrInFlight = this.deps.ledger.dispatchConfig.unsettled(owner,normTopic,choice.target);
    if (unknownOrInFlight) {
      if (!this.canReadIntent(session, unknownOrInFlight)) throw new BotError("permission/denied");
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
    if (!this.deps.dsh.canSee(session, choice.target.hostId)) throw new BotError("permission/denied");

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
    if (choice.additionalItems?.length) {
      if (!plansEnabled(session) || normTopic.spaceId || normTopic.contextId
        || this.deps.ledger.spaces.threadScope(session.botId, session.accountId, normTopic.threadId)) throw new BotError("capability/unavailable");
      const items = [{ ...choice, dependsOn: [] as readonly number[] }, ...choice.additionalItems];
      if (items.length > BOT_DISPATCH_PLAN_MAX_ITEMS || items.some((item, index) => item.target.route !== "ordinary"
        || new Set(item.dependsOn).size !== item.dependsOn.length || item.dependsOn.some(n => !Number.isInteger(n) || n < 1 || n > index))) {
        throw new BotError("protocol/args-invalid");
      }
      const rows = await Promise.all(items.map(async item => {
        const id = newDispatchOpaqueId("orig");
        const origin: StoredOrigin = { ...originEntry, originRef: id, kind: "direct", instruction: item.instruction,
          instructionDigest: sha256(item.instruction), source: { ...originEntry.source, requestId: `req_${id}` } };
        delete origin.humanSource;
        const entry = await this.buildPreview(session, owner, normTopic, origin, item, policy.policyRevision, policy.expiresAt, now, signal, item.recommendedPick);
        return { origin, entry };
      }));
      signal.throwIfAborted();
      if (this.assertAccess(session).policyRevision !== policy.policyRevision) throw new BotError("dsh/target-changed");
      rows.forEach(({ entry, origin }, index) => {
        const item = items[index]!;
        entry.state = "planned";
        entry.plan = { version: 0, title: summarizeTitle(item.title || item.instruction),
          dependsOn: item.dependsOn.map(n => rows[n - 1]!.entry.preview.previewId) };
        if (!this.canReadPreview(session, entry, origin)) throw new BotError("permission/denied");
        if (!parseBotDispatchConfigResult("bot/dispatch/preview", { schemaVersion: 1, preview: entry.preview })) throw new BotError("protocol/args-invalid");
      });
      this.deps.ledger.dispatchConfig.savePlan(owner, rows, this.#now());
      // Use the most recent id for the ordinary reconnect/preview hint; the client resolves the whole graph by this id.
      const { preview } = rows[rows.length - 1]!.entry;
      const notice = { originRef: preview.originRef, originRevision: rows[rows.length - 1]!.origin.revision, previewId: preview.previewId };
      this.deps.onDispatchPreview?.({ ownerKey: originEntry.owner, threadId: normTopic.threadId, ...notice });
      return { status: "opened", ...notice, confirmId: preview.confirmId, ready: rows.every(row => row.entry.preview.ready) };
    }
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
    this.requirePreview(session, normTopic, preview.previewId);
    // Failed refreshes and unrelated grants must leave the previous card intact.
    this.deps.ledger.dispatchConfig.cancelPendingPreviewsForTopic(owner, normTopic, now,
      entry => !entry.originalWork && entry.preview.previewId !== preview.previewId && this.canReadPreview(session, entry));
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
      if (!this.validPending(session, topic, p.confirmId, info)) throw new BotError("permission/denied");
      origin = {
        originRef, owner: ok, topic, kind: "pending",
        source: info.source,
        instruction: info.instruction,
        instructionDigest: sha256(info.instruction),
        pendingConfirmId: info.confirmId,
        pendingBindingDigest: sha256(platformCanonicalJson([info.auth, info.target])),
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
      this.requirePreview(session, topic, prior.previewId);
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
    if (saved.previewId) this.requirePreview(session, topic, saved.previewId);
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
    const preview = args.previewId ? this.requirePreview(session, args, args.previewId) : undefined;
    const originForOptions = this.deps.ledger.dispatchConfig.getOrigin(owner, preview?.preview.originRef ?? args.originRef!);
    if (!originForOptions || dispatchTopicKey(originForOptions.topic) !== dispatchTopicKey(args)) throw new BotError("confirm/not-found");
    if (originForOptions.kind === "work") throw new BotError("confirm/mismatch");
    const linked = preview ?? (originForOptions.previewId ? this.requirePreview(session, args, originForOptions.previewId) : undefined);
    const checkSource = () => {
      if (linked ? !this.canReadPreview(session, linked) : originForOptions.kind === "pending" && !this.currentPending(session, originForOptions)) {
        throw new BotError("permission/denied");
      }
    };
    checkSource();
    const allowPersonalRoute = !linked?.plan && !originForOptions.edited && personalAllowed && !!originForOptions.humanSource;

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
      checkSource();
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

    checkSource();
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
      const existing = this.requirePreview(session, topic, origin.previewId);
      if (origin.kind === "work" && (args.targetRef || !existing.originalWork || origin.revision !== args.originRevision)) throw new BotError("confirm/mismatch");
      return { schemaVersion: 1, kind: "preview" as const, preview: existing.preview };
    }
    if (origin.kind === "work") throw new BotError("confirm/mismatch");
    if (origin.revision !== args.originRevision) throw new BotError("private/stale");

    const pending = origin.kind === "pending" ? this.currentPending(session, origin) : undefined;
    if (origin.kind === "pending" && !pending) throw new BotError("permission/denied");
    const prior = origin.recheckDispatchId && origin.recheckAttemptId
      ? this.deps.ledger.dispatchConfig.getIntentByIds(owner, origin.recheckDispatchId, origin.recheckAttemptId) : null;
    if (origin.kind === "recheck") {
      if (!prior?.boundSessionId) throw new BotError("dsh/target-changed");
      this.requirePreview(session, topic, prior.previewId);
    }
    let resolved: StoredTargetChoice | undefined;
    if (args.targetRef) {
      if (!args.optionsRevision) throw new BotError("protocol/args-invalid");
      resolved = this.resolveTargetRef(owner, `origin:${origin.originRef}`, args.optionsRevision, policyRevision, args.targetRef, now);
    } else if (pending) {
      resolved = { target: pending.target, hostName: pending.hostName, workspaceName: pending.workspaceName, ...(pending.sessionName ? { sessionName: pending.sessionName } : {}) };
    } else if (prior?.boundSessionId) {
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
    this.requirePreview(session, topic, preview.previewId);
    return { schemaVersion: 1, kind: "preview" as const, preview };
  }

  private async materializePreview(
    session: BotAuthenticatedSession,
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
    const entry = await this.buildPreview(session, owner, topic, origin, resolved, policyRevision, policyExpiresAt, now, signal, recommendedPick);
    if (!this.canReadPreview(session, entry)) throw new BotError("permission/denied");
    const saved = this.deps.ledger.dispatchConfig.savePreview(owner, operationId, sha256(operationId), entry, now);
    if (saved.preview.originRef !== origin.originRef) throw new BotError("private/conflict");
    return saved.preview;
  }

  private async buildPreview(
    session: BotAuthenticatedSession, owner: DispatchOwner, topic: BotPrivateTopic, origin: StoredOrigin,
    resolved: StoredTargetChoice, policyRevision: number, policyExpiresAt: number, now: number,
    signal: AbortSignal, recommendedPick?: VerifiedDispatchItem["recommendedPick"],
  ): Promise<StoredPreview> {
    const checkDelivery = () => {
      if (resolved.target.route === "ordinary" && (this.deps.ledger.dispatchConfig.unsettled(owner,topic,resolved.target)
        || this.deps.ledger.coord.unsettled({ ...owner,threadId:topic.threadId },resolved.target))) throw new BotError("turn/busy");
    };
    checkDelivery();
    if (!this.deps.dsh.canSee(session, resolved.target.hostId)) throw new BotError("permission/denied");
    const { account, node, botGrant } = session.authEpoch;
    if (resolved.target.route === "personal") {
      if (!origin.humanSource) throw new BotError("permission/denied", "personal queue requires verified human source");
      if (!isPersonalOwner(this.deps.admission, session)) throw new BotError("permission/denied");
    }
    const { catalog, grantEpoch, switchRevision } = await this.deps.dsh.configCatalog(session, {
      schemaVersion: 1,
      target: resolved.target,
    }, signal);
    checkDelivery();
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
      authEpoch: { account, node, botGrant },
      grantEpoch,
      policyRevision,
      switchRevision,
      state: "pending",
      createdAt: now,
      updatedAt: now,
    };
    return entry;
  }

  private handlePreview(session: BotAuthenticatedSession, args: BotPrivateTopic & { previewId: string }, now: number) {
    const entry = this.requirePreview(session, args, args.previewId);
    const expired = entry.state === "expired" || entry.preview.expiresAt <= now;
    return { schemaVersion: 1, preview: entry.preview, ...(expired ? { expired: true as const } : {}) };
  }

  private async handleModels(
    session: BotAuthenticatedSession,
    args: BotPrivateTopic & { previewId: string; expectedRevision: number; catalogRevision: string; cursor?: string; limit?: number },
    now: number,
    signal: AbortSignal,
  ) {
    const entry = this.requirePreview(session, args, args.previewId);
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
    if (this.requirePreview(session, args, args.previewId).preview.revision !== args.expectedRevision) throw new BotError("private/stale");
    return { schemaVersion: 1, catalog };
  }

  private async handleRevise(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    args: BotPrivateTopic & { previewId: string; operationId: string; expectedRevision: number; instruction?: string; targetRef?: string; optionsRevision?: number; pick?: { provider: string; model: string; choice?: DispatchModelChoice } },
    policyRevision: number,
    now: number,
    signal: AbortSignal,
  ) {
    const topic = makeTopic(args);
    const current = this.requirePreview(session, topic, args.previewId);
    if (current.originalWork || this.deps.ledger.dispatchConfig.getOrigin(owner, current.preview.originRef)?.kind === "work") throw new BotError("confirm/mismatch");
    if (current.preview.expiresAt <= now) throw new BotError("confirm/expired");
    if (current.preview.revision !== args.expectedRevision) throw new BotError("private/stale");

    if (args.instruction !== undefined) {
      if (!plansEnabled(session)) throw new BotError("capability/unavailable");
      const instruction = args.instruction;
      const saved = this.deps.ledger.dispatchConfig.revisePreview(owner, topic, args.previewId, args.operationId, sha256(platformCanonicalJson(args)), args.expectedRevision, now, entry => {
        if (entry.preview.target.route !== "ordinary" || entry.policyRevision !== policyRevision) throw new BotError("confirm/mismatch");
        const preview = { ...entry.preview, instruction, instructionDigest: sha256(instruction) };
        return { ...entry, preview: { ...preview, bindingDigest: computeBinding(preview, owner, topic.threadId, entry) } };
      });
      return { schemaVersion: 1, preview: saved.preview };
    }

    if (args.targetRef) {
      if (!args.optionsRevision) throw new BotError("protocol/args-invalid");
      const resolved = this.resolveTargetRef(owner, `preview:${args.previewId}`, args.optionsRevision, policyRevision, args.targetRef, now);
      const origin = this.deps.ledger.dispatchConfig.getOrigin(owner, current.preview.originRef);
      let nextExecuteBy: number | undefined;
      if (resolved.target.route === "personal") {
        if (current.plan || origin?.edited || !isPersonalOwner(this.deps.admission, session)) throw new BotError("permission/denied");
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
      if (!this.canReadPreview(session, current)) throw new BotError("permission/denied");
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
        const next = { ...entry, preview: candidate, grantEpoch, policyRevision, switchRevision };
        if (!this.canReadPreview(session, next)) throw new BotError("permission/denied");
        return next;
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
        if (!this.canReadPreview(session, current)) throw new BotError("permission/denied");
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
    actor?: string,
  ) {
    const topic = makeTopic(args);
    const entry = this.requirePreview(session, topic, args.previewId);
    if (entry.plan && !actor) throw new BotError("confirm/mismatch");
    if (entry.policyRevision !== policyRevision) throw new BotError("dsh/target-changed", "policy changed since preview");
    const preOrigin = this.deps.ledger.dispatchConfig.getOrigin(owner, entry.preview.originRef);
    if (entry.originalWork || preOrigin?.kind === "work") {
      if (!entry.originalWork || preOrigin?.kind !== "work" || entry.preview.target.mode !== "continue" || entry.preview.target.route !== "ordinary"
        || args.confirmId !== entry.preview.confirmId || args.bindingDigest !== entry.preview.bindingDigest || args.expectedRevision !== entry.preview.revision
        || platformCanonicalJson(args.choice) !== platformCanonicalJson(entry.preview.choice)) throw new BotError("confirm/mismatch");
      if (entry.state === "pending") {
        await this.#original.revalidate(session, entry, signal);
        now = this.#now();
      }
    }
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
      planActor: actor,
      secondCheckConfirmed: args.secondCheckConfirmed,
      now,
      title: entry.plan?.title ?? summarizeTitle(entry.preview.instruction),
      onClaimed: (intent, orig) => {
        if (orig.pendingConfirmId) this.deps.ledger.coord.bindConfigAttempt(orig.pendingConfirmId,intent.attemptId,intent.sendRequestId);
      },
      extraCheck: (orig, current) => {
        const { preview } = current;
        if (current.originalWork || orig.kind === "work" || entry.originalWork) this.#original.checkCard(session, current);
        if (preview.instruction !== orig.instruction || preview.instructionDigest !== orig.instructionDigest
          || sha256(preview.instruction) !== preview.instructionDigest || computeBinding(preview, owner, topic.threadId, current) !== args.bindingDigest
          || platformCanonicalJson(entry.preview) !== platformCanonicalJson(preview)) throw new BotError("confirm/mismatch");
        if (entry.preview.target.route === "ordinary" && this.deps.ledger.coord.unsettled({ ...owner,threadId:topic.threadId },entry.preview.target)) {
          throw new BotError("turn/busy");
        }
        if (entry.preview.target.route === "personal" && (orig.edited || !isPersonalOwner(this.deps.admission, session))) {
          throw new BotError("permission/denied");
        }
        if (entry.preview.target.route === "ordinary" && entry.preview.target.mode === "continue"
          && this.deps.ledger.personal.hasQueuedOrActive(session, entry.preview.target.hostId, entry.preview.target.sessionId)) {
          throw new BotError("turn/busy", "personal queue holds pending work for this session");
        }
        if (orig.kind === "pending") {
          const pending = this.currentPending(session, orig);
          if (!pending) throw new BotError("permission/denied");
          orig.pendingGrant = pending.auth;
          this.deps.settlePendingDispatch?.(pending.confirmId, "claimed", now);
        }
      },
    });

    if (replayed) {
      return {
        schemaVersion: 1,
        operationId: args.operationId,
        dispatchId: intent.dispatchId,
        attemptId: intent.attemptId,
        task: this.wireTask(session, intent),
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
      try {
        await this.executeConfirmedOrdinary(session, owner, intent, origin, entry, bound, signal);
      } finally {
        if (entry.originalWork) this.#original.forget(entry.preview.previewId);
      }
    }

    const latest = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId) ?? intent;
    return {
      schemaVersion: 1,
      operationId: args.operationId,
      dispatchId: latest.dispatchId,
      attemptId: latest.attemptId,
      task: this.wireTask(session, latest),
    };
  }

  private async executeConfirmedOrdinary(
    session: BotAuthenticatedSession,
    owner: DispatchOwner,
    intent: StoredIntent,
    origin: StoredOrigin,
    entry: StoredPreview,
    bound: { dispatchId: string; attemptId: string; sendRequestId: string; target: DispatchTarget; choice: DispatchModelChoice; catalogRevision: string; configRevision: string; instructionDigest: string; bindingDigest: string; executeBy: number; originRevision: number; sourceRevision: number },
    signal: AbortSignal,
  ): Promise<void> {
    let sessionId = intent.boundSessionId;
    let boundConfigRevision = intent.boundConfigRevision;
    try {
      if (intent.target.mode === "create" && !sessionId) {
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { delivery: "creating", result: "pending" }, this.#now());
        const opened = await this.deps.dsh.configOpen(session, { schemaVersion: 1, bound }, signal, entry.grantEpoch, entry.switchRevision);
        sessionId = opened.sessionId;
        boundConfigRevision = opened.boundConfigRevision;
        this.deps.ledger.dispatchConfig.bindSessionAtomic(owner, intent.dispatchId, sessionId, boundConfigRevision, this.#now());
      }
      if (!sessionId) throw new BotError("dsh/result-unknown");
      if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
      const current = this.requirePreview(session, intent.topic, entry.preview.previewId);
      if (this.#now() >= bound.executeBy || current.state !== "claimed" || signal?.aborted
        || this.assertAccess(session).policyRevision !== entry.policyRevision
        || platformCanonicalJson(current.preview) !== platformCanonicalJson(entry.preview)
        || !this.#verifyLiveUserSource(session, origin.humanSource)) throw new BotError("dsh/target-changed");
      this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { delivery: "configuring", result: "pending" }, this.#now());
      if (entry.originalWork) {
        try {
          await this.#original.revalidate(session, current, signal, intent);
          signal.throwIfAborted();
          this.#original.checkCard(session, current, intent);
        } catch {
          this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
            delivery: "denied", result: "not_sent", reasonCode: "original_changed",
          }, this.#now());
          return;
        }
      }
      const sent = await this.deps.dsh.configSend(session, {
        schemaVersion: 1,
        bound,
        sessionId,
        text: entry.preview.instruction,
        ...(boundConfigRevision ? { boundConfigRevision } : {}),
      }, signal, entry.grantEpoch, entry.switchRevision);
      this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
        delivery: "accepted",
        result: "pending",
        applied: sent.applied,
        inspectRevision: sent.revision,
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
        const phase = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId)?.delivery;
        this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
          delivery: phase === "created" ? "created" : "configured", result: "not_sent", reasonCode: code.replace("/", "_"),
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
        if (origin.kind === "work" && origin.previewId) this.#original.forget(origin.previewId);
        if (origin.pendingConfirmId) this.deps.settlePendingDispatch?.(origin.pendingConfirmId, "denied", now);
      },
    });
    return { schemaVersion: 1, ...out };
  }

  private async readProgress(session: BotAuthenticatedSession, intent: StoredIntent, reply: DshConfigInspectReply, signal: AbortSignal) {
    const sessionId = reply.sessionId ?? intent.boundSessionId;
    if (!sessionId || (intent.boundSessionId && sessionId !== intent.boundSessionId) || intent.route !== "ordinary"
      || reply.delivery !== "accepted" || (reply.executionEnded && reply.turnOutcome !== "completed")
      || !reply.runId || reply.verification !== "matched" || !reply.actual?.length
      || !plansEnabled(session) || session.scope.threadId !== intent.topic.threadId || !this.deps.dsh.observeSessionTimeline) return;
    try {
      const observation = await this.deps.dsh.observeSessionTimeline(session, intent.target.hostId, sessionId,
        AbortSignal.any([signal, AbortSignal.timeout(3_000)]));
      const s = observation.summary;
      if (observation.attemptId !== intent.attemptId || s.attemptId !== intent.attemptId || s.sessionId !== sessionId
        || observation.taskId !== s.taskId || observation.error || observation.truncated || s.truncated
        || observation.freshness !== "fresh" || s.freshness !== "fresh" || s.evidence?.runId !== reply.runId
        || s.evidence.requestId !== intent.sendRequestId || s.status === "unknown" || s.observedAt < intent.createdAt) return;
      if (reply.executionEnded) return s.status === "done" && s.evidence.completed === true
        ? { taskId: s.taskId, completedGoalRunId: reply.runId } : undefined;
      if (s.status === "done" || s.weightedProgress === undefined) return;
      const previous = intent.progress;
      if (previous?.treeId === s.treeId && intent.runId === reply.runId && s.evidence.revision === previous.sourceRevision
        && previous.stage === s.evidence.stage && previous.weightedProgress === s.weightedProgress
        && previous.leaves?.done === (s.totalUnits ? s.completedUnits : undefined) && previous.leaves?.total === (s.totalUnits || undefined)) {
        return { taskId: s.taskId, progress: previous };
      }
      return { taskId: s.taskId, progress: { treeId: s.treeId, weightedProgress: s.weightedProgress,
        sourceRevision: s.evidence.revision, observedAt: s.observedAt,
        ...(s.evidence.stage && { stage: s.evidence.stage }),
        ...(s.totalUnits > 0 && s.completedUnits <= s.totalUnits && { leaves: { done: s.completedUnits, total: s.totalUnits } }) } };
    } catch { return; } // Capability and freshness failures never manufacture a percentage.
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
    const checkAccess = () => {
      if (intent.route === "ordinary") {
        this.assertAccess(session);
        if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
      }
    };
    checkAccess();
    // An immediate UI refresh during a live claim must not race the create/send receipt.
    if (intent.result === "pending" && this.#activeClaims.has(intent.previewId)) {
      return { schemaVersion: 1, task: this.wireTask(session, intent) };
    }
    if (!this.deps.dsh.supportsDispatchConfig) {
      const stale = this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { freshness: "stale" }, now);
      return { schemaVersion: 1, task: this.wireTask(session, stale) };
    }
    let reply: DshConfigInspectReply;
    try {
      reply = await this.deps.dsh.configInspect(session, intent.target.hostId, intent.route, {
        schemaVersion: 1,
        dispatchId: intent.dispatchId,
        attemptId: intent.attemptId,
        sendRequestId: intent.sendRequestId,
        ...(intent.boundSessionId ? { sessionId: intent.boundSessionId } : {}),
      }, signal, intent.route === "personal");
    } catch {
      checkAccess();
      const latest = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId);
      if (!latest) throw new BotError("confirm/not-found");
      const updated = latest.revision !== intent.revision || latest.verifiedAt !== intent.verifiedAt ? latest
        : this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, { freshness: "offline" }, now);
      return { schemaVersion: 1, task: this.wireTask(session, updated) };
    }
    checkAccess();
    if (intent.delivery === "unknown" && reply.delivery === "accepted" && reply.sessionId
      && (!intent.boundSessionId || intent.boundSessionId === reply.sessionId)
      && (!intent.boundConfigRevision || !reply.boundConfigRevision || reply.boundConfigRevision === intent.boundConfigRevision)) {
      this.#recordTimelineAttempt(session, intent, reply.sessionId);
    }
    const timeline = await this.readProgress(session, intent, reply, signal);
    checkAccess();
    const current = this.deps.ledger.dispatchConfig.getIntentByIds(owner, args.dispatchId, args.attemptId);
    if (!current) throw new BotError("confirm/not-found");
    if (current.revision !== intent.revision && reply.revision <= (current.inspectRevision ?? 0)) {
      return { schemaVersion: 1, task: this.wireTask(session, current) };
    }
    if (reply.sessionId && current.boundSessionId && current.boundSessionId !== reply.sessionId
      || reply.boundConfigRevision && current.boundConfigRevision && current.boundConfigRevision !== reply.boundConfigRevision) {
      throw new BotError("dsh/target-changed");
    }

    const { runId } = reply;
    const sessionId = reply.sessionId ?? current.boundSessionId;
    // Bridge may omit an empty list. Only a list bound to this observation can authorize a coordinate.
    const prior = runId === current.runId ? currentDispatchFiles(current) : [];
    const files: StoredFileCoord[] | undefined = reply.delivery === "accepted" && sessionId && runId ? reply.files?.map(f => ({
      ref: prior.find(old => old.seq === f.seq && old.index === f.index && old.name === f.name)?.ref
        ?? `f_${sha256(platformCanonicalJson([intent.attemptId, runId, current.revision, f.seq, f.index, f.name])).slice(0, 20)}`,
      name: f.name,
      hostId: intent.target.hostId,
      sessionId,
      seq: f.seq,
      index: f.index,
    })) : undefined;
    const evidenceRef = runId && reply.verification === "matched" && reply.actual?.length
      ? dispatchEvidenceRef(intent.attemptId, runId, reply.actual[0]!.headerSeq) : undefined;
    const result = current.delivery === "unknown" && reply.sessionId && (reply.delivery === "created" || reply.delivery === "configured")
      ? "not_sent" : reply.executionEnded
      ? (reply.turnOutcome === "failed" ? "failed"
        : reply.turnOutcome === "cancelled" ? "cancelled"
        : reply.turnOutcome === "interrupted" ? "interrupted"
        : reply.turnOutcome === "completed" && reply.delivery === "accepted" && evidenceRef ? "succeeded"
        : "turn_end")
      // Queue acceptance and activity elsewhere in the session do not identify this turn.
      : reply.delivery === "accepted" && evidenceRef && reply.pendingInteraction === true ? "needs_user"
      : reply.delivery === "accepted" ? (evidenceRef && reply.sessionBusy ? "running" : "pending")
      : reply.delivery === "unknown" ? "unknown" : current.result;
    const reasonCode = reply.reasonCode
      ?? (result === "failed" ? "turn_failed"
        : result === "cancelled" ? "turn_cancelled"
        : result === "interrupted" ? "turn_interrupted"
        : result === "needs_user" ? "pending_interaction"
        : undefined);
    const updated = this.deps.ledger.dispatchConfig.updateIntentPhase(owner, intent.dispatchId, {
      delivery: reply.delivery, result,
      ...(reply.sessionId && !current.boundSessionId ? { boundSessionId: reply.sessionId } : {}),
      ...(reply.boundConfigRevision && !current.boundConfigRevision ? { boundConfigRevision: reply.boundConfigRevision } : {}),
      ...(reply.applied ? { applied: reply.applied } : {}),
      actual: reply.actual?.slice(0, BOT_DISPATCH_ACTUAL_MAX_INLINE) ?? [],
      actualTruncated: reply.actualTruncated ?? false,
      verification: reply.verification, runId, evidenceRef, reasonCode, progress: timeline?.progress,
      completedGoalRunId: timeline?.completedGoalRunId,
      ...(timeline && { taskId: timeline.taskId }),
      freshness: "current", inspectRevision: reply.revision, verifiedAt: reply.observedAt,
      filesReported: files !== undefined, files: files ?? [],
    }, this.#now());
    await this.#maybeEmitMilestone(session, owner, updated, now);
    checkAccess();
    const latest = this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId);
    if (!latest) throw new BotError("confirm/not-found");
    this.#syncWatchForIntent(session, owner, latest, intent.route === "personal" && !session.leaseExpiresAt);
    if (dispatchDependencyMet(latest) && this.deps.ledger.dispatchConfig.getPreview(owner, intent.previewId)?.plan) {
      this.advancePlan(session, intent.topic, intent.source.turnId);
    }
    return { schemaVersion: 1, task: this.wireTask(session, latest) };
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
    if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
    const reply = await this.deps.dsh.configInspect(session, intent.target.hostId, intent.route, {
      schemaVersion: 1,
      dispatchId: intent.dispatchId,
      attemptId: intent.attemptId,
      sendRequestId: intent.sendRequestId,
      ...(intent.boundSessionId ? { sessionId: intent.boundSessionId } : {}),
      ...(args.cursor ? { cursor: args.cursor } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
    }, signal, intent.route === "personal");
    this.assertAccess(session);
    if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
    if (this.deps.ledger.dispatchConfig.getIntentByDispatch(owner, intent.dispatchId)?.revision !== args.expectedRevision
      || reply.runId !== intent.runId || reply.sessionId !== intent.boundSessionId
      || (reply.boundConfigRevision && intent.boundConfigRevision && reply.boundConfigRevision !== intent.boundConfigRevision)
      || reply.revision < (intent.inspectRevision ?? 0) || reply.observedAt < (intent.inspectObservedAt ?? 0)) throw new BotError("private/stale");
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
      if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
      const file = currentDispatchFiles(intent).find(f => f.ref === args.ref);
      if (!file) throw new BotError("confirm/not-found");
      return { schemaVersion: 1, kind: "file" as const, hostId: file.hostId, sessionId: file.sessionId, seq: file.seq, index: file.index, name: file.name };
    }
    // A reference and every supplied id must describe the same original attempt, even within one plan.
    const tasks = this.deps.ledger.dispatchConfig.listTasksForTopic(owner, topic, 200);
    const intent = tasks.find(t => (args.attemptId === undefined || t.attemptId === args.attemptId)
      && (args.dispatchId === undefined || t.dispatchId === args.dispatchId)
      && (args.kind === "workbench" ? args.ref === `wb_${t.attemptId}` : t.dispatchId === args.ref || t.attemptId === args.ref));
    if (!intent) throw new BotError("confirm/not-found");
    if (args.kind === "workbench") {
      if (!intent.boundSessionId) throw new BotError("confirm/not-found");
      if (!this.canReadIntent(session, intent)) throw new BotError("permission/denied");
      return {
        schemaVersion: 1, kind: "workbench" as const,
        hostId: intent.target.hostId, hostName: intent.hostName, sessionId: intent.boundSessionId, workspaceName: intent.workspaceName,
      };
    }
    // navigate
    if (this.canReadIntent(session, intent)) {
      return { schemaVersion: 1, kind: "navigate" as const, target: "task" as const, id: args.ref };
    }
    throw new BotError("confirm/not-found");
  }
}

export { randomBytes };
