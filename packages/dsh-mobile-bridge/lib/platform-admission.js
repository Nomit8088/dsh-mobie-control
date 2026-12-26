/**
 * Exclusive admission + business entry / content-publication fence
 * (work item 15, design §6/§7/§8).
 *
 * Two separate concerns live here:
 *
 *  1. **Admission**: a business request is admitted only when the mode is a
 *     *confirmed* `exclusive` and the requesting principal is the *current*
 *     exclusive owner. An `admin` role grants NO implicit business permission —
 *     it must walk the exact same authorization chain. When the initial mode is
 *     unconfirmed, trusted time is unavailable, the trust chain is halted, the
 *     policy has expired, a subject epoch/member/grant moved, the login session
 *     was revoked, the business inventory is incomplete, or the coordination
 *     authority is unavailable, every business entry is blocked.
 *
 *  2. **Fence**: every asynchronous continuation that can publish content
 *     (an awaited read returning, a streamed event, a delayed callback, a side
 *     effect) must re-check the principal / policy / revocation / binding /
 *     connection-generation captured at admission time *right before* it acts,
 *     so a revocation or supersede that happened mid-flight cannot leak stale
 *     content or resurrect old state.
 *
 * Fail-closed: the admission decision is re-derived from the *current* durable
 * authority snapshot on every call. A missing/again-advanced policy, untrusted
 * time, halted trust, or a throwing authority store all deny — never default to
 * "admit".
 */
import { BOT_DSH_LEASE_MAX_MS, checkConfigLeaseMatchesOrdinary, isPlatformBase64url, platformEpochsEqual } from "@dsh-mobile/protocol";
import { ed25519Fingerprint } from "./platform-http.js";
export const BUSINESS_ENTRY_INVENTORY = [
    "session.list", "session.search", "session.page", "session.total", "session.cursor",
    "session.history", "session.follow", "session.create", "session.send", "session.stop",
    "session.queue", "session.target-state", "session.archive", "session.pin", "session.subagent", "session.job",
    "pending.snapshot", "pending.list", "pending.update", "approval.respond", "question.respond", "interaction.history",
    "notification.send", "notification.replay", "notification.subscribe", "notification.click", "notification.invalidate",
    "file.list", "file.stat", "file.read", "file.download", "file.preview", "attachment.begin", "attachment.commit",
    "config.session", "plan.tasks", "device.tools", "device.task",
];
/**
 * Pure admission decision. "admin has no implicit business permission" is
 * encoded by requiring `principal.accountId === policy.exclusiveOwnerAccountId`
 * with no role bypass. Mirrors the policy checks of `decidePlatformHandshake`
 * against the *current* snapshot so a policy that advanced (owner moved, member
 * disabled, grant revoked, epoch bumped, login revoked, window expired) can no
 * longer admit.
 */
export function decideAdmission(input) {
    if (input.trustHalted === true)
        return { admit: false, code: "authority/unavailable" };
    if (input.coordinationAvailable === false)
        return { admit: false, code: "authority/unavailable" };
    if (input.providerVerified !== true)
        return { admit: false, code: "authority/unavailable" };
    if (input.inventoryComplete === false)
        return { admit: false, code: "authority/unavailable" };
    const policy = input.policy;
    // Initial mode not confirmed ⇒ no business admission whatsoever.
    if (!policy)
        return { admit: false, code: "instance/mode-blocked" };
    // Trusted time is mandatory: without it we cannot evaluate the policy window.
    const time = input.time;
    if (!time || time.trusted !== true)
        return { admit: false, code: "authority/unavailable" };
    if (!(time.now >= policy.issuedAt && time.now < policy.expiresAt)) {
        return { admit: false, code: "instance/mode-blocked" };
    }
    if (policy.mode === "shared" && input.sharedVerified !== true)
        return { admit: false, code: "instance/mode-blocked" };
    const principal = input.principal;
    if (!principal)
        return { admit: false, code: "permission/denied" };
    if (principal.hostId !== policy.hostId)
        return { admit: false, code: "permission/denied" };
    // Only the current exclusive owner is admitted; admin/other members are denied.
    if (policy.mode === "exclusive" && principal.accountId !== policy.exclusiveOwnerAccountId) {
        return { admit: false, code: "permission/denied" };
    }
    // Host must still be enabled/approved and the host epoch unchanged.
    if (policy.hostStatus !== "enabled" || policy.hostApproval !== "approved" || policy.hostEpoch !== principal.authEpoch.host) {
        return { admit: false, code: "permission/denied" };
    }
    // Exact per-login revocation of the requesting session wins.
    if (policy.revokedLoginSessions.some(r => r.hostId === policy.hostId && r.loginSessionId === principal.loginSessionId)) {
        return { admit: false, code: "permission/denied" };
    }
    // Membership / phone-grant / subject-epoch must all still be current.
    const matches = (s) => s.accountId === principal.accountId
        && s.registrationId === principal.registrationId && s.deviceId === principal.deviceId;
    const member = policy.members.find(m => m.accountId === principal.accountId);
    const grant = policy.phoneGrants.find(matches);
    const epochs = policy.subjectEpochs.find(matches);
    if (!member || member.status !== "enabled" || !grant || grant.status !== "enabled" || !epochs
        || epochs.accountStatus !== "active" || epochs.registrationStatus !== "enabled" || epochs.registrationApproval !== "approved"
        || member.membershipEpoch !== principal.authEpoch.membership || grant.grantEpoch !== principal.authEpoch.grant
        || !platformEpochsEqual(epochs.authEpoch, principal.authEpoch)) {
        return { admit: false, code: "permission/denied" };
    }
    return { admit: true };
}
/**
 * Platform-level fence: re-checks principal/policy/revocation and then the
 * caller's connection fence, right before a content publish or side effect.
 * Throws on any mismatch so a stale continuation cannot leak content.
 */
export class PlatformAdmissionGate {
    authority;
    hostId;
    time;
    halted;
    verified;
    resolveBinding;
    sharedVerified;
    leaseCurrent;
    botDsh;
    /** Set by `stopAdmission()`; once stopping, every fresh admit/recheck denies. */
    stopped = false;
    constructor(deps) {
        this.authority = deps.authority;
        this.hostId = deps.hostId;
        this.time = deps.time;
        this.halted = deps.halted;
        this.verified = deps.verified;
        this.resolveBinding = deps.resolveBinding;
        this.sharedVerified = deps.sharedVerified;
        this.leaseCurrent = deps.leaseCurrent;
        this.botDsh = deps.botDsh;
    }
    /**
     * Stop admitting new work. Called first in a host-wide lifecycle stop so the
     * admission→drain→flush→close order can be enforced (C-03). Idempotent.
     */
    stopAdmission() {
        this.stopped = true;
    }
    /** Current trusted clock in ms, or null if time is untrusted or unavailable. */
    trustedNow() {
        try {
            const time = this.time?.();
            return time?.trusted === true ? time.now : null;
        }
        catch {
            return null;
        }
    }
    authorityUnavailable() {
        try {
            return this.authority.unavailable !== undefined;
        }
        catch {
            return true;
        }
    }
    evaluate(input) {
        if (this.stopped)
            return { admit: false, code: "authority/unavailable" };
        // A failed durable commit fences authorization even though `current` still
        // serves the old snapshot: stop trusting stale authority until reload.
        if (this.authorityUnavailable())
            return { admit: false, code: "authority/unavailable" };
        let policy;
        try {
            policy = this.authority.effectivePolicy();
        }
        catch {
            // Authority not loaded (store failed to initialize) ⇒ fail-closed.
            return { admit: false, code: "authority/unavailable" };
        }
        let time;
        try {
            time = this.time?.();
        }
        catch {
            time = undefined;
        }
        let trustHalted = false;
        try {
            trustHalted = this.halted?.() === true;
        }
        catch {
            trustHalted = true;
        }
        // Fail-closed: absent an explicit verified provider this is false.
        let providerVerified = false;
        try {
            providerVerified = this.verified?.() === true;
        }
        catch {
            providerVerified = false;
        }
        let sharedVerified = false;
        try {
            sharedVerified = this.sharedVerified?.() === true;
        }
        catch { /* unavailable */ }
        return decideAdmission({
            policy,
            sharedVerified,
            principal: input.principal,
            time,
            trustHalted,
            inventoryComplete: input.inventoryComplete,
            coordinationAvailable: input.coordinationAvailable,
            providerVerified,
        });
    }
    admit(principal, inventoryComplete = true, coordinationAvailable = true) {
        return this.evaluate({ principal, inventoryComplete, coordinationAvailable });
    }
    /** Re-verify the captured principal against current durable authority state. */
    recheck(principal) {
        const decision = this.evaluate({ principal });
        if (!decision.admit)
            return decision;
        let revoked;
        try {
            revoked = this.authority.loginRevoked(principal.loginSessionId);
        }
        catch {
            return { admit: false, code: "authority/unavailable" };
        }
        if (revoked)
            return { admit: false, code: "permission/denied" };
        if (principal.hostId !== this.hostId)
            return { admit: false, code: "permission/denied" };
        return { admit: true };
    }
    /**
     * Full live re-authorization for an accepted v3 connection (C-01). Re-resolves
     * the *current* binding, enforces every deadline (binding certificate, lease,
     * login-absolute) against trusted time with zero grace, then re-runs the durable
     * principal/policy/revocation recheck. Used at each request and immediately
     * before a side effect / content publication so a superseded, revoked, expired
     * or re-bound connection cannot keep acting on its old authorization.
     */
    recheckConnection(authz) {
        if (this.stopped)
            return { admit: false, code: "authority/unavailable" };
        if (this.authorityUnavailable())
            return { admit: false, code: "authority/unavailable" };
        let binding;
        try {
            binding = this.resolveBinding?.(authz.bindingId);
        }
        catch {
            return { admit: false, code: "authority/unavailable" };
        }
        if (binding === undefined
            || binding.revoked === true
            || binding.bindingId !== authz.bindingId
            || binding.deviceId !== authz.deviceId
            || binding.deviceKeyFingerprint !== authz.deviceKeyFingerprint) {
            return { admit: false, code: "permission/denied" };
        }
        let time;
        try {
            time = this.time?.();
        }
        catch {
            return { admit: false, code: "authority/unavailable" };
        }
        if (!time || time.trusted !== true)
            return { admit: false, code: "authority/unavailable" };
        const now = time.now;
        if (!(now < authz.leaseExpiresAt))
            return { admit: false, code: "auth/expired" };
        if (!(now < authz.loginAbsoluteExpiresAt))
            return { admit: false, code: "auth/expired" };
        const certDeadline = Math.min(authz.certificateExpiresAt, binding.certificateExpiresAt);
        if (!(now < certDeadline))
            return { admit: false, code: "auth/expired" };
        try {
            const principal = authz.principal;
            const policy = this.authority.effectivePolicy();
            if (!policy || (authz.mode !== undefined && policy.mode !== authz.mode))
                return { admit: false, code: "instance/mode-blocked" };
            if ((policy.mode === "shared" || binding.accountId !== undefined || binding.registrationId !== undefined)
                && (binding.accountId !== principal.accountId || binding.registrationId !== principal.registrationId)) {
                return { admit: false, code: "permission/denied" };
            }
            if (this.leaseCurrent && (!authz.signedLease || !this.leaseCurrent(authz.signedLease))) {
                return { admit: false, code: "auth/expired" };
            }
        }
        catch {
            return { admit: false, code: "authority/unavailable" };
        }
        return this.recheck(authz.principal);
    }
    /** Re-authorize the node against the applied exclusive policy and current signing trust. */
    recheckBotDsh(signed) {
        try {
            if (this.stopped || this.authorityUnavailable() || !this.botDsh || this.halted?.() === true) {
                return { admit: false, code: "authority/unavailable" };
            }
            const time = this.time?.();
            if (!time?.trusted)
                return { admit: false, code: "auth/time-untrusted" };
            const leaseError = signed.purpose === "bot-task-lease"
                ? this.botDsh.taskLeaseValid?.(signed, time) ? undefined : "permission/denied"
                : this.botDsh.leaseError(signed, time);
            if (leaseError)
                return this.denyBotDsh(signed.purpose, leaseError === "permission/denied" ? "lease" : leaseError, leaseError);
            const lease = signed.payload;
            if (lease.hostId !== this.hostId || lease.hostPublicKey !== this.botDsh.hostPublicKey) {
                return this.denyBotDsh(signed.purpose, "host-key", "auth/invalid");
            }
            if (time.now < lease.issuedAt || time.now >= lease.expiresAt || lease.expiresAt - lease.issuedAt > BOT_DSH_LEASE_MAX_MS) {
                return this.denyBotDsh(signed.purpose, "lease-window", "auth/expired");
            }
            const policy = this.authority.effectivePolicy();
            if (!policy || policy.mode !== "exclusive" || time.now < policy.issuedAt || time.now >= policy.expiresAt) {
                return this.denyBotDsh(signed.purpose, "mode", "instance/mode-blocked");
            }
            if (this.verified?.() !== true)
                return this.denyBotDsh(signed.purpose, "unverified", "authority/unavailable");
            // A bot-dsh lease is only 25 seconds. Policy revision also moves for unrelated
            // control updates, so a matching host grant stays valid until that grant changes.
            const member = policy.members.find(({ accountId }) => accountId === lease.accountId);
            const grant = policy.botHostGrants?.find(({ accountId, nodeId }) => accountId === lease.accountId && nodeId === lease.nodeId);
            if (signed.purpose === "bot-task-lease" && signed.payload.policyRevision !== policy.policyRevision) {
                return this.denyBotDsh(signed.purpose, "policy-revision", "permission/denied");
            }
            const grantReason = policy.hostId !== lease.hostId ? "host-id"
                : policy.hostStatus !== "enabled" ? "host-status"
                    : policy.hostApproval !== "approved" ? "host-approval"
                        : policy.exclusiveOwnerAccountId !== lease.accountId ? "owner"
                            : policy.hostEpoch !== lease.authEpoch.host ? "host-epoch"
                                : member?.status !== "enabled" ? "member"
                                    : !member || member.membershipEpoch !== lease.authEpoch.membership ? "membership-epoch"
                                        : !grant ? "grant-missing"
                                            : grant.grantEpoch !== lease.botHostGrantEpoch ? "grant-epoch"
                                                : grant.nodeKeyFingerprint !== lease.nodeKeyFingerprint ? "node-fingerprint"
                                                    : !isPlatformBase64url(grant.nodePublicKey, 32) || ed25519Fingerprint(grant.nodePublicKey) !== lease.nodeKeyFingerprint ? "node-key"
                                                        : grant.authEpoch.account !== lease.authEpoch.account || grant.authEpoch.host !== lease.authEpoch.host
                                                            || grant.authEpoch.membership !== lease.authEpoch.membership || grant.authEpoch.node !== lease.authEpoch.node ? "auth-epoch"
                                                            : null;
            if (grantReason || !grant)
                return this.denyBotDsh(signed.purpose, grantReason ?? "grant-missing", "permission/denied");
            const configMandatory = Boolean(this.botDsh.configMandatory || grant.configPolicy?.mandatory);
            return { admit: true, expiresInMs: Math.min(lease.expiresAt, policy.expiresAt) - time.now, grant, configMandatory };
        }
        catch {
            return this.denyBotDsh(signed.purpose, "exception", "authority/unavailable");
        }
    }
    denyBotDsh(purpose, reason, code) {
        console.warn(JSON.stringify({ component: "bot-dsh-admission", purpose, reason, hostId: this.hostId }));
        return { admit: false, code };
    }
    /** Re-authorize paired ordinary + config leases against applied policy and signing trust (CET-055). */
    recheckBotDshConfig(ordinary, configLease, ordinaryDigestHex) {
        const base = this.recheckBotDsh(ordinary);
        if (!base.admit)
            return base;
        try {
            if (!this.botDsh?.configLeaseError)
                return { admit: false, code: "permission/denied" };
            const time = this.time?.();
            if (!time?.trusted)
                return { admit: false, code: "auth/time-untrusted" };
            const err = this.botDsh.configLeaseError(configLease, time);
            if (err)
                return { admit: false, code: err };
            if (!checkConfigLeaseMatchesOrdinary(ordinary, configLease, ordinaryDigestHex)) {
                return { admit: false, code: "permission/denied" };
            }
            if (configLease.payload.hostId !== this.hostId || configLease.payload.hostPublicKey !== this.botDsh.hostPublicKey) {
                return { admit: false, code: "auth/invalid" };
            }
            if (time.now < configLease.payload.issuedAt || time.now >= configLease.payload.expiresAt) {
                return { admit: false, code: "auth/expired" };
            }
            // If policy mandates dispatch-config, the paired lease must match mandatory mode or wait for refresh.
            const expiresInMs = Math.min(base.expiresInMs, configLease.payload.expiresAt - time.now);
            return { admit: true, expiresInMs, grant: base.grant, configMandatory: Boolean(base.configMandatory || configLease.payload.enforcementMode === "mandatory") };
        }
        catch {
            return { admit: false, code: "authority/unavailable" };
        }
    }
    /** Capture a fence bound to a principal + entry for later re-checks. */
    fence(capture) {
        return () => {
            const decision = this.recheck(capture.principal);
            if (!decision.admit)
                throw new PlatformAdmissionError(decision.code);
            capture.connectionFence?.();
        };
    }
}
export class PlatformAdmissionError extends Error {
    code;
    constructor(code) {
        super(`platform admission denied: ${code}`);
        this.name = "PlatformAdmissionError";
        this.code = code;
    }
}
export async function runLifecycleStop(phases) {
    await phases.stopAdmission();
    try {
        await phases.drain();
        await phases.flush();
    }
    finally {
        await phases.close();
    }
}
