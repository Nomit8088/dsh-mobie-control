import { isBotId } from './bot-contracts.ts';
import { isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from './bot-skills.ts';
import { isBotNodeId, isPlatformAccountId, isPlatformBase64url, platformExact, platformInteger,
  PLATFORM_MAX_HTTP_BODY_BYTES, PLATFORM_ERROR_CODES, type PlatformErrorCode } from './platform.ts';
import type { SkillSigned } from './skill-sign.ts';
import { platformParseData } from './platform-data.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { trustSha256Hex } from './trust-keys.ts';
import { utf8 } from './util.ts';

export const CAP_RESOURCES_V1 = 'resources/v1';
/**
 * Personal library mode. A separate request header that older Gateways ignore. Gateway echoes it only while the mode is on,
 * and only then serves the `library` channel. Older peers keep every existing path and shape.
 */
export const CAP_SKILL_LIBRARY_V1 = 'resources/library/v1';
export const SKILL_LIBRARY_HEADER = 'x-cetus-skill-library';
// 32 KiB becomes 43,691 base64url characters, leaving room for the signed HTTP envelope.
export const SKILL_MAX_CHUNK_BYTES = 32 * 1024;
export function supportsSkillResources(local: unknown, peer: unknown): boolean {
  return [local, peer].every(caps => Array.isArray(caps) && caps.includes(CAP_RESOURCES_V1));
}
export type SkillResourceKind = 'skill' | 'release' | 'candidate' | 'confirmation' | 'delivery' | 'upload' | 'operation' | 'space';
export function isSkillResourceId(value: unknown, kind: SkillResourceKind): value is string {
  return typeof value === 'string' && value.startsWith(`${kind}_`) && /^[0-9a-f]{32}$/.test(value.slice(kind.length + 1));
}
export function isSkillDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
export function skillCanonicalDigest(value: unknown): string {
  return trustSha256Hex(utf8(platformCanonicalJson(value)));
}
export type SkillOwnerKind = 'builtin' | 'shared' | 'personal';
export type SkillRole = 'use' | 'suggest' | 'maintain';
export type SkillPublishMode = 'confirm' | 'auto';
export interface SkillGrant { subjectId: string; role: SkillRole; allowFork: boolean }
export type SkillTarget = { targetKind: 'host'; targetId: string; accountId: string }
  | { targetKind: 'node'; targetId: string; accountId: string; botId: string; spaceId: string };
interface SkillMetadata { slug: string; name: string; description: string }
export interface SkillNew extends SkillMetadata { ownerKind: SkillOwnerKind; ownerId: string; targets: SkillTarget[] }
export interface SkillFile { path: string; bytes: number; digest: string }
export interface SkillManifest extends SkillMetadata {
  schema: 1; version: string; executors: ('bot' | 'dsh')[]; requiredConnectors: string[]; requiresSkills: string[];
  resources: string[]; platforms: ('windows' | 'darwin' | 'linux')[]; modelInvocable: boolean; files: SkillFile[];
}

type Check = (v: unknown) => boolean;
const oneOf = (...items: string[]): Check => v => typeof v === 'string' && items.includes(v);
const id = (kind: SkillResourceKind): Check => v => isSkillResourceId(v, kind);
const bool: Check = v => typeof v === 'boolean';
const positive: Check = v => platformInteger(v) && Number(v) > 0;
const hostId: Check = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const targetId: Check = v => hostId(v) || isBotNodeId(v);
const ownerKind = oneOf('builtin', 'shared', 'personal');
/** Skill manifest descriptions follow DSH, which has no Bot display limit. Bot frames show at most 320 characters. */
export const SKILL_MAX_DESCRIPTION = 1024;
export function isSkillDescription(v: unknown): v is string {
  return typeof v === 'string' && [...v].length <= SKILL_MAX_DESCRIPTION && !/[\p{Cc}\p{Cs}]/u.test(v);
}
const metadata = { slug: isBotSkillSlug, name: isBotSkillName, description: isSkillDescription };
const skillId = id('skill'), releaseId = id('release'), candidateId = id('candidate'), deliveryId = id('delivery');
const uploadId = id('upload'), confirmationId = id('confirmation'), operationId = id('operation');
const versionId: Check = v => releaseId(v) || candidateId(v);
export function isSkillResourceName(v: unknown): v is string {
  return typeof v === 'string' && /^[a-zA-Z][\w-]*(\.[a-zA-Z][\w-]*)*$/.test(v);
}
const unique = (check: Check, key: (item: unknown) => unknown = x => x, min = 0): Check => v =>
  Array.isArray(v) && v.length >= min && v.every(item => check(item)) && new Set(v.map(key)).size === v.length;

export function isSkillGrant(v: unknown): v is SkillGrant {
  return platformExact(v, { subjectId: isPlatformAccountId, role: oneOf('use', 'suggest', 'maintain'), allowFork: bool });
}
export function isSkillTarget(v: unknown): v is SkillTarget {
  return platformExact(v, { targetKind: oneOf('host'), targetId: hostId, accountId: isPlatformAccountId })
    || platformExact(v, { targetKind: oneOf('node'), targetId: isBotNodeId, accountId: isPlatformAccountId, botId: isBotId, spaceId: id('space') });
}
const targets = unique(isSkillTarget, platformCanonicalJson);
export function isSkillNew(v: unknown): v is SkillNew {
  return platformParseData(v, value => {
    const s = value as SkillNew;
    return platformExact(value, { ...metadata, ownerKind, ownerId: x => s.ownerKind === 'builtin' ? x === 'platform' : isPlatformAccountId(x), targets });
  }) !== null;
}
export function isSkillVersion(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9._+-]{1,32}$/.test(v);
}
/** Top-level files and directories a skill bundle may carry. Shared by the manifest check and the packer. */
export const SKILL_ROOT_FILES = ['SKILL.md', 'manifest.yaml', 'README.md'] as const;
export const SKILL_DIRECTORIES = ['references', 'templates', 'scripts', 'agents', 'assets'] as const;
function filePath(v: unknown): v is string {
  if ((SKILL_ROOT_FILES as readonly unknown[]).includes(v)) return true;
  if (typeof v !== 'string' || v.normalize('NFC') !== v || !(SKILL_DIRECTORIES as readonly string[]).includes(v.split('/')[0]!) || !v.includes('/')) return false;
  return v.split('/').every(part => part && part.trim() === part && !part.startsWith('.') && !part.endsWith('.')
    && !/[\p{Cc}\p{Cs}<>:"\\|?*]/u.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
}
function files(v: unknown): boolean {
  if (!Array.isArray(v)) return false;
  const paths = new Set<string>();
  let previous = '';
  for (const entry of v) {
    if (!platformExact(entry, { path: filePath, bytes: platformInteger, digest: isSkillDigest }) || entry.path <= previous) return false;
    const folded = entry.path.toLowerCase();
    if (paths.has(folded)) return false;
    paths.add(folded);
    previous = entry.path;
  }
  for (const path of paths) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) if (paths.has(path.slice(0, i))) return false;
  }
  return paths.has('skill.md') && paths.has('manifest.yaml');
}
const manifestFields: Record<string, Check> = { ...metadata, schema: x => x === 1, version: isSkillVersion,
    executors: unique(oneOf('bot', 'dsh'), undefined, 1), requiredConnectors: isBotSkillRequiredConnectors,
    requiresSkills: unique(skillId), resources: unique(isSkillResourceName),
    platforms: unique(oneOf('windows', 'darwin', 'linux'), undefined, 1), modelInvocable: bool };
export function isSkillManifest(v: unknown): v is SkillManifest {
  return platformParseData(v, value => platformExact(value, { ...manifestFields, files })) !== null;
}

export interface SkillDependencyContext {
  executor: SkillManifest['executors'][number]; platform: SkillManifest['platforms'][number]; invocation: 'user' | 'model';
}
/** Input is the current authorized selection for one target. A slug never substitutes for a missing ID. */
export function resolveSkillDependencies(root: string, entries: readonly { skillId: string; manifest: SkillManifest }[], ctx: SkillDependencyContext) {
  const selected = new Map<string, SkillManifest>();
  for (const entry of entries) {
    if (!skillId(entry.skillId) || selected.has(entry.skillId)) return null;
    selected.set(entry.skillId, entry.manifest);
  }
  const visiting = new Set<string>(), done = new Set<string>(), slugs = new Set<string>();
  const connectors = new Set<string>(), resources = new Set<string>();
  const stack = [{ key: root, finish: false }];
  while (stack.length) {
    const { key, finish } = stack.pop()!;
    if (done.has(key)) continue;
    const manifest = selected.get(key);
    if (!manifest) return null;
    if (finish) {
      visiting.delete(key);
      done.add(key);
      for (const connector of manifest.requiredConnectors) connectors.add(connector);
      for (const resource of manifest.resources) resources.add(resource);
      continue;
    }
    if (visiting.has(key) || !isSkillManifest(manifest) || slugs.has(manifest.slug)
      || !manifest.executors.includes(ctx.executor) || !manifest.platforms.includes(ctx.platform)
      || (!manifest.modelInvocable && (ctx.executor !== 'dsh' || ctx.invocation !== 'user' || key !== root))) return null;
    slugs.add(manifest.slug);
    visiting.add(key);
    stack.push({ key, finish: true });
    for (let i = manifest.requiresSkills.length - 1; i >= 0; i--) stack.push({ key: manifest.requiresSkills[i]!, finish: false });
  }
  return { skillIds: [...done], requiredConnectors: [...connectors].sort(), resources: [...resources].sort() };
}

interface Write { operationId: string }
interface Edit extends Write { expectedRevision: number }
interface Configuration { skillId: string; grants: SkillGrant[]; targets: SkillTarget[]; publishMode: SkillPublishMode }
export type SkillRemoval = { skillId: string } & ({ mode: 'local'; targetId: string } | { mode: 'retire' });
type Removal = SkillRemoval;
/** `ignore` skips one upstream release. `adopt` moves the fork baseline, fast-forwarding only an unmodified copy. */
export type SkillTrackDecision = 'ignore' | 'adopt';
export interface SkillTrack { skillId: string; upstreamReleaseId: string; decision: SkillTrackDecision }
/**
 * Personal library mode: executors change the manifest and create a release; `bots` are node targets. For a DSH-only skill
 * a node target only records that this Bot may start it on a computer. It never creates a delivery.
 */
export interface SkillKind { skillId: string; executors: SkillManifest['executors']; bots: Extract<SkillTarget, { targetKind: 'node' }>[] }
type Preview = { action: 'publish' | 'reject'; change: { candidateId: string } }
  | { action: 'configure'; change: Configuration } | { action: 'rollback'; change: { skillId: string; releaseId: string } }
  | { action: 'remove' | 'restore'; change: Removal } | { action: 'track'; change: SkillTrack } | { action: 'kind'; change: SkillKind };
export type SkillReport = Write & { deliveryId: string; desiredRevision: number } & (
  { state: 'applied'; releaseId: string; observedDigest: string } | { state: 'removed' }
  | { state: 'failed'; error: string; releaseId?: string } | { state: 'deferred' | 'unknown'; releaseId?: string });
export interface SkillRequestMap {
  list: { ownerKind?: SkillOwnerKind; cursor?: string; limit?: number };
  diff: { skillId: string; fromId: string; toId: string };
  begin: Edit & { totalBytes: number; bundleDigest: string } & ({ skillId: string } | { newSkill: SkillNew });
  upload: Write & { uploadId: string; offset: number; chunk: string; chunkDigest: string };
  candidate: Edit & { baseReleaseId?: string; uploadId: string; manifest: SkillManifest; manifestDigest: string };
  preview: Edit & Preview;
  review: Edit & { candidateId: string; action: 'publish' | 'reject'; changeDigest: string; confirmationId?: string };
  configure: Edit & Configuration & { changeDigest: string; confirmationId?: string };
  fork: Edit & { skillId: string; releaseId: string };
  rollback: Edit & { skillId: string; releaseId: string; confirmationId: string };
  remove: Edit & Removal & { confirmationId: string };
  /** Clears the active removal record of the same mode and scope. A retired skill cannot be restored locally. */
  restore: Edit & Removal & { confirmationId: string };
  track: Edit & SkillTrack & { confirmationId: string };
  kind: Edit & SkillKind & { changeDigest: string; confirmationId: string };
  /** Node only. Skills this node's Bots may start on a computer, with the owner's computers that installed them. */
  inventory: { targetId: string };
  /** Library channel only. Redacted host skill-library diagnostic heartbeat (no paths, tokens, or file contents). */
  health: SkillLibraryHealthReport;
  /** `inspectDeliveryId` re-authorizes one known delivery, including an applied one, without moving the cursor. */
  plan: { targetId: string; sinceRevision: number; limit?: number; inspectDeliveryId?: string };
  download: { deliveryId: string; releaseId: string; offset: number; length: number };
  report: SkillReport;
  status: { method: SkillWriteMethod; operationId: string };
}
export type SkillMethod = keyof SkillRequestMap;
export type SkillWriteMethod = Exclude<SkillMethod, 'list' | 'diff' | 'plan' | 'download' | 'status' | 'inventory' | 'health'>;
/** `library` is the host identity in personal library mode, on its own path prefix. */
export type SkillChannel = 'host' | 'node' | 'app' | 'admin' | 'library';
const management = ['list', 'diff', 'begin', 'upload', 'candidate', 'preview', 'review', 'configure', 'fork', 'rollback', 'remove', 'restore', 'track', 'status', 'kind'] as const;
const pull = ['plan', 'download', 'report', 'status'] as const;
export const SKILL_CHANNEL_METHODS: Record<SkillChannel, readonly SkillMethod[]> = {
  host: ['begin', 'upload', 'candidate', ...pull], node: [...pull, 'inventory'], app: management, admin: management,
  library: ['list', 'diff', 'preview', 'review', 'rollback', 'remove', 'restore', 'kind', 'status', 'health'],
};
const prefixes = { host: '/api/v1/bridge/resources/skills/', node: '/api/v1/bot-nodes/resources/skills/', app: '/api/v1/app/resources/skills/',
  admin: '/api/v1/admin/resources/skills/', library: '/api/v1/bridge/resources/skills/library/' };
export function skillMethodForPath(channel: SkillChannel, path: string): SkillMethod | null {
  if (!Object.hasOwn(prefixes, channel)) return null;
  return SKILL_CHANNEL_METHODS[channel].find(method => path === `${prefixes[channel]}${method}`) ?? null;
}
/** Library previews: only actions a personal library uses. Grants, targets, forks and upstream tracking stay hidden. */
const libraryActions = ['publish', 'reject', 'rollback', 'remove', 'restore', 'kind'];
const edit = { operationId, expectedRevision: platformInteger };
const track = { skillId, upstreamReleaseId: releaseId, decision: oneOf('ignore', 'adopt') };
const config = { skillId, grants: unique(isSkillGrant, x => (x as SkillGrant).subjectId), targets, publishMode: oneOf('confirm', 'auto') };
const chunk: Check = v => typeof v === 'string' && v.length <= Math.ceil(SKILL_MAX_CHUNK_BYTES * 4 / 3)
  && isPlatformBase64url(v, Math.floor(v.length * 3 / 4));
const cursor: Check = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
function optional(value: object, fields: Record<string, Check>): Record<string, Check> {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => Object.hasOwn(value, key)));
}
function removal(v: unknown, fields: Record<string, Check>): boolean {
  return platformExact(v, { ...fields, skillId, mode: oneOf('local'), targetId }) || platformExact(v, { ...fields, skillId, mode: oneOf('retire') });
}
export function isSkillReport(value: unknown): value is SkillReport {
  const base = { operationId, deliveryId, desiredRevision: positive };
  return platformParseData(value, v => {
    if (!v || typeof v !== 'object') return false;
    const pending = { ...base, ...optional(v, { releaseId }) };
    return platformExact(v, { ...base, state: oneOf('applied'), releaseId, observedDigest: isSkillDigest })
      || platformExact(v, { ...base, state: oneOf('removed') })
      || platformExact(v, { ...pending, state: oneOf('deferred', 'unknown') })
      || platformExact(v, { ...pending, state: oneOf('failed'), error: x => typeof x === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(x) });
  }) !== null;
}
const isWrite = (m: unknown): m is SkillWriteMethod => typeof m === 'string' && Object.hasOwn(checks, m)
  && !['list', 'diff', 'plan', 'download', 'status', 'inventory', 'health'].includes(m);
const nodeTarget: Check = v => isSkillTarget(v) && (v as SkillTarget).targetKind === 'node';
const kind = { skillId, executors: unique(oneOf('bot', 'dsh'), undefined, 1), bots: unique(nodeTarget, platformCanonicalJson) };
/** The library channel only retires globally. Per-target uninstall belongs to the multi-user view. */
const libraryRemoval = (v: unknown, fields: Record<string, Check>, channel: SkillChannel) =>
  channel === 'library' ? platformExact(v, { ...fields, skillId, mode: oneOf('retire') }) : removal(v, fields);
const checks: Record<SkillMethod, (v: Record<string, unknown>, channel: SkillChannel) => boolean> = {
  list: v => platformExact(v, optional(v, { ownerKind, cursor, limit: x => positive(x) && Number(x) <= 50 })),
  diff: v => platformExact(v, { skillId, fromId: versionId, toId: versionId }),
  begin: (v, channel) => {
    const base = { ...edit, totalBytes: positive, bundleDigest: isSkillDigest };
    return platformExact(v, { ...base, skillId }) || (v.expectedRevision === 0 && platformExact(v, { ...base,
      newSkill: x => isSkillNew(x) && (channel !== 'host' || (x.ownerKind === 'personal' && x.targets.length === 1 && x.targets[0]!.targetKind === 'host')) }));
  },
  upload: v => platformExact(v, { operationId, uploadId, offset: platformInteger, chunk, chunkDigest: isSkillDigest }),
  candidate: v => platformExact(v, { ...edit, ...optional(v, { baseReleaseId: releaseId }), uploadId, manifest: isSkillManifest, manifestDigest: isSkillDigest }),
  preview: (v, channel) => platformExact(v, { ...edit, action: x => oneOf('publish', 'reject', 'configure', 'rollback', 'remove', 'restore', 'track', 'kind')(x)
    && (channel !== 'library' || libraryActions.includes(x as string)), change: x => {
    switch (v.action) {
      case 'configure': return platformExact(x, config);
      case 'rollback': return platformExact(x, { skillId, releaseId });
      case 'remove': case 'restore': return libraryRemoval(x, {}, channel);
      case 'track': return platformExact(x, track);
      case 'kind': return platformExact(x, kind);
      default: return platformExact(x, { candidateId });
    }
  } }),
  review: v => platformExact(v, { ...edit, candidateId, action: oneOf('publish', 'reject'), changeDigest: isSkillDigest, ...optional(v, { confirmationId }) }),
  configure: v => platformExact(v, { ...edit, ...config, changeDigest: isSkillDigest, ...optional(v, { confirmationId }) }),
  fork: v => platformExact(v, { ...edit, skillId, releaseId }),
  rollback: v => platformExact(v, { ...edit, skillId, releaseId, confirmationId }),
  remove: (v, channel) => libraryRemoval(v, { ...edit, confirmationId }, channel),
  restore: (v, channel) => libraryRemoval(v, { ...edit, confirmationId }, channel),
  track: v => platformExact(v, { ...edit, ...track, confirmationId }),
  kind: v => platformExact(v, { ...edit, ...kind, changeDigest: isSkillDigest, confirmationId }),
  inventory: v => platformExact(v, { targetId: isBotNodeId }),
  health: isSkillLibraryHealthReport,
  plan: (v, channel) => platformExact(v, { targetId: channel === 'node' ? isBotNodeId : hostId, sinceRevision: platformInteger, ...optional(v, { limit: x => positive(x) && Number(x) <= 20, inspectDeliveryId: deliveryId }) }),
  download: v => platformExact(v, { deliveryId, releaseId, offset: platformInteger, length: x => positive(x) && Number(x) <= SKILL_MAX_CHUNK_BYTES }),
  report: isSkillReport,
  status: (v, channel) => platformExact(v, { method: x => isWrite(x) && SKILL_CHANNEL_METHODS[channel].includes(x), operationId }),
};
/** Channel comes from the verified transport. Gateway must still check ownership, target and current ACL. */
export function parseSkillRequest<M extends SkillMethod>(channel: SkillChannel, method: M, value: unknown): SkillRequestMap[M] | null {
  if (!Object.hasOwn(SKILL_CHANNEL_METHODS, channel) || !SKILL_CHANNEL_METHODS[channel].includes(method)) return null;
  return platformParseData<SkillRequestMap[M]>(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
    && checks[method](v as Record<string, unknown>, channel) && utf8(platformCanonicalJson(v)).length <= PLATFORM_MAX_HTTP_BODY_BYTES);
}
export function isSkillRequest<M extends SkillMethod>(channel: SkillChannel, method: M, value: unknown): value is SkillRequestMap[M] {
  return parseSkillRequest(channel, method, value) !== null;
}

export interface SkillSummary extends SkillMetadata {
  ownerKind: SkillOwnerKind; ownerId: string; skillId: string; revision: number; publishMode: SkillPublishMode;
  role?: SkillRole; candidates?: { candidateId: string; state: 'pending' | 'conflict'; version: string; baseReleaseId?: string }[];
  currentReleaseId?: string; upstreamId?: string; baseReleaseId?: string; currentVersion?: string;
  /** Maintainers only. */
  grants?: SkillGrant[];
  /** Maintainers see every target. Other readers see only their own. */
  targets?: SkillTarget[]; installs?: SkillInstallStatus[];
  /** Deletion revision of an active global retirement. */
  retiredRevision?: number;
  /** Whether the caller may fork the current release now. */
  canFork?: boolean;
  /** Maintainers only: newest published versions, for rollback. */
  releases?: SkillReleaseSummary[];
  /** Forks only. Unavailable means the upstream is no longer visible and nothing else is disclosed. */
  upstream?: SkillUpstream;
  /** Removal records visible to the caller, newest first: their own local uninstalls, and retirement. */
  removals?: SkillRemovalRecord[];
}
export interface SkillReleaseSummary { releaseId: string; version: string; createdAt: number }
export type SkillUpstream = { state: 'current' | 'available' | 'ignored'; releaseId: string; version: string; modified: boolean }
  | { state: 'unavailable'; modified: boolean };
export interface SkillRemovalRecord {
  mode: 'local' | 'retire'; target?: SkillTarget; revision: number; removedAt: number; restoredAt?: number; restoreRevision?: number;
}
export type SkillInstallState = 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed' | 'revoked' | 'conflict';
export interface SkillInstallStatus {
  /** `desiredReleaseId` and `desiredVersion` are absent for a removal. */
  target: SkillTarget; desiredReleaseId?: string; desiredRevision: number; desiredVersion?: string; state: SkillInstallState;
  action?: 'install' | 'rollback' | 'remove';
  appliedReleaseId?: string; appliedVersion?: string; appliedRevision?: number; observedDigest?: string; error?: string;
}
const capped = (check: Check, max: number): Check => v => Array.isArray(v) && v.length <= max && check(v);
const each = (check: Check): Check => v => Array.isArray(v) && v.every(item => check(item));
const errorCode: Check = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const summaryCandidate: Check = v => !!v && typeof v === 'object' && platformExact(v, { ...optional(v, { baseReleaseId: releaseId }),
  candidateId, state: oneOf('pending', 'conflict'), version: isSkillVersion });
const install: Check = v => !!v && typeof v === 'object' && platformExact(v, {
  ...optional(v, { desiredReleaseId: releaseId, desiredVersion: isSkillVersion, action: oneOf('install', 'rollback', 'remove'),
    appliedReleaseId: releaseId, appliedVersion: isSkillVersion, appliedRevision: platformInteger, observedDigest: isSkillDigest, error: errorCode }),
  target: isSkillTarget, desiredRevision: platformInteger,
  state: oneOf('pending', 'deferred', 'applied', 'failed', 'unknown', 'removed', 'revoked', 'conflict'),
});
const releaseSummary: Check = v => platformExact(v, { releaseId, version: isSkillVersion, createdAt: platformInteger });
const upstream: Check = v => platformExact(v, { state: oneOf('current', 'available', 'ignored'), releaseId, version: isSkillVersion, modified: bool })
  || platformExact(v, { state: oneOf('unavailable'), modified: bool });
const removalRecord: Check = v => !!v && typeof v === 'object' && platformExact(v, {
  ...optional(v, { target: isSkillTarget, restoredAt: platformInteger, restoreRevision: platformInteger }),
  mode: oneOf('local', 'retire'), revision: platformInteger, removedAt: platformInteger,
});
const summary: Check = v => !!v && typeof v === 'object' && platformExact(v, {
  ...optional(v, {
    role: oneOf('use', 'suggest', 'maintain'), candidates: capped(unique(summaryCandidate, x => (x as { candidateId: string }).candidateId), 200),
    currentReleaseId: releaseId, upstreamId: skillId, baseReleaseId: releaseId, currentVersion: isSkillVersion,
    grants: capped(config.grants, 500), targets: capped(targets, 500), installs: capped(each(install), 500),
    retiredRevision: platformInteger, canFork: bool, releases: capped(unique(releaseSummary, x => (x as SkillReleaseSummary).releaseId), 50),
    upstream, removals: capped(each(removalRecord), 50),
  }),
  ...metadata, ownerKind, ownerId: x => x === 'platform' || isPlatformAccountId(x),
  skillId, revision: platformInteger, publishMode: oneOf('confirm', 'auto'),
});
export type SkillLibraryConfigState = 'disabled' | 'invalid' | 'valid';
export type SkillLibraryConfigIssue = 'private-root-missing' | 'user-root-not-absolute' | 'root-overlap' | 'platform-plane-missing' | 'control-disabled';
export type SkillLibraryGatewayState = 'unknown' | 'supported' | 'unsupported' | 'offline';
export interface SkillLibraryCounts { managed: number; conflict: number; unmanaged: number; excluded: number }
/** Redacted host personal-library health snapshot: status codes and counts only, never paths, tokens, or contents. */
export interface SkillLibraryHealthReport {
  enabled: boolean;
  configState: SkillLibraryConfigState;
  configIssue?: SkillLibraryConfigIssue;
  platformControlEnabled: boolean;
  takenOver: boolean;
  gateway: SkillLibraryGatewayState;
  revoked: boolean;
  paused?: string;
  toolRegistered: boolean;
  toolIssue?: string;
  approvalHookRegistered: boolean;
  nextAction: string;
  skillsCount?: SkillLibraryCounts;
  reportedAt: number;
}
export interface SkillLibraryHostHealth extends SkillLibraryHealthReport { hostId: string }

const libraryConfigState = oneOf('disabled', 'invalid', 'valid');
const libraryConfigIssue = oneOf('private-root-missing', 'user-root-not-absolute', 'root-overlap', 'platform-plane-missing', 'control-disabled');
const libraryGatewayState = oneOf('unknown', 'supported', 'unsupported', 'offline');
const libraryCode: Check = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const libraryCounts: Check = v => platformExact(v, {
  managed: platformInteger, conflict: platformInteger, unmanaged: platformInteger, excluded: platformInteger,
});
function libraryHealthFields(v: Record<string, unknown>): Record<string, Check> {
  return {
    ...optional(v, { configIssue: libraryConfigIssue, paused: libraryCode, toolIssue: libraryCode, skillsCount: libraryCounts }),
    enabled: bool, configState: libraryConfigState, platformControlEnabled: bool, takenOver: bool,
    gateway: libraryGatewayState, revoked: bool, toolRegistered: bool, approvalHookRegistered: bool,
    nextAction: libraryCode, reportedAt: platformInteger,
  };
}
export function isSkillLibraryHealthReport(value: unknown): value is SkillLibraryHealthReport {
  return platformParseData(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
    && platformExact(v, libraryHealthFields(v as Record<string, unknown>))) !== null;
}
export function isSkillLibraryHostHealth(value: unknown): value is SkillLibraryHostHealth {
  return platformParseData(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
    && platformExact(v, { ...libraryHealthFields(v as Record<string, unknown>), hostId })) !== null;
}

const listResponse: Check = v => !!v && typeof v === 'object' && platformExact(v, {
  ...optional(v, { nextCursor: cursor, library: x => x === true,
    hostsHealth: capped(unique(isSkillLibraryHostHealth, x => (x as SkillLibraryHostHealth).hostId), 64) }),
  items: capped(unique(summary, x => (x as SkillSummary).skillId), 50),
});
export function isSkillSummary(value: unknown): value is SkillSummary {
  return platformParseData(value, summary) !== null;
}
/** One page of `list`: at most 50 exact summaries with distinct skill IDs. */
export function isSkillListResponse(value: unknown): value is SkillResponseMap['list'] {
  return platformParseData(value, listResponse) !== null;
}
export interface SkillDiff {
  files: { path: string; change: 'added' | 'modified' | 'removed' }[];
  scopeChanges: ('grants' | 'targets' | 'dependencies' | 'publishMode' | 'executors' | 'resources' | 'scripts' | 'metadata' | 'connectors' | 'platforms' | 'modelInvocable')[];
  before?: Omit<SkillManifest, 'files'>; after?: Omit<SkillManifest, 'files'>;
  targets?: SkillTarget[];
  configuration?: { previous: Configuration; proposed: Configuration };
  dependencies?: { skillId: string; releaseId: string; revision: number }[];
  /** Conflicts and fork updates: changes from the common base to the other side and to this side. */
  threeWay?: SkillThreeWay;
}
export interface SkillThreeWay {
  baseId?: string; theirsId: string; oursId: string;
  theirs: SkillDiff['files']; ours: SkillDiff['files'];
}
interface Revision { revision: number }
export interface SkillResponseMap {
  /**
   * `library: true` only when personal library mode is on and the request carried the library header.
   * Clients that cannot read response headers (the Android transport) use this instead of the echo.
   * `hostsHealth` carries redacted per-host personal-library diagnostics when available in library mode.
   */
  list: { items: SkillSummary[]; nextCursor?: string; library?: true; hostsHealth?: SkillLibraryHostHealth[] };
  diff: SkillDiff;
  begin: Revision & { uploadId: string; maxChunkBytes: number; expiresAt: number };
  upload: Revision & { nextOffset: number };
  candidate: Revision & { skillId: string; candidateId: string; state: 'pending' | 'conflict' } | Revision & { skillId: string; candidateId: string; state: 'published'; releaseId: string };
  preview: Revision & { changeDigest: string; diff: SkillDiff; confirmationId: string; expiresAt: number };
  review: Revision & ({ state: 'published'; releaseId: string } | { state: 'rejected' | 'conflict' });
  configure: Revision;
  fork: Revision & { skillId: string; baseReleaseId: string };
  rollback: Revision;
  remove: Revision & { state: 'uninstalled' | 'retired' };
  restore: Revision & { state: 'restored' };
  track: Revision & ({ state: 'ignored' } | { state: 'adopted'; releaseId?: string });
  /** `releaseId` is present only when the executors changed and a new release was published. */
  kind: Revision & { releaseId?: string };
  inventory: { items: SkillInventoryItem[] };
  health: { ok: true; reportedAt: number };
  plan: { signedChanges: Exclude<SkillSigned, { purpose: 'skill-release' }>[]; nextRevision: number; resetRequired: boolean; hasMore?: boolean;
    releases?: Extract<SkillSigned, { purpose: 'skill-release' }>[]; inspection?: SkillInspection };
  download: { bytes: string; eof: boolean };
  report: Revision;
  status: SkillStatus;
}
/** A skill the node's Bots may start on one of the owner's computers. Status only: no artifact, no host path, no permit. */
export interface SkillInventoryItem {
  skillId: string; accountId: string; slug: string; name: string; description: string; version: string;
  requiredConnectors: string[]; bots: { botId: string; spaceId: string }[]; hosts: { hostId: string; installed: boolean }[];
}
export const SKILL_MAX_INVENTORY_ITEMS = 200;
const inventoryItem: Check = v => platformExact(v, { ...metadata, skillId, accountId: isPlatformAccountId, version: isSkillVersion,
  requiredConnectors: isBotSkillRequiredConnectors,
  bots: capped(unique(x => platformExact(x, { botId: isBotId, spaceId: id('space') }), platformCanonicalJson), 64),
  hosts: capped(unique(x => platformExact(x, { hostId, installed: bool }), x => (x as { hostId: string }).hostId), 64) });
export function isSkillInventoryResponse(value: unknown): value is SkillResponseMap['inventory'] {
  return platformParseData(value, v => platformExact(v, {
    items: capped(unique(inventoryItem, x => (x as SkillInventoryItem).skillId), SKILL_MAX_INVENTORY_ITEMS) })) !== null;
}
/** Returned only for `inspectDeliveryId`. Authenticated, unsigned. Signatures still bind the artifact and target. */
export interface SkillInspection { ownerKind: SkillOwnerKind; state: 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed' }
export type SkillReceipt = { [M in SkillWriteMethod]: {
  method: M; operationId: string; parameterDigest: string; result: SkillResponseMap[M];
} }[SkillWriteMethod];
export type SkillErrorCode = PlatformErrorCode | 'scope/denied' | 'capability/unavailable' | 'target/changed' | 'result/unknown';
export type SkillStatus = { state: 'pending' | 'unknown' | 'cancelled' } | { state: 'failed'; error: SkillErrorCode }
  | { state: 'succeeded'; receipt: SkillReceipt };
const configuration: Check = x => platformExact(x, config);
const snapshot: Check = x => platformExact(x, manifestFields);
const fileChanges = unique(x => platformExact(x, { path: filePath, change: oneOf('added', 'modified', 'removed') }), x => (x as SkillFile).path);
const threeWay: Check = x => !!x && typeof x === 'object' && platformExact(x, { ...optional(x, { baseId: versionId }),
  theirsId: versionId, oursId: versionId, theirs: fileChanges, ours: fileChanges });
const diff: Check = v => !!v && typeof v === 'object' && platformExact(v, {
  ...optional(v, { before: snapshot, after: snapshot, targets, threeWay,
    configuration: x => platformExact(x, { previous: configuration, proposed: configuration }),
    dependencies: unique(x => platformExact(x, { skillId, releaseId, revision: positive }), x => (x as { skillId: string }).skillId),
  }),
  files: fileChanges,
  scopeChanges: unique(oneOf('grants', 'targets', 'dependencies', 'publishMode', 'executors', 'resources', 'scripts', 'metadata', 'connectors', 'platforms', 'modelInvocable')),
});
const revision = { revision: platformInteger };
const resultChecks: Record<SkillWriteMethod, Check> = {
  begin: v => platformExact(v, { ...revision, uploadId, maxChunkBytes: x => positive(x) && Number(x) <= SKILL_MAX_CHUNK_BYTES, expiresAt: positive }),
  upload: v => platformExact(v, { ...revision, nextOffset: positive }),
  candidate: v => platformExact(v, { ...revision, skillId, candidateId, state: oneOf('pending', 'conflict') })
    || platformExact(v, { ...revision, skillId, candidateId, state: oneOf('published'), releaseId }),
  preview: v => platformExact(v, { ...revision, changeDigest: isSkillDigest, diff, confirmationId, expiresAt: positive }),
  review: v => platformExact(v, { ...revision, state: oneOf('published'), releaseId }) || platformExact(v, { ...revision, state: oneOf('conflict', 'rejected') }),
  configure: v => platformExact(v, revision),
  fork: v => platformExact(v, { ...revision, skillId, baseReleaseId: releaseId }),
  rollback: v => platformExact(v, revision),
  remove: v => platformExact(v, { ...revision, state: oneOf('uninstalled', 'retired') }),
  restore: v => platformExact(v, { ...revision, state: oneOf('restored') }),
  track: v => platformExact(v, { ...revision, state: oneOf('ignored') }) || platformExact(v, { ...revision, state: oneOf('adopted'), ...optional(v as object, { releaseId }) }),
  report: v => platformExact(v, revision),
  kind: v => platformExact(v, { ...revision, ...optional(v as object, { releaseId }) }),
};
const writeResult = (method: unknown, value: unknown) => isWrite(method) && resultChecks[method](value);
/** The exact result of one write method, as returned directly or wrapped in a receipt. */
export function isSkillWriteResult<M extends SkillWriteMethod>(method: M, value: unknown): value is SkillResponseMap[M] {
  return platformParseData(value, v => writeResult(method, v)) !== null;
}
export function isSkillReceipt(value: unknown): value is SkillReceipt {
  return platformParseData(value, v => platformExact(v, { method: isWrite, operationId, parameterDigest: isSkillDigest,
    result: x => writeResult((v as SkillReceipt).method, x) })) !== null;
}
export function isSkillStatus(value: unknown, request: SkillRequestMap['status']): value is SkillStatus {
  return platformExact(value, { state: oneOf('pending', 'unknown', 'cancelled') })
    || platformExact(value, { state: oneOf('failed'), error: oneOf(...PLATFORM_ERROR_CODES, 'scope/denied', 'capability/unavailable', 'target/changed', 'result/unknown') })
    || platformExact(value, { state: oneOf('succeeded'), receipt: x => isSkillReceipt(x) && x.method === request.method && x.operationId === request.operationId });
}
