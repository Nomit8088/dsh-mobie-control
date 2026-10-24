/**
 * Phone-side device tool executor (protocol §5.12): receives bridge-dispatched
 * `device/tool/call`s, runs them against the platform kernel and reports
 * exactly one `device/tool/result` per callId.
 *
 * Orchestration here is RN-free (unit-testable); the platform kernel
 * (`DeviceKernel`) is bound to the native module in bootstrap. Security rules:
 *  - `fs.*` paths are validated against the kernel's ALLOWED ROOTS — the scope
 *    string from the bridge is advisory, the phone re-checks containment;
 *  - reads additionally pass the L2 read policy (`ReadGate`), so a revoked or
 *    never-granted root cannot be read just because the bridge asked;
 *  - writes re-confirm on the phone EVERY time: a live WriteTicket is policy
 *    authorisation only and never suppresses the physical-device alert;
 *  - results are size-guarded (raw bytes): one result rides one ≤180 KiB
 *    inbound frame;
 *  - permission failures map to `device/permission-denied`, never a generic
 *    error, so the model can tell the user what to enable.
 */
import { DEVICE_TOOL_RESULT_MAX_BYTES } from "@dsh-mobile/protocol";

/** One tool's platform state for `device/capabilities` reporting. */
export interface DeviceToolState {
  id: string;
  v: number;
  state: "granted" | "partial" | "denied" | "unavailable" | "unsupported";
  granted?: string[];
}

/** Read-only + write platform kernel implemented by the native module (D1/D2 set). */
export interface DeviceKernel {
  /** Directory roots fs.* calls may touch, as canonical absolute paths. */
  fsRoots(): string[];
  /**
   * Optional async refresh of {@link fsRoots}: SAF grants change while the
   * session is live, so the executor re-reads before enforcing containment.
   */
  refreshFsRoots?(): Promise<void>;
  fsList(root: string, max: number): Promise<Array<{ name: string; kind: "file" | "directory"; bytes?: number }>>;
  fsRead(path: string, offset: number, maxBytes: number): Promise<{ data: string; bytes: number; eof: boolean }>;
  fsWrite?(path: string, dataBase64: string, append: boolean): Promise<{ bytes: number }>;
  mediaRecent(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  calendarUpcoming(days: number, max: number): Promise<Array<Record<string, unknown>>>;
  /** Current per-tool platform states (permissions etc.). */
  toolStates(): Promise<DeviceToolState[]>;
}

/** Write-side collaborators (D2): policy truth + the human confirmation gate. */
export interface WriteGate {
  /**
   * Phone-local confirm dialog; resolves false ⇒ device/user-rejected.
   * Called on EVERY write, including ticket-backed ones — the ticket is policy
   * authorisation, not permission to skip the physical-device alert.
   */
  confirmWrite(path: string, bytes: number): Promise<boolean>;
  /** L2 policy engine (FilePolicyEngine-shaped subset). */
  resolveWrite(path: string, bytes?: number): Promise<
    | { kind: "allow"; grant: { grantId: string }; viaTicket?: { ticketId: string } }
    | { kind: "deny"; reason: string }
    | { kind: "needs-confirm"; grant: { grantId: string }; prompt: { path: string } }
  >;
  approveWrite(grantId: string, targetPrefix: string): Promise<{ ticketId: string }>;
  consumeTicket(ticketId: string, target: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/**
 * Read-side policy gate (L2 `FilePolicyEngine.resolveRead` subset). Structurally
 * typed so the phone executor does not depend on the policy module.
 */
export interface ReadGate {
  resolveRead(target: string): Promise<{ kind: "allow" } | { kind: "deny"; reason: string }>;
}

/** Upper bound mirroring the bridge's inbound frame budget with headroom. */
export const DEVICE_RESULT_MAX_BYTES = DEVICE_TOOL_RESULT_MAX_BYTES;
const DEFAULT_FS_READ_BYTES = 64 * 1024;

export class DeviceExecutorError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "DeviceExecutorError";
  }
}

interface ActiveCall {
  callId: string;
  abort: AbortController;
}

function canonicalPhonePath(path: string): string {
  return path.replace(/\/+$/, "");
}

/** Containment against the kernel's allowed roots (§5.12.4 rule 2). */
export function pathWithinRoots(path: string, roots: readonly string[]): boolean {
  const target = canonicalPhonePath(path);
  return roots.some((root) => {
    const base = canonicalPhonePath(root);
    return target === base || target.startsWith(base + "/");
  });
}

export interface DeviceCallSink {
  sendDeviceResult(input: { callId: string; ok: boolean; value?: unknown; error?: { code: string; message?: string; retryable?: boolean }; durationMs?: number }): void;
}

export class DeviceExecutor {
  private readonly active = new Map<string, ActiveCall>();
  private readonly kernel: DeviceKernel;
  private readonly sink: DeviceCallSink;
  private readonly log?: (line: string) => void;
  private readonly writeGate?: WriteGate;
  private readonly readGate?: ReadGate;

  constructor(
    kernel: DeviceKernel,
    sink: DeviceCallSink,
    log?: (line: string) => void,
    writeGate?: WriteGate,
    readGate?: ReadGate,
  ) {
    this.kernel = kernel;
    this.sink = sink;
    this.log = log;
    this.writeGate = writeGate;
    this.readGate = readGate;
  }

  /** Bridge dispatch entry; must be answered with exactly one result. */
  async handle(
    args: { callId: string; tool: string; args: Record<string, unknown>; deadlineMs?: number },
    respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void,
  ): Promise<void> {
    const started = Date.now();
    const call: ActiveCall = { callId: args.callId, abort: new AbortController() };
    if (this.active.has(args.callId)) {
      // Same callId dispatched twice: the bridge replays only after a lost
      // connection, which cleared this table — a duplicate on one connection
      // is a protocol violation, refused.
      respond({ ok: false, code: "device/conflict", message: "duplicate callId " + args.callId });
      return;
    }
    this.active.set(args.callId, call);
    try {
      const value = await this.run(args.tool, args.args, call.abort.signal);
      respond({ ok: true });
      this.sink.sendDeviceResult({ callId: args.callId, ok: true, value, durationMs: Date.now() - started });
    } catch (error) {
      const code = error instanceof DeviceExecutorError ? error.code : error instanceof Error && error.name === "AbortError" ? "device/cancelled" : "internal/upstream-error";
      const message = error instanceof Error ? error.message : String(error);
      respond({ ok: false, code, message });
      this.sink.sendDeviceResult({
        callId: args.callId,
        ok: false,
        error: { code, message, retryable: false },
        durationMs: Date.now() - started,
      });
    } finally {
      this.active.delete(args.callId);
    }
  }

  /** Best-effort cancellation (§5.12.3): the in-flight call sees its signal abort. */
  cancel(callId: string): void {
    this.active.get(callId)?.abort.abort();
  }

  cancelAll(): void {
    for (const call of this.active.values()) call.abort.abort();
    this.active.clear();
  }

  toolStates(): Promise<DeviceToolState[]> {
    return this.kernel.toolStates();
  }

  /**
   * Fresh allowed-roots view. A refresh failure keeps the last known snapshot:
   * a read-side call must never become allowed because the permission probe
   * itself failed.
   */
  private async allowedRoots(): Promise<readonly string[]> {
    try {
      await this.kernel.refreshFsRoots?.();
    } catch {
      // keep the last known view
    }
    return this.kernel.fsRoots();
  }

  /** Containment + L2 read policy for one read-side target. */
  private async assertReadable(target: string, what: string): Promise<void> {
    if (!pathWithinRoots(target, await this.allowedRoots())) {
      throw new DeviceExecutorError("device/scope-not-granted", what + " outside the phone's allowed roots");
    }
    const gate = this.readGate;
    if (gate === undefined) return;
    const decision = await gate.resolveRead(target);
    if (decision.kind === "deny") {
      throw new DeviceExecutorError("device/scope-not-granted", what + " rejected by the read policy: " + decision.reason);
    }
  }

  private async run(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    switch (tool) {
      case "fs.list": {
        const root = typeof args.root === "string" ? args.root : "";
        await this.assertReadable(root, "root");
        const max = clampInt(args.max, 1, 200, 50);
        return { ok: true, entries: await this.kernel.fsList(root, max) };
      }
      case "fs.read": {
        const path = typeof args.path === "string" ? args.path : "";
        await this.assertReadable(path, "path");
        const offset = args.offset === undefined ? 0 : clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
        const maxBytes = clampInt(args.maxBytes, 1, DEVICE_RESULT_MAX_BYTES, DEFAULT_FS_READ_BYTES);
        const value = await this.kernel.fsRead(path, offset, maxBytes);
        signal.throwIfAborted();
        return { ok: true, ...value };
      }
      case "fs.write": {
        // Write gate (protocol §5.12 / plan §1.3): L2 policy + human confirm on
        // the phone. The DSH-side approval already happened (pre-execute ask);
        // this is the second, physical-device confirmation. Two independent
        // layers, so a live WriteTicket must NOT skip the alert: the ticket
        // authorises the policy layer, the user authorises this particular
        // write — every time.
        const gate = this.writeGate;
        const write = this.kernel.fsWrite;
        const path = typeof args.path === "string" ? args.path : "";
        const data = typeof args.data === "string" ? args.data : "";
        const append = args.append === true;
        if (gate === undefined || write === undefined) {
          throw new DeviceExecutorError("device/unavailable", "此构建不支持写手机文件");
        }
        if (!pathWithinRoots(path, await this.allowedRoots())) {
          throw new DeviceExecutorError("device/scope-not-granted", "path outside the phone's allowed roots");
        }
        if (data.length === 0) throw new DeviceExecutorError("device/permission-denied", "空载荷");
        // Budget is raw bytes; base64 is the transport encoding only.
        const rawBytes = Math.floor((data.length * 3) / 4);
        if (rawBytes > DEVICE_RESULT_MAX_BYTES) {
          throw new DeviceExecutorError("device/too-large", "单次写入超过 180 KiB（原始字节）上限");
        }
        const decision = await gate.resolveWrite(path, rawBytes);
        if (decision.kind === "deny") {
          throw new DeviceExecutorError("device/scope-not-granted", "写入被策略拒绝：" + decision.reason);
        }
        // Policy allowed it (with or without a ticket) — still ask the human.
        const confirmed = await gate.confirmWrite(path, rawBytes);
        if (!confirmed) throw new DeviceExecutorError("device/user-rejected", "用户拒绝了本次写入");
        let ticketId: string | undefined = decision.kind === "allow" ? decision.viaTicket?.ticketId : undefined;
        if (decision.kind === "needs-confirm") {
          const ticket = await gate.approveWrite(decision.grant.grantId, parentPrefix(path));
          ticketId = ticket.ticketId;
        }
        const consume = await gate.consumeTicket(ticketId ?? "", path);
        if (!consume.ok) {
          throw new DeviceExecutorError("device/scope-not-granted", "写入票据无效：" + consume.reason);
        }
        const outcome = await write(path, data, append);
        signal.throwIfAborted();
        this.log?.("device write path=<redacted> bytes=" + String(outcome.bytes) + " append=" + String(append));
        return { ok: true, written: outcome.bytes };
      }
      case "media.search": {
        const limit = clampInt(args.limit, 1, 100, 20);
        const days = args.days === undefined ? undefined : clampInt(args.days, 1, 3650, 30);
        return { ok: true, items: await this.kernel.mediaRecent(limit, days) };
      }
      case "calendar.read": {
        const days = clampInt(args.days, 1, 31, 7);
        const max = clampInt(args.max, 1, 100, 20);
        return { ok: true, events: await this.kernel.calendarUpcoming(days, max) };
      }
      default:
        throw new DeviceExecutorError("device/unknown-tool", "tool " + tool + " is not implemented on this phone");
    }
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** Ticket prefix for one write: the parent segment (file-level granularity). */
export function parentPrefix(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut <= 0 ? path : path.slice(0, cut);
}
