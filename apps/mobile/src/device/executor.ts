/** Phone-local executor shared by remote RPC and local assistant calls. */
import { DEVICE_TOOL_RESULT_MAX_BYTES } from "@dsh-mobile/protocol";

export interface DeviceToolState {
  id: string;
  v: number;
  state: "granted" | "partial" | "denied" | "unavailable" | "unsupported";
  granted?: string[];
}
export interface DeviceKernel {
  fsRoots(): string[];
  refreshFsRoots?(): Promise<void>;
  fsList(root: string, max: number): Promise<Array<{ name: string; kind: "file" | "directory"; bytes?: number; path?: string }>>;
  fsRead(path: string, offset: number, maxBytes: number): Promise<{ data: string; bytes: number; eof: boolean }>;
  fsWrite?(path: string, dataBase64: string, append: boolean): Promise<{ bytes: number }>;
  mediaRecent(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  calendarUpcoming(days: number, max: number): Promise<Array<Record<string, unknown>>>;
  toolStates(): Promise<DeviceToolState[]>;
}
export interface WriteGate {
  confirmWrite(path: string, bytes: number, options?: { signal?: AbortSignal; append?: boolean; preview?: string }): Promise<boolean>;
  resolveWrite(path: string, bytes?: number): Promise<
    | { kind: "allow"; grant: { grantId: string }; viaTicket?: { ticketId: string } }
    | { kind: "deny"; reason: string }
    | { kind: "needs-confirm"; grant: { grantId: string }; prompt: { path: string } }
  >;
  approveWrite(grantId: string, targetPrefix: string): Promise<{ ticketId: string }>;
  consumeTicket(ticketId: string, target: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export interface ReadGate {
  resolveRead(target: string): Promise<{ kind: "allow" } | { kind: "deny"; reason: string }>;
}
export const DEVICE_RESULT_MAX_BYTES = DEVICE_TOOL_RESULT_MAX_BYTES;
const DEFAULT_FS_READ_BYTES = 64 * 1024;
const DEFAULT_DEADLINE_MS = 30_000;
const MAX_DEADLINE_MS = 120_000;
export class DeviceExecutorError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; this.name = "DeviceExecutorError"; }
}
interface Operation {
  abort: AbortController;
  deadlineAt: number;
  failure?: DeviceExecutorError;
}
export interface DeviceCallSink {
  sendDeviceResult(input: { callId: string; ok: boolean; value?: unknown; error?: { code: string; message?: string; retryable?: boolean }; durationMs?: number }): void;
}
export interface DeviceExecutionOptions { signal?: AbortSignal; deadlineMs?: number }
export function pathWithinRoots(path: string, roots: readonly string[]): boolean {
  const target = path.replace(/\/+$/, "");
  return roots.some((root) => { const base = root.replace(/\/+$/, ""); return target === base || target.startsWith(base + "/"); });
}
export class DeviceExecutor {
  private readonly active = new Map<string, Operation>();
  private readonly kernel: DeviceKernel;
  private readonly sink: DeviceCallSink;
  private readonly log?: (line: string) => void;
  private readonly writeGate?: WriteGate;
  private readonly readGate?: ReadGate;
  constructor(kernel: DeviceKernel, sink: DeviceCallSink, log?: (line: string) => void, writeGate?: WriteGate, readGate?: ReadGate) {
    this.kernel = kernel; this.sink = sink; this.log = log; this.writeGate = writeGate; this.readGate = readGate;
  }

  /** A per-call sink captures the originating connection; old callers retain their default sink. */
  async handle(
    args: { callId: string; tool: string; args: Record<string, unknown>; deadlineMs?: number },
    respond: (outcome: { ok: true; value?: unknown } | { ok: false; code: string; message?: string }) => void,
    sink: DeviceCallSink = this.sink,
  ): Promise<void> {
    if (this.active.has(args.callId)) { respond({ ok: false, code: "device/conflict", message: "duplicate callId" }); return; }
    const started = Date.now();
    await this.perform(args.tool, args.args, { deadlineMs: args.deadlineMs }, async (operation) => {
      this.active.set(args.callId, operation);
      let result: Parameters<DeviceCallSink["sendDeviceResult"]>[0];
      try {
        const value = await this.run(args.tool, args.args, operation);
        result = { callId: args.callId, ok: true, value, durationMs: Date.now() - started };
      } catch (error) {
        const code = error instanceof DeviceExecutorError ? error.code : "internal/upstream-error";
        result = { callId: args.callId, ok: false, error: { code, message: error instanceof Error ? error.message : String(error), retryable: false }, durationMs: Date.now() - started };
      } finally {
        if (this.active.get(args.callId) === operation) this.active.delete(args.callId);
      }
      // Transport callbacks cannot cause a successful operation to be reported a second time.
      try { respond(result.ok ? { ok: true } : { ok: false, code: result.error!.code, message: result.error!.message }); }
      catch { this.log?.("device response transport unavailable"); }
      try { sink.sendDeviceResult(result); } catch { this.log?.("device result transport unavailable"); }
    });
  }

  /** Local calls share policies and confirmation, but never publish to any remote connection. */
  executeLocal(tool: string, args: Record<string, unknown>, options: DeviceExecutionOptions = {}): Promise<unknown> {
    return this.perform(tool, args, options, (operation) => this.run(tool, args, operation));
  }
  cancel(callId: string): void {
    const operation = this.active.get(callId);
    if (operation) this.abort(operation, "device/cancelled", "设备操作已取消");
  }
  cancelAll(): void { for (const operation of this.active.values()) this.abort(operation, "device/cancelled", "设备连接已结束"); }
  toolStates(): Promise<DeviceToolState[]> { return this.kernel.toolStates(); }

  private async perform<T>(_tool: string, _args: Record<string, unknown>, options: DeviceExecutionOptions, run: (operation: Operation) => Promise<T>): Promise<T> {
    const budget = typeof options.deadlineMs === "number" && Number.isFinite(options.deadlineMs)
      ? Math.min(MAX_DEADLINE_MS, Math.max(0, options.deadlineMs)) : DEFAULT_DEADLINE_MS;
    const operation: Operation = { abort: new AbortController(), deadlineAt: Date.now() + budget };
    const externalAbort = () => this.abort(operation, "device/cancelled", "设备操作已取消");
    const timer = setTimeout(() => this.abort(operation, "device/timeout", "设备操作已超时"), budget);
    options.signal?.addEventListener("abort", externalAbort, { once: true });
    if (options.signal?.aborted) externalAbort();
    try { return await run(operation); }
    finally { clearTimeout(timer); options.signal?.removeEventListener("abort", externalAbort); }
  }
  private abort(operation: Operation, code: string, message: string): void {
    if (operation.abort.signal.aborted) return;
    operation.failure = new DeviceExecutorError(code, message);
    operation.abort.abort();
  }
  private check(operation: Operation): void {
    if (Date.now() >= operation.deadlineAt && !operation.abort.signal.aborted) this.abort(operation, "device/timeout", "设备操作已超时");
    if (operation.abort.signal.aborted) throw operation.failure ?? new DeviceExecutorError("device/cancelled", "设备操作已取消");
  }
  /** Race pre-commit waits against cancellation, observing late resolve/reject without executing continuations. */
  private wait<T>(operation: Operation, action: () => Promise<T>): Promise<T> {
    this.check(operation);
    return new Promise<T>((resolve, reject) => {
      const signal = operation.abort.signal;
      const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(operation.failure); };
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve().then(() => { this.check(operation); return action(); }).then(
        (value) => { signal.removeEventListener("abort", onAbort); try { this.check(operation); resolve(value); } catch (error) { reject(error); } },
        (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
      );
    });
  }
  private async allowedRoots(): Promise<readonly string[]> {
    // Fail closed when the OS grant refresh fails; never reuse a stale external grant.
    await this.kernel.refreshFsRoots?.();
    return this.kernel.fsRoots();
  }
  private async assertReadable(target: string): Promise<void> {
    if (!pathWithinRoots(target, await this.allowedRoots())) throw new DeviceExecutorError("device/scope-not-granted", "路径不在手机授权目录中");
    const decision = await this.readGate?.resolveRead(target);
    if (decision?.kind === "deny") throw new DeviceExecutorError("device/scope-not-granted", "读取被文件策略拒绝：" + decision.reason);
  }
  private async run(tool: string, args: Record<string, unknown>, operation: Operation): Promise<unknown> {
    this.check(operation);
    switch (tool) {
      case "fs.roots": {
        const roots = await this.wait(operation, () => this.allowedRoots());
        const states = await this.wait(operation, () => this.kernel.toolStates());
        const visible: Array<{ path: string; writable: boolean }> = [];
        for (const root of roots) {
          const permits = (row: DeviceToolState) => (row.state === "granted" || row.state === "partial") && (row.granted ?? []).some((scope) => pathWithinRoots(root, [scope]));
          const scoped = states.some((row) => (row.id === "fs.list" || row.id === "fs.read") && permits(row));
          if (scoped && (await this.wait(operation, async () => this.readGate?.resolveRead(root)))?.kind !== "deny") {
            const writeScope = states.some((row) => row.id === "fs.write" && permits(row));
            const decision = writeScope ? await this.wait(operation, async () => this.writeGate?.resolveWrite(root)) : undefined;
            visible.push({ path: root, writable: writeScope && decision !== undefined && decision.kind !== "deny" });
          }
        }
        return { ok: true, roots: visible.filter((root, index) => visible.findIndex((other) => other.path === root.path) === index) };
      }
      case "fs.list": {
        const root = typeof args.root === "string" ? args.root : "";
        await this.wait(operation, () => this.assertReadable(root));
        return { ok: true, entries: await this.wait(operation, () => this.kernel.fsList(root, clampInt(args.max, 1, 200, 50))) };
      }
      case "fs.read": {
        const path = typeof args.path === "string" ? args.path : "";
        await this.wait(operation, () => this.assertReadable(path));
        const value = await this.wait(operation, () => this.kernel.fsRead(path, clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0), clampInt(args.maxBytes, 1, DEVICE_RESULT_MAX_BYTES, DEFAULT_FS_READ_BYTES)));
        return { ok: true, ...value };
      }
      case "fs.write": {
        const gate = this.writeGate;
        const write = this.kernel.fsWrite;
        if (!gate || !write) throw new DeviceExecutorError("device/unavailable", "此构建不支持写手机文件");
        const path = typeof args.path === "string" ? args.path : "";
        const data = typeof args.data === "string" ? args.data : "";
        const append = args.append === true;
        if (!pathWithinRoots(path, await this.wait(operation, () => this.allowedRoots()))) throw new DeviceExecutorError("device/scope-not-granted", "路径不在手机授权目录中");
        if (!data.length) throw new DeviceExecutorError("device/permission-denied", "空载荷");
        const rawBytes = Math.floor(data.replace(/=+$/, "").length * 3 / 4);
        if (rawBytes > DEVICE_RESULT_MAX_BYTES) throw new DeviceExecutorError("device/too-large", "单次写入超过 180 KiB 上限");
        const initial = await this.wait(operation, () => gate.resolveWrite(path, rawBytes));
        if (initial.kind === "deny") throw new DeviceExecutorError("device/scope-not-granted", "写入被策略拒绝：" + initial.reason);
        const confirmed = await this.wait(operation, () => gate.confirmWrite(path, rawBytes, { signal: operation.abort.signal, append }));
        if (!confirmed) throw new DeviceExecutorError("device/user-rejected", "用户拒绝了本次写入");
        // A user can revoke/replace the grant while the confirmation is open.
        if (!pathWithinRoots(path, await this.wait(operation, () => this.allowedRoots()))) throw new DeviceExecutorError("device/scope-not-granted", "文件夹授权已撤销");
        const decision = await this.wait(operation, () => gate.resolveWrite(path, rawBytes));
        if (decision.kind === "deny" || decision.grant.grantId !== initial.grant.grantId) throw new DeviceExecutorError("device/scope-not-granted", "写入授权已更改");
        let ticketId = decision.kind === "allow" ? decision.viaTicket?.ticketId : undefined;
        if (decision.kind === "needs-confirm") ticketId = (await this.wait(operation, () => gate.approveWrite(decision.grant.grantId, parentPrefix(path)))).ticketId;
        const consume = await this.wait(operation, () => gate.consumeTicket(ticketId ?? "", path));
        if (!consume.ok) throw new DeviceExecutorError("device/scope-not-granted", "写入票据无效：" + consume.reason);
        this.check(operation);
        // Native writes cannot be rolled back by aborting JS. A deadline after entry means
        // the effect is unknown, rather than falsely promising that no write occurred.
        let outcome: { bytes: number };
        let started = false;
        try { outcome = await this.wait(operation, () => { started = true; return write.call(this.kernel, path, data, append); }); }
        catch (error) {
          if (started && operation.abort.signal.aborted) throw new DeviceExecutorError("device/result-unknown", "写入已开始但结果未确认，请先检查目标文件，勿直接重试");
          throw error;
        }
        this.log?.("device write bytes=" + String(outcome.bytes) + " append=" + String(append));
        return { ok: true, written: outcome.bytes, executed: true, ...(operation.abort.signal.aborted ? { cancellationRequested: true } : {}) };
      }
      case "media.search":
        return { ok: true, items: await this.wait(operation, () => this.kernel.mediaRecent(clampInt(args.limit, 1, 100, 20), args.days === undefined ? undefined : clampInt(args.days, 1, 3650, 30))) };
      case "calendar.read":
        return { ok: true, events: await this.wait(operation, () => this.kernel.calendarUpcoming(clampInt(args.days, 1, 31, 7), clampInt(args.max, 1, 100, 20))) };
      default: throw new DeviceExecutorError("device/unknown-tool", "tool " + tool + " is not implemented on this phone");
    }
  }
}
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
export function parentPrefix(path: string): string { const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")); return cut <= 0 ? path : path.slice(0, cut); }
