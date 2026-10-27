/** Opt-in phone-authoritative control extension; never implied by the legacy device bit. */
import { CAP_DEVICE_CONTROL_V2, DEVICE_CONTROL_LIMITS, MAX_INBOUND_FRAME_BYTES } from "./constants.ts";
import { BridgeError, type WireError } from "./errors.ts";
import { base64Decode, base64Encode, utf8 } from "./util.ts";

export const DEVICE_CONTROL_METHODS = [
  "device/control/open", "device/control/status", "device/control/permission/request",
  "device/control/continue", "device/control/execute", "device/control/operation/get",
  "device/control/cancel", "device/control/close", "device/control/artifact/read",
  "device/control/artifact/begin", "device/control/artifact/chunk", "device/control/artifact/seal",
] as const;
export type DeviceControlMethod = typeof DEVICE_CONTROL_METHODS[number];
export const DEVICE_CONTROL_TASK_STATES = ["created", "ready", "running", "waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user", "succeeded", "failed", "cancelled", "expired"] as const;
export type DeviceControlTaskState = typeof DEVICE_CONTROL_TASK_STATES[number];
export type DeviceControlResourceKind = "app" | "file" | "directory" | "media" | "calendar";
export const DEVICE_CONTROL_ACTIONS = ["observe", "act", "read", "create", "modify", "rename", "move", "delete"] as const;
export type DeviceControlAction = typeof DEVICE_CONTROL_ACTIONS[number];
export interface DeviceControlResourceRef { resourceId: string; kind: DeviceControlResourceKind }
/** Hints are display-only. They must never be interpreted as paths or access credentials. */
export interface DeviceControlResourceIntent {
  kind: "file" | "app";
  selection: "existing" | "create";
  displayNameHint?: string;
  locationHint?: string;
  mimeTypes?: string[];
  packageHint?: string;
}
export type DeviceControlPermissionTarget = { kind: "resource"; resourceId: string } | { kind: "intent"; intent: DeviceControlResourceIntent };
/** Constructed by the trusted adapter, not an LLM tool schema. Source is derived from the authenticated connection. */
export interface DeviceControlOwner {
  ownerId: string; originInputId: string; ownerEpoch: number;
  hostBootId: string; sessionId: string; agentId: string;
}
export interface DeviceControlTaskContext { taskId: string; taskGeneration: number }
export interface DeviceControlSettings { schemaVersion: 2; paused: boolean; confirmFinalSubmission: boolean; revision: number }
export type DeviceControlCapabilityState = "unconfigured" | "system_permission_missing" | "partial" | "available" | "temporarily_unavailable" | "unsupported" | "unknown";
export interface DeviceControlContinuation {
  continuationId: string; taskId: string; ownerId: string; decisionId: string;
  expectedGeneration: number; ownerEpoch: number; expiresAt: string;
}
export interface DeviceControlImageTransform { scaleX: number; scaleY: number; offsetX: number; offsetY: number }
export interface DeviceControlImage {
  artifactId: string; mediaType: "image/png" | "image/jpeg" | "image/webp";
  width: number; height: number; bytes: number; sha256: string; imageToScreen: DeviceControlImageTransform;
}
export interface DeviceControlObservation {
  observationId: string; packageName: string; userId: string; windowId: number; rotation: number;
  capturedAt: string; expiresAt: string;
  nodes: Array<{ nodeId: string; role?: string; text?: string; description?: string }>;
  image?: DeviceControlImage;
}
export type DeviceControlOperationPhase = "accepted" | "waiting" | "ready" | "dispatched" | "settled";
export type DeviceControlEffect = "not_started" | "executed" | "unknown";
export type DeviceControlVerification = "passed" | "failed" | "not_checked";
export interface DeviceControlOperationSummary {
  operationId: string; phase: DeviceControlOperationPhase; effect: DeviceControlEffect;
  verification: DeviceControlVerification; error?: WireError;
}
export interface DeviceControlOperationValue extends DeviceControlOperationSummary {
  taskId: string; accepted: true; result?: Record<string, unknown>;
  waiting?: { kind: "authorization" | "system_permission" | "unlock" | "confirmation"; requestId?: string; resourceId?: string; actions?: DeviceControlAction[]; lifetime?: "task" };
}
export interface DeviceControlTaskResource { resourceId: string; kind: DeviceControlResourceKind; displayName: string; actions: DeviceControlAction[] }
export interface DeviceControlTaskRequest { requestId: string; state: DeviceControlPermissionState; resolvedResourceId?: string; actions: DeviceControlAction[] }
export interface DeviceControlTaskValue {
  taskId: string; generation: number; state: DeviceControlTaskState; deadlineAt: string;
  reason?: string; continuation?: DeviceControlContinuation;
  /** Metadata projected from current source grants and this task's requests only. */
  resources?: DeviceControlTaskResource[]; requests?: DeviceControlTaskRequest[];
}
/** Terminal/reconnected queries are deliberately incapable of carrying content or receipts. */
export interface DeviceControlLedgerValue {
  taskId: string; taskState: "succeeded" | "failed" | "cancelled" | "expired";
  taskReason?: string; contentAvailable: false; operation?: DeviceControlOperationSummary;
}
export type DeviceControlPermissionState = "pending" | "approved" | "denied" | "cancelled" | "expired" | "superseded";
export interface DeviceControlPermissionValue {
  taskId: string; requestId: string; state: DeviceControlPermissionState;
  target: { kind: "resource"; resourceId: string } | { kind: "intent"; intentId: string };
  actions: DeviceControlAction[]; lifetime: "task"; deadlineAt: string;
  waitingKind?: "authorization" | "system_permission";
  resolvedResourceId?: string; selectionRevision?: number; decisionId?: string;
}
export type DeviceControlOperation =
  | "ui.observe" | "ui.tap" | "ui.longPress" | "ui.scroll" | "ui.setText" | "ui.openApp" | "ui.back"
  | "file.list" | "file.search" | "file.read" | "file.create" | "file.modify" | "file.rename" | "file.move" | "file.delete"
  | "media.recent" | "calendar.upcoming";
export interface DeviceControlMethodArgsMap {
  "device/control/open": { deviceId: string; owner: DeviceControlOwner; description?: string };
  "device/control/status": { taskId: string; owner?: DeviceControlOwner };
  "device/control/permission/request": DeviceControlTaskContext & { requestKey: string; target: DeviceControlPermissionTarget; actions: DeviceControlAction[]; purpose?: string };
  "device/control/continue": { taskId: string; owner: DeviceControlOwner; expectedGeneration: number; continuationId: string; decisionId: string };
  "device/control/execute": DeviceControlTaskContext & { operationId: string; operation: DeviceControlOperation; input: Record<string, unknown> };
  "device/control/operation/get": { taskId: string; operationId: string };
  "device/control/cancel": { taskId: string; operationId?: string; reason?: string };
  "device/control/close": { taskId: string; reason: string };
  "device/control/artifact/read": DeviceControlTaskContext & { artifactId: string; offset: number; maxBytes: number };
  "device/control/artifact/begin": DeviceControlTaskContext & { mediaType: string; bytes: number; sha256: string };
  "device/control/artifact/chunk": DeviceControlTaskContext & { uploadId: string; offset: number; data: string };
  "device/control/artifact/seal": DeviceControlTaskContext & { uploadId: string };
}
export interface DeviceControlArtifactValue { artifactId: string; mediaType: string; bytes: number; sha256: string; expiresAt: string }
export interface DeviceControlArtifactReadValue { artifactId: string; offset: number; data: string; length: number; bytes: number; sha256: string; eof: boolean }
export interface DeviceControlMethodValueMap {
  "device/control/open": DeviceControlTaskValue;
  "device/control/status": DeviceControlTaskValue | DeviceControlLedgerValue;
  "device/control/permission/request": DeviceControlPermissionValue;
  "device/control/continue": DeviceControlTaskValue & { duplicate?: boolean };
  "device/control/execute": DeviceControlOperationValue;
  "device/control/operation/get": DeviceControlOperationValue | DeviceControlLedgerValue;
  "device/control/cancel": DeviceControlTaskValue | DeviceControlOperationValue;
  "device/control/close": DeviceControlTaskValue;
  "device/control/artifact/read": DeviceControlArtifactReadValue;
  "device/control/artifact/begin": { uploadId: string; chunkBytes: number; expiresAt: string };
  "device/control/artifact/chunk": { uploadId: string; received: number };
  "device/control/artifact/seal": DeviceControlArtifactValue;
}
export type DeviceControlRequest<M extends DeviceControlMethod = DeviceControlMethod> = M extends DeviceControlMethod ? { t: "req"; id: string; method: M; args: DeviceControlMethodArgsMap[M] } : never;
export interface DeviceControlEventFrame {
  t: "device/control/event"; taskId: string; generation: number; seq: number;
  event: {
    type: "task" | "permission" | "operation" | "policy";
    state?: DeviceControlTaskState; requestId?: string; decisionId?: string;
    continuation?: DeviceControlContinuation; operation?: DeviceControlOperationSummary;
    policyEpoch?: number; settingsRevision?: number; reason?: string;
  };
}
export type DeviceControlLimits = { -readonly [K in keyof typeof DEVICE_CONTROL_LIMITS]: number };

function invalid(message: string): never { throw new BridgeError("protocol/args-invalid", message); }
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(field + " must be an object");
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[], field: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(field + "." + key + " is not allowed");
}
function str(value: unknown, field: string, max = 128): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) invalid(field + " must be a non-empty bounded string");
}
function int(value: unknown, field: string, max = Number.MAX_SAFE_INTEGER, min = 0): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) invalid(field + " must be a bounded nonnegative safe integer");
}
function oneOf<T extends string>(value: unknown, choices: readonly T[], field: string): asserts value is T {
  if (typeof value !== "string" || !choices.includes(value as T)) invalid(field + " has an unsupported value");
}
function optionalString(value: Record<string, unknown>, field: string, max = 128): void { if (value[field] !== undefined) str(value[field], field, max); }
function optionalInt(value: Record<string, unknown>, field: string, max = Number.MAX_SAFE_INTEGER): void { if (value[field] !== undefined) int(value[field], field, max); }
function timestamp(value: unknown, field: string): void {
  const match = typeof value === "string" ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|([+-])(\d\d):(\d\d))$/.exec(value) : null;
  if (!match) invalid(field + " must be RFC 3339");
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (days[month - 1] ?? 0) || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59 || Number(match[8] ?? 0) > 23 || Number(match[9] ?? 0) > 59 || !Number.isFinite(Date.parse(value as string))) invalid(field + " must be a valid RFC 3339 date-time");
}
function hash(value: unknown): void { if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) invalid("sha256 must be lowercase SHA-256 hex"); }
function actions(value: unknown): asserts value is DeviceControlAction[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > DEVICE_CONTROL_ACTIONS.length || new Set(value).size !== value.length) invalid("actions must be a non-empty deduplicated array");
  for (const action of value) oneOf(action, DEVICE_CONTROL_ACTIONS, "action");
  if (value.includes("act") && !value.includes("observe")) invalid("act requires observe");
}
export function validateDeviceControlOwner(value: unknown): DeviceControlOwner {
  const owner = record(value, "owner");
  keys(owner, ["ownerId", "originInputId", "ownerEpoch", "hostBootId", "sessionId", "agentId"], "owner");
  for (const key of ["ownerId", "originInputId", "hostBootId", "sessionId", "agentId"]) str(owner[key], "owner." + key);
  int(owner.ownerEpoch, "ownerEpoch");
  return value as DeviceControlOwner;
}
export function validateDeviceControlResourceIntent(value: unknown): DeviceControlResourceIntent {
  const intent = record(value, "intent");
  keys(intent, ["kind", "selection", "displayNameHint", "locationHint", "mimeTypes", "packageHint"], "intent");
  oneOf(intent.kind, ["file", "app"], "intent.kind");
  oneOf(intent.selection, ["existing", "create"], "intent.selection");
  if (intent.kind === "app" && intent.selection !== "existing") invalid("app intent must select an existing application");
  for (const key of ["displayNameHint", "locationHint", "packageHint"]) optionalString(intent, key, 1024);
  if (intent.mimeTypes !== undefined) {
    if (!Array.isArray(intent.mimeTypes) || intent.mimeTypes.length > 16 || new Set(intent.mimeTypes).size !== intent.mimeTypes.length) invalid("mimeTypes must be a bounded deduplicated array");
    for (const mime of intent.mimeTypes) str(mime, "mimeType", 256);
  }
  return value as DeviceControlResourceIntent;
}
function target(value: unknown): DeviceControlPermissionTarget {
  const target = record(value, "target");
  oneOf(target.kind, ["resource", "intent"], "target.kind");
  if (target.kind === "resource") { keys(target, ["kind", "resourceId"], "target"); str(target.resourceId, "resourceId"); }
  else { keys(target, ["kind", "intent"], "target"); validateDeviceControlResourceIntent(target.intent); }
  return value as DeviceControlPermissionTarget;
}
/** Decode canonical padded base64 only, bounded before allocating the raw buffer. */
export function decodeDeviceControlChunk(value: unknown, maxBytes: number = DEVICE_CONTROL_LIMITS.artifactChunkBytes): Uint8Array {
  int(maxBytes, "chunk byte budget", DEVICE_CONTROL_LIMITS.artifactChunkBytes, 1);
  if (typeof value !== "string" || !value.length || value.length > 4 * Math.ceil(maxBytes / 3)) throw new BridgeError("device/too-large", "artifact chunk exceeds budget");
  let bytes: Uint8Array;
  try { bytes = base64Decode(value); } catch { return invalid("artifact data must be standard padded base64"); }
  if (!bytes.length || bytes.length > maxBytes) throw new BridgeError("device/too-large", "artifact chunk exceeds budget");
  if (base64Encode(bytes) !== value) invalid("artifact data must be canonical base64");
  return bytes;
}
export function validateDeviceControlOperation(operation: unknown, value: unknown): Record<string, unknown> {
  const input = record(value, "input");
  oneOf(operation, ["ui.observe", "ui.tap", "ui.longPress", "ui.scroll", "ui.setText", "ui.openApp", "ui.back", "file.list", "file.search", "file.read", "file.create", "file.modify", "file.rename", "file.move", "file.delete", "media.recent", "calendar.upcoming"], "operation");
  if (operation === "ui.observe") {
    keys(input, ["resourceId", "nodes", "image"], "input"); str(input.resourceId, "resourceId");
    for (const key of ["nodes", "image"]) if (input[key] !== undefined && typeof input[key] !== "boolean") invalid(key + " must be boolean");
  } else if (operation === "ui.openApp") {
    keys(input, ["resourceId"], "input"); str(input.resourceId, "resourceId");
  } else if (operation.startsWith("ui.")) {
    const allowed = ["observationId", "checkpointId"];
    if (operation !== "ui.back") allowed.push("nodeId");
    if (operation === "ui.tap" || operation === "ui.longPress") allowed.push("point");
    if (operation === "ui.scroll") allowed.push("direction");
    if (operation === "ui.setText") allowed.push("text");
    keys(input, allowed, "input"); str(input.observationId, "observationId"); optionalString(input, "checkpointId");
    if (operation === "ui.tap" || operation === "ui.longPress") {
      if ((input.nodeId === undefined) === (input.point === undefined)) invalid("tap requires exactly one node or point");
      if (input.point !== undefined) {
        const point = record(input.point, "point"); keys(point, ["x", "y", "transformId"], "point"); str(point.transformId, "transformId");
        for (const key of ["x", "y"]) if (typeof point[key] !== "number" || !Number.isFinite(point[key]) || (point[key] as number) < 0) invalid("point coordinates must be finite nonnegative numbers");
      }
    } else if (operation !== "ui.back") str(input.nodeId, "nodeId");
    optionalString(input, "nodeId");
    if (operation === "ui.scroll") oneOf(input.direction, ["forward", "backward", "up", "down", "left", "right"], "direction");
    if (operation === "ui.setText" && (typeof input.text !== "string" || input.text.length > DEVICE_CONTROL_LIMITS.maxInputTextChars)) invalid("text exceeds input budget");
  } else if (operation.startsWith("file.")) {
    const byOperation: Record<string, string[]> = {
      "file.list": ["cursor", "limit"], "file.search": ["query", "cursor", "limit"], "file.read": ["offset", "maxBytes"],
      "file.create": ["name", "mediaType", "artifactId"], "file.modify": ["artifactId", "expectedVersion"],
      "file.rename": ["name", "expectedVersion"], "file.move": ["destinationResourceId", "name", "expectedVersion", "destinationExpectedVersion"],
      "file.delete": ["expectedVersion"],
    };
    keys(input, ["resourceId", ...(byOperation[operation] ?? [])], "input"); str(input.resourceId, "resourceId");
    for (const key of ["cursor", "artifactId", "destinationResourceId", "expectedVersion", "destinationExpectedVersion"]) optionalString(input, key);
    if (operation === "file.modify" || operation === "file.create") str(input.artifactId, "artifactId");
    if (["file.modify", "file.rename", "file.move", "file.delete"].includes(operation)) str(input.expectedVersion, "expectedVersion");
    if (operation === "file.move") str(input.destinationResourceId, "destinationResourceId");
    if (operation === "file.rename" || operation === "file.create" || input.name !== undefined) {
      str(input.name, "name", 255);
      if (input.name === "." || input.name === ".." || /[/\\]/.test(input.name)) invalid("name must be a single document name");
    }
    optionalString(input, "mediaType", 256); optionalString(input, "query", 1024);
    if (operation === "file.search") str(input.query, "query", 1024);
    optionalInt(input, "offset"); optionalInt(input, "limit", DEVICE_CONTROL_LIMITS.maxListItems);
    if (input.limit === 0) invalid("limit must be positive");
    if (input.maxBytes !== undefined) int(input.maxBytes, "maxBytes", DEVICE_CONTROL_LIMITS.artifactChunkBytes, 1);
  } else {
    keys(input, ["resourceId", "days", "limit"], "input"); str(input.resourceId, "resourceId");
    optionalInt(input, "days", 366); optionalInt(input, "limit", DEVICE_CONTROL_LIMITS.maxListItems);
  }
  assertDeviceControlFrameBudget(input, DEVICE_CONTROL_LIMITS.maxOperationBytes);
  return input;
}
export function isDeviceControlMethod(value: string): value is DeviceControlMethod { return (DEVICE_CONTROL_METHODS as readonly string[]).includes(value); }
/** All extension use is opt-in on both ends; legacy `device` grants no v2 authority. */
export function negotiateDeviceControlCapabilities(local: readonly string[], remote: readonly string[]): string[] {
  return local.includes(CAP_DEVICE_CONTROL_V2) && remote.includes(CAP_DEVICE_CONTROL_V2) ? [CAP_DEVICE_CONTROL_V2] : [];
}
export function assertDeviceControlCapability(capabilities: readonly string[]): void {
  if (!capabilities.includes(CAP_DEVICE_CONTROL_V2)) throw new BridgeError("protocol/unsupported-capability", "device-control/v2 was not negotiated");
}
/** Hard wire ceilings; deployment/phone budgets may only narrow these values. */
export function negotiateDeviceControlLimits(local: Partial<DeviceControlLimits> = {}, remote: Partial<DeviceControlLimits> = {}): DeviceControlLimits {
  const result = { ...DEVICE_CONTROL_LIMITS } as DeviceControlLimits;
  for (const key of Object.keys(result) as (keyof DeviceControlLimits)[]) {
    for (const peer of [local, remote]) if (peer[key] !== undefined) { int(peer[key], key, Number.MAX_SAFE_INTEGER, 1); result[key] = Math.min(result[key], peer[key] as number); }
  }
  return result;
}
export function assertDeviceControlFrameBudget(frame: unknown, maxBytes: number = MAX_INBOUND_FRAME_BYTES): void {
  int(maxBytes, "frame byte budget", MAX_INBOUND_FRAME_BYTES, 1);
  const serialized = JSON.stringify(frame);
  if (serialized === undefined || utf8(serialized).length > maxBytes) throw new BridgeError("device/too-large", "control frame exceeds negotiated budget");
}
export function validateDeviceControlArgs<M extends DeviceControlMethod>(method: M, value: unknown): DeviceControlMethodArgsMap[M] {
  if (!isDeviceControlMethod(method)) throw new BridgeError("protocol/unknown-method");
  const args = record(value, "args");
  const fields: Record<DeviceControlMethod, string[]> = {
    "device/control/open": ["deviceId", "owner", "description"], "device/control/status": ["taskId", "owner"],
    "device/control/permission/request": ["taskId", "taskGeneration", "requestKey", "target", "actions", "purpose"],
    "device/control/continue": ["taskId", "owner", "expectedGeneration", "continuationId", "decisionId"],
    "device/control/execute": ["taskId", "taskGeneration", "operationId", "operation", "input"],
    "device/control/operation/get": ["taskId", "operationId"], "device/control/cancel": ["taskId", "operationId", "reason"],
    "device/control/close": ["taskId", "reason"],
    "device/control/artifact/read": ["taskId", "taskGeneration", "artifactId", "offset", "maxBytes"],
    "device/control/artifact/begin": ["taskId", "taskGeneration", "mediaType", "bytes", "sha256"],
    "device/control/artifact/chunk": ["taskId", "taskGeneration", "uploadId", "offset", "data"],
    "device/control/artifact/seal": ["taskId", "taskGeneration", "uploadId"],
  };
  keys(args, fields[method], "args");
  if (method === "device/control/open") {
    str(args.deviceId, "deviceId"); validateDeviceControlOwner(args.owner); optionalString(args, "description", 1024);
  } else str(args.taskId, "taskId");
  if (fields[method].includes("taskGeneration")) int(args.taskGeneration, "taskGeneration");
  if (method === "device/control/status" && args.owner !== undefined) validateDeviceControlOwner(args.owner);
  if (method === "device/control/continue") {
    validateDeviceControlOwner(args.owner); int(args.expectedGeneration, "expectedGeneration"); str(args.continuationId, "continuationId"); str(args.decisionId, "decisionId");
  }
  if (method === "device/control/permission/request") {
    str(args.requestKey, "requestKey"); const t = target(args.target); actions(args.actions); optionalString(args, "purpose", 1024);
    if (t.kind === "intent") {
      const permitted = t.intent.kind === "app" ? ["observe", "act"] : ["read", "create", "modify", "rename", "move", "delete"];
      if (args.actions.some((action) => !permitted.includes(action))) invalid("actions do not match resource kind");
      if (t.intent.selection === "create" && !args.actions.includes("create")) invalid("create selection requires create action");
    }
  }
  if (method === "device/control/execute") { str(args.operationId, "operationId"); validateDeviceControlOperation(args.operation, args.input); }
  if (method === "device/control/operation/get") str(args.operationId, "operationId");
  if (method === "device/control/cancel") { optionalString(args, "operationId"); optionalString(args, "reason", 1024); }
  if (method === "device/control/close") str(args.reason, "reason", 1024);
  if (method === "device/control/artifact/read") { str(args.artifactId, "artifactId"); int(args.offset, "offset"); int(args.maxBytes, "maxBytes", DEVICE_CONTROL_LIMITS.artifactChunkBytes, 1); }
  if (method === "device/control/artifact/begin") { str(args.mediaType, "mediaType", 256); int(args.bytes, "bytes", DEVICE_CONTROL_LIMITS.artifactMaxBytes); hash(args.sha256); }
  if (method === "device/control/artifact/chunk") { str(args.uploadId, "uploadId"); int(args.offset, "offset", DEVICE_CONTROL_LIMITS.artifactMaxBytes); decodeDeviceControlChunk(args.data); }
  if (method === "device/control/artifact/seal") str(args.uploadId, "uploadId");
  assertDeviceControlFrameBudget(args);
  return value as DeviceControlMethodArgsMap[M];
}
export function parseDeviceControlRequest(value: unknown, capabilities: readonly string[]): DeviceControlRequest {
  assertDeviceControlCapability(capabilities);
  const frame = record(value, "frame"); keys(frame, ["t", "id", "method", "args"], "frame");
  if (frame.t !== "req") invalid("control request must have t=req");
  str(frame.id, "id", 64);
  if (!/^[A-Za-z0-9._:-]+$/.test(frame.id)) invalid("invalid control request id");
  if (typeof frame.method !== "string" || !isDeviceControlMethod(frame.method)) throw new BridgeError("protocol/unknown-method");
  validateDeviceControlArgs(frame.method, frame.args); assertDeviceControlFrameBudget(frame);
  return value as DeviceControlRequest;
}
export function makeDeviceControlRequest<M extends DeviceControlMethod>(id: string, method: M, args: DeviceControlMethodArgsMap[M], capabilities: readonly string[]): DeviceControlRequest<M> {
  return parseDeviceControlRequest({ t: "req", id, method, args }, capabilities) as DeviceControlRequest<M>;
}
function wireError(value: unknown): void {
  const error = record(value, "error"); keys(error, ["code", "message", "retryable"], "error");
  str(error.code, "error.code"); str(error.message, "error.message", 1024);
  if (typeof error.retryable !== "boolean") invalid("error.retryable must be boolean");
}
function operationSummary(value: unknown): void {
  const op = record(value, "operation"); keys(op, ["operationId", "phase", "effect", "verification", "error"], "operation");
  str(op.operationId, "operationId"); oneOf(op.phase, ["accepted", "waiting", "ready", "dispatched", "settled"], "phase");
  oneOf(op.effect, ["not_started", "executed", "unknown"], "effect"); oneOf(op.verification, ["passed", "failed", "not_checked"], "verification");
  if (["accepted", "waiting", "ready"].includes(op.phase) && op.effect !== "not_started") invalid("undispatched operation must have not_started effect");
  if (op.phase === "dispatched" && op.effect !== "unknown") invalid("unsettled dispatched operation must have unknown effect");
  if (op.error !== undefined) wireError(op.error);
}
export function validateDeviceControlContinuation(value: unknown): DeviceControlContinuation {
  const receipt = record(value, "continuation");
  keys(receipt, ["continuationId", "taskId", "ownerId", "decisionId", "expectedGeneration", "ownerEpoch", "expiresAt"], "continuation");
  for (const key of ["continuationId", "taskId", "ownerId", "decisionId"]) str(receipt[key], key);
  int(receipt.expectedGeneration, "expectedGeneration"); int(receipt.ownerEpoch, "ownerEpoch"); timestamp(receipt.expiresAt, "expiresAt");
  return value as DeviceControlContinuation;
}
export function parseDeviceControlEvent(value: unknown, capabilities: readonly string[]): DeviceControlEventFrame {
  assertDeviceControlCapability(capabilities);
  const frame = record(value, "frame"); keys(frame, ["t", "taskId", "generation", "seq", "event"], "frame");
  if (frame.t !== "device/control/event") invalid("invalid control event type");
  str(frame.taskId, "taskId"); int(frame.generation, "generation"); int(frame.seq, "seq");
  const event = record(frame.event, "event");
  keys(event, ["type", "state", "requestId", "decisionId", "continuation", "operation", "policyEpoch", "settingsRevision", "reason"], "event");
  oneOf(event.type, ["task", "permission", "operation", "policy"], "event.type");
  if (event.state !== undefined) oneOf(event.state, DEVICE_CONTROL_TASK_STATES, "state");
  for (const key of ["requestId", "decisionId"]) optionalString(event, key);
  optionalString(event, "reason", 1024); optionalInt(event, "policyEpoch"); optionalInt(event, "settingsRevision");
  if (event.type === "task" && event.state === undefined) invalid("task event requires state");
  if (event.type === "permission") str(event.requestId, "requestId");
  if (event.type === "operation") { if (event.operation === undefined) invalid("operation event requires summary"); operationSummary(event.operation); }
  if (event.type === "policy" && event.policyEpoch === undefined) invalid("policy event requires epoch");
  if (event.continuation !== undefined) {
    const receipt = validateDeviceControlContinuation(event.continuation);
    if (event.type !== "permission" || receipt.taskId !== frame.taskId || receipt.expectedGeneration !== frame.generation || receipt.decisionId !== event.decisionId) invalid("continuation is not bound to this permission event");
  }
  assertDeviceControlFrameBudget(frame);
  return value as DeviceControlEventFrame;
}
export function makeDeviceControlEvent(input: Omit<DeviceControlEventFrame, "t">, capabilities: readonly string[]): DeviceControlEventFrame {
  return parseDeviceControlEvent({ t: "device/control/event", ...input }, capabilities);
}
/** Validate content-free same-source terminal reconciliation before exposing it to a new connection. */
export function validateDeviceControlLedger(value: unknown): DeviceControlLedgerValue {
  const ledger = record(value, "ledger"); keys(ledger, ["taskId", "taskState", "taskReason", "contentAvailable", "operation"], "ledger");
  str(ledger.taskId, "taskId"); oneOf(ledger.taskState, ["succeeded", "failed", "cancelled", "expired"], "taskState"); optionalString(ledger, "taskReason", 1024);
  if (ledger.contentAvailable !== false) invalid("terminal ledger must not expose content");
  if (ledger.operation !== undefined) operationSummary(ledger.operation);
  return value as DeviceControlLedgerValue;
}
/** Remove trusted receipt material from the model-visible projection. */
export function projectDeviceControlTask(value: DeviceControlTaskValue): Omit<DeviceControlTaskValue, "continuation"> {
  validateDeviceControlTask(value);
  const { continuation: _receipt, ...summary } = value;
  return summary;
}
export function validateDeviceControlImage(value: unknown): DeviceControlImage {
  const image = record(value, "image"); keys(image, ["artifactId", "mediaType", "width", "height", "bytes", "sha256", "imageToScreen"], "image");
  str(image.artifactId, "artifactId"); oneOf(image.mediaType, ["image/png", "image/jpeg", "image/webp"], "mediaType");
  int(image.width, "width", DEVICE_CONTROL_LIMITS.imageMaxPixels, 1); int(image.height, "height", DEVICE_CONTROL_LIMITS.imageMaxPixels, 1);
  if (image.width * image.height > DEVICE_CONTROL_LIMITS.imageMaxPixels) throw new BridgeError("device/too-large", "image pixel budget exceeded");
  int(image.bytes, "bytes", DEVICE_CONTROL_LIMITS.artifactMaxBytes, 1); hash(image.sha256);
  const transform = record(image.imageToScreen, "imageToScreen"); keys(transform, ["scaleX", "scaleY", "offsetX", "offsetY"], "imageToScreen");
  for (const key of ["scaleX", "scaleY", "offsetX", "offsetY"]) if (typeof transform[key] !== "number" || !Number.isFinite(transform[key])) invalid("transform must be finite");
  if ((transform.scaleX as number) <= 0 || (transform.scaleY as number) <= 0) invalid("image scales must be positive");
  return value as DeviceControlImage;
}
export function validateDeviceControlArtifactRead(value: unknown): DeviceControlArtifactReadValue {
  const chunk = record(value, "artifact"); keys(chunk, ["artifactId", "offset", "data", "length", "bytes", "sha256", "eof"], "artifact");
  str(chunk.artifactId, "artifactId"); int(chunk.offset, "offset"); int(chunk.bytes, "bytes", DEVICE_CONTROL_LIMITS.artifactMaxBytes); int(chunk.length, "length", DEVICE_CONTROL_LIMITS.artifactChunkBytes); hash(chunk.sha256);
  const data = chunk.data === "" ? new Uint8Array() : decodeDeviceControlChunk(chunk.data);
  if (data.length !== chunk.length || chunk.offset + chunk.length > chunk.bytes || typeof chunk.eof !== "boolean" || chunk.eof !== (chunk.offset + chunk.length === chunk.bytes)) invalid("artifact chunk length/offset/eof mismatch");
  if (!data.length && !chunk.eof) invalid("empty nonterminal artifact chunk");
  assertDeviceControlFrameBudget(chunk);
  return value as DeviceControlArtifactReadValue;
}

export function validateDeviceControlTask(value: unknown, allowDuplicate = false): DeviceControlTaskValue {
  const task = record(value, "task"); keys(task, ["taskId", "generation", "state", "deadlineAt", "reason", "continuation", "resources", "requests", ...(allowDuplicate ? ["duplicate"] : [])], "task");
  str(task.taskId, "taskId"); int(task.generation, "generation"); oneOf(task.state, DEVICE_CONTROL_TASK_STATES, "state"); timestamp(task.deadlineAt, "deadlineAt"); optionalString(task, "reason", 1024);
  if (task.duplicate !== undefined && typeof task.duplicate !== "boolean") invalid("duplicate must be boolean");
  const terminal = ["succeeded", "failed", "cancelled", "expired"].includes(task.state);
  for (const name of ["resources", "requests"] as const) if (task[name] !== undefined) {
    if (terminal) invalid("terminal task cannot expose resource or request metadata");
    const items = task[name];
    if (!Array.isArray(items) || items.length > DEVICE_CONTROL_LIMITS.maxListItems) invalid(name + " exceeds metadata budget");
    const seen = new Set<string>();
    for (const item of items) {
      const row = record(item, name + " item");
      const idKey = name === "resources" ? "resourceId" : "requestId";
      keys(row, name === "resources" ? ["resourceId", "kind", "displayName", "actions"] : ["requestId", "state", "resolvedResourceId", "actions"], name + " item");
      str(row[idKey], idKey); const rowId = row[idKey] as string;
      if (seen.has(rowId)) invalid(name + " must have unique IDs"); seen.add(rowId);
      actions(row.actions);
      if (name === "resources") {
        oneOf(row.kind, ["app", "file", "directory", "media", "calendar"], "resource kind"); str(row.displayName, "displayName", 1024);
        const permitted = row.kind === "app" ? ["observe", "act"] : ["read", "create", "modify", "rename", "move", "delete"];
        if (row.actions.some((action) => !permitted.includes(action))) invalid("resource actions do not match its kind");
      } else {
        oneOf(row.state, ["pending", "approved", "denied", "cancelled", "expired", "superseded"], "request state"); optionalString(row, "resolvedResourceId");
        if (row.state === "approved") str(row.resolvedResourceId, "resolvedResourceId");
      }
    }
  }
  if (task.continuation !== undefined) {
    const receipt = validateDeviceControlContinuation(task.continuation);
    if (task.state !== "waiting_continuation" || receipt.taskId !== task.taskId || receipt.expectedGeneration !== task.generation) invalid("receipt must belong to the current waiting task");
  }
  return value as DeviceControlTaskValue;
}
export function validateDeviceControlPermission(value: unknown): DeviceControlPermissionValue {
  const permission = record(value, "permission");
  keys(permission, ["taskId", "requestId", "state", "target", "actions", "lifetime", "deadlineAt", "waitingKind", "resolvedResourceId", "selectionRevision", "decisionId"], "permission");
  str(permission.taskId, "taskId"); str(permission.requestId, "requestId");
  oneOf(permission.state, ["pending", "approved", "denied", "cancelled", "expired", "superseded"], "permission.state");
  const ref = record(permission.target, "permission.target"); oneOf(ref.kind, ["resource", "intent"], "target.kind");
  keys(ref, ref.kind === "resource" ? ["kind", "resourceId"] : ["kind", "intentId"], "permission.target");
  str(ref.kind === "resource" ? ref.resourceId : ref.intentId, "target reference");
  actions(permission.actions); if (permission.lifetime !== "task") invalid("permission response lifetime must be task"); timestamp(permission.deadlineAt, "deadlineAt");
  if (permission.waitingKind !== undefined) oneOf(permission.waitingKind, ["authorization", "system_permission"], "waitingKind");
  optionalString(permission, "resolvedResourceId"); optionalString(permission, "decisionId"); optionalInt(permission, "selectionRevision");
  if (permission.state === "approved") {
    str(permission.resolvedResourceId, "resolvedResourceId"); str(permission.decisionId, "decisionId");
    if (ref.kind === "resource" && ref.resourceId !== permission.resolvedResourceId) invalid("approval cannot silently change target");
  }
  return value as DeviceControlPermissionValue;
}
export function validateDeviceControlOperationValue(value: unknown): DeviceControlOperationValue {
  const op = record(value, "operation");
  keys(op, ["taskId", "accepted", "operationId", "phase", "effect", "verification", "error", "result", "waiting"], "operation");
  str(op.taskId, "taskId"); if (op.accepted !== true) invalid("accepted operation must have accepted=true");
  const { taskId: _task, accepted: _accepted, result: _result, waiting: _waiting, ...summary } = op;
  operationSummary(summary);
  if (op.result !== undefined) {
    if (op.phase !== "settled" || op.effect !== "executed") invalid("content is only available after known execution");
    record(op.result, "result"); assertDeviceControlFrameBudget(op.result, DEVICE_CONTROL_LIMITS.maxOperationBytes);
  }
  if (op.waiting !== undefined) {
    if (op.phase !== "waiting" || op.effect !== "not_started") invalid("waiting operation must not have dispatched");
    const waiting = record(op.waiting, "waiting"); keys(waiting, ["kind", "requestId", "resourceId", "actions", "lifetime"], "waiting");
    oneOf(waiting.kind, ["authorization", "system_permission", "unlock", "confirmation"], "waiting.kind");
    optionalString(waiting, "requestId"); optionalString(waiting, "resourceId");
    if (waiting.actions !== undefined) actions(waiting.actions);
    if (waiting.lifetime !== undefined && waiting.lifetime !== "task") invalid("waiting lifetime must be task");
  }
  return value as DeviceControlOperationValue;
}
/** Validate reverse-RPC values against the method before releasing them to a model. */
export function validateDeviceControlValue<M extends DeviceControlMethod>(method: M, value: unknown): DeviceControlMethodValueMap[M] {
  if (!isDeviceControlMethod(method)) throw new BridgeError("protocol/unknown-method");
  const result = record(value, "value");
  if (method === "device/control/status" || method === "device/control/operation/get") {
    if ("contentAvailable" in result) validateDeviceControlLedger(result);
    else if (method === "device/control/status") validateDeviceControlTask(result);
    else validateDeviceControlOperationValue(result);
  } else if (method === "device/control/open" || method === "device/control/close" || method === "device/control/continue") validateDeviceControlTask(result, method === "device/control/continue");
  else if (method === "device/control/cancel") { if ("operationId" in result) validateDeviceControlOperationValue(result); else validateDeviceControlTask(result); }
  else if (method === "device/control/execute") validateDeviceControlOperationValue(result);
  else if (method === "device/control/permission/request") validateDeviceControlPermission(result);
  else if (method === "device/control/artifact/read") validateDeviceControlArtifactRead(result);
  else if (method === "device/control/artifact/begin") {
    keys(result, ["uploadId", "chunkBytes", "expiresAt"], "value"); str(result.uploadId, "uploadId"); int(result.chunkBytes, "chunkBytes", DEVICE_CONTROL_LIMITS.artifactChunkBytes, 1); timestamp(result.expiresAt, "expiresAt");
  } else if (method === "device/control/artifact/chunk") {
    keys(result, ["uploadId", "received"], "value"); str(result.uploadId, "uploadId"); int(result.received, "received", DEVICE_CONTROL_LIMITS.artifactMaxBytes);
  } else if (method === "device/control/artifact/seal") {
    keys(result, ["artifactId", "mediaType", "bytes", "sha256", "expiresAt"], "value"); str(result.artifactId, "artifactId"); str(result.mediaType, "mediaType", 256); int(result.bytes, "bytes", DEVICE_CONTROL_LIMITS.artifactMaxBytes); hash(result.sha256); timestamp(result.expiresAt, "expiresAt");
  }
  assertDeviceControlFrameBudget(result);
  return value as DeviceControlMethodValueMap[M];
}
