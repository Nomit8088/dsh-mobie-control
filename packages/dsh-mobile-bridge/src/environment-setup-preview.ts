/**
 * P8 read-only setup preview. Observes the host with lstat/stat/realpath/opendir/statfs and O_RDONLY reads only:
 * no file is created, changed or removed and no process is started. Paths and remotes stay in `SetupLocalFacts`;
 * the preview carries named facts plus a runId-salted digest of everything observed.
 */
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { access, lstat, open, opendir, realpath, statfs } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  SETUP_RISKS, SETUP_STEP_IDS, SETUP_TOOLS_DIR, SETUP_VENV_DIR, buildSetupRecipe, environmentDigest, platformCanonicalJson,
  setupPreviewDigest, setupRecipeDigest,
  type EnvironmentSetupDelivery, type SetupManualItem, type SetupPreview, type SetupPreviewStep, type SetupReason,
  type SetupRecipePlan, type SetupRiskCode, type SetupStepId, type SetupToolName,
} from '@dsh-mobile/protocol';
import { environmentRepoKey, environmentRootIdentity } from './environment-probe.ts';
import type { SetupHostContext, SetupLocalMapping, SetupOccupancyResource, SetupPinnedFile } from './environment-setup-host.ts';
// The executor's allowlist is the only one: a remote the toolbox would refuse must never reach approval.
import { setupRemoteAllowed } from './environment-setup-toolbox.ts';

export type SetupTargetState = 'absent' | 'empty' | 'existing-repo' | 'non-empty' | 'indirect';
export interface SetupToolFact {
  /** Resolved host executable, or the owner-staged artifact the executor copies to `<toolsPath>/<name>-<version>/`. */
  path: string; source: 'host' | 'staged'; version: string; sha256: string;
}
/** Host-local facts for the executor. Never reported. Paths are '' when the mapping lacks the root (the preview is then blocked). */
export interface SetupLocalFacts {
  rootPath: string; rootIdentity: string; targetPath: string; venvPath: string; toolsPath: string;
  targetState: SetupTargetState;
  targetIdentity?: { dev: string; ino: string; birthtimeNs: string };
  toolsDirExists: boolean;
  tools: Partial<Record<SetupToolName, SetupToolFact>>;
  interpreter?: { path: string; version: string; arch: string; sha256: string };
  remote?: string;
  previewDigest: string;
}

const TOOL_LIMIT = 256 * 1024 * 1024, CONFIG_LIMIT = 64 * 1024;
const TOOL_NAMES: readonly SetupToolName[] = ['git', 'uv', 'poetry', 'task'];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 4096 && !/[\x00-\x1f\x7f$`]|%[^%]+%/.test(s);
const local = (s: unknown): s is string => text(s) && isAbsolute(s) && !/^[/\\]{2}/.test(s) && !s.split(/[/\\]/).some(p => p === '..' || p === '.');
const digest = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const version = (s: unknown): s is string => typeof s === 'string' && /^\d{1,4}(?:\.\d{1,4}){0,4}$/.test(s);
const ref = (s: string) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s);
const normalArch = (a: string) => a === 'x86_64' || a === 'amd64' ? 'x64' : a === 'aarch64' ? 'arm64' : a;
const own = <T>(map: Partial<Record<string, T>>, key: string): T | undefined => Object.hasOwn(map, key) ? map[key] : undefined;
const code = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code;
const inside = (root: string, path: string) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };
const prefixed = (family: string, actual: string) => actual === family || actual.startsWith(family + '.');

function remoteKey(remote: unknown) {
  try { return typeof remote === 'string' && setupRemoteAllowed(remote) ? environmentRepoKey(remote) : undefined; } catch { return undefined; }
}

function pinned(v: unknown): SetupPinnedFile | null {
  return object(v) && local(v.path) && digest(v.sha256) && version(v.version) ? { path: v.path, sha256: v.sha256, version: v.version } : null;
}
/** Roots as in P2 plus the `setup` section. Unknown keys are ignored; nothing is expanded or resolved. */
export function parseSetupMapping(value: unknown): SetupLocalMapping | null {
  if (!object(value) || !object(value.roots) || !object(value.setup)) return null;
  const { setup } = value;
  const roots: SetupLocalMapping['roots'] = Object.create(null);
  for (const [name, root] of Object.entries(value.roots)) {
    if (!ref(name) || !object(root) || !local(root.path) || !digest(root.identity)) return null;
    roots[name] = { path: root.path, identity: root.identity };
  }
  if (!Object.keys(roots).length) return null;
  const repositories: SetupLocalMapping['repositories'] = Object.create(null);
  if (setup.repositories !== undefined) {
    if (!object(setup.repositories)) return null;
    for (const [key, repo] of Object.entries(setup.repositories)) {
      // The key is the identity Gateway knows; another remote under it is a source change. A remote the toolbox
      // refuses rejects the whole mapping, like any other invalid pin, so it can never be previewed as approvable.
      if (!digest(key) || !object(repo) || remoteKey(repo.remote) !== key) return null;
      const hint = repo.sizeHintBytes;
      if (hint !== undefined && !(Number.isSafeInteger(hint) && (hint as number) > 0)) return null;
      repositories[key] = { remote: repo.remote as string, ...(hint !== undefined ? { sizeHintBytes: hint as number } : {}) };
    }
  }
  const interpreters: SetupLocalMapping['interpreters'] = [];
  if (setup.interpreters !== undefined) {
    if (!Array.isArray(setup.interpreters) || setup.interpreters.length > 32) return null;
    for (const item of setup.interpreters) {
      const file = pinned(item), arch = object(item) && typeof item.arch === 'string' ? normalArch(item.arch) : '';
      if (!file || (arch !== 'arm64' && arch !== 'x64')) return null;
      interpreters.push({ ...file, arch });
    }
  }
  const tools: SetupLocalMapping['tools'] = Object.create(null);
  if (setup.tools !== undefined) {
    if (!object(setup.tools)) return null;
    for (const name of TOOL_NAMES) {
      if (!Object.hasOwn(setup.tools, name)) continue;
      const spec = setup.tools[name], fixed = pinned(spec), stage = object(spec) && Object.hasOwn(spec, 'stage') ? pinned(spec.stage) : null;
      if (fixed && !(object(spec) && Object.hasOwn(spec, 'stage'))) tools[name] = fixed;
      else if (stage && object(spec) && !Object.hasOwn(spec, 'path')) tools[name] = { stage };
      else return null;
    }
  }
  return { roots, repositories, interpreters, tools };
}

/**
 * Opaque occupancy keys for the applicable resources. The executor acquires the same claim.
 * Paths are folded to lower case on every platform: APFS and NTFS volumes are usually case-insensitive,
 * so `Projects/Demo` and `projects/demo` must collide. On a case-sensitive volume this only over-serializes.
 */
export function setupOccupancyResources(recipe: SetupRecipePlan, rootIdentity: string, rootPath?: string): SetupOccupancyResource[] {
  const modes = new Map<string, 'read' | 'write'>();
  const tasks = new Map<string, SetupOccupancyResource['task']>();
  for (const step of recipe.steps) if (step.applicable) for (const r of step.resources) {
    const key = environmentDigest([rootIdentity, r.path.toLowerCase()]);
    if (modes.get(key) !== 'write') modes.set(key, r.access === 'read' ? 'read' : 'write');
    // Only the already verified root directory is a valid P5 directory identity before the run exists.
    if (rootPath && r.path === '' && !tasks.has(key)) tasks.set(key, { kind: 'directory', path: rootPath });
  }
  return [...modes].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, mode]) => ({
    key, mode, ...(tasks.has(key) ? { task: tasks.get(key) } : {}),
  }));
}

export async function statfsFreeBytes(path: string): Promise<bigint | undefined> {
  try { const s = await statfs(path, { bigint: true }); return s.bavail * s.bsize; } catch { return undefined; }
}

type Opened = { sha256: string; dev: string; ino: string; size: number };
/** Regular file only, opened without following links, re-checked against lstat, bounded. */
async function readPinned(path: string, limit: number, keep = false): Promise<Opened & { bytes?: Buffer } | null> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return null; }
  try {
    const info = await handle.stat({ bigint: true }), link = await lstat(path, { bigint: true });
    if (!info.isFile() || !link.isFile() || info.dev !== link.dev || info.ino !== link.ino || info.size > BigInt(limit)) return null;
    const hash = createHash('sha256'), chunks: Buffer[] = [], buffer = Buffer.alloc(Math.min(limit, 1 << 20) + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > limit) return null;
      hash.update(buffer.subarray(0, bytesRead));
      if (keep) chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    if (BigInt(total) !== info.size) return null;
    return { sha256: hash.digest('hex'), dev: String(info.dev), ino: String(info.ino), size: total, ...(keep ? { bytes: Buffer.concat(chunks) } : {}) };
  } catch { return null; } finally { await handle.close().catch(() => {}); }
}
async function verifyPin(pin: SetupPinnedFile, forbidden: string[], missing: SetupReason):
  Promise<{ path: string; file: Opened } | { reason: SetupReason }> {
  if (!local(pin.path)) return { reason: 'path-denied' };
  let path: string;
  try { path = await realpath(pin.path); } catch { return { reason: missing }; }
  // A repository or setup root must never be able to supply a trusted executable.
  if (forbidden.some(dir => inside(dir, path))) return { reason: 'path-denied' };
  const file = await readPinned(path, TOOL_LIMIT);
  if (!file) return { reason: missing };
  return file.sha256 === pin.sha256 ? { path, file } : { reason: 'digest-mismatch' };
}

type Walk = { state: 'absent' | 'indirect' | 'directory' | 'other'; info?: BigIntStats };
/** Segment by segment below a verified root: no symbolic link, junction or other device on the way. */
async function walk(root: string, parts: string[]): Promise<Walk> {
  let info = await lstat(root, { bigint: true }), cursor = root;
  const device = info.dev;
  for (const [n, part] of parts.entries()) {
    cursor = join(cursor, part);
    try { info = await lstat(cursor, { bigint: true }); } catch (e) {
      if (code(e) === 'ENOENT') return { state: 'absent' };
      if (code(e) === 'ENOTDIR') return { state: 'other' };
      throw e;
    }
    if (info.isSymbolicLink() || info.dev !== device) return { state: 'indirect' };
    if (n < parts.length - 1 && !info.isDirectory()) return { state: 'other' };
  }
  return { state: info.isDirectory() ? 'directory' : 'other', info };
}
async function exists(path: string) {
  try { await lstat(path); return true; } catch (e) { if (code(e) === 'ENOENT') return false; throw e; }
}
async function empty(path: string) {
  const dir = await opendir(path);
  try { return await dir.read() === null; } finally { await dir.close().catch(() => {}); }
}

const unsafeSection = /^(?:include|includeif|filter|url|credential|http|https)$/;
const unsafeKey = /^(?:core\.(?:worktree|fsmonitor|hookspath|attributesfile|sshcommand|gitproxy|askpass|pager|editor)|extensions\..*|remote\..*\.(?:promisor|uploadpack|receivepack|vcs|proxy))$/;
/**
 * Bounded subset of the Git config syntax. Anything outside it, any key that could run code or redirect
 * fetches, and an ambiguous origin are `unsafe`: the preview never adopts such a checkout.
 */
export function gitConfigOrigin(source: string): { origin?: string } | 'unsafe' {
  let section = '', origin: string | undefined, seen = 0;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.endsWith('\\')) return 'unsafe';
    const header = /^\[([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]\s*(?:[#;].*)?$/.exec(line);
    if (header) {
      const name = header[1]!.toLowerCase();
      if (unsafeSection.test(name.split('.')[0]!)) return 'unsafe';
      section = header[2] === undefined ? name : `${name}.${header[2]}`;
      continue;
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (!entry || !section) return 'unsafe';
    const key = `${section}.${entry[1]!.toLowerCase()}`;
    if (unsafeKey.test(key.toLowerCase())) return 'unsafe';
    if (key === 'remote.origin.url') {
      let value = (entry[2] ?? '').replace(/\s+[#;].*$/, '').trim();
      if (/^"[^"\\]*"$/.test(value)) value = value.slice(1, -1);
      else if (/["\\]/.test(value)) return 'unsafe';
      origin = value; seen++;
    }
  }
  return seen > 1 ? 'unsafe' : origin === undefined ? {} : { origin };
}

const commit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
async function smallText(base: string, parts: string[], limit: number) {
  const where = await walk(base, parts);
  if (where.state !== 'other' || !where.info?.isFile()) return undefined;
  return (await readPinned(join(base, ...parts), limit, true))?.bytes?.toString('utf8');
}
/** A checkout counts as a clone only when HEAD names a commit, directly, by loose ref or by packed ref. */
async function gitHead(gitDir: string): Promise<string | undefined> {
  const head = (await smallText(gitDir, ['HEAD'], 4096))?.trim();
  if (!head) return;
  if (commit.test(head)) return head;
  const ref = /^ref: (refs\/heads\/[A-Za-z0-9][\w./-]{0,200})$/.exec(head)?.[1];
  if (!ref || ref.split('/').some(p => p === '..' || p === '.' || !p)) return;
  const loose = (await smallText(gitDir, ref.split('/'), 4096))?.trim();
  if (loose && commit.test(loose)) return `${ref} ${loose}`;
  const packed = await smallText(gitDir, ['packed-refs'], 1024 * 1024);
  const line = packed?.split(/\r?\n/).find(l => /^[0-9a-f]{40,64} /.test(l) && l.slice(l.indexOf(' ') + 1) === ref);
  return line ? `${ref} ${line.slice(0, line.indexOf(' '))}` : undefined;
}

type TargetFacts = { state: SetupTargetState; blocked?: 'target-indirect' | 'target-not-empty' | 'source-changed'; info?: BigIntStats; originKey?: string; git?: string; head?: string };
async function inspectTarget(rootPath: string, parts: string[], repoKey: string): Promise<TargetFacts> {
  const target = await walk(rootPath, parts);
  if (target.state === 'absent') return { state: 'absent' };
  if (target.state === 'indirect') return { state: 'indirect', blocked: 'target-indirect' };
  if (target.state === 'other') return { state: 'non-empty', blocked: 'target-not-empty', ...(target.info ? { info: target.info } : {}) };
  const path = join(rootPath, ...parts), info = target.info!;
  if (await empty(path)) return { state: 'empty', info };
  const gitDir = await walk(path, ['.git']);
  if (gitDir.state !== 'directory') return { state: 'non-empty', blocked: 'target-not-empty', info, git: gitDir.state };
  const config = await walk(join(path, '.git'), ['config']);
  const file = config.state === 'other' && config.info?.isFile() ? await readPinned(join(path, '.git', 'config'), CONFIG_LIMIT, true) : null;
  const parsed = file?.bytes ? gitConfigOrigin(file.bytes.toString('utf8')) : 'unsafe';
  if (parsed === 'unsafe' || !parsed.origin) return { state: 'non-empty', blocked: 'target-not-empty', info, git: parsed === 'unsafe' ? 'unsafe' : 'no-origin' };
  let key: string | undefined;
  try { key = environmentRepoKey(parsed.origin); } catch { /* Not a remote identity. */ }
  if (!key) return { state: 'non-empty', blocked: 'target-not-empty', info, git: 'bad-origin' };
  if (key !== repoKey) return { state: 'non-empty', blocked: 'source-changed', info, originKey: key };
  const head = await gitHead(join(path, '.git'));
  return head ? { state: 'existing-repo', info, originKey: key, head } : { state: 'non-empty', blocked: 'target-not-empty', info, originKey: key, git: 'no-head' };
}

const stat3 = (info?: BigIntStats) => info ? { dev: String(info.dev), ino: String(info.ino), birthtimeNs: String(info.birthtimeNs) } : undefined;

export async function previewSetup(delivery: EnvironmentSetupDelivery, ctx: SetupHostContext): Promise<{ preview: SetupPreview; local: SetupLocalFacts }> {
  const runId = delivery?.runId, recipeDigest = delivery?.recipeDigest;
  if (typeof runId !== 'string' || !/^es_[a-f0-9]{32}$/.test(runId) || !digest(recipeDigest)) throw new TypeError('Invalid environment setup delivery');
  const observedAt = (ctx.now ?? Date.now)();
  const executor = ctx.executor === 'enabled' ? 'enabled' : 'disabled';
  const steps = new Map<SetupStepId, SetupPreviewStep>();
  const risks = new Set<SetupRiskCode>();
  const facts: unknown[] = [];
  const put = (stepId: SetupStepId, status: SetupPreviewStep['status'], extra: Omit<Partial<SetupPreviewStep>, 'stepId' | 'status'> = {}) => {
    const step: SetupPreviewStep = { stepId, status };
    if (extra.reason) step.reason = extra.reason;
    if (extra.manual?.length) step.manual = [...new Set(extra.manual)].sort();
    if (extra.source) step.source = extra.source;
    if (extra.version) step.version = extra.version;
    steps.set(stepId, step);
  };
  const block = (stepId: SetupStepId, reason: SetupReason, risk?: SetupRiskCode) => { put(stepId, 'blocked', { reason }); if (risk) risks.add(risk); };
  const local: SetupLocalFacts = { rootPath: '', rootIdentity: '', targetPath: '', venvPath: '', toolsPath: '', targetState: 'absent', toolsDirExists: false, tools: {}, previewDigest: '' };
  let disk: SetupPreview['disk'] = 'unknown';
  const finish = () => {
    const preview: SetupPreview = {
      runId, recipeDigest, observedAt, executor, disk,
      steps: SETUP_STEP_IDS.map(id => steps.get(id) ?? { stepId: id, status: 'unknown', reason: 'not-observed' }),
      risks: [...risks].filter(r => Object.hasOwn(SETUP_RISKS, r)).sort(),
      factsDigest: environmentDigest([runId, facts]),
    };
    local.previewDigest = setupPreviewDigest(preview);
    return { preview, local };
  };

  // Defensive: the caller verified the signature, but only a catalog plan we derive ourselves is previewed.
  let recipe: SetupRecipePlan | null = null;
  try {
    const derived = buildSetupRecipe(delivery.config, delivery.request);
    if (derived && platformCanonicalJson(derived) === platformCanonicalJson(delivery.recipe) && environmentDigest(delivery.config) === delivery.configDigest
      && setupRecipeDigest({ request: delivery.request, recipe: derived, configDigest: delivery.configDigest, environmentRevision: delivery.config.environmentRevision }) === recipeDigest) recipe = derived;
  } catch { /* Fall through to a fully blocked preview. */ }
  if (!recipe) {
    for (const id of SETUP_STEP_IDS) block(id, 'environment-mismatch', 'environment-mismatch');
    facts.push('recipe-mismatch');
    return finish();
  }
  for (const r of recipe.risks) risks.add(r);
  const plan = recipe;
  const stepOf = (id: SetupStepId) => plan.steps.find(s => s.stepId === id)!;
  for (const s of plan.steps) if (!s.applicable) put(s.stepId, 'not-applicable', { reason: s.notApplicable ?? 'not-required' });
  const mapping = ctx.mapping, platform = ctx.platform ?? process.platform, arch = normalArch(ctx.arch ?? process.arch);
  const root = own(mapping.roots, plan.target.rootRef);
  const parts = plan.target.relativePath.split('/');
  if (root) {
    local.rootPath = root.path; local.rootIdentity = root.identity;
    local.targetPath = join(root.path, ...parts); local.venvPath = join(local.targetPath, SETUP_VENV_DIR);
    local.toolsPath = join(root.path, ...SETUP_TOOLS_DIR.split('/'));
  }
  facts.push(['host', platform, arch, root ? [root.path, root.identity] : null]);

  // precheck
  const hostRoot = delivery.config.host.roots.find(r => r.ref === plan.target.rootRef);
  let reason: SetupReason | undefined;
  if (platform !== plan.platform) block('precheck', 'platform-mismatch', 'environment-mismatch');
  else if (arch !== plan.arch) block('precheck', 'arch-mismatch', 'environment-mismatch');
  else if (!root) block('precheck', 'mapping-missing');
  else if (!hostRoot || (hostRoot.path !== undefined && hostRoot.path !== root.path)) block('precheck', 'path-denied', 'environment-mismatch');
  else {
    try { if (await environmentRootIdentity(root.path) !== root.identity) reason = 'volume-changed'; }
    catch (e) { reason = code(e) === 'ENOENT' ? 'volume-missing' : 'volume-changed'; }
    if (reason) block('precheck', reason, reason === 'volume-changed' ? 'volume-changed' : undefined);
  }
  if (steps.has('precheck') || !root) return finish();

  const rosettaNeeded = plan.runtime === 'native-rosetta' && stepOf('runtime').applicable;
  const rosetta = rosettaNeeded ? !!ctx.rosetta && await ctx.rosetta().catch(() => false) === true : null;
  let occupancy: 'free' | 'busy' | 'unknown' = 'unknown';
  try { occupancy = (await ctx.occupancy.peek?.(setupOccupancyResources(plan, root.identity, root.path), { runId: delivery.runId })) ?? 'unknown'; } catch { /* unknown */ }
  if (occupancy !== 'free' && occupancy !== 'busy') occupancy = 'unknown';
  facts.push(['precheck', rosetta, occupancy]);
  if (rosetta === false) block('precheck', 'environment-mismatch', 'environment-mismatch');
  else if (occupancy === 'busy') block('precheck', 'resource-busy', 'resource-busy');
  else if (occupancy === 'unknown') block('precheck', 'occupancy-unknown', 'occupancy-unknown');
  else put('precheck', 'present');
  if (occupancy === 'busy') risks.add('resource-busy');
  if (occupancy === 'unknown') risks.add('occupancy-unknown');

  const forbidden = await Promise.all(Object.values(mapping.roots).map(r => realpath(r.path).catch(() => r.path)));
  const observe = async (id: SetupStepId, run: () => Promise<void>) => {
    try { await run(); } catch { put(id, 'unknown', { reason: 'not-observed' }); facts.push([id, 'unobserved']); }
  };

  // tools
  await observe('tools', async () => {
    const dir = await walk(root.path, SETUP_TOOLS_DIR.split('/'));
    local.toolsDirExists = dir.state === 'directory';
    const seen: unknown[] = [];
    facts.push(['tools', dir.state, stat3(dir.info) ?? null, seen]);
    if (dir.state === 'indirect' || dir.state === 'other') return block('tools', 'target-indirect', 'target-indirect');
    let blocked: SetupReason | undefined, missing = false, staged = false;
    for (const name of plan.tools) {
      const spec = own(mapping.tools, name);
      if (!spec) { missing = true; seen.push([name, null]); continue; }
      if ('stage' in spec) {
        const checked = await verifyPin(spec.stage, [local.targetPath], 'tool-missing');
        if ('reason' in checked) { blocked ??= checked.reason; seen.push([name, 'stage', checked.reason]); continue; }
        // The executor installs into `<toolsPath>/<name>-<version>` and never reuses a directory it did not create.
        if (local.toolsDirExists && await exists(join(local.toolsPath, `${name}-${spec.stage.version}`))) {
          blocked ??= 'existing-environment'; risks.add('existing-environment'); seen.push([name, 'occupied']); continue;
        }
        staged = true;
        local.tools[name] = { path: checked.path, source: 'staged', version: spec.stage.version, sha256: spec.stage.sha256 };
        seen.push([name, 'staged', checked.path, checked.file.dev, checked.file.ino, spec.stage.sha256]);
      } else {
        const checked = await verifyPin(spec, forbidden, 'tool-missing');
        const runnable = 'reason' in checked || platform === 'win32' || await access(checked.path, constants.X_OK).then(() => true, () => false);
        if ('reason' in checked || !runnable) {
          const why = 'reason' in checked ? checked.reason : 'tool-missing';
          blocked ??= why; seen.push([name, 'host', why]); continue;
        }
        local.tools[name] = { path: checked.path, source: 'host', version: spec.version, sha256: spec.sha256 };
        seen.push([name, 'host', checked.path, checked.file.dev, checked.file.ino, spec.sha256]);
      }
    }
    const lead = local.tools[plan.tools.includes(plan.manager) ? plan.manager : 'git']?.version;
    if (blocked) return block('tools', blocked);
    if (missing) return put('tools', 'manual', { reason: 'tool-missing', manual: ['install-tool'] });
    if (staged) risks.add('staged-tool');
    put('tools', staged ? 'absent' : 'present', { source: staged ? 'staged' : 'host', ...(lead ? { version: lead } : {}) });
  });

  // repository
  const repository = own(mapping.repositories, plan.repoKey);
  let target: TargetFacts | undefined;
  await observe('repository', async () => {
    target = await inspectTarget(root.path, parts, plan.repoKey);
    local.targetState = target.state;
    const identity = stat3(target.info); if (identity) local.targetIdentity = identity;
    const key = repository ? remoteKey(repository.remote) : undefined;
    if (repository && key === plan.repoKey) local.remote = repository.remote;
    facts.push(['repository', target.state, target.blocked ?? null, identity ?? null, target.originKey ?? null, target.git ?? null, target.head ?? null, key ?? null, repository?.sizeHintBytes ?? null]);
    if (target.blocked) risks.add(target.blocked);
    if (repository && key !== plan.repoKey) risks.add('source-changed');
    if (target.blocked === 'target-indirect') return block('repository', 'target-indirect');
    if (!repository) return block('repository', 'mapping-missing');
    if (key !== plan.repoKey) return block('repository', 'source-changed');
    if (target.blocked) return block('repository', target.blocked);
    // Every allowed remote (https, ssh) may ask the owner to log in on this host.
    const manual: SetupManualItem[] = ['git-login'];
    if (target.state === 'existing-repo') put('repository', 'present', { reason: 'target-present', source: 'existing', manual });
    else put('repository', 'absent', { source: 'new', manual });
  });

  // runtime
  if (stepOf('runtime').applicable) await observe('runtime', async () => {
    const venv = target?.state === 'existing-repo' || target?.state === 'empty' ? await walk(local.targetPath, [SETUP_VENV_DIR]) : { state: 'absent' as const };
    let chosen: { path: string; pin: SetupLocalMapping['interpreters'][number]; file: Opened } | undefined, failure: SetupReason = 'interpreter-missing';
    for (const pin of mapping.interpreters) {
      if (!prefixed(plan.python.version, pin.version) || normalArch(pin.arch) !== plan.python.arch) continue;
      const checked = await verifyPin(pin, forbidden, 'interpreter-missing');
      if ('reason' in checked) { if (failure === 'interpreter-missing') failure = checked.reason; continue; }
      chosen = { path: checked.path, pin, file: checked.file }; break;
    }
    facts.push(['runtime', venv.state, chosen ? [chosen.path, chosen.file.dev, chosen.file.ino, chosen.pin.sha256, chosen.pin.version] : failure]);
    if (chosen) local.interpreter = { path: chosen.path, version: chosen.pin.version, arch: normalArch(chosen.pin.arch), sha256: chosen.pin.sha256 };
    // Existing environments are never replaced, whatever they contain.
    if (venv.state !== 'absent') return block('runtime', 'existing-environment', 'existing-environment');
    if (!chosen) return block('runtime', failure);
    put('runtime', 'absent', { source: 'host', version: chosen.pin.version });
  });

  // dependencies
  const deps = stepOf('dependencies');
  if (deps.applicable) await observe('dependencies', async () => {
    const lockfile = deps.sources.find(s => s.kind === 'lockfile')!.name;
    if (target?.state === 'absent' || target?.state === 'empty') { facts.push(['dependencies', 'after-clone']); return put('dependencies', 'absent', { manual: deps.manual }); }
    if (target?.state !== 'existing-repo') { facts.push(['dependencies', 'unobserved']); return put('dependencies', 'unknown', { reason: 'not-observed' }); }
    const lock = await walk(local.targetPath, [lockfile]), ok = lock.state === 'other' && !!lock.info?.isFile();
    facts.push(['dependencies', ok, stat3(lock.info) ?? null]);
    if (!ok) return block('dependencies', 'environment-mismatch', 'environment-mismatch');
    put('dependencies', 'absent', { manual: deps.manual });
  });

  // workspace
  await observe('workspace', async () => {
    const registered = ctx.workspaces.pathFor(plan.workspaceId);
    const fold = (p: string) => platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
    const registrable = typeof ctx.workspaces.register === 'function';
    facts.push(['workspace', registered ?? null, registrable]);
    if (registered !== undefined) {
      if (typeof registered === 'string' && fold(registered) === fold(local.targetPath)) return put('workspace', 'present', { source: 'existing' });
      return block('workspace', 'environment-mismatch', 'environment-mismatch');
    }
    if (registrable) return put('workspace', 'absent', { source: 'new' });
    risks.add('manual-registration');
    put('workspace', 'manual', { reason: 'registration-unavailable', manual: ['workspace-registration'] });
  });

  put('selfcheck', 'absent', { manual: stepOf('selfcheck').manual });

  // disk: bounded estimates of pending steps; the owner's size hint covers the repository and its dependencies.
  let need = 0n, unknown = false;
  for (const s of plan.steps) {
    const status = steps.get(s.stepId)?.status;
    if (!s.applicable || status === 'present' || status === 'not-applicable') continue;
    if (s.diskImpact.estimate === 'bounded') need += BigInt(s.diskImpact.bytes ?? 0);
    else if (s.diskImpact.estimate === 'unknown') unknown = true;
  }
  if (unknown && repository?.sizeHintBytes) { need += BigInt(repository.sizeHintBytes); unknown = false; }
  let free: bigint | undefined;
  try { free = ctx.freeBytes ? await ctx.freeBytes(root.path) : await statfsFreeBytes(root.path); } catch { free = undefined; }
  disk = typeof free !== 'bigint' ? 'unknown' : need > free ? 'insufficient' : unknown ? 'unknown' : 'sufficient';
  if (disk === 'insufficient') risks.add('disk-insufficient');
  facts.push(['disk', disk]);
  return finish();
}
