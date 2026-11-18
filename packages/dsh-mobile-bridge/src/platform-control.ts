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
  decidePlatformPolicyInstall,
  isRestrictiveControl,
  parseControlOperation,
  parseHostPolicySnapshot,
  platformCanonicalJson,
  verifyPlatformSigned,
  type ControlOperation,
  type HostPolicySnapshot,
  type LoginRevocation,
  type PlatformResult,
  type PlatformSigned,
  type PlatformTime,
  type PlatformVerify,
} from "@dsh-mobile/protocol";
import type { AuthorityOperationResult, AuthorityStore, AuthorityOperationStatus } from "./platform-authority.ts";
import type { PlatformTrustStore } from "./platform-trust.ts";
import type { PlatformHttpTransport, PlatformProofKey, PlatformIdentityFields } from "./platform-http.ts";
import { sha256Hex, signPlatformRequest } from "./platform-http.ts";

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
  private readonly hostId: string;
  private readonly transport: PlatformHttpTransport;
  private readonly signer: PlatformProofKey;
  private readonly authority: AuthorityStore;
  private readonly trust: PlatformTrustStore;
  private readonly time: () => PlatformTime;
  private readonly verify: PlatformVerify;
  private readonly canApplyMode: NonNullable<ControlClientOptions["canApplyMode"]>;
  /**
   * operationIds that have been durably committed locally but whose ACK the
   * center has not yet confirmed. Passed to the next poll as
   * `reconcileOperationIds` so a lost ACK (center received the result but the
   * response never reached us) can be finalized by the ORIGINAL id instead of a
   * local high-water guess.
   */
  private readonly pendingAcks = new Set<string>();

  constructor(options: ControlClientOptions) {
    this.hostId = options.hostId;
    this.transport = options.transport;
    this.signer = options.signer;
    this.authority = options.authority;
    this.trust = options.trust;
    this.time = options.time;
    this.verify = options.verify ?? (() => false);
    this.canApplyMode = options.canApplyMode ?? (() => false);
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
  }): Promise<{ approval: string; hostId: string }> {
    const payload = {
      hostId: this.hostId,
      publicKey: this.signer.publicKey,
      displayName: input.displayName,
      description: input.description,
      osVersion: input.osVersion,
      dshVersion: input.dshVersion,
      bridgeVersion: input.bridgeVersion,
      ...(input.fixedOwnerDomainId ? { fixedOwnerDomainId: input.fixedOwnerDomainId, ...(input.endpoint ? { endpoint: input.endpoint } : {}) } : {}),
    };
    const { headers, body } = await signPlatformRequest(this.transport, this.signer, {
      method: "POST",
      path: "/api/v1/bridge/registrations",
      payload,
      identity: { ...this.identity, publicKey: this.signer.publicKey },
    });
    const response = await this.transport.send({ method: "POST", path: "/api/v1/bridge/registrations", headers, body });
    if (response.status !== 202 && response.status !== 200) {
      throw new Error(`control: host registration failed (${response.status}) ${response.text}`);
    }
    return response.json<{ approval: string; hostId: string }>();
  }

  // ---- poll / ack -----------------------------------------------------------

  /** One poll. `waitMs` is bounded by the caller to the gateway's 25_000 ceiling. */
  async poll(afterCursor: number, reconcileOperationIds: string[] = [], waitMs = 0): Promise<WireControlPoll> {
    const payload = { afterCursor, reconcileOperationIds, waitMs };
    const { headers } = await signPlatformRequest(this.transport, this.signer, {
      method: "GET",
      path: "/api/v1/bridge/control",
      payload,
      identity: this.identity,
    });
    const response = await this.transport.send({ method: "GET", path: "/api/v1/bridge/control", headers });
    if (response.status !== 200) {
      throw new Error(`control: poll failed (${response.status}) ${response.text}`);
    }
    return response.json<WireControlPoll>();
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

  /**
   * Durably apply one delivery, then ACK it. Returns the ACK body that was
   * posted (or would be re-posted). Throws without ACKing if the durable commit
   * fails — that is the "persist, then ACK" contract.
   */
  async applyAndAck(delivery: WireControlDelivery): Promise<{ ack: ControlAckBody; response: ControlAckResponse }> {
    const stored = this.authority.operationResult(delivery.operationId);
    // Reuse a terminal result verbatim (lost-ACK / redelivery reconciliation).
    if (stored && (stored.status === "applied" || stored.status === "blocked" || stored.status === "failed")) {
      const ack: ControlAckBody = {
        operationId: stored.operationId,
        status: stored.status,
        resultRevision: stored.resultRevision,
        controlCursor: stored.controlCursor,
        error: stored.error,
        resultDigest: stored.resultDigest,
      };
      // Re-attempting the ACK: also remind the reconciler this op is outstanding.
      this.pendingAcks.add(delivery.operationId);
      const response = await this.postAck(ack);
      // The terminal branch previously forgot to install the signed snapshot the
      // ACK carries (e.g. a recovered mode change) — it must, exactly like the
      // first-apply path, otherwise a lost-ACK recovery would never apply the
      // confirmed mode snapshot.
      this.finalizeAfterAck(delivery, response);
      return { ack, response };
    }

    const decided = this.decide(delivery, stored);
    // Durable commit FIRST. If this throws we never reach postAck.
    this.commitDurable(delivery, decided);
    const ack = this.buildAck(delivery, decided);
    const response = await this.postAck(ack);
    // Advance the durable cursor + install the authoritative signed snapshot only
    // after the ACK is accepted.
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
    const derived = Object.values(this.authority.current.operationResults)
      .filter((result) => result.controlCursor > cursor)
      .sort((a, b) => a.controlCursor - b.controlCursor)
      .map((result) => result.operationId);
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const id of [...derived, ...this.pendingAcks]) {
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
  async acceptReconciled(entry: { delivery: WireControlDelivery; ack: unknown; operation: unknown }): Promise<void> {
    const delivery = entry.delivery;
    if (!delivery) return;
    const stored = this.authority.operationResult(delivery.operationId);
    if (!stored) {
      throw new Error(`control: reconciled ACK for unknown operation ${delivery.operationId}`);
    }
    const ack = entry.ack as ControlAckBody | null;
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
  private finalizeAfterAck(delivery: WireControlDelivery, response: ControlAckResponse | null): void {
    const install = this.planSnapshotInstall(response?.delivery?.snapshot);
    const now = Date.now();
    this.authority.mutate((draft) => {
      draft.controlCursor = Math.max(draft.controlCursor, delivery.cursor);
      if (install) {
        draft.policy = install;
        draft.policyRevision = Math.max(draft.policyRevision, install.policyRevision);
        for (const revocation of install.revokedLoginSessions) {
          if (!draft.revokedLoginSessions.some((r) => r.loginSessionId === revocation.loginSessionId)) {
            draft.revokedLoginSessions.push(revocation);
          }
        }
        draft.audit.push({ at: now, event: "policy.install", detail: { policyRevision: install.policyRevision } });
      }
    });
    this.pendingAcks.delete(delivery.operationId);
  }

  /** Verify an ACK-carried snapshot and decide whether it strictly advances. */
  private planSnapshotInstall(raw: unknown): HostPolicySnapshot | undefined {
    if (raw == null) return undefined;
    const snapshot = this.verifyPolicy(raw);
    if (!snapshot) {
      this.trust.halt("policy-install:signature-invalid");
      return undefined;
    }
    const current = this.authority.current.policy;
    if (!current) return snapshot;
    const decision = decidePlatformPolicyInstall(current, snapshot, this.time());
    if (!decision.ok) return undefined; // verified but stale/conflicting: keep higher local snapshot
    if (decision.value === "reuse") return undefined;
    return snapshot;
  }

  private decide(delivery: WireControlDelivery, stored: AuthorityOperationResult | undefined): {
    status: AuthorityOperationStatus;
    resultRevision: number | null;
    error: string | null;
    revocation?: LoginRevocation;
    snapshot?: HostPolicySnapshot;
    policyRevision?: number;
  } {
    const currentRevision = this.authority.current.policyRevision;
    if (delivery.kind === "login-revocation") {
      const revocation = this.verifyRevocation(delivery.revocation);
      if (!revocation) return { status: "failed", resultRevision: null, error: "auth/invalid" };
      // A later revoke/restore with the same retain-until must not resurrect an
      // older revocation: keep the max retain-until for the login session.
      return { status: "applied", resultRevision: delivery.desiredRevision, error: null, revocation };
    }
    if (delivery.kind === "policy") {
      const snapshot = this.verifyPolicy(delivery.snapshot);
      if (!snapshot) return { status: "failed", resultRevision: null, error: "auth/invalid" };
      // Never replace a newer local signed snapshot with an older/regressing one.
      // Compare signed-to-signed through the protocol decision against the
      // *pristine* current signed payload (the revocation overlay lives elsewhere
      // and must not corrupt this comparison).
      const current = this.authority.current.policy;
      if (!current) {
        if (snapshot.policyRevision !== delivery.desiredRevision) {
          return { status: "blocked", resultRevision: null, error: "revision/conflict" };
        }
        return { status: "applied", resultRevision: delivery.desiredRevision, error: null, snapshot, policyRevision: snapshot.policyRevision };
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
      return { status: "applied", resultRevision: delivery.desiredRevision, error: null, snapshot, policyRevision: snapshot.policyRevision };
    }

    // kind === 'operation'
    const operation = parseControlOperation(delivery.operation);
    if (!operation) return { status: "failed", resultRevision: null, error: "request/invalid" };
    if (delivery.desiredRevision !== operation.desiredRevision || operation.expectedRevision + 1 !== delivery.desiredRevision) {
      return { status: "blocked", resultRevision: null, error: "revision/conflict" };
    }
    // B-01: a late mode result never overrides a higher complete snapshot.
    if (delivery.desiredRevision < currentRevision) {
      return { status: "unknown", resultRevision: null, error: null };
    }
    // Mode ops are only valid against the exact expected revision, but the
    // bridge may have missed intermediate center-only revisions (e.g. an
    // approved registration) so gate on the delivery's base applied revision.
    if (operation.type === "instance.mode.set") {
      if (delivery.baseAppliedRevision < currentRevision) {
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      // Fail-closed availability gate comes FIRST: when the host cannot durably
      // apply a mode change at all (no verified provider / no fixed-owner
      // authority), the delivery is `authority/unavailable` regardless of
      // whether the center froze a target snapshot into it. Only a host that
      // *could* apply the mode change treats a missing/invalid snapshot as a
      // revision conflict (C-02). The callback receives `undefined` here so it
      // never side-effects a claim for a proposal that failed verification.
      const proposal = this.verifyPolicy(delivery.snapshot);
      if (proposal === null && !this.canApplyMode(undefined, delivery.operationId)) {
        return { status: "blocked", resultRevision: null, error: "authority/unavailable" };
      }
      // C-02: `applied` may only be ACKed after the FULL target host authority
      // (mode + owner + policy at `desiredRevision`) is durably committed. The
      // center delivers that target as a signed proposal snapshot; without it
      // there is nothing durable to commit, so a bare revision bump must not be
      // reported as applied.
      if (proposal === null) {
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      const payload = operation.payload as { hostId: string; mode: "exclusive" | "shared"; exclusiveOwnerAccountId: string | null };
      if (proposal.policyRevision !== delivery.desiredRevision || proposal.hostId !== this.hostId
        || proposal.mode !== payload.mode
        || (payload.mode === "exclusive"
          ? proposal.exclusiveOwnerAccountId !== payload.exclusiveOwnerAccountId
          : proposal.exclusiveOwnerAccountId !== null)) {
        return { status: "blocked", resultRevision: null, error: "revision/conflict" };
      }
      // Never regress/conflict with what is already durable locally; an exact
      // reuse still ACKs applied (idempotent re-delivery after a lost ACK).
      const prior = this.authority.current.policy;
      if (prior !== null) {
        const install = decidePlatformPolicyInstall(prior, proposal, this.time());
        if (!install.ok) return { status: "blocked", resultRevision: null, error: "revision/conflict" };
        if (install.value === "reuse") {
          if (!this.canApplyMode(proposal, delivery.operationId)) return { status: "blocked", resultRevision: null, error: "authority/unavailable" };
          return { status: "applied", resultRevision: delivery.desiredRevision, error: null, policyRevision: proposal.policyRevision };
        }
      }
      if (!this.canApplyMode(proposal, delivery.operationId)) return { status: "blocked", resultRevision: null, error: "authority/unavailable" };
      return {
        status: "applied",
        resultRevision: delivery.desiredRevision,
        error: null,
        snapshot: proposal,
        policyRevision: proposal.policyRevision,
      };
    }
    // Non-mode host-synced control: applies at its target revision. Restrictive
    // controls make independent progress even while a mode op is still pending.
    if (delivery.desiredRevision <= currentRevision) {
      return { status: "unknown", resultRevision: null, error: null };
    }
    return {
      status: "applied",
      resultRevision: delivery.desiredRevision,
      error: null,
      policyRevision: isRestrictiveControl(operation) || operation.type !== undefined ? delivery.desiredRevision : undefined,
    };
  }

  private commitDurable(
    delivery: WireControlDelivery,
    decided: { status: AuthorityOperationStatus; resultRevision: number | null; error: string | null; revocation?: LoginRevocation; snapshot?: HostPolicySnapshot; policyRevision?: number },
  ): void {
    const now = Date.now();
    // Track that this op is durably committed but not yet ACK-confirmed.
    this.pendingAcks.add(delivery.operationId);
    this.authority.mutate((draft) => {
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
        draft.policy = decided.snapshot;
        draft.policyRevision = Math.max(draft.policyRevision, decided.snapshot.policyRevision);
        // Fold the snapshot's revocations into the separate overlay (not into the
        // signed payload object).
        for (const revocation of decided.snapshot.revokedLoginSessions) {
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
      };
      draft.operationResults[delivery.operationId] = record;
      draft.audit.push({ at: now, event: `control.${delivery.kind}.${decided.status}`, operationId: delivery.operationId, detail: { cursor: delivery.cursor, desiredRevision: delivery.desiredRevision } });
    });
  }

  private buildAck(
    delivery: WireControlDelivery,
    decided: { status: AuthorityOperationStatus; resultRevision: number | null; error: string | null },
  ): ControlAckBody {
    const result = {
      operationId: delivery.operationId,
      status: decided.status,
      resultRevision: decided.resultRevision,
      controlCursor: delivery.cursor,
      error: decided.error,
    };
    return { ...result, resultDigest: controlAckResultDigest(this.hostId, delivery, result) };
  }

  private async postAck(ack: ControlAckBody): Promise<ControlAckResponse> {
    const { headers, body } = await signPlatformRequest(this.transport, this.signer, {
      method: "POST",
      path: "/api/v1/bridge/control-acks",
      payload: ack,
      identity: this.identity,
    });
    const response = await this.transport.send({ method: "POST", path: "/api/v1/bridge/control-acks", headers, body });
    if (response.status !== 200) {
      throw new Error(`control: ack failed (${response.status}) ${response.text}`);
    }
    return response.json<ControlAckResponse>();
  }

  /**
   * Install the signed policy snapshot returned by an ACK/reconciliation — done
   * inside `finalizeAfterAck` together with the cursor advance (single commit
   * unit). See `planSnapshotInstall`.
   */

  /** Reconcile a lost ACK by the ORIGINAL operationId (never a fresh id). */
  async reconcile(operationId: string, afterCursor: number): Promise<ControlAckResponse | null> {
    const poll = await this.poll(afterCursor, [operationId], 0);
    const entry = poll.reconciliation[0];
    if (!entry) return null;
    await this.acceptReconciled(entry);
    return { delivery: entry.delivery as ControlAckResponse["delivery"], ack: entry.ack as ControlAckBody, operation: entry.operation };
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
    this.recordVerifiedLifetime(verified.value);
    return verified.value.payload as LoginRevocation;
  }

  private verifyPolicy(raw: unknown): HostPolicySnapshot | null {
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
    if (!verified.ok) return null;
    // C-04: persist the signed lifetime high-water before installing/using the
    // snapshot. A failed write halts the trust chain (fail closed) — it never
    // lets the object be used without the durable watermark.
    this.recordVerifiedLifetime(verified.value);
    return parseHostPolicySnapshot(verified.value.payload);
  }

  /** Durable per-key signed-lifetime high-water; a failed write halts trust. */
  private recordVerifiedLifetime(signed: PlatformSigned): void {
    try {
      this.trust.recordSignedLifetime(signed);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      try {
        this.trust.halt(`lifetime:${reason}`);
      } catch {
        // A halt that cannot be persisted still leaves authorization fail-closed
        // for this process; the next boot re-reads the durable trust file.
      }
    }
  }
}
