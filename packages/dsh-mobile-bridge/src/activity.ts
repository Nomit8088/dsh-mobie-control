/**
 * Activity adapters verified against installed DSH declarations:
 * dsh-subagent SubagentRuntime.listDescendants/prompt, dsh-jobs JobRegistry
 * list/get/readAt/kill, dsh-api-session-controller page/follow subagent address.
 * Only an explicit user prompt may wake a child. Reads never activate Agents,
 * consume jobs.read, or retain a follow.
 */
import { Buffer } from "node:buffer";
import { BridgeError, DEFAULT_LIMITS, isSessionActivitySendArgs, isSessionActivitySendValue, type SessionActivitySendValue, type SessionActivityValue, type SessionActivityHistoryValue, type SessionJob, type SessionJobChunk, type SessionJobOutputValue, type SessionJobKillValue, type SessionSubagent, type SessionRecord } from "@dsh-mobile/protocol";
import { fitSnapshotToBudget, mapUpstreamError, type SessionControllerLike } from "./sessions.ts";

export interface SubagentsLike {
  listDescendants(sessionId: string, signal?: AbortSignal): Promise<readonly Record<string, unknown>[]>;
  prompt?(request: {
    requestId: string; childSessionId: string; delivery: "steer"; content: [{ type: "text"; text: string }];
  }, signal: AbortSignal): Promise<{ messageId: string }>;
}
export interface JobsLike {
  list(caller?: string): readonly Record<string, unknown>[];
  get(id: string, caller?: string): Record<string, unknown>;
  readAt?(id: string, from: number, caller?: string): { chunks: readonly SessionJobChunk[]; next: number; lossy: boolean };
  kill?(id: string, caller?: string, reason?: string): "requested" | "already-finished";
}
export interface ActivityOptions {
  getService(name: string): unknown;
  maxFrameBytes?: number;
  timeoutMs?: number;
}
const MAX_ROWS = 128;
const MAX_OUTPUT_BYTES = 64 * 1024;
function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function integer(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function boundedInt(value: number | undefined, fallback: number, max: number, zero = false): number {
  if (value === undefined) return fallback;
  if (!integer(value) || (!zero && value === 0) || value > max) throw new BridgeError("protocol/args-invalid");
  return value;
}
function text(value: unknown, max = 512): string | undefined { return typeof value === "string" ? value.slice(0, max) : undefined; }
function unavailable(error: unknown): boolean {
  const code = object(error)?.code;
  return ["activity/unavailable", "SUBAGENT_CONTROL_QUERY_UNAVAILABLE", "SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE", "SUBAGENT_CONTROL_SESSION_STORE_UNAVAILABLE", "session/projection-unsupported"].includes(String(code));
}
function prefixBytes(value: string, bytes: number): string {
  const buffer = Buffer.from(value);
  let end = Math.min(bytes, buffer.length);
  if (end < buffer.length) while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString("utf8");
}

export class ActivityService {
  private readonly controller: SessionControllerLike;
  private readonly options: ActivityOptions;
  constructor(controller: SessionControllerLike, options: ActivityOptions) {
    this.controller = controller;
    this.options = options;
  }
  private service(name: string): Record<string, unknown> | undefined {
    try { return object(this.options.getService(name)); } catch { return undefined; }
  }
  private subagents(): SubagentsLike | undefined {
    const value = this.service("subagents");
    return typeof value?.listDescendants === "function" ? value as unknown as SubagentsLike : undefined;
  }
  get canSendSubagent(): boolean { return typeof this.subagents()?.prompt === "function"; }
  private jobs(): JobsLike | undefined {
    const value = this.service("jobs");
    return typeof value?.list === "function" && typeof value?.get === "function" ? value as unknown as JobsLike : undefined;
  }
  get support(): SessionActivityValue["support"] {
    const jobs = this.jobs();
    return { subagents: this.subagents() !== undefined, jobs: jobs !== undefined, jobOutput: typeof jobs?.readAt === "function", jobKill: typeof jobs?.kill === "function" };
  }
  private get budget(): number { return Math.max(512, Math.floor((this.options.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes) * 0.75)); }
  private signal(): AbortSignal { return AbortSignal.timeout(this.options.timeoutMs ?? 15_000); }
  /** Cold-safe existence check. No prompt, resolveAgent, or Agent activation. */
  private async assertSession(sessionId: string): Promise<void> {
    try {
      const value = await this.controller.projections({ sessionId }, this.signal());
      if (value === null) throw new BridgeError("session/not-found");
    } catch (error) { throw mapUpstreamError(error); }
  }
  private async catalog(sessionId: string, subagents = this.subagents(), signal = this.signal()): Promise<readonly Record<string, unknown>[]> {
    if (subagents === undefined) throw new BridgeError("activity/unavailable");
    try { return await subagents.listDescendants(sessionId, signal); }
    catch (error) { if (unavailable(error)) throw new BridgeError("activity/unavailable"); throw mapUpstreamError(error); }
  }
  private async descendants(sessionId: string): Promise<SessionSubagent[]> {
    const rows = await this.catalog(sessionId);
    return rows.flatMap((row) => {
      if (typeof row.id !== "string" || typeof row.parentId !== "string" || !integer(row.depth) || row.depth === 0) return [];
      const diagnostic = row.kind === "diagnostic" && ["corrupt", "unsupported", "unavailable"].includes(String(row.reason)) ? row.reason as SessionSubagent["diagnostic"] : undefined;
      const mode = ["one-shot", "continuable", "external"].includes(String(row.mode)) ? row.mode as SessionSubagent["mode"] : "unknown";
      return [{ id: row.id, parentSessionId: row.parentId, depth: row.depth, mode, ...(text(row.label) === undefined ? {} : { label: text(row.label)! }), activity: row.activity === "running" || row.activity === "inactive" ? row.activity : "unknown", hasChildren: row.hasChildren === true, historyAvailable: diagnostic === undefined && mode !== "external", ...(diagnostic === undefined ? {} : { diagnostic }) } satisfies SessionSubagent];
    });
  }
  private jobView(value: Record<string, unknown>, sessionId: string): SessionJob {
    if (value.owner !== sessionId || typeof value.id !== "string") throw new BridgeError("activity/not-owned");
    const output = object(value.output);
    if (!["running", "stopping", "completed", "killed", "failed"].includes(String(value.status)) || !integer(value.startedAt) || !integer(output?.total) || !integer(output?.earliest)) throw new BridgeError("activity/operation-failed", "malformed job projection");
    // Reserve JSON escaping overhead (one code unit may expand to six bytes)
    // even for hosts configured at the 1 KiB minimum outbound frame ceiling.
    const maxText = Math.min(512, Math.max(4, Math.floor(this.budget / 192)));
    const maxDetail = Math.min(2048, Math.max(8, Math.floor(this.budget / 48)));
    return { id: value.id, owner: sessionId, kind: text(value.kind, Math.min(128, maxText)) ?? "unknown", label: text(value.label, maxText) ?? value.id, status: value.status as SessionJob["status"], startedAt: value.startedAt, ...(integer(value.finishedAt) ? { finishedAt: value.finishedAt } : {}), ...(text(value.progress, maxText) === undefined ? {} : { progress: text(value.progress, maxText)! }), ...(text(value.detail, maxDetail) === undefined ? {} : { detail: text(value.detail, maxDetail)! }), output: { total: output.total as number, earliest: output.earliest as number } };
  }
  private ownedJob(jobs: JobsLike, sessionId: string, jobId: string): SessionJob {
    // Registry calls are additionally owner-scoped. Its unowned-job visibility is
    // deliberately narrower here: mobile session pages require an exact owner.
    try { return this.jobView(jobs.get(jobId, sessionId), sessionId); }
    catch (error) { if (error instanceof BridgeError) throw error; throw new BridgeError("activity/not-owned"); }
  }
  async list(args: { sessionId: string }, scope?: { authorize(): void; canRead(sessionId: string): boolean }): Promise<SessionActivityValue> {
    await this.assertSession(args.sessionId);
    scope?.authorize();
    const support = this.support;
    let subagents: SessionSubagent[] = [];
    if (support.subagents) {
      try { subagents = await this.descendants(args.sessionId); }
      catch (error) { if (unavailable(error)) support.subagents = false; else throw mapUpstreamError(error); }
    }
    scope?.authorize();
    if (scope) subagents = subagents.filter((row) => scope.canRead(row.id) && scope.canRead(row.parentSessionId));
    const jobsService = this.jobs();
    let jobs: SessionJob[] = [];
    if (jobsService !== undefined) {
      try { jobs = jobsService.list(args.sessionId).filter((job) => job.owner === args.sessionId).map((job) => this.jobView(job, args.sessionId)); }
      catch (error) { throw mapUpstreamError(error); }
    }
    const value: SessionActivityValue = { sessionId: args.sessionId, support, subagents: subagents.slice(0, MAX_ROWS), jobs: jobs.slice(0, MAX_ROWS), truncated: subagents.length > MAX_ROWS || jobs.length > MAX_ROWS };
    while (Buffer.byteLength(JSON.stringify(value)) > this.budget && (value.jobs.length > 0 || value.subagents.length > 0)) {
      if (value.jobs.length >= value.subagents.length) value.jobs.pop(); else value.subagents.pop();
      value.truncated = true;
    }
    return value;
  }
  async history(args: { sessionId: string; childSessionId: string; throughSeq?: number; beforeSeq?: number; maxMessages?: number }, authorize?: () => void, canRead?: (sessionId: string) => boolean): Promise<SessionActivityHistoryValue> {
    authorize?.();
    const maxMessages = boundedInt(args.maxMessages, 30, 100);
    if (args.throughSeq !== undefined) boundedInt(args.throughSeq, 0, Number.MAX_SAFE_INTEGER, true);
    if (args.beforeSeq !== undefined) {
      boundedInt(args.beforeSeq, 0, Number.MAX_SAFE_INTEGER, true);
      if (args.throughSeq === undefined) throw new BridgeError("protocol/args-invalid", "throughSeq is required for pagination");
    }
    // Re-read the authoritative catalog on every request, including pagination.
    const row = (await this.descendants(args.sessionId)).find((entry) => entry.id === args.childSessionId);
    authorize?.();
    if (canRead && (row === undefined || !canRead(row.id) || !canRead(row.parentSessionId))) throw new BridgeError("session/not-found");
    if (row === undefined) throw new BridgeError("activity/not-owned");
    if (!row.historyAvailable) throw new BridgeError("activity/history-unavailable");
    const address = { kind: "subagent", parentSessionId: row.parentSessionId, childSessionId: row.id, mode: row.mode };
    let cursor = args.throughSeq;
    let records: readonly SessionRecord[];
    let hasMore: boolean;
    try {
      if (cursor === undefined) {
        const abort = new AbortController();
        const signal = AbortSignal.any([abort.signal, this.signal()]);
        const iterator = this.controller.follow({ address, maxMessages }, signal)[Symbol.asyncIterator]();
        try {
          const first = await iterator.next();
          const frame = first.value;
          if (first.done || frame?.type !== "snapshot" || !integer(frame.cursor) || !Array.isArray(frame.records)) throw new BridgeError("activity/history-unavailable");
          cursor = frame.cursor;
          records = frame.records as SessionRecord[];
          hasMore = frame.hasMore === true;
        } finally {
          abort.abort();
          await iterator.return?.();
        }
      } else {
        const page = await this.controller.page({ address, throughSeq: cursor, ...(args.beforeSeq === undefined ? {} : { beforeSeq: args.beforeSeq }), maxMessages }, this.signal());
        records = page.records;
        hasMore = page.hasMore;
      }
    } catch (error) { throw mapUpstreamError(error); }
    if (!integer(cursor)) throw new BridgeError("activity/history-unavailable", "snapshot has no valid cursor");
    const fitted = fitSnapshotToBudget("activity", { cursor, records: [...records], hasMore, projections: {} }, this.budget);
    return { sessionId: args.sessionId, childSessionId: args.childSessionId, cursor, records: fitted.records, hasMore: fitted.hasMore, truncated: fitted.records.length < records.length || fitted.records.some((record) => record.truncated === true) };
  }
  async sendSubagent(args: unknown, authorize: () => void, canRead: (sessionId: string) => boolean, connectionSignal: AbortSignal): Promise<SessionActivitySendValue> {
    if (!isSessionActivitySendArgs(args)) throw new BridgeError("protocol/args-invalid");
    const { sessionId, childSessionId, operationId, text } = args;
    authorize();
    const subagents = this.subagents();
    if (typeof subagents?.prompt !== "function") throw new BridgeError("activity/unavailable");
    const signal = AbortSignal.any([connectionSignal, this.signal()]);
    signal.throwIfAborted();
    // A prompt addresses the child directly. Check the entire path against a fresh
    // catalog, including hidden intermediates, before passing that id to the host.
    const rows = await this.catalog(sessionId, subagents, signal);
    authorize();
    const catalog = new Map<string, Record<string, unknown> | null>();
    for (const row of rows) {
      if (typeof row?.id === "string") catalog.set(row.id, catalog.has(row.id) ? null : row);
    }
    let id = childSessionId;
    const target = catalog.get(id);
    if (target?.mode !== "continuable" || !integer(target.depth) || !target.depth || target.depth > rows.length) throw new BridgeError("activity/not-owned");
    for (let depth = target.depth; depth > 0; depth--) {
      const row = catalog.get(id);
      if (row?.kind !== "child" || row.depth !== depth || typeof row.parentId !== "string" || id === sessionId || !canRead(id)
        || (row.mode !== "continuable" && row.mode !== "one-shot")) throw new BridgeError("activity/not-owned");
      id = row.parentId;
    }
    if (id !== sessionId || !canRead(sessionId)) throw new BridgeError("activity/not-owned");
    authorize();
    signal.throwIfAborted();
    let receipt: { messageId: string };
    try {
      // DSH records a human source for prompt. sendMessage is Agent-authored.
      receipt = await subagents.prompt({ requestId: operationId, childSessionId, delivery: "steer", content: [{ type: "text", text }] }, signal);
    } catch (error) {
      switch (object(error)?.code) {
        case "subagent/not-resumable":
        case "subagent/unauthorized": throw new BridgeError("activity/not-owned");
        case "subagent/delivery-unavailable": throw new BridgeError("activity/operation-failed");
        case "gateway/bad-request": throw new BridgeError("protocol/args-invalid");
        default: throw new BridgeError("operation/unknown");
      }
    }
    authorize();
    const value = { sessionId, childSessionId, messageId: receipt?.messageId };
    if (!isSessionActivitySendValue(value)) throw new BridgeError("operation/unknown");
    return value;
  }
  async output(args: { sessionId: string; jobId: string; from?: number; maxBytes?: number }, authorize?: () => void): Promise<SessionJobOutputValue> {
    const from = boundedInt(args.from, 0, Number.MAX_SAFE_INTEGER, true);
    const maxBytes = Math.min(boundedInt(args.maxBytes, MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES), Math.max(256, Math.floor(this.budget / 8)));
    if (maxBytes < 4) throw new BridgeError("protocol/args-invalid", "maxBytes must be at least 4");
    const jobs = this.jobs();
    if (typeof jobs?.readAt !== "function") throw new BridgeError("activity/unavailable");
    await this.assertSession(args.sessionId);
    authorize?.();
    const job = this.ownedJob(jobs, args.sessionId, args.jobId);
    let read: ReturnType<NonNullable<JobsLike["readAt"]>>;
    try { read = jobs.readAt(args.jobId, from, args.sessionId); } catch (error) { throw mapUpstreamError(error); }
    const chunks: SessionJobChunk[] = [];
    let remaining = maxBytes;
    let next = from;
    let truncated = false;
    // readAt may return the whole overlapping chunk. Slice only at valid UTF-8
    // boundaries and preserve absolute offsets for independently paging viewers.
    for (const chunk of read.chunks) {
      const bytes = Buffer.from(chunk.text);
      const skipped = Math.max(0, from - chunk.at);
      let start = Math.min(skipped, bytes.length);
      while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
      if (start === bytes.length) continue;
      const body = bytes.subarray(start).toString("utf8");
      let shown = prefixBytes(body, remaining);
      if (shown.length === 0) { truncated = true; break; }
      if (chunks.length >= 128) { truncated = true; break; }
      let used = Buffer.byteLength(shown);
      let addition: SessionJobChunk = { at: chunk.at + start, text: shown, ...(chunk.channel === undefined ? {} : { channel: chunk.channel }), ...(chunk.gapBefore === true ? { gapBefore: true } : {}) };
      while (Buffer.byteLength(JSON.stringify({ sessionId: args.sessionId, job, chunks: [...chunks, addition], next: read.next, lossy: true, truncated: true })) > this.budget && used > 0) {
        shown = prefixBytes(shown, Math.floor(used / 2));
        used = Buffer.byteLength(shown);
        addition = { ...addition, text: shown };
      }
      if (used === 0) { truncated = true; break; }
      chunks.push(addition);
      remaining -= used;
      next = chunk.at + start + used;
      if (used < Buffer.byteLength(body)) { truncated = true; break; }
      if (remaining === 0 && next < read.next) { truncated = true; break; }
    }
    if (!truncated) next = read.next;
    return { sessionId: args.sessionId, job, chunks, next, lossy: read.lossy || from < job.output.earliest, truncated };
  }
  async kill(args: { sessionId: string; jobId: string; reason?: string }, authorize?: () => void): Promise<SessionJobKillValue> {
    if (args.reason !== undefined && args.reason.length > 512) throw new BridgeError("protocol/args-invalid");
    const jobs = this.jobs();
    if (typeof jobs?.kill !== "function") throw new BridgeError("activity/unavailable");
    await this.assertSession(args.sessionId);
    authorize?.();
    this.ownedJob(jobs, args.sessionId, args.jobId);
    try { return { sessionId: args.sessionId, jobId: args.jobId, status: jobs.kill(args.jobId, args.sessionId, args.reason) }; }
    catch (error) { throw new BridgeError("activity/operation-failed", error instanceof Error ? error.message : String(error)); }
  }
}
