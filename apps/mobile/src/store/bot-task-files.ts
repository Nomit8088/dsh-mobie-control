/**
 * P4-D task deliverable snapshots (`bot/task/file/*`): store logic, chunked verified reads and the
 * phone-side byte cache. Zero React Native imports so `node --test` exercises every path directly.
 *
 * Invariants:
 *  - Every RPC requires {@link supportsBotTaskFiles} (negotiated cap + `taskFiles` marker + tasks view) and a
 *    current task scope; late responses are fenced by controller epoch and scope.
 *  - `bot/task/file/snapshot` is issued ONLY from an explicit user call; opening a detail or reconnecting never
 *    snapshots anything.
 *  - Reads only target `ready` snapshots with a digest (otherwise refused locally with zero RPC). Every chunk's
 *    `snapshotId`, `digest`, `offset` and total size is checked and the assembled bytes must hash to `digest`;
 *    any mismatch discards the whole read and nothing is cached or spliced.
 *  - Phone copies are keyed by owner, registration, node, Bot, grant epoch, space, snapshot and digest. Bot
 *    revocation, permission denial, host retirement, task eviction, toggle-off and logout wipe them.
 *  - Deletion requires an explicit UI confirmation flag.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_TASK_EXPORT_MAX_BYTES,
  BOT_TASK_FILE_CHUNK_BYTES,
  BotError,
  base64Decode,
  parseBotTaskFileChangeResponse,
  parseBotTaskFileExportsResponse,
  parseBotTaskFileListResponse,
  parseBotTaskFileReadResponse,
  parseBotTaskFileSnapshotResponse,
  utf8,
  type BotTaskFileAction,
  type BotTaskFileExportItem,
  type BotTaskFileListResponse,
  type BotTaskFileView,
  type TaskFileRpcMethod,
} from "@dsh-mobile/protocol";
import type { DeliverableCacheEntry, DeliverableCacheOps } from "../preview/cache.ts";
import { evictionPlan } from "../preview/cache.ts";
import type { BotCacheRegistration, BotCacheSessionOwner } from "./bot-cache.ts";
import type { BotTaskCacheScope, BotTaskSnapshotCache } from "./bot-task-cache.ts";
import type { BotTaskDetailState, BotTasksSessionState } from "./bot-tasks.ts";

// ---------------------------------------------------------------------------
// View state
// ---------------------------------------------------------------------------

export type BotTaskFileBusy = "read" | "pin" | "unpin" | "delete" | "snapshot";

export interface BotTaskFileExportsState {
  readonly items: readonly BotTaskFileExportItem[];
  readonly truncated: boolean;
  readonly syncedAt: number | null;
  readonly loading: boolean;
  readonly error: string | null;
}

/** Per-detail file panel state. Snapshot metadata itself lives in `detail.files` (also cached by P4-C). */
export interface BotTaskFilesViewState {
  readonly taskId: string;
  readonly syncedAt: number | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly exports: BotTaskFileExportsState | null;
  /** Keyed by `snapshotId` or `export:<exportId>`. */
  readonly busy: Readonly<Record<string, BotTaskFileBusy>>;
  /** Snapshot IDs whose verified bytes exist in the phone cache for the current scope and digest. */
  readonly localCopies: Readonly<Record<string, true>>;
}

export function createEmptyTaskFilesState(taskId: string): BotTaskFilesViewState {
  return { taskId, syncedAt: null, loading: false, error: null, notice: null, exports: null, busy: {}, localCopies: {} };
}

export type BotTaskFileResult<T = undefined> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface BotTaskFileContent {
  readonly snapshotId: string;
  readonly taskId: string;
  readonly name: string;
  readonly mime: string;
  readonly digest: string;
  readonly bytes: Uint8Array;
  /** Recheck after a permission prompt or directory picker before exporting any bytes. */
  readonly isCurrent: () => boolean;
  /** True when served from the phone cache, with a live probe when connected. */
  readonly fromLocalCopy: boolean;
}

export const TASK_FILE_UNSUPPORTED_TEXT = "当前节点不支持交付物快照，可前往原工作台查看";
export const TASK_FILE_HOST_OFFLINE_TEXT = "目标电脑离线";
export const TASK_FILE_SAVE_WARNING = "保存到手机后为独立副本，无法远程收回";
export const TASK_FILE_TARGET_CHANGED_TEXT = "原会话已解除绑定或已变更，暂不能导入；已保存的快照不受影响";
/** `bot/task/get` accepts at most 100 file refs, so `detail.files` (and the P4-C copy) is capped to match. */
export const MAX_DETAIL_FILES = 100;

/** Keep the most recently updated snapshots, newest first, within {@link MAX_DETAIL_FILES}. */
export function capDetailFiles(files: readonly BotTaskFileView[]): readonly BotTaskFileView[] {
  if (files.length <= MAX_DETAIL_FILES) return files;
  return [...files].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_DETAIL_FILES);
}

/** Honest Chinese messages for snapshot errors. Never echoes node messages, so names cannot leak. */
export function humanizeTaskFileError(code: string): string | null {
  switch (code) {
    case "file/not-found": return "该文件快照不存在或无权访问，可能已被删除或撤销。";
    case "file/not-ready": return "文件快照尚未就绪，暂不可阅读。";
    case "file/conflict": return "源文件已变化或版本不一致，本次结果已丢弃；可重新生成快照。";
    case "file/too-large": return "文件超过快照大小上限，未生成快照；可前往原工作台查看。";
    case "file/type-denied": return "该文件类型不允许生成快照，可前往原工作台查看。";
    case "file/quota-exceeded": return "节点文件快照额度已满，请清理不再需要的快照后重试。";
    case "capability/unavailable": return TASK_FILE_UNSUPPORTED_TEXT;
    case "deliverable/invalid-range": return "读取范围无效，本次读取已丢弃。";
    case "dsh/host-offline": return "目标电脑离线，暂无法从原会话导入。";
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// Chunked verified read
// ---------------------------------------------------------------------------

const MAX_READ_WINDOWS = 4_096;
const INTEGRITY_MESSAGE = "交付文件完整性校验失败，已丢弃本次读取（未保存任何内容）";

function integrityError(): BotError {
  return new BotError("protocol/bad-frame", INTEGRITY_MESSAGE);
}

/**
 * Reads one ready snapshot in `BOT_TASK_FILE_CHUNK_BYTES` windows. Any chunk that disagrees on snapshot,
 * digest, offset or total size aborts; the assembled bytes must hash to `digest`. Partial results are never
 * returned.
 */
export async function readVerifiedTaskFile(input: {
  readonly snapshotId: string;
  readonly digest: string;
  readonly bytes: number;
  readonly request: (args: { snapshotId: string; digest: string; offset: number; length: number }) => Promise<unknown>;
  readonly sha256Hex: (bytes: Uint8Array) => string;
  readonly isCurrent: () => boolean;
  readonly chunkBytes?: number;
}): Promise<Uint8Array> {
  const total = input.bytes;
  if (!Number.isSafeInteger(total) || total < 0) throw integrityError();
  if (total > BOT_TASK_EXPORT_MAX_BYTES) throw new BotError("file/too-large");
  const window = Math.min(Math.max(1, input.chunkBytes ?? BOT_TASK_FILE_CHUNK_BYTES), BOT_TASK_FILE_CHUNK_BYTES);
  const out = new Uint8Array(total);
  let offset = 0;
  let windows = 0;
  while (offset < total) {
    if (++windows > MAX_READ_WINDOWS) throw integrityError();
    const length = Math.min(window, total - offset);
    const raw = await input.request({ snapshotId: input.snapshotId, digest: input.digest, offset, length });
    if (!input.isCurrent()) throw new BotError("turn/cancelled");
    const chunk = parseBotTaskFileReadResponse(raw);
    if (
      !chunk
      || chunk.snapshotId !== input.snapshotId
      || chunk.digest !== input.digest
      || chunk.offset !== offset
      || chunk.bytes !== total
      || chunk.length < 1
      || chunk.length > length
    ) {
      throw integrityError();
    }
    let decoded: Uint8Array;
    try {
      decoded = base64Decode(chunk.data);
    } catch {
      throw integrityError();
    }
    if (decoded.byteLength !== chunk.length) throw integrityError();
    out.set(decoded, offset);
    offset += decoded.byteLength;
    if (chunk.eof !== (offset === total)) throw integrityError();
  }
  if (input.sha256Hex(out) !== input.digest) throw integrityError();
  return out;
}

// ---------------------------------------------------------------------------
// Phone byte cache
// ---------------------------------------------------------------------------

function tag(parts: readonly (string | number)[]): string {
  return bytesToHex(sha256(utf8(JSON.stringify(["cetus-task-file-tag/v1", ...parts])))).slice(0, 24);
}

export function taskFileOwnerTag(owner: Pick<BotCacheSessionOwner, "platformId" | "platformOrigin" | "accountId" | "loginSessionId" | "deviceId" | "deviceKeyFingerprint">): string {
  return tag(["owner", owner.platformId ?? "", owner.platformOrigin, owner.accountId, owner.loginSessionId, owner.deviceId, owner.deviceKeyFingerprint]);
}

export function taskFileRegistrationTag(registration: BotCacheRegistration): string {
  return tag(["reg", registration.registrationId, registration.epoch]);
}

function botTag(nodeId: string, botId: string): string { return tag(["bot", nodeId, botId]); }
function hostTag(nodeId: string, botId: string, hostId: string): string { return tag(["host", nodeId, botId, hostId]); }
function taskTag(nodeId: string, botId: string, taskId: string): string { return tag(["task", nodeId, botId, taskId]); }
function snapTag(nodeId: string, botId: string, snapshotId: string): string { return tag(["snap", nodeId, botId, snapshotId]); }

/**
 * Identity material for a cached snapshot copy: owner/login, registration, node, Bot, grant epoch, space,
 * snapshot and content digest. Thread is deliberately excluded (snapshots belong to the task, not the view).
 */
export function taskFileCacheKeyMaterial(scope: BotTaskCacheScope, snapshotId: string, digest: string): string {
  return JSON.stringify([
    "cetus-task-file-cache/v1",
    scope.platformId,
    scope.platformOrigin,
    scope.accountId,
    scope.loginSessionId,
    scope.deviceId,
    scope.deviceKeyFingerprint,
    scope.registrationId,
    scope.registrationEpoch,
    scope.nodeId,
    scope.botId,
    scope.botGrantEpoch,
    scope.spaceId,
    snapshotId,
    digest,
  ]);
}

export function taskFileCacheKey(scope: BotTaskCacheScope, snapshotId: string, digest: string): string {
  return bytesToHex(sha256(utf8(taskFileCacheKeyMaterial(scope, snapshotId, digest)))).slice(0, 40);
}

export interface TaskFileCacheEntry extends DeliverableCacheEntry {
  readonly owner: string;
  readonly reg: string;
  readonly bot: string;
  readonly host: string;
  readonly task: string;
  readonly snap: string;
  /** Bot grant epoch the copy was authorized under; absent in older indexes and then treated as stale. */
  readonly grant?: number;
}

export interface TaskFileCachePlacement {
  readonly scope: BotTaskCacheScope;
  readonly hostId: string;
  readonly taskId: string;
  readonly snapshotId: string;
  readonly digest: string;
  readonly name: string;
}

export const TASK_FILE_CACHE_MAX_BYTES = 128 * 1024 * 1024;
const APPEND_SLICE_BYTES = 1024 * 1024;

function safeExt(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

function isTaskFileEntry(entry: DeliverableCacheEntry): entry is TaskFileCacheEntry {
  const e = entry as Partial<TaskFileCacheEntry>;
  return typeof e.owner === "string" && typeof e.reg === "string" && typeof e.bot === "string"
    && typeof e.host === "string" && typeof e.task === "string" && typeof e.snap === "string";
}

/**
 * Serialized, epoch-fenced phone cache for verified snapshot bytes. Same `.part` → promote → index protocol as
 * the workbench deliverable cache; a wipe bumps the epoch so in-flight writes are abandoned.
 */
export class TaskFileByteCache {
  private index: TaskFileCacheEntry[] | null = null;
  private epoch = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly ops: DeliverableCacheOps;
  private readonly maxBytes: number;

  constructor(ops: DeliverableCacheOps, maxBytes: number = TASK_FILE_CACHE_MAX_BYTES) {
    this.ops = ops;
    this.maxBytes = maxBytes;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Wait for queued writes and wipes (deterministic tests). */
  flush(): Promise<void> {
    return this.exclusive(async () => undefined);
  }

  private async entries(): Promise<TaskFileCacheEntry[]> {
    if (this.index === null) {
      const raw = await this.ops.readIndex().catch(() => [] as DeliverableCacheEntry[]);
      this.index = raw.filter(isTaskFileEntry);
    }
    return this.index;
  }

  private async save(entries: TaskFileCacheEntry[]): Promise<void> {
    this.index = entries;
    await this.ops.writeIndex(entries);
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.exclusive(async () => {
      const found = (await this.entries()).find(entry => entry.key === key && entry.verified);
      if (!found) return null;
      try {
        return await this.ops.readBytes(found.key, found.ext);
      } catch {
        return null;
      }
    });
  }

  async has(key: string): Promise<boolean> {
    return this.exclusive(async () => (await this.entries()).some(entry => entry.key === key && entry.verified));
  }

  async put(key: string, placement: TaskFileCachePlacement, bytes: Uint8Array): Promise<boolean> {
    const epoch = this.epoch;
    return this.exclusive(async () => {
      const check = () => { if (epoch !== this.epoch) throw new Error("task file cache write abandoned"); };
      const ext = safeExt(placement.name);
      let promoted = false;
      try {
        check();
        await this.ops.discardPart(key);
        for (let start = 0; start < bytes.byteLength; start += APPEND_SLICE_BYTES) {
          check();
          await this.ops.appendPart(key, bytes.subarray(start, Math.min(bytes.byteLength, start + APPEND_SLICE_BYTES)));
        }
        check();
        const size = await this.ops.promote(key, ext);
        promoted = true;
        check();
        if (size !== bytes.byteLength) throw new Error("cached task file size mismatch");
        const { scope } = placement;
        const entry: TaskFileCacheEntry = {
          key,
          name: "",
          ext,
          bytes: size,
          lastAccessMs: this.ops.now(),
          version: placement.digest,
          verified: true,
          owner: taskFileOwnerTag(scope),
          reg: taskFileRegistrationTag({ registrationId: scope.registrationId, epoch: scope.registrationEpoch }),
          bot: botTag(scope.nodeId, scope.botId),
          host: hostTag(scope.nodeId, scope.botId, placement.hostId),
          task: taskTag(scope.nodeId, scope.botId, placement.taskId),
          snap: snapTag(scope.nodeId, scope.botId, placement.snapshotId),
          grant: scope.botGrantEpoch,
        };
        const next = (await this.entries()).filter(candidate => candidate.key !== key);
        next.push(entry);
        check();
        const doomed = new Set(evictionPlan(next, this.maxBytes, key));
        for (const victim of next) {
          if (doomed.has(victim.key)) await this.ops.removeEntry(victim.key, victim.ext).catch(() => undefined);
        }
        await this.save(next.filter(candidate => !doomed.has(candidate.key)));
        return true;
      } catch {
        await this.ops.discardPart(key).catch(() => undefined);
        if (promoted) await this.ops.removeEntry(key, ext).catch(() => undefined);
        return false;
      }
    });
  }

  /** Serialized after any queued write, so a copy written before the wipe is always removed by it. */
  private remove(predicate: (entry: TaskFileCacheEntry) => boolean): Promise<void> {
    return this.exclusive(async () => {
      const entries = await this.entries();
      const doomed = entries.filter(predicate);
      if (doomed.length === 0) return;
      for (const entry of doomed) {
        await this.ops.discardPart(entry.key).catch(() => undefined);
        await this.ops.removeEntry(entry.key, entry.ext).catch(() => undefined);
      }
      await this.save(entries.filter(entry => !predicate(entry))).catch(() => undefined);
    });
  }

  removeKey(key: string): Promise<void> { return this.remove(entry => entry.key === key); }
  retireBot(nodeId: string, botId: string): Promise<void> {
    const bot = botTag(nodeId, botId);
    return this.remove(entry => entry.bot === bot);
  }
  retireTask(nodeId: string, botId: string, taskId: string): Promise<void> {
    const task = taskTag(nodeId, botId, taskId);
    return this.remove(entry => entry.task === task);
  }
  retireSnapshot(nodeId: string, botId: string, snapshotId: string): Promise<void> {
    const snap = snapTag(nodeId, botId, snapshotId);
    return this.remove(entry => entry.snap === snap);
  }
  retireHost(hostId: string, nodeId?: string, botId?: string): Promise<void> {
    if (nodeId !== undefined && botId !== undefined) {
      const host = hostTag(nodeId, botId, hostId);
      return this.remove(entry => entry.host === host);
    }
    // Without the Bot we cannot recompute the tag; wipe conservatively.
    return this.clearAll();
  }
  retireHostsExcept(nodeId: string, botId: string, authorizedHostIds: ReadonlySet<string>): Promise<void> {
    const bot = botTag(nodeId, botId);
    const keep = new Set([...authorizedHostIds].map(h => hostTag(nodeId, botId, h)));
    return this.remove(entry => entry.bot === bot && !keep.has(entry.host));
  }
  /** Drop this Bot's copies stored under any grant epoch other than `grantEpoch`. */
  retireOtherGrants(nodeId: string, botId: string, grantEpoch: number): Promise<void> {
    const bot = botTag(nodeId, botId);
    return this.remove(entry => entry.bot === bot && entry.grant !== grantEpoch);
  }
  /**
   * Keep only copies whose Bot is in the live directory with the same grant epoch.
   * `live` maps `${nodeId}:${botId}` to the current grant epoch (same shape as the task cache).
   */
  reconcileDirectory(live: ReadonlyMap<string, number>): Promise<void> {
    const grants = new Map<string, number>();
    for (const [key, grant] of live) {
      const sep = key.indexOf(":");
      if (sep <= 0) continue;
      grants.set(botTag(key.slice(0, sep), key.slice(sep + 1)), grant);
    }
    return this.remove(entry => entry.grant === undefined || grants.get(entry.bot) !== entry.grant);
  }
  retainOwner(ownerTag: string): Promise<void> { return this.remove(entry => entry.owner !== ownerTag); }
  retainRegistration(regTag: string): Promise<void> { return this.remove(entry => entry.reg !== regTag); }

  clearAll(): Promise<void> {
    this.epoch++;
    return this.exclusive(async () => {
      const entries = await this.entries();
      this.index = [];
      await this.ops.writeIndex([]).catch(() => undefined);
      if (this.ops.clearAll) {
        await this.ops.clearAll().catch(() => undefined);
        return;
      }
      for (const entry of entries) {
        await this.ops.discardPart(entry.key).catch(() => undefined);
        await this.ops.removeEntry(entry.key, entry.ext).catch(() => undefined);
      }
    });
  }
}

/** In-memory ops (tests and runtimes without a file system). Bytes vanish with the process. */
export function createMemoryTaskFileCacheOps(): DeliverableCacheOps & { readonly files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const parts = new Map<string, Uint8Array[]>();
  let index: DeliverableCacheEntry[] = [];
  const name = (key: string, ext: string) => (ext ? `${key}.${ext}` : key);
  return {
    files,
    async appendPart(key, chunk) { parts.set(key, [...(parts.get(key) ?? []), new Uint8Array(chunk)]); },
    async discardPart(key) { parts.delete(key); },
    async promote(key, ext) {
      const chunks = parts.get(key);
      if (!chunks) throw new Error("part vanished");
      const size = chunks.reduce((sum, c) => sum + c.byteLength, 0);
      const joined = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) { joined.set(c, at); at += c.byteLength; }
      parts.delete(key);
      files.set(name(key, ext), joined);
      return size;
    },
    async readText(key, ext) { return new TextDecoder().decode(files.get(name(key, ext)) ?? new Uint8Array()); },
    async readBytes(key, ext) {
      const bytes = files.get(name(key, ext));
      if (!bytes) throw new Error("missing");
      return new Uint8Array(bytes);
    },
    async removeEntry(key, ext) { files.delete(name(key, ext)); parts.delete(key); },
    async clearAll() { files.clear(); parts.clear(); },
    async readIndex() { return index.map(entry => ({ ...entry })); },
    async writeIndex(entries) { index = entries.map(entry => ({ ...entry })); },
    now: () => Date.now(),
  };
}

/**
 * Mirrors every P4-C task-cache retirement (bot revoke, grant change, toggle-off, host drop, task eviction,
 * account switch, registration change, logout) onto the snapshot byte cache. Returns a forwarding proxy so the
 * store's existing retirement call sites keep working unchanged.
 */
export function withTaskFileRetirement(taskCache: BotTaskSnapshotCache, bytes: TaskFileByteCache): BotTaskSnapshotCache {
  const hooks: Partial<Record<keyof BotTaskSnapshotCache, (...args: never[]) => unknown>> = {
    retireBot: ((nodeId: string, botId: string) => { void bytes.retireBot(nodeId, botId); }) as never,
    retireHost: ((hostId: string, nodeId?: string, botId?: string) => { void bytes.retireHost(hostId, nodeId, botId); }) as never,
    retireHostsExcept: ((nodeId: string, botId: string, hosts: ReadonlySet<string>) => {
      void bytes.retireHostsExcept(nodeId, botId, hosts);
    }) as never,
    evictTask: ((scope: BotTaskCacheScope, taskId: string) => { void bytes.retireTask(scope.nodeId, scope.botId, taskId); }) as never,
    setSession: ((session: BotCacheSessionOwner | null) => {
      void (session && session.platformId !== null ? bytes.retainOwner(taskFileOwnerTag(session)) : bytes.clearAll());
    }) as never,
    confirmRegistration: ((registration: BotCacheRegistration | null) => {
      void (registration ? bytes.retainRegistration(taskFileRegistrationTag(registration)) : bytes.clearAll());
    }) as never,
    retireLogin: (() => bytes.clearAll()) as never,
    reconcileDirectory: ((live: ReadonlyMap<string, number>) => { void bytes.reconcileDirectory(live); }) as never,
    retireOtherGrants: ((nodeId: string, botId: string, grantEpoch: number) => {
      void bytes.retireOtherGrants(nodeId, botId, grantEpoch);
    }) as never,
  };
  return new Proxy(taskCache, {
    get(target, prop, _receiver) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const hook = hooks[prop as keyof BotTaskSnapshotCache];
      const bound = (value as (...args: unknown[]) => unknown).bind(target);
      if (!hook) return bound;
      return (...args: unknown[]) => {
        const result = bound(...args);
        const wiped = (hook as (...a: unknown[]) => unknown)(...args);
        // Async retirements (logout) resolve only after the phone copies are gone too.
        return result instanceof Promise && wiped instanceof Promise ? Promise.all([result, wiped]).then(() => undefined) : result;
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export interface BotTaskFilesSessionView {
  readonly tasks: BotTasksSessionState;
  readonly nodeId: string;
  readonly botId: string;
}

/** Store-provided seams. `liveToken` is non-null only for a connected, file-capable, current task scope. */
export interface BotTaskFilesHost<Token> {
  session(): BotTaskFilesSessionView | null;
  updateTasks(updater: (tasks: BotTasksSessionState) => BotTasksSessionState): void;
  liveToken(): Token | null;
  isLive(token: Token): boolean;
  /** Whether the node advertises snapshots at all (connected context), used for honest error text. */
  supported(): boolean;
  request(token: Token, method: TaskFileRpcMethod, args: Record<string, unknown>): Promise<unknown>;
  /** Works offline too (cached scope) so phone copies stay addressable. */
  cacheScope(): BotTaskCacheScope | null;
  sha256Hex(bytes: Uint8Array): string;
  now(): number;
  humanize(code: string, fallback: string): string;
  permissionDenied(taskId: string | null, error: BotError): void;
  /** Persist the refreshed `detail.files` into the P4-C offline snapshot. */
  recordDetailFiles(detail: BotTaskDetailState): void;
}

const MAX_LIST_PAGES = 4;

function failure(code: string, message: string) {
  return { ok: false as const, code, message };
}

function hostOfflineFor(detail: BotTaskDetailState | null): boolean {
  return detail?.task.target.hostOnline === false;
}

export class BotTaskFilesController<Token> {
  private epoch = 0;
  private readonly host: BotTaskFilesHost<Token>;
  readonly bytes: TaskFileByteCache;

  constructor(host: BotTaskFilesHost<Token>, bytes: TaskFileByteCache) {
    this.host = host;
    this.bytes = bytes;
  }

  /** Fence every in-flight file RPC (scope change, teardown, revoke, permission denial). */
  reset(): void {
    this.epoch++;
  }

  private detail(taskId: string): BotTaskDetailState | null {
    const detail = this.host.session()?.tasks.detail ?? null;
    return detail && detail.taskId === taskId ? detail : null;
  }

  private findFile(snapshotId: string): { detail: BotTaskDetailState; file: BotTaskFileView } | null {
    const detail = this.host.session()?.tasks.detail ?? null;
    const file = detail?.files.find(item => item.snapshotId === snapshotId);
    return detail && file ? { detail, file } : null;
  }

  private patch(taskId: string, updater: (state: BotTaskFilesViewState) => BotTaskFilesViewState): void {
    this.host.updateTasks(tasks => {
      if (tasks.detail?.taskId !== taskId) return tasks;
      const prev = tasks.files && tasks.files.taskId === taskId ? tasks.files : createEmptyTaskFilesState(taskId);
      return { ...tasks, files: updater(prev) };
    });
  }

  private setBusy(taskId: string, key: string, busy: BotTaskFileBusy | null): void {
    this.patch(taskId, state => {
      const next = { ...state.busy };
      if (busy) next[key] = busy;
      else delete next[key];
      return { ...state, busy: next };
    });
  }

  /** Replace `detail.files` (live truth) and persist it into the offline task snapshot. */
  private applyFiles(taskId: string, update: (files: readonly BotTaskFileView[]) => readonly BotTaskFileView[]): void {
    let updated: BotTaskDetailState | null = null;
    this.host.updateTasks(tasks => {
      if (tasks.detail?.taskId !== taskId) return tasks;
      updated = { ...tasks.detail, files: capDetailFiles(update(tasks.detail.files)) };
      return { ...tasks, detail: updated };
    });
    if (updated) this.host.recordDetailFiles(updated);
  }

  private errorMessage(error: unknown, fallback: string): { code: string; message: string } {
    if (error instanceof BotError) {
      if (error.code === "dsh/target-changed") return { code: error.code, message: TASK_FILE_TARGET_CHANGED_TEXT };
      return { code: error.code, message: humanizeTaskFileError(error.code) ?? this.host.humanize(error.code, error.code === "protocol/bad-frame" ? error.message : fallback) };
    }
    return { code: "unknown", message: fallback };
  }

  private unavailable(): { code: string; message: string } {
    const session = this.host.session();
    if (!session) return { code: "capability/unavailable", message: TASK_FILE_UNSUPPORTED_TEXT };
    const offline = session.tasks.degradedReason === "offline" || session.tasks.degradedReason === "revoked";
    if (offline) return { code: "offline", message: "当前未连接节点，暂不可操作交付文件" };
    return { code: "capability/unavailable", message: this.host.supported() ? "任务视图已变化，请重新打开任务后重试" : TASK_FILE_UNSUPPORTED_TEXT };
  }

  private snapshotScopeWipe(taskId: string | null, snapshotId?: string): void {
    const session = this.host.session();
    if (!session) return;
    if (snapshotId) void this.bytes.retireSnapshot(session.nodeId, session.botId, snapshotId);
    else if (taskId) void this.bytes.retireTask(session.nodeId, session.botId, taskId);
    else void this.bytes.retireBot(session.nodeId, session.botId);
  }

  private onPermissionDenied(taskId: string | null, error: BotError): void {
    this.reset();
    this.snapshotScopeWipe(taskId);
    this.host.permissionDenied(taskId, error);
  }

  /** Revoked/expired snapshots lose their phone copy immediately. */
  private wipeDead(files: readonly BotTaskFileView[]): void {
    const session = this.host.session();
    if (!session) return;
    for (const file of files) {
      if (file.state === "revoked" || file.state === "expired") {
        void this.bytes.retireSnapshot(session.nodeId, session.botId, file.snapshotId);
      }
    }
  }

  async list(taskId?: string): Promise<BotTaskFileResult<BotTaskFileListResponse>> {
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      if (taskId) this.patch(taskId, state => ({ ...state, error: why.message }));
      return failure(why.code, why.message);
    }
    const epoch = this.epoch;
    const live = () => this.epoch === epoch && this.host.isLive(token);
    if (taskId) this.patch(taskId, state => ({ ...state, loading: true, error: null }));
    try {
      const items: BotTaskFileView[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      let syncedAt = 0;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const raw = await this.host.request(token, "bot/task/file/list", {
          ...(taskId ? { taskId } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 50,
        });
        if (!live()) return failure("turn/cancelled", "视图已变化");
        const parsed = parseBotTaskFileListResponse(raw);
        if (!parsed || (taskId !== undefined && parsed.items.some(item => item.taskId !== taskId))) {
          throw new BotError("protocol/bad-frame", "交付文件列表响应无效或作用域不匹配");
        }
        for (const item of parsed.items) {
          if (!seen.has(item.snapshotId)) { seen.add(item.snapshotId); items.push(item); }
        }
        syncedAt = Math.max(syncedAt, parsed.syncedAt);
        cursor = parsed.nextCursor;
        if (!cursor) break;
      }
      const result: BotTaskFileListResponse = { items, ...(cursor ? { nextCursor: cursor } : {}), syncedAt };
      this.wipeDead(items);
      if (taskId) {
        this.applyFiles(taskId, () => items);
        this.patch(taskId, state => ({ ...state, loading: false, error: null, syncedAt }));
        await this.checkLocalCopies(taskId);
      }
      return { ok: true, value: result };
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId ?? null, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      const why = this.errorMessage(error, "读取交付文件列表失败");
      if (taskId) this.patch(taskId, state => ({ ...state, loading: false, error: why.message }));
      return failure(why.code, why.message);
    }
  }

  async exports(taskId: string): Promise<BotTaskFileResult<readonly BotTaskFileExportItem[]>> {
    const detail = this.detail(taskId);
    if (!detail) return failure("file/not-found", humanizeTaskFileError("file/not-found")!);
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      this.patch(taskId, state => ({ ...state, exports: { ...(state.exports ?? emptyExports()), loading: false, error: why.message } }));
      return failure(why.code, why.message);
    }
    if (hostOfflineFor(detail)) {
      this.patch(taskId, state => ({ ...state, exports: { ...(state.exports ?? emptyExports()), loading: false, error: TASK_FILE_HOST_OFFLINE_TEXT } }));
      return failure("dsh/host-offline", TASK_FILE_HOST_OFFLINE_TEXT);
    }
    const epoch = this.epoch;
    this.patch(taskId, state => ({ ...state, exports: { ...(state.exports ?? emptyExports()), loading: true, error: null } }));
    try {
      const raw = await this.host.request(token, "bot/task/file/exports", { taskId });
      if (this.epoch !== epoch || !this.host.isLive(token)) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskFileExportsResponse(raw);
      if (!parsed || parsed.taskId !== taskId) throw new BotError("protocol/bad-frame", "可导入文件响应无效或作用域不匹配");
      this.patch(taskId, state => ({
        ...state,
        exports: { items: parsed.items, truncated: parsed.truncated, syncedAt: parsed.syncedAt, loading: false, error: null },
      }));
      return { ok: true, value: parsed.items };
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      const why = this.errorMessage(error, "读取可导入文件失败");
      // A stale binding is non-destructive: drop the stale import list, keep the task and its snapshots.
      const staleBinding = why.code === "dsh/target-changed";
      this.patch(taskId, state => ({
        ...state,
        exports: { ...(state.exports ?? emptyExports()), ...(staleBinding ? { items: [], truncated: false } : {}), loading: false, error: why.message },
      }));
      return failure(why.code, why.message);
    }
  }

  /** Explicit user action only. */
  async snapshot(taskId: string, exportId: string): Promise<BotTaskFileResult<BotTaskFileView>> {
    const detail = this.detail(taskId);
    if (!detail) return failure("file/not-found", humanizeTaskFileError("file/not-found")!);
    const state = this.host.session()?.tasks.files;
    const item = state?.taskId === taskId ? state.exports?.items.find(entry => entry.exportId === exportId) : undefined;
    if (!item) return failure("file/not-found", humanizeTaskFileError("file/not-found")!);
    if (!item.eligible) {
      const code = item.reason === "too_large" ? "file/too-large" : "file/type-denied";
      return failure(code, humanizeTaskFileError(code)!);
    }
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    if (hostOfflineFor(detail)) return failure("dsh/host-offline", TASK_FILE_HOST_OFFLINE_TEXT);
    const busyKey = `export:${exportId}`;
    if (state?.busy[busyKey]) return failure("busy", "正在生成快照，请稍候");
    const epoch = this.epoch;
    this.setBusy(taskId, busyKey, "snapshot");
    try {
      const raw = await this.host.request(token, "bot/task/file/snapshot", { taskId, exportId });
      if (this.epoch !== epoch || !this.host.isLive(token)) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskFileSnapshotResponse(raw);
      if (!parsed || parsed.file.taskId !== taskId) throw new BotError("protocol/bad-frame", "快照响应无效或作用域不匹配");
      const file = parsed.file;
      this.applyFiles(taskId, files => {
        const idx = files.findIndex(entry => entry.snapshotId === file.snapshotId);
        return idx >= 0 ? files.map((entry, i) => (i === idx ? file : entry)) : [file, ...files];
      });
      const notice = file.state === "ready" ? `「${file.name}」快照已就绪` : `「${file.name}」快照已创建，正在复制`;
      this.patch(taskId, current => ({
        ...current,
        notice,
        error: null,
        exports: current.exports
          ? { ...current.exports, items: current.exports.items.map(entry => (entry.exportId === exportId ? { ...entry, snapshotId: file.snapshotId } : entry)) }
          : current.exports,
      }));
      return { ok: true, value: file };
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      const why = this.errorMessage(error, "生成快照失败");
      this.patch(taskId, current => ({
        ...current,
        error: why.message,
        ...(why.code === "dsh/target-changed" && current.exports
          ? { exports: { ...current.exports, items: [], truncated: false, error: why.message } }
          : {}),
      }));
      return failure(why.code, why.message);
    } finally {
      this.setBusy(taskId, busyKey, null);
    }
  }

  async read(snapshotId: string): Promise<BotTaskFileResult<BotTaskFileContent>> {
    const found = this.findFile(snapshotId);
    if (!found) return failure("file/not-found", humanizeTaskFileError("file/not-found")!);
    const { detail, file } = found;
    const taskId = detail.taskId;
    if (file.state !== "ready" || !file.digest) return failure("file/not-ready", humanizeTaskFileError("file/not-ready")!);
    const digest = file.digest;
    const scope = this.host.cacheScope();
    const key = scope ? taskFileCacheKey(scope, snapshotId, digest) : null;
    const epoch = this.epoch;
    const token = this.host.liveToken();
    const isCurrent = () => {
      if (epoch !== this.epoch) return false;
      const current = this.findFile(snapshotId);
      if (current?.detail.taskId !== taskId || current.file.state !== "ready" || current.file.digest !== digest
        || current.file.hostId !== file.hostId) return false;
      if (token) return this.host.isLive(token);
      // Offline reads are scoped to a verified cache entry and cannot survive reconnect or revocation.
      const now = this.host.cacheScope();
      return !!now && this.host.session()?.tasks.degradedReason === "offline"
        && taskFileCacheKey(now, snapshotId, digest) === key;
    };
    const content = (bytes: Uint8Array, fromLocalCopy: boolean): BotTaskFileContent => ({
      snapshotId, taskId, name: file.name, mime: file.mime ?? "application/octet-stream", digest, bytes, fromLocalCopy, isCurrent,
    });

    if (key) {
      const cached = await this.bytes.get(key);
      if (epoch !== this.epoch) return failure("turn/cancelled", "视图已变化");
      if (cached) {
        if (cached.byteLength === file.bytes && this.host.sha256Hex(cached) === digest) {
          const served = await this.serveLocalCopy(taskId, snapshotId, digest, file.bytes, cached, key);
          if (served === "serve") {
            if (!isCurrent()) return failure("turn/cancelled", "视图已变化");
            this.patch(taskId, state => ({ ...state, localCopies: { ...state.localCopies, [snapshotId]: true } }));
            return { ok: true, value: content(cached, true) };
          }
          if (served !== "fetch") return served;
        } else {
          void this.bytes.removeKey(key);
        }
      }
    }

    if (!token) {
      const why = this.unavailable();
      const message = why.code === "offline" ? "当前未连接节点，本机没有该文件的缓存副本" : why.message;
      return failure(why.code, message);
    }
    if (!isCurrent()) return failure("turn/cancelled", "视图已变化");
    const busy = this.host.session()?.tasks.files;
    if (busy?.taskId === taskId && busy.busy[snapshotId]) return failure("busy", "正在读取，请稍候");
    this.setBusy(taskId, snapshotId, "read");
    try {
      const bytes = await readVerifiedTaskFile({
        snapshotId,
        digest,
        bytes: file.bytes,
        request: args => this.host.request(token, "bot/task/file/read", args),
        sha256Hex: data => this.host.sha256Hex(data),
        isCurrent,
      });
      if (!isCurrent()) return failure("turn/cancelled", "视图已变化");
      if (key && scope) {
        const stored = await this.bytes.put(key, {
          scope, hostId: file.hostId, taskId, snapshotId, digest, name: file.name,
        }, bytes);
        if (!isCurrent()) return failure("turn/cancelled", "视图已变化");
        if (stored) {
          this.patch(taskId, state => ({ ...state, localCopies: { ...state.localCopies, [snapshotId]: true } }));
        }
      }
      return { ok: true, value: content(bytes, false) };
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      if (error instanceof BotError && (error.code === "file/not-found" || error.code === "file/conflict" || error.code === "file/not-ready")) {
        this.dropLocalCopy(taskId, snapshotId, digest);
      }
      const why = this.errorMessage(error, "读取交付文件失败");
      this.patch(taskId, state => ({ ...state, error: why.message }));
      return failure(why.code, why.message);
    } finally {
      this.setBusy(taskId, snapshotId, null);
    }
  }

  /** Retire only the rejected version. A refresh may already have supplied a replacement. */
  private dropLocalCopy(taskId: string, snapshotId: string, digest: string): void {
    const current = this.findFile(snapshotId);
    if (current?.detail.taskId !== taskId || current.file.digest !== digest) return;
    this.snapshotScopeWipe(taskId, snapshotId);
    this.applyFiles(taskId, files => files.filter(file => file.snapshotId !== snapshotId));
    this.patch(taskId, state => {
      const localCopies = { ...state.localCopies };
      delete localCopies[snapshotId];
      return { ...state, localCopies };
    });
  }

  /**
   * Before serving a phone copy while connected, confirm with the node that the snapshot is still readable at the
   * same digest (a 1-byte `bot/task/file/read` probe, or a task file list for empty files). Offline the copy is
   * served as-is. Returns `serve`, `fetch` (copy unusable, read from the node) or a failure to report.
   */
  private async serveLocalCopy(
    taskId: string,
    snapshotId: string,
    digest: string,
    total: number,
    cached: Uint8Array,
    key: string,
  ): Promise<"serve" | "fetch" | { ok: false; code: string; message: string }> {
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return why.code === "offline" ? "serve" : failure(why.code, why.message);
    }
    const epoch = this.epoch;
    try {
      if (total > 0) {
        const raw = await this.host.request(token, "bot/task/file/read", { snapshotId, digest, offset: 0, length: 1 });
        if (this.epoch !== epoch || !this.host.isLive(token)) return failure("turn/cancelled", "视图已变化");
        const chunk = parseBotTaskFileReadResponse(raw);
        let first: Uint8Array | null = null;
        try { first = chunk ? base64Decode(chunk.data) : null; } catch { first = null; }
        if (
          !chunk || !first
          || chunk.snapshotId !== snapshotId || chunk.digest !== digest || chunk.offset !== 0
          || chunk.bytes !== total || first.byteLength !== 1 || first[0] !== cached[0]
        ) {
          void this.bytes.removeKey(key);
          return "fetch";
        }
        return "serve";
      }
      const raw = await this.host.request(token, "bot/task/file/list", { taskId, limit: 50 });
      if (this.epoch !== epoch || !this.host.isLive(token)) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskFileListResponse(raw);
      const live = parsed?.items.find(item => item.snapshotId === snapshotId);
      if (live?.state === "ready" && live.digest === digest) return "serve";
      this.dropLocalCopy(taskId, snapshotId, digest);
      const code = live ? "file/not-ready" : "file/not-found";
      const message = humanizeTaskFileError(code)!;
      this.patch(taskId, state => ({ ...state, error: message }));
      return failure(code, message);
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      if (error instanceof BotError && (error.code === "file/not-found" || error.code === "file/conflict" || error.code === "file/not-ready")) {
        this.dropLocalCopy(taskId, snapshotId, digest);
        const message = humanizeTaskFileError(error.code)!;
        this.patch(taskId, state => ({ ...state, error: message }));
        return failure(error.code, message);
      }
      // Transient failure: only an actually offline phone falls back to the copy.
      if (!this.host.liveToken() && this.unavailable().code === "offline") return "serve";
      const why = this.errorMessage(error, "核对交付文件失败");
      return failure(why.code, why.message);
    }
  }

  async change(
    snapshotId: string,
    action: BotTaskFileAction,
    options?: { readonly confirmed?: boolean },
  ): Promise<BotTaskFileResult<{ state: string; pinned: boolean }>> {
    if (action === "delete" && options?.confirmed !== true) {
      return failure("confirmation/required", "删除快照需要先确认");
    }
    const found = this.findFile(snapshotId);
    if (!found) return failure("file/not-found", humanizeTaskFileError("file/not-found")!);
    const taskId = found.detail.taskId;
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const current = this.host.session()?.tasks.files;
    if (current?.taskId === taskId && current.busy[snapshotId]) return failure("busy", "操作进行中，请稍候");
    const epoch = this.epoch;
    this.setBusy(taskId, snapshotId, action);
    try {
      const raw = await this.host.request(token, "bot/task/file/change", { snapshotId, action });
      if (this.epoch !== epoch || !this.host.isLive(token)) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskFileChangeResponse(raw);
      if (!parsed || parsed.snapshotId !== snapshotId || (action === "delete") !== (parsed.state === "deleted")) {
        throw new BotError("protocol/bad-frame", "快照操作响应无效");
      }
      if (parsed.state === "deleted") {
        this.snapshotScopeWipe(taskId, snapshotId);
        this.applyFiles(taskId, files => files.filter(entry => entry.snapshotId !== snapshotId));
        this.patch(taskId, state => {
          const localCopies = { ...state.localCopies };
          delete localCopies[snapshotId];
          return { ...state, localCopies, notice: "已删除该快照", error: null };
        });
      } else {
        const nextState = parsed.state;
        const now = this.host.now();
        this.applyFiles(taskId, files => files.map(entry => {
          if (entry.snapshotId !== snapshotId) return entry;
          // Keep the parser's invariant: only `ready` carries a digest and never a reason.
          if (nextState !== "ready") {
            const { digest: _digest, ...rest } = entry;
            return { ...rest, state: nextState, pinned: parsed.pinned, updatedAt: Math.max(entry.updatedAt, now) };
          }
          return { ...entry, state: nextState, pinned: parsed.pinned, updatedAt: Math.max(entry.updatedAt, now) };
        }));
        if (nextState === "revoked" || nextState === "expired") this.snapshotScopeWipe(taskId, snapshotId);
        this.patch(taskId, state => ({ ...state, notice: parsed.pinned ? "已收藏，保留至手动清理" : "已取消收藏", error: null }));
      }
      return { ok: true, value: { state: parsed.state, pinned: parsed.pinned } };
    } catch (error) {
      if (this.epoch !== epoch) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, this.host.humanize(error.code, error.message));
      }
      const why = this.errorMessage(error, "快照操作失败");
      this.patch(taskId, state => ({ ...state, error: why.message }));
      return failure(why.code, why.message);
    } finally {
      this.setBusy(taskId, snapshotId, null);
    }
  }

  /** Zero-RPC: which ready snapshots of the open task already have a verified phone copy. */
  async checkLocalCopies(taskId: string): Promise<void> {
    const detail = this.detail(taskId);
    const scope = this.host.cacheScope();
    if (!detail || !scope) return;
    const epoch = this.epoch;
    this.wipeDead(detail.files);
    const copies: Record<string, true> = {};
    for (const file of detail.files) {
      if (file.state !== "ready" || !file.digest) continue;
      if (await this.bytes.has(taskFileCacheKey(scope, file.snapshotId, file.digest))) copies[file.snapshotId] = true;
    }
    if (this.epoch !== epoch || this.detail(taskId)?.files !== detail.files) return;
    this.patch(taskId, state => ({ ...state, localCopies: copies }));
  }

  clearNotice(taskId: string): void {
    this.patch(taskId, state => (state.notice || state.error ? { ...state, notice: null, error: null } : state));
  }
}

function emptyExports(): BotTaskFileExportsState {
  return { items: [], truncated: false, syncedAt: null, loading: false, error: null };
}
