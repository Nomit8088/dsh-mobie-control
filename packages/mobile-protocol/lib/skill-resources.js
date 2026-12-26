import { isBotId } from "./bot-contracts.js";
import { isBotSkillName, isBotSkillRequiredConnectors, isBotSkillSlug } from "./bot-skills.js";
import { isBotNodeId, isPlatformAccountId, isPlatformBase64url, platformExact, platformInteger, PLATFORM_MAX_HTTP_BODY_BYTES, PLATFORM_ERROR_CODES } from "./platform.js";
import { platformParseData } from "./platform-data.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { trustSha256Hex } from "./trust-keys.js";
import { utf8 } from "./util.js";
export const CAP_RESOURCES_V1 = 'resources/v1';
/**
 * Personal library mode. A separate request header that older Gateways ignore. Gateway echoes it only while the mode is on,
 * and only then serves the `library` channel. Older peers keep every existing path and shape.
 */
export const CAP_SKILL_LIBRARY_V1 = 'resources/library/v1';
export const SKILL_LIBRARY_HEADER = 'x-cetus-skill-library';
// 32 KiB becomes 43,691 base64url characters, leaving room for the signed HTTP envelope.
export const SKILL_MAX_CHUNK_BYTES = 32 * 1024;
export function supportsSkillResources(local, peer) {
    return [local, peer].every(caps => Array.isArray(caps) && caps.includes(CAP_RESOURCES_V1));
}
export function isSkillResourceId(value, kind) {
    return typeof value === 'string' && value.startsWith(`${kind}_`) && /^[0-9a-f]{32}$/.test(value.slice(kind.length + 1));
}
export function isSkillDigest(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
export function skillCanonicalDigest(value) {
    return trustSha256Hex(utf8(platformCanonicalJson(value)));
}
const oneOf = (...items) => v => typeof v === 'string' && items.includes(v);
const id = (kind) => v => isSkillResourceId(v, kind);
const bool = v => typeof v === 'boolean';
const positive = v => platformInteger(v) && Number(v) > 0;
const hostId = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const targetId = v => hostId(v) || isBotNodeId(v);
const ownerKind = oneOf('builtin', 'shared', 'personal');
/** Skill manifest descriptions follow DSH, which has no Bot display limit. Bot frames show at most 320 characters. */
export const SKILL_MAX_DESCRIPTION = 1024;
export function isSkillDescription(v) {
    return typeof v === 'string' && [...v].length <= SKILL_MAX_DESCRIPTION && !/[\p{Cc}\p{Cs}]/u.test(v);
}
const metadata = { slug: isBotSkillSlug, name: isBotSkillName, description: isSkillDescription };
const skillId = id('skill'), releaseId = id('release'), candidateId = id('candidate'), deliveryId = id('delivery');
const uploadId = id('upload'), confirmationId = id('confirmation'), operationId = id('operation');
const versionId = v => releaseId(v) || candidateId(v);
export function isSkillResourceName(v) {
    return typeof v === 'string' && /^[a-zA-Z][\w-]*(\.[a-zA-Z][\w-]*)*$/.test(v);
}
const unique = (check, key = x => x, min = 0) => v => Array.isArray(v) && v.length >= min && v.every(item => check(item)) && new Set(v.map(key)).size === v.length;
export function isSkillGrant(v) {
    return platformExact(v, { subjectId: isPlatformAccountId, role: oneOf('use', 'suggest', 'maintain'), allowFork: bool });
}
export function isSkillTarget(v) {
    return platformExact(v, { targetKind: oneOf('host'), targetId: hostId, accountId: isPlatformAccountId })
        || platformExact(v, { targetKind: oneOf('node'), targetId: isBotNodeId, accountId: isPlatformAccountId, botId: isBotId, spaceId: id('space') });
}
const targets = unique(isSkillTarget, platformCanonicalJson);
export function isSkillNew(v) {
    return platformParseData(v, value => {
        const s = value;
        return platformExact(value, { ...metadata, ownerKind, ownerId: x => s.ownerKind === 'builtin' ? x === 'platform' : isPlatformAccountId(x), targets });
    }) !== null;
}
export function isSkillVersion(v) {
    return typeof v === 'string' && /^[A-Za-z0-9._+-]{1,32}$/.test(v);
}
/** Top-level files and directories a skill bundle may carry. Shared by the manifest check and the packer. */
export const SKILL_ROOT_FILES = ['SKILL.md', 'manifest.yaml', 'README.md'];
export const SKILL_DIRECTORIES = ['references', 'templates', 'scripts', 'agents', 'assets'];
function filePath(v) {
    if (SKILL_ROOT_FILES.includes(v))
        return true;
    if (typeof v !== 'string' || v.normalize('NFC') !== v || !SKILL_DIRECTORIES.includes(v.split('/')[0]) || !v.includes('/'))
        return false;
    return v.split('/').every(part => part && part.trim() === part && !part.startsWith('.') && !part.endsWith('.')
        && !/[\p{Cc}\p{Cs}<>:"\\|?*]/u.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
}
function files(v) {
    if (!Array.isArray(v))
        return false;
    const paths = new Set();
    let previous = '';
    for (const entry of v) {
        if (!platformExact(entry, { path: filePath, bytes: platformInteger, digest: isSkillDigest }) || entry.path <= previous)
            return false;
        const folded = entry.path.toLowerCase();
        if (paths.has(folded))
            return false;
        paths.add(folded);
        previous = entry.path;
    }
    for (const path of paths) {
        for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
            if (paths.has(path.slice(0, i)))
                return false;
    }
    return paths.has('skill.md') && paths.has('manifest.yaml');
}
const manifestFields = { ...metadata, schema: x => x === 1, version: isSkillVersion,
    executors: unique(oneOf('bot', 'dsh'), undefined, 1), requiredConnectors: isBotSkillRequiredConnectors,
    requiresSkills: unique(skillId), resources: unique(isSkillResourceName),
    platforms: unique(oneOf('windows', 'darwin', 'linux'), undefined, 1), modelInvocable: bool };
export function isSkillManifest(v) {
    return platformParseData(v, value => platformExact(value, { ...manifestFields, files })) !== null;
}
/** Input is the current authorized selection for one target. A slug never substitutes for a missing ID. */
export function resolveSkillDependencies(root, entries, ctx) {
    const selected = new Map();
    for (const entry of entries) {
        if (!skillId(entry.skillId) || selected.has(entry.skillId))
            return null;
        selected.set(entry.skillId, entry.manifest);
    }
    const visiting = new Set(), done = new Set(), slugs = new Set();
    const connectors = new Set(), resources = new Set();
    const stack = [{ key: root, finish: false }];
    while (stack.length) {
        const { key, finish } = stack.pop();
        if (done.has(key))
            continue;
        const manifest = selected.get(key);
        if (!manifest)
            return null;
        if (finish) {
            visiting.delete(key);
            done.add(key);
            for (const connector of manifest.requiredConnectors)
                connectors.add(connector);
            for (const resource of manifest.resources)
                resources.add(resource);
            continue;
        }
        if (visiting.has(key) || !isSkillManifest(manifest) || slugs.has(manifest.slug)
            || !manifest.executors.includes(ctx.executor) || !manifest.platforms.includes(ctx.platform)
            || (!manifest.modelInvocable && (ctx.executor !== 'dsh' || ctx.invocation !== 'user' || key !== root)))
            return null;
        slugs.add(manifest.slug);
        visiting.add(key);
        stack.push({ key, finish: true });
        for (let i = manifest.requiresSkills.length - 1; i >= 0; i--)
            stack.push({ key: manifest.requiresSkills[i], finish: false });
    }
    return { skillIds: [...done], requiredConnectors: [...connectors].sort(), resources: [...resources].sort() };
}
const management = ['list', 'diff', 'begin', 'upload', 'candidate', 'preview', 'review', 'configure', 'fork', 'rollback', 'remove', 'restore', 'track', 'status', 'kind'];
const pull = ['plan', 'download', 'report', 'status'];
export const SKILL_CHANNEL_METHODS = {
    host: ['begin', 'upload', 'candidate', ...pull], node: [...pull, 'inventory'], app: management, admin: management,
    library: ['list', 'diff', 'preview', 'review', 'rollback', 'remove', 'restore', 'kind', 'status', 'health'],
};
const prefixes = { host: '/api/v1/bridge/resources/skills/', node: '/api/v1/bot-nodes/resources/skills/', app: '/api/v1/app/resources/skills/',
    admin: '/api/v1/admin/resources/skills/', library: '/api/v1/bridge/resources/skills/library/' };
export function skillMethodForPath(channel, path) {
    if (!Object.hasOwn(prefixes, channel))
        return null;
    return SKILL_CHANNEL_METHODS[channel].find(method => path === `${prefixes[channel]}${method}`) ?? null;
}
/** Library previews: only actions a personal library uses. Grants, targets, forks and upstream tracking stay hidden. */
const libraryActions = ['publish', 'reject', 'rollback', 'remove', 'restore', 'kind'];
const edit = { operationId, expectedRevision: platformInteger };
const track = { skillId, upstreamReleaseId: releaseId, decision: oneOf('ignore', 'adopt') };
const config = { skillId, grants: unique(isSkillGrant, x => x.subjectId), targets, publishMode: oneOf('confirm', 'auto') };
const chunk = v => typeof v === 'string' && v.length <= Math.ceil(SKILL_MAX_CHUNK_BYTES * 4 / 3)
    && isPlatformBase64url(v, Math.floor(v.length * 3 / 4));
const cursor = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
function optional(value, fields) {
    return Object.fromEntries(Object.entries(fields).filter(([key]) => Object.hasOwn(value, key)));
}
function removal(v, fields) {
    return platformExact(v, { ...fields, skillId, mode: oneOf('local'), targetId }) || platformExact(v, { ...fields, skillId, mode: oneOf('retire') });
}
export function isSkillReport(value) {
    const base = { operationId, deliveryId, desiredRevision: positive };
    return platformParseData(value, v => {
        if (!v || typeof v !== 'object')
            return false;
        const pending = { ...base, ...optional(v, { releaseId }) };
        return platformExact(v, { ...base, state: oneOf('applied'), releaseId, observedDigest: isSkillDigest })
            || platformExact(v, { ...base, state: oneOf('removed') })
            || platformExact(v, { ...pending, state: oneOf('deferred', 'unknown') })
            || platformExact(v, { ...pending, state: oneOf('failed'), error: x => typeof x === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(x) });
    }) !== null;
}
const isWrite = (m) => typeof m === 'string' && Object.hasOwn(checks, m)
    && !['list', 'diff', 'plan', 'download', 'status', 'inventory', 'health'].includes(m);
const nodeTarget = v => isSkillTarget(v) && v.targetKind === 'node';
const kind = { skillId, executors: unique(oneOf('bot', 'dsh'), undefined, 1), bots: unique(nodeTarget, platformCanonicalJson) };
/** The library channel only retires globally. Per-target uninstall belongs to the multi-user view. */
const libraryRemoval = (v, fields, channel) => channel === 'library' ? platformExact(v, { ...fields, skillId, mode: oneOf('retire') }) : removal(v, fields);
const checks = {
    list: v => platformExact(v, optional(v, { ownerKind, cursor, limit: x => positive(x) && Number(x) <= 50 })),
    diff: v => platformExact(v, { skillId, fromId: versionId, toId: versionId }),
    begin: (v, channel) => {
        const base = { ...edit, totalBytes: positive, bundleDigest: isSkillDigest };
        return platformExact(v, { ...base, skillId }) || (v.expectedRevision === 0 && platformExact(v, { ...base,
            newSkill: x => isSkillNew(x) && (channel !== 'host' || (x.ownerKind === 'personal' && x.targets.length === 1 && x.targets[0].targetKind === 'host')) }));
    },
    upload: v => platformExact(v, { operationId, uploadId, offset: platformInteger, chunk, chunkDigest: isSkillDigest }),
    candidate: v => platformExact(v, { ...edit, ...optional(v, { baseReleaseId: releaseId }), uploadId, manifest: isSkillManifest, manifestDigest: isSkillDigest }),
    preview: (v, channel) => platformExact(v, { ...edit, action: x => oneOf('publish', 'reject', 'configure', 'rollback', 'remove', 'restore', 'track', 'kind')(x)
            && (channel !== 'library' || libraryActions.includes(x)), change: x => {
            switch (v.action) {
                case 'configure': return platformExact(x, config);
                case 'rollback': return platformExact(x, { skillId, releaseId });
                case 'remove':
                case 'restore': return libraryRemoval(x, {}, channel);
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
export function parseSkillRequest(channel, method, value) {
    if (!Object.hasOwn(SKILL_CHANNEL_METHODS, channel) || !SKILL_CHANNEL_METHODS[channel].includes(method))
        return null;
    return platformParseData(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
        && checks[method](v, channel) && utf8(platformCanonicalJson(v)).length <= PLATFORM_MAX_HTTP_BODY_BYTES);
}
export function isSkillRequest(channel, method, value) {
    return parseSkillRequest(channel, method, value) !== null;
}
const capped = (check, max) => v => Array.isArray(v) && v.length <= max && check(v);
const each = (check) => v => Array.isArray(v) && v.every(item => check(item));
const errorCode = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const summaryCandidate = v => !!v && typeof v === 'object' && platformExact(v, { ...optional(v, { baseReleaseId: releaseId }),
    candidateId, state: oneOf('pending', 'conflict'), version: isSkillVersion });
const install = v => !!v && typeof v === 'object' && platformExact(v, {
    ...optional(v, { desiredReleaseId: releaseId, desiredVersion: isSkillVersion, action: oneOf('install', 'rollback', 'remove'),
        appliedReleaseId: releaseId, appliedVersion: isSkillVersion, appliedRevision: platformInteger, observedDigest: isSkillDigest, error: errorCode }),
    target: isSkillTarget, desiredRevision: platformInteger,
    state: oneOf('pending', 'deferred', 'applied', 'failed', 'unknown', 'removed', 'revoked', 'conflict'),
});
const releaseSummary = v => platformExact(v, { releaseId, version: isSkillVersion, createdAt: platformInteger });
const upstream = v => platformExact(v, { state: oneOf('current', 'available', 'ignored'), releaseId, version: isSkillVersion, modified: bool })
    || platformExact(v, { state: oneOf('unavailable'), modified: bool });
const removalRecord = v => !!v && typeof v === 'object' && platformExact(v, {
    ...optional(v, { target: isSkillTarget, restoredAt: platformInteger, restoreRevision: platformInteger }),
    mode: oneOf('local', 'retire'), revision: platformInteger, removedAt: platformInteger,
});
const summary = v => !!v && typeof v === 'object' && platformExact(v, {
    ...optional(v, {
        role: oneOf('use', 'suggest', 'maintain'), candidates: capped(unique(summaryCandidate, x => x.candidateId), 200),
        currentReleaseId: releaseId, upstreamId: skillId, baseReleaseId: releaseId, currentVersion: isSkillVersion,
        grants: capped(config.grants, 500), targets: capped(targets, 500), installs: capped(each(install), 500),
        retiredRevision: platformInteger, canFork: bool, releases: capped(unique(releaseSummary, x => x.releaseId), 50),
        upstream, removals: capped(each(removalRecord), 50),
    }),
    ...metadata, ownerKind, ownerId: x => x === 'platform' || isPlatformAccountId(x),
    skillId, revision: platformInteger, publishMode: oneOf('confirm', 'auto'),
});
const libraryConfigState = oneOf('disabled', 'invalid', 'valid');
const libraryConfigIssue = oneOf('private-root-missing', 'user-root-not-absolute', 'root-overlap', 'platform-plane-missing', 'control-disabled');
const libraryGatewayState = oneOf('unknown', 'supported', 'unsupported', 'offline');
const libraryCode = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const libraryCounts = v => platformExact(v, {
    managed: platformInteger, conflict: platformInteger, unmanaged: platformInteger, excluded: platformInteger,
});
function libraryHealthFields(v) {
    return {
        ...optional(v, { configIssue: libraryConfigIssue, paused: libraryCode, toolIssue: libraryCode, skillsCount: libraryCounts }),
        enabled: bool, configState: libraryConfigState, platformControlEnabled: bool, takenOver: bool,
        gateway: libraryGatewayState, revoked: bool, toolRegistered: bool, approvalHookRegistered: bool,
        nextAction: libraryCode, reportedAt: platformInteger,
    };
}
export function isSkillLibraryHealthReport(value) {
    return platformParseData(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
        && platformExact(v, libraryHealthFields(v))) !== null;
}
export function isSkillLibraryHostHealth(value) {
    return platformParseData(value, v => !!v && typeof v === 'object' && !Array.isArray(v)
        && platformExact(v, { ...libraryHealthFields(v), hostId })) !== null;
}
const listResponse = v => !!v && typeof v === 'object' && platformExact(v, {
    ...optional(v, { nextCursor: cursor, library: x => x === true,
        hostsHealth: capped(unique(isSkillLibraryHostHealth, x => x.hostId), 64) }),
    items: capped(unique(summary, x => x.skillId), 50),
});
export function isSkillSummary(value) {
    return platformParseData(value, summary) !== null;
}
/** One page of `list`: at most 50 exact summaries with distinct skill IDs. */
export function isSkillListResponse(value) {
    return platformParseData(value, listResponse) !== null;
}
export const SKILL_MAX_INVENTORY_ITEMS = 200;
const inventoryItem = v => platformExact(v, { ...metadata, skillId, accountId: isPlatformAccountId, version: isSkillVersion,
    requiredConnectors: isBotSkillRequiredConnectors,
    bots: capped(unique(x => platformExact(x, { botId: isBotId, spaceId: id('space') }), platformCanonicalJson), 64),
    hosts: capped(unique(x => platformExact(x, { hostId, installed: bool }), x => x.hostId), 64) });
export function isSkillInventoryResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        items: capped(unique(inventoryItem, x => x.skillId), SKILL_MAX_INVENTORY_ITEMS)
    })) !== null;
}
const configuration = x => platformExact(x, config);
const snapshot = x => platformExact(x, manifestFields);
const fileChanges = unique(x => platformExact(x, { path: filePath, change: oneOf('added', 'modified', 'removed') }), x => x.path);
const threeWay = x => !!x && typeof x === 'object' && platformExact(x, { ...optional(x, { baseId: versionId }),
    theirsId: versionId, oursId: versionId, theirs: fileChanges, ours: fileChanges });
const diff = v => !!v && typeof v === 'object' && platformExact(v, {
    ...optional(v, { before: snapshot, after: snapshot, targets, threeWay,
        configuration: x => platformExact(x, { previous: configuration, proposed: configuration }),
        dependencies: unique(x => platformExact(x, { skillId, releaseId, revision: positive }), x => x.skillId),
    }),
    files: fileChanges,
    scopeChanges: unique(oneOf('grants', 'targets', 'dependencies', 'publishMode', 'executors', 'resources', 'scripts', 'metadata', 'connectors', 'platforms', 'modelInvocable')),
});
const revision = { revision: platformInteger };
const resultChecks = {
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
    track: v => platformExact(v, { ...revision, state: oneOf('ignored') }) || platformExact(v, { ...revision, state: oneOf('adopted'), ...optional(v, { releaseId }) }),
    report: v => platformExact(v, revision),
    kind: v => platformExact(v, { ...revision, ...optional(v, { releaseId }) }),
};
const writeResult = (method, value) => isWrite(method) && resultChecks[method](value);
/** The exact result of one write method, as returned directly or wrapped in a receipt. */
export function isSkillWriteResult(method, value) {
    return platformParseData(value, v => writeResult(method, v)) !== null;
}
export function isSkillReceipt(value) {
    return platformParseData(value, v => platformExact(v, { method: isWrite, operationId, parameterDigest: isSkillDigest,
        result: x => writeResult(v.method, x) })) !== null;
}
export function isSkillStatus(value, request) {
    return platformExact(value, { state: oneOf('pending', 'unknown', 'cancelled') })
        || platformExact(value, { state: oneOf('failed'), error: oneOf(...PLATFORM_ERROR_CODES, 'scope/denied', 'capability/unavailable', 'target/changed', 'result/unknown') })
        || platformExact(value, { state: oneOf('succeeded'), receipt: x => isSkillReceipt(x) && x.method === request.method && x.operationId === request.operationId });
}
