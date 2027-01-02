/** Shared protocol constants and capabilities (see docs/shared/protocol.md). */
import { SCHEDULE_CAPABILITIES } from "./schedules.ts";
import { CAP_PLUGIN_INTERACTIONS } from "./plugin-interactions.ts";
import { CAP_DEV_PREVIEW } from "./dev-preview.ts";
import { CAP_FORGE_REVIEW } from "./forge.ts";
import { CAP_TERMINAL } from "./terminal.ts";
import { CAP_SESSION_RESUME } from "./session-resume.ts";

/** Defaults announced for connection limits; the bridge may narrow them. */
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
  /**
   * Deliverable file reads (protocol §5.11). `fileReadChunkBytes` is the RAW
   * byte count of one `file/read` window; its base64 form (~4/3) plus the JSON
   * envelope must fit the 1 MiB outbound frame ceiling with headroom, so 256 KiB
   * is the default cap under the 1 MiB bridge frame limit.
   */
  fileReadChunkBytes: 256 * 1024,
  /** Whole-file cap: a deliverable larger than this is refused, never truncated. */
  fileMaxBytes: 64 * 1024 * 1024,
  /** Above this a text deliverable is download-only (no JS renderer). */
  filePreviewMaxBytes: 8 * 1024 * 1024,
  /** Per-connection concurrent `file/read` windows (maxInFlight is not enforced anywhere). */
  fileReadMaxInFlight: 4,
  /** Cap on one `file/list` response. */
  fileListMaxItems: 64,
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
  fileReadChunkBytes: number;
  fileMaxBytes: number;
  filePreviewMaxBytes: number;
  fileReadMaxInFlight: number;
  fileListMaxItems: number;
}

/**
 * Capabilities the bridge advertises in hello_ok (intersection with client caps).
 *
 * `workspace/list` is conditional (protocol §3.5): it appears only when the Host
 * actually composes a workspace controller. Phones MUST fall back to a flat
 * session list when it is absent; they must not treat that as an error.
 */
export const BRIDGE_CAPABILITIES = [
  ...SCHEDULE_CAPABILITIES,
  CAP_PLUGIN_INTERACTIONS,
  "host/info",
  "notification/subscribe",
  "notification/pending",
  "workspace/list",
  "workspace/create",
  "workspace/rename",
  "workspace/remove",
  "workspace/git-diff",
  "workspace/tree",
  CAP_DEV_PREVIEW,
  CAP_FORGE_REVIEW,
  CAP_TERMINAL,
  "control/catalog",
  /** Host slash-command catalog for the current session. Conditional. */
  "command/list",
  /** Execute one catalogued host command. Conditional; same gate as command/list. */
  "command/execute",
  /** User-invocable skill names for the current session. Conditional. No skill bodies. */
  "skill/list",
  "session/settings/get",
  "session/settings/update",
  "session/list",
  /** Scoped snapshot pagination; older phones keep using the full list. */
  "session/list/page",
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
  "session/attachment",
  "session/turn-diff",
  "session/send",
  /** Pending-inbox mutation (protocol §5.13). Conditional: see CAP_SESSION_QUEUE. */
  "session/queue",
  "session/stop",
  "session/subscribe",
  CAP_SESSION_RESUME,
  "session/activity",
  "session/activity/history",
  "session/activity/send",
  "session/timeline/get",
  "session/timeline/update",
  "session/team/get",
  "session/team/update",
  "session/job/output",
  "session/job/kill",
  "session/projections",
  "session/goal/get",
  "session/goal/update",
  "session/assistantStream",
  "attachment",
  "pending/list",
  "pending/interaction-key",
  "approval",
  "question",
  /** Deliverable file preview/download surface (protocol §5.11). */
  "file",
  "file/preview",
  "file/resource",
  /** Device tool channel (protocol §5.12): DSH tools executing on the phone. */
  "device",
] as const;

/** Capability bit gating the attachment upload + prompt content surface. */
export const CAP_SESSION_GOAL_GET = "session/goal/get" as const;
export const CAP_SESSION_GOAL_UPDATE = "session/goal/update" as const;

export const CAP_ATTACHMENT = "attachment" as const;
/** Optional capability: Bridge emits stable non-reusable `interactionKey` on pending frames/items for cross-channel correlation. */
export const CAP_PENDING_INTERACTION_KEY = "pending/interaction-key" as const;

/** Capability bit gating the deliverable file read surface (protocol §5.11). */
export const CAP_FILE = "file" as const;
/** Optional bounded Office PDF and declared-document resource extensions. */
export const CAP_FILE_PREVIEW = "file/preview" as const;
export const CAP_FILE_RESOURCE = "file/resource" as const;
export const FILE_PREVIEW_LIMITS = {
  resourceMaxBytes: 4 * 1024 * 1024,
  maxBytes: 64 * 1024 * 1024,
  cacheMaxBytes: 64 * 1024 * 1024,
  cacheMaxEntries: 8,
  cacheTtlMs: 5 * 60_000,
  maxPending: 2,
} as const;

/** Capability bit gating the device tool channel (protocol §5.12). */
export const CAP_DEVICE = "device" as const;

/** Optional extension: advertise only after the trusted controller is installed. */
export const CAP_DEVICE_CONTROL_V2 = "device-control/v2" as const;

/** Conservative wire ceilings, not claims about measured device/ROM support. */
export const DEVICE_CONTROL_LIMITS = {
  artifactChunkBytes: 64 * 1024,
  artifactMaxBytes: 8 * 1024 * 1024,
  imageMaxPixels: 16 * 1024 * 1024,
  imageMaxCount: 4,
  maxOperationBytes: 64 * 1024,
  maxInputTextChars: 16 * 1024,
  maxListItems: 200,
} as const;

/** Capability bit gating the workspace grouping surface (protocol §5.8). */
export const CAP_WORKSPACE_LIST = "workspace/list" as const;

/** Host reference autocomplete is offered only on fixed-owner platform connections. */
export const CAP_SESSION_REFERENCES = "session/references/list" as const;
export const SESSION_REFERENCE_LIMITS = { queryChars: 512, itemChars: 1536, itemsPerSource: 20 } as const;

/** Optional host-wide, explicitly subscribed live notification stream. */
export const CAP_NOTIFICATION_SUBSCRIBE = "notification/subscribe" as const;
/** Optional live-only pending reminder lifecycle. No subscription or replay. */
export const CAP_NOTIFICATION_PENDING = "notification/pending" as const;

/**
 * Capability bit gating pending-inbox mutation (protocol §5.13).
 *
 * Conditional on the Host actually exposing `sessionController.updateQueue`: a
 * host that predates it must NOT advertise this bit, so the phone hides the
 * remove/steer affordances instead of calling a method that would answer
 * `protocol/unknown-method`.
 *
 * The queue VIEW is not gated on this bit — it is derived from the `inbox`
 * projection, which the phone already reads through `session/projections`. That
 * is what lets an older host still show an honest read-only queue.
 */
export const CAP_SESSION_QUEUE = "session/queue" as const;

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
  rateLimited: 4011,
  tlsRequired: 4013,
} as const;

/** Mobile->bridge frame limit; bridge->mobile limit is maxFrameBytes (1 MiB). */
export const MAX_INBOUND_FRAME_BYTES = 256 * 1024;

/**
 * Device tool payload budget in **raw** bytes (protocol §5.12.3), shared by both
 * ends so neither side invents its own figure.
 *
 * It bounds two symmetric payloads: a `device/tool/result` value travelling
 * phone→bridge, and the base64 `data` of a `fs.write` call travelling
 * bridge→phone. Both cross a transport that closes the connection on an
 * over-limit frame (`transport/frame-too-large` is fatal), so an over-budget
 * payload must be REFUSED BY THE SENDER before any frame is built — a silent
 * truncation would read as a complete result.
 *
 * 180 KiB raw encodes to ~240 KiB of base64, which stays under
 * {@link MAX_INBOUND_FRAME_BYTES} even after the JSON envelope; both ends check
 * the raw count (never the encoded length) so the figure means the same thing
 * on the wire and in the audit log.
 */
export const DEVICE_TOOL_RESULT_MAX_BYTES = 180 * 1024;

/**
 * Default byte budget for the OPENING `session/subscribe` snapshot
 * (protocol.md §5.8.2).
 *
 * Deliberately far below `maxFrameBytes`: the frame ceiling only says what one
 * frame may weigh, while opening a session is interactive. A 50-message window
 * of real conversation routinely reaches ~1 MiB, and moving that over a
 * cellular path makes the open take seconds — the reported "tapping a
 * session hangs for a second or two". 192 KiB keeps a healthy recent window
 * (dozens of ordinary messages) while capping the worst case; the trimmed
 * prefix is recoverable through `session/history`, which the phone already pages
 * with when the user scrolls back.
 */
export const DEFAULT_SNAPSHOT_MAX_BYTES = 192 * 1024;

export const OUTBOUND_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
export const OUTBOUND_BUFFER_MAX_FRAMES = 2000;
export const MAX_CONNECTIONS_PER_HOST = 8;
