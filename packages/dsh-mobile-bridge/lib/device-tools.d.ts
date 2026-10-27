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
import { type ClientResFrame, type DeviceCapabilityReport, type DeviceEffectiveTool, type DeviceToolResultFrame } from "@dsh-mobile/protocol";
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
        render: (args: unknown, value: unknown) => Array<{
            type: "text";
            text: string;
        } | {
            type: "image";
            attachment: unknown;
        }>;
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
    authorize: (connection: DeviceConnectionInfo) => {
        ok: true;
    } | {
        ok: false;
        code: string;
    };
    /**
     * DSH-side approval hook (plan §1.3 gate ④): registers a `tools/pre-execute`
     * listener so write tools surface the official approval flow before
     * execution. Absent ⇒ no DSH approval (dev profiles).
     */
    registerPreExecute?: (handler: (toolName: string, args: Record<string, unknown>) => {
        kind: "ask";
        reason: string;
        displayReason?: string;
    } | undefined) => void;
    log?: (level: "info" | "warn" | "error", message: string) => void;
    now?: () => number;
}
/**
 * Upper bound for device tool payloads that ride one frame, in **raw** bytes —
 * both the phone→bridge `device/tool/result` value and the bridge→phone
 * `fs.write` base64 `data` (compared after decoding to raw size).
 */
export declare const DEVICE_RESULT_LIMIT: number;
/**
 * Raw byte count of a base64 payload, from its encoded length. Padding is
 * stripped first so the exact figure is recovered (`4 encoded chars = 3 raw
 * bytes`); the result is compared against the raw-byte frame budget.
 */
export declare function base64RawBytes(data: string): number;
/**
 * Local mirror of the DSH registry's JSON Schema subset check (the one behind
 * `unsupported JSON schema: …`). Deliberately re-implemented instead of
 * imported: src never imports `@deepseek-ai/*` by name. Runs before every
 * `register()` so a schema shaped like the old author DSL — property-level
 * `required`, `type: "json"` — fails loudly here.
 */
export declare function assertSupportedSchemaLike(schema: unknown, path?: string): void;
/**
 * Build a compiled raw parameter schema: an open object root whose property
 * `required: true` markers are hoisted into the object-level `required` array
 * (the `defineTool` compilation step). No `additionalProperties` is emitted —
 * `defineTool` does not emit one either.
 */
export declare function rawParams(properties: Record<string, {
    schema: Record<string, unknown>;
    required?: boolean;
}>): Record<string, unknown>;
/** Compiled result schema: `{ok: boolean}` plus one unconstrained hint key. */
export declare function rawResultSchema(hint: string): Record<string, unknown>;
/**
 * Scope containment per protocol §5.12.4: `<tool-class>.<verb>:<target>`.
 * A granted scope covers the identical target and everything beneath it
 * (path prefix on the separator); `*` covers the whole tool class.
 */
export declare function scopeCovers(grantScope: string, requiredScope: string): boolean;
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
export declare const DEVICE_TOOL_SPECS: readonly DeviceToolSpec[];
export declare class DeviceToolChannel {
    private readonly tools;
    private readonly store;
    private readonly authorize;
    private readonly log;
    private readonly now;
    private readonly disposers;
    private readonly pending;
    private readonly acceptedById;
    /** Latest capability report per connection; invalidated on disconnect. */
    private readonly reports;
    constructor(options: DeviceToolChannelOptions);
    /** Test-visible: reverse calls awaiting a phone result. */
    get pendingCount(): number;
    /** Test-visible: outbound req frames awaiting their `res`. */
    get acceptedCount(): number;
    dispose(): void;
    /**
     * Store a phone capability report (one per connection generation). Returns
     * the effective tool set: phone report ∩ bridge grants ∩ authorization.
     */
    setCapabilities(connection: DeviceConnectionInfo, tools: DeviceCapabilityReport[]): Promise<{
        accepted: true;
        effectiveTools: DeviceEffectiveTool[];
    }>;
    clearConnection(connectionId: string): void;
    /**
     * Phone accepted (or fast-refused) a reverse req. An `ok` res only clears the
     * req bookkeeping — the call stays pending until its `device/tool/result`
     * frame; a refusal settles it immediately.
     * `connectionId` is the connection the frame arrived on and must be the one
     * the call was dispatched to.
     */
    onClientRes(res: ClientResFrame, connectionId: string): void;
    /**
     * Phone result for one dispatched call. Bound to the dispatching connection:
     * a frame carrying another connection's callId is ignored, never settled.
     */
    onResult(frame: DeviceToolResultFrame, connectionId: string): void;
    /** Grant administration (`device/grant` / `device/revoke`, phone-initiated in D1). */
    grant(connection: DeviceConnectionInfo, input: {
        toolId: string;
        scope: string;
        expiresAt?: number;
    }): Promise<void>;
    revoke(connection: DeviceConnectionInfo, input: {
        toolId?: string;
        scope?: string;
    }): Promise<void>;
    listGrants(): Array<StoredDeviceGrant & {
        grantId: string;
    }>;
    private effectiveGrantsFor;
    private pickConnection;
    private execute;
    private sendCancel;
    private settle;
}
