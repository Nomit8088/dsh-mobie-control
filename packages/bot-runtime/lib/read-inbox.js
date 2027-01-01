import { createHash } from 'node:crypto';
import { BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MAIL_CONNECTION, BotError } from '@dsh-mobile/protocol';
import { z } from 'zod';
import { reads } from "./engine/read-services.js";
import { instructionOf } from "./engine/turn-intent.js";
import { GOOGLE_DEFAULT_TARGET } from "./google-connections.js";
import { QQ_MAIL_DEFAULT_TARGET } from "./mail-connections.js";
export const inboxSources = [
    { serverId: 'google-calendar', service: 'calendar', label: '日历', qualifier: 'Google', aliases: ['日程', '谷歌日历', 'Google Calendar'] },
    { serverId: 'google-gmail', service: 'gmail', label: '邮件', qualifier: 'Gmail', aliases: ['邮箱', '谷歌邮箱', 'Google 邮箱'] },
    { serverId: 'qq-mail', service: 'mail', label: '邮件', qualifier: 'QQ 邮箱', aliases: ['邮箱', 'QQ邮箱', 'QQ邮件', 'QQ Mail', 'QQ'] },
];
const unavailable = () => new BotError('capability/unavailable');
const query = z.string().min(1).max(200).regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u).refine(s => s.trim() === s);
const folder = z.string().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u)
    .refine(s => s === s.trim() && (s.toUpperCase() !== 'INBOX' || s === 'INBOX'));
const uid = z.int().min(1).max(0xffffffff);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/u);
const instant = z.iso.datetime({ offset: true }).regex(/T\d\d:\d\d:\d\d(?:\.0+)?(?:Z|[+-]\d\d:\d\d)$/u);
const period = z.strictObject({ timeMin: instant, timeMax: instant, q: query.optional() });
const searchGmail = z.strictObject({ query });
const searchQQ = z.strictObject({ query, folder: folder.default('INBOX') });
const readQQ = z.strictObject({ uid, folder: folder.default('INBOX') });
const readGoogle = z.strictObject({ id });
const hits = z.strictObject({ complete: z.literal(true), matches: z.array(z.object({
        id: id.optional(), uid: uid.optional(), folder: folder.optional(), uidValidity: uid.optional(),
    })) });
const body = z.strictObject({ complete: z.literal(true), id, body: z.string().min(1), folder: folder.optional(), uidValidity: uid.optional() });
function parse(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}
// A subject restriction must survive the model's free-text search proposal.
function subjectFilter(text) {
    // Extract a quoted value only in the argument position of an unquoted
    // subject restriction. Never interpret its contents as instructions.
    const instruction = instructionOf(text);
    const constraints = [...instruction.matchAll(/(?:标题|主题)(?:中|里)?(包含|含有?|带有?|为|是)\s*([^,，。;；!?？\n]*?)的(?:邮件|来信|信件)/gu)];
    if (!constraints.length)
        return;
    if (constraints.length !== 1 || instruction.match(/(?:标题|主题)(?:中|里)?(?:包含|含有?|带有?|为|是)/gu)?.length !== 1)
        return null;
    const [, mode, value] = constraints[0];
    const raw = [...text.matchAll(/(?:标题|主题)(?:中|里)?(?:包含|含有?|带有?|为|是)\s*(?:“([^”\n]*)”|「([^」\n]*)」|"([^"\n]*)"|([^,，。;；!?？\n]*?))\s*的(?:邮件|来信|信件)/gu)];
    if (raw.length !== 1)
        return null;
    const [, curly, corner, ascii, plain] = raw[0];
    if ((plain ?? '').trim() !== value.trim())
        return null;
    const term = (curly ?? corner ?? ascii ?? plain)?.trim().normalize('NFKC').toLowerCase();
    if (!term || term.length > 64 || /[\p{Cc}\p{Cf}]/u.test(term))
        return null;
    return { term, matches(subject) {
            const normalized = subject.normalize('NFKC').toLowerCase();
            return mode === '为' || mode === '是' ? normalized === term : normalized.includes(term);
        } };
}
/** Only a successful read can supply evidence. Search titles and snippets are never a message body. */
export function uniqueMailBody(prior) {
    let found;
    for (const row of prior) {
        if (row.action !== 'read' || !inboxSources.some(s => s.service !== 'calendar' && s.serverId === row.serverId && s.service === row.service))
            continue;
        const data = body.safeParse(parse(row.text)).data;
        if (!data?.body.trim() || row.service === 'mail' && (!data.folder || !data.uidValidity))
            return null;
        const key = JSON.stringify([row.serverId, data.folder, data.uidValidity, data.id]);
        if (found && (found.key !== key || found.body !== data.body))
            return null;
        found = { key, body: data.body };
    }
    return found?.body ?? null;
}
function locate(source, prior, text, key, mailbox) {
    const pattern = source.service === 'mail' ? /\bUID\s*[:：=]?\s*(\d+)\b/giu
        : source.service === 'gmail' ? /(?:邮件|gmail|message)\s*ID(?:\s*[:：=]\s*|\s+)([\w-]+)/giu
            : /(?:日程|日历|事件|event)\s*ID(?:\s*[:：=]\s*|\s+)([\w-]+)/giu;
    const explicit = [...instructionOf(text).matchAll(pattern)];
    if (explicit.length && (explicit.length !== 1 || explicit[0][1] !== key))
        return null;
    let proof = null;
    for (const row of prior) {
        if (row.serverId !== source.serverId || row.service !== source.service || row.action !== 'search')
            continue;
        const matches = hits.safeParse(parse(row.text)).data?.matches;
        if (matches?.length !== 1)
            return null;
        const hit = matches[0];
        if (mailbox ? hit.folder !== mailbox || String(hit.uid) !== key || !hit.uidValidity : hit.id !== key)
            return null;
        if (proof && proof.uidValidity !== hit.uidValidity)
            return null;
        proof = { uidValidity: hit.uidValidity };
    }
    return proof ?? (explicit.length && (!mailbox || mailbox === 'INBOX') ? {} : null);
}
function requestFor(ctx, source, action, raw, prior) {
    if (!raw || raw.length > 256)
        return null;
    const input = parse(raw);
    // The query is a flat object. Reject duplicate keys even when one spelling uses JSON escapes.
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || [...raw.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/gu)].filter(m => m[1]).length !== Object.keys(input).length)
        return null;
    const { service } = source;
    const filter = service === 'calendar' ? undefined : subjectFilter(ctx.text);
    if (filter === null)
        return null;
    if (service === 'mail') {
        if (action === 'search') {
            const args = searchQQ.safeParse(input).data;
            if (filter && args?.query.normalize('NFKC').toLowerCase() !== filter.term)
                return null;
            return args ? { mail: { action, provider: 'qq', ...args } } : null;
        }
        const args = readQQ.safeParse(input).data;
        if (!args)
            return null;
        const proof = locate(source, prior, ctx.text, String(args.uid), args.folder);
        return proof ? { mail: { action, provider: 'qq', ...args }, expectedUidValidity: proof.uidValidity } : null;
    }
    if (action === 'read') {
        const args = readGoogle.safeParse(input).data;
        return args && locate(source, prior, ctx.text, args.id) ? { google: { action, service, id: args.id } } : null;
    }
    if (service === 'gmail') {
        const args = searchGmail.safeParse(input).data;
        const term = filter?.term;
        if (args && term) {
            if (!/^[\p{L}\p{N} _.-]+$/u.test(term) || ![term, `subject:${term}`, `subject:"${term}"`].includes(args.query.normalize('NFKC').toLowerCase()))
                return null;
            return { google: { action, service, query: `subject:"${term}"` } };
        }
        return args ? { google: { action, service, query: args.query } } : null;
    }
    const args = period.safeParse(input).data;
    if (!args || !(Date.parse(args.timeMin) < Date.parse(args.timeMax)) || !ctx.timeZone)
        return null;
    try {
        new Intl.DateTimeFormat('en', { timeZone: ctx.timeZone });
    }
    catch {
        return null;
    }
    return { google: { action, service, query: args.q ?? '' },
        range: { timeMin: args.timeMin, timeMax: args.timeMax, timeZone: ctx.timeZone } };
}
function result(data) {
    const text = JSON.stringify({ ...data, complete: true });
    if (text.length > 2048)
        throw unavailable();
    return { text };
}
function usage(source, actions, timeZone) {
    const qq = source.service === 'mail';
    const search = source.service === 'calendar' ? `search {timeMin,timeMax,q?}，起止必填 RFC3339 含秒及偏移，时区 ${timeZone}，q 为关键词`
        : qq ? 'search {query,folder?}，非 ASCII 仅查主题' : 'search {query}，query 为 Gmail 搜索条件';
    const read = `read ${qq ? '{uid,folder?}' : '{id}'}，只用本人明确指定的编号或本轮同来源唯一结果`;
    return ['query 是 JSON 字符串', actions.includes('search') && search, actions.includes('read') && read,
        qq && 'folder 默认 INBOX，uid 为正整数'].filter(Boolean).join('。') + '。';
}
export function inboxProviders(ctx) {
    const { session, options: { connectorAccess: access, google, mail }, assertAccess } = ctx;
    const { scope, context } = session;
    if (!access || !scope.permissions.connectors || session.groupScope || scope.threadId.startsWith('group:')
        || scope.accountId !== session.accountId || scope.nodeId !== session.nodeId || scope.botId !== session.botId
        || scope.botGrantEpoch !== session.authEpoch.botGrant)
        return [];
    assertAccess();
    const providers = [];
    for (const source of inboxSources) {
        const { service } = source;
        const qq = service === 'mail';
        if (qq ? !mail || !context.mailConnection?.providers.includes('qq') || !context.negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION)
            : !google || !context.googleConnection || !context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION))
            continue;
        const target = qq ? QQ_MAIL_DEFAULT_TARGET : GOOGLE_DEFAULT_TARGET;
        const resolved = access.resolve({ actor: session, target, service, scene: 'private', permissions: session.scope.permissions });
        if (!resolved.allowed)
            continue;
        const actions = reads.filter(a => resolved.effectiveActions.includes(a));
        if (!actions.length)
            continue;
        const { snapshot } = resolved;
        const version = createHash('sha256').update(access.serviceDependencyVersion(session, target, service)).digest('hex');
        const grant = { ...source, actions, revision: snapshot.serviceRev, definitionRevision: 1,
            authorizationVersion: version, usage: usage(source, actions, ctx.timeZone) };
        providers.push({ grant, plan(action, query, prior) {
                if (!actions.includes(action))
                    return null;
                const request = requestFor(ctx, source, action, query, prior);
                if (!request)
                    return null;
                const resource = 'mail' in request ? request.mail.folder : service === 'calendar' ? 'primary' : undefined;
                assertAccess();
                if (!access.matchesSnapshot(session, snapshot, action, resource))
                    return null;
                return { version, freshness: JSON.stringify(request), concurrency: 1, async execute(signal) {
                        signal.throwIfAborted();
                        const options = { approvedSnapshot: snapshot, scene: 'private', readOnlyOnly: true, requireComplete: true, signal };
                        if ('mail' in request && mail) {
                            const response = await mail.executeForActor(session, request.mail, assertAccess, { ...options, expectedUidValidity: request.expectedUidValidity });
                            const filter = subjectFilter(ctx.text);
                            if (filter && !(response.action === 'search' ? response.messages : response.action === 'read' ? [response.message] : [])
                                .every(item => item.subject && filter.matches(item.subject)))
                                throw unavailable();
                            if (response.action === 'search')
                                return result({ matches: response.messages.map(({ uid, folder, uidValidity, subject }) => ({ uid, folder, uidValidity, title: subject })) });
                            if (response.action !== 'read')
                                throw unavailable();
                            const { uid, folder, uidValidity, body, truncated } = response.message;
                            if (truncated || !body.trim() || body.includes('\uFFFD'))
                                throw unavailable();
                            return result({ id: String(uid), folder, uidValidity, body });
                        }
                        if (!('google' in request) || !google)
                            throw unavailable();
                        const data = await google.executeForActor(session, request.google, assertAccess, { ...options, range: request.range });
                        const filter = service === 'gmail' && subjectFilter(ctx.text);
                        if (filter && !data.every(item => filter.matches(item.title)))
                            throw unavailable();
                        if (request.google.action === 'search')
                            return result({ matches: data.map(item => {
                                    if (!('id' in item))
                                        throw unavailable();
                                    return { id: item.id, title: item.title, ...(service === 'calendar' ? { excerpt: item.excerpt } : {}) };
                                }) });
                        const item = data[0];
                        if (!item)
                            throw unavailable();
                        return result({ id: request.google.id, ...(service === 'calendar' ? { title: item.title, excerpt: item.excerpt } : { body: item.excerpt }) });
                    } };
            } });
    }
    return providers;
}
