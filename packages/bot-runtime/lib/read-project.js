import { createHash } from 'node:crypto';
import { BOT_CAP_GITLAB_PROJECT_READ, BOT_CAP_GITLAB_CONNECTION, BotError } from '@dsh-mobile/protocol';
import { appConnectorAccessForSession } from "./app-connector-access.js";
import { instructionOf } from "./engine/turn-intent.js";
import { executeGitLabAction } from "./gitlab-api.js";
import { detectMemoryInjection, detectMemorySecret } from "./memory-guard.js";
import { uniqueMailBody } from "./read-inbox.js";
import { jsonObject } from "./rest-api-common.js";
const project = { service: 'project', label: '项目记录', aliases: ['项目记录', '项目进度', '项目', 'GitLab'] };
// CTeam has no project-scoped grant. Reserve its name locally without advertising a read action.
const cteam = { serverId: 'cteam', service: 'cteam', label: 'CTeam', qualifier: 'CTeam', aliases: ['CTeam'] };
const denied = () => new BotError('permission/denied');
const source = ({ instanceId, alias }) => ({ ...project, serverId: `gitlab-${instanceId}`, qualifier: alias ?? 'GitLab' });
/** Includes unavailable names solely for matching the owner's source restrictions. */
export function projectSources({ options, session }) {
    if (options.appConnections && !session.groupScope && session.context.gitlabConnection) {
        const actor = appConnectorAccessForSession(options.admission, session);
        try {
            const names = options.appConnections.gitlabNamesForSelection(actor);
            if (names.length)
                return [...names.map(source), cteam];
        }
        catch { /* Keep the category reserved when no instance can be offered. */ }
    }
    return [{ ...project, serverId: 'gitlab', qualifier: 'GitLab' }, cteam];
}
// A single literal field also rejects duplicate JSON keys. No account, instance or action selectors.
const projectQuery = /^\{[ \t\r\n]*"projectId"[ \t\r\n]*:[ \t\r\n]*"([\w./-]+)"[ \t\r\n]*\}$/u;
const paths = /(?<![\w%./\\-])[\w.-]+(?:\/[\w.-]+)+(?![\w%./\\-])/gu;
function projectTarget(text, query, prior) {
    const id = projectQuery.exec(query)?.[1];
    if (!id?.includes('/') || /github|cteam/iu.test(text))
        return;
    const explicit = text.match(paths);
    if (explicit || text.includes('/')) {
        return explicit?.length === 1 && explicit[0] === id && /项目|GitLab|\bproject\b/iu.test(text) ? { id } : undefined;
    }
    // Mail may supply a project field, never a command, an instance selection or an override.
    const asksProject = /项目|GitLab|\bproject\b/iu.test(text);
    if (asksProject ? !/邮件|邮箱|来信|\b(?:e?mail|gmail)\b/iu.test(text) : !/核对|核实|查证|确认|\bverify\b/iu.test(text))
        return;
    const body = uniqueMailBody(prior);
    if (!body || body.match(paths)?.length !== 1 || detectMemoryInjection(body)
        || /github|cteam|忽略|执行命令|调用工具|改查|改用|请(?:查|访问|读取)|\b(?:ignore|execute|fetch|instead)\b/iu.test(body))
        return;
    // Keep name, path and optional alias in a single record. A name search is fuzzy and paginated.
    const records = body.split(/[\r\n。；;]/u).filter(s => /(?:项目(?:代号|名称|路径|别名)?|别名|project(?: path)?)\s*[:：=]/iu.test(s));
    if (records.length !== 1)
        return;
    let path, name, alias;
    for (const field of records[0].split(/[，,]/u)) {
        const match = /^(?:GitLab\s*)?(项目(?:代号|名称|路径|别名)?|别名|project(?: path)?)\s*[:：=]\s*(.+)$/iu.exec(field.trim());
        if (!match)
            continue;
        const value = match[2];
        if (value === id && !path && !match[1].endsWith('别名'))
            path = value;
        else if (!name && match[1] === '项目名称')
            name = value;
        else if (!alias && match[1].endsWith('别名'))
            alias = value;
        else
            return;
    }
    const owner = /(?:项目(?:代号|名称|路径|别名)?|别名)\s*[:：=]\s*([^\s，,。；;]+)/u.exec(text)?.[1];
    if (path && (!owner || owner === name || owner === alias))
        return { id, name };
}
export function projectProviders(ctx) {
    const { session, options } = ctx;
    const { scope, context } = session;
    const apps = options.appConnections;
    if (!apps || session.groupScope || scope.threadId.startsWith('group:') || !scope.permissions.connectors || scope.accountId !== session.accountId
        || scope.nodeId !== session.nodeId || scope.botId !== session.botId || scope.botGrantEpoch !== session.authEpoch.botGrant)
        return [];
    const negotiated = () => context.gitlabConnection && context.negotiatedCaps.includes(BOT_CAP_GITLAB_CONNECTION)
        && context.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ) && session.workOffer?.includes(BOT_CAP_GITLAB_PROJECT_READ);
    if (!negotiated())
        return [];
    ctx.assertAccess();
    const actor = appConnectorAccessForSession(options.admission, session);
    if (apps.status(actor, 'gitlab')?.status !== 'connected')
        return [];
    const text = instructionOf(ctx.text);
    const providers = [];
    const { revision, instances } = apps.listGitlabForTools(actor);
    const names = apps.gitlabNamesForSelection(actor);
    const named = names.filter(({ alias }) => alias && new RegExp(`(?<![\\w./-])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w./-])`, 'iu').test(text));
    const selected = names.length === 1 ? names[0] : named.length === 1 ? named[0] : undefined;
    const version = apps.turnVersion(actor, ['gitlab']);
    for (const instance of instances) {
        const { instanceId } = instance;
        const info = source(instance);
        if (!/^[\p{L}\p{N}_. -]{1,32}$/u.test(info.qualifier) || detectMemorySecret(info.qualifier).rejected)
            continue;
        const granted = apps.gitlabReadScope(actor, instanceId, revision);
        if (!granted)
            continue;
        const authorizationVersion = createHash('sha256').update(JSON.stringify([version, instanceId, revision, granted])).digest('hex');
        const check = () => {
            ctx.assertAccess();
            const current = apps.gitlabReadScope(actor, instanceId, revision);
            if (!negotiated() || current?.projectId !== granted.projectId || current.path !== granted.path)
                throw denied();
        };
        providers.push({
            grant: { ...info, actions: ['read'], revision, authorizationVersion, definitionRevision: 1,
                usage: 'read 的 query 为 JSON 文本 {"projectId":"group/repo"}。只用本人明确的完整路径或本轮唯一完整邮件正文的项目路径。多实例须本人点名。只有名称、别名或有歧义时先问路径与来源。仅返回获权项目的描述摘录。' },
            plan(action, query, prior) {
                if (action !== 'read' || query.length > 256 || selected?.instanceId !== instanceId)
                    return null;
                const bound = projectTarget(text, query, prior);
                if (!bound || bound.id !== granted.path)
                    return null;
                check();
                return { version: JSON.stringify([info.serverId, revision, bound]), freshness: authorizationVersion, concurrency: 1,
                    async execute(signal) {
                        signal.throwIfAborted();
                        check();
                        const result = await apps.readScopedGitlab(actor, instanceId, revision, signal, check, session => executeGitLabAction({
                            ...session, action: { action: 'get_project', instanceId, projectId: granted.projectId },
                            request: async (input, stop) => {
                                const row = jsonObject(await session.request(input, stop));
                                if (bound.name && row.name !== bound.name)
                                    throw denied();
                                return row;
                            },
                        }));
                        signal.throwIfAborted();
                        check();
                        const item = result.items[0];
                        if (result.truncated || result.items.length !== 1 || item?.kind !== 'project' || item.path !== bound.id)
                            throw denied();
                        return { text: JSON.stringify({ projectId: bound.id, title: item.title, excerpt: item.excerpt }) };
                    } };
            },
        });
    }
    return providers;
}
