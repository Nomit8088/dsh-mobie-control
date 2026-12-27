import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  decideSessionShareReceipt, isPlatformBusinessOperationId, isPlatformSessionId, parsePlatformSigned,
  parsePrincipal, parseSessionAccessSetArgs, platformCanonicalJson, platformShareTargetBytes,
  type HostPolicySnapshot, type PlatformErrorCode, type PlatformSigned, type PlatformVerifyContext,
  type Principal, type SessionAccessSetArgs, type SessionAccessView, type SessionShareAuthorizationRequest,
} from "@dsh-mobile/protocol";
import { AuthorityCommitError, type AuthoritySnapshot, type AuthorityStore } from "./platform-authority.ts";
import { sha256Hex } from "./platform-http.ts";
import {
  isPendingAnswerAction, newPlatformSessionState, sessionActionId, sessionMetadataId, type PlatformBusinessOperationResult, type PlatformSessionCatalogEntry,
  type PlatformSessionOperationRecord, type PlatformSessionState,
} from "./platform-session-state.ts";

export type { PlatformBusinessOperationResult } from "./platform-session-state.ts";
export type PlatformSessionAccess = SessionAccessView;

export interface PlatformSessionActor {
  principal: Principal;
  /** The consumer's full, current signed authorization and connection fence. */
  validate(): boolean;
  lease?: PlatformSigned<"business-lease">;
}

export interface PlatformSessionInventoryEntry {
  sessionId: string;
  workspaceId?: string | null;
  createdAt?: number | null;
}

export interface PlatformSessionCreationEvidence extends PlatformSessionInventoryEntry {
  kind: "host-record";
  operationId: string;
  hostId: string;
  creatorAccountId: string;
  requestDigest: string;
  sourceSessionId: string | null;
  provenance: "new" | "safe-empty-reuse";
  /** Host completed this operation and verified the persisted complete object. */
  completed: true;
  requestId?: string | null;
  messageId?: string | null;
  sequence?: number | null;
}

export interface PlatformSessionFence {
  root: string;
  completeInventory: boolean;
  allWritersFenced: boolean;
  watermark: string;
  sessions: readonly PlatformSessionInventoryEntry[];
  creationEvidence(intent: Readonly<PlatformSessionOperationRecord>, candidate: string | null): PlatformSessionCreationEvidence | null;
}

/** An explicit fixture adapter. Stock providers cannot establish this capability. */
export interface PlatformSessionTestAdapter {
  kind: "coordinated-test";
  root: string;
  /** Acquire synchronously. Hold every writer until the lease's synchronous, non-throwing release. */
  acquireCreationFence(): { scope: PlatformSessionFence; release(): void };
}

export type PlatformShareReceiptVerification = Omit<PlatformVerifyContext, "audience" | "purpose">;
export interface PlatformSessionServiceOptions {
  authority: AuthorityStore;
  sessionRoot?: string;
  adapter?: PlatformSessionTestAdapter;
  now?: () => number;
  requestShareReceipt?: (input: SessionShareAuthorizationRequest) => Promise<unknown>;
  receiptVerification?: () => PlatformShareReceiptVerification | null;
  onRecipientRetired?: (sessionId: string, accountId: string) => void;
}

export interface PlatformSessionCatalogReport {
  policyRevision: number;
  sessions: { sessionId: string; workspaceId: string | null; createdAt: number | null;
    status: "unassigned" | "unknown"; aclRevision: number | null }[];
}

export class PlatformSessionError extends Error {
  readonly code: PlatformErrorCode;
  readonly operationId?: string;

  constructor(code: PlatformErrorCode, operationId?: string) {
    super(code);
    this.name = "PlatformSessionError";
    this.code = code;
    this.operationId = operationId;
  }
}

const deny = (code: PlatformErrorCode): never => { throw new PlatformSessionError(code); };
const isCreation = (action: string) => action === "session.create" || action === "session.fork";
const unsettled = (row: PlatformSessionOperationRecord) => row.status !== "committed" && row.status !== "failed";
const catalogEntry = (state: PlatformSessionState | undefined, sessionId: string) => state?.catalog.find((row) => row.acl.sessionId === sessionId);
const activeMember = (policy: HostPolicySnapshot, accountId: string) => policy.members.some((row) => row.accountId === accountId && row.status === "enabled");

function canonicalRoot(path: string | undefined): string | undefined {
  if (typeof path !== "string" || !isAbsolute(path)) return undefined;
  try { return realpathSync.native(path); } catch { return undefined; }
}

function digest(value: unknown): string { return sha256Hex(platformCanonicalJson(value)); }

/** The host coalesces by session and request ID. Retain the ledger's host/account scope there too. */
export function platformSessionHostRequestId(principal: Principal, operationId: string): string {
  return `breq_${digest([principal.hostId, principal.accountId, operationId])}`;
}

function safeInput<T>(input: T): T {
  // Call the host with the exact canonical request snapshot that was digested.
  return JSON.parse(platformCanonicalJson(input)) as T;
}

function nextSequence(state: PlatformSessionState): number {
  if (!Number.isSafeInteger(state.sequence + 1)) return deny("authority/unavailable");
  return ++state.sequence;
}

function newCatalogEntry(state: PlatformSessionState, hostId: string, session: PlatformSessionInventoryEntry, owner: string | null): PlatformSessionCatalogEntry {
  const grants = owner === null ? {} : { [owner]: nextSequence(state) };
  return {
    acl: { schemaVersion: 1, hostId, sessionId: session.sessionId, ownerAccountId: owner, visibility: "private", sharedWithAccountIds: [], aclRevision: 1 },
    grants, workspaceId: session.workspaceId ?? null, createdAt: session.createdAt ?? null,
  };
}

function resultOf(row: PlatformSessionOperationRecord): PlatformBusinessOperationResult {
  const { operationId, status, sessionId, requestId, messageId, sequence, error } = row;
  // A dispatched or recorded intent may survive process death. A query must
  // communicate uncertainty and must never turn it into permission to retry.
  return { operationId, status: status === "host_dispatched" || status === "host_recorded" ? "unknown" : status, sessionId, requestId, messageId, sequence, error };
}

function readEvidence(result: unknown): Pick<PlatformBusinessOperationResult, "requestId" | "messageId" | "sequence"> {
  const row = result && typeof result === "object" ? result as Record<string, unknown> : {};
  return {
    requestId: sessionMetadataId(row.requestId) ? row.requestId : null,
    messageId: sessionMetadataId(row.messageId) ? row.messageId : null,
    sequence: typeof row.sequence === "number" && Number.isSafeInteger(row.sequence) && row.sequence >= 0 ? row.sequence : null,
  };
}

function candidateOf(result: unknown): string | null {
  if (typeof result === "string") return isPlatformSessionId(result) ? result : null;
  if (!result || typeof result !== "object") return null;
  const row = result as Record<string, unknown>;
  const id = row.sessionId ?? row.id;
  return isPlatformSessionId(id) ? id : null;
}

export class PlatformSessionService {
  private readonly authority: AuthorityStore;
  private readonly root: string | undefined;
  private readonly rootDigest: string | undefined;
  private readonly now: () => number;
  private readonly options: PlatformSessionServiceOptions;
  private heldFence: PlatformSessionFence | undefined;
  private fenceActive = false;

  constructor(options: PlatformSessionServiceOptions) {
    this.options = options;
    this.authority = options.authority;
    this.root = canonicalRoot(options.sessionRoot);
    this.rootDigest = this.root ? sha256Hex(this.root) : undefined;
    this.now = options.now ?? Date.now;
  }

  get coordinated(): boolean {
    const adapter = this.options.adapter;
    return !!this.root && adapter?.kind === "coordinated-test" && typeof adapter.acquireCreationFence === "function"
      && canonicalRoot(this.options.sessionRoot) === this.root && canonicalRoot(adapter.root) === this.root
      && this.authority.unavailable === undefined;
  }

  assertCoordinated(fullInventory = true): void {
    // A live actor recheck may run synchronously inside its own mutation fence.
    // The held scope is never retained across a host call or an await.
    if (this.heldFence) {
      if (fullInventory) this.inventory(this.heldFence.sessions);
      return;
    }
    this.withFence(({ sessions }) => { if (fullInventory) this.inventory(sessions); });
  }

  private state(draft: AuthoritySnapshot): PlatformSessionState {
    if (!this.coordinated || !this.rootDigest) return deny("authority/unavailable");
    if (draft.sessions && draft.sessions.rootDigest !== this.rootDigest) return deny("authority/unavailable");
    return draft.sessions ??= newPlatformSessionState(this.rootDigest);
  }

  private readState(snapshot: AuthoritySnapshot): PlatformSessionState | undefined {
    if (snapshot.sessions && snapshot.sessions.rootDigest !== this.rootDigest) return deny("authority/unavailable");
    return snapshot.sessions;
  }

  private actorPolicy(actor: PlatformSessionActor, snapshot: AuthoritySnapshot): HostPolicySnapshot {
    if (this.authority.unavailable !== undefined) return deny("authority/unavailable");
    const policy = snapshot.policy;
    if (!parsePrincipal(actor.principal) || !actor.validate() || actor.principal.hostId !== snapshot.hostId
      || !policy || policy.hostStatus !== "enabled" || policy.hostApproval !== "approved"
      || (policy.mode === "exclusive" ? policy.exclusiveOwnerAccountId !== actor.principal.accountId : !activeMember(policy, actor.principal.accountId))) {
      return deny("permission/denied");
    }
    if (policy.mode === "shared" && !this.coordinated) return deny("authority/unavailable");
    return policy;
  }

  private visible(actor: PlatformSessionActor, sessionId: string, snapshot: AuthoritySnapshot): { access: PlatformSessionAccess; version: string } | null {
    const policy = this.actorPolicy(actor, snapshot);
    return this.visibleForAccount(actor.principal.accountId, sessionId, policy, snapshot);
  }

  private visibleForAccount(account: string, sessionId: string, policy: HostPolicySnapshot, snapshot: AuthoritySnapshot): { access: PlatformSessionAccess; version: string } | null {
    const state = this.readState(snapshot);
    const entry = catalogEntry(state, sessionId);
    const owner = entry?.acl.ownerAccountId;
    if (policy.mode === "exclusive") {
      if ((owner != null && owner !== account) || this.reserved(state, sessionId, false)) return null;
      return { access: { sessionId, ownerAccountId: account, sharedWith: [], accessRevision: entry?.acl.aclRevision ?? 1, canManageSharing: false },
        version: `e:${state?.modeSequence ?? 0}:${account}` };
    }
    if (!entry || !owner || !Object.hasOwn(entry.grants, account)) return null;
    return { access: accessOf(entry.acl, account, true), version: `s:${state?.modeSequence ?? 0}:${entry.grants[account]}` };
  }

  /** Use the same session visibility policy for accounts with vetted offline registrations. */
  pushAccess(policy: HostPolicySnapshot, sessionId: string, accountIds: readonly string[]): { aclRevision: number | null; accounts: Set<string> } | null {
    if (!isPlatformSessionId(sessionId) || this.authority.unavailable !== undefined) return null;
    const snapshot = this.authority.current;
    try {
      if (policy.mode === "exclusive") {
        const owner = policy.exclusiveOwnerAccountId;
        return owner && this.visibleForAccount(owner, sessionId, policy, snapshot)
          ? { aclRevision: null, accounts: new Set([owner]) } : null;
      }
      if (!this.coordinated) return null;
      const entry = catalogEntry(this.readState(snapshot), sessionId);
      if (!entry?.acl.ownerAccountId) return null;
      const accounts = new Set(accountIds.filter(account => activeMember(policy, account)
        && this.visibleForAccount(account, sessionId, policy, snapshot) !== null));
      return { aclRevision: entry.acl.aclRevision, accounts };
    } catch (error) { if (error instanceof PlatformSessionError) return null; throw error; }
  }

  view(actor: PlatformSessionActor, sessionId: string): PlatformSessionAccess | null {
    if (!isPlatformSessionId(sessionId) || this.authority.unavailable !== undefined) return null;
    try { return this.visible(actor, sessionId, this.authority.current)?.access ?? null; }
    catch (error) { if (error instanceof PlatformSessionError) return null; throw error; }
  }

  getAccess(actor: PlatformSessionActor, sessionId: string): PlatformSessionAccess {
    return this.view(actor, sessionId) ?? deny("resource/not-found");
  }

  versionFor(actor: PlatformSessionActor, sessionId: string): string | null {
    if (!isPlatformSessionId(sessionId) || this.authority.unavailable !== undefined) return null;
    try { return this.visible(actor, sessionId, this.authority.current)?.version ?? null; }
    catch (error) { if (error instanceof PlatformSessionError) return null; throw error; }
  }

  /** Only the host's confirmed deletion set can retire live grants. The replay ledger survives. */
  retireDeletedSessions(sessionIds: readonly string[]): void {
    if (!this.authority.isLoaded || !this.authority.current.sessions) return;
    const gone = new Set(sessionIds);
    const removed = this.readState(this.authority.current)?.catalog.filter(row => gone.has(row.acl.sessionId));
    if (!removed?.length) return;
    this.authority.mutate(draft => {
      const state = draft.sessions!;
      state.catalog = state.catalog.filter(row => !gone.has(row.acl.sessionId));
    });
    for (const entry of removed) for (const id of Object.keys(entry.grants)) {
      try { this.options.onRecipientRetired?.(entry.acl.sessionId, id); } catch { /* One closed recipient must not block the rest. */ }
    }
  }

  /** List fences track this account's effective visibility, avoiding unrelated retirement. */
  listRevision(actor: PlatformSessionActor): string {
    const snapshot = this.authority.current;
    const policy = this.actorPolicy(actor, snapshot);
    const state = this.readState(snapshot);
    const account = actor.principal.accountId;
    if (policy.mode === "exclusive") {
      const hidden = state?.quarantine.filter((row) => this.reserved(state, row.sessionId, false)).map((row) => row.sessionId).sort() ?? [];
      const ambiguous = state?.operations.some((row) => isCreation(row.action) && unsettled(row) && row.status !== "intent" && row.sessionId === null) ?? false;
      return digest([policy.mode, state?.modeSequence ?? 0, account, hidden, ambiguous]);
    }
    const visible = state?.catalog.filter((row) => Object.hasOwn(row.grants, account))
      .map((row) => [row.acl.sessionId, row.grants[account]] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) ?? [];
    return digest([policy.mode, state?.modeSequence ?? 0, account, visible]);
  }

  async setAccess(actor: PlatformSessionActor, input: SessionAccessSetArgs, onFence?: (check: () => boolean) => void): Promise<PlatformSessionAccess> {
    const args = parseSessionAccessSetArgs(input);
    if (!args) return deny("request/invalid");
    const owner = actor.principal.accountId;
    const targets = JSON.parse(new TextDecoder().decode(platformShareTargetBytes(args.sharedWith))) as string[];
    if (targets.includes(owner)) return deny("request/invalid");
    const requestDigest = digest(["session.access.set", args.sessionId, args.expectedRevision, targets]);
    const prepare = (snapshot: AuthoritySnapshot) => {
      const policy = this.actorPolicy(actor, snapshot);
      const visible = this.visible(actor, args.sessionId, snapshot);
      if (!visible) return deny("resource/not-found");
      if (!visible.access.canManageSharing || policy.mode !== "shared") return deny("permission/denied");
      const state = this.readState(snapshot);
      const replay = state?.shares.find((row) => row.operationId === args.operationId && row.actor.accountId === owner);
      if (replay && replay.requestDigest !== requestDigest) return deny("operation/conflict");
      if (state?.operations.some((row) => row.operationId === args.operationId && row.actor.accountId === owner)) return deny("operation/conflict");
      if (replay) return { replay, entry: undefined, version: visible.version };
      if (visible.access.accessRevision !== args.expectedRevision) return deny("revision/conflict");
      if (targets.some((id) => !activeMember(policy, id))) return deny("permission/denied");
      return { replay: undefined, entry: catalogEntry(state, args.sessionId), version: visible.version };
    };
    const publish = (acl: PlatformSessionCatalogEntry["acl"], version: string): PlatformSessionAccess => {
      onFence?.(() => {
        try {
          const { replay, version: currentVersion } = prepare(this.authority.current);
          return version === currentVersion && replay?.resultAcl.aclRevision === acl.aclRevision;
        } catch (error) {
          if (error instanceof PlatformSessionError) return false;
          throw error;
        }
      });
      return accessOf(acl, owner, true);
    };
    const initial = prepare(this.authority.current);
    if (initial.replay) return publish(initial.replay.resultAcl, initial.version);
    const ownerLease = actor.lease;
    const request = this.options.requestShareReceipt;
    if (!request || !ownerLease || !this.options.receiptVerification || ownerLease.payload.accountId !== owner
      || ownerLease.payload.leaseId !== actor.principal.leaseId || ownerLease.payload.hostId !== actor.principal.hostId) return deny("authority/unavailable");
    const raw = await request({ ownerLease, operationId: args.operationId, sessionId: args.sessionId,
      sharedWithAccountIds: targets, expectedAclRevision: args.expectedRevision });
    const current = prepare(this.authority.current);
    if (current.replay) return publish(current.replay.resultAcl, current.version);
    const verification = this.options.receiptVerification();
    if (!verification) return deny("authority/unavailable");
    const receipt = parsePlatformSigned(raw);
    if (receipt?.purpose !== "session-share-receipt") return deny("auth/invalid");
    let output: { acl: PlatformSessionCatalogEntry["acl"]; version: string } | undefined;
    let removed: string[] = [];
    this.authority.mutate((draft) => {
      const { replay, entry, version } = prepare(draft);
      if (replay) { output = { acl: replay.resultAcl, version }; return; }
      if (!entry) return deny("resource/not-found");
      const state = this.state(draft);
      const decision = decideSessionShareReceipt(receipt, {
        queryAuthorized: true, principal: actor.principal, currentAcl: entry.acl, existing: null, verification,
        consumedNonces: state.consumedShareNonces, sha256: sha256Hex,
        intent: { operationId: args.operationId, hostId: draft.hostId, sessionId: args.sessionId, ownerAccountId: owner,
          sharedWithAccountIds: targets, expectedAclRevision: args.expectedRevision, nonce: receipt.payload.nonce },
      });
      if (!decision.ok) return deny(decision.error);
      if (decision.value.kind !== "commit-share") return deny("operation/conflict");
      const { consumeNonce, nextAcl } = decision.value;
      removed = entry.acl.sharedWithAccountIds.filter((id) => !targets.includes(id));
      for (const id of removed) delete entry.grants[id];
      for (const id of targets) if (!Object.hasOwn(entry.grants, id)) entry.grants[id] = nextSequence(state);
      entry.acl = nextAcl;
      state.consumedShareNonces.push(consumeNonce);
      state.shares.push({ operationId: args.operationId, requestDigest, actor: structuredClone(actor.principal), receipt, resultAcl: nextAcl });
      this.audit(draft, "session.access.set", args.operationId, actor.principal, { sessionId: args.sessionId, accessRevision: nextAcl.aclRevision });
      output = { acl: nextAcl, version };
    });
    for (const id of removed) {
      try { this.options.onRecipientRetired?.(args.sessionId, id); } catch { /* Durable access checks remain authoritative. */ }
    }
    return output ? publish(output.acl, output.version) : deny("authority/unavailable");
  }

  private getOperation(snapshot: AuthoritySnapshot, actor: PlatformSessionActor, operationId: string): PlatformSessionOperationRecord | undefined {
    return this.readState(snapshot)?.operations.find((row) => row.operationId === operationId && row.actor.accountId === actor.principal.accountId);
  }

  private authorizeResult(actor: PlatformSessionActor, row: PlatformSessionOperationRecord, snapshot: AuthoritySnapshot): void {
    this.actorPolicy(actor, snapshot);
    if (isCreation(row.action)) {
      if (row.status === "committed" && (!row.sessionId || !this.visible(actor, row.sessionId, snapshot))) return deny("resource/not-found");
      if (row.status !== "committed" && row.sourceSessionId && !this.visible(actor, row.sourceSessionId, snapshot)) return deny("resource/not-found");
    } else if (!row.sessionId || !this.visible(actor, row.sessionId, snapshot)) return deny("resource/not-found");
  }

  operation(actor: PlatformSessionActor, operationId: string): PlatformBusinessOperationResult | null {
    if (!isPlatformBusinessOperationId(operationId)) return deny("request/invalid");
    const snapshot = this.authority.current;
    this.actorPolicy(actor, snapshot);
    const row = this.getOperation(snapshot, actor, operationId);
    if (!row) return null;
    this.authorizeResult(actor, row, snapshot);
    const result = resultOf(row);
    if (isCreation(row.action) && row.status !== "committed") {
      return { ...result, sessionId: null, requestId: null, messageId: null, sequence: null };
    }
    return result;
  }

  private begin<T>(actor: PlatformSessionActor, operationId: string, action: string, sessionId: string | null, input: T): PlatformBusinessOperationResult | null {
    if (!isPlatformBusinessOperationId(operationId) || !sessionActionId(action) || (sessionId !== null && !isPlatformSessionId(sessionId))) return deny("request/invalid");
    const pendingId = isPendingAnswerAction(action) && input && typeof input === "object" && "pendingId" in input ? input.pendingId : undefined;
    if (isPendingAnswerAction(action) && !isPlatformSessionId(pendingId)) return deny("request/invalid");
    const snapshot = this.authority.current;
    this.actorPolicy(actor, snapshot);
    const source = sessionId ? this.visible(actor, sessionId, snapshot) : null;
    if (sessionId && !source) return deny("resource/not-found");
    const requestDigest = digest([action, sessionId, input]);
    const existing = this.getOperation(snapshot, actor, operationId);
    if (existing) {
      this.authorizeResult(actor, existing, snapshot);
      if (existing.requestDigest !== requestDigest) return deny("operation/conflict");
      return this.operation(actor, operationId);
    }
    if (this.readState(snapshot)?.shares.some((row) => row.operationId === operationId && row.actor.accountId === actor.principal.accountId)) return deny("operation/conflict");
    const creation = isCreation(action);
    const reserve = (preexistingSessions?: Record<string, true>) => {
      const at = this.now();
      this.authority.mutate((draft) => {
        const state = this.state(draft);
        if (creation && state.operations.some((row) => isCreation(row.action) && unsettled(row))) return deny("authority/unavailable");
        const ownerAccountId = creation ? null : source?.access.ownerAccountId ?? null;
        state.operations.push({ operationId, action, actor: structuredClone(actor.principal), requestDigest, admittedPolicyRevision: draft.policyRevision,
          sourceSessionId: sessionId, sourceAccessVersion: source?.version ?? null, ownerAccountId,
          ...(preexistingSessions ? { preexistingSessions } : {}),
          ...(typeof pendingId === "string" ? { pendingId } : {}), at, updatedAt: at, status: "intent",
          sessionId: creation ? null : sessionId, requestId: null, messageId: null, sequence: null, error: null });
        this.audit(draft, "session.operation.intent", operationId, actor.principal, { action, sourceSessionId: sessionId, ownerAccountId });
      });
      this.authority.mutate((draft) => {
        const row = this.getOperation(draft, actor, operationId);
        if (!row || row.status !== "intent") return deny("operation/conflict");
        this.checkDispatch(actor, row, draft);
        row.status = "host_dispatched";
        row.updatedAt = this.now();
        if (action === "session.send") row.hostRequestId = platformSessionHostRequestId(row.actor, operationId);
        this.audit(draft, "session.operation.host_dispatched", operationId, row.actor, { action, ownerAccountId: row.ownerAccountId,
          ...(row.hostRequestId ? { hostRequestId: row.hostRequestId } : {}) });
      });
    };
    if (creation) this.withFence(({ sessions }) => {
      const inventory = this.inventory(sessions);
      if (sessionId && !inventory.has(sessionId)) return deny("resource/not-found");
      reserve(Object.fromEntries([...inventory.keys()].map((id) => [id, true as const])));
    });
    else reserve();
    return null;
  }

  private checkDispatch(actor: PlatformSessionActor, row: PlatformSessionOperationRecord, draft: AuthoritySnapshot): void {
    this.actorPolicy(actor, draft);
    if (row.sourceSessionId && this.visible(actor, row.sourceSessionId, draft)?.version !== row.sourceAccessVersion) return deny("permission/denied");
  }

  async create<Input, Result>(actor: PlatformSessionActor, args: { operationId: string; kind: "create" | "fork"; sourceSessionId?: string; input: Input },
    invoke: (input: Input) => Promise<Result> | Result, identify: (result: Result) => string | null = candidateOf,
    identifyError?: (error: unknown) => string | null): Promise<PlatformBusinessOperationResult> {
    if ((args.kind !== "create" && args.kind !== "fork") || (args.kind === "fork" ? !isPlatformSessionId(args.sourceSessionId) : args.sourceSessionId !== undefined)) return deny("request/invalid");
    const operationId = args.operationId;
    const action = args.kind === "create" ? "session.create" : "session.fork";
    const input = safeInput(args.input);
    try {
      const existing = this.begin(actor, operationId, action, args.sourceSessionId ?? null, input);
      if (existing) return existing;
    } catch (error) {
      if (error instanceof AuthorityCommitError || this.authority.unavailable !== undefined) return deny("authority/unavailable");
      throw error;
    }
    let candidate: string | null = null;
    let evidence: unknown;
    let returned = false;
    try {
      evidence = await invoke(input);
      candidate = identify(evidence as Result);
      returned = isPlatformSessionId(candidate);
    } catch (error) {
      candidate = identifyError?.(error) ?? null;
    }
    if (!isPlatformSessionId(candidate)) candidate = null;
    try {
      this.recordHost(actor, operationId, candidate, returned ? evidence : null, candidate !== null ? "host_recorded" : "unknown");
      if (!returned) return this.operation(actor, operationId) ?? deny("authority/unavailable");
      return this.reconcileCreation(actor, operationId);
    } catch (error) {
      if (error instanceof AuthorityCommitError || this.authority.unavailable !== undefined
        || (error instanceof PlatformSessionError && error.code === "authority/unavailable")) {
        // The host attempt may already have changed state. Tell the caller which
        // durable intent to query after authority recovery, without exposing a candidate.
        throw new PlatformSessionError("authority/unavailable", operationId);
      }
      throw error;
    }
  }

  /** Resolve the ORIGINAL operation only from the fixture's operation-bound durable host record. */
  reconcileCreation(actor: PlatformSessionActor, operationId: string): PlatformBusinessOperationResult {
    if (!isPlatformBusinessOperationId(operationId)) return deny("request/invalid");
    const snapshot = this.authority.current;
    this.actorPolicy(actor, snapshot);
    const row = this.getOperation(snapshot, actor, operationId);
    if (!row || !isCreation(row.action)) return deny("resource/not-found");
    this.authorizeResult(actor, row, snapshot);
    if (row.status === "committed" || row.status === "failed") return this.operation(actor, operationId) ?? deny("authority/unavailable");
    if (row.status === "intent") {
      // The pre-dispatch commit is proof this caller did not invoke the host.
      this.recordHost(actor, operationId, null, null, "failed");
      return this.operation(actor, operationId) ?? deny("authority/unavailable");
    }
    const resolved = this.withFence((scope) => {
      const inventory = this.inventory(scope.sessions);
      const evidence = scope.creationEvidence(structuredClone(row), row.sessionId);
      if (!evidence || evidence.kind !== "host-record" || evidence.completed !== true || evidence.operationId !== row.operationId
        || evidence.hostId !== row.actor.hostId || evidence.creatorAccountId !== row.actor.accountId || evidence.requestDigest !== row.requestDigest
        || evidence.sourceSessionId !== row.sourceSessionId || (evidence.provenance !== "new" && evidence.provenance !== "safe-empty-reuse")
        || (row.sessionId !== null && evidence.sessionId !== row.sessionId) || !inventory.has(evidence.sessionId) || evidence.sessionId === row.sourceSessionId
        || (row.preexistingSessions && Object.hasOwn(row.preexistingSessions, evidence.sessionId) && evidence.provenance !== "safe-empty-reuse")) return false;
      const state = this.readState(this.authority.current);
      if (catalogEntry(state, evidence.sessionId) || state?.quarantine.some((candidate) => candidate.sessionId === evidence.sessionId && candidate.operationId !== row.operationId)) return false;
      this.authority.mutate((draft) => {
        const ledgerRow = this.getOperation(draft, actor, operationId);
        if (!ledgerRow || !unsettled(ledgerRow) || ledgerRow.requestDigest !== row.requestDigest) return deny("operation/conflict");
        this.checkDispatch(actor, ledgerRow, draft);
        const catalog = this.state(draft);
        if (catalogEntry(catalog, evidence.sessionId)) return deny("operation/conflict");
        catalog.catalog.push(newCatalogEntry(catalog, draft.hostId, inventory.get(evidence.sessionId)!, actor.principal.accountId));
        catalog.quarantine = catalog.quarantine.filter((candidate) => candidate.operationId !== operationId || candidate.sessionId !== evidence.sessionId);
        Object.assign(ledgerRow, readEvidence(evidence), { sessionId: evidence.sessionId, status: "committed", updatedAt: this.now(), error: null,
          ownerAccountId: ledgerRow.actor.accountId });
        delete ledgerRow.preexistingSessions;
        this.audit(draft, "session.operation.committed", operationId, ledgerRow.actor,
          { action: row.action, sessionId: evidence.sessionId, ownerAccountId: ledgerRow.ownerAccountId, evidence: evidence.provenance });
      });
      return true;
    });
    if (!resolved && row.status !== "unknown") this.recordHost(actor, operationId, row.sessionId, row, "unknown");
    return this.operation(actor, operationId) ?? deny("authority/unavailable");
  }

  async run<Input, Result>(actor: PlatformSessionActor, args: { operationId: string; action: string; sessionId: string; input: Input },
    invoke: (input: Input) => Promise<Result> | Result,
    settlement?: { error?: (error: unknown) => string | null; result?: (result: Result) => "committed" | "unknown" },
  ): Promise<PlatformBusinessOperationResult> {
    const { operationId, action, sessionId } = args;
    if (isCreation(action) || action === "session.access.set" || !isPlatformSessionId(sessionId)) return deny("request/invalid");
    const input = safeInput(args.input);
    try {
      const existing = this.begin(actor, operationId, action, sessionId, input);
      if (existing) return existing;
    } catch (error) {
      if (error instanceof AuthorityCommitError || this.authority.unavailable !== undefined) return deny("authority/unavailable");
      throw error;
    }
    const settle = (result: unknown, status: PlatformBusinessOperationResult["status"], terminalError?: string | null) => {
      try {
        this.recordHost(actor, operationId, sessionId, result, status, terminalError);
        return this.operation(actor, operationId) ?? deny("authority/unavailable");
      } catch (error) {
        if (error instanceof AuthorityCommitError || this.authority.unavailable !== undefined
          || (error instanceof PlatformSessionError && error.code === "authority/unavailable")) {
          throw new PlatformSessionError("authority/unavailable", operationId);
        }
        throw error;
      }
    };
    let result: Result;
    try { result = await invoke(input); }
    catch (error) {
      const code = settlement?.error?.(error);
      const terminalError = code && sessionMetadataId(code.replace("/", ":")) ? code : null;
      return settle(error, terminalError ? "failed" : "unknown", terminalError);
    }
    return settle(result, settlement?.result?.(result) ?? "committed");
  }

  /** Promote the original pending answer from exact, settled host evidence. */
  reconcileBusiness(actor: PlatformSessionActor, operationId: string, lookup: (original: {
    deviceId: string; bindingId: string; pendingId: string; kind: "approval" | "question"; operationId: string;
    matchesPayload(payload: unknown): boolean;
  }) => { submitted: true; settleState: "settled" } | undefined): PlatformBusinessOperationResult | null {
    const result = this.operation(actor, operationId);
    if (result?.status !== "unknown") return result;
    const snapshot = this.authority.current;
    const row = this.getOperation(snapshot, actor, operationId);
    if (!row?.pendingId || !isPendingAnswerAction(row.action) || !row.sessionId
      || (row.status !== "unknown" && row.status !== "host_dispatched")) return result;
    this.authorizeResult(actor, row, snapshot);
    this.checkDispatch(actor, row, snapshot);
    const { pendingId, action, requestDigest, sessionId } = row;
    let matched = false;
    const evidence = lookup({ deviceId: row.actor.deviceId, bindingId: row.actor.bindingId, pendingId, operationId,
      kind: action === "approval/respond" ? "approval" : "question",
      matchesPayload: (payload) => {
        try { matched = digest([action, sessionId, { pendingId, payload }]) === requestDigest; }
        catch { matched = false; }
        return matched;
      },
    });
    if (!matched || evidence?.submitted !== true || evidence.settleState !== "settled") return result;
    this.authority.mutate((draft) => {
      const original = this.getOperation(draft, actor, operationId);
      if (!original || (original.status !== "unknown" && original.status !== "host_dispatched")
        || original.requestDigest !== requestDigest) return deny("operation/conflict");
      this.checkDispatch(actor, original, draft);
      original.status = "committed";
      original.updatedAt = this.now();
      original.error = null;
      this.audit(draft, "session.operation.committed", operationId, original.actor, { action, sessionId,
        ownerAccountId: original.ownerAccountId, evidence: "settled-pending" });
    });
    return this.operation(actor, operationId);
  }

  private recordHost(actor: PlatformSessionActor, operationId: string, sessionId: string | null, result: unknown,
    status: PlatformBusinessOperationResult["status"], terminalError: string | null = null): void {
    this.authority.mutate((draft) => {
      const row = this.getOperation(draft, actor, operationId);
      if (!row || !unsettled(row)) return deny("operation/conflict");
      const state = this.state(draft);
      if (status === "committed") {
        try { this.checkDispatch(actor, row, draft); } catch (error) {
          if (!(error instanceof PlatformSessionError)) throw error;
          status = "unknown";
        }
      }
      Object.assign(row, readEvidence(result), { sessionId, status, updatedAt: this.now(), error: status === "failed" ? terminalError ?? "authority/unavailable" : null });
      if (isCreation(row.action)) {
        if (!unsettled(row)) delete row.preexistingSessions;
        else if (sessionId && this.reserved(state, sessionId, false)
          && !state.quarantine.some((candidate) => candidate.operationId === operationId && candidate.sessionId === sessionId)) {
          state.quarantine.push({ operationId, sessionId });
        }
      }
      this.audit(draft, `session.operation.${status}`, operationId, row.actor, { action: row.action, sessionId,
        ownerAccountId: row.ownerAccountId, ...(row.hostRequestId ? { hostRequestId: row.hostRequestId } : {}),
        ...(row.requestId ? { requestId: row.requestId } : {}) });
    });
  }

  withInitialShared<T>(proposal: HostPolicySnapshot, operationId: string, commit: (update: (draft: AuthoritySnapshot) => void) => T): T {
    return this.withFence((scope) => {
      const inventory = this.inventory(scope.sessions);
      return commit((draft) => {
        if (draft.policy || proposal.mode !== "shared" || proposal.hostId !== draft.hostId
          || proposal.policyRevision <= draft.policyRevision || proposal.fixedOwnerDomainId) return deny("revision/conflict");
        this.state(draft);
        this.audit(draft, "session.mode.initial", operationId, undefined, { policyRevision: proposal.policyRevision,
          mode: proposal.mode, watermark: scope.watermark, sessionCount: inventory.size });
      });
    });
  }

  withConversion<T>(proposal: HostPolicySnapshot, operationId: string, commit: (update: (draft: AuthoritySnapshot) => void) => T): T {
    return this.withFence((scope) => {
      const inventory = this.inventory(scope.sessions);
      return commit((draft) => {
        const prior = draft.policy;
        if (!prior || prior.fixedOwnerDomainId || proposal.fixedOwnerDomainId || proposal.hostId !== draft.hostId
          || prior.hostStatus !== "enabled" || prior.hostApproval !== "approved" || proposal.hostStatus !== "enabled" || proposal.hostApproval !== "approved"
          || proposal.policyRevision <= draft.policyRevision) return deny("instance/mode-blocked");
        const state = this.state(draft);
        if (state.quarantine.length || state.operations.some(unsettled)) return deny("instance/mode-blocked");
        if (state.catalog.some((row) => !inventory.has(row.acl.sessionId))) return deny("instance/mode-blocked");
        if (prior.mode === "exclusive" && proposal.mode === "shared") {
          const owner = prior.exclusiveOwnerAccountId;
          if (!owner) return deny("instance/mode-blocked");
          for (const session of inventory.values()) {
            const row = catalogEntry(state, session.sessionId);
            if (row) {
              if ((row.acl.ownerAccountId !== null && row.acl.ownerAccountId !== owner) || row.acl.sharedWithAccountIds.length) return deny("instance/mode-blocked");
              if (row.acl.ownerAccountId === null) this.assign(state, row, owner);
            } else state.catalog.push(newCatalogEntry(state, draft.hostId, session, owner));
          }
        } else if (proposal.mode === "exclusive") {
          const owner = proposal.exclusiveOwnerAccountId;
          if (!owner || !activeMember(proposal, owner)) return deny("instance/mode-blocked");
          if (prior.mode === "exclusive" && prior.exclusiveOwnerAccountId !== owner) return deny("instance/mode-blocked");
          if (prior.mode === "shared") {
            if (proposal.members.some((member) => member.accountId !== owner && member.status === "enabled")
              || proposal.phoneGrants.some((grant) => grant.accountId !== owner && grant.status === "enabled")
              || [...inventory.keys()].some((sessionId) => {
                const row = catalogEntry(state, sessionId);
                return row?.acl.ownerAccountId !== owner || row.acl.sharedWithAccountIds.length !== 0;
              })) return deny("instance/mode-blocked");
          }
        } else if (prior.mode !== proposal.mode) return deny("instance/mode-blocked");
        if (prior.mode !== proposal.mode) state.modeSequence = nextSequence(state);
        this.audit(draft, "session.mode.apply", operationId, undefined, { policyRevision: proposal.policyRevision, mode: proposal.mode,
          watermark: scope.watermark, sessionCount: inventory.size });
      });
    });
  }

  withOwnerAssignment<T>(input: { operationId: string; sessionId: string; ownerAccountId: string; expectedAclRevision: number; baseAppliedRevision: number; requestedBy: string },
    commit: (update: (draft: AuthoritySnapshot) => void) => T): T {
    return this.withFence((scope) => {
      const inventory = this.inventory(scope.sessions);
      return commit((draft) => {
        if (draft.policy?.mode !== "shared" || draft.policyRevision !== input.baseAppliedRevision) return deny("revision/conflict");
        if (!activeMember(draft.policy, input.ownerAccountId)) return deny("permission/denied");
        const state = this.state(draft);
        if (!inventory.has(input.sessionId) || this.reserved(state, input.sessionId)) return deny("revision/conflict");
        const row = catalogEntry(state, input.sessionId);
        if (!row || row.acl.ownerAccountId !== null || row.acl.aclRevision !== input.expectedAclRevision) return deny("revision/conflict");
        this.assign(state, row, input.ownerAccountId);
        this.audit(draft, "session.owner.assign", input.operationId, undefined,
          { sessionId: input.sessionId, ownerAccountId: input.ownerAccountId, requestedBy: input.requestedBy, accessRevision: row.acl.aclRevision });
      });
    });
  }

  reportUnassigned(): PlatformSessionCatalogReport {
    return this.withFence((scope) => {
      const inventory = this.inventory(scope.sessions);
      const snapshot = this.authority.current;
      if (snapshot.policy?.mode !== "shared") return deny("instance/mode-blocked");
      const state = this.readState(snapshot);
      const discovered = [...inventory.values()].filter((row) => !catalogEntry(state, row.sessionId) && !this.reserved(state, row.sessionId));
      if (discovered.length) this.authority.mutate((draft) => {
        const catalog = this.state(draft);
        for (const row of discovered) catalog.catalog.push(newCatalogEntry(catalog, draft.hostId, row, null));
      });
      const catalog = this.readState(this.authority.current);
      const sessions: PlatformSessionCatalogReport["sessions"] = [];
      for (const row of inventory.values()) {
        const entry = catalogEntry(catalog, row.sessionId);
        const metadata = { sessionId: row.sessionId, workspaceId: row.workspaceId ?? null, createdAt: row.createdAt ?? null };
        if (this.reserved(catalog, row.sessionId)) sessions.push({ ...metadata, status: "unknown", aclRevision: null });
        else if (entry?.acl.ownerAccountId === null) sessions.push({ ...metadata, status: "unassigned", aclRevision: entry.acl.aclRevision });
        if (sessions.length === 100) break;
      }
      return { policyRevision: snapshot.policyRevision, sessions };
    });
  }

  private assign(state: PlatformSessionState, row: PlatformSessionCatalogEntry, accountId: string): void {
    if (!Number.isSafeInteger(row.acl.aclRevision + 1)) return deny("authority/unavailable");
    row.grants[accountId] = nextSequence(state);
    row.acl.ownerAccountId = accountId;
    row.acl.aclRevision++;
  }

  private reserved(state: PlatformSessionState | undefined, sessionId: string, forAssignment = true): boolean {
    if (!state || catalogEntry(state, sessionId)?.acl.ownerAccountId) return false;
    return state.operations.some((row) => {
      if (!isCreation(row.action) || !unsettled(row) || row.status === "intent" || row.sourceSessionId === sessionId) return false;
      const existed = row.preexistingSessions && Object.hasOwn(row.preexistingSessions, sessionId);
      return row.sessionId === null ? !existed : row.sessionId === sessionId && (forAssignment || !existed);
    });
  }

  private withFence<T>(inspect: (scope: PlatformSessionFence) => T): T {
    const adapter = this.options.adapter;
    if (!this.coordinated || !adapter || this.fenceActive) return deny("authority/unavailable");
    this.readState(this.authority.current);
    this.fenceActive = true;
    let lease: ReturnType<PlatformSessionTestAdapter["acquireCreationFence"]> | undefined;
    try {
      // No mutation callback crosses into adapter code. An acquisition must return
      // its lease before any authority change, with all writers still held.
      let acquired: ReturnType<PlatformSessionTestAdapter["acquireCreationFence"]>;
      try { acquired = adapter.acquireCreationFence(); }
      catch { return deny("authority/unavailable"); }
      if (acquired instanceof Promise) void acquired.catch(() => {});
      if (!acquired || typeof acquired !== "object" || "then" in acquired || typeof acquired.release !== "function") return deny("authority/unavailable");
      lease = acquired;
      const scope = lease.scope;
      if (!scope || canonicalRoot(scope.root) !== this.root || scope.completeInventory !== true
        || scope.allWritersFenced !== true || !sessionMetadataId(scope.watermark) || !Array.isArray(scope.sessions)
        || typeof scope.creationEvidence !== "function") return deny("authority/unavailable");
      this.heldFence = scope;
      return inspect(scope);
    } finally {
      this.heldFence = undefined;
      try { lease?.release(); }
      finally { this.fenceActive = false; }
    }
  }

  private inventory(rows: readonly PlatformSessionInventoryEntry[]): Map<string, PlatformSessionInventoryEntry> {
    const inventory = new Map<string, PlatformSessionInventoryEntry>();
    for (const row of rows) {
      if (!row || !isPlatformSessionId(row.sessionId) || inventory.has(row.sessionId)
        || (row.workspaceId != null && !sessionMetadataId(row.workspaceId))
        || (row.createdAt != null && (!Number.isSafeInteger(row.createdAt) || row.createdAt < 0))) return deny("authority/unavailable");
      inventory.set(row.sessionId, { sessionId: row.sessionId, workspaceId: row.workspaceId ?? null, createdAt: row.createdAt ?? null });
    }
    return inventory;
  }

  private audit(draft: AuthoritySnapshot, event: string, operationId: string, actor: Principal | undefined, detail: Record<string, unknown>): void {
    draft.audit.push({ at: this.now(), event, operationId, detail: { hostId: draft.hostId, ...detail,
      ...(actor ? { actorAccountId: actor.accountId, registrationId: actor.registrationId, bindingId: actor.bindingId } : {}) } });
  }
}

function accessOf(acl: PlatformSessionCatalogEntry["acl"], accountId: string, shared: boolean): PlatformSessionAccess {
  if (acl.ownerAccountId === null) return deny("resource/not-found");
  return { sessionId: acl.sessionId, ownerAccountId: acl.ownerAccountId, sharedWith: [...acl.sharedWithAccountIds],
    accessRevision: acl.aclRevision, canManageSharing: shared && acl.ownerAccountId === accountId };
}
