/** Exclusive mobile/v3 read of already-loaded sessions. No reports, arguments or session paths. */
export const CAP_SESSION_TIMELINE_OVERVIEW = 'session/timeline/overview/get';
export const TIMELINE_OVERVIEW_LIMIT = 20;
export const MAX_SUBAGENT_TEXT = 16_000;
function record(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function text(v, max = 256) { return typeof v === 'string' && !!v.trim() && v.length <= max; }
function id(v) { return text(v, 80) && v.trim() === v; }
function sessionId(v) { return text(v) && v.trim() === v && !/[\u0000-\u001f\u007f]/u.test(v); }
export function isSessionTimelineOverviewArgs(v) {
    return record(v) && Object.keys(v).length === 1 && Array.isArray(v.sessionIds) && v.sessionIds.length > 0 &&
        v.sessionIds.length <= TIMELINE_OVERVIEW_LIMIT && [...v.sessionIds].every(sessionId) && new Set(v.sessionIds).size === v.sessionIds.length;
}
export function isSessionTimelineOverviewValue(v, requested) {
    if (!record(v) || Object.keys(v).length !== 1 || !Array.isArray(v.items) || v.items.length > TIMELINE_OVERVIEW_LIMIT)
        return false;
    const remaining = new Set(requested);
    return [...v.items].every(row => record(row) && Object.keys(row).length === 7 && sessionId(row.sessionId) && remaining.delete(row.sessionId)
        && id(row.treeId) && sessionId(row.treeId) && text(row.step, 120) && !/[\u0000-\u001f\u007f]/u.test(row.step)
        && (row.status === 'active' || row.status === 'paused' || row.status === 'pending' || row.status === 'blocked')
        && typeof row.progressBps === 'number' && Number.isInteger(row.progressBps) && row.progressBps >= 0 && row.progressBps < 10000
        && typeof row.completed === 'number' && Number.isSafeInteger(row.completed) && row.completed >= 0
        && typeof row.total === 'number' && Number.isSafeInteger(row.total) && row.total > row.completed);
}
function priority(v) { return v === null || v === 'P0' || v === 'P1' || v === 'P2' || v === 'P3'; }
function time(v) { return typeof v === 'number' && v >= 0 && v <= 8.64e15; }
function target(v) {
    if (!record(v))
        return false;
    if (v.kind === 'report')
        return id(v.report) && Object.keys(v).length === 2;
    return id(v.tree) && (v.kind === 'tree' ? Object.keys(v).length === 2 : v.kind === 'task' && id(v.task) && Object.keys(v).length === 3);
}
function write(v) {
    return text(v.sessionId) && typeof v.operationId === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(v.operationId);
}
export function isTimelineAction(v) {
    if (!record(v))
        return false;
    if (v.action === 'priority')
        return id(v.tree) && id(v.task) && priority(v.priority);
    return target(v.target) && text(v.text, 4000) && (v.action === 'annotate' ||
        (v.action === 'control' && v.target.kind !== 'report' && (v.intent === 'pause' || v.intent === 'resume')));
}
export function isSessionTimelineUpdateArgs(v) {
    return record(v) && write(v) && isTimelineAction(v) && Object.keys(v).length === (v.action === 'annotate' ? 5 : 6);
}
export function isSessionTeamUpdateArgs(v) {
    return record(v) && write(v) && typeof v.enabled === 'boolean' && Object.keys(v).length === 3;
}
export function isSessionActivitySendArgs(v) {
    return record(v) && write(v) && text(v.childSessionId) && v.childSessionId !== v.sessionId && text(v.text, MAX_SUBAGENT_TEXT) && Object.keys(v).length === 4;
}
export function isSessionActivitySendValue(v) {
    return record(v) && text(v.sessionId) && text(v.childSessionId) && v.sessionId !== v.childSessionId && text(v.messageId);
}
export function isSessionTeamValue(v) {
    return record(v) && text(v.sessionId) && typeof v.enabled === 'boolean';
}
function validTask(t) {
    return record(t) && id(t.id) && (t.parent === null || id(t.parent)) && text(t.title, 120) && typeof t.description === 'string' &&
        typeof t.status === 'string' && ['pending', 'active', 'paused', 'blocked', 'done', 'retired'].includes(t.status) &&
        Array.isArray(t.done) && t.done.length === 2 && t.done.every(Number.isFinite) && t.done[0] >= 0 && t.done[1] > 0 &&
        Number.isFinite(t.timeShare) && typeof t.timeShare === 'number' && t.timeShare > 0 && typeof t.note === 'string' &&
        typeof t.details === 'string' && priority(t.priority) && time(t.createdAt) && time(t.updatedAt);
}
function validTree(t) {
    if (!record(t) || !id(t.id) || !text(t.title, 120) || typeof t.description !== 'string' || !time(t.createdAt) ||
        !Array.isArray(t.tasks) || !t.tasks.every(validTask))
        return false;
    const parents = new Map(t.tasks.map(task => [task.id, task.parent]));
    if (parents.size !== t.tasks.length)
        return false;
    const seen = new Set();
    for (const task of t.tasks) {
        const path = new Set();
        let current = task.id;
        while (current !== null && !seen.has(current)) {
            if (path.has(current) || !parents.has(current))
                return false;
            path.add(current);
            current = parents.get(current);
        }
        for (const key of path)
            seen.add(key);
    }
    return true;
}
function validAnnotation(v) {
    if (!record(v) || !id(v.id) || !target(v.target) || !text(v.text, 4000) || !time(v.createdAt))
        return false;
    if (v.reply !== null && !(record(v.reply) && text(v.reply.text, 4000) && time(v.reply.createdAt)))
        return false;
    const c = v.control;
    return c === undefined || (v.target.kind !== 'report' && record(c) && (c.action === 'pause' || c.action === 'resume') &&
        (c.delivery === 'sending' || c.delivery === 'accepted' || c.delivery === 'unknown') &&
        (c.outcome === null || (record(c.outcome) && time(c.outcome.at) && typeof c.outcome.status === 'string' &&
            ['applied', 'completed', 'unavailable', 'answered', 'superseded'].includes(c.outcome.status))));
}
function validReport(r) {
    if (!record(r) || !id(r.id) || !time(r.start) || !time(r.end) || r.start >= r.end || !record(r.summary))
        return false;
    const s = r.summary;
    return typeof r.level === 'number' && Number.isInteger(r.level) && r.level >= 0 && r.level <= 4 &&
        (r.source === 'model' || r.source === 'no-activity') && Array.isArray(r.children) && r.children.every(id) &&
        [s.progress, s.uncertainties, s.userActions].every(group => Array.isArray(group) && group.every(line => text(line, 600))) &&
        Array.isArray(s.progress) && s.progress.length > 0;
}
export function isSessionTimelineValue(v) {
    return record(v) && text(v.sessionId) && typeof v.enabled === 'boolean' && (v.error === null || typeof v.error === 'string') &&
        (v.activeTreeId === null || id(v.activeTreeId)) && (v.truncated === undefined || typeof v.truncated === 'boolean') &&
        (v.notification === undefined || v.notification === 'accepted' || v.notification === 'unknown') &&
        (v.periodsMs === undefined || (Array.isArray(v.periodsMs) && v.periodsMs.length <= 5 && v.periodsMs.every(p => Number.isSafeInteger(p) && p > 0))) &&
        Array.isArray(v.trees) && v.trees.every(validTree) && Array.isArray(v.annotations) && v.annotations.every(validAnnotation) &&
        Array.isArray(v.reports) && v.reports.every(validReport);
}
