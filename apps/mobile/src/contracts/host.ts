/**
 * Host binding + per-host partition contracts (docs/archive/design/native-mobile-remote-design.md
 * §4.5, §5.2; docs/shared/protocol.md §2.3, §6.6).
 *
 * The App may be paired with several computers, but only one mobile/v1
 * connection is active at a time (protocol §2.6). All per-host state — credentials,
 * cached sessions, chat windows, pending cards, assistant stream — is partitioned
 * by `hostId`; switching hosts disconnects the old binding first.
 */
import type { SignedBindingCertificate } from "@dsh-mobile/protocol";

export interface HostBinding {
  hostId: string;
  hostName: string;
  /** Phone-local home-list preference; omitted and false both mean visible. */
  hidden?: boolean;
  platform: string;
  dshVersion?: string;
  bridgeVersion?: string;
  /** wss://<lan-ip>:<port>/mobile/v1 as announced by the pairing QR. */
  wsUrl: string;
  /** base64url(sha256(SPKI DER)) of the bridge TLS certificate. */
  tlsFp: string;
  /** base64url raw 32-byte host Ed25519 public key (trust anchor from the QR). */
  hostPubKey: string;
  bindingId: string;
  role: "operator";
  authEpoch: number;
  /** Host-signed binding certificate (public data; still stored encrypted). */
  certificate: SignedBindingCertificate;
  addedAt: number;
  lastSeenAt?: number;
  lastUsedAt?: number;
  /** Optional P3 Gateway WSS URL (`wss://host:port`), never used as pairing `wsUrl`. */
  gatewayUrl?: string;
  /** Optional P3 Gateway SPKI pin (base64url SHA-256). */
  gatewayPin?: string;
  /** Preferred dial: LAN first unless explicitly `"relay"`. */
  preferredTransport?: "lan" | "relay";
}

export function hostHasGateway(host: Pick<HostBinding, "gatewayUrl" | "gatewayPin">): boolean {
  return (
    typeof host.gatewayUrl === "string" &&
    host.gatewayUrl.length > 0 &&
    typeof host.gatewayPin === "string" &&
    host.gatewayPin.length > 0
  );
}

/** Observed facts for the current connection only; absent measurements remain unknown. */
export interface ConnectionDiagnostics {
  transport?: "lan" | "relay";
  /** Local dial start through authenticated hello, including a failed first route. */
  connectDurationMs?: number;
  /** Application heartbeat round trip; includes peer scheduling, not a network-only ping. */
  roundTripMs?: number;
  fallbackReason?: "lan_timeout" | "lan_failed" | "relay_timeout" | "relay_failed";
}

/** Connection lifecycle as surfaced to the UI. */
export type ConnectionPhase =
  | { kind: "offline" }
  | { kind: "connecting"; attempt: number }
  | { kind: "handshaking" }
  | { kind: "ready"; generation: number; hostBootId: string; since: number }
  | { kind: "reconnecting"; attempt: number; nextRetryInMs: number; lastCloseCode?: number; lastReason?: string }
  | { kind: "revoked"; reason: string }
  | { kind: "fatal"; code?: string; message: string };

/** Per-host ephemeral state that must never leak across hosts. */
export interface HostRuntimeState {
  sessions: import("@dsh-mobile/protocol").SessionSummary[];
  sessionsLoadedAt?: number;
  /** Chat/view state per sessionId is owned by the chat store. */
  subscriptions: Record<string, string>;
  pendingRevision: number;
  pending: Record<string, import("@dsh-mobile/protocol").PendingItem>;
  /** Last connection generation accepted for this host connection. */
  generation?: number;
  hostBootId?: string;
}

export type HostBindingPatch = Partial<Pick<HostBinding,
  "hostName" | "hidden" | "preferredTransport" | "gatewayUrl" | "gatewayPin" | "lastSeenAt" | "lastUsedAt"
>>;

export interface HostStore {
  list(): Promise<HostBinding[]>;
  get(hostId: string): Promise<HostBinding | null>;
  /** Re-pairing may retain local preferences only for the same host public key. */
  upsert(host: HostBinding, preservePreferences?: boolean): Promise<void>;
  /** Patch an existing exact binding; never recreate a missing or replaced one. */
  update(hostId: string, bindingId: string, patch: HostBindingPatch): Promise<HostBinding | null>;
  /** A supplied binding id refuses a late deletion of a replacement pairing. */
  remove(hostId: string, bindingId?: string): Promise<void>;
  /**
   * Rewrite the saved computer order. `hostIds` is the **complete** new order —
   * every paired host id, exactly once, in the sequence `list()` must return from
   * now on. Implementations must reject anything that is not a permutation of the
   * stored set, so a reorder can never drop a computer or invent an unknown one.
   */
  reorder(hostIds: string[]): Promise<void>;
  /** Current selected host id (null when none). */
  getCurrentHostId(): Promise<string | null>;
  setCurrentHostId(hostId: string | null): Promise<void>;
}
