/**
 * Workbench Forge code review protocol (CET-086 Phase 1: read-only PR/MR browsing,
 * per-file diff reading, and many-to-many DSH session binding via ctx.forge / ctx.forgeSession).
 */
import { BridgeError } from "./errors.js";
import { TURN_DIFF_LIMITS, isTurnDiffPath, parseTurnDiffPatch } from "./turn-diff.js";
/** Optional capability negotiated only for exclusive host owners when DSH Forge is loaded. */
export const CAP_FORGE_REVIEW = "forge/review/v1";
export const FORGE_METHODS = [
    "forge/list",
    "forge/detail",
    "forge/diff/files",
    "forge/diff/patch",
    "forge/session/bindings",
    "forge/session/link",
    "forge/session/unlink",
];
export const FORGE_LIMITS = {
    maxUrlChars: 2048,
    maxListItems: 100,
    defaultListItems: 50,
    maxDiffFiles: TURN_DIFF_LIMITS.files,
    maxPatchLines: TURN_DIFF_LIMITS.patchLines,
    maxPatchBytes: TURN_DIFF_LIMITS.patchBytes,
    maxDescriptionChars: 64 * 1024,
    maxActivityItems: 100,
    maxChecks: 100,
    maxReviewers: 50,
    maxLabels: 50,
    maxLinkedSessions: 50,
    maxInlineThreadsPerFile: 50,
    maxInlineCommentsPerThread: 30,
    maxHostEntries: 32,
    maxSessionBindings: 200,
};
const VALID_FILTERS = new Set(["all", "mergeable", "authored", "involved"]);
const VALID_CATEGORIES = new Set(["mergeable", "authored", "involved"]);
const VALID_STATES = new Set(["open", "closed", "merged"]);
const VALID_CHECKS_ROLLUP = new Set(["none", "pending", "success", "failure"]);
const VALID_CHECK_STATES = new Set(["pending", "success", "failure", "neutral", "skipped", "cancelled"]);
const VALID_MERGEABILITY = new Set(["mergeable", "conflicting", "unknown"]);
const VALID_REVIEW_DECISION = new Set(["approved", "changes-requested", "review-required", "none"]);
const VALID_REVIEW_VERDICT = new Set(["approved", "changes-requested", "commented", "dismissed"]);
const VALID_ORIGINS = new Set(["created", "referenced", "discovered", "tracked"]);
const VALID_DIFF_STATUSES = new Set(["added", "deleted", "modified", "renamed"]);
const VALID_READINESS = new Set(["ready", "unauthenticated", "tool-missing", "unavailable"]);
const FORGE_FAMILY_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,253}[a-z0-9])?(?::[0-9]{1,5})?$/;
const SHA_RE = /^[0-9a-fA-F]{4,64}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
function asRecord(input) {
    return input !== null && typeof input === "object" && !Array.isArray(input) ? input : undefined;
}
function isNonNegInt(input) {
    return typeof input === "number" && Number.isSafeInteger(input) && input >= 0;
}
function isPosInt(input) {
    return typeof input === "number" && Number.isSafeInteger(input) && input >= 1;
}
function isCleanString(input, maxLen = 512, allowEmpty = false) {
    return typeof input === "string"
        && (allowEmpty ? input.length >= 0 : input.length > 0)
        && input.length <= maxLen
        && !CONTROL_CHAR_RE.test(input);
}
function isSessionId(input) {
    return isCleanString(input, 256, false);
}
export function isForgeMethod(method) {
    return FORGE_METHODS.includes(method);
}
/** Validate an http(s) change-request URL without control chars or inline credentials. */
export function isForgeChangeRequestUrl(input) {
    if (typeof input !== "string" || input.length === 0 || input.length > FORGE_LIMITS.maxUrlChars || CONTROL_CHAR_RE.test(input)) {
        return false;
    }
    try {
        const parsed = new URL(input);
        return (parsed.protocol === "https:" || parsed.protocol === "http:")
            && parsed.hostname.length > 0
            && parsed.username === ""
            && parsed.password === "";
    }
    catch {
        return false;
    }
}
/**
 * Deterministic cross-platform canonical identity `<forge>:<host>/<repository>#<number>` in lowercase.
 * Two requests with the same number on different platforms, hosts, or repositories never collide.
 */
export function forgeChangeRequestCanonicalId(key) {
    return `${key.forge.toLowerCase()}:${key.host.toLowerCase()}/${key.repository.toLowerCase()}#${key.number}`;
}
export function forgePrefixForFamily(forge) {
    return forge.toLowerCase() === "gitlab" ? "!" : "#";
}
export function forgeShortRepoName(repository) {
    const trimmed = repository.replace(/\/+$/, "");
    const slash = trimmed.lastIndexOf("/");
    return slash >= 0 ? trimmed.slice(slash + 1) || trimmed : trimmed;
}
export function parseForgeChangeRequestKey(input, errorCode = "protocol/bad-frame") {
    const value = asRecord(input);
    if (!value
        || typeof value.forge !== "string" || !FORGE_FAMILY_RE.test(value.forge.toLowerCase())
        || typeof value.host !== "string" || !HOST_RE.test(value.host.toLowerCase())
        || !isCleanString(value.repository, 512) || value.repository.startsWith("/") || value.repository.endsWith("/")
        || !isPosInt(value.number)
        || !isForgeChangeRequestUrl(value.url)) {
        throw new BridgeError(errorCode, "invalid forge change request key");
    }
    return {
        forge: value.forge.toLowerCase(),
        host: value.host.toLowerCase(),
        repository: value.repository,
        number: value.number,
        url: value.url,
    };
}
export function parseForgeListArgs(input) {
    if (input === undefined)
        return {};
    const value = asRecord(input);
    const allowed = ["filter", "refresh", "limit"];
    if (!value || Object.keys(value).some((k) => !allowed.includes(k))) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/list args");
    }
    if (value.filter !== undefined && (typeof value.filter !== "string" || !VALID_FILTERS.has(value.filter))) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/list filter");
    }
    if (value.refresh !== undefined && typeof value.refresh !== "boolean") {
        throw new BridgeError("protocol/args-invalid", "invalid forge/list refresh");
    }
    if (value.limit !== undefined && (!isPosInt(value.limit) || value.limit > FORGE_LIMITS.maxListItems)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/list limit");
    }
    return {
        ...(value.filter === undefined ? {} : { filter: value.filter }),
        ...(value.refresh === undefined ? {} : { refresh: value.refresh }),
        ...(value.limit === undefined ? {} : { limit: value.limit }),
    };
}
export function parseForgeDetailArgs(input) {
    const value = asRecord(input);
    const allowed = ["url", "refresh"];
    if (!value || Object.keys(value).some((k) => !allowed.includes(k)) || !isForgeChangeRequestUrl(value.url)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/detail args");
    }
    if (value.refresh !== undefined && typeof value.refresh !== "boolean") {
        throw new BridgeError("protocol/args-invalid", "invalid forge/detail refresh");
    }
    return {
        url: value.url,
        ...(value.refresh === undefined ? {} : { refresh: value.refresh }),
    };
}
export function parseForgeDiffFilesArgs(input) {
    const value = asRecord(input);
    const allowed = ["url", "headSha"];
    if (!value || Object.keys(value).some((k) => !allowed.includes(k)) || !isForgeChangeRequestUrl(value.url)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/diff/files args");
    }
    if (value.headSha !== undefined && (typeof value.headSha !== "string" || !SHA_RE.test(value.headSha))) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/diff/files headSha");
    }
    return {
        url: value.url,
        ...(value.headSha === undefined ? {} : { headSha: value.headSha }),
    };
}
export function parseForgeDiffPatchArgs(input) {
    const value = asRecord(input);
    const allowed = ["url", "path", "headSha"];
    if (!value
        || Object.keys(value).some((k) => !allowed.includes(k))
        || !isForgeChangeRequestUrl(value.url)
        || !isTurnDiffPath(value.path)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/diff/patch args");
    }
    if (value.headSha !== undefined && (typeof value.headSha !== "string" || !SHA_RE.test(value.headSha))) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/diff/patch headSha");
    }
    return {
        url: value.url,
        path: value.path,
        ...(value.headSha === undefined ? {} : { headSha: value.headSha }),
    };
}
export function parseForgeSessionBindingsArgs(input) {
    if (input === undefined)
        return {};
    const value = asRecord(input);
    if (!value || Object.keys(value).some((k) => k !== "sessionId")) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/session/bindings args");
    }
    if (value.sessionId !== undefined && !isSessionId(value.sessionId)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge/session/bindings sessionId");
    }
    return value.sessionId === undefined ? {} : { sessionId: value.sessionId };
}
export function parseForgeSessionLinkArgs(input) {
    const value = asRecord(input);
    if (!value
        || Object.keys(value).some((k) => k !== "sessionId" && k !== "url")
        || !isSessionId(value.sessionId)
        || !isForgeChangeRequestUrl(value.url)) {
        throw new BridgeError("protocol/args-invalid", "invalid forge session link args");
    }
    return { sessionId: value.sessionId, url: value.url };
}
function parseLinkedSession(input) {
    const value = asRecord(input);
    if (!value
        || !isSessionId(value.sessionId)
        || typeof value.origin !== "string" || !VALID_ORIGINS.has(value.origin)
        || (value.title !== undefined && !isCleanString(value.title, 512, true))
        || (value.workspaceId !== undefined && !isCleanString(value.workspaceId, 256))
        || (value.workspaceTitle !== undefined && !isCleanString(value.workspaceTitle, 256, true))
        || (value.updatedAt !== undefined && !isNonNegInt(value.updatedAt))) {
        throw new BridgeError("protocol/bad-frame", "invalid forge linked session");
    }
    return {
        sessionId: value.sessionId,
        origin: value.origin,
        ...(value.title === undefined ? {} : { title: value.title }),
        ...(value.workspaceId === undefined ? {} : { workspaceId: value.workspaceId }),
        ...(value.workspaceTitle === undefined ? {} : { workspaceTitle: value.workspaceTitle }),
        ...(value.updatedAt === undefined ? {} : { updatedAt: value.updatedAt }),
    };
}
export function parseForgeListValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/list response");
    if (!value || !Array.isArray(value.items) || value.items.length > FORGE_LIMITS.maxListItems || !Array.isArray(value.hosts) || value.hosts.length > FORGE_LIMITS.maxHostEntries || !isNonNegInt(value.fetchedAt)) {
        throw invalid();
    }
    const counts = asRecord(value.counts);
    if (!counts || !isNonNegInt(counts.all) || !isNonNegInt(counts.mergeable) || !isNonNegInt(counts.authored) || !isNonNegInt(counts.involved)) {
        throw invalid();
    }
    if (value.partial !== undefined && typeof value.partial !== "boolean")
        throw invalid();
    const seenIds = new Set();
    const items = value.items.map((entry) => {
        const row = asRecord(entry);
        if (!row)
            throw invalid();
        const key = parseForgeChangeRequestKey(row.key, "protocol/bad-frame");
        const cid = forgeChangeRequestCanonicalId(key);
        if (seenIds.has(cid))
            throw invalid();
        seenIds.add(cid);
        if (!isCleanString(row.shortRepo, 256)
            || (row.prefix !== "#" && row.prefix !== "!")
            || typeof row.title !== "string" || row.title.length > 1024
            || typeof row.state !== "string" || !VALID_STATES.has(row.state)
            || typeof row.draft !== "boolean"
            || (row.author !== null && !isCleanString(row.author, 256))
            || typeof row.headSha !== "string" || row.headSha.length > 64
            || typeof row.checksRollup !== "string" || !VALID_CHECKS_ROLLUP.has(row.checksRollup)
            || typeof row.reviewDecision !== "string" || !VALID_REVIEW_DECISION.has(row.reviewDecision)
            || typeof row.mergeability !== "string" || !VALID_MERGEABILITY.has(row.mergeability)
            || !Array.isArray(row.categories) || row.categories.some((c) => typeof c !== "string" || !VALID_CATEGORIES.has(c))
            || !Array.isArray(row.linkedSessionIds) || row.linkedSessionIds.length > FORGE_LIMITS.maxLinkedSessions || row.linkedSessionIds.some((id) => !isSessionId(id))
            || !isCleanString(row.updatedAt, 64)) {
            throw invalid();
        }
        return {
            key,
            shortRepo: row.shortRepo,
            prefix: row.prefix,
            title: row.title,
            state: row.state,
            draft: row.draft,
            author: row.author,
            ...(typeof row.headBranch === "string" && isCleanString(row.headBranch, 256) ? { headBranch: row.headBranch } : {}),
            ...(typeof row.baseBranch === "string" && isCleanString(row.baseBranch, 256) ? { baseBranch: row.baseBranch } : {}),
            headSha: row.headSha,
            checksRollup: row.checksRollup,
            reviewDecision: row.reviewDecision,
            mergeability: row.mergeability,
            ...(typeof row.mergeReady === "boolean" ? { mergeReady: row.mergeReady } : {}),
            ...(isNonNegInt(row.additions) ? { additions: row.additions } : {}),
            ...(isNonNegInt(row.deletions) ? { deletions: row.deletions } : {}),
            ...(isNonNegInt(row.approvalsApproved) ? { approvalsApproved: row.approvalsApproved } : {}),
            ...(isNonNegInt(row.approvalsTotal) ? { approvalsTotal: row.approvalsTotal } : {}),
            ...(isNonNegInt(row.commentsCount) ? { commentsCount: row.commentsCount } : {}),
            ...(isNonNegInt(row.unresolvedThreads) ? { unresolvedThreads: row.unresolvedThreads } : {}),
            categories: [...new Set(row.categories)],
            linkedSessionIds: [...new Set(row.linkedSessionIds)],
            updatedAt: row.updatedAt,
            ...(typeof row.createdAt === "string" && isCleanString(row.createdAt, 64) ? { createdAt: row.createdAt } : {}),
        };
    });
    const hosts = value.hosts.map((entry) => {
        const row = asRecord(entry);
        if (!row
            || typeof row.forge !== "string" || !FORGE_FAMILY_RE.test(row.forge.toLowerCase())
            || typeof row.host !== "string" || !HOST_RE.test(row.host.toLowerCase())
            || typeof row.state !== "string" || !VALID_READINESS.has(row.state)) {
            throw invalid();
        }
        return {
            forge: row.forge.toLowerCase(),
            host: row.host.toLowerCase(),
            ...(typeof row.label === "string" && isCleanString(row.label, 128) ? { label: row.label } : {}),
            state: row.state,
            ...(typeof row.message === "string" && row.message.length <= 512 ? { message: row.message } : {}),
        };
    });
    return {
        items,
        counts: {
            all: counts.all,
            mergeable: counts.mergeable,
            authored: counts.authored,
            involved: counts.involved,
        },
        hosts,
        fetchedAt: value.fetchedAt,
        ...(value.partial === undefined ? {} : { partial: value.partial }),
    };
}
export function parseForgeDetailValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/detail response");
    if (!value)
        throw invalid();
    const key = parseForgeChangeRequestKey(value.key, "protocol/bad-frame");
    if (!isCleanString(value.shortRepo, 256)
        || (value.prefix !== "#" && value.prefix !== "!")
        || typeof value.title !== "string" || value.title.length > 1024
        || typeof value.state !== "string" || !VALID_STATES.has(value.state)
        || typeof value.draft !== "boolean"
        || (value.author !== null && !isCleanString(value.author, 256))
        || !isCleanString(value.headBranch, 256, true)
        || !isCleanString(value.baseBranch, 256, true)
        || typeof value.headSha !== "string" || value.headSha.length > 64
        || !isNonNegInt(value.additions)
        || !isNonNegInt(value.deletions)
        || typeof value.mergeability !== "string" || !VALID_MERGEABILITY.has(value.mergeability)
        || typeof value.mergeReady !== "boolean"
        || typeof value.reviewDecision !== "string" || !VALID_REVIEW_DECISION.has(value.reviewDecision)
        || typeof value.checksRollup !== "string" || !VALID_CHECKS_ROLLUP.has(value.checksRollup)
        || !Array.isArray(value.checks) || value.checks.length > FORGE_LIMITS.maxChecks
        || !Array.isArray(value.reviewers) || value.reviewers.length > FORGE_LIMITS.maxReviewers
        || !isNonNegInt(value.unresolvedThreads)
        || typeof value.description !== "string" || value.description.length > FORGE_LIMITS.maxDescriptionChars
        || !Array.isArray(value.labels) || value.labels.length > FORGE_LIMITS.maxLabels
        || !Array.isArray(value.activity) || value.activity.length > FORGE_LIMITS.maxActivityItems
        || !Array.isArray(value.linkedSessions) || value.linkedSessions.length > FORGE_LIMITS.maxLinkedSessions
        || !isCleanString(value.updatedAt, 64)
        || !isNonNegInt(value.fetchedAt)) {
        throw invalid();
    }
    const checks = value.checks.map((entry) => {
        const row = asRecord(entry);
        if (!row || !isCleanString(row.name, 512) || typeof row.state !== "string" || !VALID_CHECK_STATES.has(row.state)) {
            throw invalid();
        }
        return {
            name: row.name,
            state: row.state,
            ...(row.workflow === undefined || row.workflow === null || isCleanString(row.workflow, 256, true) ? { workflow: row.workflow } : {}),
            ...(row.url === null || isForgeChangeRequestUrl(row.url) ? { url: row.url } : {}),
            ...(row.startedAt === null || isCleanString(row.startedAt, 64) ? { startedAt: row.startedAt } : {}),
            ...(row.completedAt === null || isCleanString(row.completedAt, 64) ? { completedAt: row.completedAt } : {}),
        };
    });
    const reviewers = value.reviewers.map((entry) => {
        const row = asRecord(entry);
        if (!row
            || (row.kind !== "user" && row.kind !== "bot" && row.kind !== "team")
            || !isCleanString(row.login, 256)
            || typeof row.requested !== "boolean"
            || typeof row.codeOwner !== "boolean"
            || (row.verdict !== null && (typeof row.verdict !== "string" || !VALID_REVIEW_VERDICT.has(row.verdict)))) {
            throw invalid();
        }
        return {
            kind: row.kind,
            login: row.login,
            requested: row.requested,
            codeOwner: row.codeOwner,
            verdict: row.verdict,
        };
    });
    const labels = value.labels.map((entry) => {
        const row = asRecord(entry);
        if (!row || !isCleanString(row.name, 128) || (row.color !== null && (typeof row.color !== "string" || !/^[0-9a-fA-F]{6}$/.test(row.color)))) {
            throw invalid();
        }
        return { name: row.name, color: row.color };
    });
    const activity = value.activity.map((entry) => {
        const row = asRecord(entry);
        if (!row || !isCleanString(row.at, 64) || (row.actor !== null && !isCleanString(row.actor, 256))) {
            throw invalid();
        }
        if (row.kind === "comment") {
            if (typeof row.body !== "string" || row.body.length > FORGE_LIMITS.maxDescriptionChars)
                throw invalid();
            return {
                kind: "comment",
                at: row.at,
                actor: row.actor,
                body: row.body,
                ...(row.url === null || isForgeChangeRequestUrl(row.url) ? { url: row.url } : {}),
            };
        }
        if (row.kind === "review") {
            if (typeof row.verdict !== "string" || !VALID_REVIEW_VERDICT.has(row.verdict)
                || typeof row.body !== "string" || row.body.length > FORGE_LIMITS.maxDescriptionChars
                || !isNonNegInt(row.comments)) {
                throw invalid();
            }
            return {
                kind: "review",
                at: row.at,
                actor: row.actor,
                verdict: row.verdict,
                body: row.body,
                comments: row.comments,
                ...(row.url === null || isForgeChangeRequestUrl(row.url) ? { url: row.url } : {}),
            };
        }
        if (row.kind === "commit") {
            if (!isCleanString(row.sha, 64) || typeof row.title !== "string" || row.title.length > 512)
                throw invalid();
            return { kind: "commit", at: row.at, actor: row.actor, sha: row.sha, title: row.title };
        }
        if (row.kind === "event") {
            if (typeof row.summary !== "string" || row.summary.length > 512)
                throw invalid();
            return { kind: "event", at: row.at, actor: row.actor, summary: row.summary };
        }
        throw invalid();
    });
    const linkedSessions = value.linkedSessions.map(parseLinkedSession);
    return {
        key,
        shortRepo: value.shortRepo,
        prefix: value.prefix,
        title: value.title,
        state: value.state,
        draft: value.draft,
        author: value.author,
        headBranch: value.headBranch,
        baseBranch: value.baseBranch,
        headSha: value.headSha,
        ...(typeof value.baseSha === "string" && value.baseSha.length <= 64 ? { baseSha: value.baseSha } : {}),
        additions: value.additions,
        deletions: value.deletions,
        mergeability: value.mergeability,
        mergeReady: value.mergeReady,
        reviewDecision: value.reviewDecision,
        checksRollup: value.checksRollup,
        checks,
        ...(typeof value.checksTruncated === "boolean" ? { checksTruncated: value.checksTruncated } : {}),
        reviewers,
        ...(typeof value.reviewersTruncated === "boolean" ? { reviewersTruncated: value.reviewersTruncated } : {}),
        unresolvedThreads: value.unresolvedThreads,
        description: value.description,
        ...(typeof value.descriptionTruncated === "boolean" ? { descriptionTruncated: value.descriptionTruncated } : {}),
        labels,
        activity,
        ...(typeof value.activityTruncated === "boolean" ? { activityTruncated: value.activityTruncated } : {}),
        linkedSessions,
        updatedAt: value.updatedAt,
        ...(typeof value.createdAt === "string" && isCleanString(value.createdAt, 64) ? { createdAt: value.createdAt } : {}),
        ...(value.closedAt === null || (typeof value.closedAt === "string" && isCleanString(value.closedAt, 64)) ? { closedAt: value.closedAt } : {}),
        fetchedAt: value.fetchedAt,
    };
}
export function parseForgeDiffFilesValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/diff/files response");
    if (!value)
        throw invalid();
    const key = parseForgeChangeRequestKey(value.key, "protocol/bad-frame");
    if (typeof value.headSha !== "string" || value.headSha.length > 64
        || !Array.isArray(value.files) || value.files.length > FORGE_LIMITS.maxDiffFiles
        || !isNonNegInt(value.total) || value.total < value.files.length
        || !isNonNegInt(value.added)
        || !isNonNegInt(value.deleted)
        || typeof value.limited !== "boolean"
        || (!value.limited && value.total !== value.files.length)) {
        throw invalid();
    }
    const indexes = new Set();
    const paths = new Set();
    const files = value.files.map((entry) => {
        const row = asRecord(entry);
        if (!row
            || !isNonNegInt(row.index) || indexes.has(row.index)
            || !isTurnDiffPath(row.path) || paths.has(row.path)
            || !isNonNegInt(row.added)
            || !isNonNegInt(row.deleted)
            || typeof row.status !== "string" || !VALID_DIFF_STATUSES.has(row.status)
            || (row.oldPath !== undefined && !isTurnDiffPath(row.oldPath))
            || (row.binary !== undefined && row.binary !== true)
            || (row.oversized !== undefined && row.oversized !== true)
            || (row.isTest !== undefined && typeof row.isTest !== "boolean")
            || (row.threadCount !== undefined && !isNonNegInt(row.threadCount))) {
            throw invalid();
        }
        indexes.add(row.index);
        paths.add(row.path);
        return {
            index: row.index,
            path: row.path,
            added: row.added,
            deleted: row.deleted,
            status: row.status,
            ...(row.oldPath === undefined ? {} : { oldPath: row.oldPath }),
            ...(row.binary ? { binary: true } : {}),
            ...(row.oversized ? { oversized: true } : {}),
            ...(row.isTest === undefined ? {} : { isTest: row.isTest }),
            ...(row.threadCount === undefined ? {} : { threadCount: row.threadCount }),
        };
    });
    return {
        key,
        headSha: value.headSha,
        files,
        total: value.total,
        added: value.added,
        deleted: value.deleted,
        limited: value.limited,
    };
}
export function parseForgeDiffPatchValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/diff/patch response");
    if (!value || typeof value.headSha !== "string" || value.headSha.length > 64 || !isTurnDiffPath(value.path)) {
        throw invalid();
    }
    const patch = parseTurnDiffPatch(value.patch);
    if (!patch)
        throw invalid();
    let threads;
    if (value.threads !== undefined) {
        if (!Array.isArray(value.threads) || value.threads.length > FORGE_LIMITS.maxInlineThreadsPerFile)
            throw invalid();
        threads = value.threads.map((entry) => {
            const row = asRecord(entry);
            if (!row
                || (row.side !== "L" && row.side !== "R")
                || (row.line !== null && !isPosInt(row.line))
                || typeof row.resolved !== "boolean"
                || !Array.isArray(row.comments) || row.comments.length > FORGE_LIMITS.maxInlineCommentsPerThread) {
                throw invalid();
            }
            const comments = row.comments.map((comment) => {
                const c = asRecord(comment);
                if (!c
                    || (c.author !== null && !isCleanString(c.author, 256))
                    || typeof c.body !== "string" || c.body.length > 16 * 1024
                    || !isCleanString(c.createdAt, 64)
                    || (c.pending !== undefined && typeof c.pending !== "boolean")) {
                    throw invalid();
                }
                return {
                    author: c.author,
                    body: c.body,
                    createdAt: c.createdAt,
                    ...(c.pending === undefined ? {} : { pending: c.pending }),
                };
            });
            return { side: row.side, line: row.line, resolved: row.resolved, comments };
        });
    }
    return {
        headSha: value.headSha,
        path: value.path,
        patch,
        ...(threads === undefined ? {} : { threads }),
    };
}
export function parseForgeSessionBindingsValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/session/bindings response");
    if (!value || !Array.isArray(value.sessions) || value.sessions.length > FORGE_LIMITS.maxSessionBindings) {
        throw invalid();
    }
    const sessions = value.sessions.map((entry) => {
        const row = asRecord(entry);
        if (!row || !isSessionId(row.sessionId) || !Array.isArray(row.items) || row.items.length > FORGE_LIMITS.maxLinkedSessions) {
            throw invalid();
        }
        const items = row.items.map((item) => {
            const b = asRecord(item);
            if (!b)
                throw invalid();
            const key = parseForgeChangeRequestKey(b.key, "protocol/bad-frame");
            if (!isCleanString(b.shortRepo, 256)
                || (b.prefix !== "#" && b.prefix !== "!")
                || typeof b.origin !== "string" || !VALID_ORIGINS.has(b.origin)) {
                throw invalid();
            }
            return {
                key,
                shortRepo: b.shortRepo,
                prefix: b.prefix,
                origin: b.origin,
                ...(typeof b.title === "string" && b.title.length <= 1024 ? { title: b.title } : {}),
                ...(typeof b.state === "string" && VALID_STATES.has(b.state) ? { state: b.state } : {}),
                ...(typeof b.draft === "boolean" ? { draft: b.draft } : {}),
                ...(typeof b.checksRollup === "string" && VALID_CHECKS_ROLLUP.has(b.checksRollup) ? { checksRollup: b.checksRollup } : {}),
                ...(typeof b.reviewDecision === "string" && VALID_REVIEW_DECISION.has(b.reviewDecision) ? { reviewDecision: b.reviewDecision } : {}),
                ...(typeof b.mergeability === "string" && VALID_MERGEABILITY.has(b.mergeability) ? { mergeability: b.mergeability } : {}),
                ...(typeof b.mergeReady === "boolean" ? { mergeReady: b.mergeReady } : {}),
                ...(typeof b.updatedAt === "string" && isCleanString(b.updatedAt, 64) ? { updatedAt: b.updatedAt } : {}),
            };
        });
        return { sessionId: row.sessionId, items };
    });
    return { sessions };
}
export function parseForgeSessionLinkValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/session/link response");
    if (!value
        || !isSessionId(value.sessionId)
        || typeof value.origin !== "string" || !VALID_ORIGINS.has(value.origin)
        || !Array.isArray(value.linkedSessions) || value.linkedSessions.length > FORGE_LIMITS.maxLinkedSessions) {
        throw invalid();
    }
    return {
        sessionId: value.sessionId,
        key: parseForgeChangeRequestKey(value.key, "protocol/bad-frame"),
        origin: value.origin,
        linkedSessions: value.linkedSessions.map(parseLinkedSession),
    };
}
export function parseForgeSessionUnlinkValue(input) {
    const value = asRecord(input);
    const invalid = () => new BridgeError("protocol/bad-frame", "invalid forge/session/unlink response");
    if (!value
        || !isSessionId(value.sessionId)
        || !Array.isArray(value.linkedSessions) || value.linkedSessions.length > FORGE_LIMITS.maxLinkedSessions) {
        throw invalid();
    }
    return {
        sessionId: value.sessionId,
        key: parseForgeChangeRequestKey(value.key, "protocol/bad-frame"),
        linkedSessions: value.linkedSessions.map(parseLinkedSession),
    };
}
