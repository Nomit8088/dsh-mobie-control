/**
 * Pure readiness classifier for the App single-account platform bootstrap (design item 17/18).
 *
 * The UI must NOT own a business state machine: it calls this helper with the facts it already
 * has and renders one discriminated status. Every distinct blocking cause is reported separately
 * so the App can show an actionable reason (approve / wait / grant / pick mode / renew / retry).
 */
import type { PlatformApproval, PlatformMode, PlatformStatus } from "@dsh-mobile/protocol";

export type PlatformAccountStatusKind =
  | "initializing"
  | "logged-out"
  | "reauthenticate"
  | "network-unreachable"
  | "missing-registration"
  | "pending-approval"
  | "registration-rejected"
  | "missing-instance"
  | "missing-member"
  | "member-disabled"
  | "missing-phone-grant"
  | "policy-pending"
  | "mode-blocked"
  | "lease-missing"
  | "lease-expired"
  | "action-unavailable"
  | "ready";

export interface PlatformAccountStatus {
  readonly kind: PlatformAccountStatusKind;
  /** Whether the App may perform business actions right now. */
  readonly ready: boolean;
  /** Whether the App should retry later (transient) rather than prompt the operator. */
  readonly retryable: boolean;
  /** Whether the operator must sign in again. */
  readonly reauth: boolean;
}

export interface PlatformRegistrationFact {
  readonly approval: PlatformApproval;
}

export interface PlatformInstanceFact {
  readonly approval: PlatformApproval;
  readonly mode: PlatformMode | null;
  readonly exclusiveOwnerAccountId: string | null;
  readonly pendingModeOperationId: string | null;
}

export interface PlatformMembershipFact {
  readonly status: PlatformStatus;
}

export interface PlatformGrantFact {
  readonly status: PlatformStatus;
}

export interface PlatformPolicyFact {
  readonly policyRevision: number;
  readonly appliedRevision: number;
  /** True while the confirmed mode/policy revision is still being reconciled by the host. */
  readonly unconfirmed: boolean;
}

export interface PlatformLeaseFact {
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface PlatformAccountStatusInput {
  readonly now: number;
  readonly hasNetwork: boolean;
  readonly hasSession: boolean;
  /** Absolute (30-day) login expiry already passed, or a refresh was rejected. */
  readonly sessionExpired: boolean;
  readonly accountId: string | null;
  readonly registration: PlatformRegistrationFact | null;
  readonly instance: PlatformInstanceFact | null;
  readonly membership: PlatformMembershipFact | null;
  readonly phoneGrant: PlatformGrantFact | null;
  readonly policy: PlatformPolicyFact | null;
  readonly lease: PlatformLeaseFact | null;
  /** True when the App currently holds an action capability for this scope. */
  readonly hasActionCapability: boolean;
  /** True while the first bootstrap facts are still loading. */
  readonly initializing?: boolean;
}

function blocked(kind: PlatformAccountStatusKind, extra: Partial<PlatformAccountStatus> = {}): PlatformAccountStatus {
  return { kind, ready: false, retryable: false, reauth: false, ...extra };
}

/**
 * Ordered discrimination. Every fact that can block the closed loop gets its own status so the
 * UI never has to infer a cause from a generic failure.
 */
export function decidePlatformAccountStatus(input: PlatformAccountStatusInput): PlatformAccountStatus {
  if (input.initializing === true) return blocked("initializing", { retryable: true });
  if (!input.hasNetwork) return blocked("network-unreachable", { retryable: true });
  if (!input.hasSession) return blocked("logged-out", { reauth: true });
  if (input.sessionExpired) return blocked("reauthenticate", { reauth: true });

  if (input.registration === null) return blocked("missing-registration");
  if (input.registration.approval === "pending") return blocked("pending-approval", { retryable: true });
  if (input.registration.approval === "rejected") return blocked("registration-rejected");

  if (input.instance === null) return blocked("missing-instance");
  if (input.instance.approval === "pending") return blocked("pending-approval", { retryable: true });

  if (input.membership === null) return blocked("missing-member");
  if (input.membership.status !== "enabled") return blocked("member-disabled");

  if (input.phoneGrant === null) return blocked("missing-phone-grant");
  if (input.phoneGrant.status !== "enabled") return blocked("missing-phone-grant");

  if (input.instance.mode === null || input.instance.pendingModeOperationId !== null
    || (input.policy !== null && (input.policy.unconfirmed || input.policy.appliedRevision < input.policy.policyRevision))) {
    return blocked("policy-pending", { retryable: true });
  }

  if (input.instance.mode === "exclusive" && input.instance.exclusiveOwnerAccountId !== null
    && input.accountId !== null && input.instance.exclusiveOwnerAccountId !== input.accountId) {
    return blocked("mode-blocked");
  }

  if (input.lease === null) return blocked("lease-missing", { retryable: true });
  if (input.lease.expiresAt <= input.now) return blocked("lease-expired", { retryable: true });

  if (!input.hasActionCapability) return blocked("action-unavailable", { retryable: true });

  return { kind: "ready", ready: true, retryable: false, reauth: false };
}

export function platformStatusIsReady(status: PlatformAccountStatus): boolean {
  return status.ready;
}

export function platformStatusNeedsReauthentication(status: PlatformAccountStatus): boolean {
  return status.reauth;
}
