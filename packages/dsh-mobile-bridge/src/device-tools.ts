/**
 * Device tool channel (protocol §5.12): registers device tools on the Host
 * `tools` runtime and dispatches their executions to the phone over the
 * existing WSS as bridge→phone `req` frames — the protocol's one reverse RPC
 * direction.
 *
 * Registered set: the four read-risk tools always; `fs.write` only when
 * {@link DeviceToolChannelOptions.writeEnabled} is true (fail-closed: the
 * shipped posture is read-only, so a misconfigured profile cannot hand the
 * phone a write surface by accident).
 *
 * Authorization model (declaration ≠ self-report):
 *  - the phone reports per-tool state via `device/capabilities` (advisory);
 *  - the bridge keeps {@link StoredDeviceGrant} rows as the truth and
 *    intersects them with the report before any dispatch;
 *  - a dispatch additionally re-runs the connection authorization check, so a
 *    revoked binding can never be reached through this channel either.
 *
 * Dispatch semantics: one `dc_*` callId per execution, bounded by `deadlineMs`
 * with a bridge-side fallback timer, cancellable via `device/tool/cancel` or
 * the DSH tool `exec.signal`. Result frames are bound to the connection that
 * received the call: a `res`/`result` frame arriving on another connection is
 * ignored. Once a call settles it leaves `pending`, so a replayed result frame
 * for the same callId is idempotently ignored. Connection loss fails every
 * pending call for that connection with `device/offline`.
 *
 * Write payloads are size-checked *before* any frame is sent: the base64 `data`
 * argument is converted back to its raw byte count and rejected as
 * `device/too-large` above {@link DEVICE_TOOL_RESULT_MAX_BYTES}. Sending an
 * oversized frame instead would trip the transport's fatal frame limit and drop
 * the whole connection, so the check must happen on this side.
 *
 * The structural `ToolRuntimeLike` follows the repo discipline of never
 * importing `@deepseek-ai/*` by name: definitions carry the *compiled* raw JSON
 * Schema subset the DSH tool registry validates, and {@link
 * assertSupportedSchemaLike} re-checks that subset locally so a regression is
 * caught here instead of at `register()`. The conversion author-DSL → raw
 * (per-property `required: true` hoisted into an object-level `required` array,
 * `type: "json"` becoming an empty annotation node) is reproduced literally —
 * see the probe recorded in the task report.
 */
import {
  BridgeError,
  DEVICE_TOOL_RESULT_MAX_BYTES,
  makeDeviceToolCall,
  makeDeviceToolCancel,
  type ClientResFrame,
  type DeviceCapabilityReport,
  type DeviceEffectiveTool,
  type DeviceToolResultFrame,
} from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";
import type { BridgeStore, StoredDeviceGrant } from "./store.ts";
import type { HostAgent } from "./device-task-owners.ts";

/** Structural view of the DSH Host `tools` runtime (register + disposer). */
export interface ToolRuntimeLike {
  register(definition: ToolDefinitionLike): () => void;
}

/** Structural view of a compiled DSH tool definition object. */
export interface ToolDefinitionLike {
  name: string;
  description: string;
  /**
   * The **compiled** raw JSON Schema object root (`{type:'object',properties,
   * required}`), exactly what `defineTool` would produce from the author DSL.
   * The registry runs `assertSupportedJsonSchema` on it and rejects the DSL
   * shape (per-property `required: true`).
   */
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => Array<{ type: "text"; text: string } | { type: "image"; attachment: unknown }>;
  };
  timeoutMs?: number;
  execute(args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown>;
}

/** Structural view of the tool execution context the registry passes. */
export interface ToolRunContextLike {
  signal: AbortSignal;
  callId?: string;
  /** Supplied by the real Host tool runtime, never by tool arguments. */
  agent?: HostAgent;
}

export interface DeviceConnectionInfo {
  id: string;
  generation?: number;
  capabilities?: readonly string[];
  deviceId?: string;
  bindingId?: string;
  authEpoch?: number;
  authLeaseExpiresAt?: number;
  send(frame: Parameters<MobileSink["send"]>[0]): boolean;
}

export interface DeviceToolChannelOptions {
  tools: ToolRuntimeLike;
  store: BridgeStore;
  /**
   * Register the write-risk specs (`fs.write`). Defaults to false: fail-closed,
   * because a write tool is a phone-mutating surface that must be opted into.
   */
  writeEnabled?: boolean;
  /** Per-dispatch authorization re-check for the picked connection (revocation/epoch/lease). */
  authorize: (connection: DeviceConnectionInfo) => { ok: true } | { ok: false; code: string };
  /**
   * DSH-side approval hook (plan §1.3 gate ④): registers a `tools/pre-execute`
   * listener so write tools surface the official approval flow before
   * execution. Absent ⇒ no DSH approval (dev profiles).
   */
  registerPreExecute?: (handler: (toolName: string, args: Record<string, unknown>) => { kind: "ask"; reason: string; displayReason?: string } | undefined) => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  now?: () => number;
}

interface PendingCall {
  callId: string;
  /** Idempotency key of the outbound `req` frame; the matching `res` is looked up by it. */
  requestId: string;
  toolId: string;
  connectionId: string;
  resolve: (value: unknown) => void;
  reject: (error: BridgeError) => void;
  timer: ReturnType<typeof setTimeout>;
  abort?: () => void;
  signal?: AbortSignal;
  dispatched?: boolean;
}

interface CallOutcome {
  ok: boolean;
  value?: unknown;
  error?: { code: string; message?: string };
}

/**
 * Upper bound for device tool payloads that ride one frame, in **raw** bytes —
 * both the phone→bridge `device/tool/result` value and the bridge→phone
 * `fs.write` base64 `data` (compared after decoding to raw size).
 */
export const DEVICE_RESULT_LIMIT = DEVICE_TOOL_RESULT_MAX_BYTES;
const DEFAULT_DEADLINE_MS = 30_000;
const MAX_DEADLINE_MS = 120_000;
const callCounter = { next: 0 };

function newCallId(now: number): string {
  callCounter.next += 1;
  return "dc_" + now.toString(36) + "_" + callCounter.next.toString(36) + Math.random().toString(36).slice(2, 8);
}

function newRequestId(): string {
  return "h_" + Math.random().toString(36).slice(2, 10);
}

/**
 * Raw byte count of a base64 payload, from its encoded length. Padding is
 * stripped first so the exact figure is recovered (`4 encoded chars = 3 raw
 * bytes`); the result is compared against the raw-byte frame budget.
 */
export function base64RawBytes(data: string): number {
  const body = data.endsWith("==") ? data.slice(0, -2) : data.endsWith("=") ? data.slice(0, -1) : data;
  return Math.floor((body.length * 3) / 4);
}

/** JSON Schema types the DSH validator accepts. */
const SCHEMA_TYPES: readonly string[] = ["object", "array", "string", "number", "integer", "boolean", "null"];
const SCALAR_TYPES: readonly string[] = ["string", "number", "integer", "boolean", "null"];
const CONSTRAINT_KEYWORDS = new Set(["type", "oneOf", "properties", "required", "additionalProperties", "items", "enum", "const"]);
const ANNOTATION_KEYWORDS = new Set(["description", "title", "default", "examples"]);
/** Keywords that only make sense together with `type` or `oneOf`. */
const TYPE_SIBLING_KEYWORDS: readonly string[] = ["properties", "required", "additionalProperties", "items", "enum", "const"];
/** Where each non-type keyword is allowed, by the node's declared `type`. */
const KEYWORD_TYPES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["properties", ["object"]],
  ["required", ["object"]],
  ["additionalProperties", ["object"]],
  ["items", ["array"]],
  ["enum", SCALAR_TYPES],
  ["const", SCALAR_TYPES],
];

/**
 * Local mirror of the DSH registry's JSON Schema subset check (the one behind
 * `unsupported JSON schema: …`). Deliberately re-implemented instead of
 * imported: src never imports `@deepseek-ai/*` by name. Runs before every
 * `register()` so a schema shaped like the old author DSL — property-level
 * `required`, `type: "json"` — fails loudly here.
 */
export function assertSupportedSchemaLike(schema: unknown, path = "schema"): void {
  const violations: string[] = [];
  collectSchemaViolations(schema, path, violations);
  if (violations.length > 0) throw new Error("unsupported JSON schema: " + violations.join("; "));
}

function collectSchemaViolations(node: unknown, path: string, violations: string[]): void {
  if (typeof node !== "object" || node === null || Array.isArray(node)) {
    violations.push(path + " must be a schema object");
    return;
  }
  const record = node as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (CONSTRAINT_KEYWORDS.has(key) || ANNOTATION_KEYWORDS.has(key)) continue;
    violations.push(path + "." + key + " is not a supported keyword");
  }
  if (Object.hasOwn(record, "description") && typeof record.description !== "string") violations.push(path + ".description must be a string");
  if (Object.hasOwn(record, "title") && typeof record.title !== "string") violations.push(path + ".title must be a string");
  const hasType = Object.hasOwn(record, "type");
  const hasOneOf = Object.hasOwn(record, "oneOf");
  if (hasType && hasOneOf) {
    violations.push(path + " cannot declare both type and oneOf");
    return;
  }
  if (!hasType && !hasOneOf) {
    // Annotation-only node: the standard unconstrained-JSON form. No other
    // keyword may ride along.
    for (const key of TYPE_SIBLING_KEYWORDS) {
      if (Object.hasOwn(record, key)) violations.push(path + "." + key + " requires type or oneOf");
    }
    return;
  }
  if (hasOneOf) {
    const oneOf = record.oneOf;
    if (!Array.isArray(oneOf) || oneOf.length < 2) {
      violations.push(path + ".oneOf must be an array of at least two schemas");
      return;
    }
    oneOf.forEach((entry, index) => collectSchemaViolations(entry, path + ".oneOf[" + index + "]", violations));
    return;
  }
  const type = record.type;
  if (typeof type !== "string" || !SCHEMA_TYPES.includes(type)) {
    violations.push(path + ".type must be one of " + SCHEMA_TYPES.join("/"));
    return;
  }
  for (const [key, types] of KEYWORD_TYPES) {
    if (Object.hasOwn(record, key) && !types.includes(type)) violations.push(path + "." + key + ' is not supported on type "' + type + '"');
  }
  if (type === "object") {
    if (Object.hasOwn(record, "properties")) {
      const properties = record.properties;
      if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
        violations.push(path + ".properties must be an object of schemas");
      } else {
        for (const [name, child] of Object.entries(properties)) collectSchemaViolations(child, path + ".properties." + name, violations);
      }
    }
    if (Object.hasOwn(record, "required")) {
      const required = record.required;
      if (!Array.isArray(required) || required.some((entry) => typeof entry !== "string")) {
        violations.push(path + ".required must be an array of strings");
      } else {
        const declared = typeof record.properties === "object" && record.properties !== null && !Array.isArray(record.properties) ? (record.properties as Record<string, unknown>) : {};
        for (const key of required as string[]) {
          if (!Object.hasOwn(declared, key)) violations.push(path + '.required names "' + key + '" which is not in properties');
        }
      }
    }
    if (Object.hasOwn(record, "additionalProperties") && typeof record.additionalProperties !== "boolean") {
      violations.push(path + ".additionalProperties must be a boolean");
    }
  }
  if (type === "array" && Object.hasOwn(record, "items")) collectSchemaViolations(record.items, path + ".items", violations);
}

/**
 * Build a compiled raw parameter schema: an open object root whose property
 * `required: true` markers are hoisted into the object-level `required` array
 * (the `defineTool` compilation step). No `additionalProperties` is emitted —
 * `defineTool` does not emit one either.
 */
export function rawParams(properties: Record<string, { schema: Record<string, unknown>; required?: boolean }>): Record<string, unknown> {
  const compiled: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, property] of Object.entries(properties)) {
    compiled[name] = property.schema;
    if (property.required === true) required.push(name);
  }
  return { type: "object", properties: compiled, ...(required.length === 0 ? {} : { required }) };
}

/** Compiled result schema: `{ok: boolean}` plus one unconstrained hint key. */
export function rawResultSchema(hint: string): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: { ok: { type: "boolean" }, [hint]: {} },
    required: ["ok"],
  };
}

/**
 * Scope containment per protocol §5.12.4: `<tool-class>.<verb>:<target>`.
 * A granted scope covers the identical target and everything beneath it
 * (path prefix on the separator); `*` covers the whole tool class.
 */
export function scopeCovers(grantScope: string, requiredScope: string): boolean {
  if (grantScope === requiredScope) return true;
  const grantSeparator = grantScope.indexOf(":");
  const requiredSeparator = requiredScope.indexOf(":");
  if (grantSeparator < 1 || requiredSeparator < 1 || grantScope.slice(0, grantSeparator) !== requiredScope.slice(0, requiredSeparator)) return false;
  const grantTarget = grantScope.slice(grantSeparator + 1);
  const requiredTarget = requiredScope.slice(requiredSeparator + 1);
  if (grantTarget === "*") return true;
  if (grantTarget.endsWith("*")) {
    return requiredTarget.startsWith(grantTarget.slice(0, -1));
  }
  return requiredTarget === grantTarget || requiredTarget.startsWith(grantTarget.endsWith("/") ? grantTarget : grantTarget + "/");
}

/**
 * The device tool set. `risk: "write"` specs are omitted unless the channel is
 * constructed with `writeEnabled: true`, so the default registration is the four
 * read-only tools.
 */
export interface DeviceToolSpec {
  toolId: string;
  name: string;
  description: string;
  /** Mutating tools are gated; read tools always register. */
  risk: "read" | "write";
  /** Compiled raw JSON Schema (see {@link rawParams}). */
  parameters: Record<string, unknown>;
  resultHint: string;
  /** Maps call arguments to the scope a grant must cover. */
  scopeFor: (args: Record<string, unknown>) => string;
}

export const DEVICE_TOOL_SPECS: readonly DeviceToolSpec[] = [
  {
    toolId: "fs.list",
    name: "device_fs_list",
    description:
      "List entries under one authorized phone directory root (scope fs.list:<root>). Returns names, kinds and sizes — never content.",
    risk: "read",
    parameters: rawParams({
      root: {
        schema: { type: "string", description: "Authorized root path, e.g. /DCIM (must match a granted fs.list scope)" },
        required: true,
      },
      max: { schema: { type: "integer", description: "Maximum entries to return (default 50, cap 200)" } },
    }),
    resultHint: "entries",
    scopeFor: (args) => "fs.list:" + String(args.root ?? ""),
  },
  {
    toolId: "fs.read",
    name: "device_fs_read",
    description:
      "Read one file under an authorized phone directory (scope fs.read:<prefix>). Returns base64 bytes capped at 180 KiB raw — use offsets for larger files.",
    risk: "read",
    parameters: rawParams({
      path: { schema: { type: "string", description: "Absolute phone path under a granted fs.read scope" }, required: true },
      offset: { schema: { type: "integer", description: "Byte offset to start reading from (default 0)" } },
      maxBytes: { schema: { type: "integer", description: "Maximum raw bytes to return (default 64 KiB, cap 180 KiB)" } },
    }),
    resultHint: "bytes",
    scopeFor: (args) => "fs.read:" + String(args.path ?? ""),
  },
  {
    toolId: "media.search",
    name: "device_media_recent",
    description:
      "List the most recent phone photos/videos (MediaStore, scope media.search). Requires READ_MEDIA_* on the phone; returns metadata, not bytes.",
    risk: "read",
    parameters: rawParams({
      limit: { schema: { type: "integer", description: "Maximum items (default 20, cap 100)" } },
      days: { schema: { type: "integer", description: "Only items taken within the last N days" } },
    }),
    resultHint: "items",
    scopeFor: () => "media.search:*",
  },
  {
    toolId: "calendar.read",
    name: "device_calendar_upcoming",
    description:
      "List upcoming phone calendar events (scope calendar.read). Requires READ_CALENDAR on the phone. Read-only.",
    risk: "read",
    parameters: rawParams({
      days: { schema: { type: "integer", description: "Window in days from now (default 7, cap 31)" } },
      max: { schema: { type: "integer", description: "Maximum events (default 20, cap 100)" } },
    }),
    resultHint: "events",
    scopeFor: () => "calendar.read:*",
  },
  {
    toolId: "fs.write",
    name: "device_fs_write",
    description:
      "Write bytes to one phone file under an authorized fs.write scope. Requires the DSH approval (asked per call) AND an explicit confirmation on the phone. Never auto-retried.",
    risk: "write",
    parameters: rawParams({
      path: { schema: { type: "string", description: "Absolute phone path under a granted fs.write scope" }, required: true },
      data: { schema: { type: "string", description: "Standard base64 payload (≤180 KiB raw)" }, required: true },
      append: { schema: { type: "boolean", description: "Append instead of overwrite (default false)" } },
    }),
    resultHint: "written",
    scopeFor: (args) => "fs.write:" + String(args.path ?? ""),
  },
];

export class DeviceToolChannel {
  private readonly tools: ToolRuntimeLike;
  private readonly store: BridgeStore;
  private readonly authorize: DeviceToolChannelOptions["authorize"];
  private readonly log: DeviceToolChannelOptions["log"];
  private readonly now: () => number;
  private readonly disposers: Array<() => void> = [];
  private readonly pending = new Map<string, PendingCall>();
  private readonly acceptedById = new Map<string, PendingCall>();
  /** Latest capability report per connection; invalidated on disconnect. */
  private readonly reports = new Map<string, { connection: DeviceConnectionInfo; report: DeviceCapabilityReport[]; at: number }>();

  constructor(options: DeviceToolChannelOptions) {
    this.tools = options.tools;
    this.store = options.store;
    this.authorize = options.authorize;
    this.log = options.log;
    this.now = options.now ?? (() => Date.now());
    const writeEnabled = options.writeEnabled === true;
    for (const spec of DEVICE_TOOL_SPECS) {
      if (spec.risk === "write" && !writeEnabled) continue;
      const definition = {
        name: spec.name,
        description: spec.description,
        parameters: { ...spec.parameters, properties: { ...(spec.parameters.properties as Record<string, unknown>), deviceId: { type: "string", description: "Exact paired phone deviceId; never inferred from connection recency" } }, required: [...(spec.parameters.required as string[] ?? []), "deviceId"] },
        output: {
          schema: rawResultSchema(spec.resultHint),
          render: (_args: unknown, value: unknown) => {
            const record = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
            const summary = record[spec.resultHint];
            const count = Array.isArray(summary) ? summary.length : typeof summary === "number" ? summary : "…";
            return [{ type: "text" as const, text: spec.name + " → " + String(count) }];
          },
        },
        timeoutMs: MAX_DEADLINE_MS,
        execute: (args: Record<string, unknown>, exec: ToolRunContextLike) => this.execute(spec, args, exec),
      } satisfies ToolDefinitionLike;
      // Fail here, not inside the registry: the DSH validator rejects the
      // author-DSL shape outright and this channel is constructed in start().
      assertSupportedSchemaLike(definition.parameters, definition.name + ".parameters");
      assertSupportedSchemaLike(definition.output.schema, definition.name + ".output.schema");
      this.disposers.push(this.tools.register(definition));
    }
    // Write tools additionally ride the DSH approval flow (§5.12 / plan §1.3):
    // one `ask` per call, before any byte leaves the host. The phone-side
    // confirmation is the second, independent gate.
    options.registerPreExecute?.((toolName, args) => {
      if (toolName !== "device_fs_write") return undefined;
      return {
        kind: "ask",
        reason: "写手机文件 " + String(args.path ?? ""),
        displayReason: "允许向手机写入 " + String(args.path ?? ""),
      };
    });
  }

  /** Test-visible: reverse calls awaiting a phone result. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** Test-visible: outbound req frames awaiting their `res`. */
  get acceptedCount(): number {
    return this.acceptedById.size;
  }

  dispose(): void {
    for (const dispose of this.disposers) dispose();
    this.disposers.length = 0;
    for (const pending of this.pending.values()) {
      this.settle(pending, { ok: false, error: { code: pending.toolId === "fs.write" && pending.dispatched ? "device/result-unknown" : "device/unavailable", message: "bridge shutting down" } });
    }
    this.pending.clear();
    this.acceptedById.clear();
    this.reports.clear();
  }

  /**
   * Store a phone capability report (one per connection generation). Returns
   * the effective tool set: phone report ∩ bridge grants ∩ authorization.
   */
  async setCapabilities(connection: DeviceConnectionInfo, tools: DeviceCapabilityReport[]): Promise<{ accepted: true; effectiveTools: DeviceEffectiveTool[] }> {
    if (tools.some((tool) => typeof tool.id !== "string" || tool.id.length === 0)) {
      throw new BridgeError("protocol/args-invalid", "tools[].id must be a non-empty string");
    }
    this.reports.set(connection.id, { connection, report: tools, at: this.now() });
    const grants = this.effectiveGrantsFor(connection);
    const effectiveTools: DeviceEffectiveTool[] = tools.map((tool) => {
      const covered = grants.filter((grant) => grant.toolId === tool.id);
      const state: DeviceCapabilityReport["state"] =
        tool.state === "granted" || tool.state === "partial"
          ? covered.length > 0
            ? tool.state
            : "denied"
          : tool.state;
      return { id: tool.id, v: tool.v, scopes: covered.map((grant) => grant.scope), state };
    });
    this.log?.("info", "device/capabilities accepted: " + effectiveTools.map((tool) => tool.id + "=" + tool.state).join(", "));
    return { accepted: true, effectiveTools };
  }

  clearConnection(connectionId: string): void {
    this.reports.delete(connectionId);
    for (const pending of [...this.pending.values()]) {
      if (pending.connectionId !== connectionId) continue;
      this.settle(pending, { ok: false, error: { code: pending.toolId === "fs.write" && pending.dispatched ? "device/result-unknown" : "device/offline" } });
    }
    // Anything still keyed by request id belongs to the same dead connection.
    for (const [requestId, pending] of [...this.acceptedById]) {
      if (pending.connectionId === connectionId) this.acceptedById.delete(requestId);
    }
  }

  /**
   * Phone accepted (or fast-refused) a reverse req. An `ok` res only clears the
   * req bookkeeping — the call stays pending until its `device/tool/result`
   * frame; a refusal settles it immediately.
   * `connectionId` is the connection the frame arrived on and must be the one
   * the call was dispatched to.
   */
  onClientRes(res: ClientResFrame, connectionId: string): void {
    const pending = this.acceptedById.get(res.id);
    if (pending === undefined) return;
    if (pending.connectionId !== connectionId) {
      this.log?.("warn", "ignoring device res frame for " + res.id + " from connection " + connectionId);
      return;
    }
    this.acceptedById.delete(res.id);
    if (res.ok === false) {
      this.settle(pending, { ok: false, error: { code: res.error.code, ...(res.error.message === undefined ? {} : { message: res.error.message }) } });
    }
  }

  /**
   * Phone result for one dispatched call. Bound to the dispatching connection:
   * a frame carrying another connection's callId is ignored, never settled.
   */
  onResult(frame: DeviceToolResultFrame, connectionId: string): void {
    const pending = this.pending.get(frame.callId);
    if (pending === undefined) return;
    if (pending.connectionId !== connectionId) {
      this.log?.("warn", "ignoring device result frame for " + frame.callId + " from connection " + connectionId);
      return;
    }
    if (frame.ok) {
      this.settle(pending, { ok: true, value: frame.value });
    } else {
      const code = frame.error?.code ?? "internal/upstream-error";
      this.settle(pending, { ok: false, error: { code, ...(frame.error?.message === undefined ? {} : { message: frame.error.message }) } });
    }
  }

  /** Grant administration (`device/grant` / `device/revoke`, phone-initiated in D1). */
  async grant(connection: DeviceConnectionInfo, input: { toolId: string; scope: string; expiresAt?: number }): Promise<void> {
    if (!input.scope.startsWith(input.toolId + ":")) {
      throw new BridgeError("protocol/args-invalid", "scope must belong to toolId");
    }
    const bindingId = connection.bindingId;
    const deviceId = connection.deviceId;
    const authEpoch = connection.authEpoch;
    if (bindingId === undefined || deviceId === undefined || authEpoch === undefined) {
      throw new BridgeError("protocol/not-authenticated");
    }
    const binding = this.store.current.bindings[bindingId];
    if (binding === undefined) throw new BridgeError("auth/unknown-binding");
    await this.store.mutate((data) => {
      const grants = data.deviceGrants ?? (data.deviceGrants = {});
      // One grant per (binding, toolId, scope): re-granting refreshes it.
      const existing = Object.values(grants).find(
        (grant) => grant.bindingId === bindingId && grant.toolId === input.toolId && grant.scope === input.scope,
      );
      if (existing !== undefined) {
        existing.grantedAt = this.now();
        existing.expiresAt = input.expiresAt;
        existing.authEpoch = authEpoch;
        existing.grantedBy = "phone";
      } else {
        const grantId = "dg_" + Math.random().toString(36).slice(2, 12);
        grants[grantId] = {
          grantId,
          bindingId,
          deviceId,
          toolId: input.toolId,
          scope: input.scope,
          grantedAt: this.now(),
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          grantedBy: "phone",
          authEpoch,
        };
      }
    });
    this.log?.("info", "device grant recorded toolId=" + input.toolId + " scope=" + input.scope);
  }

  async revoke(connection: DeviceConnectionInfo, input: { toolId?: string; scope?: string }): Promise<void> {
    if (connection.bindingId === undefined) throw new BridgeError("protocol/not-authenticated");
    await this.store.mutate((data) => {
      const grants = data.deviceGrants;
      if (grants === undefined) return;
      for (const [grantId, grant] of Object.entries(grants)) {
        if (grant.bindingId !== connection.bindingId) continue;
        if (input.toolId !== undefined && grant.toolId !== input.toolId) continue;
        if (input.scope !== undefined && grant.scope !== input.scope) continue;
        delete grants[grantId];
      }
    });
    this.log?.("info", "device revoke toolId=" + String(input.toolId ?? "*") + " scope=" + String(input.scope ?? "*"));
  }

  listGrants(): Array<StoredDeviceGrant & { grantId: string }> {
    return Object.entries(this.store.current.deviceGrants ?? {}).map(([grantId, grant]) => ({ ...grant, grantId }));
  }

  private effectiveGrantsFor(connection: DeviceConnectionInfo): StoredDeviceGrant[] {
    const binding = connection.bindingId === undefined ? undefined : this.store.current.bindings[connection.bindingId];
    if (binding === undefined) return [];
    const now = this.now();
    return Object.values(this.store.current.deviceGrants ?? {}).filter((grant) => {
      if (grant.bindingId !== connection.bindingId) return false;
      if (grant.authEpoch !== binding.authEpoch) return false;
      if (grant.expiresAt !== undefined && grant.expiresAt <= now) return false;
      return true;
    });
  }

  private pickConnection(toolId: string, deviceId: unknown): DeviceConnectionInfo | undefined {
    if (typeof deviceId !== "string" || !deviceId) throw new BridgeError("protocol/args-invalid", "An explicit deviceId is required");
    const matches = [...this.reports.values()].filter((entry) => entry.connection.deviceId === deviceId);
    if (matches.length > 1) throw new BridgeError("device/conflict", "Multiple connections match the device; no implicit selection is permitted");
    const entry = matches[0];
    if (!entry) return undefined;
    if (entry.connection.capabilities?.includes("device-control/v2")) throw new BridgeError("device/owner-unavailable", "This source negotiated v2; use its trusted task tools instead of the legacy channel");
    const reported = entry.report.find((tool) => tool.id === toolId);
    return reported && (reported.state === "granted" || reported.state === "partial") ? entry.connection : undefined;
  }

  private async execute(spec: DeviceToolSpec, args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown> {
    if (exec.signal.aborted) throw new BridgeError("device/cancelled");
    // Client-side size error: refuse before touching the device, so a payload
    // that could never fit one frame never reaches the transport. Keyed to the
    // only base64 payload tool today; a future payload-bearing tool needs its
    // own pre-check here.
    if (spec.toolId === "fs.write") {
      assertWritePayloadFits(args);
      throw new BridgeError("device/owner-unavailable", "Legacy writes have no trusted source/task context; use negotiated v2 task tools");
    }

    const connection = this.pickConnection(spec.toolId, args.deviceId);
    if (connection === undefined) {
      throw new BridgeError(this.reports.size === 0 ? "device/not-ready" : "device/scope-not-granted", undefined, { tool: spec.toolId });
    }
    const authorization = this.authorize(connection);
    if (!authorization.ok) throw new BridgeError(authorization.code);
    if (connection.authLeaseExpiresAt !== undefined && this.now() >= connection.authLeaseExpiresAt) throw new BridgeError("auth/lease-expired");

    const requiredScope = spec.scopeFor(args);
    const grants = this.effectiveGrantsFor(connection);
    const covering = grants.filter((grant) => grant.toolId === spec.toolId && scopeCovers(grant.scope, requiredScope));
    if (covering.length === 0) {
      throw new BridgeError("device/scope-not-granted", undefined, { tool: spec.toolId, scope: requiredScope });
    }

    const callId = newCallId(this.now());
    const deadlineMs = Math.min(MAX_DEADLINE_MS, DEFAULT_DEADLINE_MS, connection.authLeaseExpiresAt === undefined ? MAX_DEADLINE_MS : Math.max(0, connection.authLeaseExpiresAt - this.now()));
    const requestId = newRequestId();
    const coveringScope = covering[0]?.scope;
    return await new Promise<unknown>((resolve, reject) => {
      const pending: PendingCall = {
        callId,
        requestId,
        toolId: spec.toolId,
        connectionId: connection.id,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.sendCancel(connection, callId, "deadline");
          this.settle(pending, { ok: false, error: { code: spec.risk === "write" && pending.dispatched ? "device/result-unknown" : "device/timeout", message: spec.risk === "write" ? "写入结果未确认，请检查手机目标文件后再决定是否重试" : "设备操作已超时" } });
        }, deadlineMs),
      };
      const onAbort = (): void => {
        this.sendCancel(connection, callId, "caller-aborted");
        this.settle(pending, { ok: false, error: { code: spec.risk === "write" && pending.dispatched ? "device/result-unknown" : "device/cancelled", message: spec.risk === "write" ? "写入请求已取消，但结果未确认，请先检查目标文件" : "设备操作已取消" } });
      };
      pending.abort = onAbort;
      pending.signal = exec.signal;
      this.pending.set(callId, pending);
      this.acceptedById.set(requestId, pending);
      exec.signal.addEventListener("abort", onAbort, { once: true });
      if (exec.signal.aborted) { onAbort(); return; }
      pending.dispatched = true;
      const sent = connection.send(makeDeviceToolCall({ id: requestId, args: { callId, tool: spec.toolId, ...(coveringScope === undefined ? {} : { scope: coveringScope }), args, deadlineMs } }));
      if (!sent) {
        pending.dispatched = false;
        this.settle(pending, { ok: false, error: { code: "device/offline" } });
        return;
      }
      this.log?.("info", "device call dispatched callId=" + callId + " tool=" + spec.toolId);
    });
  }

  private sendCancel(connection: DeviceConnectionInfo, callId: string, reason: string): void {
    connection.send(makeDeviceToolCancel({ id: newRequestId(), args: { callId, reason } }));
  }

  private settle(pending: PendingCall, outcome: CallOutcome): void {
    if (!this.pending.delete(pending.callId)) return;
    clearTimeout(pending.timer);
    if (pending.abort) pending.signal?.removeEventListener("abort", pending.abort);
    this.acceptedById.delete(pending.requestId);
    if (outcome.ok) {
      pending.resolve(outcome.value ?? { ok: true });
    } else {
      pending.reject(new BridgeError(outcome.error?.code ?? "internal/upstream-error", outcome.error?.message));
    }
  }
}

/** Reject a base64 `data` argument whose raw size exceeds the frame budget. */
function assertWritePayloadFits(args: Record<string, unknown>): void {
  const data = args.data;
  if (typeof data !== "string") throw new BridgeError("protocol/args-invalid", "data must be a base64 string");
  const rawBytes = base64RawBytes(data);
  if (rawBytes > DEVICE_RESULT_LIMIT) {
    throw new BridgeError("device/too-large", "write payload exceeds the device frame budget", { limit: DEVICE_RESULT_LIMIT, bytes: rawBytes });
  }
}
