import { isPlatformAccountId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger } from './platform.ts';
import { isBotId } from './bot-contracts.ts';
import { platformParseData } from './platform-data.ts';
import { checkPlatformWindow, platformCanonicalJson } from './platform-sign.ts';
import { authorizeTrustKey, trustSha256Hex } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';
import type { SkillVerifyContext } from './skill-sign.ts';

export const CAP_ENVIRONMENTS_V1 = 'environments/v1';
export const ENVIRONMENT_HEADER = 'x-cetus-environments';
export const ENVIRONMENT_TTL = 300_000;
export const ENVIRONMENT_NODE_LIST_PATH = '/api/v1/bot-nodes/resources/environments/list';
export const ENVIRONMENT_PATHS = {
  save: '/api/v1/me/resources/environments/save', list: '/api/v1/me/resources/environments/list',
  plan: '/api/v1/bridge/resources/environments/plan', report: '/api/v1/bridge/resources/environments/report',
  nodeList: ENVIRONMENT_NODE_LIST_PATH,
} as const;
export const ENVIRONMENT_CHECKS = ['volume', 'path', 'workspace', 'git', 'repoIdentity', 'versionMatch', 'branch', 'worktree',
  'python', 'poetry', 'uv', 'task', 'privateDependencies', 'testConfig', 'testDb', 'gitlabAuth', 'glab', 'suiteEvidence'] as const;
const reasons = ['volume-missing', 'volume-changed', 'path-denied', 'workspace-unregistered', 'workspace-mismatch', 'git-missing',
  'repo-mismatch', 'version-mismatch', 'branch-conflict', 'worktree-mismatch', 'python-missing', 'python-version', 'python-arch',
  'runtime-mismatch', 'tool-missing', 'dependency-missing', 'config-missing', 'service-unavailable', 'login-required', 'suite-unverified',
  'not-observed', 'platform-mismatch', 'source-only'];
export type EnvironmentCheckName = typeof ENVIRONMENT_CHECKS[number];
type Action = 'inspect' | 'test' | 'deliver';
type State = 'ready' | 'blocked' | 'unknown';
type Platform = 'darwin' | 'win32' | 'linux';
export interface EnvironmentTemplate {
  templateId: string; revision: number; projectId: string; versionFamily: string;
  platforms: Platform[]; requirements: Record<Action, EnvironmentCheckName[]>
}
export interface EnvironmentHost {
  hostId: string; revision: number; platform: Platform; arch: string;
  roots: { ref: string; path?: string }[]; worktreeRootRef: string; maxParallel: number; maxWriters: number
}
export interface EnvironmentInstance {
  instanceId: string; revision: number; hostId: string; projectId: string; workspaceId: string;
  repoKey: string; rootRef: string; templateId: string; runtime: 'native' | 'native-rosetta' | 'container' | 'none';
  pythonArch?: string; preferred: boolean; branch?: string
}
export interface EnvironmentConfig { template: EnvironmentTemplate; host: EnvironmentHost; instance: EnvironmentInstance; environmentRevision: number }
export interface EnvironmentProbe {
  observedAt: number; checks: { name: EnvironmentCheckName; state: State; reason?: string; version?: string }[];
  head?: string; branch?: string; dirty?: boolean
}
export type EnvironmentReadiness = Record<Action, State> & { overall: State | 'partial' };
export interface EnvironmentSummary { projectId: string; versionFamily: string; readiness: EnvironmentReadiness; missing: EnvironmentCheckName[] }
export interface EnvironmentSummaryList { items: EnvironmentSummary[]; nextCursor?: string }
export interface EnvironmentPlan extends EnvironmentConfig {
  accountId: string; hostEpoch: number; grantEpoch: number; policyRevision: number;
  issuedAt: number; expiresAt: number; probeSeq: number; configDigest: string
}
export interface EnvironmentUnsigned { schemaVersion: 1; issuer: string; kid: string; purpose: 'host-environment-config'; payload: EnvironmentPlan }
export type EnvironmentSigned = EnvironmentUnsigned & { signature: string };
type Page = { cursor?: string; limit?: number; projectId?: string; hostId?: string };
export type EnvironmentSave = { operationId: string; expectedRevision: number } & (
  { kind: 'template'; value: Omit<EnvironmentTemplate, 'revision' | 'templateId'> & { templateId?: string } } |
  { kind: 'instance'; value: Omit<EnvironmentInstance, 'revision' | 'instanceId'> & { instanceId?: string } } |
  { kind: 'host'; value: Omit<EnvironmentHost, 'revision'> });
export interface EnvironmentRequests {
  save: EnvironmentSave; list: Page; nodeList: Page & { accountId: string; botId: string; spaceId: string; hostId: string; grantEpoch: number };
  plan: { cursor?: string; sinceRevision?: number };
  report: { operationId: string; instanceId: string; expectedRevision: number; probeSeq: number; configDigest: string; probe: EnvironmentProbe };
}

export function environmentReadiness(requirements: EnvironmentTemplate['requirements'], checks: EnvironmentProbe['checks']): EnvironmentReadiness {
  const observed = new Map(checks.map(c => [c.name, c.state]));
  const inspectChecks = [...ENVIRONMENT_CHECKS.slice(0, 8), ...requirements.inspect];
  const evaluate = (names: EnvironmentCheckName[]): State => {
    const states = names.map(name => observed.get(name));
    if (states.includes('blocked')) return 'blocked';
    return states.every(s => s === 'ready') ? 'ready' : 'unknown';
  };
  const inspect = evaluate(inspectChecks);
  const testChecks: EnvironmentCheckName[] = [...inspectChecks, 'python', 'task', ...requirements.test];
  const test = evaluate(testChecks);
  const deliver = evaluate([...testChecks, 'glab', 'gitlabAuth', 'suiteEvidence', ...requirements.deliver]);
  return { inspect, test, deliver, overall: inspect === test && test === deliver ? inspect : inspect === 'ready' ? 'partial' : inspect };
}

type Check = (v: unknown) => boolean;
const matches = (pattern: RegExp): Check => x => typeof x === 'string' && pattern.test(x);
const positive: Check = x => platformInteger(x) && Number(x) > 0;
const one = (values: readonly string[]): Check => x => typeof x === 'string' && values.includes(x);
const boolean: Check = x => typeof x === 'boolean';
const key = matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const hostId = matches(/^h_[a-f0-9]{32}$/), templateId = matches(/^et_[a-f0-9]{32}$/), instanceId = matches(/^ei_[a-f0-9]{32}$/);
const operationId = matches(/^op_[a-f0-9]{32}$/), digest = matches(/^[a-f0-9]{64}$/);
const branch = matches(/^[a-zA-Z0-9][a-zA-Z0-9_.\/-]{0,127}$/);
const platform = one(['darwin', 'win32', 'linux']), arch = one(['arm64', 'x64', 'x86_64', 'ia32', 'x86']);
const versionFamily = matches(/^\d{1,4}(?:\.\d{1,4}){0,2}(?:\.x)?$/);
const cursor = matches(/^[a-f0-9]{64}$/);
function fields(x: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}) {
  return !!x && typeof x === 'object' && platformExact(x, { ...required, ...Object.fromEntries(Object.entries(optional).filter(([k]) => Object.hasOwn(x, k))) });
}
const unique = (check: Check, max: number, min = 0): Check => x => Array.isArray(x) && x.length >= min && x.length <= max && new Set(x).size === x.length && x.every(check);
const names = unique(one(ENVIRONMENT_CHECKS), ENVIRONMENT_CHECKS.length);
const templateFields: Record<string, Check> = {
  projectId: key, versionFamily, platforms: unique(platform, 3, 1),
  requirements: x => platformExact(x, { inspect: names, test: names, deliver: names })
};
const instanceFields: Record<string, Check> = {
  hostId, projectId: key, workspaceId: key, repoKey: digest, rootRef: key, templateId,
  runtime: one(['native', 'native-rosetta', 'container', 'none']), preferred: boolean
};
const instanceOptions = { branch, pythonArch: arch };
const safePath: Check = x => typeof x === 'string' && x.length <= 1024 && /^(?:\/[^/]|[A-Za-z]:[\\/][^\\/])/.test(x)
  && !/[\x00-\x1f$`%]/.test(x) && !x.split(/[\\/]/).some(p => p === '..' || p === '.');
function host(x: unknown, saved: boolean) {
  if (!fields(x, {
    hostId, platform, arch, roots: r => Array.isArray(r) && r.length > 0 && r.length <= 32 && r.every(v => fields(v, { ref: key }, { path: safePath })),
    worktreeRootRef: key, maxParallel: positive, maxWriters: positive, ...(saved ? { revision: positive } : {})
  })) return false;
  const h = x as EnvironmentHost, refs = new Set(h.roots.map(r => r.ref));
  return h.roots.every(r => !r.path || (h.platform === 'win32' ? /^[a-z]:/i.test(r.path) : r.path.startsWith('/')))
    && h.maxWriters <= h.maxParallel && refs.size === h.roots.length && refs.has(h.worktreeRootRef);
}
function save(x: unknown) {
  if (!fields(x, { operationId, expectedRevision: platformInteger, kind: one(['template', 'host', 'instance']), value: () => true })) return false;
  const { kind, value, expectedRevision } = x as EnvironmentSave;
  if (kind === 'host') return host(value, false);
  if (kind === 'instance') return fields(value, expectedRevision ? { ...instanceFields, instanceId } : instanceFields, instanceOptions);
  return fields(value, expectedRevision ? { ...templateFields, templateId } : templateFields);
}
const state = one(['ready', 'unknown', 'blocked']);
const probe: Check = x => fields(x, {
  observedAt: positive, checks: c => Array.isArray(c) && c.length <= ENVIRONMENT_CHECKS.length
    && c.every(v => fields(v, { name: one(ENVIRONMENT_CHECKS), state }, { reason: one(reasons), version: matches(/^\d{1,4}(?:\.\d{1,4}){0,4}$/) }))
    && new Set(c.map(v => v.name)).size === c.length
}, { head: matches(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), branch, dirty: boolean });
const page = { cursor, limit: (v: unknown) => positive(v) && Number(v) <= 50, projectId: key };
const validators: Record<keyof EnvironmentRequests, Check> = {
  save, list: x => fields(x, {}, { ...page, hostId }), plan: x => fields(x, {}, { cursor, sinceRevision: platformInteger }),
  nodeList: x => fields(x, { accountId: isPlatformAccountId, botId: isBotId, spaceId: key, hostId, grantEpoch: positive }, page),
  report: x => fields(x, { operationId, instanceId, expectedRevision: positive, probeSeq: positive, configDigest: digest, probe }),
};
export function parseEnvironmentRequest<K extends keyof EnvironmentRequests>(method: K, value: unknown) {
  return Object.hasOwn(validators, method) ? platformParseData<EnvironmentRequests[K]>(value, validators[method]) : null;
}
export function isEnvironmentSummaryList(x: unknown): x is EnvironmentSummaryList {
  return fields(x, {
    items: v => Array.isArray(v) && v.length <= 50 && v.every(item => fields(item, {
      projectId: key, versionFamily, missing: names,
      readiness: r => fields(r, { inspect: state, test: state, deliver: state, overall: one(['ready', 'partial', 'blocked', 'unknown']) })
    }))
  }, { nextCursor: cursor });
}
export function environmentDigest(value: unknown) { return trustSha256Hex(utf8(platformCanonicalJson(value))); }
/** A saved, internally consistent configuration. Shared with the P8 setup channel; never accepts unsaved values. */
export function isEnvironmentConfig(x: unknown): x is EnvironmentConfig {
  if (!fields(x, {
    environmentRevision: positive, host: v => host(v, true),
    instance: v => fields(v, { ...instanceFields, instanceId, revision: positive }, instanceOptions), template: v => fields(v, { ...templateFields, templateId, revision: positive })
  })) return false;
  const { host: h, template, instance } = x as EnvironmentConfig;
  return h.hostId === instance.hostId && template.templateId === instance.templateId && template.projectId === instance.projectId
    && template.platforms.includes(h.platform) && h.roots.some(r => r.ref === instance.rootRef);
}
function validPlan(x: unknown) {
  if (!fields(x, {
    accountId: isPlatformAccountId, hostEpoch: positive, grantEpoch: positive, policyRevision: positive, issuedAt: positive, expiresAt: positive,
    probeSeq: positive, configDigest: digest, environmentRevision: positive, host: v => host(v, true),
    instance: v => fields(v, { ...instanceFields, instanceId, revision: positive }, instanceOptions), template: v => fields(v, { ...templateFields, templateId, revision: positive })
  })) return false;
  const { host: h, template, instance, environmentRevision, configDigest, issuedAt, expiresAt } = x as EnvironmentPlan;
  return expiresAt > issuedAt && expiresAt - issuedAt <= ENVIRONMENT_TTL && h.hostId === instance.hostId && template.templateId === instance.templateId
    && template.projectId === instance.projectId && template.platforms.includes(h.platform) && h.roots.some(r => r.ref === instance.rootRef)
    && environmentDigest({ host: h, template, instance, environmentRevision }) === configDigest;
}
export function environmentSigningBytes(value: EnvironmentUnsigned) {
  if (!fields(value, { purpose: one(['host-environment-config']), schemaVersion: x => x === 1, issuer: isPlatformSessionId, kid: digest, payload: validPlan })) throw new TypeError('Invalid environment config');
  return utf8(platformCanonicalJson(value));
}
export function verifyEnvironmentConfig(input: unknown, ctx: SkillVerifyContext & { hostId: string; accountId: string; hostEpoch: number; grantEpoch: number; policyRevision: number }): EnvironmentPlan | null {
  const signed = platformParseData<EnvironmentSigned>(input, x => fields(x, {
    purpose: one(['host-environment-config']), schemaVersion: v => v === 1,
    issuer: isPlatformSessionId, kid: digest, payload: validPlan, signature: v => isPlatformBase64url(v, 64)
  }));
  if (!signed || signed.issuer !== ctx.issuer || ctx.keyset.issuer !== ctx.issuer) return null;
  const { signature, ...unsigned } = signed, p = signed.payload;
  if (p.host.hostId !== ctx.hostId || p.accountId !== ctx.accountId || p.hostEpoch !== ctx.hostEpoch || p.grantEpoch !== ctx.grantEpoch || p.policyRevision !== ctx.policyRevision
    || p.expiresAt <= ctx.time.now || !checkPlatformWindow(p.issuedAt, p.expiresAt, ctx.time).ok) return null;
  const auth = authorizeTrustKey(ctx.keyset, signed.kid, signed.purpose, p, ctx.time);
  try { return auth.ok && ctx.verify(b64urlDecode(auth.key.publicKey), environmentSigningBytes(unsigned), b64urlDecode(signature)) ? p : null; }
  catch { return null; }
}
