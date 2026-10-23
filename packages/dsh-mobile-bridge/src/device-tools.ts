/**
 * Device tool channel (protocol §5.12): registers read-only device tools on
 * the Host `tools` runtime and dispatches their executions to the phone over
 * the existing WSS as bridge→phone `req` frames — the protocol's one reverse
 * RPC direction.
 *
 * Authorization model (declaration ≠ self-report):
 *  - the phone reports per-tool state via `device/capabilities` (advisory);
 *  - the bridge keeps {@link StoredDeviceGrant} rows as the truth and
 *    intersects them with the report before any dispatch;
 *  - a dispatch additionally re-runs the connection authorization check, so a
 *    revoked binding can never be reached through this channel either.
 *
 * Dispatch semantics: one `dc_*` callId per execution, idempotent at the
 * transport layer (a replayed callId with identical arguments returns the
 * recorded outcome; different arguments fail as `device/conflict`), bounded by
 * `deadlineMs` with a bridge-side fallback timer, cancellable via
 * `device/tool/cancel` or the DSH tool `exec.signal`. Connection loss fails
 * every pending call for that connection with `device/offline`.
 *
 * The structural `ToolRuntimeLike` follows the repo discipline of never
 * importing `@deepseek-ai/*` by name: definitions are plain objects matching
 * the DSH tool DSL (see dsh-tool-present's `defineTool` output).
 */
import {
  BridgeError,
  makeDeviceToolCall,
  makeDeviceToolCancel,
  type ClientResFrame,
  type DeviceCapabilityReport,
  type DeviceEffectiveTool,
  type DeviceToolResultFrame,
} from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";
import type { BridgeStore, StoredDeviceGrant } from "./store.ts";

/** Structural view of the DSH Host `tools` runtime (register + disposer). */
export interface ToolRuntimeLike {
  register(definition: ToolDefinitionLike): () => void;
}

/** Structural view of the DSH tool DSL definition object. */
export interface ToolDefinitionLike {
  name: string;
  description: string;
  /** DSH ParameterSchemaSpec: implicit open object root, per-property required. */
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: unknown) => Array<{ type: "text"; text: string }>;
  };
  timeoutMs?: number;
  execute(args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown>;
}

/** Structural view of the tool execution context the registry passes. */
export interface ToolRunContextLike {
  signal: AbortSignal;
  callId?: string;
}

export interface DeviceConnectionInfo {
  id: string;
  deviceId?: string;
  bindingId?: string;
  authEpoch?: number;
  send(frame: Parameters<MobileSink["send"]>[0]): boolean;
}

export interface DeviceToolChannelOptions {
  tools: ToolRuntimeLike;
  store: BridgeStore;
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
  toolId: string;
  connectionId: string;
  argsJson: string;
  resolve: (value: unknown) => void;
  reject: (error: BridgeError) => void;
  timer: ReturnType<typeof setTimeout>;
  accepted: boolean;
  abort?: () => void;
}

interface CompletedCall {
  ok: boolean;
  value?: unknown;
  error?: { code: string; message?: string };
}

/** Upper bound for tool results that ride one phone→bridge frame (256 KiB inbound ceiling). */
const DEVICE_RESULT_MAX_BYTES = 180 * 1024;
const DEFAULT_DEADLINE_MS = 30_000;
const MAX_DEADLINE_MS = 120_000;
const COMPLETED_RETENTION_MS = 3_600_000;
const callCounter = { next: 0 };

function newCallId(now: number): string {
  callCounter.next += 1;
  return "dc_" + now.toString(36) + "_" + callCounter.next.toString(36) + Math.random().toString(36).slice(2, 8);
}

function newRequestId(): string {
  return "h_" + Math.random().toString(36).slice(2, 10);
}

/**
 * Scope containment per protocol §5.12.4: `<tool-class>.<verb>:<target>`.
 * A granted scope covers the identical target and everything beneath it
 * (path prefix on the separator); `*` covers the whole tool class.
 */
export function scopeCovers(grantScope: string, requiredScope: string): boolean {
  if (grantScope === requiredScope) return true;
  const grantTarget = grantScope.split(":")[1];
  const requiredTarget = requiredScope.split(":")[1];
  if (grantTarget === undefined || requiredTarget === undefined) return false;
  if (grantTarget === "*") return true;
  if (grantTarget.endsWith("*")) {
    return requiredTarget.startsWith(grantTarget.slice(0, -1));
  }
  return requiredTarget === grantTarget || requiredTarget.startsWith(grantTarget.endsWith("/") ? grantTarget : grantTarget + "/");
}

/** The D1 read-only tool set. Write tools arrive with D2 behind their own gates. */
export interface DeviceToolSpec {
  toolId: string;
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  resultHint: string;
  /** Maps call arguments to the scope a grant must cover. */
  scopeFor: (args: Record<string, unknown>) => string;
}

export const READ_ONLY_DEVICE_TOOLS: readonly DeviceToolSpec[] = [
  {
    toolId: "fs.list",
    name: "device_fs_list",
    description:
      "List entries under one authorized phone directory root (scope fs.read:<root>). Returns names, kinds and sizes — never content.",
    parameters: {
      root: { type: "string", required: true, description: "Authorized root path, e.g. /DCIM (must match a granted fs.read scope)" },
      max: { type: "integer", description: "Maximum entries to return (default 50, cap 200)" },
    },
    resultHint: "entries",
    scopeFor: (args) => "fs.read:" + String(args.root ?? ""),
  },
  {
    toolId: "fs.read",
    name: "device_fs_read",
    description:
      "Read one file under an authorized phone directory (scope fs.read:<prefix>). Returns base64 bytes capped at 180 KiB — use offsets for larger files.",
    parameters: {
      path: { type: "string", required: true, description: "Absolute phone path under a granted fs.read scope" },
      offset: { type: "integer", description: "Byte offset to start reading from (default 0)" },
      maxBytes: { type: "integer", description: "Maximum raw bytes to return (default 64 KiB, cap 180 KiB)" },
    },
    resultHint: "bytes",
    scopeFor: (args) => "fs.read:" + String(args.path ?? ""),
  },
  {
    toolId: "media.search",
    name: "device_media_recent",
    description:
      "List the most recent phone photos/videos (MediaStore, scope media.search). Requires READ_MEDIA_* on the phone; returns metadata, not bytes.",
    parameters: {
      limit: { type: "integer", description: "Maximum items (default 20, cap 100)" },
      days: { type: "integer", description: "Only items taken within the last N days" },
    },
    resultHint: "items",
    scopeFor: () => "media.search:*",
  },
  {
    toolId: "calendar.read",
    name: "device_calendar_upcoming",
    description:
      "List upcoming phone calendar events (scope calendar.read). Requires READ_CALENDAR on the phone. Read-only.",
    parameters: {
      days: { type: "integer", description: "Window in days from now (default 7, cap 31)" },
      max: { type: "integer", description: "Maximum events (default 20, cap 100)" },
    },
    resultHint: "events",
    scopeFor: () => "calendar.read:*",
  },
  {
    toolId: "fs.write",
    name: "device_fs_write",
    description:
      "Write bytes to one phone file under an authorized fs.write scope. Requires the DSH approval (asked per call) AND an explicit confirmation on the phone. Never auto-retried.",
    parameters: {
      path: { type: "string", required: true, description: "Absolute phone path under a granted fs.write scope" },
      data: { type: "string", required: true, description: "Standard base64 payload (≤180 KiB raw)" },
      append: { type: "boolean", description: "Append instead of overwrite (default false)" },
    },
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
  private readonly completed = new Map<string, CompletedCall & { at: number }>();
  /** Latest capability report per connection; invalidated on disconnect. */
  private readonly reports = new Map<string, { connection: DeviceConnectionInfo; report: DeviceCapabilityReport[]; at: number }>();

  constructor(options: DeviceToolChannelOptions) {
    this.tools = options.tools;
    this.store = options.store;
    this.authorize = options.authorize;
    this.log = options.log;
    this.now = options.now ?? (() => Date.now());
    for (const spec of READ_ONLY_DEVICE_TOOLS) {
      this.disposers.push(
        this.tools.register({
          name: spec.name,
          description: spec.description,
          parameters: spec.parameters,
          output: {
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                ok: { type: "boolean", required: true },
                [spec.resultHint]: { type: "json" },
              },
            },
            render: (_args, value) => {
              const record = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
              const summary = record[spec.resultHint];
              const count = Array.isArray(summary) ? summary.length : typeof summary === "number" ? summary : "…";
              return [{ type: "text", text: spec.name + " → " + String(count) }];
            },
          },
          timeoutMs: MAX_DEADLINE_MS,
          execute: (args, exec) => this.execute(spec, args, exec),
        }),
      );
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

  dispose(): void {
    for (const dispose of this.disposers) dispose();
    this.disposers.length = 0;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("device/unavailable", "bridge shutting down"));
    }
    this.pending.clear();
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
      const covered = grants.filter((grant) => grant.toolId === tool.id || scopeCovers(grant.scope, tool.id + ":*"));
      const state: DeviceCapabilityReport["state"] =
        tool.state === "granted" || tool.state === "partial"
          ? covered.length > 0
            ? "granted"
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
      this.settle(pending, { ok: false, error: { code: "device/offline" } });
    }
  }

  /** Phone accepted (or fast-refused) a reverse req; only fast-fail matters. */
  onClientRes(res: ClientResFrame): void {
    const pending = this.acceptedById.get(res.id);
    if (pending === undefined) return;
    this.acceptedById.delete(res.id);
    if (res.ok === false) {
      this.settle(pending, { ok: false, error: { code: res.error.code, ...(res.error.message === undefined ? {} : { message: res.error.message }) } });
    } else {
      pending.accepted = true;
    }
  }

  onResult(frame: DeviceToolResultFrame): void {
    const pending = this.pending.get(frame.callId);
    if (pending === undefined) return;
    if (frame.ok) {
      this.settle(pending, { ok: true, value: frame.value });
    } else {
      const code = frame.error?.code ?? "internal/upstream-error";
      this.settle(pending, { ok: false, error: { code, ...(frame.error?.message === undefined ? {} : { message: frame.error.message }) } });
    }
  }

  /** Grant administration (`device/grant` / `device/revoke`, phone-initiated in D1). */
  async grant(connection: DeviceConnectionInfo, input: { toolId: string; scope: string; expiresAt?: number }): Promise<void> {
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

  private pickConnection(toolId: string): DeviceConnectionInfo | undefined {
    let newest: { connection: DeviceConnectionInfo; report: DeviceCapabilityReport[]; at: number } | undefined;
    for (const entry of this.reports.values()) {
      if (newest === undefined || entry.at > newest.at) newest = entry;
    }
    if (newest === undefined) return undefined;
    const reported = newest.report.find((tool) => tool.id === toolId);
    if (reported === undefined || (reported.state !== "granted" && reported.state !== "partial")) return undefined;
    return newest.connection;
  }

  private async execute(spec: DeviceToolSpec, args: Record<string, unknown>, exec: ToolRunContextLike): Promise<unknown> {
    const connection = this.pickConnection(spec.toolId);
    if (connection === undefined) {
      throw new BridgeError(this.reports.size === 0 ? "device/not-ready" : "device/scope-not-granted", undefined, { tool: spec.toolId });
    }
    const authorization = this.authorize(connection);
    if (!authorization.ok) throw new BridgeError("device/revoked");

    const requiredScope = spec.scopeFor(args);
    const grants = this.effectiveGrantsFor(connection);
    const covering = grants.filter((grant) => grant.toolId === spec.toolId && scopeCovers(grant.scope, requiredScope));
    if (covering.length === 0) {
      throw new BridgeError("device/scope-not-granted", undefined, { tool: spec.toolId, scope: requiredScope });
    }

    const callId = newCallId(this.now());
    const argsJson = JSON.stringify(args);
    const deadlineMs = Math.min(MAX_DEADLINE_MS, DEFAULT_DEADLINE_MS);
    const requestId = newRequestId();
    const coveringScope = covering[0]?.scope;
    return await new Promise<unknown>((resolve, reject) => {
      const pending: PendingCall = {
        callId,
        toolId: spec.toolId,
        connectionId: connection.id,
        argsJson,
        resolve,
        reject,
        accepted: false,
        timer: setTimeout(() => {
          this.sendCancel(connection, callId, "deadline");
          this.settle(pending, { ok: false, error: { code: "device/timeout" } });
        }, deadlineMs),
      };
      const onAbort = (): void => {
        this.sendCancel(connection, callId, "caller-aborted");
        this.settle(pending, { ok: false, error: { code: "device/cancelled" } });
      };
      pending.abort = onAbort;
      this.pending.set(callId, pending);
      this.acceptedById.set(requestId, pending);
      exec.signal.addEventListener("abort", onAbort, { once: true });
      const sent = connection.send(makeDeviceToolCall({ id: requestId, args: { callId, tool: spec.toolId, ...(coveringScope === undefined ? {} : { scope: coveringScope }), args, deadlineMs } }));
      if (!sent) {
        this.settle(pending, { ok: false, error: { code: "device/offline" } });
        return;
      }
      this.log?.("info", "device call dispatched callId=" + callId + " tool=" + spec.toolId);
    });
  }

  private sendCancel(connection: DeviceConnectionInfo, callId: string, reason: string): void {
    connection.send(makeDeviceToolCancel({ id: newRequestId(), args: { callId, reason } }));
  }

  private settle(pending: PendingCall, outcome: CompletedCall): void {
    if (!this.pending.delete(pending.callId)) return;
    clearTimeout(pending.timer);
    // Retain the outcome for transport-level idempotency replays.
    const completed = { ...outcome, at: this.now() };
    this.completed.set(pending.callId, completed);
    if (this.completed.size > 256) {
      const oldest = [...this.completed.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest !== undefined) this.completed.delete(oldest[0]);
    }
    if (completed.ok) {
      pending.resolve(completed.value ?? { ok: true });
    } else {
      pending.reject(new BridgeError(completed.error?.code ?? "internal/upstream-error", completed.error?.message));
    }
  }
}

/** Size guard shared with the phone contract: results must fit one frame. */
export const DEVICE_RESULT_LIMIT = DEVICE_RESULT_MAX_BYTES;
