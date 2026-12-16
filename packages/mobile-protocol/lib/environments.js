import { isPlatformAccountId, isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger } from "./platform.js";
import { isBotId } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { checkPlatformWindow, platformCanonicalJson } from "./platform-sign.js";
import { authorizeTrustKey, trustSha256Hex } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
export const CAP_ENVIRONMENTS_V1 = 'environments/v1';
export const ENVIRONMENT_HEADER = 'x-cetus-environments';
export const ENVIRONMENT_TTL = 300_000;
export const ENVIRONMENT_NODE_LIST_PATH = '/api/v1/bot-nodes/resources/environments/list';
export const ENVIRONMENT_PATHS = {
    save: '/api/v1/me/resources/environments/save', list: '/api/v1/me/resources/environments/list',
    plan: '/api/v1/bridge/resources/environments/plan', report: '/api/v1/bridge/resources/environments/report',
    nodeList: ENVIRONMENT_NODE_LIST_PATH,
};
export const ENVIRONMENT_CHECKS = ['volume', 'path', 'workspace', 'git', 'repoIdentity', 'versionMatch', 'branch', 'worktree',
    'python', 'poetry', 'uv', 'task', 'privateDependencies', 'testConfig', 'testDb', 'gitlabAuth', 'glab', 'suiteEvidence'];
const reasons = ['volume-missing', 'volume-changed', 'path-denied', 'workspace-unregistered', 'workspace-mismatch', 'git-missing',
    'repo-mismatch', 'version-mismatch', 'branch-conflict', 'worktree-mismatch', 'python-missing', 'python-version', 'python-arch',
    'runtime-mismatch', 'tool-missing', 'dependency-missing', 'config-missing', 'service-unavailable', 'login-required', 'suite-unverified',
    'not-observed', 'platform-mismatch', 'source-only'];
export function environmentReadiness(requirements, checks) {
    const observed = new Map(checks.map(c => [c.name, c.state]));
    const inspectChecks = [...ENVIRONMENT_CHECKS.slice(0, 8), ...requirements.inspect];
    const evaluate = (names) => {
        const states = names.map(name => observed.get(name));
        if (states.includes('blocked'))
            return 'blocked';
        return states.every(s => s === 'ready') ? 'ready' : 'unknown';
    };
    const inspect = evaluate(inspectChecks);
    const testChecks = [...inspectChecks, 'python', 'task', ...requirements.test];
    const test = evaluate(testChecks);
    const deliver = evaluate([...testChecks, 'glab', 'gitlabAuth', 'suiteEvidence', ...requirements.deliver]);
    return { inspect, test, deliver, overall: inspect === test && test === deliver ? inspect : inspect === 'ready' ? 'partial' : inspect };
}
const matches = (pattern) => x => typeof x === 'string' && pattern.test(x);
const positive = x => platformInteger(x) && Number(x) > 0;
const one = (values) => x => typeof x === 'string' && values.includes(x);
const boolean = x => typeof x === 'boolean';
const key = matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const hostId = matches(/^h_[a-f0-9]{32}$/), templateId = matches(/^et_[a-f0-9]{32}$/), instanceId = matches(/^ei_[a-f0-9]{32}$/);
const operationId = matches(/^op_[a-f0-9]{32}$/), digest = matches(/^[a-f0-9]{64}$/);
const branch = matches(/^[a-zA-Z0-9][a-zA-Z0-9_.\/-]{0,127}$/);
const platform = one(['darwin', 'win32', 'linux']), arch = one(['arm64', 'x64', 'x86_64', 'ia32', 'x86']);
const versionFamily = matches(/^\d{1,4}(?:\.\d{1,4}){0,2}(?:\.x)?$/);
const cursor = matches(/^[a-f0-9]{64}$/);
function fields(x, required, optional = {}) {
    return !!x && typeof x === 'object' && platformExact(x, { ...required, ...Object.fromEntries(Object.entries(optional).filter(([k]) => Object.hasOwn(x, k))) });
}
const unique = (check, max, min = 0) => x => Array.isArray(x) && x.length >= min && x.length <= max && new Set(x).size === x.length && x.every(check);
const names = unique(one(ENVIRONMENT_CHECKS), ENVIRONMENT_CHECKS.length);
const templateFields = {
    projectId: key, versionFamily, platforms: unique(platform, 3, 1),
    requirements: x => platformExact(x, { inspect: names, test: names, deliver: names })
};
const instanceFields = {
    hostId, projectId: key, workspaceId: key, repoKey: digest, rootRef: key, templateId,
    runtime: one(['native', 'native-rosetta', 'container', 'none']), preferred: boolean
};
const instanceOptions = { branch, pythonArch: arch };
const safePath = x => typeof x === 'string' && x.length <= 1024 && /^(?:\/[^/]|[A-Za-z]:[\\/][^\\/])/.test(x)
    && !/[\x00-\x1f$`%]/.test(x) && !x.split(/[\\/]/).some(p => p === '..' || p === '.');
function host(x, saved) {
    if (!fields(x, {
        hostId, platform, arch, roots: r => Array.isArray(r) && r.length > 0 && r.length <= 32 && r.every(v => fields(v, { ref: key }, { path: safePath })),
        worktreeRootRef: key, maxParallel: positive, maxWriters: positive, ...(saved ? { revision: positive } : {})
    }))
        return false;
    const h = x, refs = new Set(h.roots.map(r => r.ref));
    return h.roots.every(r => !r.path || (h.platform === 'win32' ? /^[a-z]:/i.test(r.path) : r.path.startsWith('/')))
        && h.maxWriters <= h.maxParallel && refs.size === h.roots.length && refs.has(h.worktreeRootRef);
}
function save(x) {
    if (!fields(x, { operationId, expectedRevision: platformInteger, kind: one(['template', 'host', 'instance']), value: () => true }))
        return false;
    const { kind, value, expectedRevision } = x;
    if (kind === 'host')
        return host(value, false);
    if (kind === 'instance')
        return fields(value, expectedRevision ? { ...instanceFields, instanceId } : instanceFields, instanceOptions);
    return fields(value, expectedRevision ? { ...templateFields, templateId } : templateFields);
}
const state = one(['ready', 'unknown', 'blocked']);
const probe = x => fields(x, {
    observedAt: positive, checks: c => Array.isArray(c) && c.length <= ENVIRONMENT_CHECKS.length
        && c.every(v => fields(v, { name: one(ENVIRONMENT_CHECKS), state }, { reason: one(reasons), version: matches(/^\d{1,4}(?:\.\d{1,4}){0,4}$/) }))
        && new Set(c.map(v => v.name)).size === c.length
}, { head: matches(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), branch, dirty: boolean });
const page = { cursor, limit: (v) => positive(v) && Number(v) <= 50, projectId: key };
const validators = {
    save, list: x => fields(x, {}, { ...page, hostId }), plan: x => fields(x, {}, { cursor, sinceRevision: platformInteger }),
    nodeList: x => fields(x, { accountId: isPlatformAccountId, botId: isBotId, spaceId: key, hostId, grantEpoch: positive }, page),
    report: x => fields(x, { operationId, instanceId, expectedRevision: positive, probeSeq: positive, configDigest: digest, probe }),
};
export function parseEnvironmentRequest(method, value) {
    return Object.hasOwn(validators, method) ? platformParseData(value, validators[method]) : null;
}
export function isEnvironmentSummaryList(x) {
    return fields(x, {
        items: v => Array.isArray(v) && v.length <= 50 && v.every(item => fields(item, {
            projectId: key, versionFamily, missing: names,
            readiness: r => fields(r, { inspect: state, test: state, deliver: state, overall: one(['ready', 'partial', 'blocked', 'unknown']) })
        }))
    }, { nextCursor: cursor });
}
export function environmentDigest(value) { return trustSha256Hex(utf8(platformCanonicalJson(value))); }
/** A saved, internally consistent configuration. Shared with the P8 setup channel; never accepts unsaved values. */
export function isEnvironmentConfig(x) {
    if (!fields(x, {
        environmentRevision: positive, host: v => host(v, true),
        instance: v => fields(v, { ...instanceFields, instanceId, revision: positive }, instanceOptions), template: v => fields(v, { ...templateFields, templateId, revision: positive })
    }))
        return false;
    const { host: h, template, instance } = x;
    return h.hostId === instance.hostId && template.templateId === instance.templateId && template.projectId === instance.projectId
        && template.platforms.includes(h.platform) && h.roots.some(r => r.ref === instance.rootRef);
}
function validPlan(x) {
    if (!fields(x, {
        accountId: isPlatformAccountId, hostEpoch: positive, grantEpoch: positive, policyRevision: positive, issuedAt: positive, expiresAt: positive,
        probeSeq: positive, configDigest: digest, environmentRevision: positive, host: v => host(v, true),
        instance: v => fields(v, { ...instanceFields, instanceId, revision: positive }, instanceOptions), template: v => fields(v, { ...templateFields, templateId, revision: positive })
    }))
        return false;
    const { host: h, template, instance, environmentRevision, configDigest, issuedAt, expiresAt } = x;
    return expiresAt > issuedAt && expiresAt - issuedAt <= ENVIRONMENT_TTL && h.hostId === instance.hostId && template.templateId === instance.templateId
        && template.projectId === instance.projectId && template.platforms.includes(h.platform) && h.roots.some(r => r.ref === instance.rootRef)
        && environmentDigest({ host: h, template, instance, environmentRevision }) === configDigest;
}
export function environmentSigningBytes(value) {
    if (!fields(value, { purpose: one(['host-environment-config']), schemaVersion: x => x === 1, issuer: isPlatformSessionId, kid: digest, payload: validPlan }))
        throw new TypeError('Invalid environment config');
    return utf8(platformCanonicalJson(value));
}
export function verifyEnvironmentConfig(input, ctx) {
    const signed = platformParseData(input, x => fields(x, {
        purpose: one(['host-environment-config']), schemaVersion: v => v === 1,
        issuer: isPlatformSessionId, kid: digest, payload: validPlan, signature: v => isPlatformBase64url(v, 64)
    }));
    if (!signed || signed.issuer !== ctx.issuer || ctx.keyset.issuer !== ctx.issuer)
        return null;
    const { signature, ...unsigned } = signed, p = signed.payload;
    if (p.host.hostId !== ctx.hostId || p.accountId !== ctx.accountId || p.hostEpoch !== ctx.hostEpoch || p.grantEpoch !== ctx.grantEpoch || p.policyRevision !== ctx.policyRevision
        || p.expiresAt <= ctx.time.now || !checkPlatformWindow(p.issuedAt, p.expiresAt, ctx.time).ok)
        return null;
    const auth = authorizeTrustKey(ctx.keyset, signed.kid, signed.purpose, p, ctx.time);
    try {
        return auth.ok && ctx.verify(b64urlDecode(auth.key.publicKey), environmentSigningBytes(unsigned), b64urlDecode(signature)) ? p : null;
    }
    catch {
        return null;
    }
}
