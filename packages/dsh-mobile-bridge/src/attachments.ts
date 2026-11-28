/**
 * Host-side attachment staging for the `/mobile/v3` business connection (docs/shared/protocol.md §5.10).
 *
 * The phone never sends attachment bytes inside `session/send`: it streams them
 * with `attachment/begin|chunk|commit` and then cites the bridge-minted
 * `attachmentId` from an image/file prompt part. This service owns that staging
 * area:
 *
 *  - bytes are scoped to one authenticated device + binding and one session;
 *  - a staged upload is resumable after a dropped connection (`begin` is
 *    idempotent and returns `nextIndex`);
 *  - memory is bounded (per attachment, per prompt, and globally) so a phone
 *    cannot make the host pin unbounded buffers;
 *  - images stay in memory as canonical base64 until they expire; files are
 *    handed to the DSH Host `fileUploads` service at `commit` time and only the
 *    returned `receiptId` is retained.
 *
 * The class is deliberately free of DSH imports (the `fileUploads` dependency is
 * a structural interface) and of ambient time, so tests can drive it with a fake
 * clock and a fake upload service.
 */
import {
  BridgeError,
  base64Decode,
  base64Encode,
  b64urlEncode,
  randomBytes,
  DEFAULT_LIMITS,
  type AttachmentKind,
  type ImageMediaType,
  type SendContentPart,
  type UploadedAttachment,
} from "@dsh-mobile/protocol";
import { mapUpstreamError, type DsPromptContentPart } from "./sessions.ts";

/** The authenticated connection identity every attachment operation is scoped to. */
export interface AttachmentScope {
  /** Device id from the verified `hello` frame. */
  deviceId: string;
  /** Binding id from the verified `hello` frame. */
  bindingId: string;
  accountId?: string;
  authorize?: (sessionId: string) => void;
}

/**
 * Structural view of the DSH Host `fileUploads` service. We intentionally do not
 * import `@deepseek-ai/*` packages by name: the bridge must keep loading on DSH
 * versions whose type layout differs, and only the shape used here is required.
 */
export interface FileUploadsLike {
  uploadStream(input: {
    sessionId: string;
    data: AsyncIterable<Uint8Array>;
    name?: string;
  }): Promise<{ receiptId: string; file?: unknown }>;
}

export interface AttachmentLimits {
  /** Largest raw byte length a single attachment may declare. */
  maxBytes: number;
  /** Largest raw byte count accepted in one `attachment/chunk`. */
  chunkBytes: number;
  /** Largest number of image/file parts one prompt may cite. */
  maxCount: number;
  /** Lifetime of a staged upload and of a committed attachment. */
  ttlMs: number;
}

export interface AttachmentServiceOptions {
  /** Host `fileUploads`; absent on profiles that compose no attachment service. */
  fileUploads?: FileUploadsLike;
  /** Protocol limits; defaults to `DEFAULT_LIMITS`. */
  limits?: Partial<AttachmentLimits>;
  /** Injectable clock (tests). */
  now?: () => number;
  /** Concurrent in-progress uploads cap (staged records). Default 24. */
  maxActiveUploads?: number;
  /** Total reserved memory across staged + committed images. Default 64 MiB. */
  maxStagedBytes?: number;
  /** How long an expired record is kept so clients get `attachment/expired`. */
  expiryGraceMs?: number;
  /** Injectable id generator (tests). Must return `att_` + URL-safe chars. */
  newAttachmentId?: () => string;
  /** Diagnostics only: ids and byte counts, never payload bytes. */
  log?: (level: "info" | "warn", message: string) => void;
}

export interface BeginAttachmentArgs {
  uploadId: string;
  sessionId: string;
  kind: AttachmentKind;
  name?: string;
  mediaType?: ImageMediaType;
  byteLength: number;
}

export interface BeginAttachmentValue {
  uploadId: string;
  received: number;
  nextIndex: number;
  chunkBytes: number;
  expiresAt: number;
}

export interface ChunkAttachmentArgs {
  uploadId: string;
  index: number;
  data: string;
}

export interface ChunkAttachmentValue {
  received: number;
  nextIndex: number;
}

export interface ResolvePromptArgs {
  sessionId: string;
  content: readonly SendContentPart[];
}

type UploadState = "staged" | "committed" | "expired";

interface UploadRecord {
  accountId?: string;
  /** Key in `uploads`: scope key + uploadId. */
  key: string;
  uploadId: string;
  deviceId: string;
  bindingId: string;
  sessionId: string;
  kind: AttachmentKind;
  /** Display name; defaulted for images/files when `begin` omitted it. */
  name: string;
  /** Whether the caller supplied a name (image prompt parts omit the default). */
  nameProvided: boolean;
  mediaType?: ImageMediaType;
  byteLength: number;
  chunks: Uint8Array[];
  received: number;
  nextIndex: number;
  /** Raw base64 of the last accepted chunk, for the identical-retry rule. */
  lastChunkText?: string;
  expiresAt: number;
  state: UploadState;
  /** True while `byteLength` counts against `reservedBytes`. */
  reserved: boolean;
  attachmentId?: string;
  receiptId?: string;
  /** Canonical base64 kept for image prompt parts. */
  imageBase64?: string;
  committed?: UploadedAttachment;
  commitInFlight?: Promise<UploadedAttachment>;
  /** Set when abort raced with an in-flight commit; the result is discarded. */
  aborted?: boolean;
}

const URL_SAFE_ID = /^[A-Za-z0-9._-]{8,128}$/;
const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const DEFAULT_MAX_ACTIVE_UPLOADS = 24;
const DEFAULT_MAX_STAGED_BYTES = 64 * 1024 * 1024;
const DEFAULT_EXPIRY_GRACE_MS = 10 * 60_000;
/** File names are display metadata; never let a path or control chars through. */
const MAX_NAME_LENGTH = 255;

function invalidArgs(message: string): BridgeError {
  return new BridgeError("protocol/args-invalid", message);
}

/**
 * Reduce a client display name to a single safe path segment. The phone may
 * hand over a provider path (`content://…/IMG_1.jpg`) or a filename with
 * separators; DSH expects a display name, and the bridge must never treat it as
 * a host path (protocol §5.10.4).
 */
function sanitizeDisplayName(value: string): string | undefined {
  const base = value.split(/[/\\]/).pop() ?? value;
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return undefined;
  return cleaned.length > MAX_NAME_LENGTH ? cleaned.slice(0, MAX_NAME_LENGTH) : cleaned;
}

function defaultName(kind: AttachmentKind, mediaType: ImageMediaType | undefined): string {
  if (kind === "image") {
    const extension = mediaType === "image/jpeg" ? "jpg" : (mediaType ?? "image/png").slice("image/".length);
    return "image." + extension;
  }
  return "attachment";
}

function keyFor(scope: AttachmentScope, uploadId: string): string {
  return JSON.stringify([scope.accountId ?? null, scope.deviceId, scope.bindingId, uploadId]);
}

function concatChunks(chunks: readonly Uint8Array[], byteLength: number): Uint8Array {
  const out = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function* chunksAsIterable(chunks: readonly Uint8Array[], authorize: () => void): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) { authorize(); yield chunk; }
  authorize();
}

export class AttachmentService {
  private readonly fileUploads: FileUploadsLike | undefined;
  private readonly limits: AttachmentLimits;
  private readonly now: () => number;
  private readonly maxActiveUploads: number;
  private readonly maxStagedBytes: number;
  private readonly expiryGraceMs: number;
  private readonly newAttachmentId: () => string;
  private readonly log: (level: "info" | "warn", message: string) => void;

  /** uploadId lookups, keyed by device + binding + uploadId. */
  private readonly uploads = new Map<string, UploadRecord>();
  /** prompt lookups by bridge-minted attachment id (includes expired tombstones). */
  private readonly attachmentIds = new Map<string, UploadRecord>();
  /** Declared byte lengths reserved by staged uploads and committed images. */
  private reservedBytes = 0;
  private disposed = false;

  constructor(options: AttachmentServiceOptions = {}) {
    this.fileUploads = options.fileUploads;
    this.limits = {
      maxBytes: options.limits?.maxBytes ?? DEFAULT_LIMITS.attachmentMaxBytes,
      chunkBytes: options.limits?.chunkBytes ?? DEFAULT_LIMITS.attachmentChunkBytes,
      maxCount: options.limits?.maxCount ?? DEFAULT_LIMITS.attachmentMaxCount,
      ttlMs: options.limits?.ttlMs ?? DEFAULT_LIMITS.attachmentTtlMs,
    };
    this.now = options.now ?? Date.now;
    this.maxActiveUploads = options.maxActiveUploads ?? DEFAULT_MAX_ACTIVE_UPLOADS;
    this.maxStagedBytes = options.maxStagedBytes ?? DEFAULT_MAX_STAGED_BYTES;
    this.expiryGraceMs = options.expiryGraceMs ?? DEFAULT_EXPIRY_GRACE_MS;
    this.newAttachmentId = options.newAttachmentId ?? (() => "att_" + b64urlEncode(randomBytes(16)));
    this.log = options.log ?? (() => undefined);
  }

  /**
   * True when this host can serve the whole attachment surface. Images are
   * staged locally and do not need `fileUploads`, but the capability gates both
   * kinds, so a profile without the service must not advertise it.
   */
  get available(): boolean {
    return this.fileUploads !== undefined;
  }

  /** Protocol limit advertised in `hello_ok.limits.attachmentChunkBytes`. */
  get chunkBytes(): number {
    return this.limits.chunkBytes;
  }

  /** Number of staged (not yet committed) uploads; diagnostics/tests. */
  get activeUploadCount(): number {
    let count = 0;
    for (const record of this.uploads.values()) if (record.state === "staged") count += 1;
    return count;
  }

  /** Reserved bytes across staged uploads and committed images; diagnostics/tests. */
  get reservedByteCount(): number {
    return this.reservedBytes;
  }

  /**
   * Start or resume one upload (protocol §5.10.2). Repeating the call with the
   * same uploadId, scope and parameters is idempotent; any identity mismatch is
   * `attachment/conflict` so a stale retry cannot capture another upload.
   */
  begin(args: BeginAttachmentArgs, scope: AttachmentScope): BeginAttachmentValue {
    this.assertUsable();
    this.assertScope(scope);
    this.sweep();
    const uploadId = this.requireUploadId(args.uploadId);
    const sessionId = requireNonEmptyString(args.sessionId, "sessionId");
    scope.authorize?.(sessionId);
    if (args.kind !== "image" && args.kind !== "file") throw invalidArgs("kind must be image or file");
    const byteLength = requireByteLength(args.byteLength);
    if (byteLength > this.limits.maxBytes) throw new BridgeError("attachment/too-large", "attachment exceeds attachmentMaxBytes");
    const mediaType = this.resolveMediaType(args.kind, args.mediaType);
    if (args.name !== undefined && typeof args.name !== "string") throw invalidArgs("name must be a string");
    const sanitized = args.name === undefined ? undefined : sanitizeDisplayName(args.name);
    const nameProvided = sanitized !== undefined;
    const name = sanitized ?? defaultName(args.kind, mediaType);

    const key = keyFor(scope, uploadId);
    const existing = this.uploads.get(key);
    if (existing !== undefined) {
      scope.authorize?.(existing.sessionId);
      if (existing.state === "expired") throw new BridgeError("attachment/expired");
      if (existing.state === "committed") throw new BridgeError("attachment/conflict", "upload already committed");
      if (
        existing.sessionId !== sessionId ||
        existing.kind !== args.kind ||
        existing.byteLength !== byteLength ||
        existing.mediaType !== mediaType ||
        existing.name !== name
      ) {
        throw new BridgeError("attachment/conflict", "uploadId already belongs to different upload parameters");
      }
      return {
        uploadId,
        received: existing.received,
        nextIndex: existing.nextIndex,
        chunkBytes: this.limits.chunkBytes,
        expiresAt: existing.expiresAt,
      };
    }

    if (this.activeUploadCount >= this.maxActiveUploads) {
      throw new BridgeError("attachment/too-large", "too many concurrent attachment uploads");
    }
    if (this.reservedBytes + byteLength > this.maxStagedBytes) {
      throw new BridgeError("attachment/too-large", "host attachment staging memory is full");
    }

    const record: UploadRecord = {
      key,
      uploadId,
      deviceId: scope.deviceId,
      bindingId: scope.bindingId,
      ...(scope.accountId === undefined ? {} : { accountId: scope.accountId }),
      sessionId,
      kind: args.kind,
      name,
      nameProvided,
      ...(mediaType === undefined ? {} : { mediaType }),
      byteLength,
      chunks: [],
      received: 0,
      nextIndex: 0,
      expiresAt: this.now() + this.limits.ttlMs,
      state: "staged",
      reserved: true,
    };
    this.uploads.set(key, record);
    this.reservedBytes += byteLength;
    return {
      uploadId,
      received: 0,
      nextIndex: 0,
      chunkBytes: this.limits.chunkBytes,
      expiresAt: record.expiresAt,
    };
  }

  /**
   * Append one chunk. `index` must equal the served `nextIndex`; re-sending the
   * previous index with byte-identical base64 returns the current progress
   * instead of failing, so a response lost on the wire is retried safely.
   */
  chunk(args: ChunkAttachmentArgs, scope: AttachmentScope): ChunkAttachmentValue {
    this.assertUsable();
    this.assertScope(scope);
    this.sweep();
    const uploadId = this.requireUploadId(args.uploadId);
    const index = requireChunkIndex(args.index);
    const record = this.requireRecord(uploadId, scope);
    if (record.state === "expired") throw new BridgeError("attachment/expired");
    if (record.state !== "staged") throw new BridgeError("attachment/invalid-chunk", "upload is already committed");
    if (typeof args.data !== "string" || args.data.length === 0) throw new BridgeError("attachment/invalid-chunk", "chunk data must be non-empty base64");

    if (index === record.nextIndex - 1 && record.lastChunkText === args.data) {
      return { received: record.received, nextIndex: record.nextIndex };
    }
    if (index !== record.nextIndex) {
      throw new BridgeError("attachment/invalid-chunk", "chunk index " + index + " does not match nextIndex " + record.nextIndex);
    }
    // Bound the encoded text before decoding so a hostile chunk cannot force a
    // large allocation; base64 of n bytes is 4*ceil(n/3) characters.
    const maxEncodedLength = 4 * Math.ceil(this.limits.chunkBytes / 3);
    if (args.data.length > maxEncodedLength) {
      throw new BridgeError("attachment/invalid-chunk", "chunk exceeds attachmentChunkBytes");
    }
    let bytes: Uint8Array;
    try {
      bytes = base64Decode(args.data);
    } catch {
      throw new BridgeError("attachment/invalid-chunk", "chunk data is not standard base64");
    }
    if (bytes.length === 0) throw new BridgeError("attachment/invalid-chunk", "chunk data is empty");
    if (bytes.length > this.limits.chunkBytes) {
      throw new BridgeError("attachment/invalid-chunk", "chunk exceeds attachmentChunkBytes");
    }
    if (record.received + bytes.length > record.byteLength) {
      throw new BridgeError("attachment/too-large", "upload exceeds its declared byteLength");
    }

    record.chunks.push(bytes);
    record.received += bytes.length;
    record.nextIndex += 1;
    record.lastChunkText = args.data;
    return { received: record.received, nextIndex: record.nextIndex };
  }

  /**
   * Finalize an upload. Images are snapshotted as canonical base64; files are
   * streamed once to the DSH `fileUploads` service and only the receipt is kept.
   * Repeated calls return the same attachment id instead of uploading again.
   */
  async commit(args: { uploadId: string }, scope: AttachmentScope): Promise<UploadedAttachment> {
    this.assertUsable();
    this.assertScope(scope);
    this.sweep();
    const uploadId = this.requireUploadId(args.uploadId);
    const record = this.requireRecord(uploadId, scope);
    if (record.state === "expired") throw new BridgeError("attachment/expired");
    if (record.committed !== undefined) return record.committed;
    if (record.commitInFlight !== undefined) {
      const result = await record.commitInFlight;
      scope.authorize?.(record.sessionId);
      return result;
    }
    if (record.received !== record.byteLength) {
      throw new BridgeError("attachment/invalid-chunk", "upload is incomplete: received " + record.received + "/" + record.byteLength);
    }
    const authorize = () => {
      scope.authorize?.(record.sessionId);
      if (record.aborted || this.disposed) throw new BridgeError("attachment/not-found");
    };
    const promise = this.finalize(record, authorize);
    record.commitInFlight = promise;
    try {
      const result = await promise;
      authorize();
      return result;
    } finally {
      if (record.commitInFlight === promise) record.commitInFlight = undefined;
    }
  }

  /**
   * Drop a staged upload. Idempotent: an unknown/foreign/committed id is a
   * successful no-op, because abort may race with a retry or a completed commit.
   */
  abort(args: { uploadId: string }, scope: AttachmentScope): Record<string, never> {
    this.assertUsable();
    this.assertScope(scope);
    this.sweep();
    const uploadId = typeof args.uploadId === "string" ? args.uploadId : "";
    if (!URL_SAFE_ID.test(uploadId)) return {};
    const record = this.uploads.get(keyFor(scope, uploadId));
    if (record === undefined) return {};
    scope.authorize?.(record.sessionId);
    if (record.state !== "staged") return {};
    // If a commit is already uploading, let it finish but discard the result:
    // the phone asked for the upload to disappear, and the receipt is unusable
    // once no prompt can cite it.
    record.aborted = true;
    this.remove(record);
    return {};
  }

  /**
   * Map one `session/send` content array to the DSH prompt parts. Attachment
   * parts are resolved from committed records of the same device/binding/session;
   * bytes never travel in the `session/send` frame itself.
   */
  resolvePromptContent(args: ResolvePromptArgs, scope: AttachmentScope): DsPromptContentPart[] {
    this.assertUsable();
    this.assertScope(scope);
    this.sweep();
    const sessionId = requireNonEmptyString(args.sessionId, "sessionId");
    scope.authorize?.(sessionId);
    if (!Array.isArray(args.content) || args.content.length === 0) throw invalidArgs("content must be a non-empty array");

    let attachmentCount = 0;
    for (const part of args.content) {
      const item = asRecord(part);
      if (item.type === "image" || item.type === "file") attachmentCount += 1;
    }
    if (attachmentCount > this.limits.maxCount) {
      throw new BridgeError("attachment/too-large", "a prompt may cite at most " + this.limits.maxCount + " attachments");
    }

    const parts: DsPromptContentPart[] = [];
    let sendable = false;
    for (const part of args.content) {
      const item = asRecord(part);
      if (item.type === "text") {
        if (typeof item.text !== "string") throw invalidArgs("text content part requires a string text");
        parts.push({ type: "text", text: item.text });
        if (item.text.trim().length > 0) sendable = true;
        continue;
      }
      if (item.type === "image" || item.type === "file") {
        if (typeof item.attachmentId !== "string") throw invalidArgs("attachment content part requires an attachmentId");
        const record = this.attachmentIds.get(item.attachmentId);
        if (
          record === undefined ||
          record.deviceId !== scope.deviceId ||
          record.bindingId !== scope.bindingId ||
          record.accountId !== scope.accountId ||
          record.sessionId !== sessionId
        ) {
          // Foreign and unknown ids are indistinguishable on purpose.
          throw new BridgeError("attachment/not-found");
        }
        if (record.state === "expired") throw new BridgeError("attachment/expired");
        if (record.state !== "committed" || record.committed === undefined) {
          throw new BridgeError("attachment/not-found");
        }
        if (item.type === "image") {
          if (record.kind !== "image" || record.imageBase64 === undefined) {
            throw new BridgeError("attachment/not-found", "attachment is not an image");
          }
          parts.push({
            type: "image",
            mediaType: record.mediaType ?? "image/png",
            data: record.imageBase64,
            ...(record.nameProvided ? { name: record.name } : {}),
          });
        } else {
          if (record.kind !== "file" || record.receiptId === undefined) {
            throw new BridgeError("attachment/not-found", "attachment is not a file");
          }
          parts.push({ type: "file", receiptId: record.receiptId });
        }
        sendable = true;
        continue;
      }
      throw invalidArgs("unsupported content part type");
    }
    if (!sendable) throw invalidArgs("content must contain non-whitespace text or an attachment");
    return parts;
  }

  /**
   * Expire stale records. Payloads are dropped immediately (memory is the scarce
   * resource) but a lightweight tombstone answers `attachment/expired` for a
   * grace period. Called lazily by every operation and by the bridge's timer.
   */
  maintain(): void {
    if (this.disposed) return;
    this.sweep();
  }

  /** Release all staged/committed bytes. Idempotent. */
  dispose(): void {
    this.disposed = true;
    this.uploads.clear();
    this.attachmentIds.clear();
    this.reservedBytes = 0;
  }

  retireSession(accountId: string, sessionId: string): void {
    for (const record of this.uploads.values()) {
      if (record.accountId !== accountId || record.sessionId !== sessionId) continue;
      record.aborted = true;
      this.remove(record);
    }
  }

  private async finalize(record: UploadRecord, authorize: () => void): Promise<UploadedAttachment> {
    authorize();
    const expiresAt = this.now() + this.limits.ttlMs;
    let receiptId: string | undefined;
    let imageBase64: string | undefined;
    if (record.kind === "image") {
      imageBase64 = base64Encode(concatChunks(record.chunks, record.byteLength));
      record.chunks = [];
      record.lastChunkText = undefined;
      // The base64 snapshot replaces the raw chunks; keep the reservation.
    } else {
      const uploads = this.fileUploads;
      if (uploads === undefined) throw new BridgeError("attachment/unavailable");
      let result: { receiptId?: unknown };
      try {
        result = await uploads.uploadStream({
          sessionId: record.sessionId,
          data: chunksAsIterable(record.chunks, authorize),
          name: record.name,
        });
      } catch (error) {
        // session/attachment-invalid and session/not-found keep their wire code.
        authorize();
        throw mapUpstreamError(error);
      }
      authorize();
      if (typeof result?.receiptId !== "string" || result.receiptId.length === 0) {
        throw new BridgeError("internal/upstream-error", "fileUploads.uploadStream returned no receiptId");
      }
      if (record.aborted) {
        // abort() won the race while the bytes were in flight: drop the receipt
        // so nothing can cite it (the reservation was already released).
        throw new BridgeError("attachment/not-found");
      }
      if (this.disposed) throw new BridgeError("attachment/unavailable", "attachment service disposed");
      receiptId = result.receiptId;
      record.chunks = [];
      record.lastChunkText = undefined;
      // The bytes now live in DSH; only the receipt stays in bridge memory.
      this.releaseReservation(record);
    }

    const attachmentId = this.newAttachmentId();
    const committed: UploadedAttachment = {
      attachmentId,
      kind: record.kind,
      name: record.name,
      ...(record.mediaType === undefined ? {} : { mediaType: record.mediaType }),
      byteLength: record.byteLength,
      expiresAt,
    };
    record.attachmentId = attachmentId;
    record.committed = committed;
    record.expiresAt = expiresAt;
    record.state = "committed";
    if (record.kind === "image") record.imageBase64 = imageBase64;
    else record.receiptId = receiptId;
    this.attachmentIds.set(attachmentId, record);
    this.log(
      "info",
      "attachment committed uploadId=" + record.uploadId + " attachmentId=" + attachmentId + " kind=" + record.kind + " bytes=" + record.byteLength,
    );
    return committed;
  }

  private requireRecord(uploadId: string, scope: AttachmentScope): UploadRecord {
    const record = this.uploads.get(keyFor(scope, uploadId));
    if (record === undefined) throw new BridgeError("attachment/not-found");
    scope.authorize?.(record.sessionId);
    return record;
  }

  private requireUploadId(value: unknown): string {
    if (typeof value !== "string" || !URL_SAFE_ID.test(value)) {
      throw invalidArgs("uploadId must be 8-128 URL-safe characters");
    }
    return value;
  }

  private resolveMediaType(kind: AttachmentKind, value: unknown): ImageMediaType | undefined {
    if (kind === "file") {
      if (value !== undefined) throw invalidArgs("file attachments must not carry a mediaType");
      return undefined;
    }
    if (typeof value !== "string" || !IMAGE_MEDIA_TYPES.includes(value as ImageMediaType)) {
      throw invalidArgs("image mediaType must be image/png, image/jpeg, image/webp or image/gif");
    }
    return value as ImageMediaType;
  }

  private assertScope(scope: AttachmentScope): void {
    if (typeof scope?.deviceId !== "string" || scope.deviceId.length === 0 || typeof scope?.bindingId !== "string" || scope.bindingId.length === 0) {
      throw new BridgeError("protocol/not-authenticated");
    }
  }

  private assertUsable(): void {
    if (this.disposed) throw new BridgeError("attachment/unavailable", "attachment service disposed");
  }

  private sweep(): void {
    const now = this.now();
    for (const record of [...this.uploads.values()]) {
      if (record.state !== "expired" && now >= record.expiresAt) {
        this.expire(record);
        this.log("info", "attachment expired uploadId=" + record.uploadId + (record.attachmentId === undefined ? "" : " attachmentId=" + record.attachmentId));
      }
    }
    for (const record of [...this.uploads.values()]) {
      if (record.state === "expired" && now >= record.expiresAt + this.expiryGraceMs) this.remove(record);
    }
  }

  private expire(record: UploadRecord): void {
    record.chunks = [];
    record.imageBase64 = undefined;
    record.lastChunkText = undefined;
    this.releaseReservation(record);
    record.state = "expired";
  }

  private releaseReservation(record: UploadRecord): void {
    if (!record.reserved) return;
    record.reserved = false;
    this.reservedBytes = Math.max(0, this.reservedBytes - record.byteLength);
  }

  private remove(record: UploadRecord): void {
    this.releaseReservation(record);
    record.chunks = [];
    record.imageBase64 = undefined;
    record.lastChunkText = undefined;
    record.state = "expired";
    if (this.uploads.get(record.key) === record) this.uploads.delete(record.key);
    if (record.attachmentId !== undefined && this.attachmentIds.get(record.attachmentId) === record) {
      this.attachmentIds.delete(record.attachmentId);
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidArgs("content part must be an object");
  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalidArgs(field + " must be a non-empty string");
  return value;
}

function requireByteLength(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw invalidArgs("byteLength must be a positive safe integer");
  }
  return value;
}

function requireChunkIndex(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArgs("index must be a non-negative safe integer");
  }
  return value;
}
