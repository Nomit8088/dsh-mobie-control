import { createHash, randomBytes } from "node:crypto";
import {
  BOT_CONNECTOR_ACCESS_DEFAULT_LIMIT,
  BOT_CONNECTOR_ACCESS_PAGE_BYTES,
  BOT_CONNECTOR_APPS,
  BotError,
  botCanonicalJson,
  getBotConnectorServiceSpec,
  isBotConnectorPolicyForApp,
  isBotMailAddress,
  listBotConnectorServiceSpecs,
  parseBotConnectorAccessRequest,
  parseBotConnectorAccessResponse,
  type BotAccountPermissions,
  type BotConnectorAccessReason,
  type BotConnectorAccessRequest,
  type BotConnectorAccessResponse,
  type BotConnectorAccessRow,
  type BotConnectorApp,
  type BotConnectorBlockedBy,
  type BotConnectorChangedFrame,
  type BotConnectorChangeSnapshot,
  type BotConnectorConnectionState,
  type BotConnectorMemberRow,
  type BotConnectorOperationResult,
  type BotConnectorPolicy,
  type BotConnectorResource,
  type BotConnectorTarget,
  type BotConnectorUpstreamSummary,
  type BotErrorCode,
} from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { BotConnectorActor } from "./google-connections.ts";
import {
  ConnectorAccessStore,
  connectorChangeDigest,
  connectorOwnerKey,
  connectorSlotKey,
  defaultDisabledPolicy,
  newConnectorGeneration,
  type ConnectorChangeRow,
} from "./connector-access-store.ts";
import type { SpaceToolGate } from "./engine/space-tools.ts";

const PREVIEW_TTL_MS = 5 * 60_000;
const MAX_PREVIEWS = 256;
const MAX_INFLIGHT_AUTH = 256;

export type ConnectorScene =
  | "private"
  | "personal_group"
  | "multi_account_group"
  | "schedule"
  | "personal_direct"
  | "unknown";

export interface EligibleBotSummary {
  readonly botId: string;
  readonly displayName: string;
}

export interface ConnectorAdapterSlotStatus {
  readonly target: BotConnectorTarget;
  readonly configured: boolean;
  readonly connection: BotConnectorConnectionState;
  /** Matches `connector_slots.generation` when connected and initialized by CET-079. */
  readonly generation?: string;
  readonly accountLabel?: string;
  readonly instanceLabel?: string;
  readonly upstream: BotConnectorUpstreamSummary;
  /** Actions actually backed by verified third-party credentials/grants, keyed by service. */
  readonly grantedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
  /** Rule/catalog version string for execution snapshot binding (e.g. MCP rule version). */
  readonly ruleVersion?: string;
}

export interface ConnectorAdapterAuthRequirement {
  readonly requiresAuth: boolean;
  readonly upstreamAdded: readonly string[];
  /** Verification using already supplied credentials, deferred until explicit confirmation. */
  readonly verifyOnApply?: (session: BotSessionActor, assertCurrent: () => void) => Promise<void>;
}

export interface ConnectorAccessAdapter {
  readonly app: BotConnectorApp;
  listTargets(actor: BotConnectorActor): readonly BotConnectorTarget[];
  getSlotStatus(actor: BotConnectorActor, target: BotConnectorTarget): ConnectorAdapterSlotStatus | null;
  checkAuthRequirement(
    actor: BotConnectorActor,
    target: BotConnectorTarget,
    policy: BotConnectorPolicy,
    activePolicies: ReadonlyMap<string, BotConnectorPolicy>,
    email?: string,
  ): ConnectorAdapterAuthRequirement;
  disconnectSlot(session: BotSessionActor, target: BotConnectorTarget): Promise<void> | void;
  cancelAuthAttempt?(attemptId: string): void;
}

export interface ConnectorExecutionSnapshot {
  readonly ownerKey: string;
  readonly slotKey: string;
  readonly app: BotConnectorApp;
  readonly instance: string;
  readonly generation: string;
  readonly service: string;
  readonly serviceRev: number;
  readonly botId: string;
  readonly appExceptionRev: number;
  readonly serviceExceptionRev: number;
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly botGrantEpoch: number;
  readonly scene: ConnectorScene;
  readonly spaceId: string | null;
  readonly ruleVersion: string;
  readonly resource: BotConnectorResource;
}

export type ConnectorResolveResult =
  | {
      readonly allowed: true;
      readonly effectiveActions: readonly string[];
      readonly requiresApproval: boolean;
      readonly policy: BotConnectorPolicy;
      readonly snapshot: ConnectorExecutionSnapshot;
    }
  | {
      readonly allowed: false;
      readonly reason: BotConnectorAccessReason;
      readonly blocked: boolean;
      readonly blockedBy?: BotConnectorBlockedBy;
      readonly effectiveActions: readonly string[];
    };

export interface PendingAuthDraft {
  readonly ownerKey: string;
  readonly operationId: string;
  readonly ownerSessionKey: string;
  readonly target: BotConnectorTarget;
  readonly expectedRevision: number;
  readonly digest: string;
  readonly policy: BotConnectorPolicy;
  readonly email?: string;
  readonly expiresAt: number;
  activeAttemptId: string | null;
}

interface PendingPreview {
  readonly previewId: string;
  readonly ownerKey: string;
  readonly ownerSessionKey: string;
  readonly target: BotConnectorTarget;
  readonly revision: number;
  readonly expiresAt: number;
  readonly change: BotConnectorAccessRequest extends infer R
    ? R extends { action: "preview"; change: infer C } ? C : never
    : never;
  readonly requiresAuth: boolean;
  readonly verifyOnApply?: ConnectorAdapterAuthRequirement["verifyOnApply"];
  readonly digest: string;
  consumed: boolean;
}

export interface ConnectorAccessServiceOptions {
  readonly store: ConnectorAccessStore;
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly now: () => number;
  readonly assertSessionAccess: (session: BotSessionActor) => BotAccountPermissions;
  readonly listEligibleBots: (accountId: string, nodeId: string) => readonly EligibleBotSummary[];
  readonly isBotEligible: (accountId: string, botId: string) => boolean;
  readonly countPendingCards?: (owner: { accountId: string; nodeId: string; target: BotConnectorTarget; service?: string; botId?: string }) => number;
  readonly countKnownSchedules?: (owner: { accountId: string; nodeId: string; botId?: string }) => { count: number; morePossible: boolean };
  readonly onRevoked?: (event: {
    accountId: string;
    nodeId: string;
    target: BotConnectorTarget;
    service?: string;
    botId?: string;
    disconnected?: boolean;
  }) => void;
  readonly onChanged?: (accountId: string, nodeId: string, frame: BotConnectorChangedFrame) => void;
}

function spaceConnectorForApp(app: BotConnectorApp): "google" | "mail" | "cli" | "mcp" {
  if (app === "google") return "google";
  if (app === "qq") return "mail";
  if (app === "mcp") return "mcp";
  return "cli";
}

function sessionOwnerKey(session: BotSessionActor): string {
  const { authEpoch } = session;
  return JSON.stringify([
    session.nodeId,
    session.accountId,
    session.botId,
    session.loginSessionId,
    session.registrationId,
    session.deviceId,
    session.deviceKeyFingerprint,
    authEpoch.account,
    authEpoch.node,
    authEpoch.registration,
    authEpoch.botGrant,
  ]);
}

function toOperationResponse(
  action: "apply" | "status" | "cancel",
  row: ConnectorChangeRow,
): BotConnectorAccessResponse {
  const base = { schemaVersion: 1 as const, action, operationId: row.operationId, state: row.state };
  if (row.state === "applied") {
    return { ...base, revision: row.revision ?? 1 };
  }
  if (row.state === "needs_auth") {
    return { ...base, expiresAt: row.expiresAt ?? row.updatedAt };
  }
  if (row.state === "pending") {
    return row.expiresAt ? { ...base, expiresAt: row.expiresAt } : base;
  }
  return row.code ? { ...base, code: row.code } : base;
}

export class ConnectorAccessService {
  readonly #adapters = new Map<BotConnectorApp, ConnectorAccessAdapter>();
  readonly #previews = new Map<string, PendingPreview>();
  readonly #pendingAuth = new Map<string, PendingAuthDraft>();

  constructor(private readonly options: ConnectorAccessServiceOptions) {}

  get store(): ConnectorAccessStore {
    return this.options.store;
  }

  registerAdapter(adapter: ConnectorAccessAdapter): void {
    this.#adapters.set(adapter.app, adapter);
  }

  ownerKey(actor: Pick<BotConnectorActor, "nodeId" | "accountId">): string {
    return connectorOwnerKey(this.options.platformId, this.options.platformOrigin, actor.nodeId, actor.accountId);
  }

  slotKey(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget): string {
    return connectorSlotKey(this.ownerKey(actor), target.app, target.instance);
  }

  expireInFlightOnStartup(): number {
    this.#previews.clear();
    this.#pendingAuth.clear();
    return this.options.store.expireInFlightOnStartup(this.options.now());
  }

  close(): void {
    for (const draft of this.#pendingAuth.values()) {
      if (draft.activeAttemptId) {
        this.#adapters.get(draft.target.app)?.cancelAuthAttempt?.(draft.activeAttemptId);
      }
    }
    this.#previews.clear();
    this.#pendingAuth.clear();
  }

  private authKey(ownerKey: string, operationId: string): string {
    return `${ownerKey}:${operationId}`;
  }

  private sweepExpired(now: number): void {
    for (const [id, preview] of this.#previews) {
      if (preview.expiresAt <= now || preview.consumed) this.#previews.delete(id);
    }
    for (const [key, draft] of this.#pendingAuth) {
      if (draft.expiresAt <= now) {
        if (draft.activeAttemptId) {
          this.#adapters.get(draft.target.app)?.cancelAuthAttempt?.(draft.activeAttemptId);
        }
        this.#pendingAuth.delete(key);
        this.options.store.settleChange({
          ownerKey: draft.ownerKey,
          operationId: draft.operationId,
          state: "expired",
          now,
        });
      }
    }
  }

  private cancelInFlightForSlot(ownerKey: string, target: BotConnectorTarget, now: number): void {
    for (const [id, preview] of this.#previews) {
      if (preview.ownerKey === ownerKey && preview.target.app === target.app && preview.target.instance === target.instance) {
        this.#previews.delete(id);
      }
    }
    for (const [key, draft] of this.#pendingAuth) {
      if (draft.ownerKey === ownerKey && draft.target.app === target.app && draft.target.instance === target.instance) {
        if (draft.activeAttemptId) {
          this.#adapters.get(draft.target.app)?.cancelAuthAttempt?.(draft.activeAttemptId);
        }
        this.#pendingAuth.delete(key);
        this.options.store.settleChange({
          ownerKey,
          operationId: draft.operationId,
          state: "cancelled",
          now,
        });
      }
    }
  }

  /**
   * Authoritative single point of decision for every Bot connector access across
   * private chat, personal groups, schedules, spaces, static/dynamic tools, and views.
   */
  resolve(input: {
    readonly actor: BotConnectorActor;
    readonly target: BotConnectorTarget;
    readonly service: string;
    readonly action?: string;
    readonly resourceId?: string;
    readonly scene: ConnectorScene;
    readonly spaceGate?: SpaceToolGate;
    readonly permissions?: BotAccountPermissions;
    readonly skipEligibilityCheck?: boolean;
  }): ConnectorResolveResult {
    const { actor, target, service, action, resourceId, scene, spaceGate } = input;
    if (scene === "multi_account_group" || scene === "personal_direct" || scene === "unknown") {
      return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
    }
    const spec = getBotConnectorServiceSpec(target.app, service);
    if (!spec) {
      return { allowed: false, reason: "unavailable", blocked: false, effectiveActions: [] };
    }
    if (input.permissions && !input.permissions.connectors) {
      return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
    }
    if (!input.skipEligibilityCheck && !this.options.isBotEligible(actor.accountId, actor.botId)) {
      return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
    }

    const adapter = this.#adapters.get(target.app);
    const status = adapter?.getSlotStatus(actor, target) ?? null;
    if (!adapter || !status || !status.configured) {
      return { allowed: false, reason: "unavailable", blocked: false, effectiveActions: [] };
    }

    const ownerKey = this.ownerKey(actor);
    const slotKey = connectorSlotKey(ownerKey, target.app, target.instance);
    const slot = this.options.store.getSlot(slotKey);
    const appEx = this.options.store.getException(slotKey, "*", actor.botId);
    const svcEx = this.options.store.getException(slotKey, service, actor.botId);
    const appBlocked = appEx?.blocked === true;
    const svcBlocked = svcEx?.blocked === true;
    const blocked = appBlocked || svcBlocked;
    const blockedBy: BotConnectorBlockedBy | undefined = appBlocked && svcBlocked
      ? "both"
      : appBlocked ? "app" : svcBlocked ? "service" : undefined;

    if (status.connection === "reauthorize") {
      return { allowed: false, reason: "reauthorize", blocked, ...(blockedBy ? { blockedBy } : {}), effectiveActions: [] };
    }
    if (status.connection !== "connected") {
      return { allowed: false, reason: "disabled", blocked, ...(blockedBy ? { blockedBy } : {}), effectiveActions: [] };
    }

    const svcLookup = this.options.store.getService(target.app, slotKey, service);
    if (!slot || svcLookup.state !== "ok") {
      // Legacy credentials without a verified CET-079 policy row never auto-grant access.
      const reason: BotConnectorAccessReason = svcLookup.state === "corrupted" || !slot ? "reauthorize" : "disabled";
      return { allowed: false, reason, blocked, ...(blockedBy ? { blockedBy } : {}), effectiveActions: [] };
    }
    if (svcLookup.record.generation !== slot.generation || (status.generation && status.generation !== slot.generation)) {
      return { allowed: false, reason: "reauthorize", blocked, ...(blockedBy ? { blockedBy } : {}), effectiveActions: [] };
    }

    const policy = svcLookup.record.policy;
    if (policy.actions.length === 0) {
      return { allowed: false, reason: "disabled", blocked, ...(blockedBy ? { blockedBy } : {}), effectiveActions: [] };
    }

    if (blocked) {
      return { allowed: false, reason: "blocked", blocked: true, blockedBy, effectiveActions: [] };
    }

    // Space intersection
    const spaceKind = spaceConnectorForApp(target.app);
    if (spaceGate) {
      if (spaceGate.spaceId === null || !spaceGate.mounts(spaceKind)) {
        return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
      }
    }

    // Intersect policy actions with verified upstream grants
    const upstreamGranted = status.grantedActionsByService.get(service) ?? new Set<string>();
    let effective = policy.actions.filter(a => upstreamGranted.has(a));

    // Scene narrowing
    if (scene === "personal_group") {
      if (!policy.groupRead) {
        return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
      }
      effective = effective.filter(a => spec.readActions.includes(a));
    } else if (scene === "schedule") {
      if (!policy.scheduleRead || !spec.allowScheduleRead) {
        return { allowed: false, reason: "restricted", blocked: false, effectiveActions: [] };
      }
      effective = effective.filter(a => spec.readActions.includes(a));
    } else if (spaceGate && !spaceGate.write(spaceKind)) {
      effective = effective.filter(a => spec.readActions.includes(a));
    }

    if (effective.length === 0) {
      return { allowed: false, reason: "reauthorize", blocked: false, effectiveActions: [] };
    }

    if (action !== undefined && !effective.includes(action)) {
      return { allowed: false, reason: "restricted", blocked: false, effectiveActions: effective };
    }

    // Resource constraint check
    if (resourceId !== undefined) {
      if (policy.resource.kind === "primary" && resourceId !== "primary") {
        return { allowed: false, reason: "restricted", blocked: false, effectiveActions: effective };
      }
      if (policy.resource.kind === "selected" && !policy.resource.ids.includes(resourceId)) {
        return { allowed: false, reason: "restricted", blocked: false, effectiveActions: effective };
      }
    }

    const requiresApproval = action !== undefined ? !spec.readActions.includes(action) : false;
    return {
      allowed: true,
      effectiveActions: effective,
      requiresApproval,
      policy,
      snapshot: {
        ownerKey,
        slotKey,
        app: target.app,
        instance: target.instance,
        generation: slot.generation,
        service,
        serviceRev: svcLookup.record.rev,
        botId: actor.botId,
        appExceptionRev: appEx?.rev ?? 0,
        serviceExceptionRev: svcEx?.rev ?? 0,
        accountEpoch: actor.authEpoch.account,
        nodeEpoch: actor.authEpoch.node,
        botGrantEpoch: actor.authEpoch.botGrant,
        scene,
        spaceId: spaceGate?.spaceId ?? null,
        ruleVersion: status.ruleVersion ?? "v1",
        resource: policy.resource,
      },
    };
  }

  /** Re-validates a previously captured execution snapshot against current live state. */
  matchesSnapshot(
    actor: BotConnectorActor,
    snapshot: ConnectorExecutionSnapshot,
    action: string,
    resourceId?: string,
    spaceGate?: SpaceToolGate,
  ): boolean {
    if (actor.botId !== snapshot.botId) return false;
    if (actor.authEpoch.account !== snapshot.accountEpoch || actor.authEpoch.node !== snapshot.nodeEpoch || actor.authEpoch.botGrant !== snapshot.botGrantEpoch) {
      return false;
    }
    const resolved = this.resolve({
      actor,
      target: { app: snapshot.app, instance: snapshot.instance },
      service: snapshot.service,
      action,
      resourceId,
      scene: snapshot.scene,
      spaceGate,
    });
    if (!resolved.allowed) return false;
    const current = resolved.snapshot;
    return current.ownerKey === snapshot.ownerKey
      && current.slotKey === snapshot.slotKey
      && current.generation === snapshot.generation
      && current.serviceRev === snapshot.serviceRev
      && current.appExceptionRev === snapshot.appExceptionRev
      && current.serviceExceptionRev === snapshot.serviceExceptionRev
      && current.spaceId === snapshot.spaceId
      && current.ruleVersion === snapshot.ruleVersion
      && botCanonicalJson(current.resource) === botCanonicalJson(snapshot.resource);
  }

  /** Durable history/context dependency version for a specific Bot and service. */
  serviceDependencyVersion(actor: BotConnectorActor, target: BotConnectorTarget, service: string): string {
    const ownerKey = this.ownerKey(actor);
    const slotKey = connectorSlotKey(ownerKey, target.app, target.instance);
    const slot = this.options.store.getSlot(slotKey);
    const svc = this.options.store.getService(target.app, slotKey, service);
    const appEx = this.options.store.getException(slotKey, "*", actor.botId);
    const svcEx = this.options.store.getException(slotKey, service, actor.botId);
    const status = this.#adapters.get(target.app)?.getSlotStatus(actor, target);
    return JSON.stringify([
      slotKey,
      slot?.generation ?? "",
      svc.state === "ok" ? svc.record.rev : 0,
      appEx?.rev ?? 0,
      svcEx?.rev ?? 0,
      actor.authEpoch.account,
      actor.authEpoch.node,
      actor.authEpoch.botGrant,
      status?.connection ?? "disconnected",
      status?.ruleVersion ?? "v1",
    ]);
  }

  /** Called by adapters when an upstream token refresh narrows scopes. */
  handleUpstreamScopeShrink(
    actor: Pick<BotConnectorActor, "nodeId" | "accountId">,
    target: BotConnectorTarget,
    allowedActionsByService: ReadonlyMap<string, ReadonlySet<string>>,
  ): void {
    const ownerKey = this.ownerKey(actor);
    const now = this.options.now();
    const res = this.options.store.shrinkServicePolicies({
      ownerKey,
      app: target.app,
      instance: target.instance,
      allowedActionsByService,
      now,
    });
    if (res.changed) {
      this.options.onRevoked?.({ accountId: actor.accountId, nodeId: actor.nodeId, target });
      this.emitChanged(actor.accountId, actor.nodeId, target, res.revision);
    }
  }

  /** Called by MCP adapter when server URL/identity/credentials change. */
  handleConfigMutation(
    actor: Pick<BotConnectorActor, "nodeId" | "accountId">,
    target: BotConnectorTarget,
  ): { revision: number; generation: string } {
    const ownerKey = this.ownerKey(actor);
    const now = this.options.now();
    this.cancelInFlightForSlot(ownerKey, target, now);
    const res = this.options.store.rotateSlotOnConfigChange({
      ownerKey,
      app: target.app,
      instance: target.instance,
      now,
    });
    this.options.onRevoked?.({ accountId: actor.accountId, nodeId: actor.nodeId, target, disconnected: true });
    this.emitChanged(actor.accountId, actor.nodeId, target, res.revision);
    return res;
  }

  /** Claims a pending `needs_auth` operation when the dedicated auth RPC (`start` / `connect` / `token` / `oauth_start`) is invoked. */
  claimAuthOperation(
    session: BotSessionActor,
    operationId: string,
    target: BotConnectorTarget,
    attemptId?: string,
  ): PendingAuthDraft {
    this.options.assertSessionAccess(session);
    const now = this.options.now();
    this.sweepExpired(now);
    const ownerKey = this.ownerKey(session);
    const draft = this.#pendingAuth.get(this.authKey(ownerKey, operationId));
    if (!draft) throw new BotError("connector/conflict", "No matching pending authorization change for this operationId");
    if (draft.ownerSessionKey !== sessionOwnerKey(session)) {
      throw new BotError("permission/denied", "Authorization change belongs to another session");
    }
    if (draft.target.app !== target.app || draft.target.instance !== target.instance) {
      throw new BotError("connector/conflict", "Target does not match pending authorization change");
    }
    if (draft.expiresAt <= now) {
      this.failAuthOperation(ownerKey, operationId, "expired");
      throw new BotError("auth/expired", "Authorization change expired");
    }
    const slotKey = connectorSlotKey(ownerKey, target.app, target.instance);
    if (this.options.store.currentRevision(slotKey) !== draft.expectedRevision) {
      this.failAuthOperation(ownerKey, operationId, "failed", "connector/conflict");
      throw new BotError("connector/conflict", "Connector settings changed before authorization started");
    }
    if (draft.activeAttemptId !== null) {
      throw new BotError("transport/rate-limited", "An authentication attempt is already active for this change");
    }
    if (attemptId) draft.activeAttemptId = attemptId;
    return draft;
  }

  /** Returns active policies for a slot (used by Google OAuth to compute exact minimal union of retained services + requested change). */
  getActivePoliciesForSlot(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget): Map<string, BotConnectorPolicy> {
    const slotKey = this.slotKey(actor, target);
    const slot = this.options.store.getSlot(slotKey);
    const out = new Map<string, BotConnectorPolicy>();
    if (!slot) return out;
    for (const [service, lookup] of this.options.store.listServices(target.app, slotKey)) {
      if (lookup.state === "ok" && lookup.record.generation === slot.generation && lookup.record.policy.actions.length > 0) {
        out.set(service, lookup.record.policy);
      }
    }
    return out;
  }

  /** Commits a `needs_auth` operation once third-party auth completes with verified scopes/credentials. */
  completeAuthOperation(input: {
    readonly ownerKey: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly operationId: string;
    readonly target: BotConnectorTarget;
    readonly grantedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
    readonly newGeneration?: string;
    readonly shrinkMissingRetained?: boolean;
  }): { readonly revision: number; readonly generation: string } {
    const now = this.options.now();
    const key = this.authKey(input.ownerKey, input.operationId);
    const draft = this.#pendingAuth.get(key);
    if (!draft) throw new BotError("connector/conflict", "Pending authorization operation is no longer active");
    if (draft.expiresAt <= now) {
      this.failAuthOperation(input.ownerKey, input.operationId, "expired");
      throw new BotError("auth/expired");
    }
    // Verify upstream actually granted every action required by the previewed policy.
    const grantedForTarget = input.grantedActionsByService.get(draft.policy.service) ?? new Set<string>();
    const allGranted = draft.policy.actions.every(action => grantedForTarget.has(action));
    if (!allGranted) {
      this.failAuthOperation(input.ownerKey, input.operationId, "failed", "permission/denied");
      if (input.shrinkMissingRetained) {
        this.options.store.shrinkServicePolicies({
          ownerKey: input.ownerKey,
          app: input.target.app,
          instance: input.target.instance,
          allowedActionsByService: input.grantedActionsByService,
          now,
        });
      }
      throw new BotError("permission/denied", "Third-party provider did not grant the requested scopes");
    }
    // Also check any other active services on the same slot (e.g. Google) if upstream narrowed them.
    const slotKey = connectorSlotKey(input.ownerKey, input.target.app, input.target.instance);
    const slot = this.options.store.getSlot(slotKey);
    const extraPolicies: BotConnectorPolicy[] = [];
    if (slot) {
      for (const [svc, lookup] of this.options.store.listServices(input.target.app, slotKey)) {
        if (svc === draft.policy.service) continue;
        if (lookup.state !== "ok" || lookup.record.generation !== slot.generation) continue;
        const spec = getBotConnectorServiceSpec(input.target.app, svc);
        if (!spec) continue;
        const allowed = input.grantedActionsByService.get(svc) ?? new Set<string>();
        const filtered = lookup.record.policy.actions.filter(a => allowed.has(a));
        const hasRead = filtered.some(a => spec.readActions.includes(a));
        const nextOther: BotConnectorPolicy = {
          ...lookup.record.policy,
          actions: filtered,
          groupRead: hasRead ? lookup.record.policy.groupRead : false,
          scheduleRead: hasRead && spec.allowScheduleRead ? lookup.record.policy.scheduleRead : false,
        };
        if (input.newGeneration || botCanonicalJson(nextOther) !== botCanonicalJson(lookup.record.policy)) {
          extraPolicies.push(nextOther);
        }
      }
    }
    const committed = this.options.store.commitServicePolicy({
      ownerKey: input.ownerKey,
      app: input.target.app,
      instance: input.target.instance,
      operationId: input.operationId,
      digest: draft.digest,
      expectedRevision: draft.expectedRevision,
      policy: draft.policy,
      newGeneration: input.newGeneration ?? (slot ? slot.generation : newConnectorGeneration()),
      now,
      finalizeInFlight: true,
      extraPolicies,
    });
    this.#pendingAuth.delete(key);
    this.emitChanged(input.accountId, input.nodeId, input.target, committed.revision);
    return { revision: committed.revision, generation: committed.generation };
  }

  failAuthOperation(
    ownerKey: string,
    operationId: string,
    state: "cancelled" | "expired" | "failed" | "unknown",
    code?: BotErrorCode,
  ): void {
    const key = this.authKey(ownerKey, operationId);
    const draft = this.#pendingAuth.get(key);
    if (draft?.activeAttemptId) {
      this.#adapters.get(draft.target.app)?.cancelAuthAttempt?.(draft.activeAttemptId);
    }
    this.#pendingAuth.delete(key);
    this.options.store.settleChange({
      ownerKey,
      operationId,
      state,
      code,
      now: this.options.now(),
    });
  }

  private emitChanged(accountId: string, nodeId: string, target: BotConnectorTarget, revision: number): void {
    this.options.onChanged?.(accountId, nodeId, {
      t: "bot/connector/changed",
      schemaVersion: 1,
      target,
      revision,
    });
  }

  async rpc(session: BotSessionActor, raw: unknown): Promise<BotConnectorAccessResponse> {
    const permissions = this.options.assertSessionAccess(session);
    const req = parseBotConnectorAccessRequest(raw);
    if (!req) throw new BotError("protocol/args-invalid", "invalid bot/connector/access request");
    const now = this.options.now();
    this.sweepExpired(now);
    this.options.store.pruneTerminalChanges(now);

    let response: BotConnectorAccessResponse;
    switch (req.action) {
      case "list":
        response = this.handleList(session, permissions, req);
        break;
      case "preview":
        response = this.handlePreview(session, permissions, req, now);
        break;
      case "apply":
        response = await this.handleApply(session, permissions, req, now);
        break;
      case "status":
        response = this.handleStatus(session, req.operationId);
        break;
      case "cancel":
        response = this.handleCancel(session, req.operationId, now);
        break;
    }
    const checked = parseBotConnectorAccessResponse(response);
    if (!checked) throw new BotError("internal/error", "connector access response failed schema check");
    return checked;
  }

  private handleList(
    session: BotSessionActor,
    permissions: BotAccountPermissions,
    req: Extract<BotConnectorAccessRequest, { action: "list" }>,
  ): Extract<BotConnectorAccessResponse, { action: "list" }> {
    const ownerKey = this.ownerKey(session);
    const bots = [...this.options.listEligibleBots(session.accountId, session.nodeId)]
      .sort((a, b) => a.botId.localeCompare(b.botId));
    const limit = req.limit ?? BOT_CONNECTOR_ACCESS_DEFAULT_LIMIT;

    if (req.view === "members") {
      const adapter = this.#adapters.get(req.target.app);
      const slotStatus = adapter?.getSlotStatus(session, req.target);
      if (!adapter || !slotStatus || !slotStatus.configured) {
        throw new BotError("capability/unavailable", "connector target is not available on this node");
      }
      const slotKey = connectorSlotKey(ownerKey, req.target.app, req.target.instance);
      const slotRev = this.options.store.currentRevision(slotKey);
      const snapshotRevision = createHash("sha256").update(botCanonicalJson({
        view: "members", target: req.target, service: req.service, slotRev,
        connection: slotStatus.connection, bots: bots.map(b => b.botId),
      })).digest("hex");

      const allMembers: BotConnectorMemberRow[] = bots.map(bot => {
        const actor: BotConnectorActor = {
          nodeId: session.nodeId,
          botId: bot.botId,
          accountId: session.accountId,
          authEpoch: session.authEpoch,
        };
        const resolved = this.resolve({
          actor,
          target: req.target,
          service: req.service,
          scene: "private",
          permissions,
          skipEligibilityCheck: true,
        });
        if (resolved.allowed) {
          return {
            botId: bot.botId,
            displayName: bot.displayName,
            blocked: false,
            effectiveActions: [...resolved.effectiveActions],
            reason: "ok",
          };
        }
        return {
          botId: bot.botId,
          displayName: bot.displayName,
          blocked: resolved.blocked,
          ...(resolved.blocked && resolved.blockedBy ? { blockedBy: resolved.blockedBy } : {}),
          effectiveActions: [...resolved.effectiveActions],
          reason: resolved.reason,
        };
      });

      const { page, nextCursor } = paginateItems(allMembers, snapshotRevision, req.cursor, limit, row => row.botId);
      return {
        schemaVersion: 1,
        action: "list",
        snapshotRevision,
        items: page,
        ...(nextCursor ? { nextCursor } : {}),
      };
    }

    if (req.view === "bot") {
      if (!this.options.isBotEligible(session.accountId, req.botId)) {
        throw new BotError("permission/denied", "target Bot is not authorized for this account");
      }
    }

    // Build sorted rows across all configured apps/instances/services
    const allRows: BotConnectorAccessRow[] = [];
    const revVector: unknown[] = [req.view, req.view === "bot" ? req.botId : null, bots.map(b => b.botId)];

    for (const app of BOT_CONNECTOR_APPS) {
      const adapter = this.#adapters.get(app);
      if (!adapter) continue;
      const targets = [...adapter.listTargets(session)].sort((a, b) => a.instance.localeCompare(b.instance));
      const specs = listBotConnectorServiceSpecs(app);
      for (const target of targets) {
        const slotStatus = adapter.getSlotStatus(session, target);
        if (!slotStatus || !slotStatus.configured) continue;
        const slotKey = connectorSlotKey(ownerKey, target.app, target.instance);
        const slot = this.options.store.getSlot(slotKey);
        const revision = slot?.settingsRevision ?? 1;
        revVector.push([target.app, target.instance, revision, slotStatus.connection, slotStatus.generation ?? ""]);

        for (const spec of specs) {
          const svcLookup = this.options.store.getService(target.app, slotKey, spec.service);
          const validPolicy = slot && svcLookup.state === "ok" && svcLookup.record.generation === slot.generation
            ? svcLookup.record.policy
            : defaultDisabledPolicy(target.app, spec.service);
          const effectiveConnection: BotConnectorConnectionState =
            slotStatus.connection === "connected" && (!slot || svcLookup.state === "corrupted"
              || (slotStatus.generation !== undefined && slotStatus.generation !== slot.generation))
              ? "reauthorize"
              : slotStatus.connection;

          let following = 0;
          let excluded = 0;
          for (const bot of bots) {
            const appBlocked = this.options.store.getException(slotKey, "*", bot.botId)?.blocked === true;
            const svcBlocked = this.options.store.getException(slotKey, spec.service, bot.botId)?.blocked === true;
            if (appBlocked || svcBlocked) excluded++;
            else following++;
          }

          const baseRow: BotConnectorAccessRow = {
            target,
            service: spec.service,
            connection: effectiveConnection,
            revision,
            upstream: slotStatus.upstream,
            policy: validPolicy,
            following,
            excluded,
            ...(slotStatus.accountLabel ? { accountLabel: slotStatus.accountLabel } : {}),
            ...(slotStatus.instanceLabel ? { instanceLabel: slotStatus.instanceLabel } : {}),
          };

          if (req.view === "bot") {
            const botActor: BotConnectorActor = {
              nodeId: session.nodeId,
              botId: req.botId,
              accountId: session.accountId,
              authEpoch: session.authEpoch,
            };
            const resolved = this.resolve({
              actor: botActor,
              target,
              service: spec.service,
              scene: "private",
              permissions,
              skipEligibilityCheck: true,
            });
            allRows.push({
              ...baseRow,
              botId: req.botId,
              blocked: resolved.allowed ? false : resolved.blocked,
              ...(!resolved.allowed && resolved.blocked && resolved.blockedBy ? { blockedBy: resolved.blockedBy } : {}),
              effectiveActions: [...resolved.effectiveActions],
              reason: resolved.allowed ? "ok" : resolved.reason,
            });
          } else {
            allRows.push(baseRow);
          }
        }
      }
    }

    const snapshotRevision = createHash("sha256").update(botCanonicalJson(revVector)).digest("hex");
    const { page, nextCursor } = paginateItems(
      allRows,
      snapshotRevision,
      req.cursor,
      limit,
      row => `${row.target.app}:${row.target.instance}:${row.service}`,
    );
    return {
      schemaVersion: 1,
      action: "list",
      snapshotRevision,
      items: page,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  private handlePreview(
    session: BotSessionActor,
    _permissions: BotAccountPermissions,
    req: Extract<BotConnectorAccessRequest, { action: "preview" }>,
    now: number,
  ): Extract<BotConnectorAccessResponse, { action: "preview" }> {
    const adapter = this.#adapters.get(req.target.app);
    const slotStatus = adapter?.getSlotStatus(session, req.target);
    if (!adapter || !slotStatus || !slotStatus.configured) {
      throw new BotError("capability/unavailable", "connector target is not available on this node");
    }
    const ownerKey = this.ownerKey(session);
    const slotKey = connectorSlotKey(ownerKey, req.target.app, req.target.instance);
    const currentRev = this.options.store.currentRevision(slotKey);
    if (currentRev !== req.expectedRevision) {
      throw new BotError("connector/conflict", "connector settings changed; reload and preview again");
    }

    const bots = this.options.listEligibleBots(session.accountId, session.nodeId);
    let before: BotConnectorChangeSnapshot;
    let after: BotConnectorChangeSnapshot;
    let requiresAuth = false;
    let verifyOnApply: ConnectorAdapterAuthRequirement["verifyOnApply"];
    let upstreamAdded: readonly string[] = [];
    let following = 0;
    let excluded = 0;
    let affectedService: string | undefined;
    let affectedBotId: string | undefined;

    if (req.change.kind === "service") {
      if (req.target.app === "qq" && slotStatus.connection !== "connected" && req.change.policy.actions.length > 0) {
        if (!req.change.email || !isBotMailAddress(req.change.email)) {
          throw new BotError("protocol/args-invalid", "QQ Mail first connect or reauthorize requires change.email");
        }
      }
      const slot = this.options.store.getSlot(slotKey);
      const svcLookup = this.options.store.getService(req.target.app, slotKey, req.change.policy.service);
      const beforePolicy = slot && svcLookup.state === "ok" && svcLookup.record.generation === slot.generation
        ? svcLookup.record.policy
        : defaultDisabledPolicy(req.target.app, req.change.policy.service);
      before = { kind: "service", policy: beforePolicy };
      after = { kind: "service", policy: req.change.policy };
      affectedService = req.change.policy.service;

      for (const bot of bots) {
        const appBlocked = this.options.store.getException(slotKey, "*", bot.botId)?.blocked === true;
        const svcBlocked = this.options.store.getException(slotKey, req.change.policy.service, bot.botId)?.blocked === true;
        if (appBlocked || svcBlocked) excluded++;
        else following++;
      }

      if (req.change.policy.actions.length > 0) {
        const activePolicies = this.getActivePoliciesForSlot(session, req.target);
        const authReq = adapter.checkAuthRequirement(session, req.target, req.change.policy, activePolicies, req.change.email);
        requiresAuth = authReq.requiresAuth;
        verifyOnApply = authReq.verifyOnApply;
        upstreamAdded = [...new Set(authReq.upstreamAdded)];
      }
    } else if (req.change.kind === "exception") {
      if (!this.options.isBotEligible(session.accountId, req.change.botId)) {
        throw new BotError("permission/denied", "target Bot is not authorized for this account");
      }
      const existing = this.options.store.getException(slotKey, req.change.service, req.change.botId);
      const currentlyBlocked = existing?.blocked === true;
      before = { kind: "exception", service: req.change.service, botId: req.change.botId, blocked: currentlyBlocked };
      after = { kind: "exception", service: req.change.service, botId: req.change.botId, blocked: req.change.blocked };
      affectedBotId = req.change.botId;
      affectedService = req.change.service === "*" ? undefined : req.change.service;
      for (const bot of bots) {
        const isTarget = bot.botId === req.change.botId;
        const appBlocked = req.change.service === "*" && isTarget
          ? req.change.blocked
          : this.options.store.getException(slotKey, "*", bot.botId)?.blocked === true;
        const svcBlocked = req.change.service !== "*" && isTarget
          ? req.change.blocked
          : req.change.service !== "*"
            ? this.options.store.getException(slotKey, req.change.service, bot.botId)?.blocked === true
            : false;
        if (appBlocked || svcBlocked) excluded++;
        else following++;
      }
    } else {
      const connected = slotStatus.connection !== "disconnected";
      before = { connected };
      after = { connected: false };
      for (const bot of bots) {
        const appBlocked = this.options.store.getException(slotKey, "*", bot.botId)?.blocked === true;
        if (appBlocked) excluded++;
        else following++;
      }
    }

    const pendingCards = this.options.countPendingCards?.({
      accountId: session.accountId,
      nodeId: session.nodeId,
      target: req.target,
      service: affectedService,
      botId: affectedBotId,
    }) ?? 0;
    const scheduleStats = this.options.countKnownSchedules?.({
      accountId: session.accountId,
      nodeId: session.nodeId,
      botId: affectedBotId,
    }) ?? { count: 0, morePossible: false };

    const expiresAt = Math.min(now + PREVIEW_TTL_MS, session.leaseExpiresAt, session.loginAbsoluteExpiresAt);
    if (expiresAt <= now) throw new BotError("auth/expired");
    if (this.#previews.size >= MAX_PREVIEWS) {
      const oldest = this.#previews.keys().next().value;
      if (oldest) this.#previews.delete(oldest);
    }

    const previewId = randomBytes(16).toString("base64url");
    const digest = connectorChangeDigest({
      target: req.target,
      expectedRevision: currentRev,
      change: req.change,
    });
    this.#previews.set(previewId, {
      previewId,
      ownerKey,
      ownerSessionKey: sessionOwnerKey(session),
      target: req.target,
      revision: currentRev,
      expiresAt,
      change: req.change,
      requiresAuth,
      verifyOnApply,
      digest,
      consumed: false,
    });

    return {
      schemaVersion: 1,
      action: "preview",
      previewId,
      expiresAt,
      revision: currentRev,
      before,
      after,
      affected: {
        following,
        excluded,
        pendingCards,
        knownSchedules: scheduleStats.count,
        morePossible: scheduleStats.morePossible,
      },
      upstreamAdded,
      requiresAuth,
    };
  }

  private async handleApply(
    session: BotSessionActor,
    _permissions: BotAccountPermissions,
    req: Extract<BotConnectorAccessRequest, { action: "apply" }>,
    now: number,
  ): Promise<Extract<BotConnectorAccessResponse, { action: "apply" }>> {
    const ownerKey = this.ownerKey(session);
    const preview = this.#previews.get(req.previewId);

    // Check persisted operation receipt first (handles retries & idempotent replays even after preview consumption!)
    const prior = this.options.store.getChange(ownerKey, req.operationId);
    if (prior) {
      if (preview && prior.digest !== preview.digest) {
        throw new BotError("connector/conflict", "operationId already bound to a different change");
      }
      if (!preview) {
        // Without the original preview we can only return the recorded state if already committed/settled
        // (and reject if the caller supplies a mismatched revision against a different target).
        return toOperationResponse("apply", prior) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
      }
      return toOperationResponse("apply", prior) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
    }

    if (!preview || preview.consumed || preview.ownerKey !== ownerKey || preview.ownerSessionKey !== sessionOwnerKey(session)) {
      throw new BotError("connector/conflict", "preview is missing, expired or belongs to another session");
    }
    if (preview.expiresAt <= now) {
      this.#previews.delete(req.previewId);
      throw new BotError("auth/expired", "preview expired");
    }
    if (preview.revision !== req.expectedRevision) {
      throw new BotError("connector/conflict", "expectedRevision does not match preview");
    }
    const slotKey = connectorSlotKey(ownerKey, preview.target.app, preview.target.instance);
    if (this.options.store.currentRevision(slotKey) !== req.expectedRevision) {
      this.#previews.delete(req.previewId);
      throw new BotError("connector/conflict", "connector settings changed since preview");
    }

    preview.consumed = true;
    this.#previews.delete(req.previewId);

    if (preview.change.kind === "disconnect") {
      const adapter = this.#adapters.get(preview.target.app);
      if (!adapter) throw new BotError("capability/unavailable");
      this.cancelInFlightForSlot(ownerKey, preview.target, now);
      const committed = this.options.store.commitDisconnect({
        ownerKey,
        app: preview.target.app,
        instance: preview.target.instance,
        operationId: req.operationId,
        digest: preview.digest,
        expectedRevision: req.expectedRevision,
        now,
      });
      await adapter.disconnectSlot(session, preview.target);
      this.options.onRevoked?.({
        accountId: session.accountId,
        nodeId: session.nodeId,
        target: preview.target,
        disconnected: true,
      });
      this.emitChanged(session.accountId, session.nodeId, preview.target, committed.revision);
      return toOperationResponse("apply", committed.row) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
    }

    if (preview.change.kind === "exception") {
      const committed = this.options.store.commitException({
        ownerKey,
        app: preview.target.app,
        instance: preview.target.instance,
        operationId: req.operationId,
        digest: preview.digest,
        expectedRevision: req.expectedRevision,
        service: preview.change.service,
        botId: preview.change.botId,
        blocked: preview.change.blocked,
        now,
      });
      if (committed.changed) {
        if (preview.change.blocked) {
          this.options.onRevoked?.({
            accountId: session.accountId,
            nodeId: session.nodeId,
            target: preview.target,
            service: preview.change.service === "*" ? undefined : preview.change.service,
            botId: preview.change.botId,
          });
        }
        this.emitChanged(session.accountId, session.nodeId, preview.target, committed.revision);
      }
      return toOperationResponse("apply", committed.row) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
    }

    // Service policy change
    if (preview.requiresAuth || preview.verifyOnApply) {
      if (this.#pendingAuth.size >= MAX_INFLIGHT_AUTH) {
        throw new BotError("transport/rate-limited", "too many pending connector authorization changes");
      }
      const pending = this.options.store.recordPendingChange({
        ownerKey,
        operationId: req.operationId,
        slotKey,
        digest: preview.digest,
        state: preview.verifyOnApply ? "pending" : "needs_auth",
        expiresAt: preview.expiresAt,
        now,
      });
      if (!pending.replayed) {
        this.#pendingAuth.set(this.authKey(ownerKey, req.operationId), {
          ownerKey,
          operationId: req.operationId,
          ownerSessionKey: preview.ownerSessionKey,
          target: preview.target,
          expectedRevision: req.expectedRevision,
          digest: preview.digest,
          policy: preview.change.policy,
          email: preview.change.email,
          expiresAt: preview.expiresAt,
          activeAttemptId: null,
        });
        if (preview.verifyOnApply) {
          // Record the operation before discovery. A replay only observes its state, and
          // cancellation or a concurrent config change invalidates the in-flight draft.
          const assertCurrent = () => { this.claimAuthOperation(session, req.operationId, preview.target); };
          try {
            await preview.verifyOnApply(session, assertCurrent);
            assertCurrent();
            const verified = this.#adapters.get(preview.target.app)?.getSlotStatus(session, preview.target);
            if (verified?.connection !== "connected") throw new BotError("capability/unavailable");
            this.completeAuthOperation({
              ownerKey, accountId: session.accountId, nodeId: session.nodeId, operationId: req.operationId,
              target: preview.target, grantedActionsByService: verified.grantedActionsByService,
            });
          } catch (error) {
            this.failAuthOperation(ownerKey, req.operationId, "failed", error instanceof BotError ? error.code : "capability/unavailable");
          }
          const settled = this.options.store.getChange(ownerKey, req.operationId);
          if (!settled) throw new BotError("internal/error");
          return toOperationResponse("apply", settled) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
        }
      }
      return toOperationResponse("apply", pending.row) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
    }

    // Local commit (upstream already satisfies required scopes, or disabling/narrowing)
    const committed = this.options.store.commitServicePolicy({
      ownerKey,
      app: preview.target.app,
      instance: preview.target.instance,
      operationId: req.operationId,
      digest: preview.digest,
      expectedRevision: req.expectedRevision,
      policy: preview.change.policy,
      now,
    });
    if (committed.changed) {
      this.options.onRevoked?.({
        accountId: session.accountId,
        nodeId: session.nodeId,
        target: preview.target,
        service: preview.change.policy.service,
      });
      this.emitChanged(session.accountId, session.nodeId, preview.target, committed.revision);
    }
    return toOperationResponse("apply", committed.row) as Extract<BotConnectorAccessResponse, { action: "apply" }>;
  }

  private handleStatus(
    session: BotSessionActor,
    operationId: string,
  ): BotConnectorAccessResponse {
    const ownerKey = this.ownerKey(session);
    const row = this.options.store.getChange(ownerKey, operationId);
    if (!row) {
      return { schemaVersion: 1, action: "status", operationId, state: "unknown" };
    }
    return toOperationResponse("status", row);
  }

  private handleCancel(
    session: BotSessionActor,
    operationId: string,
    now: number,
  ): BotConnectorAccessResponse {
    const ownerKey = this.ownerKey(session);
    const row = this.options.store.cancelIfMissing(ownerKey, operationId, now);
    if (row.state === "needs_auth" || row.state === "pending") {
      this.failAuthOperation(ownerKey, operationId, "cancelled");
      const updated = this.options.store.getChange(ownerKey, operationId);
      if (updated) return toOperationResponse("cancel", updated);
      return { schemaVersion: 1, action: "cancel", operationId, state: "cancelled" };
    }
    return toOperationResponse("cancel", row);
  }
}

function paginateItems<T>(
  all: readonly T[],
  snapshotRevision: string,
  cursor: string | undefined,
  limit: number,
  keyOf: (item: T) => string,
): { readonly page: T[]; readonly nextCursor?: string } {
  let start = 0;
  if (cursor) {
    // Cursor format: `<snapPrefix>.<index>`
    const dot = cursor.indexOf(".");
    if (dot > 0) {
      const snapPrefix = cursor.slice(0, dot);
      const idx = Number(cursor.slice(dot + 1));
      if (snapPrefix === snapshotRevision.slice(0, 16) && Number.isSafeInteger(idx) && idx >= 0 && idx <= all.length) {
        start = idx;
      }
    }
  }
  const page: T[] = [];
  let bytes = 256; // envelope overhead
  let i = start;
  while (i < all.length && page.length < limit) {
    const item = all[i]!;
    const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8") + 2;
    if (page.length > 0 && bytes + itemBytes > BOT_CONNECTOR_ACCESS_PAGE_BYTES) break;
    // keep keyOf referenced for stable ordering guarantee
    void keyOf(item);
    page.push(item);
    bytes += itemBytes;
    i++;
  }
  const nextCursor = i < all.length ? `${snapshotRevision.slice(0, 16)}.${i}` : undefined;
  return { page, nextCursor };
}
