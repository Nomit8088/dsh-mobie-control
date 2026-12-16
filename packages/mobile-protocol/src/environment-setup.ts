/**
 * P8 authorized environment setup. Recipes are a closed, named catalog compiled into every consumer.
 * Gateway derives a plan from a saved configuration and the catalog, Bridge re-derives the same plan
 * before it trusts a delivery. Nothing here carries a script, command line, URL or credential.
 */
import { isPlatformAccountId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import { checkPlatformWindow, platformCanonicalJson } from './platform-sign.ts';
import { authorizeTrustKey } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';
import { ENVIRONMENT_TTL, environmentDigest, isEnvironmentConfig, type EnvironmentConfig } from './environments.ts';
import type { SkillVerifyContext } from './skill-sign.ts';

export const CAP_ENVIRONMENT_SETUP_V1 = 'environment-setup/v1';
export const ENVIRONMENT_SETUP_HEADER = 'x-cetus-environment-setup';
export const ENVIRONMENT_SETUP_PURPOSE = 'host-environment-setup';
export const ENVIRONMENT_SETUP_PATHS = {
  prepare: '/api/v1/me/resources/environments/setup/prepare',
  apply: '/api/v1/me/resources/environments/setup/apply',
  status: '/api/v1/me/resources/environments/setup/status',
  cancel: '/api/v1/me/resources/environments/setup/cancel',
  resume: '/api/v1/me/resources/environments/setup/resume',
  attest: '/api/v1/me/resources/environments/setup/attest',
  evidence: '/api/v1/bridge/resources/environments/setup/evidence',
  plan: '/api/v1/bridge/resources/environments/setup/plan',
  report: '/api/v1/bridge/resources/environments/setup/report',
} as const;
/** A preview older than this cannot be approved. */
export const SETUP_PREVIEW_TTL = 600_000;
/** Re-observe locally after expiry. This never expires a resource claim. */
export const SETUP_EVIDENCE_TTL = 120_000;
/** Upper bound of one approval. A longer run needs a new preview and approval. */
export const SETUP_APPROVAL_MAX_TTL = 3_600_000;
export const SETUP_APPROVAL_MIN_TTL = 60_000;
/** One signed delivery. Execution renews it between steps; the approval bounds the whole run. */
export const SETUP_DELIVERY_TTL = ENVIRONMENT_TTL;

export const SETUP_STEP_IDS = ['precheck', 'tools', 'repository', 'runtime', 'dependencies', 'workspace', 'selfcheck'] as const;
export type SetupStepId = typeof SETUP_STEP_IDS[number];
export const SETUP_ACTIONS = {
  precheck: 'verify-host', tools: 'ensure-tools', repository: 'clone-repository', runtime: 'create-environment',
  dependencies: 'sync-dependencies', workspace: 'register-workspace', selfcheck: 'verify-environment',
} as const satisfies Record<SetupStepId, string>;
export type SetupAction = typeof SETUP_ACTIONS[SetupStepId];
export type SetupToolName = 'git' | 'uv' | 'poetry' | 'task';
export type SetupScope = 'inspect' | 'test';
type SetupPlatform = 'darwin' | 'win32';

interface RecipeDefinition {
  revision: number; platform: SetupPlatform; arches: readonly string[]; runtime: 'native' | 'native-rosetta';
  manager: 'uv' | 'poetry'; python: string; pythonArch?: 'x64'; lockfile: 'uv.lock' | 'poetry.lock';
}
/** The whole catalog. Adding or changing a recipe is a protocol change reviewed like any other. */
export const SETUP_RECIPES: Readonly<Record<string, Readonly<RecipeDefinition>>> = Object.freeze({
  'uv-python311-darwin': Object.freeze({ revision: 1, platform: 'darwin', arches: ['arm64', 'x64'], runtime: 'native', manager: 'uv', python: '3.11', lockfile: 'uv.lock' }),
  'uv-python311-win32': Object.freeze({ revision: 1, platform: 'win32', arches: ['x64', 'arm64'], runtime: 'native', manager: 'uv', python: '3.11', lockfile: 'uv.lock' }),
  'poetry-python36-darwin-rosetta': Object.freeze({ revision: 1, platform: 'darwin', arches: ['arm64'], runtime: 'native-rosetta', manager: 'poetry', python: '3.6', pythonArch: 'x64', lockfile: 'poetry.lock' }),
  'poetry-python36-win32': Object.freeze({ revision: 1, platform: 'win32', arches: ['x64'], runtime: 'native', manager: 'poetry', python: '3.6', lockfile: 'poetry.lock' }),
} satisfies Record<string, RecipeDefinition>);
export const SETUP_RECIPE_IDS = Object.keys(SETUP_RECIPES);

/** Risks shown in the preview. `ack` must be confirmed explicitly; `blocks` can never be approved. */
export const SETUP_RISKS = {
  'creates-directories': { ack: false, blocks: false },
  'network-access': { ack: true, blocks: false },
  'login-may-be-required': { ack: false, blocks: false },
  'private-index-manual': { ack: false, blocks: false },
  'rosetta-runtime': { ack: true, blocks: false },
  'shared-registry': { ack: true, blocks: false },
  'disk-unknown': { ack: false, blocks: false },
  'staged-tool': { ack: true, blocks: false },
  'manual-registration': { ack: false, blocks: false },
  'disk-insufficient': { ack: false, blocks: true },
  'target-not-empty': { ack: false, blocks: true },
  'target-indirect': { ack: false, blocks: true },
  'volume-changed': { ack: false, blocks: true },
  'environment-mismatch': { ack: false, blocks: true },
  'source-changed': { ack: false, blocks: true },
  'existing-environment': { ack: false, blocks: true },
  'occupancy-unknown': { ack: false, blocks: true },
  'resource-busy': { ack: false, blocks: true },
} as const;
export type SetupRiskCode = keyof typeof SETUP_RISKS;
const RISK_CODES = Object.keys(SETUP_RISKS) as SetupRiskCode[];
export const SETUP_MANUAL_ITEMS = ['git-login', 'private-index', 'workspace-registration', 'local-mapping', 'test-services', 'delivery-login', 'install-tool'] as const;
export type SetupManualItem = typeof SETUP_MANUAL_ITEMS[number];
export const SETUP_REASONS = [
  'not-required', 'source-only', 'platform-mismatch', 'arch-mismatch', 'runtime-mismatch', 'volume-missing', 'volume-changed',
  'path-denied', 'target-not-empty', 'target-indirect', 'target-present', 'existing-environment', 'repo-mismatch', 'source-changed',
  'tool-missing', 'interpreter-missing', 'digest-mismatch', 'disk-insufficient', 'login-required', 'registration-unavailable',
  'resource-busy', 'occupancy-unknown', 'mapping-missing', 'environment-mismatch', 'authority-changed', 'approval-expired',
  'preview-changed', 'cancelled', 'external-change', 'outcome-unknown', 'step-failed', 'offline', 'not-observed',
] as const;
export type SetupReason = typeof SETUP_REASONS[number];
export const SETUP_ROLLBACK_BOUNDARY = ['created-by-run-only', 'existing-untouched', 'shared-untouched', 'workspace-registration-manual',
  'no-system-install', 'no-database-init', 'no-privilege-escalation'] as const;

export interface SetupSource {
  kind: 'tool' | 'repository' | 'interpreter' | 'lockfile' | 'package-index' | 'workspace-registry';
  name: string; version?: string; arch?: string; repoKey?: string; branch?: string;
}
export interface SetupResource { ref: string; path: string; access: 'read' | 'create' | 'modify'; shared: boolean }
export interface SetupStep {
  stepId: SetupStepId; seq: number; action: SetupAction; applicable: boolean; notApplicable?: SetupReason;
  sources: SetupSource[]; resources: SetupResource[];
  diskImpact: { estimate: 'none' | 'bounded' | 'unknown'; bytes?: number };
  prerequisites: SetupStepId[]; manual: SetupManualItem[]; rollback: 'none' | 'remove-created' | 'manual';
}
export interface SetupRequest { recipeId: string; scope: SetupScope; target: { relativePath: string } }
export interface SetupRecipePlan {
  recipeId: string; recipeRevision: number; scope: SetupScope;
  instanceId: string; projectId: string; versionFamily: string; hostId: string; workspaceId: string;
  platform: SetupPlatform; arch: string; runtime: 'native' | 'native-rosetta'; manager: 'uv' | 'poetry';
  python: { version: string; arch: string }; tools: SetupToolName[];
  target: { rootRef: string; relativePath: string }; repoKey: string; branch?: string;
  steps: SetupStep[]; risks: SetupRiskCode[]; manual: SetupManualItem[]; notApplicable: SetupStepId[];
  rollbackBoundary: typeof SETUP_ROLLBACK_BOUNDARY[number][];
}

const normalArch = (a: string) => a === 'x86_64' ? 'x64' : a === 'aarch64' ? 'arm64' : a;
const segment = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;
/** 1-4 plain segments below the instance root. No traversal, drive, separator variants, Git metadata or setup state. */
export function isSetupRelativePath(x: unknown): x is string {
  if (typeof x !== 'string' || x.length > 255) return false;
  const parts = x.split('/');
  return parts.length >= 1 && parts.length <= 4 && parts.every(p => segment.test(p) && !reserved.test(p) && !/\.$/.test(p)
    && p.toLowerCase() !== '.git' && p.toLowerCase() !== '.cetus-setup');
}
export const SETUP_TOOLS_DIR = '.cetus-setup/tools';
export const SETUP_VENV_DIR = '.venv';

/**
 * Deterministic. Returns null when the recipe does not fit the saved configuration.
 * Bridge rejects a delivery whose plan differs in any field from its own derivation.
 */
export function buildSetupRecipe(config: EnvironmentConfig, request: SetupRequest): SetupRecipePlan | null {
  if (!isEnvironmentConfig(config) || !Object.hasOwn(SETUP_RECIPES, request.recipeId) || !isSetupRelativePath(request.target?.relativePath)
    || (request.scope !== 'inspect' && request.scope !== 'test')) return null;
  const r = SETUP_RECIPES[request.recipeId]!, { host, template, instance } = config;
  const arch = normalArch(host.arch);
  if (host.platform !== r.platform || !template.platforms.includes(r.platform) || !r.arches.includes(arch)) return null;
  if (instance.runtime === 'container' || (instance.runtime === 'none' ? request.scope !== 'inspect' : instance.runtime !== r.runtime)) return null;
  const other = r.manager === 'uv' ? 'poetry' : 'uv';
  const required = new Set(Object.values(template.requirements).flat());
  if (required.has(other)) return null;
  const pythonArch = normalArch(instance.pythonArch ?? r.pythonArch ?? arch);
  if (r.pythonArch && pythonArch !== r.pythonArch) return null;
  const test = request.scope === 'test';
  const tools: SetupToolName[] = test ? ['git', r.manager, 'task'] : ['git'];
  const rel = request.target.relativePath, ref = instance.rootRef;
  const venv = `${rel}/${SETUP_VENV_DIR}`;
  const privateIndex = required.has('privateDependencies');
  const step = (stepId: SetupStepId, value: Omit<SetupStep, 'stepId' | 'seq' | 'action' | 'applicable'>, applicable = true): SetupStep => ({
    stepId, seq: SETUP_STEP_IDS.indexOf(stepId) + 1, action: SETUP_ACTIONS[stepId], applicable,
    ...(applicable ? {} : { notApplicable: instance.runtime === 'none' ? 'source-only' : 'not-required' }), ...value,
  });
  const none = { estimate: 'none' } as const;
  const steps: SetupStep[] = [
    step('precheck', { sources: [], resources: [{ ref, path: '', access: 'read', shared: true }], diskImpact: none, prerequisites: [], manual: [], rollback: 'none' }),
    step('tools', {
      sources: tools.map(name => ({ kind: 'tool', name })), resources: [{ ref, path: SETUP_TOOLS_DIR, access: 'create', shared: false }],
      diskImpact: { estimate: 'bounded', bytes: 268_435_456 }, prerequisites: ['precheck'], manual: ['install-tool'], rollback: 'remove-created',
    }),
    step('repository', {
      sources: [{ kind: 'repository', name: 'origin', repoKey: instance.repoKey, ...(instance.branch ? { branch: instance.branch } : {}) }],
      resources: [{ ref, path: rel, access: 'create', shared: false }], diskImpact: { estimate: 'unknown' },
      prerequisites: ['tools'], manual: ['git-login'], rollback: 'remove-created',
    }),
    step('runtime', {
      sources: [{ kind: 'interpreter', name: 'python', version: r.python, arch: pythonArch }],
      resources: [{ ref, path: venv, access: 'create', shared: false }], diskImpact: { estimate: 'bounded', bytes: 134_217_728 },
      prerequisites: ['repository'], manual: [], rollback: 'remove-created',
    }, test),
    step('dependencies', {
      sources: [{ kind: 'lockfile', name: r.lockfile }, { kind: 'package-index', name: privateIndex ? 'private' : 'default' }],
      resources: [{ ref, path: venv, access: 'modify', shared: false }], diskImpact: { estimate: 'unknown' },
      prerequisites: ['runtime'], manual: privateIndex ? ['private-index'] : [], rollback: 'remove-created',
    }, test),
    step('workspace', {
      sources: [{ kind: 'workspace-registry', name: 'dsh' }], resources: [{ ref, path: rel, access: 'read', shared: true }],
      diskImpact: none, prerequisites: [test ? 'dependencies' : 'repository'], manual: ['workspace-registration'], rollback: 'manual',
    }),
    step('selfcheck', {
      sources: [], resources: [{ ref, path: rel, access: 'read', shared: false }], diskImpact: none,
      prerequisites: ['workspace'], manual: ['local-mapping', ...(test && required.has('testDb') ? ['test-services' as const] : []),
        ...(required.has('gitlabAuth') || required.has('glab') ? ['delivery-login' as const] : [])], rollback: 'none',
    }),
  ];
  const risks: SetupRiskCode[] = ['creates-directories', 'network-access', 'login-may-be-required', 'shared-registry', 'disk-unknown'];
  if (privateIndex && test) risks.push('private-index-manual');
  if (r.runtime === 'native-rosetta' && test) risks.push('rosetta-runtime');
  const applicable = steps.filter(s => s.applicable);
  return {
    recipeId: request.recipeId, recipeRevision: r.revision, scope: request.scope, instanceId: instance.instanceId, projectId: instance.projectId,
    versionFamily: template.versionFamily, hostId: host.hostId, workspaceId: instance.workspaceId, platform: r.platform, arch,
    runtime: r.runtime, manager: r.manager, python: { version: r.python, arch: pythonArch }, tools,
    target: { rootRef: ref, relativePath: rel }, repoKey: instance.repoKey, ...(instance.branch ? { branch: instance.branch } : {}),
    steps, risks: risks.sort(), manual: [...new Set(applicable.flatMap(s => s.manual))].sort(),
    notApplicable: steps.filter(s => !s.applicable).map(s => s.stepId), rollbackBoundary: [...SETUP_ROLLBACK_BOUNDARY],
  };
}
export function setupRecipeDigest(input: { request: SetupRequest; recipe: SetupRecipePlan; configDigest: string; environmentRevision: number }) {
  return environmentDigest({ request: input.request, recipe: input.recipe, configDigest: input.configDigest, environmentRevision: input.environmentRevision });
}

// --- Host-local preview, reported back as named facts only ---------------------------------------------------
export const SETUP_PREVIEW_STATUS = ['present', 'absent', 'blocked', 'manual', 'unknown', 'not-applicable'] as const;
export type SetupPreviewStatus = typeof SETUP_PREVIEW_STATUS[number];
export interface SetupPreviewStep {
  stepId: SetupStepId; status: SetupPreviewStatus; reason?: SetupReason; manual?: SetupManualItem[];
  source?: 'host' | 'staged' | 'existing' | 'new'; version?: string;
}
export interface SetupPreview {
  runId: string; recipeDigest: string; observedAt: number; steps: SetupPreviewStep[]; risks: SetupRiskCode[];
  disk: 'sufficient' | 'insufficient' | 'unknown';
  /** `disabled` means this host only previews. Gateway must not approve such a run. */
  executor: 'enabled' | 'disabled';
  /** Salted with runId by the host. Changes whenever any local fact behind the preview changes. */
  factsDigest: string;
}
/** Stable across re-previews of unchanged facts; observedAt is excluded on purpose. */
export function setupPreviewDigest(p: Omit<SetupPreview, 'observedAt'> & { observedAt?: number }) {
  return environmentDigest({ runId: p.runId, recipeDigest: p.recipeDigest, steps: p.steps, risks: p.risks, disk: p.disk, executor: p.executor, factsDigest: p.factsDigest });
}
export function setupPreviewBlocked(p: Pick<SetupPreview, 'steps' | 'risks' | 'disk'>) {
  return p.disk === 'insufficient' || p.steps.some(s => s.status === 'blocked' || s.status === 'unknown') || p.risks.some(code => SETUP_RISKS[code].blocks);
}

// --- Approval, receipts and run states ---------------------------------------------------------------------
export interface SetupApproval {
  approvalId: string; runId: string; recipeDigest: string; previewDigest: string; configDigest: string;
  /** Stable authority only. Each delivery signs the current policy revision, so routine renewal never voids an approval. */
  accountId: string; hostId: string; hostEpoch: number; grantEpoch: number; environmentRevision: number;
  approvedAt: number; expiresAt: number; acknowledgements: SetupRiskCode[];
}
export const SETUP_STEP_STATES = ['pending', 'running', 'done', 'skipped', 'failed', 'needs-verification', 'waiting-login', 'waiting-manual',
  'cancelled', 'rolled-back', 'rollback-skipped'] as const;
export type SetupStepState = typeof SETUP_STEP_STATES[number];
export interface SetupStepReceipt {
  stepId: SetupStepId; state: SetupStepState; attempt: number; updatedAt: number;
  reason?: SetupReason; created?: boolean; version?: string; workspaceId?: string;
}
/** Host-side run states. Gateway adds `awaiting-preview`, `previewed`, `approved`, `cancel-requested`, `expired`, `superseded`. */
export const SETUP_HOST_STATES = ['running', 'paused', 'waiting-login', 'waiting-manual', 'needs-verification', 'succeeded', 'failed',
  'rolling-back', 'rolled-back', 'cancelled', 'revoked'] as const;
export type SetupHostState = typeof SETUP_HOST_STATES[number];
export const SETUP_RUN_STATES = ['awaiting-preview', 'previewed', 'blocked', 'approved', 'cancel-requested', 'expired', 'superseded', 'abandoned', ...SETUP_HOST_STATES] as const;
export type SetupRunState = typeof SETUP_RUN_STATES[number];
/** `failed` is final: the host has rolled back whatever it could prove, or nothing was ever written. */
export const SETUP_TERMINAL_STATES: readonly SetupRunState[] = ['succeeded', 'failed', 'rolled-back', 'cancelled', 'expired', 'superseded', 'revoked', 'blocked', 'abandoned'];
export interface SetupJournalReport { journalSeq: number; state: SetupHostState; steps: SetupStepReceipt[] }

// --- Signed delivery to the host ---------------------------------------------------------------------------
export interface EnvironmentSetupDelivery {
  phase: 'preview' | 'execute' | 'cancel'; runId: string; deliverySeq: number;
  accountId: string; hostEpoch: number; grantEpoch: number; policyRevision: number; issuedAt: number; expiresAt: number;
  config: EnvironmentConfig; configDigest: string; request: SetupRequest; recipe: SetupRecipePlan; recipeDigest: string;
  approval?: SetupApproval;
  /**
   * Execute only. Count of explicit owner resumes. A host waiting for login or manual work never retries by itself;
   * it continues only when this exceeds the count it has already consumed.
   */
  resume?: number;
  /** A previously acknowledged journal must never be recreated as a fresh execution. */
  journalRequired?: true;
}
export interface EnvironmentSetupUnsigned { schemaVersion: 1; issuer: string; kid: string; purpose: typeof ENVIRONMENT_SETUP_PURPOSE; payload: EnvironmentSetupDelivery }
export type EnvironmentSetupSigned = EnvironmentSetupUnsigned & { signature: string };

interface SetupEvidenceBinding {
  operationId: string; runId: string; hostId: string; instanceId: string; revision: string; evidenceId: string;
}
export interface EnvironmentSetupRequests {
  evidence: SetupEvidenceBinding & { recipeDigest: string; approvalId: string; journalSeq: number; lockGeneration: number;
    sealedAt: number; conclusion: 'stopped-verified' };
  attest: SetupEvidenceBinding & { confirmed: true };
  prepare: { operationId: string; instanceId: string; expectedRevision: number; recipeId: string; scope: SetupScope; target: { relativePath: string } };
  apply: { operationId: string; runId: string; recipeDigest: string; previewDigest: string; acknowledgements: SetupRiskCode[]; ttlMs: number };
  status: { runId?: string; instanceId?: string; cursor?: string; limit?: number };
  cancel: { operationId: string; runId: string };
  /** The owner finished the login or manual work a waiting run asked for. */
  resume: { operationId: string; runId: string };
  plan: { cursor?: string };
  report: { operationId: string; runId: string; deliverySeq: number; recipeDigest: string } & (
    { phase: 'preview'; preview: SetupPreview } | { phase: 'execute' | 'cancel'; approvalId: string; journal: SetupJournalReport });
}

type Check = (v: unknown) => boolean;
const matches = (pattern: RegExp): Check => x => typeof x === 'string' && pattern.test(x);
const positive: Check = x => platformInteger(x) && Number(x) > 0;
const natural: Check = x => platformInteger(x);
const one = (values: readonly string[]): Check => x => typeof x === 'string' && values.includes(x);
const key = matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const digest = matches(/^[a-f0-9]{64}$/), cursor = digest;
const operationId = matches(/^op_[a-f0-9]{32}$/), instanceId = matches(/^ei_[a-f0-9]{32}$/);
const runId = matches(/^es_[a-f0-9]{32}$/), approvalId = matches(/^ea_[a-f0-9]{32}$/);
const version = matches(/^\d{1,4}(?:\.\d{1,4}){0,4}$/);
const workspaceId = key;
const unique = (check: Check, max: number): Check => x => Array.isArray(x) && x.length <= max && new Set(x).size === x.length && x.every(check);
function fields(x: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}) {
  return !!x && typeof x === 'object' && platformExact(x, { ...required, ...Object.fromEntries(Object.entries(optional).filter(([k]) => Object.hasOwn(x, k))) });
}
const risks = unique(one(RISK_CODES), RISK_CODES.length);
const stepId = one(SETUP_STEP_IDS), reason = one(SETUP_REASONS);
const request: Check = x => fields(x, { recipeId: one(SETUP_RECIPE_IDS), scope: one(['inspect', 'test']), target: t => fields(t, { relativePath: isSetupRelativePath }) });
const previewStep: Check = x => fields(x, { stepId, status: one(SETUP_PREVIEW_STATUS) },
  { reason, manual: unique(one(SETUP_MANUAL_ITEMS), SETUP_MANUAL_ITEMS.length), source: one(['host', 'staged', 'existing', 'new']), version });
export function isSetupPreview(x: unknown): x is SetupPreview {
  if (!fields(x, {
    runId, recipeDigest: digest, observedAt: positive, risks, disk: one(['sufficient', 'insufficient', 'unknown']), executor: one(['enabled', 'disabled']), factsDigest: digest,
    steps: s => Array.isArray(s) && s.length === SETUP_STEP_IDS.length && s.every(previewStep),
  })) return false;
  return (x as SetupPreview).steps.every((s, n) => s.stepId === SETUP_STEP_IDS[n]);
}
const receipt: Check = x => fields(x, { stepId, state: one(SETUP_STEP_STATES), attempt: natural, updatedAt: positive },
  { reason, created: v => typeof v === 'boolean', version, workspaceId });
export function isSetupJournalReport(x: unknown): x is SetupJournalReport {
  if (!fields(x, { journalSeq: positive, state: one(SETUP_HOST_STATES), steps: s => Array.isArray(s) && s.length === SETUP_STEP_IDS.length && s.every(receipt) })) return false;
  return (x as SetupJournalReport).steps.every((s, n) => s.stepId === SETUP_STEP_IDS[n]);
}
const page = { cursor, limit: (v: unknown) => positive(v) && Number(v) <= 50 };
const evidenceBinding = { operationId, runId, hostId: matches(/^h_[a-f0-9]{32}$/), instanceId, revision: digest, evidenceId: digest };
const validators: Record<keyof EnvironmentSetupRequests, Check> = {
  evidence: x => fields(x, { ...evidenceBinding, recipeDigest: digest, approvalId, journalSeq: positive, lockGeneration: natural,
    sealedAt: positive, conclusion: one(['stopped-verified']) }),
  attest: x => fields(x, { ...evidenceBinding, confirmed: v => v === true }),
  prepare: x => fields(x, { operationId, instanceId, expectedRevision: positive, recipeId: one(SETUP_RECIPE_IDS), scope: one(['inspect', 'test']),
    target: t => fields(t, { relativePath: isSetupRelativePath }) }),
  apply: x => fields(x, { operationId, runId, recipeDigest: digest, previewDigest: digest, acknowledgements: risks,
    ttlMs: v => platformInteger(v) && Number(v) >= SETUP_APPROVAL_MIN_TTL && Number(v) <= SETUP_APPROVAL_MAX_TTL }),
  status: x => fields(x, {}, { runId, instanceId, ...page }),
  cancel: x => fields(x, { operationId, runId }),
  resume: x => fields(x, { operationId, runId }),
  plan: x => fields(x, {}, { cursor }),
  report: x => {
    const base = { operationId, runId, deliverySeq: positive, recipeDigest: digest };
    if (!x || typeof x !== 'object') return false;
    const phase = (x as { phase?: unknown }).phase;
    if (phase === 'preview') return fields(x, { ...base, phase: one(['preview']), preview: isSetupPreview })
      && (x as { preview: SetupPreview }).preview.runId === (x as { runId: string }).runId && (x as { preview: SetupPreview }).preview.recipeDigest === (x as { recipeDigest: string }).recipeDigest;
    return fields(x, { ...base, phase: one(['execute', 'cancel']), approvalId, journal: isSetupJournalReport });
  },
};
export function parseEnvironmentSetupRequest<K extends keyof EnvironmentSetupRequests>(method: K, value: unknown) {
  return Object.hasOwn(validators, method) ? platformParseData<EnvironmentSetupRequests[K]>(value, validators[method]) : null;
}

function validApproval(x: unknown): x is SetupApproval {
  if (!fields(x, {
    approvalId, runId, recipeDigest: digest, previewDigest: digest, configDigest: digest, accountId: isPlatformAccountId, hostId: matches(/^h_[a-f0-9]{32}$/),
    hostEpoch: positive, grantEpoch: positive, environmentRevision: positive, approvedAt: positive, expiresAt: positive, acknowledgements: risks,
  })) return false;
  const a = x as SetupApproval;
  return a.expiresAt > a.approvedAt && a.expiresAt - a.approvedAt <= SETUP_APPROVAL_MAX_TTL;
}
const same = (a: unknown, b: unknown) => { try { return platformCanonicalJson(a) === platformCanonicalJson(b); } catch { return false; } };
function validDelivery(x: unknown): x is EnvironmentSetupDelivery {
  if (!fields(x, {
    phase: one(['preview', 'execute', 'cancel']), runId, deliverySeq: positive, accountId: isPlatformAccountId, hostEpoch: positive, grantEpoch: positive,
    policyRevision: positive, issuedAt: positive, expiresAt: positive, config: isEnvironmentConfig, configDigest: digest, request, recipe: v => !!v && typeof v === 'object',
    recipeDigest: digest,
  }, { approval: validApproval, resume: positive, journalRequired: v => v === true })) return false;
  const d = x as EnvironmentSetupDelivery, { config } = d;
  if (d.expiresAt <= d.issuedAt || d.expiresAt - d.issuedAt > SETUP_DELIVERY_TTL) return false;
  if (environmentDigest(config) !== d.configDigest) return false;
  // The host never trusts a plan it cannot derive itself from the catalog.
  const derived = buildSetupRecipe(config, d.request);
  if (!derived || !same(derived, d.recipe)) return false;
  if (setupRecipeDigest({ request: d.request, recipe: derived, configDigest: d.configDigest, environmentRevision: config.environmentRevision }) !== d.recipeDigest) return false;
  if (d.phase === 'preview') return !d.approval && d.resume === undefined && !d.journalRequired;
  if (d.phase === 'execute' && !d.approval) return false;
  if (d.phase === 'cancel' && d.resume !== undefined) return false;
  const a = d.approval;
  // A cancel only reclaims what the run created, so it stays deliverable after the host was re-bound with new epochs.
  return !a || (a.runId === d.runId && a.recipeDigest === d.recipeDigest && a.configDigest === d.configDigest && a.accountId === d.accountId
    && a.hostId === config.host.hostId && (d.phase === 'cancel' || (a.hostEpoch === d.hostEpoch && a.grantEpoch === d.grantEpoch))
    && a.environmentRevision === config.environmentRevision
    && derived.risks.filter(code => SETUP_RISKS[code].ack).every(code => a.acknowledgements.includes(code)));
}
export function environmentSetupSigningBytes(value: EnvironmentSetupUnsigned) {
  if (!fields(value, { purpose: one([ENVIRONMENT_SETUP_PURPOSE]), schemaVersion: x => x === 1, issuer: isPlatformSessionId, kid: digest, payload: validDelivery }))
    throw new TypeError('Invalid environment setup delivery');
  return utf8(platformCanonicalJson(value));
}
export type EnvironmentSetupVerifyContext = SkillVerifyContext & { hostId: string; accountId: string; hostEpoch: number; grantEpoch: number; policyRevision: number };
/** Signature, live host authority, time window, catalog re-derivation and approval binding. Expiry of an approval is checked again per step. */
export function verifyEnvironmentSetupDelivery(input: unknown, ctx: EnvironmentSetupVerifyContext): EnvironmentSetupDelivery | null {
  const signed = platformParseData<EnvironmentSetupSigned>(input, x => fields(x, {
    purpose: one([ENVIRONMENT_SETUP_PURPOSE]), schemaVersion: v => v === 1,
    issuer: isPlatformSessionId, kid: digest, payload: validDelivery, signature: v => isPlatformBase64url(v, 64),
  }));
  if (!signed || signed.issuer !== ctx.issuer || ctx.keyset.issuer !== ctx.issuer) return null;
  const { signature, ...unsigned } = signed, p = signed.payload;
  if (p.config.host.hostId !== ctx.hostId || p.accountId !== ctx.accountId || p.hostEpoch !== ctx.hostEpoch || p.grantEpoch !== ctx.grantEpoch
    || p.policyRevision !== ctx.policyRevision || p.expiresAt <= ctx.time.now || !checkPlatformWindow(p.issuedAt, p.expiresAt, ctx.time).ok) return null;
  if (p.approval && p.approval.expiresAt <= ctx.time.now && p.phase === 'execute') return null;
  const auth = authorizeTrustKey(ctx.keyset, signed.kid, signed.purpose, p, ctx.time);
  try { return auth.ok && ctx.verify(b64urlDecode(auth.key.publicKey), environmentSetupSigningBytes(unsigned), b64urlDecode(signature)) ? p : null; }
  catch { return null; }
}
