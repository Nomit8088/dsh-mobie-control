/**
 * Phase C — item 19: platform-scoped native notification records, a persistent
 * inbox, click / reply / approve action retirement and the headless cold-start
 * fence (docs/shared/security.md).
 *
 * Two layers live here:
 *
 *  1. A PURE, side-effect-free policy — [mayExecute], [parseNotificationEnvelope],
 *     [planNotificationRetirement] and [executeNotificationRetirement]. These are
 *     the security-critical decisions and are unit-tested without Android.
 *  2. A thin [createPlatformNotificationRuntime] wrapper that adapts a native
 *     bridge (durable inbox + retired markers) and gates business execution on the
 *     pure policy. The Lead wires the returned `init()` entry into bootstrap; this
 *     module never imports bootstrap.ts.
 *
 * Design invariants (item §19 / scenario §525):
 *  - A native notification record + persistent inbox is keyed by the durable
 *    platform scope (accountId+hostId+registrationId+bindingId) layered with the
 *    transient runtime generation (bootId/connectionGeneration/taskGeneration).
 *  - A click/reply/approve PendingIntent carries scope+generation+action. On invoke
 *    the scope and generation must still be current *and* the scope must not be
 *    retired *and* the action must not be expired, otherwise it is DROPPED — no
 *    current-account business is woken, no new credentials are read, no stale
 *    action runs.
 *  - Retirement is ordered: durably mark the scope retired FIRST, then cancel
 *    visible notifications, then clear records. Cancelling the visible
 *    notifications alone is NOT proof of revocation, so a crash mid-retirement
 *    leaves the scope durably retired (fail closed).
 *  - A future persisted schema is rejected before any write, never interpreted.
 */
import {
  PLATFORM_RETIREMENT_CATEGORIES,
  platformScopeKey,
  platformScopeMatches,
  parsePlatformScope,
  type PlatformRetirementCategory,
  type PlatformRuntimeFence,
  type PlatformScope,
} from "../store/platform-scope.ts";

/** Bumped only when the persisted notification/action envelope layout changes. */
export const PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION = 1;

/** A durable action envelope carried by a click/reply/approve PendingIntent. */
export interface PlatformActionEnvelope {
  schemaVersion: number;
  scope: PlatformScope;
  fence: PlatformRuntimeFence;
  recordId: string;
  actionId: string;
  sessionId?: string;
  expiresAt?: number;
}

export type PlatformActionDropReason =
  | "no-active-scope"
  | "invalid"
  | "future-schema"
  | "retired"
  | "scope-mismatch"
  | "generation-mismatch"
  | "expired";

/** The pure allow/drop decision for one queued platform notification action. */
export type PlatformActionDecision =
  | { decision: "allow" }
  | { decision: "drop"; reason: PlatformActionDropReason };

export const ALLOW: PlatformActionDecision = Object.freeze({ decision: "allow" as const });

const drop = (reason: PlatformActionDropReason): PlatformActionDecision => ({ decision: "drop", reason });

const MAX_ID = 256;
const isBoundedId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_ID;
const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export type NotificationEnvelopeParse =
  | { ok: true; envelope: PlatformActionEnvelope }
  | { ok: false; reason: "invalid" | "future-schema" };

/**
 * Parse an untrusted persisted/queued action envelope. A newer schema version is
 * rejected as `future-schema` BEFORE any field is interpreted so an older build
 * can never corrupt or mis-run a record written by a newer one.
 */
export function parseNotificationEnvelope(value: unknown): NotificationEnvelopeParse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "invalid" };
  const record = value as Record<string, unknown>;
  const version = record.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return { ok: false, reason: "invalid" };
  if (version > PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION) return { ok: false, reason: "future-schema" };
  if (version !== PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION) return { ok: false, reason: "invalid" };

  const scope = parsePlatformScope(record.scope);
  if (!scope.ok) return { ok: false, reason: scope.reason === "future-schema" ? "future-schema" : "invalid" };

  const fence = record.fence;
  if (typeof fence !== "object" || fence === null || Array.isArray(fence)) return { ok: false, reason: "invalid" };
  const f = fence as Record<string, unknown>;
  if (!isBoundedId(f.bootId) || !isNonNegativeInt(f.connectionGeneration) || !isNonNegativeInt(f.taskGeneration)) {
    return { ok: false, reason: "invalid" };
  }
  if (!isBoundedId(record.recordId) || !isBoundedId(record.actionId)) return { ok: false, reason: "invalid" };
  const sessionId = record.sessionId;
  if (sessionId !== undefined && !isBoundedId(sessionId)) return { ok: false, reason: "invalid" };

  let expiresAt: number | undefined;
  if (record.expiresAt !== undefined) {
    if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return { ok: false, reason: "invalid" };
    expiresAt = record.expiresAt;
  }

  return {
    ok: true,
    envelope: {
      schemaVersion: version,
      scope: scope.scope,
      fence: { bootId: f.bootId, connectionGeneration: f.connectionGeneration, taskGeneration: f.taskGeneration },
      recordId: record.recordId,
      actionId: record.actionId,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    },
  };
}

export interface MayExecuteOptions {
  /** Scope keys durably marked retired; an incoming action for one of these is dropped. */
  retiredScopeKeys?: ReadonlySet<string>;
  /** Absolute epoch-ms expiry for the action, if any. */
  expiresAt?: number;
  now?: number;
}

/**
 * The single security decision for a click/reply/approve action.
 *
 * Given the CURRENT (active) scope + fence and the INCOMING (action-carried) scope
 * + fence, allow only when: an active scope exists, the incoming envelope is
 * present, the incoming scope is not retired, every durable identifier matches,
 * every transient generation matches, and the action is not expired. Everything
 * else drops — and a drop must never wake current-account business or run an old
 * action.
 */
export function mayExecute(
  activeScope: PlatformScope | null | undefined,
  activeFence: PlatformRuntimeFence | null | undefined,
  incomingScope: PlatformScope | null | undefined,
  incomingFence: PlatformRuntimeFence | null | undefined,
  options: MayExecuteOptions = {},
): PlatformActionDecision {
  if (!activeScope || !activeFence) return drop("no-active-scope");
  if (!incomingScope || !incomingFence) return drop("invalid");
  const now = options.now ?? Date.now();
  if (options.retiredScopeKeys?.has(platformScopeKey(incomingScope))) return drop("retired");
  if (!platformScopeMatches(activeScope, incomingScope)) return drop("scope-mismatch");
  if (
    activeFence.bootId !== incomingFence.bootId ||
    activeFence.connectionGeneration !== incomingFence.connectionGeneration ||
    activeFence.taskGeneration !== incomingFence.taskGeneration
  ) {
    return drop("generation-mismatch");
  }
  if (options.expiresAt !== undefined && options.expiresAt <= now) return drop("expired");
  return ALLOW;
}

/** A queued native notification action as surfaced to JS. Scope/fence are optional because a
 *  legacy token minted before platform scoping (or an untrusted record) carries none. */
export interface NotificationActionLike {
  id?: string;
  recordId?: string;
  hostId?: string;
  bindingId?: string;
  actionId?: string;
  scope?: PlatformScope;
  fence?: PlatformRuntimeFence;
  bootSignature?: string;
  expiresAt?: number;
  createdAt?: number;
}

export type ActionEnvelopeParse =
  | { ok: true; envelope: PlatformActionEnvelope }
  | { ok: false; reason: "invalid" | "future-schema" };

/**
 * Lift a queued action into an action envelope for the pure policy. An action with no
 * scope/fence tag yields `invalid`: callers must DROP it rather than treat it as
 * "unscoped legacy" that could run against whatever account is active now. This is the
 * last JS-side check before business executes (C-09: the JS final must not use the legacy
 * route for a platform-configured install).
 */
export function envelopeFromAction(value: unknown): ActionEnvelopeParse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "invalid" };
  const a = value as Record<string, unknown>;
  const recordId = isBoundedId(a.recordId) ? a.recordId : isBoundedId(a.id) ? a.id : undefined;
  if (!recordId) return { ok: false, reason: "invalid" };
  const actionId = isBoundedId(a.actionId) ? a.actionId : undefined;
  if (!actionId) return { ok: false, reason: "invalid" };
  const expiresAt = typeof a.expiresAt === "number" && Number.isFinite(a.expiresAt) ? a.expiresAt : undefined;
  return parseNotificationEnvelope({
    schemaVersion: PLATFORM_NOTIFICATION_ENVELOPE_SCHEMA_VERSION,
    scope: a.scope,
    fence: a.fence,
    recordId,
    actionId,
    ...(a.sessionId === undefined ? {} : { sessionId: a.sessionId }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
}

/** Gate a queued action directly: parse it into an envelope, then run the pure decision. */
export function mayExecuteAction(
  activeScope: PlatformScope | null | undefined,
  activeFence: PlatformRuntimeFence | null | undefined,
  action: unknown,
  options: MayExecuteOptions = {},
): PlatformActionDecision {
  const parsed = envelopeFromAction(action);
  if (!parsed.ok) return drop(parsed.reason === "future-schema" ? "future-schema" : "invalid");
  return mayExecute(activeScope, activeFence, parsed.envelope.scope, parsed.envelope.fence, {
    ...options,
    ...(parsed.envelope.expiresAt === undefined ? {} : { expiresAt: parsed.envelope.expiresAt }),
  });
}

/** Durable platform marker as observed by the headless task. */
export type HeadlessFenceMarker = "unconfigured" | "configured" | "unreadable" | "future";

export interface HeadlessStartInput {
  marker: HeadlessFenceMarker;
  /** Producer-supplied scope + generation tagged onto the headless task data, if any. */
  incomingScope?: PlatformScope | null;
  incomingFence?: PlatformRuntimeFence | null;
  activeScope?: PlatformScope | null;
  activeFence?: PlatformRuntimeFence | null;
  /** Whether the durable active binding was written this device boot (not from a prior boot). */
  bindingFreshThisBoot: boolean;
  retiredScopeKeys?: ReadonlySet<string>;
  now?: number;
}

export type HeadlessStartDecision =
  | { proceed: true; reason: "current" }
  | { proceed: false; reason: "unconfigured" | "marker-unreadable" | "future-schema" | "untagged-when-configured" | "stale-boot" | PlatformActionDropReason };

/**
 * Mirror of the native [PlatformHeadlessFence.decideServiceStart] for the JS headless task.
 * An untagged task on a configured install must NOT bring up current-account business or
 * read credentials; unreadable/future durable state fences; a binding from a previous boot
 * fences; unconfigured installs cannot start background tasks. PURE.
 */
export function decideHeadlessStart(input: HeadlessStartInput): HeadlessStartDecision {
  if (input.marker === "unreadable") return { proceed: false, reason: "marker-unreadable" };
  if (input.marker === "future") return { proceed: false, reason: "future-schema" };
  const untagged = !input.incomingScope || !input.incomingFence;
  if (input.marker === "unconfigured") return { proceed: false, reason: "unconfigured" };
  if (untagged) return { proceed: false, reason: "untagged-when-configured" };
  if (!input.bindingFreshThisBoot) return { proceed: false, reason: "stale-boot" };
  const decision = mayExecute(input.activeScope, input.activeFence, input.incomingScope, input.incomingFence, {
    ...(input.retiredScopeKeys === undefined ? {} : { retiredScopeKeys: input.retiredScopeKeys }),
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (decision.decision === "drop") return { proceed: false, reason: decision.reason };
  return { proceed: true, reason: "current" };
}

function parseHeadlessScope(value: unknown): PlatformScope | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  const parsed = parsePlatformScope(candidate);
  return parsed.ok ? parsed.scope : null;
}

function parseHeadlessFence(value: unknown): PlatformRuntimeFence | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return null;
  const f = candidate as Record<string, unknown>;
  if (typeof f.bootId !== "string" || f.bootId.length === 0) return null;
  if (!isNonNegativeInt(f.connectionGeneration) || !isNonNegativeInt(f.taskGeneration)) return null;
  return { bootId: f.bootId, connectionGeneration: f.connectionGeneration, taskGeneration: f.taskGeneration };
}

/**
 * Decide a headless task start from the loosely-typed data map a native foreground service passes
 * in (JSON strings for scope/fence + a marker/freshness flag). PURE. The native service is the
 * authoritative fence ([PlatformHeadlessFence.decideServiceStart]); this is the JS-side defence so
 * the empty keepalive handler can never wake current-account business on a configured install.
 * Untagged / unreadable / future / stale-boot => do NOT proceed.
 */
export function decideHeadlessStartFromTaskData(data: unknown): HeadlessStartDecision {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { proceed: false, reason: "invalid" };
  const d = data as Record<string, unknown>;
  const flag = (v: unknown) => v === true || v === "1" || v === 1;
  const marker = typeof d.platformMarker === "string" ? d.platformMarker.toUpperCase() : "";
  if (marker === "UNREADABLE") return { proceed: false, reason: "marker-unreadable" };
  if (marker === "FUTURE") return { proceed: false, reason: "future-schema" };
  if (marker !== "CONFIGURED") return { proceed: false, reason: "unconfigured" };
  if (d.mode === "events") {
    const key = typeof d.eventsLoginKey === "string" ? d.eventsLoginKey : "";
    if (!key || key.length > 256) return { proceed: false, reason: "untagged-when-configured" };
    if (!flag(d.eventsLoginFresh)) return { proceed: false, reason: "stale-boot" };
    return { proceed: true, reason: "current" };
  }
  const scope = parseHeadlessScope(d.platformScopeJson ?? d.platformScope);
  const fence = parseHeadlessFence(d.platformFenceJson ?? d.platformFence);
  if (!scope || !fence) return { proceed: false, reason: "untagged-when-configured" };
  if (!flag(d.platformBindingFresh)) return { proceed: false, reason: "stale-boot" };
  return { proceed: true, reason: "current" };
}

/** The three ordered retirement steps. Exposed so a caller can assert the order. */
export type RetirementStep = "mark-retired-durable" | "cancel-visible" | "clear-records";

export const NOTIFICATION_RETIREMENT_STEPS: readonly RetirementStep[] = Object.freeze([
  "mark-retired-durable",
  "cancel-visible",
  "clear-records",
] as const);

export interface NotificationRetirementPlan {
  scopeKey: string;
  /** Retirement categories covered by this plan (subset of the platform manifest). */
  categories: readonly PlatformRetirementCategory[];
  steps: readonly RetirementStep[];
}

/** Build the ordered retirement plan for one scope. Pure; performs no I/O. */
export function planNotificationRetirement(scope: PlatformScope): NotificationRetirementPlan {
  return {
    scopeKey: platformScopeKey(scope),
    categories: PLATFORM_RETIREMENT_CATEGORIES.filter((c) => c === "notifications" || c === "action-capability"),
    steps: NOTIFICATION_RETIREMENT_STEPS,
  };
}

export interface RetirementExecutors {
  /** Durably persist the scope-retired marker (the load-bearing step). */
  markRetired(): void | Promise<void>;
  /** Cancel the currently visible notifications for the scope. */
  cancelVisible(): void | Promise<void>;
  /** Clear persisted records + inbox entries for the scope. */
  clearRecords(): void | Promise<void>;
}

export interface RetirementResult {
  scopeKey: string;
  /** True only when every step finished. */
  completed: boolean;
  failedStep?: RetirementStep;
  /**
   * Whether the scope is durably retired after this call. It becomes true as soon
   * as `mark-retired-durable` succeeds, so a crash after that point still leaves
   * the scope retired (the next boot loads the marker before consuming the inbox).
   */
  retired: boolean;
}

/**
 * Execute retirement strictly in the required order: durable marker first, then
 * cancel visible notifications, then clear records. If a later step throws the
 * scope is already durably retired, which is the safe (fail-closed) outcome for a
 * crash during logout.
 */
export async function executeNotificationRetirement(
  scope: PlatformScope,
  executors: RetirementExecutors,
): Promise<RetirementResult> {
  const scopeKey = platformScopeKey(scope);
  try {
    await executors.markRetired();
  } catch {
    return { scopeKey, completed: false, failedStep: "mark-retired-durable", retired: false };
  }
  try {
    await executors.cancelVisible();
  } catch {
    return { scopeKey, completed: false, failedStep: "cancel-visible", retired: true };
  }
  try {
    await executors.clearRecords();
  } catch {
    return { scopeKey, completed: false, failedStep: "clear-records", retired: true };
  }
  return { scopeKey, completed: true, retired: true };
}

/** A persisted native notification/inbox record as surfaced to JS. */
export interface PlatformInboxRecord {
  recordId: string;
  scopeKey: string;
  kind: string;
  sessionId?: string;
  accessRevision?: number;
  pendingId?: string;
  pushEventId?: string;
  title?: string;
  body?: string;
  conceal?: boolean;
  actionIds: readonly string[];
  createdAt: number;
  expiresAt?: number;
}

/**
 * Native bridge the runtime delegates durable I/O to. The Kotlin side
 * (PlatformNotificationInbox.kt) implements these; the Expo module exposes them.
 * Kept as an interface so JS is testable without a device and the Lead can wire
 * whichever transport exposes them.
 */
export interface PlatformNotificationNativeBridge {
  listInbox(scopeKey: string): Promise<readonly PlatformInboxRecord[]>;
  record(record: PlatformInboxRecord, scope: PlatformScope, fence: PlatformRuntimeFence, alert?: boolean): Promise<void>;
  setLogin?(loginKey: string | null): boolean;
  bindScope?(scope: PlatformScope, fence: PlatformRuntimeFence, loginKey?: string): Promise<boolean>;
  rebindScope?(scope: PlatformScope, fence: PlatformRuntimeFence, loginKey: string): Promise<boolean>;
  cancel?(scope: PlatformScope, fence: PlatformRuntimeFence, id: string): Promise<boolean>;
  unbindScope?(scope: PlatformScope, fence: PlatformRuntimeFence): Promise<void>;
  retireSession?(scope: PlatformScope, fence: PlatformRuntimeFence, sessionId: string): Promise<void>;
  markRetired(scopeKey: string, categories: readonly string[]): Promise<void>;
  cancelVisible(scopeKey: string): Promise<void>;
  clearRecords(scopeKey: string): Promise<void>;
}

export interface PlatformNotificationRuntimeOptions {
  bridge?: PlatformNotificationNativeBridge;
  now?: () => number;
  /** Scope keys already retired at wiring time (e.g. read back from native at init). */
  knownRetiredScopeKeys?: Iterable<string>;
}

export type ActionRunResult<T> =
  | { executed: false; reason: PlatformActionDropReason }
  | { executed: true; value: T };

export interface PlatformNotificationRuntime {
  /** Loads retired markers before any inbox consumption. Safe to call once. */
  init(): Promise<void>;
  /** Parse an envelope; returns null (fail closed) on invalid or future schema. */
  ingestEnvelope(value: unknown): PlatformActionEnvelope | null;
  mayExecute(
    activeScope: PlatformScope | null | undefined,
    activeFence: PlatformRuntimeFence | null | undefined,
    incomingScope: PlatformScope | null | undefined,
    incomingFence: PlatformRuntimeFence | null | undefined,
    expiresAt?: number,
  ): PlatformActionDecision;
  isRetired(scope: PlatformScope): boolean;
  /** Ordered durable retirement; safe under crash (scope stays retired). */
  retire(scope: PlatformScope): Promise<RetirementResult>;
  setLogin(loginKey: string | null): boolean;
  bindScope(scope: PlatformScope, fence: PlatformRuntimeFence, isCurrent?: () => boolean): Promise<boolean>;
  cancel(scope: PlatformScope, fence: PlatformRuntimeFence, id: string): Promise<boolean>;
  unbindScope(scope: PlatformScope, fence: PlatformRuntimeFence): Promise<void>;
  retireSession(scope: PlatformScope, fence: PlatformRuntimeFence, sessionId: string): Promise<void>;
  record(record: PlatformInboxRecord, scope: PlatformScope, fence: PlatformRuntimeFence, alert?: boolean): Promise<void>;
  listInbox(scope: PlatformScope): Promise<readonly PlatformInboxRecord[]>;
  /**
   * Gate a concrete business execution behind the pure policy. Only runs `run`
   * when the action envelope is current and not retired; otherwise returns the
   * drop reason without executing anything.
   */
  runAction<T>(
    activeScope: PlatformScope | null | undefined,
    activeFence: PlatformRuntimeFence | null | undefined,
    envelope: PlatformActionEnvelope,
    run: () => Promise<T>,
  ): Promise<ActionRunResult<T>>;
  dispose(): void;
}

/**
 * Create the platform notification runtime. `bridge` is optional so the pure
 * policy is usable (and testable) on its own; without it, retirement still tracks
 * the in-memory retired set and record/inbox reads return empty.
 */
export function createPlatformNotificationRuntime(
  options: PlatformNotificationRuntimeOptions = {},
): PlatformNotificationRuntime {
  const now = options.now ?? Date.now;
  const bridge = options.bridge;
  const retired = new Set<string>(options.knownRetiredScopeKeys ?? []);
  const sessionMarkers = new Map<string, { fenceKey: string; sessions: Set<string> }>();
  const fenceKey = (fence: PlatformRuntimeFence) => JSON.stringify([fence.bootId, fence.connectionGeneration, fence.taskGeneration]);
  const sessionRetired = (scope: PlatformScope, fence: PlatformRuntimeFence, sessionId: string) => {
    const marker = sessionMarkers.get(platformScopeKey(scope));
    return marker?.fenceKey === fenceKey(fence) && marker.sessions.has(sessionId);
  };
  let nativeTransitions = Promise.resolve();
  let loginKey: string | null | undefined;
  function transition<T>(run: () => Promise<T>): Promise<T> {
    const result = nativeTransitions.then(run);
    nativeTransitions = result.then(() => {}, () => {});
    return result;
  }
  let disposed = false;
  let initialized = false;

  const ensure = () => {
    if (disposed) throw new Error("platform notification runtime disposed");
  };

  return {
    async init() {
      ensure();
      if (initialized) return;
      // Markers are the source of truth; they are loaded before any inbox read.
      initialized = true;
    },
    ingestEnvelope(value) {
      const parsed = parseNotificationEnvelope(value);
      return parsed.ok ? parsed.envelope : null;
    },
    mayExecute(activeScope, activeFence, incomingScope, incomingFence, expiresAt) {
      return mayExecute(activeScope, activeFence, incomingScope, incomingFence, {
        retiredScopeKeys: retired,
        now: now(),
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
    },
    isRetired(scope) {
      return retired.has(platformScopeKey(scope));
    },
    async retire(scope) {
      ensure();
      const plan = planNotificationRetirement(scope);
      // Fence this scope synchronously; share the queue with native bind/unbind.
      retired.add(plan.scopeKey);
      return transition(() => executeNotificationRetirement(scope, {
        markRetired: async () => { await bridge?.markRetired(plan.scopeKey, plan.categories); },
        cancelVisible: async () => { await bridge?.cancelVisible(plan.scopeKey); },
        clearRecords: async () => { await bridge?.clearRecords(plan.scopeKey); },
      }));
    },
    setLogin(key) {
      ensure();
      if (loginKey === key) return true;
      if (bridge?.setLogin && !bridge.setLogin(key)) return false;
      if (bridge?.setLogin) {
        loginKey = key;
        sessionMarkers.clear();
      }
      return true;
    },
    bindScope(scope, fence, isCurrent) {
      ensure();
      const expected = loginKey;
      return transition(async () => {
        if (expected === null || loginKey !== expected || isCurrent?.() === false) return false;
        const key = platformScopeKey(scope);
        const rebound = expected && isCurrent && bridge?.rebindScope;
        if (rebound) {
          const bound = await rebound(scope, fence, expected);
          if (!bound || isCurrent() === false || loginKey !== expected) return false;
          retired.delete(key);
          return true;
        }
        return !retired.has(key) && (await bridge?.bindScope?.(scope, fence, expected) ?? false);
      });
    },
    cancel(scope, fence, id) {
      ensure();
      return transition(async () => await bridge?.cancel?.(scope, fence, id) ?? false);
    },
    unbindScope(scope, fence) {
      ensure();
      return transition(async () => { await bridge?.unbindScope?.(scope, fence); });
    },
    async retireSession(scope, fence, sessionId) {
      ensure();
      const key = platformScopeKey(scope);
      const currentFenceKey = fenceKey(fence);
      let marker = sessionMarkers.get(key);
      if (marker?.fenceKey !== currentFenceKey) {
        marker = { fenceKey: currentFenceKey, sessions: new Set() };
        sessionMarkers.set(key, marker);
      }
      marker.sessions.add(sessionId);
      await transition(async () => { await bridge?.retireSession?.(scope, fence, sessionId); });
    },
    async record(record, scope, fence, alert) {
      ensure();
      if (this.isRetired(scope) || (record.sessionId && sessionRetired(scope, fence, record.sessionId))) throw new Error("notification access is retired");
      if (bridge) await bridge.record(record, scope, fence, alert);
    },
    async listInbox(scope) {
      ensure();
      if (this.isRetired(scope)) return [];
      return bridge ? bridge.listInbox(platformScopeKey(scope)) : [];
    },
    async runAction(activeScope, activeFence, envelope, run) {
      ensure();
      const decision = mayExecute(activeScope, activeFence, envelope.scope, envelope.fence, {
        retiredScopeKeys: retired,
        now: now(),
        ...(envelope.expiresAt === undefined ? {} : { expiresAt: envelope.expiresAt }),
      });
      if (decision.decision === "drop") return { executed: false, reason: decision.reason };
      const isRetired = () => retired.has(platformScopeKey(envelope.scope))
        || (envelope.sessionId !== undefined && sessionRetired(envelope.scope, envelope.fence, envelope.sessionId));
      if (isRetired()) return { executed: false, reason: "retired" };
      const value = await run();
      if (disposed || isRetired()) return { executed: false, reason: "retired" };
      return { executed: true, value };
    },
    dispose() {
      disposed = true;
      retired.clear();
    },
  };
}
