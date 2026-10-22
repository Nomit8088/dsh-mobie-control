/** Frozen mobile/v1 constants (see docs/protocol.md §2–§4). */

export const PROTOCOL_VERSION = "mobile/v1" as const;

/** Defaults announced in hello_ok.limits; the server may narrow them. */
export const DEFAULT_LIMITS = {
  maxFrameBytes: 1024 * 1024,
  pingIntervalMs: 25_000,
  pongTimeoutMs: 10_000,
  idleTimeoutMs: 75_000,
  reqTimeoutMs: 15_000,
  maxInFlight: 16,
  pendingRetentionMs: 3_600_000,
  /**
   * Attachment upload (protocol §5.10). `attachmentChunkBytes` is the RAW byte
   * count of one `attachment/chunk`; its base64 form plus the JSON envelope must
   * still fit the 256 KiB inbound frame ceiling (§2.4), so 96 KiB is the ceiling
   * the bridge accepts and the phone must never exceed the value it is given.
   */
  attachmentMaxBytes: 20 * 1024 * 1024,
  attachmentChunkBytes: 96 * 1024,
  attachmentMaxCount: 6,
  attachmentTtlMs: 30 * 60_000,
} as const;

export interface Limits {
  maxFrameBytes: number;
  pingIntervalMs: number;
  pongTimeoutMs: number;
  idleTimeoutMs: number;
  reqTimeoutMs: number;
  maxInFlight: number;
  pendingRetentionMs: number;
  attachmentMaxBytes: number;
  attachmentChunkBytes: number;
  attachmentMaxCount: number;
  attachmentTtlMs: number;
}

/**
 * Capabilities the bridge advertises in hello_ok (intersection with client caps).
 *
 * `workspace/list` is conditional (protocol §3.5): it appears only when the Host
 * actually composes a workspace controller. Phones MUST fall back to a flat
 * session list when it is absent; they must not treat that as an error.
 */
export const BRIDGE_CAPABILITIES = [
  "host/info",
  "workspace/list",
  "workspace/create",
  "workspace/rename",
  "workspace/remove",
  "control/catalog",
  "session/settings/get",
  "session/settings/update",
  "session/list",
  "session/search",
  "session/create",
  "session/rename",
  "session/fork",
  /**
   * Session organization (protocol §5.8.2/§5.8.4). All five are conditional:
   * the archived and pin sets belong to the Workspace registry, so a host
   * without one must not advertise them and the phone must hide the matching
   * affordances (archive/pin) instead of calling a dead method.
   */
  "session/archive",
  "session/unarchive",
  "session/pin",
  "session/unpin",
  "session/reorder",
  "session/history",
  "session/send",
  "session/stop",
  "session/subscribe",
  "session/activity",
  "session/activity/history",
  "session/job/output",
  "session/job/kill",
  "session/projections",
  "session/assistantStream",
  "attachment",
  "pending/list",
  "approval",
  "question",
] as const;

/** Capability bit gating the attachment upload + prompt content surface. */
export const CAP_ATTACHMENT = "attachment" as const;

/** Capability bit gating the workspace grouping surface (protocol §5.8). */
export const CAP_WORKSPACE_LIST = "workspace/list" as const;

/** WebSocket close codes reused as bye.code (protocol.md §2.8). */
export const CLOSE_CODES = {
  normal: 1000,
  revoked: 4001,
  versionUnsupported: 4002,
  authFailed: 4003,
  authTimeout: 4004,
  superseded: 4005,
  backpressure: 4006,
  frameTooLarge: 4007,
  idleTimeout: 4008,
  hostRestart: 4009,
  relayAuthSyncRequired: 4010,
  rateLimited: 4011,
  gatewayLinkRejected: 4012,
  tlsRequired: 4013,
} as const;

/** Mobile->bridge frame limit; bridge->mobile limit is maxFrameBytes (1 MiB). */
export const MAX_INBOUND_FRAME_BYTES = 256 * 1024;

/**
 * Default byte budget for the OPENING `session/subscribe` snapshot
 * (protocol.md §5.8.2).
 *
 * Deliberately far below `maxFrameBytes`: the frame ceiling only says what one
 * frame may weigh, while opening a session is interactive. A 50-message window
 * of real conversation routinely reaches ~1 MiB, and moving that over a
 * cellular/relay path makes the open take seconds — the reported "tapping a
 * session hangs for a second or two". 192 KiB keeps a healthy recent window
 * (dozens of ordinary messages) while capping the worst case; the trimmed
 * prefix is recoverable through `session/history`, which the phone already pages
 * with when the user scrolls back.
 */
export const DEFAULT_SNAPSHOT_MAX_BYTES = 192 * 1024;

/** Nonce / challenge lifetime (protocol.md §3.3.1). */
export const CHALLENGE_TTL_MS = 30_000;

/** Pair code lifetime and claimed-record idempotency window (protocol.md §3.2.1/§3.2.3). */
export const PAIR_CODE_TTL_MS = 60_000;
export const PAIR_CLAIMED_RETENTION_MS = 120_000;
export const PAIR_CLAIMING_TIMEOUT_MS = 30_000;
export const PAIR_MAX_FAILURES_PER_MINUTE = 5;

/** Binding certificate default validity (protocol.md §3.2.2). */
export const BINDING_CERT_TTL_MS = 180 * 24 * 60 * 60 * 1000;

export const OUTBOUND_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
export const OUTBOUND_BUFFER_MAX_FRAMES = 2000;
export const MAX_CONNECTIONS_PER_HOST = 8;
