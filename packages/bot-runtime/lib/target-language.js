import { BotError } from '@dsh-mobile/protocol';
import { instructionOf } from "./engine/turn-intent.js";
const changed = () => new BotError('dsh/target-changed');
// Negation belongs to the adjacent selector. It cannot cross a label or a second routing predicate.
export const negative = /(?:不要|不用|别|排除|除了?|避开|禁止|不选|不在|不去|不使用|不得|not\b|except\b|exclude\b|excluding\b|avoid\b)\s*(?:再|继续)?\s*(?:使用|指定|选用|用|在|让|交给|派给|改派给?|发到|选|on\b|using\b)?\s*(?:主机|设备|电脑|机器|服务器|会话|项目|工作区|版本号?|host\b|session\b|project\b|workspace\b|version\b)?\s*(?:名为|为|是|[:：=])?\s*$/iu;
const marker = /\uE000(\d+)\uE001/gu;
const quoted = /「([^」\n]*)」|“([^”\n]*)”|‘([^’\n]*)’|『([^』\n]*)』|"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|【([^】\n]*)】/gu;
const atom = String.raw `(?:\uE000\d+\uE001|(?<![\w.+-])[\w.+-]+(?:[ \t]+(?!on\b|in\b|using\b|with\b|for\b|to\b|from\b|at\b|project\b|workspace\b|session\b|host\b|homepage\b|home page\b|execute\b|run\b)[\w.+-]+){0,7})`;
const hostWord = String.raw `(?:主机|电脑|机器|服务器|设备|\b(?:host|server|computer|machine)\b)`;
const hostPrefix = String.raw `(?:(?:转交|交|派|发|发送|转|派发|分派|调度|切换|切|送|移交|提交|安排|推送|交由|委托)(?:给|到|至|往|去|由)|改用|指定|使用|选用|选择|用|让|在|由|到|排除|避开|\b(?:on|via|using|to|except|exclude|avoid)\b)`;
const pattern = (source) => new RegExp(source, 'giu');
const release = String.raw `v?\s*(\d+\.\d+(?:\.(?:\d+|x))?)`;
const scalar = new RegExp(`^${release}$`, 'iu');
export const versionPattern = /(?<![\d.])v?(\d+\.\d+(?:\.(?:\d+|x))?)(?!\d|\.\d)/giu;
const family = (s) => s.replace(/\.x$/iu, '');
export const versionLabels = (s) => Array.from(s.matchAll(versionPattern), m => family(m[1]));
const compatible = (actual, expected) => actual === expected || actual.startsWith(`${expected}.`);
/** A workspace can be refined by its session. Final evidence must prove every constraint. */
export function matchRelease(requested, labels, partial = false) {
    const version = labels.reduce((best, next) => next.length > best.length ? next : best, '');
    if (!version)
        return !requested.length || partial;
    return labels.every(v => compatible(version, v)) && requested.every(({ value, excluded }) => {
        if (excluded)
            return !compatible(version, value) && (partial || !compatible(value, version));
        return compatible(version, value) || partial && compatible(value, version);
    });
}
const slot = String.raw `\uE000\d+\uE001`;
const versionWord = String.raw `(?:版本号|版本(?!号)|\b(?:version|release)\b)`;
const versionValue = String.raw `(?:${slot}|v?\s*\d+(?:\.(?:\d+|x))*(?![\w.]))`;
const versionLink = String.raw `\s*(?:请)?(?:限定|指定|选择|选|使用|采用|定|设|用|锁定|限制|切换|改)?(?:为|是|在|到|is\b)?\s*[:：=]?\s*`;
const exceptAfter = /^\s*(?:除外|以外|之外|excluded\b)/iu;
// Only typed scalar values cross the quotation boundary. Never splice quoted text back into the command.
function releaseFields(input, decode) {
    const requested = [];
    const prefix = `${versionWord}${versionLink}(${versionValue})`;
    // In “<host> 版本为 <value>” the field on the right owns the value, even without a comma.
    const suffix = `(${versionValue})\\s*(?:的\\s*)?(?:${versionWord}(?!${versionLink}${versionValue})|版(?!本))`;
    const field = pattern(`${prefix}|${suffix}`);
    let body = input.replace(field, (span, after, before, offset) => {
        const match = scalar.exec(decode(after ?? before));
        if (!match)
            throw changed();
        requested.push({ value: family(match[1]), excluded: negative.test(input.slice(0, offset)) || exceptAfter.test(input.slice(offset + span.length)) });
        return '\uE003';
    });
    if (pattern(versionWord).test(body))
        throw changed();
    // Elliptical exclusions inherit the version field, but a typed host/session still owns its label.
    body = body.replace(marker, (span, _index, offset) => {
        const left = body.slice(0, offset), right = body.slice(offset + span.length);
        if (/(?:会话|电脑|主机|项目|工作区|机器)\s*$/u.test(left) || /^\s*(?:会话|电脑|主机|项目|工作区|机器)/u.test(right))
            return span;
        const excluded = /(?:排除|避开|不要|不用|除了?|不选|except|exclude)\s*$/iu.test(left) || exceptAfter.test(right);
        if (!excluded && !/(?:使用|采用|指定|选用|限定|锁定|切换到|只用)\s*$/u.test(left))
            return span;
        const match = scalar.exec(decode(span));
        if (!match)
            return span;
        requested.push({ value: family(match[1]), excluded });
        return '\uE003';
    });
    for (const m of body.matchAll(versionPattern)) {
        requested.push({ value: family(m[1]), excluded: negative.test(body.slice(0, m.index)) || exceptAfter.test(body.slice(m.index + m[0].length)) });
    }
    return { body, requested };
}
// A routing predicate requires an addressee. Keep this grammar separate from generic noun selectors.
const transfer = String.raw `(?:改派|转派|指派|委派|分派|派发|调派|重新派发|转交|移交|改交|交由|交给|改由|交付|委托|换用|换成|改用|改在|切换|转到|换到|改到|\b(?:reassign|reroute|redirect|switch|delegate|assign|transfer|hand off)\b)`;
const direct = String.raw `(?:${transfer}|换|派|交|调到|调给|改请)\s*(?:给|到|至|由|往|向|让|用|to\b|on\b)?`;
const actor = String.raw `(?:请|麻烦|劳烦|烦请|让|由|叫|安排|\bask\b)`;
const perform = String.raw `(?:来|去|负责|帮忙|帮我|代为|代劳|接手|接管|执行|处理|完成|运行|修复|修改|开发|操作|改一下|修一下|[改修做跑](?=[，,。；;！!\n]|$)|\bto\b)`;
const destination = String.raw `(?:${slot}|[\p{L}\p{N}_.+-]+?(?:[ \t]+[\p{L}\p{N}_.+-]+?){0,7}?)`;
const addressee = String.raw `\s*(?:这台|那台|台|我的|the\b)?\s*(${destination})\s*(?:那边|这边|那台|这台)?(?:吧)?`;
const recipientClause = pattern(`(?:${direct})${addressee}(?=${perform}|[，,。；;！!\\n\\uE003]|$)`);
const actorClause = pattern(`(?:请|麻烦)?${actor}${addressee}(?=${perform})`);
const norm = (s) => s.trim().replace(/\s+/gu, ' ').toLowerCase();
/** Parse selectors before consulting the directory. A missing name is still a constraint. */
export function targetLanguage(raw, workspaceAction = false) {
    if (/[\uE000-\uE003]/u.test(raw))
        throw changed();
    const quotes = [];
    const masked = raw.replace(/```[\s\S]*?(?:```|$)/gu, ' ').replace(/^\s*>.*$/gmu, ' ')
        .replace(quoted, (_, ...args) => `\uE000${quotes.push(args.slice(0, -2).find(v => v !== undefined)) - 1}\uE001`);
    const input = instructionOf(masked).replace(/(?:示例|例句|举例|粘贴(?:内容|文本)?|第三方工具(?:输出|返回)|工具输出|工具结果|logs?|example|pasted text)\s*[:：][\s\S]*$/iu, '');
    if (/[「」“”『』"`]/u.test(input))
        throw changed();
    const decode = (s) => s.replace(marker, (_, i) => quotes[Number(i)]).trim();
    const terms = [];
    // The infinitive after "ask DSH" introduces an action, not a destination.
    const fieldsOfRelease = workspaceAction ? { body: input, requested: [] } : releaseFields(input, decode);
    const { requested } = fieldsOfRelease;
    let body = fieldsOfRelease.body.replace(/\bask\s+DSH\s+to\s+(?=fix|update|repair|modify|implement|run|build|create|continue)/giu, '')
        .replace(/(?:普通|个人)(?:派发|通道|调度|队列)/gu, '\uE002');
    // Consume typed spans once. A quoted label cannot supply an ID, verb or extra selector.
    function consume(field, rx, id = false) {
        body = body.replace(rx, (whole, value, offset) => {
            const name = field === 'project' && !id && !value.includes('\uE000')
                ? value.replace(/\s+v?\d+\.\d+(?:\.(?:\d+|x))?$/iu, '') : decode(value);
            if (!name || name.length > 256)
                throw changed();
            if (field === 'host' && !id && /^(?:给|至|到|由|换|一台|另.*台|其他|别的|那台|这台)$/u.test(name))
                throw changed();
            if (!id && /^(?:DSH|sessionId|workspaceId)$/iu.test(value))
                return whole;
            const left = body.slice(0, offset);
            const except = exceptAfter.test(body.slice(offset + whole.length));
            const excluded = except || negative.test(left) || negative.test(left + whole.slice(0, whole.indexOf(value)));
            terms.push({ field, name, excluded, id });
            return '\uE002';
        });
    }
    consume('host', /(?:\bhostId\s*[:=]\s*)?\b(h_[a-f0-9]{32})\b/giu, true);
    if (!workspaceAction) {
        // A project preceding an exact session ID qualifies its workspace, not the title.
        consume('project', pattern(`(${atom})\\s*会话(?=\\s*sessionid\\s*[:=])`));
        consume('project', /\bworkspaceid\s*[:=]\s*([\w.:@+-]+)/giu, true);
        consume('session', /\bsessionid\s*[:=]\s*([\w.:@+-]+)/giu, true);
        if (terms.some(t => t.field === 'session' && t.id && !t.excluded)) {
            body = body.replace(/指定的\s*(?:DSH\s*)?会话(?=\s*[,，。；;]|$)/giu, '\uE002');
        }
        body = body.replace(/(?:新建|新开|另开|创建)\s*(?:DSH\s*)?会话(?=\s*并)/giu, '\uE002');
    }
    const token = slot;
    const link = String.raw `\s*(?:名称|名)?(?:为|是|叫做?|选|named\b)?\s*[:：=]?\s*`;
    const fields = { host: hostWord, project: '(?:项目|工作区|\\b(?:project|workspace)\\b)', session: '(?:会话|\\bsession\\b)' };
    for (const field of ['host', 'project', 'session']) {
        if (workspaceAction && field !== 'host')
            continue;
        const word = fields[field];
        consume(field, pattern(`${word}${link}(${token})`));
        consume(field, pattern(`(${token})\\s*(?:这(?:个|台)|的)?\\s*${word}`));
        const ordinary = field === 'session' ? '里|中|的|尾号|执行|处理|继续|开发|修复|修改' : '里|中|的|上|执行|处理|代码|继续|开发|修复|修改|首页|页面';
        consume(field, pattern(`${word}${link}((?!${ordinary})[\\p{Script=Han}]{1,32}?)(?=\\s*(?:执行|处理|继续|开发|修复|修改|除外|[，,。；;！!]|$))`));
        consume(field, pattern(`\\b(?:in|on|using|via|from|to|except|exclude|avoid)\\s+(?:the\\s+)?(${atom})\\s+${word}`));
    }
    consume('host', pattern(`${hostWord}${link}(${atom})`));
    consume('host', pattern(`(${atom})\\s*(?:这台|的)?\\s*${hostWord}`));
    consume('host', pattern(`(${atom})\\s*(?:上(?:面)?|里(?=的)|(?=来(?:跑|做|处理|执行|运行)))`));
    consume('host', pattern(`(?:除了|不选|不用|不去|禁止)\\s*(${atom})`));
    consume('host', pattern(`除\\s*(${atom})\\s*外`));
    consume('host', pattern(`(?:目标|移交|交由|委托给|交付给?|改至|转给)${link}(${atom})`));
    consume('host', pattern(`(${atom})(?=\\s*除外)`));
    consume('host', /(?:修改|修复|使用|用|让|在|交给|发到|指定|排除|避开)\s*([\p{Script=Han}]{1,32}?)(?:电脑|主机|机器|服务器|设备)/gu);
    consume('host', /(?:在|交给|发到|派到|使用|用|由)\s*([\p{Script=Han}]{1,24}?)上(?=执行|运行|处理|修复|修改|的|创建|注册|新建)/gu);
    if (!workspaceAction) {
        consume('project', pattern(`(?:项目|工作区)${link}(${atom})`));
        consume('project', pattern(`(${atom})\\s*(?:项目|工作区)`));
        consume('project', /(?:把|修复|修改|优化|开发|在|用|继续|指定|接续|上的|排除|避开)\s*([\p{Script=Han}]{1,32}?)(?:项目|工作区)/gu);
        consume('session', pattern(`会话${link}(${atom})`));
        consume('session', pattern(`(${atom})\\s*会话(?!\\s*尾号)`));
        consume('session', /(?:继续|续接|停止|指定|使用|交给|发到|排除|避开)(?!新(?:的)?会话)\s*([\p{Script=Han}]{1,32}?)会话/gu);
        consume('session', /会话(?!尾号)([\p{Script=Han}]{1,32}?)(?:开发|执行|处理|继续|修复)/gu);
        for (const field of ['project', 'session']) {
            consume(field, pattern(`\\b${field === 'project' ? '(?:project|workspace)' : 'session'}\\b${link}(${atom})`));
        }
        consume('project', pattern(`(${atom})\\s*(?:的)?(?:首页|代码|页面)`));
        consume('project', pattern(`\\b(?:fix|update|repair|modify)\\s+(?:the\\s+)?((?!the\\b)${atom})\\s+(?:home ?page|code)\\b`));
        consume('host', recipientClause);
        consume('host', actorClause);
        consume('host', pattern(`(${atom})\\s*(?=(?:来|去|负责|接手|接管))`));
    }
    consume('host', pattern(`${hostPrefix}\\s*(${atom})`));
    consume('host', pattern(`${hostPrefix}\\s*((?!新(?:的)?会话|普通|个人|工作区|项目|会话|主机|电脑|机器)[\\p{Script=Han}]{1,32}?)(?=\\s*(?:执行|运行|处理|操作|创建|注册|新建))`));
    if (!workspaceAction) {
        consume('project', pattern(`(?:继续|接续|修复|修改|优化|开发|重构|把)\\s*(${atom})(?=\\s*(?:[，,。；;！!]|$|改好|修好|的|[\\p{Script=Han}]))`));
        // A consumed span stays a boundary. Never join the words on either side into a new selector.
        const remainder = body.replace(pattern(`${direct}\\s*(?=\\uE002)`), '');
        if (pattern(transfer).test(remainder) || /(?:换(?:一|另)?台|(?:^|[，,；;。])\s*(?:请|麻烦)?(?:换|交|派)(?!\s*\uE002))/u.test(remainder))
            throw changed();
        const residual = body.replace(/(?:会话)?尾号\s*[:：=]?\s*[\w.-]+|\uE003|新(?:的)?会话|(?:原|那台)(?:电脑|主机)|(?:这|该)个?项目|项目代码|(?:会话|主机|电脑|工作区|项目)\s*(?=\uE002)/gu, '\uE002');
        if (pattern(`${actor}\\s*(?:${slot}|[a-z][\\w.-]*)(?![\\w.-])`).test(residual))
            throw changed();
        // A remaining name in subject position cannot silently become an unqualified request.
        for (const clause of residual.split(/[，,；;。！!\n]/u)) {
            if (pattern(`^\\s*[^\\uE002]{0,12}?(?:${slot}|[a-z][\\w.+-]*(?: +[\\w.+-]+)*)\\s*${perform}`).test(clause))
                throw changed();
        }
        if (/\uE002\s*(?:和|或|、|以及|还有|与|及|and\b|or\b)/iu.test(residual)
            || /除外|以外|之外/u.test(residual.replace(/\uE002\s*(?:除外|以外|之外)/gu, '')))
            throw changed();
        if (/(?:目标|主机|电脑|机器|服务器|设备|工作区|会话|项目|指定|排除|避开|移交|转交|发往|发到|发去|发给|交给|改在|派到|使用|\b(?:host|server|machine|workspace|session|on|using|exclude|except)\b)\s*(?!\s|\uE002)(?:[\p{L}\p{N}：:=\uE000])/iu.test(residual))
            throw changed();
        if (/(?:[，,；;。]\s*[^，,；;。\n\uE002]{0,24})[a-z][\w.-]*\s*(?:执行|运行|处理|负责|操作|上|来做)|\b[\w.-]+\s+(?:host|computer|machine|session|workspace|project)\b/iu.test(residual))
            throw changed();
        if (/(?:^|[，,；;。\n])\s*(?:请)?(?:在|用|由|让|除了|不选|不用|交由|转至|交付|改用)\s*(?!\s|\uE002)\S/u.test(residual))
            throw changed();
    }
    function filter(field, rows, names) {
        const rules = terms.filter(t => t.field === field);
        const explicit = rules.some(t => !t.excluded);
        return { explicit, rows: rows.filter(row => {
                const [id, ...labels] = names(row);
                return rules.every(t => (t.id ? t.name === id : labels.some(label => norm(label) === norm(t.name))) !== t.excluded);
            }) };
    }
    return { filter, body: body.replace(/[\uE002\uE003]/gu, ' '), decode, text: input.replace(marker, ' '), terms, requested };
}
/** Consume a complete workspace command. Unparsed qualifiers must not become model defaults. */
export function workspaceCommand(raw) {
    const { filter, body, decode, terms } = targetLanguage(raw, true);
    const parts = body.split(/[，,。；;！!\n]+/u).map(s => s.trim()).filter(Boolean);
    const command = parts.filter(s => !/^(?:请)?(?:使用|用|在|由|指定|主机|电脑|排除|避开|on)?\s*(?:执行|操作|运行|处理)?$/iu.test(s)).join(' ')
        .replace(/^(?:请|麻烦)?\s*(?:帮我|给我|替我|please\b)?\s*(?:在|用|使用)?\s*/iu, '')
        .replace(/\s+(?:在|由|使用|on)\s*(?:执行|操作|运行|处理)?$/iu, '').trim();
    const action = /^(创建|新建|新开|注册|create\b|register\b)\s*(?:一个|个|an?\b|the\b)?\s*/iu.exec(command);
    if (!action || !terms.some(t => !t.excluded))
        throw changed();
    let rest = command.slice(action[0].length);
    const register = /注册|register/iu.test(action[1]);
    const tree = /worktree|工作树/iu.test(rest);
    const mode = tree ? 'worktree' : register ? 'register' : 'create';
    let source;
    let sourceId = false;
    if (tree) {
        if (register)
            throw changed();
        const from = /(?:基于|来源(?:为)?|从|\bfrom\b|\bbased on\b)\s*(?:工作区|项目|workspaceId\s*[:=]|workspace\b|project\b)?\s*([\w.:@+-]+|\uE000\d+\uE001|[\p{Script=Han}]+?)(?:\s*的|(?=\s|$|worktree|工作树))/iu.exec(rest);
        if (!from)
            throw changed();
        source = decode(from[1]);
        sourceId = /workspaceId\s*[:=]/iu.test(from[0]);
        rest = rest.replace(from[0], '').trim();
    }
    const noun = tree ? '(?:git\\s+)?(?:worktree|工作树)' : '(?:工作区|项目|workspace|project)';
    const name = '(?:[\\p{L}\\p{N}_.-]+|\\uE000\\d+\\uE001)';
    const match = new RegExp(`^(?:${noun}\\s*(?:名为|叫做?|名称为|named\\b|[:：=])?\\s*(${name})|(?:名为\\s*)?(${name})\\s*(?:的)?${noun})$`, 'iu').exec(rest);
    if (!match)
        throw changed();
    const requested = decode(match[1] ?? match[2]);
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95}$/u.test(requested) || requested.includes('..') || requested.endsWith('.'))
        throw changed();
    return { filter, mode, name: requested, source, sourceId };
}
