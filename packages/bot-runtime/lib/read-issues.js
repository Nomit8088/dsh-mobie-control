import { createHash } from 'node:crypto';
import { BotError } from '@dsh-mobile/protocol';
import { appConnectorAccessForSession } from "./app-connector-access.js";
import { instructionOf } from "./engine/turn-intent.js";
export const issueSource = { serverId: 'gitlab-issues', service: 'issues', label: '缺陷', qualifier: 'GitLab 议题',
    aliases: ['bug', 'bugs', '未关闭缺陷', '没关', '未解决缺陷'] };
const unavailable = () => new BotError('capability/unavailable');
const natural = (id) => Number.isSafeInteger(id) && Number(id) > 0;
/** A list response is not evidence for a count unless both the page metadata and every row agree. */
function completeCount(rows, page, id, label) {
    if (!Array.isArray(rows) || rows.length > 100 || page['x-total'] !== String(rows.length)
        || page['x-total-pages'] !== '1' && !(rows.length === 0 && page['x-total-pages'] === '0')
        || page['x-page'] !== '1' || page['x-per-page'] !== '100' || page['x-next-page'] !== '')
        throw unavailable();
    const ids = new Set(), numbers = new Set();
    for (const row of rows) {
        if (!row || row.project_id !== id || row.state !== 'opened' || !Array.isArray(row.labels) || !row.labels.includes(label)
            || !natural(row.id) || !natural(row.iid) || ids.has(row.id) || numbers.has(row.iid))
            throw unavailable();
        ids.add(row.id);
        numbers.add(row.iid);
    }
    return ids.size;
}
export function issueProviders(ctx, projects, record) {
    const { session, options: { appConnections: apps, admission, ledger }, timeZone } = ctx;
    if (!apps || !projects.length || !timeZone)
        return [];
    const actor = appConnectorAccessForSession(admission, session);
    const names = apps.gitlabNamesForSelection(actor);
    const original = instructionOf(ctx.text).normalize('NFKC');
    const named = names.filter(n => n.alias && original.toLowerCase().includes(n.alias.toLowerCase()));
    const selected = names.length === 1 ? names[0] : named.length === 1 ? named[0] : undefined;
    const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const now = ctx.now(), today = calendar.format(now).slice(0, 10);
    return projects.flatMap(({ grant }) => {
        const instanceId = grant.serverId.slice('gitlab-'.length);
        const { revision, authorizationVersion } = grant;
        const permitted = apps.gitlabReadScope(actor, instanceId, revision);
        if (!permitted?.bugLabel)
            return [];
        const { projectId, path, bugLabel } = permitted;
        const query = { scope: 'all', page: 1, per_page: 100, state: 'opened', labels: bugLabel };
        const digest = createHash('sha256').update(JSON.stringify([session.nodeId, session.accountId, session.botId,
            session.scope.threadId, session.authEpoch, session.scope.accountPolicyRevision, session.context.policyRevision,
            authorizationVersion, instanceId, revision, projectId, path, query, timeZone])).digest('hex');
        const check = () => {
            ctx.assertAccess();
            const current = apps.gitlabReadScope(actor, instanceId, revision);
            if (current?.projectId !== projectId || current.path !== path || current.bugLabel !== bugLabel)
                throw new BotError('permission/denied');
        };
        const source = { ...grant, ...issueSource, serverId: `issues-${instanceId}`, qualifier: grant.qualifier,
            usage: '只能查本人限定项目和缺陷标签的未关闭议题。query 用 JSON 文本 {"when":"now"} 实查，或 {"when":"morning"} 回顾今天上午的已核回执。追问时服务会核对原项目、账号、话题和过滤条件，不匹配就拒绝，不能改换项目或过滤条件。' };
        return [{ grant: source, plan(action, raw) {
                    const when = /^\{\s*"when"\s*:\s*"(now|morning)"\s*\}$/u.exec(raw)?.[1];
                    const history = when === 'morning';
                    if (!when || action !== 'read' || selected?.instanceId !== instanceId)
                        return null;
                    // Every qualifier must be accounted for. Never silently drop an assignee, date or extra label.
                    const paths = original.match(/[\w.-]+(?:\/[\w.-]+)+/gu);
                    if (paths && (paths.length !== 1 || paths[0] !== path))
                        return null;
                    const question = (paths ? original.replace(path, '') : original).replace(/\s+/gu, '');
                    if (history !== /上午|早上|今早/u.test(question)
                        || !/^(?:那|请问|所以|再|查一下|查到|查|帮我|看下|看一下|核实|统计|GitLab|项目|今天|现在|上午|早上|今早|当前|刚才|目前|还|一共|总共|有|剩下?|多少|几|个|条|项|未关闭?|没关闭?|未解决|的|缺陷|问题|bugs?|啊|呢|了|吗|[?,。!])+$/iu.test(question)
                        || !/(?:缺陷|bugs?|没关|未关)/iu.test(question) || !history && !/(?:未解决|没关|还剩|未关)/u.test(question))
                        return null;
                    const receipts = ledger.projectReadReceipts(digest, now).filter(r => calendar.format(r.at).startsWith(today));
                    if (!paths && (!receipts.length || !history && !ledger.followsProjectRead(ctx.turnId, digest)))
                        return null;
                    const prior = receipts.filter(r => Number(calendar.format(r.at).slice(11, 13)) < 12);
                    if (history && (prior.length !== 1 || receipts.length > 100))
                        return null;
                    check();
                    return { version: digest, freshness: history ? String(prior[0].at) : 'current', historical: history, concurrency: 1,
                        async execute(signal) {
                            signal.throwIfAborted();
                            check();
                            const priorReceipt = history && prior[0];
                            const count = priorReceipt ? priorReceipt.count : await apps.readScopedGitlab(actor, instanceId, revision, signal, check, async (session) => {
                                const segments = ['api', 'v4', 'projects', String(projectId)];
                                await session.request({ segments, headers: {} }, session.signal);
                                check();
                                let page = {};
                                const rows = await session.request({ segments: [...segments, 'issues'], query, headers: {}, onPage: h => { page = h; } }, session.signal);
                                return completeCount(rows, page, projectId, bugLabel);
                            });
                            signal.throwIfAborted();
                            check();
                            const at = priorReceipt ? priorReceipt.at : ctx.now();
                            record(() => ledger.recordProjectRead(ctx.turnId, digest, at, count));
                            const time = calendar.format(at);
                            return { text: `${history ? '今天上午' : '截至'} ${time}（${timeZone}），${path} 中当前账号可见、带「${bugLabel}」标签的未关闭缺陷有 ${count} 个。` };
                        } };
                } }];
    });
}
