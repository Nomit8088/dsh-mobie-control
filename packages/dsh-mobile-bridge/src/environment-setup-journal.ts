/**
 * P8 durable host receipts. One file per run, written atomically and read strictly. Local paths and
 * resource identities stay in this file; only `toJournalReport` leaves the host.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readFile, readlink, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  SETUP_HOST_STATES, SETUP_REASONS, SETUP_STEP_IDS, SETUP_STEP_STATES, type EnvironmentSetupDelivery, type SetupApproval,
  type SetupHostState, type SetupJournalReport, type SetupReason, type SetupStepId, type SetupStepReceipt, type SetupToolName,
} from '@dsh-mobile/protocol';

/** Host facts behind a preview, as the executor needs them. Produced by the read-only preview. */
export interface SetupLocalFacts {
  rootPath: string; targetPath: string; venvPath: string; toolsPath: string;
  targetState: 'absent' | 'empty' | 'existing-repo' | 'non-empty' | 'indirect';
  tools: Partial<Record<SetupToolName, { path: string; source: 'host' | 'staged'; version: string; sha256: string }>>;
  interpreter?: { path: string; sha256: string; version: string; arch: string };
  remote?: string;
  previewDigest: string;
  /** Identity of a pre-existing target directory as the preview saw it. */
  targetIdentity?: { dev: string; ino: string; birthtimeNs: string };
  rootIdentity?: string; toolsDirExists?: boolean;
}
/** A directory this run created (`dir`), or the content it put into a pre-existing empty directory (`contents`). */
export interface SetupCreatedResource {
  path: string; kind: 'dir' | 'contents'; dev: string; ino: string; birthtimeNs: string;
  /** Bounded tree summary at the end of the creating (or last modifying) step; `unbounded` above the limit. */
  tree: string; state: 'present' | 'removed' | 'kept';
}
export interface SetupJournalStep extends SetupStepReceipt {
  phase?: 'intent' | 'applied'; resources: SetupCreatedResource[];
  /** A directory about to be created exclusively; adopted on recovery only if it exists and is still empty. */
  pending?: string[];
  /** Local only, survives an interrupted owner-authorized login attempt. */
  loginRequired?: boolean;
}
/** Approval binding. Policy revision is deliberately absent: routine policy renewal does not void an approval. */
export interface SetupJournalBinding {
  accountId: string; hostId: string; hostEpoch: number; grantEpoch: number; environmentRevision: number;
}
export interface SetupJournal {
  version: 1; runId: string; approvalId: string; recipeDigest: string; previewDigest: string; configDigest: string;
  binding: SetupJournalBinding; journalSeq: number; state: SetupHostState; reason?: SetupReason; updatedAt: number;
  rollbackTo?: 'rolled-back' | 'cancelled';
  /** Highest owner resume count consumed; a waiting run retries only for a larger one. */
  resumes?: number;
  /** Last writer, including after a normal lock release. Never projected to a receipt. */
  writer?: SetupLockOwner;
  /** Unsigned inputs for deriving the original resource set after restart. No execution envelope. */
  verification?: Pick<EnvironmentSetupDelivery, 'config' | 'request'> & { approval: SetupApproval };
  local: SetupLocalFacts;
  /** Tool pins after the tools step: host paths or the copies this run staged. */
  resolved: Partial<Record<SetupToolName, { path: string; sha256: string }>>;
  steps: SetupJournalStep[];
}

const RUN_ID = /^es_[a-f0-9]{32}$/;
const MAX_JOURNAL = 1024 * 1024;
export const SETUP_TREE_LIMIT = 100_000;

export function setupJournalPath(dir: string, runId: string) {
  if (!isAbsolute(dir) || !RUN_ID.test(runId)) throw new Error('path-denied');
  return join(dir, `${runId}.json`);
}

async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('path-denied');
}
async function syncDir(dir: string) {
  if (process.platform === 'win32') return;
  const handle = await open(dir, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Increments journalSeq, then temp file → fsync → rename → fsync directory. */
export async function commitSetupJournal(dir: string, journal: SetupJournal): Promise<void> {
  const path = setupJournalPath(dir, journal.runId);
  await ensureDir(dir);
  if (await isSetupRunSealed(dir, journal.runId)) throw new Error('authority-changed');
  const writer = held.get(lockBase(dir, journal.runId));
  if (writer) journal.writer = writer;
  journal.journalSeq += 1;
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(journal));
    await handle.sync();
  } catch (error) { await handle.close(); await unlink(temp).catch(() => {}); throw error; }
  await handle.close();
  await rename(temp, path);
  await syncDir(dir);
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const abs = (v: unknown): v is string => str(v) && isAbsolute(v);
const int = (v: unknown, min = 0) => Number.isSafeInteger(v) && (v as number) >= min;
const hex = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const one = (values: readonly string[]) => (v: unknown) => typeof v === 'string' && values.includes(v);
const opt = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v);
const pin = (v: unknown) => object(v) && abs(v.path) && hex(v.sha256);
const decimal = (v: unknown) => typeof v === 'string' && /^\d{1,40}$/.test(v);

function validResource(r: unknown) {
  return object(r) && abs(r.path) && one(['dir', 'contents'])(r.kind) && decimal(r.dev) && decimal(r.ino) && decimal(r.birthtimeNs)
    && (hex(r.tree) || r.tree === 'unbounded') && one(['present', 'removed', 'kept'])(r.state);
}
function validStep(s: unknown, n: number) {
  return object(s) && s.stepId === SETUP_STEP_IDS[n] && one(SETUP_STEP_STATES)(s.state) && int(s.attempt) && int(s.updatedAt, 1)
    && opt(s.reason, one(SETUP_REASONS)) && opt(s.created, v => typeof v === 'boolean') && opt(s.version, v => str(v, 32))
    && opt(s.workspaceId, v => str(v, 96)) && opt(s.phase, one(['intent', 'applied']))
    && Array.isArray(s.resources) && s.resources.length <= 64 && s.resources.every(validResource)
    && opt(s.loginRequired, v => typeof v === 'boolean')
    && opt(s.pending, v => Array.isArray(v) && v.length <= 8 && v.every(abs));
}
export function isSetupLocalFacts(l: unknown): l is SetupLocalFacts { return validLocal(l); }
function validLocal(l: unknown) {
  if (!object(l) || !abs(l.rootPath) || !abs(l.targetPath) || !abs(l.venvPath) || !abs(l.toolsPath) || !hex(l.previewDigest)
    || !one(['absent', 'empty', 'existing-repo', 'non-empty', 'indirect'])(l.targetState) || !object(l.tools) || !opt(l.remote, str)) return false;
  if (!Object.values(l.tools).every(t => pin(t) && one(['host', 'staged'])((t as Record<string, unknown>).source) && str((t as Record<string, unknown>).version, 64))) return false;
  return opt(l.interpreter, i => pin(i) && object(i) && str(i.version, 32) && str(i.arch, 32))
    && opt(l.targetIdentity, i => object(i) && decimal(i.dev) && decimal(i.ino) && decimal(i.birthtimeNs))
    && opt(l.rootIdentity, v => typeof v === 'string') && opt(l.toolsDirExists, v => typeof v === 'boolean');
}
export function isSetupJournal(j: unknown): j is SetupJournal {
  if (!object(j) || j.version !== 1 || !RUN_ID.test(String(j.runId)) || !/^ea_[a-f0-9]{32}$/.test(String(j.approvalId))) return false;
  if (!hex(j.recipeDigest) || !hex(j.previewDigest) || !hex(j.configDigest) || !int(j.journalSeq, 1) || !int(j.updatedAt, 1)) return false;
  if (!one(SETUP_HOST_STATES)(j.state) || !opt(j.reason, one(SETUP_REASONS)) || !opt(j.rollbackTo, one(['rolled-back', 'cancelled'])) || !opt(j.resumes, v => int(v))) return false;
  if (!opt(j.verification, v => object(v) && object(v.config) && object(v.request) && object(v.approval))) return false;
  if (!opt(j.writer, w => object(w) && int(w.pid, 1) && int(w.generation) && str(w.token, 32)
    && w.token === `${w.pid}:${w.token.slice(-16)}` && OWNER.test(w.token))) return false;
  const b = j.binding;
  if (!object(b) || !str(b.accountId, 128) || !str(b.hostId, 128)
    || !['hostEpoch', 'grantEpoch', 'environmentRevision'].every(k => int(b[k], 1))) return false;
  if (!validLocal(j.local) || !object(j.resolved) || !Object.values(j.resolved).every(pin)) return false;
  return Array.isArray(j.steps) && j.steps.length === SETUP_STEP_IDS.length && j.steps.every(validStep);
}

/** `null` when there is no journal; `corrupt` for anything unreadable, truncated or malformed. */
export async function readSetupJournal(dir: string, runId: string): Promise<SetupJournal | null | 'corrupt'> {
  const path = setupJournalPath(dir, runId);
  let handle;
  try { handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? null : 'corrupt';
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_JOURNAL) return 'corrupt';
    const value: unknown = JSON.parse(await handle.readFile('utf8'));
    return isSetupJournal(value) && value.runId === runId ? value : 'corrupt';
  } catch { return 'corrupt'; }
  finally { await handle.close(); }
}

/** Protocol fields only: no paths, identities, digests or tool versions. */
export function toJournalReport(j: SetupJournal): SetupJournalReport {
  return {
    journalSeq: j.journalSeq, state: j.state,
    steps: j.steps.map(s => {
      const r: SetupStepReceipt = { stepId: s.stepId, state: s.state, attempt: s.attempt, updatedAt: s.updatedAt };
      if (s.reason) r.reason = s.reason;
      if (s.resources.length) r.created = true;
      if (s.version && /^\d{1,4}(?:\.\d{1,4}){0,4}$/.test(s.version)) r.version = s.version;
      if (s.workspaceId && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s.workspaceId)) r.workspaceId = s.workspaceId;
      return r;
    }),
  };
}
/** A report for a run that was refused before anything, including its journal, was written. */
export function syntheticSetupReport(state: SetupHostState, reason: SetupReason | undefined, at: number,
  first: SetupStepReceipt['state'] = 'pending', rest: SetupStepReceipt['state'] = 'pending'): SetupJournalReport {
  return {
    journalSeq: 1, state,
    steps: SETUP_STEP_IDS.map((stepId: SetupStepId, n) => ({
      stepId, state: n ? rest : first, attempt: 0, updatedAt: Math.max(1, at), ...(n === 0 && reason ? { reason } : {}),
    })),
  };
}

// --- Resource identity and bounded tree summary ------------------------------------------------------------
/** Total regular-file bytes a tree summary may read; above it the answer is `unbounded` (never provable). */
export const SETUP_TREE_BYTES_LIMIT = 512 * 1024 * 1024;
/**
 * Relative path, type, size, mtime, ctime, inode and content fingerprint of every entry; directories carry
 * their inode and links their target. Hashing content makes an equal-length, same-mtime rewrite visible;
 * ctime and inode expose a replacement that kept the name. Never follows links.
 */
export async function setupTreeDigest(root: string, exclude: readonly string[] = [], rollback?: 'dir' | 'contents'): Promise<string> {
  const hash = createHash('sha256'), skip = new Set(exclude);
  let count = 0, bytes = 0;
  const walk = async (dir: string, rel: string, depth: number): Promise<boolean> => {
    if (depth > 64) return false;
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name);
      if (skip.has(path)) continue;
      if (++count > SETUP_TREE_LIMIT) return false;
      const info = await lstat(path, { bigint: true });
      const r = rel ? `${rel}/${name}` : name;
      const type = info.isDirectory() ? 'd' : info.isFile() ? 'f' : info.isSymbolicLink() ? 'l' : 'o';
      if (type === 'd') {
        if (rollback && !(info.mode & 0o200n)) throw new Error('read-only subtree');
        hash.update(JSON.stringify([r, type, String(info.ino)]) + '\n');
        if (!await walk(path, r, depth + 1)) return false;
      } else if (type === 'f') {
        bytes += Number(info.size);
        if (bytes > SETUP_TREE_BYTES_LIMIT) return false;
        const content = createHash('sha256').update(await readFile(path)).digest('hex');
        // Only the extra before/after comparison of individually renamed children omits their changed ctime.
        const ctime = rollback === 'contents' && !depth ? null : String(info.ctimeNs);
        hash.update(JSON.stringify([r, type, String(info.size), String(info.mtimeNs), ctime, String(info.ino), content]) + '\n');
      } else if (type === 'l') {
        hash.update(JSON.stringify([r, type, await readlink(path)]) + '\n');
      } else {
        hash.update(JSON.stringify([r, type, String(info.size), String(info.mtimeNs), String(info.ctimeNs), String(info.ino)]) + '\n');
      }
    }
    return true;
  };
  return await walk(root, '', 0) ? hash.digest('hex') : 'unbounded';
}
export async function setupIdentity(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('path-denied');
  return { dev: String(info.dev), ino: String(info.ino), birthtimeNs: String(info.birthtimeNs) };
}

// --- Cross-process run lock --------------------------------------------------------------------------------
// Ownership is one immutable generation file: `<runId>.lock` is generation 0, `<runId>.lock.<n>` later ones.
// A contender becomes owner only by creating the next generation with link(2) after writing the full
// `pid:token` into a private temp file; link fails EEXIST if the name exists, and the kernel admits exactly
// one creator. A dead owner's file is never renamed or unlinked to take over (that read-then-rename window
// let a third process create a new lock after the rename and left two owners). A taker only appends a higher
// generation, so every reader sees the same highest generation. A late release only removes the generation
// whose content is still its own token; a taken-over owner can therefore never remove the new owner's file.
export interface SetupLockOwner { pid: number; generation: number; token: string }
const held = new Map<string, SetupLockOwner>();
/** Local positive evidence only. Production preview has no cross-process journal root. */
export function hasLocalSetupLock(): boolean { return held.size > 0; }
const gates = new Map<string, Promise<unknown>>();
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
};
const OWNER = /^(\d{1,10})(?::[a-f0-9]{16})?$/;
const GEN = /^[0-9]{1,9}$/;
const lockBase = (dir: string, runId: string) => `${setupJournalPath(dir, runId).slice(0, -5)}.lock`;
const genPath = (base: string, generation: number) => generation === 0 ? base : `${base}.${generation}`;
/** Generations present for this run, highest first. Temp files and non-canonical names are ignored. */
async function generations(base: string): Promise<number[]> {
  const dir = dirname(base), prefix = `${basename(base)}.`;
  let names: string[];
  try { names = await readdir(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error; // an unreadable directory is not an empty one: never infer "no owner" from an error
  }
  const out: number[] = [];
  for (const name of names) {
    if (name === basename(base)) out.push(0);
    else if (name.startsWith(prefix)) {
      const suffix = name.slice(prefix.length);
      // Only the canonical decimal spelling names a generation: `.lock.01` is not `.lock.1`.
      if (GEN.test(suffix) && String(Number(suffix)) === suffix) out.push(Number(suffix));
    }
  }
  return out.sort((a, b) => b - a);
}
/** Write the token to a complete private temp file, then link it to the generation name: EEXIST means lost. */
async function createGeneration(base: string, generation: number, token: string): Promise<boolean> {
  const target = genPath(base, generation);
  const temp = `${base}.tmp-${randomBytes(6).toString('hex')}`;
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(token); await handle.sync(); } finally { await handle.close(); }
  try { await link(temp, target); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
  finally { await unlink(temp).catch(() => {}); }
}
function ownLock(base: string, generation: number, token: string): () => Promise<void> {
  held.set(base, { pid: process.pid, generation, token });
  const path = genPath(base, generation);
  return async () => {
    if (held.get(base)?.token === token) held.delete(base);
    // Never remove a generation that is no longer ours: only a file still holding this token is unlinked.
    if (await readFile(path, 'utf8').catch(() => '') === token) await unlink(path).catch(() => {});
  };
}
async function acquireLock(base: string): Promise<(() => Promise<void>) | null> {
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    let present: number[];
    try { present = await generations(base); } catch { return null; }
    if (!present.length) {
      if (await createGeneration(base, 0, token)) return ownLock(base, 0, token);
      continue;
    }
    const top = present[0]!, raw = await readGeneration(genPath(base, top)).catch(() => null);
    if (raw === null) continue;
    const pid = Number(OWNER.exec(raw)?.[1] ?? NaN);
    // A live PID may be another worker in this very process. Unknown owners block takeover too.
    if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid) || top >= 999999999) return null;
    // The top generation is stale. Appending the next one is the only election: exactly one creator wins.
    if (await createGeneration(base, top + 1, token)) return ownLock(base, top + 1, token);
  }
  return null;
}
/**
 * Generation lock holding `pid:token`. Returns null while another live owner holds it. Calls in one process
 * are serialized; across processes a dead owner's generation is superseded by an O_EXCL creator, never
 * renamed or deleted by a taker.
 */
export async function lockSetupRun(dir: string, runId: string): Promise<(() => Promise<void>) | null> {
  const base = lockBase(dir, runId);
  await ensureDir(dir);
  const attempt = (gates.get(base) ?? Promise.resolve()).catch(() => undefined).then(() => acquireLock(base));
  gates.set(base, attempt);
  void attempt.finally(() => { if (gates.get(base) === attempt) gates.delete(base); }).catch(() => {});
  const release = await attempt;
  if (release) {
    // The old top could have disappeared after a contender listed it and a seal could now be above us.
    try { if (held.get(base)?.generation === (await generations(base))[0]) return release; }
    catch { /* Unreadable ownership blocks execution. */ }
    await release();
  }
  return null;
}

// A permanent, deliberately non-PID generation. Even older generation-aware contenders refuse it.
const SEAL = /^sealed:([a-f0-9]{64}):(\d{1,10}:[a-f0-9]{16})$/;
async function readGeneration(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 100) throw new Error('invalid-lock');
  return readFile(path, 'utf8');
}
export async function isSetupRunSealed(dir: string, runId: string): Promise<boolean> {
  const base = lockBase(dir, runId);
  const [top] = await generations(base);
  return top !== undefined && SEAL.test(await readGeneration(genPath(base, top)));
}

/** Every generation matters: even a lower owner could still have live descendants. */
export async function setupLockSnapshot(dir: string, runId: string, underLock = false) {
  const base = lockBase(dir, runId), own = underLock ? held.get(base) : undefined;
  const list = await generations(base), owners: SetupLockOwner[] = [];
  let seal: string | undefined, sealer: string | undefined;
  if (underLock && (!own || own.generation !== list[0])) throw new Error('lock-changed');
  for (const generation of list) {
    const token = await readGeneration(genPath(base, generation));
    if (generation === own?.generation && token === own.token) continue;
    const match = generation === list[0] && SEAL.exec(token);
    if (match) { seal = match[1]; sealer = match[2]; continue; }
    const pid = Number(OWNER.exec(token)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !token.includes(':') || alive(pid)) throw new Error('owner-unknown');
    // Crash after publishing the seal but before unlock. Only this exact, dead sealing lock is extraneous.
    if (token === sealer && generation === list[0]! - 1) continue;
    owners.push({ pid, generation, token });
  }
  return { owners, seal };
}

/** Called only inside the run lock, after the owner and all local evidence have been rechecked. */
export async function appendSetupSeal(dir: string, runId: string, digest: string) {
  const base = lockBase(dir, runId), own = held.get(base);
  if (!own || !hex(digest) || own.generation >= 999999999 || (await generations(base))[0] !== own.generation
    || await readGeneration(genPath(base, own.generation)) !== own.token
    || !await createGeneration(base, own.generation + 1, `sealed:${digest}:${own.token}`)) throw new Error('lock-changed');
  await syncDir(dir);
}
