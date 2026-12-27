/**
 * Argument parsers, validators, method sets, and host-adapter glue extracted from bridge.ts.
 */
import {
  BridgeError,
  type AnswerValue,
  type ArchivedFilter,
  type AttachmentKind,
  type ImageMediaType,
  type QuestionAnswerItem,
  type QueueItemAction,
  type SendContentPart,
  type SessionSettingsPatch,
} from "@dsh-mobile/protocol";

export interface ValidatedSend {
  sessionId: string;
  requestId: string;
  mode: "queue" | "steer";
  content: SendContentPart[];
  clientTimeZone?: string;
}

export interface ValidatedAttachmentBegin {
  uploadId: string;
  sessionId: string;
  kind: AttachmentKind;
  name?: string;
  mediaType?: ImageMediaType;
  byteLength: number;
}

const UPLOAD_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
const ATTACHMENT_ID_PATTERN = /^att_[A-Za-z0-9_-]{8,96}$/;
const MAX_SEND_CONTENT_PARTS = 64;
const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const ARCHIVED_FILTERS: readonly ArchivedFilter[] = ["hide", "show", "only"];
const MAX_QUEUE_EDIT_CHARS = 32_000;

export const ORGANIZATION_CAPS: readonly string[] = [
  "session/archive",
  "session/unarchive",
  "session/pin",
  "session/unpin",
  "session/reorder",
];

export const PLATFORM_SESSION_METHODS = new Set([
  "session/access/get", "session/access/set", "session/history", "session/subscribe", "session/projections",
  "session/attachment", "session/activity", "session/activity/history", "session/job/output", "session/job/kill",
  "session/send", "session/stop", "session/queue/update", "session/rename", "session/goal/get", "session/goal/update",
  "session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder",
  "session/settings/get", "session/settings/update", "command/list", "command/execute", "skill/list",
  "schedule/get", "schedule/history", "schedule/update", "schedule/delete", "schedule/pause", "schedule/resume", "schedule/run",
  "plugin/interactions/list", "plugin/interactions/invoke", "plugin/interactions/cancel",
  "file/list", "file/stat", "file/read", "file/read/abort", "file/preview/stat", "file/preview/read", "file/preview/abort",
  "file/resource/stat", "file/resource/read", "file/resource/abort", "attachment/begin",
]);

export const PLATFORM_COLLECTION_METHODS = new Set([
  "session/list", "session/list/page", "session/search", "workspace/list", "pending/list", "notification/subscribe",
]);

export const PLATFORM_SHARED_METHODS = new Set([
  ...PLATFORM_SESSION_METHODS, ...PLATFORM_COLLECTION_METHODS,
  "host/info", "control/catalog", "session/create", "session/fork", "session/operation/get", "session/unsubscribe",
  "notification/unsubscribe", "approval/respond", "question/respond", "attachment/chunk", "attachment/commit", "attachment/abort",
  "schedule/catalog", "nas/list", "nas/directory", "nas/read",
]);

export function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BridgeError("protocol/args-invalid");
  return value as Record<string, unknown>;
}

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new BridgeError("protocol/args-invalid", key + " must be a non-empty string");
  return value;
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new BridgeError("protocol/args-invalid", key + " must be a string");
  return value;
}

export function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new BridgeError("protocol/args-invalid", key + " must be a safe integer");
  return value;
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new BridgeError("protocol/args-invalid", key + " must be a boolean");
  return value;
}

export function parseArchivedFilter(args: Record<string, unknown>): ArchivedFilter | undefined {
  const value = args.archived;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !ARCHIVED_FILTERS.includes(value as ArchivedFilter)) {
    throw new BridgeError("protocol/args-invalid", "archived must be hide, show or only");
  }
  return value as ArchivedFilter;
}

/** Parse the RPC envelope only. PendingManager validates answers against the live question batch. */
export function parsePendingResponse(method: "approval/respond" | "question/respond", args: Record<string, unknown>, mode: "shared" | "exclusive"):
  | { kind: "approval"; payload: { value: AnswerValue } }
  | { kind: "question"; payload: { answers: QuestionAnswerItem[] } } {
  if (method === "approval/respond") {
    const value = requireString(args, "value");
    if (value !== "allowed-once" && value !== "rejected") {
      throw new BridgeError("protocol/args-invalid", mode === "shared" ? undefined : "approval value must be allowed-once or rejected");
    }
    return { kind: "approval", payload: { value } };
  }
  if (!Array.isArray(args.answers)) throw new BridgeError("protocol/args-invalid", mode === "shared" ? undefined : "answers must be an array");
  return { kind: "question", payload: { answers: args.answers } };
}

export function parseQueueAction(args: Record<string, unknown>): QueueItemAction {
  const raw = asObject(args.action);
  if (raw.kind === "remove") return { kind: "remove" };
  if (raw.kind === "steer") return { kind: "steer" };
  if (raw.kind !== "edit") throw new BridgeError("protocol/args-invalid", "action.kind must be edit, remove or steer");
  const rawContent = raw.content;
  if (!Array.isArray(rawContent) || rawContent.length === 0) throw new BridgeError("protocol/args-invalid", "action.content must be a non-empty array");
  let chars = 0;
  const content: { type: "text"; text: string }[] = [];
  for (const part of rawContent) {
    const block = asObject(part);
    if (block.type !== "text" || typeof block.text !== "string") {
      throw new BridgeError("protocol/args-invalid", "queue edits accept text blocks only");
    }
    chars += block.text.length;
    if (chars > MAX_QUEUE_EDIT_CHARS) throw new BridgeError("protocol/args-invalid", "queue edit content is too long");
    content.push({ type: "text", text: block.text });
  }
  if (!content.some((block) => block.text.trim().length > 0)) {
    throw new BridgeError("protocol/args-invalid", "action.content must include non-whitespace text");
  }
  return { kind: "edit", content };
}

export function platformBusinessError(code: string): BridgeError {
  if (code === "resource/not-found") return new BridgeError("session/not-found");
  return new BridgeError(code);
}

export function parseSendArgs(args: Record<string, unknown>): ValidatedSend {
  const sessionId = requireString(args, "sessionId");
  const requestId = requireString(args, "requestId");
  if (!/^[A-Za-z0-9._-]{8,128}$/.test(requestId)) throw new BridgeError("protocol/args-invalid", "requestId must be 8-128 URL-safe characters");
  const mode = args.mode === undefined ? "queue" : args.mode;
  if (mode !== "queue" && mode !== "steer") throw new BridgeError("protocol/args-invalid", "mode must be queue or steer");
  const rawContent = args.content;
  if (!Array.isArray(rawContent) || rawContent.length === 0) throw new BridgeError("protocol/args-invalid", "content must be a non-empty array");
  if (rawContent.length > MAX_SEND_CONTENT_PARTS) throw new BridgeError("protocol/args-invalid", "content has too many parts");
  const content: SendContentPart[] = [];
  let sendable = false;
  for (const part of rawContent) {
    const item = asObject(part);
    if (item.type === "text") {
      if (typeof item.text !== "string") throw new BridgeError("protocol/args-invalid", "text content part requires a string text");
      content.push({ type: "text", text: item.text });
      if (item.text.trim().length > 0) sendable = true;
      continue;
    }
    if (item.type === "image" || item.type === "file") {
      if (typeof item.attachmentId !== "string" || !ATTACHMENT_ID_PATTERN.test(item.attachmentId)) {
        throw new BridgeError("protocol/args-invalid", "attachmentId must match att_[A-Za-z0-9_-]{8,96}");
      }
      content.push(item.type === "image" ? { type: "image", attachmentId: item.attachmentId } : { type: "file", attachmentId: item.attachmentId });
      sendable = true;
      continue;
    }
    throw new BridgeError("protocol/args-invalid", "unsupported content part type");
  }
  if (!sendable) throw new BridgeError("protocol/args-invalid", "content must contain non-whitespace text or an attachment");
  const clientTimeZone = optionalString(args, "clientTimeZone");
  return { sessionId, requestId, mode, content, ...(clientTimeZone === undefined ? {} : { clientTimeZone }) };
}

export function parseUploadId(args: Record<string, unknown>, key = "uploadId"): string {
  const uploadId = requireString(args, key);
  if (!UPLOAD_ID_PATTERN.test(uploadId)) {
    throw new BridgeError("protocol/args-invalid", key + " must be 8-128 URL-safe characters");
  }
  return uploadId;
}

export function parseDeliverableTarget(args: Record<string, unknown>): { seq: number; index: number } {
  const target = args.target;
  if (typeof target !== "object" || target === null || Array.isArray(target)) {
    throw new BridgeError("protocol/args-invalid", "target must be {seq, index}");
  }
  const { seq, index } = target as { seq?: unknown; index?: unknown };
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
    throw new BridgeError("protocol/args-invalid", "target.seq must be a non-negative integer");
  }
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
    throw new BridgeError("protocol/args-invalid", "target.index must be a non-negative integer");
  }
  return { seq, index };
}

export function previewVersions(args: Record<string, unknown>): { expectedVersion?: string; expectedSourceVersion?: string } {
  const expectedVersion = optionalString(args, "expectedVersion");
  const expectedSourceVersion = optionalString(args, "expectedSourceVersion");
  return { ...(expectedVersion === undefined ? {} : { expectedVersion }), ...(expectedSourceVersion === undefined ? {} : { expectedSourceVersion }) };
}

export function previewWindow(args: Record<string, unknown>): { offset?: number; length?: number } {
  const offset = optionalNumber(args, "offset");
  const length = optionalNumber(args, "length");
  return { ...(offset === undefined ? {} : { offset }), ...(length === undefined ? {} : { length }) };
}

export function parseFilePurpose(value: unknown): "preview" | "download" {
  if (value !== "preview" && value !== "download") {
    throw new BridgeError("protocol/args-invalid", "purpose must be preview or download");
  }
  return value;
}

export function parseAttachmentBeginArgs(args: Record<string, unknown>): ValidatedAttachmentBegin {
  const uploadId = parseUploadId(args);
  const sessionId = requireString(args, "sessionId");
  const kind = requireString(args, "kind");
  if (kind !== "image" && kind !== "file") throw new BridgeError("protocol/args-invalid", "kind must be image or file");
  const byteLength = args.byteLength;
  if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
    throw new BridgeError("protocol/args-invalid", "byteLength must be a positive safe integer");
  }
  const name = optionalString(args, "name");
  if (name !== undefined && name.length === 0) {
    throw new BridgeError("protocol/args-invalid", "name must be a non-empty display name");
  }
  let mediaType: ImageMediaType | undefined;
  if (kind === "image") {
    const raw = requireString(args, "mediaType");
    if (!IMAGE_MEDIA_TYPES.includes(raw as ImageMediaType)) {
      throw new BridgeError("protocol/args-invalid", "image mediaType must be image/png, image/jpeg, image/webp or image/gif");
    }
    mediaType = raw as ImageMediaType;
  } else if (args.mediaType !== undefined) {
    throw new BridgeError("protocol/args-invalid", "file attachments must not carry a mediaType");
  }
  return {
    uploadId,
    sessionId,
    kind,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType }),
    byteLength,
  };
}

export function parseAttachmentChunkArgs(args: Record<string, unknown>): { uploadId: string; index: number; data: string } {
  const uploadId = parseUploadId(args);
  const index = args.index;
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
    throw new BridgeError("protocol/args-invalid", "index must be a non-negative safe integer");
  }
  const data = requireString(args, "data");
  return { uploadId, index, data };
}

export function parseSettingsPatch(args: Record<string, unknown>): SessionSettingsPatch {
  if (Object.keys(args).some((key) => !["sessionId", "model", "preset", "permission"].includes(key))) {
    throw new BridgeError("protocol/args-invalid", "unknown session setting");
  }
  const sessionId = requireString(args, "sessionId");
  const preset = optionalString(args, "preset");
  const permission = optionalString(args, "permission");
  if ([preset, permission].some((value) => value !== undefined && (value.trim().length === 0 || value.length > 256))) {
    throw new BridgeError("protocol/args-invalid", "setting id must be 1-256 characters");
  }
  let model: SessionSettingsPatch["model"];
  if (args.model !== undefined) {
    const value = asObject(args.model);
    if (Object.keys(value).some((key) => !["provider", "model", "reasoningEffort"].includes(key))) {
      throw new BridgeError("protocol/args-invalid", "unknown model selection field");
    }
    const provider = requireString(value, "provider");
    const modelId = requireString(value, "model");
    const reasoningEffort = optionalString(value, "reasoningEffort");
    if (provider.length > 256 || modelId.length > 512 || (reasoningEffort !== undefined && (reasoningEffort.length === 0 || reasoningEffort.length > 128))) {
      throw new BridgeError("protocol/args-invalid", "model selection too long or empty");
    }
    model = { provider, model: modelId, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
  }
  if (model === undefined && preset === undefined && permission === undefined) throw new BridgeError("protocol/args-invalid", "empty setting change");
  return { sessionId, ...(model === undefined ? {} : { model }), ...(preset === undefined ? {} : { preset }), ...(permission === undefined ? {} : { permission }) };
}

/** Adapter between cordis `tools/pre-execute` waterfall and the single-argument gate handler. */
export function preExecuteAdapter(
  handler: (toolName: string, args: Record<string, unknown>) => { kind: "ask"; reason: string; displayReason?: string } | undefined,
): (exec: unknown, next: () => unknown) => unknown {
  return (exec, next) => {
    const record = (typeof exec === "object" && exec !== null ? exec : {}) as { name?: unknown; arguments?: unknown };
    const result = handler(
      String(record.name ?? ""),
      (typeof record.arguments === "object" && record.arguments !== null ? record.arguments : {}) as Record<string, unknown>,
    );
    return result === undefined ? next() : result;
  };
}

/** Build late business-endpoint report once `transport.start()` knows the advertised WS URL. */
export function platformBusinessEndpointReport(input: {
  available: boolean;
  wsUrl: string;
  spkiFingerprint: string;
}): { socketUrl: string; tlsSpkiSha256B64: string } | null {
  if (!input.available || input.wsUrl === "" || input.spkiFingerprint === "") return null;
  return { socketUrl: input.wsUrl, tlsSpkiSha256B64: Buffer.from(input.spkiFingerprint, "base64url").toString("base64") };
}
