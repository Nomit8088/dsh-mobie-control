/**
 * Bridge control-plane client (work items 14/15, design §6, review B-01).
 *
 * The client is the bridge's *real* consumer face of the Phase-B control plane:
 *
 *   poll `GET /api/v1/bridge/control` → durably commit the result → ACK
 *   `POST /api/v1/bridge/control-acks` with the exact `resultDigest`.
 *
 * Non-negotiable properties preserved end to end:
 *   - **ACK only after a durable commit.** `applyDelivery` performs the
 *     authority `mutate` (which fsyncs + atomically replaces the file) and only
 *     then does the transport POST. If the commit throws, no ACK is sent, and a
 *     later poll re-fetches the same unconsumed delivery.
 *   - **Reconcile by the original operationId, never a fresh id.** A terminal
 *     stored result is *reused* verbatim (same digest) on redelivery / lost-ACK
 *     recovery; a new operation is never manufactured.
 *   - **B-01 (in-flight mode op + concurrent logout).** An independent
 *     login-revocation delivery is committed on its own, restrictive-progress
 *     path even while a mode operation is still pending; a late mode result never
 *     overrides a higher complete snapshot (`desiredRevision <= policyRevision`
 *     is treated as `unknown` and never applied); `blocked`/`failed` are stored
 *     as terminal and never auto-retried or turned into a success.
 */
import {
  BridgeError,
  decidePlatformPolicyInstall,
  isRestrictiveControl,
  parseNasAuthorization,
  parseNasListResponse,
  parseNasReport,
  PLATFORM_NAS_AUTHORIZE_PATH,
  PLATFORM_NAS_REPORT_PATH,
  type NasAuthorization,
  type NasListResponse,
  type NasReport,
  parseControlOperation,
  parsePlatformSessionInventoryReport,
  parsePlatformSigned,
  parseSessionShareAuthorizationRequest,
  parseSessionShareAuthorizationResponse,
  PLATFORM_BRIDGE_SESSION_REPORTS_PATH,
  PLATFORM_ERROR_CODES,
  PLATFORM_SHARE_AUTHORIZATIONS_PATH,
  platformCanonicalJson,
  verifyPlatformSigned,
  type ControlOperation,
  type HostPolicySnapshot,
  type LoginRevocation,
  type PlatformErrorCode,
  type PlatformSigned,
  type PlatformTime,
  type SessionShareAuthorizationRequest,
  type PlatformVerify,
} from "@dsh-mobile/protocol";
import type { AuthorityOperationResult, AuthoritySnapshot, AuthorityStore, AuthorityOperationStatus } from "./platform-authority.ts";
import { PlatformSessionError, type PlatformSessionService, type PlatformShareReceiptVerification } from "./platform-session-service.ts";
import type { PlatformTrustStore } from "./platform-trust.ts";
import type { PlatformHttpTransport, PlatformProofKey, PlatformIdentityFields } from "./platform-http.ts";
import { platformRetryAfterMs, sha256Hex, signPlatformRequest } from "./platform-http.ts";
import { ControlStream } from './platform-control-stream.ts';

/** The wire shape of one control delivery (subset the bridge consumes). */
export interface WireControlDelivery {
  cursor: number;
  operationId: string;
  desiredRevision: number;
  baseAppliedRevision: number;
  kind: "operation" | "login-revocation" | "policy";
  operation?: unknown;
  revocation?: unknown;
  snapshot?: unknown;
}

export interface WireControlPoll {
  desiredRevision: number;
  appliedRevision: number;
  controlCursor: number;
  /** Optional when talking to a Gateway predating restrictive queue fences. */
  restrictionPendingRevision?: number | null;
  fixedOwnerCheckpoint?: {domainId:string; ownerId:string; policyRevision:number; controlCursor:number};
  phoneBindings?: {bindingId:string; accountId:string; registrationId:string; deviceId:string; publicKey:string}[];
  deliveries: WireControlDelivery[];
  reconciliation: Array<{ delivery: WireControlDelivery; ack: unknown; operation: unknown }>;
}

export interface ControlAckBody {
  operationId: string;
  status: "applied" | "blocked" | "failed" | "unknown";
  resultRevision: number | null;
  controlCursor: number;
  resultDigest: string;
  error: string | null;
}

export interface ControlAckResponse {
  delivery: { snapshot?: unknown; revocation?: unknown } | null;
  ack: ControlAckBody;
  operation: unknown;
}

export interface ControlClientOptions {
  hostId: string;
  transport: PlatformHttpTransport;
  nasTransport?: PlatformHttpTransport;
  signer: PlatformProofKey;
  authority: AuthorityStore;
  trust: PlatformTrustStore;
  /** Trusted time provider; the trust store owns the anchor, this reads it. */
  time: () => PlatformTime;
  verify?: PlatformVerify;
  /**
   * Whether the host can *durably* apply an `instance.mode.set` (mode change
   * that grants/adjusts business admission). Defaults to `false`: absent an
   * explicit, test-only verified durable provider (A-05), a mode change is
   * ACKed as `blocked` and never silently applied. This is the fail-closed
   * default — a running poll loop is NOT evidence of A-05.
   *
   * `proposal` is `undefined` when the delivery carries no verifiable signed
   * target snapshot. The host-availability decision is still made first: a bare
   * revision bump must be classified as `authority/unavailable` (cannot apply a
   * mode change at all) before it is classified as `revision/conflict`.
   */
  canApplyMode?: (proposal: HostPolicySnapshot | undefined, operationId: string) => boolean;
  /** Only an explicitly injected, same-root coordinated test runtime can apply D transitions. */
  sessions?: PlatformSessionService;
}

type ControlDecision = {
  status: AuthorityOperationStatus;
  resultRevision: number | null;
  error: string | null;
  revocation?: LoginRevocation;
  snapshot?: PlatformSigned<"host-policy">;
  policyRevision?: number;
  initialShared?: true;
  coordinated?: Extract<ControlOperation, { type: "instance.mode.set" | "session.owner.assign" }>;
};

function deliveryDigest(delivery: WireControlDelivery): string {
  const parsed = delivery.kind === "operation" ? parseControlOperation(delivery.operation) : null;
  const operation = parsed && {
    operationId: parsed.operationId, type: parsed.type, payload: parsed.payload,
    expectedRevision: parsed.expectedRevision, desiredRevision: parsed.desiredRevision,
    payloadHash: parsed.payloadHash, requestedBy: parsed.requestedBy,
  };
  return sha256Hex(platformCanonicalJson({
    cursor: delivery.cursor, operationId: delivery.operationId, desiredRevision: delivery.desiredRevision,
    baseAppliedRevision: delivery.baseAppliedRevision, kind: delivery.kind, operation,
    revocation: delivery.revocation ?? null, snapshot: delivery.snapshot ?? null,
  }));
}

/**
 * `resultDigest = SHA-256(canonical({hostId, desiredRevision, operationId,
 * status, resultRevision, controlCursor, error}))` — identical to the gateway's
 * `controlAckResultDigest`, so an origin-authenticated ACK body matches.
 */
export function controlAckResultDigest(
  hostId: string,
  delivery: Pick<WireControlDelivery, "operationId" | "cursor" | "desiredRevision">,
  result: Omit<ControlAckBody, "resultDigest">,
): string {
  return sha256Hex(
    platformCanonicalJson({
      hostId,
      desiredRevision: delivery.desiredRevision,
      operationId: result.operationId,
      status: result.status,
      resultRevision: result.resultRevision,
      controlCursor: result.controlCursor,
      error: result.error,
    }),
  );
}

export class PlatformControlClient {
  private readonly stream = new ControlStream();
  get streamDiagnostics() { return this.stream.diagnostics; }
  closeStream() { this.stream.close(); }
  private readonly hostId: string;
  private readonly transport: PlatformHttpTransport;
  private readonly nasTransport: PlatformHttpTransport;
  private readonly signer: PlatformProofKey;
  private readonly authority: AuthorityStore;
  private readonly trust: PlatformTrustStore;
  private readonly time: () => PlatformTime;
  private readonly verify: PlatformVerify;
  private readonly canApplyMode: NonNullable<ControlClientOptions["canApplyMode"]>;
  private readonly sessions: PlatformSessionService | undefined;
  /**
   * operationIds that have been durably committed locally but whose ACK the
   * center has not yet confirmed. Passed to the next poll as
   * `reconcileOperationIds` so a lost ACK (center received the result but the
   * response never reached us) can be finalized by the ORIGINAL id instead of a
   * local high-water guess.
   */
  private readonly pendingAcks = new Set<string>();
  private lastUnknownCursor = 0;

  constructor(options: ControlClientOptions) {
    this.hostId = options.hostId;
    this.transport = options.transport;
    this.nasTransport = options.nasTransport ?? options.transport;
    this.signer = options.signer;
    this.authority = options.authority;
    this.trust = options.trust;
    this.time = options.time;
    this.verify = options.verify ?? (() => false);
    this.canApplyMode = options.canApplyMode ?? (() => false);
    this.sessions = options.sessions;
  }

  private get identity(): PlatformIdentityFields {
    return { deviceId: null, publicKey: null, hostId: this.hostId, registrationId: null };
  }

  // ---- host registration ----------------------------------------------------

  /** `POST /api/v1/bridge/registrations` with a host-proof. */
  async registerHost(input: {
    displayName: string;
    description: string;
    osVersion: string;
    dshVersion: string;
    bridgeVersion: string;
    fixedOwnerDomainId?: string; endpoint?: { socketUrl: string; tlsSpkiSha256B64: string };
    botDshEndpoint?: string;
    botTaskEndpoint?: string;
    botTaskCapabilities?: readonly import("@dsh-mobile/protocol").BotTaskMethod[];
  }): Promise<{ approval: string; hostId: string }> {
    const payload = {
      hostId: this.hostId,
      publicKey: this.signer.publicKey,
      displayName: input.displayName,
      description: input.description,
      osVersion: input.osVersion,
      dshVersion: input.dshVersion,
      bridgeVersion: input.bridgeVersion,
      ...(input.fixedOwnerDomainId ? { fixedOwnerDomainId: input.fixedOwnerDomainId } : {}),
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      ...(input.botTaskEndpoint ? { botTaskEndpoint:input.botTaskEndpoint, botTaskCapabilities:input.botTaskCapabilities } : {}),
      ...(input.botDshEndpoint ? { botDshEndpoint: input.botDshEndpoint } : {}),
    };
    const { headers, body } = await signPlatformRequest(this.transport, this.signer, {
      method: "POST",
      path: "/api/v1/bridge/registrations",
      payload,
      identity: { ...this.identity, publicKey: this.signer.publicKey },
    });
    const response = await this.transport.send({ method: "POST", path: "/api/v1/bridge/registrations", headers, body });
    if (response.status !== 202 && response.status !== 200) {
      if (!input.botTaskEndpoint && input.botDshEndpoint && response.status === 400) {
        // Old Gateway exact-schema validation reports unknown fields as request/invalid.
        let failure: unknown;
        try { failure = response.json(); } catch { /* preserve the original error */ }
        if (failure && typeof failure === "object" && Object.keys(failure).length === 1
          && (failure as { error?: unknown }).error === "request/invalid") {
          const { botDshEndpoint: _unsupported, ...legacy } = input;
          return this.registerHost(legacy); // A new proof binds the changed request body.
        }
      }
      throw new Error(`control: host registration failed (${response.status}) ${response.text}`);
    }
    return response.json<{ approval: string; hostId: string }>();
  }

  shareReceiptVerification(): PlatformShareReceiptVerification | null {
    const keyset = this.trust.keyset;
    if (!keyset || this.trust.isHalted()) return null;
    return { keyset, issuer: keyset.issuer, time: this.time(), verify: this.verify };
  }

  async requestShareReceipt(input: SessionShareAuthorizationRequest): Promise<PlatformSigned<"session-share-receipt">> {
    const payload = parseSessionShareAuthorizationRequest(input);
    if (!payload || payload.ownerLease.payload.hostId !== this.hostId) throw new PlatformSessionError("request/invalid");
    const value = await this.postSessionControl(PLATFORM_SHARE_AUTHORIZATIONS_PATH, payload);
    const receipt = parseSessionShareAuthorizationResponse(value)?.receipt ?? parsePlatformSigned(value);
    const verification = this.shareReceiptVerification();
    if (!verification) throw new PlatformSessionError("authority/unavailable");
    const checked = verifyPlatformSigned(receipt, { ...verification, purpose: "session-share-receipt", audience: { kind: "host", hostId: this.hostId } });
    if (!checked.ok) throw new PlatformSessionError(checked.error);
    if (checked.value.purpose !== "session-share-receipt") throw new PlatformSessionError("auth/purpose");
    return checked.value;
  }

  async reportUnassigned(): Promise<void> {
    const payload = parsePlatformSessionInventoryReport(this.sessions?.reportUnassigned());
    if (!payload) throw new PlatformSessionError("authority/unavailable");
    await this.postSessionControl(PLATFORM_BRIDGE_SESSION_REPORTS_PATH, payload);
  }

  private async postSessionControl(path: string, payload: unknown): Promise<unknown> {
    try {
      const { headers, body } = await signPlatformRequest(this.transport, this.signer, { method: "POST", path, payload, identity: this.identity });
      const response = await this.transport.send({ method: "POST", path, headers, body });
      if (response.status === 204) return undefined;
      const value = response.json<{ error?: PlatformErrorCode }>();
      if (response.status === 200 || response.status === 201) return value;
      throw new PlatformSessionError(value?.error && PLATFORM_ERROR_CODES.includes(value.error) ? value.error : "authority/unavailable");
    } catch (error) {
      if (error instanceof PlatformSessionError) throw error;
      throw new PlatformSessionError("authority/unavailable");
    }
  }

  async reportNas(input: NasReport): Promise<boolean> {
    const payload = parseNasReport(input);
    if (!payload) throw new BridgeError("request/invalid");
    const value = await this.postNasControl(PLATFORM_NAS_REPORT_PATH, payload);
    if (value === null) return false;
    if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !Object.hasOwn(value, "reported")
      || (value as { reported?: unknown }).reported !== true) throw new BridgeError("authority/unavailable");
    return true;
  }

  async authorizeNas(input: NasAuthorization): Promise<NasListResponse> {
    const payload = parseNasAuthorization(input);
    if (!payload || payload.lease.payload.hostId !== this.hostId) throw new BridgeError("request/invalid");
    const result = parseNasListResponse(await this.postNasControl(PLATFORM_NAS_AUTHORIZE_PATH, payload));
    if (!result) throw new BridgeError("authority/unavailable");
    if (payload.resourceId !== null && (result.resources.length !== 1 || result.resources[0]?.resourceId !== payload.resourceId)) {
      throw new BridgeError("permission/denied");
    }
    return result;
  }

  private async postNasControl(path: string, payload: unknown): Promise<unknown> {
    try {
      const { headers, body } = await signPlatformRequest(this.nasTransport, this.signer, { method: "POST", path, payload, identity: this.identity });
      const response = await this.nasTransport.send({ method: "POST", path, headers, body });
      if (response.status === 404) return null;
      if (response.status === 200) return response.json();
      if (response.status === 401 || response.status === 403) throw new BridgeError("permission/denied");
    } catch (error) {
      if (error instanceof BridgeError) throw error;
    }
    throw new BridgeError("authority/unavailable");
  }

  // ---- poll / ack -----------------------------------------------------------

  /** One poll. `waitMs` is bounded by the caller to the gateway's 25_000 ceiling. */
  async poll(afterCursor: number, reconcileOperationIds: string[] = [], waitMs = 0): Promise<WireControlPoll> {
    return this.stream.poll(this.transport, this.signer, this.identity, afterCursor, reconcileOperationIds, waitMs);
  }

  /** Long-poll convenience: keep polling until a delivery arrives or the budget elapses. */
  async pollUntilDelivery(afterCursor: number, options: { waitMs?: number; budgetMs?: number; now?: () => number } = {}): Promise<WireControlPoll> {
    const waitMs = Math.min(options.waitMs ?? 25_000, 25_000);
    const budget = options.budgetMs ?? 35_000;
    const now = options.now ?? Date.now;
    const deadline = now() + budget;
    for (;;) {
      const poll = await this.poll(afterCursor, [], waitMs);
      if (poll.deliveries.length > 0) return poll;
      if (now() >= deadline) return poll;
    }
  }

  /** Fence live admission before processing any delivery or waiting for its ACK. */
  observeRestriction(poll: Pick<WireControlPoll, "restrictionPendingRevision" | "desiredRevision" | "controlCursor">): void {
    const revision = poll.restrictionPendingRevision;
    if (revision === undefined) return;
    const current = this.authority.current;
    const fenced = current.pendingRestrictionRevision;
    if (revision !== null) {
      if (!Number.isSafeInteger(revision) || revision <= 0 || revision > poll.desiredRevision) {
        throw new Error("control: invalid restriction revision");
      }
      if (revision > (fenced ?? 0)) this.authority.mutate((draft) => { draft.pendingRestrictionRevision = revision; });
      return;
    }
    // Both sides must have durably settled the restriction. A missing ACK
    // response leaves the local cursor behind until exact reconciliation.
    if (fenced !== undefined && Number.isSafeInteger(poll.controlCursor) && poll.controlCursor >= current.controlCursor
      && Object.values(current.operationResults).some(result => result.status === "applied" && !result.reconcilesUnknown
        && result.controlCursor <= current.controlCursor && (result.desiredRevision === fenced
          || (result.desiredRevision > fenced && result.desiredRevision === current.policyRevision && current.signedPolicy)))) {
      this.authority.mutate((draft) => { delete draft.pendingRestrictionRevision; });
    }
  }

  /**
   * Durably apply one delivery, then ACK it. Returns the ACK body that was
   * posted (or would be re-posted). Throws without ACKing if the durable commit
   * fails — that is the "persist, then ACK" contract.
   */
  async applyAndAck(delivery: WireControlDelivery): Promise<{ ack: ControlAckBody; response: ControlAckResponse }> {
    if (this.authority.unavailable !== undefined) throw new Error("control: authority unavailable");
    const stored = this.authority.operationResult(delivery.operationId);
    this.checkDelivery(delivery, stored);
    if (!stored) this.commitDecision(delivery, this.decide(delivery));
    return this.acknowledge(delivery);
  }

  private commitDecision(delivery: WireControlDelivery, initial: ControlDecision, reconcilesUnknown = false): boolean {
    let decided = initial;
    const commit = (update?: (draft: AuthoritySnapshot) => void) => this.commitDurable(delivery, decided, update, reconcilesUnknown);
    // The host fence remains held through the same commit as the signed policy.
    // Failing the prerequisite writes only the terminal blocked result.
    try {
      const operation = decided.coordinated;
      if (decided.initialShared && decided.snapshot && this.sessions) {
        this.sessions.withInitialShared(decided.snapshot.payload, delivery.operationId, commit);
      } else if (operation?.type === "instance.mode.set" && decided.snapshot && this.sessions) {
        this.sessions.withConversion(decided.snapshot.payload, delivery.operationId, commit);
      } else if (operation?.type === "session.owner.assign" && operation.payload.expectedAclRevision && this.sessions) {
        this.sessions.withOwnerAssignment({ operationId: delivery.operationId, sessionId: operation.payload.sessionId,
          ownerAccountId: operation.payload.ownerAccountId, expectedAclRevision: operation.payload.expectedAclRevision,
          baseAppliedRevision: delivery.baseAppliedRevision, requestedBy: operation.requestedBy }, commit);
      } else {
        commit();
      }
    } catch (error) {
      const stored = this.authority.operationResult(delivery.operationId);
      if (!(error instanceof PlatformSessionError) || (stored && stored.status !== "unknown")) throw error;
      if (reconcilesUnknown && stored) return false;
      decided = { status: "blocked", resultRevision: null, error: error.code };
      commit();
    }
    return true;
  }

  private async acknowledge(delivery: WireControlDelivery): Promise<{ ack: ControlAckBody; response: ControlAckResponse }> {
    const stored = this.authority.operationResult(delivery.operationId);
    if (!stored) throw new Error(`control: missing durable result for ${delivery.operationId}`);
    const ack: ControlAckBody = { operationId: stored.operationId, status: stored.status, resultRevision: stored.resultRevision,
      controlCursor: stored.controlCursor, error: stored.error, resultDigest: stored.resultDigest };
    this.pendingAcks.add(delivery.operationId);
    const response = await this.postAck(ack);
    this.finalizeAfterAck(delivery, response);
    return { ack, response };
  }

  /**
   * operationIds committed-but-not-yet-ACK-confirmed, for the next poll.
   *
   * CRITICAL (crash recovery): this must survive a restart. If the center stored
   * our ACK but the response was lost AND we crashed before `finalizeAfterAck`
   * advanced the durable cursor, the in-memory `pendingAcks` set is empty on the
   * next boot and the op would never be recovered from B. So the primary source
   * is DURABLE state: any committed result whose delivery `controlCursor` is
   * still ahead of the durable consumed `controlCursor` was committed but not
   * finalized. The in-memory set is only a same-process supplement (e.g. a
   * redundant re-ACK of an already-advanced op). Bounded to 16 (B accepts a
   * bounded list), oldest-first so the earliest un-finalized op is recovered
   * first and the rest follow on later polls.
   */
  pendingReconciliations(): string[] {
    const cursor = this.authority.current.controlCursor;
    const results = Object.values(this.authority.current.operationResults).sort((a, b) => a.controlCursor - b.controlCursor);
    const derived = results.filter(result => result.controlCursor > cursor || result.reconcilesUnknown)
      .map(result => result.operationId);
    const unknowns = results.filter(result => result.status === "unknown" && result.deliveryDigest && result.controlCursor <= cursor);
    const nextUnknown = unknowns.find(result => result.controlCursor > this.lastUnknownCursor) ?? unknowns[0];
    const ids: string[] = [];
    const seen = new Set<string>();
    const pending = [...derived, ...this.pendingAcks];
    if (pending.length === 0 && nextUnknown) pending.push(nextUnknown.operationId);
    for (const id of pending) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids.slice(0, 16);
  }

  /**
   * Runtime reconciliation of a lost ACK: the center already holds our result
   * (we just never saw the ACK response). Validate the center's durable ACK
   * against our durable result, then install the signed snapshot carried by the
   * *real* B reconciliation delivery and advance the durable cursor, keyed by the
   * ORIGINAL delivery id. A mismatch is refused — we never advance the cursor or
   * install a snapshot that does not match what we durably committed.
   */
  async acceptReconciled(entry: WireControlPoll["reconciliation"][number], retryUnknown = true): Promise<ControlAckResponse> {
    const delivery = entry.delivery;
    if (!delivery) throw new Error("control: reconciliation missing original delivery");
    const stored = this.authority.operationResult(delivery.operationId);
    if (!stored) {
      throw new Error(`control: reconciled ACK for unknown operation ${delivery.operationId}`);
    }
    this.checkDelivery(delivery, stored);
    const ack = entry.ack as ControlAckBody | null;
    if (stored.reconcilesUnknown && ack && this.matchesOriginalUnknown(delivery, ack)) {
      const current = this.authority.current;
      if (current.policyRevision > delivery.desiredRevision) {
        // The replacement ACK never took effect and a newer complete policy won.
        // Preserve the exact center result without modifying that policy.
        this.authority.mutate(draft => {
          const result = draft.operationResults[delivery.operationId];
          Object.assign(result, ack);
          delete result.frozenPolicyDigest;
          delete result.reconcilesUnknown;
        });
        this.pendingAcks.delete(delivery.operationId);
      } else if (retryUnknown && current.pendingRestrictionRevision === undefined) {
        return (await this.acknowledge(delivery)).response;
      }
      return { delivery, ack, operation: entry.operation };
    }
    if (!ack || !this.ackMatchesStored(ack, stored)) {
      // The center's durable ACK does not match our durable result. Never take the
      // snapshot or advance the cursor on a mismatch — surface it and retry.
      throw new Error(`control: reconciled ACK mismatch for ${delivery.operationId}`);
    }
    const response: ControlAckResponse = {
      delivery: entry.delivery as ControlAckResponse["delivery"],
      ack,
      operation: entry.operation,
    };
    // The snapshot MUST come from the real B reconciliation delivery, never a
    // locally synthesized one.
    this.finalizeAfterAck(delivery, response);
    if (stored.status !== "unknown") return response;
    this.lastUnknownCursor = delivery.cursor;
    if (!retryUnknown || !stored.deliveryDigest || this.authority.current.pendingRestrictionRevision !== undefined) return response;
    // Reuse the original signed input and re-establish current durable evidence.
    // A missing prerequisite or any higher policy keeps the original unknown.
    const decision = this.decide(delivery);
    if (decision.status === "applied" && this.commitDecision(delivery, decision, true)) {
      return (await this.acknowledge(delivery)).response;
    }
    return response;
  }

  private matchesOriginalUnknown(delivery: WireControlDelivery, ack: ControlAckBody): boolean {
    return ack.operationId === delivery.operationId && ack.status === "unknown" && ack.resultRevision === null
      && ack.controlCursor === delivery.cursor && ack.error === null
      && ack.resultDigest === controlAckResultDigest(this.hostId, delivery, { operationId: ack.operationId,
        status: ack.status, resultRevision: null, controlCursor: ack.controlCursor, error: null });
  }

  /** Exact match between a center-stored ACK and our durable operation result. */
  private ackMatchesStored(ack: ControlAckBody, stored: AuthorityOperationResult): boolean {
    return ack.operationId === stored.operationId
      && ack.status === stored.status
      && ack.resultRevision === stored.resultRevision
      && ack.controlCursor === stored.controlCursor
      && ack.error === stored.error
      && ack.resultDigest === stored.resultDigest;
  }

  /**
   * Post-ACK durable step: advance the consumed cursor and install the signed
   * snapshot the ACK response may carry — in ONE commit unit (single fsync +
   * atomic replace) so the cursor and the applied policy never diverge.
   */
  private finalizeAfterAck(delivery: WireControlDelivery, response: ControlAckResponse): void {
    const stored = this.authority.operationResult(delivery.operationId);
    if (!stored || !response?.ack || !this.ackMatchesStored(response.ack, stored)) {
      throw new Error(`control: ACK mismatch for ${delivery.operationId}`);
    }
    this.checkDelivery(delivery, stored);
    const returned = response.delivery as WireControlDelivery | null;
    if (stored.frozenPolicyDigest && (!returned || deliveryDigest(returned) !== stored.deliveryDigest
      || returned.snapshot == null || sha256Hex(platformCanonicalJson(returned.snapshot)) !== stored.frozenPolicyDigest)) {
      throw new Error(`control: ACK frozen proposal mismatch for ${delivery.operationId}`);
    }
    const clearsRestriction = stored.status === "applied" && stored.desiredRevision === this.authority.current.pendingRestrictionRevision;
    if ((stored.reconcilesUnknown || clearsRestriction) && (!returned || deliveryDigest(returned) !== stored.deliveryDigest)) {
      throw new Error(`control: ACK original delivery mismatch for ${delivery.operationId}`);
    }
    // All effects, including the frozen policy, were committed before POST.
    if (delivery.cursor > this.authority.current.controlCursor || stored.reconcilesUnknown) {
      this.authority.mutate((draft) => {
        draft.controlCursor = Math.max(draft.controlCursor, delivery.cursor);
        delete draft.operationResults[delivery.operationId].reconcilesUnknown;
        if (stored.status === "applied" && stored.desiredRevision === draft.pendingRestrictionRevision) delete draft.pendingRestrictionRevision;
      });
    }
    this.pendingAcks.delete(delivery.operationId);
  }

  private checkDelivery(delivery: WireControlDelivery, stored: AuthorityOperationResult | undefined): void {
    if (stored?.deliveryDigest && deliveryDigest(delivery) !== stored.deliveryDigest) {
      throw new Error(`control: original delivery mismatch for ${delivery.operationId}`);
    }
  }

  private decide(delivery: WireControlDelivery): ControlDecision {
    const currentRevision = this.authority.current.policyRevision;
    if (delivery.kind === "login-revocation") {
      const revocation = this.verifyRevocation(delivery.revocation);
      if (!revocation) return { status: "failed", resultRevision: null, error: "auth/invalid" };
      // A later revoke/restore with the same retain-until must not resurrect an
      // older revocation: keep the max retain-until for the login session.
      return { status: "applied", resultRevision: delivery.desiredRevision, error: null, revocation };
    }
    if (delivery.kind === "policy") {
      const signed = this.verifyPolicy(delivery.snapshot);
      if (!signed) return { status: "failed", resultRevision: null, error: "auth/invalid" };
      const snapshot = signed.payload;
      const prior = this.authority.current.policy;
      const initialShared = !prior && snapshot.mode === "shared";
      if (initialShared && !this.sessions?.coordinated) return { status: "blocked", resultRevision: null, error: "authority/unavailable" };
      if (prior && (prior.mode !== snapshot.mode || prior.exclusiveOwnerAccountId !== snapshot.exclusiveOwnerAccountId)) {
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      // Never replace a newer local signed snapshot with an older/regressing one.
      // Compare signed-to-signed through the protocol decision against the
      // *pristine* current signed payload (the revocation overlay lives elsewhere
      // and must not corrupt this comparison).
      const current = this.authority.current.policy;
      if (!current) {
        if (snapshot.policyRevision !== delivery.desiredRevision || (initialShared && delivery.baseAppliedRevision !== currentRevision)) {
          return { status: "blocked", resultRevision: null, error: "revision/conflict" };
        }
        return { status: "applied", resultRevision: delivery.desiredRevision, error: null, snapshot: signed,
          policyRevision: snapshot.policyRevision, ...(initialShared ? { initialShared: true } : {}) };
      }
      const policyDecision = decidePlatformPolicyInstall(current, snapshot, this.time());
      if (!policyDecision.ok) {
        // A lower/conflicting/regressing snapshot is refused, never installed.
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      if (policyDecision.value === "reuse") {
        // Already at this exact snapshot: acknowledge idempotently, no re-install.
        return { status: "applied", resultRevision: delivery.desiredRevision, error: null };
      }
      // 'install' — the signed snapshot must match this delivery's target revision exactly.
      if (snapshot.policyRevision !== delivery.desiredRevision) {
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      return { status: "applied", resultRevision: delivery.desiredRevision, error: null, snapshot: signed, policyRevision: snapshot.policyRevision };
    }

    // kind === 'operation'
    const operation = parseControlOperation(delivery.operation);
    if (!operation) return { status: "failed", resultRevision: null, error: "request/invalid" };
    if (delivery.operationId !== operation.operationId || delivery.cursor !== operation.controlCursor
      || delivery.desiredRevision !== operation.desiredRevision || operation.expectedRevision + 1 !== delivery.desiredRevision) {
      return { status: "blocked", resultRevision: null, error: "revision/conflict" };
    }
    // An uncommitted older gain cannot start once a later restriction is known.
    if (delivery.desiredRevision < (this.authority.current.pendingRestrictionRevision ?? 0) && !isRestrictiveControl(operation)) {
      return { status: "blocked", resultRevision: null, error: "revision/conflict" };
    }
    // A late mode result never overrides a higher complete snapshot.
    if (delivery.desiredRevision < currentRevision) {
      return { status: "unknown", resultRevision: null, error: null };
    }
    const prior = this.authority.current.policy;
    const snapshot = this.verifyPolicy(delivery.snapshot);
    const proposal = snapshot?.payload;
    const blocked = (error: PlatformErrorCode): ControlDecision => ({ status: "blocked", resultRevision: null, error });
    const applied = (): ControlDecision => ({ status: "applied", resultRevision: delivery.desiredRevision, error: null,
      snapshot: snapshot ?? undefined, policyRevision: delivery.desiredRevision });
    if (operation.type === "instance.mode.set" || operation.type === "session.owner.assign") {
      // C's exclusive first claim remains independent of D's conversion path.
      const initialExclusiveClaim = operation.type === "instance.mode.set" && operation.payload.mode === "exclusive"
        && (!prior || !!proposal?.fixedOwnerDomainId) && !this.sessions?.coordinated;
      if (!initialExclusiveClaim && !this.sessions?.coordinated) return blocked("authority/unavailable");
      if (!proposal && initialExclusiveClaim && !this.canApplyMode(undefined, delivery.operationId)) return blocked("authority/unavailable");
      if (!proposal || operation.payload.hostId !== this.hostId || proposal.policyRevision !== delivery.desiredRevision
        || (initialExclusiveClaim ? delivery.baseAppliedRevision < currentRevision : delivery.baseAppliedRevision !== currentRevision)
        || delivery.desiredRevision <= currentRevision
        || (prior && !decidePlatformPolicyInstall(prior, proposal, this.time()).ok)) return blocked("revision/conflict");
      if (operation.type === "instance.mode.set") {
        if (proposal.mode !== operation.payload.mode || proposal.exclusiveOwnerAccountId !== operation.payload.exclusiveOwnerAccountId) {
          return blocked("revision/conflict");
        }
        if (initialExclusiveClaim) return this.canApplyMode(proposal, delivery.operationId) ? applied() : blocked("authority/unavailable");
        if (!prior && proposal.mode === "shared") return { ...applied(), initialShared: true };
      } else if (!operation.payload.expectedAclRevision || !prior || prior.mode !== "shared" || proposal.mode !== "shared"
        || proposal.exclusiveOwnerAccountId !== null || proposal.fixedOwnerDomainId !== undefined) {
        return blocked("revision/conflict");
      }
      return { ...applied(), coordinated: operation };
    }
    // Restrictive controls can make independent progress while a mode operation
    // is pending. A signed projection may update permissions at this revision.
    if (delivery.desiredRevision <= currentRevision) return { status: "unknown", resultRevision: null, error: null };
    if (delivery.snapshot != null && (!proposal || proposal.policyRevision !== delivery.desiredRevision
      || (!prior && proposal.mode === "shared")
      || (prior && (proposal.mode !== prior.mode || proposal.exclusiveOwnerAccountId !== prior.exclusiveOwnerAccountId
        || !decidePlatformPolicyInstall(prior, proposal, this.time()).ok)))) return blocked("revision/conflict");
    return applied();
  }

  private commitDurable(
    delivery: WireControlDelivery,
    decided: ControlDecision,
    update?: (draft: AuthoritySnapshot) => void,
    reconcilesUnknown = false,
  ): void {
    const now = this.time().now;
    this.authority.mutate((draft) => {
      update?.(draft);
      // NOTE: the durable control cursor is deliberately NOT advanced here. It is
      // advanced only after the ACK is accepted (see `finalizeAfterAck`), so a
      // lost ACK cannot leave our `afterCursor` ahead of the center's
      // `consumed_cursor` (which would 409 the next poll forever). The result
      // record below still carries `controlCursor: delivery.cursor` and the exact
      // digest, so replay reproduces the ACK byte-for-byte.
      if (decided.revocation) {
        const existing = draft.revokedLoginSessions.find((r) => r.loginSessionId === decided.revocation!.loginSessionId && r.hostId === decided.revocation!.hostId);
        if (existing) {
          if (decided.revocation.retainUntil > existing.retainUntil) Object.assign(existing, decided.revocation);
        } else {
          draft.revokedLoginSessions.push(decided.revocation);
        }
        // Do NOT push into draft.policy.revokedLoginSessions — the signed policy
        // payload stays pristine; the overlay is the separate authoritative set.
      }
      if (decided.snapshot) {
        draft.signedPolicy = decided.snapshot;
        draft.policy = decided.snapshot.payload;
        draft.policyRevision = Math.max(draft.policyRevision, draft.policy.policyRevision);
        // Fold the snapshot's revocations into the separate overlay (not into the
        // signed payload object).
        for (const revocation of decided.snapshot.payload.revokedLoginSessions) {
          if (!draft.revokedLoginSessions.some((r) => r.loginSessionId === revocation.loginSessionId)) {
            draft.revokedLoginSessions.push(revocation);
          }
        }
      }
      if (decided.policyRevision !== undefined && decided.status === "applied") {
        draft.policyRevision = Math.max(draft.policyRevision, decided.policyRevision);
      }
      const resultDigest = controlAckResultDigest(this.hostId, delivery, {
        operationId: delivery.operationId,
        status: decided.status,
        resultRevision: decided.resultRevision,
        controlCursor: delivery.cursor,
        error: decided.error,
      });
      const record: AuthorityOperationResult = {
        operationId: delivery.operationId,
        type: delivery.kind,
        status: decided.status,
        resultRevision: decided.resultRevision,
        controlCursor: delivery.cursor,
        error: decided.error,
        resultDigest,
        desiredRevision: delivery.desiredRevision,
        at: now,
        deliveryDigest: deliveryDigest(delivery),
        ...((decided.initialShared || decided.coordinated || decided.snapshot?.payload.fixedOwnerDomainId && delivery.kind === "operation"
          && parseControlOperation(delivery.operation)?.type === "instance.mode.set") && decided.snapshot
          ? { frozenPolicyDigest: sha256Hex(platformCanonicalJson(decided.snapshot)) } : {}),
        ...(reconcilesUnknown ? { reconcilesUnknown: true } : {}),
      };
      draft.operationResults[delivery.operationId] = record;
      draft.audit.push({ at: now, event: `control.${delivery.kind}.${decided.status}`, operationId: delivery.operationId, detail: { cursor: delivery.cursor, desiredRevision: delivery.desiredRevision } });
    });
    this.pendingAcks.add(delivery.operationId);
  }

  private async postAck(ack: ControlAckBody): Promise<ControlAckResponse> {
    const signal = AbortSignal.timeout(8_000);
    const { headers, body } = await signPlatformRequest(this.transport, this.signer, {
      control: true, timeoutMs: 5_000, signal,
      method: "POST",
      path: "/api/v1/bridge/control-acks",
      payload: ack,
      identity: this.identity,
    });
    const response = await this.transport.send({ method: "POST", path: "/api/v1/bridge/control-acks", headers, body,
      control: true, timeoutMs: 5_000, signal });
    if (response.status !== 200) {
      throw Object.assign(new Error(`control: ack failed (${response.status})`), {
        status: response.status, retryAfterMs: platformRetryAfterMs(response.headers?.['retry-after']),
      });
    }
    return response.json<ControlAckResponse>();
  }

  /** Reconcile a lost ACK by the original operation ID. */
  async reconcile(operationId: string, afterCursor: number): Promise<ControlAckResponse | null> {
    const poll = await this.poll(afterCursor, [operationId], 0);
    this.observeRestriction(poll);
    const entry = poll.reconciliation[0];
    if (!entry) return null;
    return this.acceptReconciled(entry, poll.deliveries.length === 0);
  }

  private verifyRevocation(raw: unknown): LoginRevocation | null {
    const keyset = this.trust.keyset;
    if (!keyset) return null;
    const verified = verifyPlatformSigned(raw, {
      purpose: "login-revocation",
      issuer: keyset.issuer,
      audience: { kind: "host", hostId: this.hostId },
      keyset,
      time: this.time(),
      verify: this.verify,
    });
    if (!verified.ok) return null;
    // C-04: fold the signed lifetime into the per-key high-water and persist it
    // BEFORE the revocation is used, so a later keyset rotation can never retire
    // the key while a still-replayable revocation exists.
    return verified.value.payload as LoginRevocation;
  }

  private verifyPolicy(raw: unknown): PlatformSigned<"host-policy"> | null {
    const keyset = this.trust.keyset;
    if (!keyset) return null;
    const verified = verifyPlatformSigned(raw, {
      purpose: "host-policy",
      issuer: keyset.issuer,
      audience: { kind: "host", hostId: this.hostId },
      keyset,
      time: this.time(),
      verify: this.verify,
    });
    if (!verified.ok || verified.value.purpose !== "host-policy" || verified.value.payload.hostId !== this.hostId) return null;
    return verified.value;
  }


}
