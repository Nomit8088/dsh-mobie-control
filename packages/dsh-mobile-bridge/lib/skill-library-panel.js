import { isBotSkillSlug } from '@dsh-mobile/protocol';
const SAFE_CODE = /^[a-z][a-z0-9-]{0,63}$/;
const isCount = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function pickString(value) {
    return typeof value === 'string' && SAFE_CODE.test(value) ? value : undefined;
}
function redactSkillsCount(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    const raw = value;
    if (!isCount(raw.managed) || !isCount(raw.conflict) || !isCount(raw.unmanaged) || !isCount(raw.excluded))
        return undefined;
    return { managed: raw.managed, conflict: raw.conflict, unmanaged: raw.unmanaged, excluded: raw.excluded };
}
function redactLastSync(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    const raw = value;
    const outcome = pickString(raw.outcome);
    if (!isCount(raw.at) || !outcome)
        return undefined;
    const items = Array.isArray(raw.items)
        ? raw.items.flatMap((entry) => {
            if (!entry || typeof entry !== 'object')
                return [];
            const row = entry;
            const status = pickString(row.status);
            if (typeof row.slug !== 'string' || !isBotSkillSlug(row.slug) || !status)
                return [];
            const reason = pickString(row.reason);
            return [{
                    slug: row.slug,
                    status,
                    ...(reason ? { reason } : {}),
                    ...(isCount(row.quietRemainingMs) ? { quietRemainingMs: row.quietRemainingMs } : {}),
                }];
        })
        : [];
    return { at: raw.at, outcome, items };
}
function redactSkills(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((entry) => {
        if (!entry || typeof entry !== 'object')
            return [];
        const raw = entry;
        const status = pickString(raw.status);
        if (typeof raw.slug !== 'string' || !isBotSkillSlug(raw.slug) || !status)
            return [];
        const reason = pickString(raw.reason);
        const notice = raw.notice === 'local-path' ? 'local-path' : undefined;
        return [{
                slug: raw.slug,
                status,
                ...(reason ? { reason } : {}),
                ...(notice ? { notice } : {}),
                ...(typeof raw.modelInvocable === 'boolean' ? { modelInvocable: raw.modelInvocable } : {}),
            }];
    });
}
function redactPanelStatus(value) {
    if (!value || typeof value !== 'object') {
        return {
            enabled: false,
            configState: 'disabled',
            platformControlEnabled: true,
            takenOver: false,
            gateway: 'unknown',
            revoked: false,
            toolRegistered: false,
            approvalHookRegistered: false,
            nextAction: 'enable-library',
            skillsCount: { managed: 0, conflict: 0, unmanaged: 0, excluded: 0 },
            excluded: [],
            skills: [],
        };
    }
    const raw = value;
    const configState = raw.configState === 'valid' || raw.configState === 'invalid' || raw.configState === 'disabled'
        ? raw.configState : (raw.enabled === true ? 'valid' : 'disabled');
    const gateway = raw.gateway === 'supported' || raw.gateway === 'unsupported' || raw.gateway === 'offline' || raw.gateway === 'unknown'
        ? raw.gateway : 'unknown';
    const configIssue = pickString(raw.configIssue);
    const paused = pickString(raw.paused);
    const toolIssue = pickString(raw.toolIssue);
    const nextAction = pickString(raw.nextAction) ?? 'none';
    const skillsCount = redactSkillsCount(raw.skillsCount) ?? { managed: 0, conflict: 0, unmanaged: 0, excluded: 0 };
    const lastSync = redactLastSync(raw.lastSync);
    const excluded = Array.isArray(raw.excluded)
        ? raw.excluded.filter((slug) => typeof slug === 'string' && isBotSkillSlug(slug))
        : [];
    return {
        enabled: raw.enabled === true,
        configState,
        ...(configIssue ? { configIssue } : {}),
        platformControlEnabled: raw.platformControlEnabled !== false,
        takenOver: raw.takenOver === true,
        gateway,
        revoked: raw.revoked === true,
        ...(paused ? { paused } : {}),
        toolRegistered: raw.toolRegistered === true,
        ...(toolIssue ? { toolIssue } : {}),
        approvalHookRegistered: raw.approvalHookRegistered === true,
        nextAction,
        skillsCount,
        excluded,
        skills: redactSkills(raw.skills),
        ...(lastSync ? { lastSync } : {}),
        ...(isCount(raw.reportedAt) ? { reportedAt: raw.reportedAt } : {}),
    };
}
/** Owner-only, read-only health view for the DSH Web settings page. Never exposes paths, tokens, or file contents. */
export function registerSkillLibraryPanel(registry, readStatus) {
    let active = true;
    const dispose = registry.register({
        path: '/api/cetus/skill-library',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(req) {
            const deny = () => new Response(null, { status: 403 });
            if (req.headers.get('content-type') !== 'application/json' || req.headers.get('x-cetus-panel') !== '1')
                return deny();
            if (!active)
                return deny();
            await req.arrayBuffer().catch(() => null);
            return Response.json({ managedSkillLibrary: redactPanelStatus(readStatus()) }, { headers: { 'cache-control': 'no-store' } });
        },
    });
    return async () => {
        active = false;
        await dispose();
    };
}
