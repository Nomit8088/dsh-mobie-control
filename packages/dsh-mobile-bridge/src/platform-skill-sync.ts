/**
 * Local edits of managed skills, uploaded as candidates. Only `<platformSkillRoot>/workspace/<slug>/` is watched or
 * scanned: an editable copy that this Bridge seeded from the verified installed release. Release trees, other
 * Agents' directories, personal skill roots and workspaces are never read here.
 *
 * Loop prevention: every decision compares tree digests. A copy equal to its installed base is clean, and a copy equal
 * to the last upload is not sent again. Bridge-written seeds and installs therefore never create a candidate.
 * Missing or replaced roots pause the loop. Nothing here can delete, retire or uninstall a skill at Gateway.
 */
import { createHash, randomBytes } from 'node:crypto';
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import {
  isBotSkillSlug, isSkillResourceId, isSkillStatus, SKILL_MAX_CHUNK_BYTES,
  type SkillManifest, type SkillRequestMap, type SkillWriteMethod,
} from '@dsh-mobile/protocol';
import type { ManagedSkill } from '@dsh-mobile/protocol/skill-consumer';
import { packSkillBundle, skillBundleReason, unpackSkillBundle, verifySkillBundle } from '@dsh-mobile/protocol/skill-bundle';

type Method = 'begin' | 'upload' | 'candidate' | 'status';
export type SkillUploadRequest = <M extends Method>(method: M, data: SkillRequestMap[M]) => Promise<unknown>;
/** Redacted per-skill state. Never contains a path, file name or content. */
export type WorkspaceStatus = 'clean' | 'dirty' | 'uploading' | 'pending' | 'conflict' | 'published'
  | 'denied' | 'invalid' | 'detached' | 'unknown';
export interface WorkspaceView { slug: string; skillId: string; releaseId: string; status: WorkspaceStatus; reason?: string; candidateId?: string }

interface Op { operationId: string }
interface Upload {
  id: string; tree: string; bundleDigest: string; bytes: number; manifestDigest: string; base: string; skillId: string;
  begin: Op; chunks: Op[]; candidate: Op; uploadId?: string; revision?: number; next: number;
}
interface Workspace {
  slug: string; skillId: string; deliveryId: string; releaseId: string; tree: string; version: string;
  status: WorkspaceStatus; reason?: string;
  /** Last scanned tree and since when it has been unchanged. Two equal scans a quiet period apart are required. */
  observed?: string; stableSince?: number;
  upload?: Upload;
  uploaded?: { tree: string; candidateId: string; state: 'pending' | 'conflict' | 'published'; base: string };
  /** Content Gateway refused definitively. It is retried only after the copy changes again. */
  refused?: { tree: string; status: 'denied' | 'invalid'; reason: string };
  /** Fresh uploads of the same tree after a revision conflict. Bounded so a persistent conflict stops. */
  retries?: { tree: string; count: number };
}
interface State { schema: 1; marker: string; root: { ino: number; birth: number }; workspaces: Record<string, Workspace> }

export interface SkillSyncOptions {
  root: string;
  /** Live, authorized installs of this host. */
  active(): readonly ManagedSkill[];
  /** False while the host has no current owner authority. No request is made then. */
  authorized(): boolean;
  request: SkillUploadRequest;
  log(level: 'info' | 'warn', message: string): void;
  quietMs?: number; scanMs?: number; maxDelayMs?: number;
  now?(): number;
  watch?: typeof fsWatch;
}

class Transient extends Error {}
class Definitive extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
const ops = () => ({ operationId: `operation_${randomBytes(16).toString('hex')}` });
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z]+\/[a-z-]+$/.test(code) ? code : undefined;
};
function createSha(data: Buffer) { return createHash('sha256').update(data).digest('hex'); }
/** OS and editor metadata that never becomes part of a skill. Other unexpected names reject the upload. */
const junk = (name: string) => name === '.DS_Store' || name === 'Thumbs.db' || name === 'desktop.ini'
  || /^\..*\.sw[a-p]$/.test(name) || name.endsWith('~') || name.startsWith('.#') || name.startsWith('~$');

export class HostSkillSync {
  private state?: State;
  private base?: string;
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private firstEvent?: number;
  private flight?: Promise<void>;
  private writing = 0;
  private stopped = false;
  private readonly untracked = new Set<string>();
  private paused?: string;
  private readonly options: SkillSyncOptions;
  private readonly quiet: number;

  constructor(options: SkillSyncOptions) {
    this.options = options;
    this.quiet = options.quietMs ?? 2_000;
  }

  private now() { return this.options.now?.() ?? Date.now(); }

  /** Redacted view for diagnostics. */
  status(): { paused?: string; workspaces: WorkspaceView[] } {
    return { ...(this.paused ? { paused: this.paused } : {}), workspaces: Object.values(this.state?.workspaces ?? {}).map(ws => ({
      slug: ws.slug, skillId: ws.skillId, releaseId: ws.releaseId, status: ws.status,
      ...(ws.reason ? { reason: ws.reason } : {}), ...(ws.uploaded ? { candidateId: ws.uploaded.candidateId } : {}) })) };
  }

  /** Single flight. Safe to call from timers, watch events and after every install pass. */
  sync(): Promise<void> {
    this.flight ??= this.run().catch(() => this.options.log('warn', 'managed skill edit synchronization unavailable'))
      .finally(() => { this.flight = undefined; });
    return this.flight;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.watcher?.close();
    this.watcher = undefined;
  }

  // ---- root and persistence -----------------------------------------------------------------------

  private path(...parts: string[]) {
    const path = resolve(this.base!, ...parts);
    if (!path.startsWith(this.base! + sep)) throw new Error('skill sync: outside root');
    return path;
  }

  /**
   * The configured root must still be the same directory. A missing volume, a replaced mount or a lost state file
   * pauses everything: no seed, no scan result and no request. Pausing never implies deletion.
   */
  private async checkRoot(): Promise<boolean> {
    let info, base;
    try {
      info = await lstat(this.options.root);
      base = await realpath(this.options.root);
    } catch { return this.pause('root-unavailable'); }
    if (!info.isDirectory() || info.isSymbolicLink()) return this.pause('root-unsafe');
    const identity = { ino: Number(info.ino), birth: Math.trunc(info.birthtimeMs) };
    if (this.base && this.base !== base) return this.pause('root-changed');
    this.base = base;
    if (!this.state) {
      let saved: State | undefined;
      try { saved = JSON.parse(await readFile(this.path('workspace-state.json'), 'utf8')); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return this.pause('state-unreadable');
      }
      if (!saved) {
        // Existing edit copies without their state could hold unsent edits. Never reseed over them.
        try {
          if ((await readdir(this.path('workspace'))).some(name => !name.startsWith('.'))) return this.pause('state-missing');
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return this.pause('root-unavailable'); }
        saved = { schema: 1, marker: randomBytes(16).toString('hex'), root: identity, workspaces: {} };
      }
      if (saved.schema !== 1 || typeof saved.workspaces !== 'object' || !saved.root) return this.pause('state-unreadable');
      this.state = saved;
    }
    if (this.state.root.ino !== identity.ino || this.state.root.birth !== identity.birth) return this.pause('root-changed');
    try {
      await mkdir(this.path('workspace')).catch(error => { if (error.code !== 'EEXIST') throw error; });
      await mkdir(this.path('outbox')).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const marker = this.path('workspace', '.cetus-workspace');
      try {
        if ((await readFile(marker, 'utf8')) !== this.state.marker) return this.pause('root-changed');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || Object.keys(this.state.workspaces).length) return this.pause('root-changed');
        await this.write(marker, Buffer.from(this.state.marker));
      }
    } catch { return this.pause('root-unavailable'); }
    if (this.paused) this.options.log('info', 'managed skill edit synchronization resumed');
    this.paused = undefined;
    return true;
  }

  private pause(reason: string) {
    if (this.paused !== reason) this.options.log('warn', `managed skill edit synchronization paused: ${reason}`);
    this.paused = reason;
    return false;
  }

  private async write(path: string, data: Buffer) {
    const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temp, path);
  }

  private async save() {
    await this.write(this.path('workspace-state.json'), Buffer.from(JSON.stringify(this.state)));
  }

  // ---- watching -----------------------------------------------------------------------------------

  private ensureWatch() {
    if (this.watcher || this.stopped || !this.base) return;
    try {
      const watcher = (this.options.watch ?? fsWatch)(this.path('workspace'), { recursive: true, persistent: false }, () => this.changed());
      watcher.on('error', () => {
        // Lost events are covered by periodic scans. A new watcher is attempted on the next pass.
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
      });
      this.watcher = watcher;
    } catch { /* Unsupported platform or vanished directory: periodic scans only. */ }
  }

  /** Coalesce bursts: one scan after a quiet period, but no later than `maxDelayMs` after the first event. */
  private changed() {
    if (this.stopped || this.writing) return;
    const now = this.now();
    this.firstEvent ??= now;
    const delay = Math.max(0, Math.min(this.quiet, this.firstEvent + (this.options.maxDelayMs ?? 10_000) - now));
    this.schedule(delay);
  }

  private schedule(delay: number) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.firstEvent = undefined;
      void this.sync();
    }, delay);
    this.timer.unref?.();
  }

  // ---- reconciliation -----------------------------------------------------------------------------

  private async run() {
    if (this.stopped || !(await this.checkRoot())) return;
    this.ensureWatch();
    const state = this.state!;
    const active = new Map<string, ManagedSkill>();
    for (const skill of this.options.active()) if (skill.delivery.target.targetKind === 'host') active.set(skill.manifest.slug, skill);
    for (const [slug, skill] of active) {
      if (!isBotSkillSlug(slug)) continue;
      const ws = state.workspaces[slug];
      if (!ws) await this.seed(skill);
      else if (ws.deliveryId !== skill.delivery.deliveryId || ws.status === 'detached') await this.rebase(ws, skill);
    }
    for (const ws of Object.values(state.workspaces)) {
      if (!active.has(ws.slug)) {
        // Uninstalled, retired or not authorized right now: keep the copy and any edits, but never upload.
        if (ws.status !== 'detached') Object.assign(ws, { status: 'detached', reason: undefined });
        continue;
      }
      await this.scan(ws, active.get(ws.slug)!);
    }
    await this.save();
    // A changed tree is confirmed by a second scan after the quiet period.
    if (Object.values(state.workspaces).some(ws => ws.status === 'dirty' && ws.observed && !ws.upload)) this.schedule(this.quiet);
  }

  /** Write the verified installed release as a fresh copy, then publish it with one rename. */
  private async materialize(skill: ManagedSkill) {
    const bytes = await packSkillBundle(skill.directory);
    const facts = unpackSkillBundle(bytes);
    if (facts.treeDigest !== skill.delivery.treeDigest) throw new Error('skill sync: release changed');
    const temp = this.path('workspace', `.seed-${randomBytes(6).toString('hex')}`);
    await mkdir(temp);
    for (const { path, data } of facts.files) {
      const target = resolve(temp, ...path.split('/'));
      if (!target.startsWith(temp + sep)) throw new Error('skill sync: unsafe path');
      await mkdir(resolve(target, '..'), { recursive: true });
      await this.write(target, data);
    }
    return temp;
  }

  private describe(skill: ManagedSkill): Omit<Workspace, 'status'> {
    const { delivery, manifest } = skill;
    return { slug: manifest.slug, skillId: delivery.skillId, deliveryId: delivery.deliveryId, releaseId: delivery.releaseId,
      tree: delivery.treeDigest, version: manifest.version };
  }

  private async seed(skill: ManagedSkill) {
    const slug = skill.manifest.slug;
    this.writing++;
    try {
      const temp = await this.materialize(skill);
      const target = this.path('workspace', slug);
      try { await rename(temp, target); } catch (error) {
        await rm(temp, { recursive: true, force: true });
        // A directory without state is user data. Keep it and do not track it.
        if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          if (!this.untracked.has(slug)) this.options.log('warn', 'managed skill edit copy already exists without state; left untouched');
          this.untracked.add(slug);
          return;
        }
        throw error;
      }
    } finally { this.writing--; }
    this.state!.workspaces[slug] = { ...this.describe(skill), status: 'clean' };
  }

  /** Current tree of a copy, or a redacted reason. `missing` only when the root itself was just verified. */
  private async read(slug: string): Promise<{ bytes: Buffer; tree: string; manifest: SkillManifest; manifestDigest: string; bundleDigest: string }
    | { reason: string }> {
    const dir = this.path('workspace', slug);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) return { reason: 'link' };
    } catch (error) {
      return { reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    try {
      const bytes = await packSkillBundle(dir, { ignore: junk });
      const facts = verifySkillBundle(bytes);
      return { bytes, tree: facts.treeDigest, manifest: facts.manifest, manifestDigest: facts.manifestDigest, bundleDigest: facts.bundleDigest };
    } catch (error) { return { reason: skillBundleReason(error) }; }
  }

  /** A different install arrived for this name: move the base without ever discarding local edits. */
  private async rebase(ws: Workspace, skill: ManagedSkill) {
    const current = await this.read(ws.slug);
    const next = this.describe(skill);
    if ('reason' in current) {
      if (current.reason === 'missing') return this.restore(ws, skill);
      // Unreadable or invalid: keep the old base so nothing is lost. The scan reports the reason.
      return;
    }
    if (current.tree === skill.delivery.treeDigest) {
      // Our own published candidate came back, or the same content was installed again.
      Object.assign(ws, next, { status: 'clean', reason: undefined, uploaded: undefined, refused: undefined, observed: undefined });
      return;
    }
    // Unedited copy, of this skill or of the one it replaces on this host: take the new version.
    if (current.tree === ws.tree) return this.replace(ws, skill);
    if (ws.tree === skill.delivery.treeDigest) {
      // Same base content under a new skill or delivery, e.g. a fork that copied this release: keep edits, move base.
      Object.assign(ws, next, { uploaded: undefined, observed: undefined });
      return;
    }
    if (ws.skillId !== next.skillId) {
      // Edits of another skill never become a candidate of the newly selected one.
      Object.assign(ws, { status: 'conflict', reason: 'switched' });
      return;
    }
    // Same skill, newer remote version, local edits on the old base: keep both. A pending upload became a conflict
    // at Gateway when the other version was published; an unsent edit is uploaded on its old base and conflicts too.
    if (ws.uploaded) Object.assign(ws.uploaded, { state: 'conflict' });
    if (ws.status !== 'uploading') Object.assign(ws, { status: ws.uploaded ? 'conflict' : 'dirty', reason: 'remote-changed' });
  }

  /** Replace an unedited copy. The old copy is moved aside and re-verified first, so a concurrent edit is never lost. */
  private async replace(ws: Workspace, skill: ManagedSkill) {
    this.writing++;
    try {
      const dir = this.path('workspace', ws.slug);
      const aside = this.path('workspace', `.replaced-${randomBytes(6).toString('hex')}`);
      const temp = await this.materialize(skill);
      await rename(dir, aside);
      const moved = await (async () => {
        try { return verifySkillBundle(await packSkillBundle(aside, { ignore: junk })).treeDigest; } catch { return undefined; }
      })();
      if (moved !== ws.tree) {
        await rename(aside, dir);
        await rm(temp, { recursive: true, force: true });
        return;
      }
      await rename(temp, dir);
      await rm(aside, { recursive: true, force: true });
    } finally { this.writing--; }
    Object.assign(ws, this.describe(skill), { status: 'clean', reason: undefined, uploaded: undefined, refused: undefined, observed: undefined, upload: undefined });
  }

  /** The copy was deleted while the root stayed intact: recreate it from the installed version. Gateway is not told. */
  private async restore(ws: Workspace, skill: ManagedSkill) {
    if (ws.upload) await this.discard(ws);
    delete this.state!.workspaces[ws.slug];
    await this.seed(skill);
    this.options.log('info', 'managed skill edit copy restored from the installed version');
  }

  private async scan(ws: Workspace, skill: ManagedSkill) {
    if (ws.upload) return this.send(ws, skill);
    const current = await this.read(ws.slug);
    if ('reason' in current) {
      if (current.reason === 'missing') return this.restore(ws, skill);
      Object.assign(ws, { status: 'invalid', reason: current.reason, observed: undefined });
      return;
    }
    if (current.tree === ws.tree) {
      Object.assign(ws, { status: 'clean', reason: undefined, observed: undefined, uploaded: undefined });
      return;
    }
    if (current.tree === ws.uploaded?.tree) {
      Object.assign(ws, { status: ws.uploaded.state, observed: undefined });
      return;
    }
    if (current.tree === ws.refused?.tree) {
      Object.assign(ws, { status: ws.refused.status, reason: ws.refused.reason, observed: undefined });
      return;
    }
    if (ws.status === 'conflict' && ws.reason === 'switched') return;
    const now = this.now();
    if (ws.observed !== current.tree) {
      Object.assign(ws, { status: 'dirty', reason: undefined, observed: current.tree, stableSince: now });
      return;
    }
    if (now - (ws.stableSince ?? now) < this.quiet) return;
    // Local checks before any request. Reasons are categories only.
    if (current.manifest.slug !== ws.slug) return void Object.assign(ws, { status: 'invalid', reason: 'manifest' });
    if (current.manifest.version === ws.version) return void Object.assign(ws, { status: 'invalid', reason: 'version-unchanged' });
    const id = randomBytes(16).toString('hex');
    await this.write(this.path('outbox', `${id}.bundle`), current.bytes);
    ws.upload = { id, tree: current.tree, bundleDigest: current.bundleDigest, bytes: current.bytes.length, manifestDigest: current.manifestDigest,
      base: ws.releaseId, skillId: ws.skillId, begin: ops(), chunks: [], candidate: ops(), next: 0 };
    Object.assign(ws, { status: 'uploading', reason: undefined, observed: undefined });
    // Persist every operation ID before the first request, so a lost response is reconciled, never duplicated.
    await this.save();
    await this.send(ws, skill);
  }

  private async discard(ws: Workspace) {
    const upload = ws.upload;
    ws.upload = undefined;
    if (upload && /^[0-9a-f]{32}$/.test(upload.id)) await unlink(this.path('outbox', `${upload.id}.bundle`)).catch(() => undefined);
  }

  /**
   * One request with reconciliation. A transport failure queries the original operation; a confirmed receipt is
   * used as the result. Anything else keeps the same operation for the next pass. No new operation ID is created
   * for content whose upload result is still unknown.
   */
  private async call<M extends 'begin' | 'upload' | 'candidate'>(method: M, data: SkillRequestMap[M]): Promise<Record<string, unknown>> {
    if (!this.options.authorized()) throw new Transient();
    try {
      return await this.options.request(method, data) as Record<string, unknown>;
    } catch (error) {
      const code = codeOf(error);
      // Only an authorization, revision or content refusal is final. Proof, clock and rate problems are retried.
      if (code && ['permission/denied', 'revision/conflict', 'request/invalid', 'request/too-large', 'operation/conflict'].includes(code)) {
        throw new Definitive(code);
      }
      if (code) throw new Transient();
    }
    const query = { method: method as SkillWriteMethod, operationId: data.operationId };
    let status: unknown;
    try { status = await this.options.request('status', query); } catch { throw new Transient(); }
    if (!isSkillStatus(status, query)) throw new Transient();
    if (status.state === 'succeeded') return status.receipt.result as unknown as Record<string, unknown>;
    if (status.state === 'failed') throw new Definitive(status.error);
    if (status.state === 'cancelled') throw new Definitive('upload/expired');
    throw new Transient();
  }

  private async send(ws: Workspace, skill: ManagedSkill) {
    const upload = ws.upload!;
    // Before and after: still the same authorized skill on this host. Otherwise wait without dropping the snapshot.
    const same = () => this.options.active().some(item => item.delivery.skillId === upload.skillId && item.manifest.slug === ws.slug);
    if (!same() || skill.delivery.skillId !== upload.skillId) return;
    let bytes: Buffer;
    try {
      bytes = await readFile(this.path('outbox', `${upload.id}.bundle`));
      if (bytes.length !== upload.bytes || createSha(bytes) !== upload.bundleDigest) throw new Error();
    } catch {
      await this.discard(ws);
      Object.assign(ws, { status: 'dirty', reason: undefined });
      return;
    }
    try {
      if (!upload.uploadId) {
        const begun = await this.call('begin', { operationId: upload.begin.operationId, expectedRevision: 0, skillId: upload.skillId,
          totalBytes: upload.bytes, bundleDigest: upload.bundleDigest });
        if (!isSkillResourceId(begun.uploadId, 'upload') || typeof begun.revision !== 'number') throw new Transient();
        Object.assign(upload, { uploadId: begun.uploadId, revision: begun.revision });
        await this.save();
      }
      while (upload.next < upload.bytes) {
        const index = Math.floor(upload.next / SKILL_MAX_CHUNK_BYTES);
        upload.chunks[index] ??= ops();
        const part = bytes.subarray(upload.next, upload.next + SKILL_MAX_CHUNK_BYTES);
        await this.save();
        const result = await this.call('upload', { operationId: upload.chunks[index]!.operationId, uploadId: upload.uploadId!,
          offset: upload.next, chunk: part.toString('base64url'), chunkDigest: createSha(part) });
        if (result.nextOffset !== upload.next + part.length) throw new Transient();
        upload.next += part.length;
        await this.save();
      }
      if (!same()) return;
      const facts = verifySkillBundle(bytes);
      const result = await this.call('candidate', { operationId: upload.candidate.operationId, uploadId: upload.uploadId!,
        expectedRevision: upload.revision!, manifest: facts.manifest, manifestDigest: facts.manifestDigest, baseReleaseId: upload.base });
      const state = result.state;
      if ((state !== 'pending' && state !== 'conflict' && state !== 'published') || !isSkillResourceId(result.candidateId, 'candidate')) throw new Transient();
      ws.uploaded = { tree: upload.tree, candidateId: result.candidateId, state, base: upload.base };
      ws.retries = undefined;
      await this.discard(ws);
      Object.assign(ws, { status: state, reason: state === 'conflict' ? 'remote-changed' : undefined });
      this.options.log('info', `managed skill edit uploaded as ${state} candidate`);
    } catch (error) {
      if (error instanceof Transient) {
        Object.assign(ws, { status: 'unknown', reason: 'pending-confirmation' });
        return;
      }
      if (!(error instanceof Definitive)) throw error;
      // A definitive refusal: keep local edits, drop the snapshot, and only retry after the content changes again.
      ws.uploaded = undefined;
      const reason = error.code === 'permission/denied' ? 'permission' : error.code === 'request/too-large' ? 'too-large'
        : error.code === 'upload/expired' ? 'expired' : error.code === 'revision/conflict' ? 'conflict' : 'rejected';
      await this.discard(ws);
      const retry = ws.retries?.tree === upload.tree ? ws.retries.count : 0;
      if (reason === 'expired' || (reason === 'conflict' && retry < 2)) {
        // The upload or its edit revision went stale. A fresh upload of the same snapshot is safe and bounded.
        Object.assign(ws, { status: 'dirty', reason: undefined, observed: undefined, retries: { tree: upload.tree, count: retry + 1 } });
      } else {
        const status = reason === 'too-large' ? 'invalid' as const : 'denied' as const;
        Object.assign(ws, { status, reason, refused: { tree: upload.tree, status, reason } });
      }
    }
  }
}
