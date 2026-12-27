import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat as fileStat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import type { SessionSummary } from "@dsh-mobile/protocol";

/** Structural subset of the official sessionPersistence API; never takes write ownership. */
export interface SessionSummaryPersistenceLike {
  stat(id: string, options?: { signal?: AbortSignal }): Promise<{
    readonly header: unknown;
    readonly revision: string;
    readonly sizeBytes?: number;
  } | undefined>;
  open(id: string, access: "read", options?: { signal?: AbortSignal }): Promise<{
    readonly header: unknown;
    read(offset?: number, length?: number, options?: { signal?: AbortSignal }): Promise<{ readonly events: readonly unknown[] }>;
    close(): Promise<void>;
  }>;
}

export interface TitleSummaryOptions {
  dataDir: string;
  persistence?: SessionSummaryPersistenceLike;
  log?: (level: string, message: string) => void;
  /** Total wait per enrich call, including metadata checks. Default 200 ms. */
  waitBudgetMs?: number;
  /** Hard upper bound is two, including metadata checks and open handles. */
  concurrency?: number;
  maxQueue?: number;
  maxCacheEntries?: number;
  chunkSize?: number;
  scanTimeoutMs?: number;
  negativeTtlMs?: number;
  fallbackMaxChars?: number;
  /** Injectable clock for short negative-cache expiry tests. */
  now?: () => number;
}

interface Entry {
  revision: string;
  identity: string;
  title?: string;
  blank: boolean;
}

/** One cold-log scan. Only these consume the bounded scan slots. */
interface ScanTask {
  id: string;
  abort: AbortController;
  promise: Promise<Entry | undefined>;
  resolve: (entry: Entry | undefined) => void;
  result?: Entry;
  settled: boolean;
  /** Invalidation counter observed when the task was created. */
  epoch: number;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasTitle = (title: unknown): title is string => typeof title === "string" && title.trim().length > 0;
const bounded = (value: number | undefined, fallback: number, max: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.max(1, Math.min(max, Math.floor(value)));

/** Hash the entire immutable header, without inventing a new header schema or persisting its contents. */
function headerIdentity(header: unknown): string {
  const ordered = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(ordered);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
  };
  const text = JSON.stringify(ordered(header));
  if (text === undefined || text.length > 64 * 1024) throw new Error("invalid summary header");
  return createHash("sha256").update(text).digest("hex");
}

function abortError(): Error { return new Error("title summary cancelled"); }
function check(signal: AbortSignal): void { if (signal.aborted) throw abortError(); }

/** The API observes abort signals; racing also bounds a misbehaving provider's latency. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { void promise.catch(() => undefined); reject(abortError()); return; }
    const onAbort = (): void => { cleanup(); reject(abortError()); };
    const cleanup = (): void => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((value) => { cleanup(); resolve(value); }, (error: unknown) => { cleanup(); reject(error); });
  });
}

/** First eligible human text only. Paths, tool output and assistant messages are never title substitutes. */
function fallbackText(event: Record<string, unknown>, limit: number): string | undefined {
  if (event.type !== "user/message" || !isObject(event.data)) return undefined;
  const data = event.data;
  if (!isObject(data.source) || data.source.kind !== "user" || !Array.isArray(data.content)) return undefined;
  const text = data.content.filter(isObject).filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string).join("\n");
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0);
  return line === undefined ? undefined : Array.from(line).slice(0, limit).join("");
}

/**
 * Bounded, read-only cold-title recovery for the current list page.
 *
 * Two kinds of work, deliberately separated:
 *
 *  - **validation** — one `stat` confirms that a remembered entry still
 *    describes the stored session. It never touches the log, so it does not
 *    consume a scan slot;
 *  - **scan** — open + read to EOF recovers a title for a session that has none.
 *    At most two scans run at once and the queue is bounded, so a page full of
 *    untitled history can never stall the list.
 *
 * The list stays usable while recovery runs; callers may poll while `pending`
 * is true. A recovered title is published only after the host confirmed the
 * stored revision, so a stale title is never shown.
 */
export class TitleSummaryService {
  readonly filePath: string;
  private readonly options: TitleSummaryOptions;
  private readonly cache = new Map<string, Entry>();
  private readonly negative = new Map<string, number>();
  private readonly tasks = new Map<string, ScanTask>();
  private readonly queue: ScanTask[] = [];
  private readonly workers = new Set<Promise<void>>();
  private readonly invalidatedBeforeLoad = new Set<string>();
  /** Per-session invalidation counter; an older in-flight result may not publish. */
  private readonly invalidations = new Map<string, number>();
  private readonly loading: Promise<void>;
  private writeChain: Promise<void> = Promise.resolve();
  private disposed = false;
  /** Set once the final flush completed; later writes are refused. */
  private writeClosed = false;
  private active = 0;
  private readonly concurrency: number;
  private readonly maxQueue: number;
  private readonly maxCache: number;
  private readonly now: () => number;

  constructor(options: TitleSummaryOptions) {
    this.options = options;
    this.filePath = join(options.dataDir, "session-summaries.json");
    this.concurrency = bounded(options.concurrency, 2, 2);
    this.maxQueue = bounded(options.maxQueue, 100, 1000);
    this.maxCache = bounded(options.maxCacheEntries, 1000, 10_000);
    this.now = options.now ?? Date.now;
    this.loading = this.load();
  }

  async enrich(items: readonly SessionSummary[]): Promise<{ items: SessionSummary[]; pending: boolean }> {
    if (this.disposed || this.options.persistence === undefined) return { items: [...items], pending: false };
    // The wait budget is wall-clock: the injected clock exists for the
    // negative-cache TTL, and a frozen test clock must not turn this into an
    // unbounded wait.
    const deadline = Date.now() + bounded(this.options.waitBudgetMs, 200, 2000);
    /** Entries confirmed against the host during THIS request. */
    const validated = new Map<string, Entry>();
    /** Outstanding work, so a late-created scan is still awaited and reported. */
    const flags = new Set<{ done: boolean }>();
    /** The actual promises behind those flags; a plain flag is never awaited. */
    const work = new Set<Promise<unknown>>();
    let overflow = false;

    const track = (promise: Promise<unknown>): void => {
      const flag = { done: false };
      flags.add(flag);
      work.add(promise);
      const settle = (): void => {
        flag.done = true;
        work.delete(promise);
      };
      promise.then(settle, settle);
    };

    const startScan = (id: string): void => {
      if (this.disposed) return;
      const running = this.tasks.get(id);
      if (!running && this.tasks.size >= this.maxQueue + this.concurrency) { overflow = true; return; }
      const task = running ?? this.createTask(id);
      track(task.promise.then((entry) => { if (entry) validated.set(id, entry); }));
      // A scan queued from a confirmation continuation must start now, not on
      // the next request: the caller is already waiting for this page.
      this.pump();
    };

    for (const item of items) {
      // An upstream title is authoritative; such a row never touches storage.
      if (hasTitle(item.title)) continue;
      const id = item.sessionId;
      const until = this.negative.get(id);
      if (until !== undefined && until > this.now()) continue;
      this.negative.delete(id);
      const cached = this.cache.get(id);
      if (this.tasks.has(id) || cached === undefined) { startScan(id); continue; }
      // A remembered entry still has to be confirmed against the host, but a
      // confirmation is one stat — never a log read, and never a scan slot.
      const epoch = this.invalidations.get(id) ?? 0;
      track(this.confirm(id, cached, epoch).then((entry) => {
        if (entry !== undefined) { validated.set(id, entry); return; }
        if ((this.invalidations.get(id) ?? 0) !== epoch || this.cache.get(id) !== cached) return;
        // The stored session changed: the remembered title is stale, so drop it
        // and recover the current one instead of publishing the old value.
        this.cache.delete(id);
        startScan(id);
      }));
    }
    this.pump();

    // Wait for the work started above, bounded by the caller's budget. A
    // confirmation can create a further scan, so the wait is re-evaluated.
    for (;;) {
      if (work.size === 0) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...work]),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); }),
        ]);
      } finally { if (timer !== undefined) clearTimeout(timer); }
    }

    if (this.disposed) return { items: [...items], pending: false };
    const result = items.map((item) => {
      if (hasTitle(item.title)) return item;
      const entry = validated.get(item.sessionId);
      // A timed-out validation cannot vouch for the cache, and a later invalidation supersedes an earlier confirmation.
      if (entry === undefined || this.cache.get(item.sessionId) !== entry) return item;
      return { ...item, ...(entry.title === undefined ? {} : { title: entry.title }), blank: entry.blank };
    });
    const pending = overflow || [...flags].some((flag) => !flag.done);
    return { items: result, pending };
  }

  invalidate(sessionId: string): void {
    this.invalidations.set(sessionId, (this.invalidations.get(sessionId) ?? 0) + 1);
    this.invalidatedBeforeLoad.add(sessionId);
    this.cache.delete(sessionId);
    this.negative.delete(sessionId);
    const task = this.tasks.get(sessionId);
    if (task !== undefined) {
      this.tasks.delete(sessionId);
      task.abort.abort();
      this.finish(task);
      const index = this.queue.indexOf(task);
      if (index >= 0) this.queue.splice(index, 1);
    }
    this.persist();
  }

  async dispose(): Promise<void> {
    if (this.disposed) { await this.writeChain; return; }
    this.disposed = true;
    for (const task of this.tasks.values()) { task.abort.abort(); this.finish(task); }
    this.tasks.clear();
    this.queue.length = 0;
    await Promise.allSettled([...this.workers]);
    await this.loading;
    // Flush the final state: a title recovered just before the shutdown must
    // still be durable, and a later write must not recreate the data
    // directory behind the caller's cleanup.
    this.persist();
    await this.writeChain;
    this.writeClosed = true;
  }

  private createTask(id: string): ScanTask {
    let resolve!: ScanTask["resolve"];
    const promise = new Promise<Entry | undefined>((done) => { resolve = done; });
    const task: ScanTask = {
      id,
      abort: new AbortController(),
      promise,
      resolve,
      settled: false,
      epoch: this.invalidations.get(id) ?? 0,
    };
    this.tasks.set(id, task);
    this.queue.push(task);
    return task;
  }

  private finish(task: ScanTask, result?: Entry): void {
    if (task.settled) return;
    task.settled = true;
    if (result !== undefined) task.result = result;
    task.resolve(result);
  }

  private pump(): void {
    while (!this.disposed && this.active < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (task.abort.signal.aborted) continue;
      this.active += 1;
      const worker = this.run(task).finally(() => { this.active -= 1; this.workers.delete(worker); this.pump(); });
      this.workers.add(worker);
    }
  }

  /**
   * Confirm a remembered entry against the host. Returns the entry when it is
   * still current, or `undefined` when the stored session changed and the row
   * has to be scanned again.
   */
  private async confirm(id: string, cached: Entry, epoch: number): Promise<Entry | undefined> {
    const persistence = this.options.persistence;
    if (persistence === undefined) return undefined;
    try {
      const current = await persistence.stat(id);
      if (this.disposed || (this.invalidations.get(id) ?? 0) !== epoch) return undefined;
      if (current === undefined) return undefined;
      if (current.revision !== cached.revision) return undefined;
      if (headerIdentity(current.header) !== cached.identity) return undefined;
      return cached;
    } catch {
      return undefined;
    }
  }

  private async run(task: ScanTask): Promise<void> {
    const timeout = setTimeout(() => task.abort.abort(), bounded(this.options.scanTimeoutMs, 10_000, 60_000));
    try {
      await abortable(this.loading, task.abort.signal);
      check(task.abort.signal);
      const persistence = this.options.persistence!;
      const before = await abortable(persistence.stat(task.id, { signal: task.abort.signal }), task.abort.signal);
      if (before === undefined) throw new Error("summary source missing");
      const identity = headerIdentity(before.header);
      const existing = this.cache.get(task.id);
      let entry: Entry;
      if (existing !== undefined && existing.identity === identity && existing.revision === before.revision) {
        entry = existing;
      } else {
        // Never expose a previous revision while a new scan is pending or fails.
        if (this.cache.delete(task.id)) this.persist();
        entry = await this.scan(task, before.revision, identity);
      }
      check(task.abort.signal);
      if (this.disposed || this.tasks.get(task.id) !== task) return;
      if ((this.invalidations.get(task.id) ?? 0) !== task.epoch) return;
      this.cache.delete(task.id);
      this.cache.set(task.id, entry);
      while (this.cache.size > this.maxCache) this.cache.delete(this.cache.keys().next().value!);
      this.negative.delete(task.id);
      this.persist();
      this.finish(task, entry);
    } catch {
      if (!this.disposed && this.tasks.get(task.id) === task) {
        this.cache.delete(task.id);
        this.negative.delete(task.id);
        this.negative.set(task.id, this.now() + bounded(this.options.negativeTtlMs, 2000, 60_000));
        while (this.negative.size > this.maxCache) this.negative.delete(this.negative.keys().next().value!);
        this.options.log?.("debug", "cold title summary unavailable; retry deferred");
      }
    } finally {
      clearTimeout(timeout);
      if (this.tasks.get(task.id) === task) this.tasks.delete(task.id);
      this.finish(task);
    }
  }

  private async scan(task: ScanTask, revision: string, identity: string): Promise<Entry> {
    const persistence = this.options.persistence!;
    const signal = task.abort.signal;
    // If open ignores abort and resolves late, that late handle still belongs to us.
    const opening = persistence.open(task.id, "read", { signal }).then(async (handle) => {
      if (signal.aborted) { await handle.close(); throw abortError(); }
      return handle;
    });
    const handle = await abortable(opening, signal);
    try {
      if (headerIdentity(handle.header) !== identity) throw new Error("summary source replaced");
      let title: string | undefined;
      let fallback: string | undefined;
      let blank = true;
      let offset = 0;
      const chunkSize = bounded(this.options.chunkSize, 256, 2048);
      for (;;) {
        check(signal);
        const { events } = await abortable(handle.read(offset, chunkSize, { signal }), signal);
        check(signal);
        for (const event of events) {
          if (!isObject(event)) continue;
          if (event.type === "turn/start") blank = false;
          if (event.type === "session/title" && isObject(event.data) && hasTitle(event.data.title)) title = event.data.title;
          if (fallback === undefined) fallback = fallbackText(event, bounded(this.options.fallbackMaxChars, 120, 512));
        }
        offset += events.length;
        if (events.length < chunkSize) break;
        await yieldToLoop();
      }
      const after = await abortable(persistence.stat(task.id, { signal }), signal);
      check(signal);
      if (after === undefined || after.revision !== revision || headerIdentity(after.header) !== identity) throw new Error("summary source changed during scan");
      const resolved = title ?? fallback;
      return { revision, identity, blank, ...(resolved === undefined ? {} : { title: resolved }) };
    } finally { await handle.close(); }
  }

  private async load(): Promise<void> {
    try {
      if ((await fileStat(this.filePath)).size > 16 * 1024 * 1024) throw new Error("summary index too large");
      const parsed: unknown = JSON.parse(await readFile(this.filePath, "utf8"));
      if (!isObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) return;
      for (const candidate of parsed.entries.slice(-this.maxCache)) {
        if (!isObject(candidate) || typeof candidate.sessionId !== "string" || this.invalidatedBeforeLoad.has(candidate.sessionId) ||
            typeof candidate.revision !== "string" || typeof candidate.identity !== "string" || typeof candidate.blank !== "boolean" ||
            (candidate.title !== undefined && (!hasTitle(candidate.title) || candidate.title.length > 4096))) continue;
        this.cache.set(candidate.sessionId, {
          revision: candidate.revision, identity: candidate.identity, blank: candidate.blank,
          ...(typeof candidate.title === "string" ? { title: candidate.title } : {}),
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.options.log?.("debug", "cold title summary index ignored");
    } finally { this.invalidatedBeforeLoad.clear(); }
  }

  private persist(): void {
    if (this.writeClosed) return;
    this.writeChain = this.writeChain.then(async () => {
      if (this.writeClosed) return;
      await this.loading;
      const entries = [...this.cache].map(([sessionId, entry]) => ({ sessionId, ...entry }));
      const temporary = this.filePath + "." + randomUUID() + ".tmp";
      try {
        await mkdir(this.options.dataDir, { recursive: true });
        await writeFile(temporary, JSON.stringify({ version: 1, entries }) + "\n", { encoding: "utf8", mode: 0o600 });
        await rename(temporary, this.filePath);
      } finally { await unlink(temporary).catch(() => undefined); }
    }).catch(() => { this.options.log?.("warn", "cold title summary index could not be persisted"); });
  }
}
