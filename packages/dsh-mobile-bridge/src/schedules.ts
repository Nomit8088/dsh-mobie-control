/** Optional Host schedule adapter. No local clock, scheduler, replay, or guessed Host methods. */
import {
  BridgeError, decodeScheduleCatalogValue, decodeScheduleDeleteValue, decodeScheduleHistoryValue,
  decodeScheduleRunValue, decodeScheduleTransitionValue, decodeScheduleValue,
  parseScheduleCatalogArgs, parseScheduleDeleteArgs, parseScheduleGetArgs, parseScheduleHistoryArgs,
  parseScheduleRunArgs, parseScheduleTransitionArgs, parseScheduleUpdateArgs,
  type ScheduleCatalogValue, type ScheduleValue, type ScheduleHistoryValue, type ScheduleDeleteValue,
  type ScheduleTransitionValue, type ScheduleRunValue,
} from "@dsh-mobile/protocol";

type Row = Record<string, unknown>;
type HostMethod = (request: unknown) => unknown;
interface ScheduleHostService {
  capabilities?(): unknown;
  catalog?(): unknown;
  history?: HostMethod;
  update?: HostMethod;
  delete?: HostMethod;
  pause?: HostMethod;
  resume?: HostMethod;
  run?: HostMethod;
}
interface ScheduleContext { get(name: string): unknown }
const row = (value: unknown): Row | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
const HOST_ERRORS: Record<string, string> = {
  schedule_not_found: "schedule/not-found", schedule_conflict: "schedule/conflict", schedule_ended: "schedule/ended",
  delivery_cursor_not_found: "schedule/cursor-not-found", subagent_session: "schedule/forbidden",
  request_conflict: "schedule/request-conflict", run_limit_reached: "schedule/run-limit-reached",
  invalid_prompt: "schedule/invalid-params", invalid_title: "schedule/invalid-params", invalid_selector: "schedule/invalid-params",
  invalid_rule: "schedule/invalid-params", invalid_time_zone: "schedule/invalid-params", not_future: "schedule/invalid-params",
  time_out_of_range: "schedule/invalid-params", frequency_too_high: "schedule/invalid-params", invalid_request: "schedule/invalid-params",
};
function refusal(value: unknown): void {
  const code = row(value)?.code;
  if (typeof code === "string") throw new BridgeError(Object.hasOwn(HOST_ERRORS, code) ? HOST_ERRORS[code]! : "schedule/operation-failed");
}
function mapped(error: unknown, mutation: boolean): BridgeError {
  if (error instanceof BridgeError && error.code.startsWith("schedule/")) return error;
  return new BridgeError(mutation ? "schedule/result-unknown" : "schedule/operation-failed");
}
function decode<T>(fn: () => T, mutation = false): T {
  try { return fn(); } catch (error) { if (error instanceof BridgeError && error.code === "schedule/limit-exceeded") throw error; throw new BridgeError(mutation ? "schedule/result-unknown" : "schedule/operation-failed"); }
}
/** Exported for regression coverage; raw Host messages never cross the mobile boundary. */
export function mapScheduleError(error: unknown, mutation = false): BridgeError {
  const code = row(error)?.code;
  if (typeof code === "string" && Object.hasOwn(HOST_ERRORS, code)) return new BridgeError(HOST_ERRORS[code]!);
  return mapped(error, mutation);
}
export class ScheduleService {
  private readonly ctx: ScheduleContext;
  constructor(ctx: ScheduleContext) { this.ctx = ctx; }
  private host(): ScheduleHostService | undefined { try { const host = this.ctx.get("schedule"); return host !== null && typeof host === "object" ? host as ScheduleHostService : undefined; } catch { return undefined; } }
  private extension(host = this.host()): Row | undefined {
    try { const value = row(host?.capabilities?.()); return value?.version === 1 ? value : undefined; } catch { return undefined; }
  }
  get readAvailable(): boolean { return typeof this.host()?.catalog === "function"; }
  get historyAvailable(): boolean { return typeof this.host()?.history === "function"; }
  get updateAvailable(): boolean { return typeof this.host()?.update === "function"; }
  /** Legacy delete cannot atomically compare the observed record and is never advertised. */
  get deleteAvailable(): boolean { const host = this.host(); return !!this.extension(host) && typeof host?.delete === "function"; }
  get pauseAvailable(): boolean { const host = this.host(); return this.extension(host)?.pause === true && typeof host?.pause === "function"; }
  get resumeAvailable(): boolean { const host = this.host(); return this.extension(host)?.resume === true && typeof host?.resume === "function"; }
  get runAvailable(): boolean { const host = this.host(); return this.extension(host)?.run === true && typeof host?.run === "function"; }

  async catalog(input: unknown = {}): Promise<ScheduleCatalogValue> {
    parseScheduleCatalogArgs(input); const host = this.host();
    if (typeof host?.catalog !== "function") throw new BridgeError("schedule/unavailable");
    try { const value = await host.catalog(); refusal(value); return decode(() => decodeScheduleCatalogValue({ schedules: value })); }
    catch (error) { throw mapScheduleError(error); }
  }
  async get(input: unknown): Promise<ScheduleValue> {
    const request = parseScheduleGetArgs(input), value = await this.catalog();
    const schedule = value.schedules.find(entry => entry.id === request.id && entry.sessionId === request.sessionId);
    if (!schedule) throw new BridgeError("schedule/not-found");
    return { schedule };
  }
  async history(input: unknown): Promise<ScheduleHistoryValue> {
    const request = parseScheduleHistoryArgs(input), host = this.host();
    if (typeof host?.history !== "function") throw new BridgeError("schedule/unavailable");
    try {
      const value = await host.history({ ...request, limit: request.limit ?? 20 }); refusal(value);
      const decoded = decode(() => decodeScheduleHistoryValue(value)); if (decoded.id !== request.id) throw new Error("mismatched schedule identity"); return decoded;
    } catch (error) { throw mapScheduleError(error); }
  }
  async update(input: unknown): Promise<ScheduleValue> {
    const request = parseScheduleUpdateArgs(input), host = this.host();
    if (typeof host?.update !== "function") throw new BridgeError("schedule/unavailable");
    const extended = !!this.extension(host);
    if (!extended && request.expectedStatus !== "active") throw new BridgeError("schedule/unsupported");
    // The legacy Host knows only active/ended, and still performs its full-record CAS itself.
    const { expectedStatus, ...legacyRequest } = request;
    try {
      const value = await host.update(extended ? request : legacyRequest); refusal(value);
      const result = row(value); if (typeof result?.updated !== "boolean" || result.id !== request.id) throw new Error("invalid update result");
      const decoded = decode(() => decodeScheduleValue({ schedule: { ...row(result.record), sessionId: request.sessionId, status: expectedStatus } }), true);
      if (decoded.schedule.id !== request.id) throw new Error("mismatched schedule identity"); return decoded;
    } catch (error) { throw mapScheduleError(error, true); }
  }
  async delete(input: unknown): Promise<ScheduleDeleteValue> {
    const request = parseScheduleDeleteArgs(input), host = this.host();
    if (!this.extension(host) || typeof host?.delete !== "function") throw new BridgeError("schedule/unsupported");
    try { const value = await host.delete(request); refusal(value); const result = decode(() => decodeScheduleDeleteValue(value), true); if (result.id !== request.id) throw new Error("mismatched schedule identity"); return result; }
    catch (error) { throw mapScheduleError(error, true); }
  }
  private async transition(kind: "pause" | "resume", input: unknown): Promise<ScheduleTransitionValue> {
    const request = parseScheduleTransitionArgs(input), host = this.host();
    if (this.extension(host)?.[kind] !== true || typeof host?.[kind] !== "function") throw new BridgeError("schedule/unsupported");
    try {
      const value = await host[kind]!(request); refusal(value); const result = decode(() => decodeScheduleTransitionValue(value), true);
      if (result.id !== request.id || result.status !== (kind === "pause" ? "paused" : "active")) throw new Error("invalid transition result"); return result;
    } catch (error) { throw mapScheduleError(error, true); }
  }
  pause(input: unknown): Promise<ScheduleTransitionValue> { return this.transition("pause", input); }
  resume(input: unknown): Promise<ScheduleTransitionValue> { return this.transition("resume", input); }
  async run(input: unknown): Promise<ScheduleRunValue> {
    const request = parseScheduleRunArgs(input), host = this.host();
    if (this.extension(host)?.run !== true || typeof host?.run !== "function") throw new BridgeError("schedule/unsupported");
    try {
      const value = await host.run(request); refusal(value); const result = decode(() => decodeScheduleRunValue(value), true);
      if (result.id !== request.id || result.requestId !== request.requestId) throw new Error("mismatched run identity"); return result;
    } catch (error) { throw mapScheduleError(error, true); }
  }
}
