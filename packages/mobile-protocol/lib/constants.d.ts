export declare const PROTOCOL_VERSION: "mobile/v2";
/** Defaults announced in hello_ok.limits; the server may narrow them. */
export declare const DEFAULT_LIMITS: {
    readonly maxFrameBytes: number;
    readonly pingIntervalMs: 25000;
    readonly pongTimeoutMs: 10000;
    readonly idleTimeoutMs: 75000;
    readonly reqTimeoutMs: 15000;
    readonly maxInFlight: 16;
    readonly pendingRetentionMs: 3600000;
    /**
     * Attachment upload (protocol §5.10). `attachmentChunkBytes` is the RAW byte
     * count of one `attachment/chunk`; its base64 form plus the JSON envelope must
     * still fit the 256 KiB inbound frame ceiling (§2.4), so 96 KiB is the ceiling
     * the bridge accepts and the phone must never exceed the value it is given.
     */
    readonly attachmentMaxBytes: number;
    readonly attachmentChunkBytes: number;
    readonly attachmentMaxCount: 6;
    readonly attachmentTtlMs: number;
    /**
     * Deliverable file reads (protocol §5.11). `fileReadChunkBytes` is the RAW
     * byte count of one `file/read` window; its base64 form (~4/3) plus the JSON
     * envelope must fit the 1 MiB outbound frame ceiling with headroom, so 256 KiB
     * is the default cap under the 1 MiB bridge frame limit.
     */
    readonly fileReadChunkBytes: number;
    /** Whole-file cap: a deliverable larger than this is refused, never truncated. */
    readonly fileMaxBytes: number;
    /** Above this a text deliverable is download-only (no JS renderer). */
    readonly filePreviewMaxBytes: number;
    /** Per-connection concurrent `file/read` windows (maxInFlight is not enforced anywhere). */
    readonly fileReadMaxInFlight: 4;
    /** Cap on one `file/list` response. */
    readonly fileListMaxItems: 64;
};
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
export declare const BRIDGE_CAPABILITIES: readonly ["account/context/v1", "schedule/read", "schedule/history", "schedule/update", "schedule/delete", "schedule/pause", "schedule/resume", "schedule/run", "plugin/interactions/v1", "host/info", "notification/subscribe", "notification/pending", "workspace/list", "workspace/create", "workspace/rename", "workspace/remove", "control/catalog", "command/list", "command/execute", "skill/list", "session/settings/get", "session/settings/update", "session/list", "session/list/page", "session/search", "session/create", "session/rename", "session/fork", "session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder", "session/history", "session/attachment", "session/turn-diff", "session/send", "session/queue", "session/stop", "session/subscribe", "session/activity", "session/activity/history", "session/job/output", "session/job/kill", "session/projections", "session/goal/get", "session/goal/update", "session/assistantStream", "attachment", "pending/list", "approval", "question", "file", "file/preview", "file/resource", "device"];
/** Capability bit gating the attachment upload + prompt content surface. */
export declare const CAP_SESSION_GOAL_GET: "session/goal/get";
export declare const CAP_SESSION_GOAL_UPDATE: "session/goal/update";
export declare const CAP_ATTACHMENT: "attachment";
/** Capability bit gating the deliverable file read surface (protocol §5.11). */
export declare const CAP_FILE: "file";
/** Optional bounded Office PDF and declared-document resource extensions. */
export declare const CAP_FILE_PREVIEW: "file/preview";
export declare const CAP_FILE_RESOURCE: "file/resource";
export declare const FILE_PREVIEW_LIMITS: {
    readonly resourceMaxBytes: number;
    readonly maxBytes: number;
    readonly cacheMaxBytes: number;
    readonly cacheMaxEntries: 8;
    readonly cacheTtlMs: number;
    readonly maxPending: 2;
};
/** Capability bit gating the device tool channel (protocol §5.12). */
export declare const CAP_DEVICE: "device";
/** Optional extension: advertise only after the trusted controller is installed. */
export declare const CAP_DEVICE_CONTROL_V2: "device-control/v2";
/** Conservative wire ceilings, not claims about measured device/ROM support. */
export declare const DEVICE_CONTROL_LIMITS: {
    readonly artifactChunkBytes: number;
    readonly artifactMaxBytes: number;
    readonly imageMaxPixels: number;
    readonly imageMaxCount: 4;
    readonly maxOperationBytes: number;
    readonly maxInputTextChars: number;
    readonly maxListItems: 200;
};
/** Capability bit gating the workspace grouping surface (protocol §5.8). */
export declare const CAP_WORKSPACE_LIST: "workspace/list";
/** Host reference autocomplete is offered only on fixed-owner platform connections. */
export declare const CAP_SESSION_REFERENCES: "session/references/list";
export declare const SESSION_REFERENCE_LIMITS: {
    readonly queryChars: 512;
    readonly itemChars: 1536;
    readonly itemsPerSource: 20;
};
/** Optional host-wide, explicitly subscribed live notification stream. */
export declare const CAP_NOTIFICATION_SUBSCRIBE: "notification/subscribe";
/** Optional live-only pending reminder lifecycle. No subscription or replay. */
export declare const CAP_NOTIFICATION_PENDING: "notification/pending";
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
export declare const CAP_SESSION_QUEUE: "session/queue";
/** WebSocket close codes reused as bye.code (protocol.md §2.8). */
export declare const CLOSE_CODES: {
    readonly normal: 1000;
    readonly revoked: 4001;
    readonly versionUnsupported: 4002;
    readonly authFailed: 4003;
    readonly authTimeout: 4004;
    readonly superseded: 4005;
    readonly backpressure: 4006;
    readonly frameTooLarge: 4007;
    readonly idleTimeout: 4008;
    readonly hostRestart: 4009;
    readonly rateLimited: 4011;
    readonly tlsRequired: 4013;
};
/** Mobile->bridge frame limit; bridge->mobile limit is maxFrameBytes (1 MiB). */
export declare const MAX_INBOUND_FRAME_BYTES: number;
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
export declare const DEVICE_TOOL_RESULT_MAX_BYTES: number;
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
export declare const DEFAULT_SNAPSHOT_MAX_BYTES: number;
/** Nonce / challenge lifetime (protocol.md §3.3.1). */
export declare const CHALLENGE_TTL_MS = 30000;
/** Pair code lifetime and claimed-record idempotency window (protocol.md §3.2.1/§3.2.3). */
export declare const PAIR_CODE_TTL_MS = 60000;
export declare const PAIR_CLAIMED_RETENTION_MS = 120000;
export declare const PAIR_CLAIMING_TIMEOUT_MS = 30000;
export declare const PAIR_MAX_FAILURES_PER_MINUTE = 5;
/** Binding certificate default validity (protocol.md §3.2.2). */
export declare const BINDING_CERT_TTL_MS: number;
export declare const OUTBOUND_BUFFER_MAX_BYTES: number;
export declare const OUTBOUND_BUFFER_MAX_FRAMES = 2000;
export declare const MAX_CONNECTIONS_PER_HOST = 8;
