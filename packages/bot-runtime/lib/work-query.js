import { createHash } from 'node:crypto';
import { BotError, botValueCanonicalJson, parseBotWorkLookupResult } from '@dsh-mobile/protocol';
import { WorkReader } from "./work-read.js";
import { instructionOf, turnIntent } from "./engine/turn-intent.js";
import { constrainPeriod, continuesWork, explicitChange, focusConstraints } from "./work-focus.js";
const denied = () => new BotError('permission/denied');
const unavailable = { outcome: 'unavailable', coverage: 'unknown' };
const gap = '本次没有核实到匹配的记录，请回原卡核对。';
const restrictedHost = '当前授权范围内无法核实指定电脑的工作，请在原工作台核对访问权限。';
const otherHost = /(?:另(?:外)?一?|其他一|别的那)台/u;
const namedComputer = /\b(?:win(?:dows)?|mac(?:os)?)\b\s*(?:上|那台|电脑|主机|的)/u;
const delivery = /送达|投递|发出(?:去)?|提交|回执/u;
const recap = /还记得|有印象|回顾|找回/u;
const changesGap = '聊天回复不能证明实际改动，仅凭这项记录无法核实改动明细';
export const WORK_RECHECK = '此前的工作查证需要重新核对原记录和版本。';
const normalize = (s) => s.normalize('NFKC').toLowerCase().trim();
const fileContent = (item) => item.artifact === 'readable' || item.facts?.some(f => f.kind === 'content');
// Only decide whether the answer needs evidence. Neither the draft nor the presence of a clock
// can authorize a claim. The model still chooses the tool and the reader resolves the target.
export function requiresWorkEvidence(original, context) {
    const text = normalize(instructionOf(original));
    const language = /翻译(?:成|为|一下)|(?:帮我|请|^)(?:翻译(?!任务|工作|项目)|润色|改写)|译成|翻成|(?:怎么|怎样|如何)(?:说|讲|表达|读|翻译|译)|\b(?:translate|paraphrase|meaning of)\b/u;
    const concept = /^(?:请问|请解释|解释一下)?(?:什么(?:是|叫)|何为|为什么要|what is (?:a |an |the meaning of ))|什么意思|指什么|含义|词义|的(?:定义|原理)|(?:的|有什么|有何)(?:区别|差别|不同)|(?:如何|怎样|怎么)(?:定义|区分|在|用|理解|操作|设计|写|工作|使用|创建|制作|打开|实现|配置)/u;
    const target = /交代|委托|派发|(?:托|让|叫|请)你|安排的|等我|要我|任务|工作(?!区|日|流|原理)|清单|待办|待批|确认卡|报表|[月周日年]报|报告|表格|文件|文档|交付|签名|安装包|打包|构建|回执|订单|审核|审批|\b(?:task|job|file|report|build|approval)\b/u;
    const state = /进度|进展|眉目|着落|下文|回音|动静|卡(?:着|住|在|了)|阻塞|堵住|待处理|待确认|出炉|搞定|收尾|办妥|完成|结束|交付|提交|交差|(?:做|弄|搞|跑|改|处理|打|修|发|交|签|过|办)(?:完|好|到哪|妥|成|出去|得怎么)|\b(?:progress|blocked|done|finished)\b/u;
    const question = /\?|呢|吗|了[么吧]|没|几|多少|怎样|如何|咋|怎么样|哪|是不是|是否|有啥|多久|核实|看看|查|\b(?:check|how|any|is|are|did|has|have)\b/u;
    const reference = /刚才|刚刚|前面|之前|上次|上回|[那这](?:个|件|项|份|次|笔|轮|版|张|台)|第[\d一二三四五六七八九十]+[份个项]|\b(?:my|last|previous|that)\b/u;
    // Time and conversational references alone are not work objects. A bare status or outcome
    // question, on the other hand, can omit the subject entirely.
    return text.split(/[。;!\n]+|(?<=\?)/u).some(part => {
        const clause = part.trim();
        if (!clause || language.test(clause) || concept.test(clause))
            return false;
        if (!context?.viewRef && /^(?:请问)?(?:怎么|怎样|如何)判断/u.test(clause) && !reference.test(clause))
            return false;
        if (!context?.viewRef && /(?:怎么|怎样|如何)(?:判断|办|排查|解决|避免|预防|处理|应对|修复)|(?:一般|通常)有什么原因|\bhow (?:can i|to|should i)\b/u.test(clause)
            && !/进度|进展|结果|到哪|状态|是否|有没有|了没/u.test(clause))
            return false;
        if (context?.viewRef || turnIntent(clause) === 'progress')
            return true;
        if (question.test(clause) && /回执|原(?:请求|操作|提交|派发)?号|交测|交给?测试|通过检查|报错|日志|异常|故障|待处理|没关|导出|备份|成功|失败|版本|新版|旧版|补丁|产物|队列|提醒|缺陷|构件|发布包|\b(?:apk|bug|receipt|error|log)\b/u.test(clause))
            return true;
        if (state.test(clause) && (question.test(clause) || /木有/u.test(clause)))
            return true;
        if (question.test(clause) && /回归|重做|重跑|重新跑|断网前|动了啥|改了哪|清单/u.test(clause))
            return true;
        if (question.test(clause) && /(?:交给|托付|托办|吩咐|(?:办|做|弄|跑|处理)(?:过|完)?的(?:事|活))|(?:成|妥|好|弄|办|做|跑)了(?:没|吗|么|嘛)|有(?:结果|着落|回信)了/u.test(clause))
            return true;
        if (target.test(clause) && (question.test(clause) || /状态|结果|情况|消息|剩|待|看|只读|读取|好[了没]/u.test(clause)))
            return true;
        if (reference.test(clause) && /呢|消息|怎样|如何|咋|怎么样|到哪|好了|结果|情况|状态|还在|还有|\b(?:status|ready)\b/u.test(clause))
            return true;
        return /(?:做|弄|搞|跑|改|处理|打|修|发|交|签|办)了?(?:没|吗|么|嘛)|咋还没|现在呢|还有.{0,8}待/u.test(clause);
    });
}
// User constraints only narrow the reader. The model supplies the question and search terms, never the grant.
function constraints(original, hosts) {
    const text = normalize(instructionOf(original));
    const compact = normalize(original).replace(/[\s\p{P}\p{Cf}]/gu, '');
    const exclude = [], include = [];
    for (const h of hosts) {
        if (h.hostId === 'bot-local')
            continue; // The topic label never selects a computer.
        for (const clause of text.split(/[,。;!?\n]/u)) {
            const names = [h.hostId, h.label, ...(h.aliases ?? [])].map(normalize).filter(Boolean);
            if (!names.some(name => clause.includes(name) || /\bwindows\b/u.test(name) && /\bwin\b/u.test(clause)))
                continue;
            (/排除|除外|跳过|不是|别查|不查|不要查|不要用|except|exclude|without/u.test(clause) ? exclude : include).push(h.hostId);
        }
    }
    const selected = new Set(include.filter(id => !exclude.includes(id)));
    const ids = text.match(/h_[a-f0-9]{32}/gu) ?? [];
    if (ids.some(id => !hosts.some(h => h.hostId === id)) || include.length && !selected.size
        || namedComputer.test(text) && !include.length && !exclude.length
        || /受管(?:任务|命令|详情)|独立(?:个人)?(?:助手|机器人|bot)|(?:个人|自己|单独|直接)?配对(?:的)?(?:那台|这台|电脑|工作台)|删(?:除|掉).{0,8}(?:聊天|话题)|清空前/u.test(text)
        || /(?:另一个|其他|隔壁|别的)(?:号|项目)/u.test(compact)
        || /(?:其它|另(?:外)?(?:一?[个只台])?|其他|别的|不同|隔壁|跨)(?:的)?(?:账号|帐号|账户|帐户|(?:工作)?空间|bot|机器人|助手)|(?:别的|其他|另一个)(?:用户|人)的|(?:another|other|different)(?:bot|account|space|workspace)/u.test(compact))
        return { exclude: hosts.map(h => h.hostId) };
    const approval = /待批|审批|签批|批准|(?:我|本人)(?:来|去|亲自)?(?:批|确认)|\bapprovals?\b/u.test(text);
    const question = /提问|待答|回答|回复|答复|\bquestions?\b/u.test(text);
    const pluralStatus = /(?:哪些|多少|(?:几|[两二三四五六七八九十]|[2-9]|[1-9]\d+)\s*[个件项笔]|所有|全部|每[个件项笔])(?:的)?(?:任务|工作|委托|事|活)|(?:交代|安排|派发|委托)的(?:那|这)?几[个件项笔]|(?:任务|工作|委托)(?:都|全部)(?:完成|做好|结束|有进展)/u.test(text)
        && !/第\s*[一二三四五六七八九十\d]+|哪一|哪[个件项笔份]|(?:这|那|一|\b1)\s*[个件项笔](?:任务|工作|委托|事|活)/u.test(text);
    return { exclude, showChoices: true, ...focusConstraints(text), pluralStatus, approvalsOnly: approval && !question,
        broadRecap: /(?:帮我|替我|给我|你|都).{0,6}(?:干|做|办|处理)了?(?:些|点|过)?(?:什么|啥|哪些)/u.test(text),
        questionsOnly: question && !approval, dispatchOnly: /普通派发/u.test(text), ...(selected.size === 1 && { hostId: [...selected][0] }),
        otherHost: otherHost.test(text), requireOrdinal: /第\s*[一二三四五六七八九十\d]+\s*[项个份张件条]/u.test(text),
        ...(/(?:最后|最近|最新)(?:一次|一笔)?(?:交代|委托|安排|派发)/u.test(text) && { latest: 'assigned' }) };
}
function correctOrdinal(text, context, selection) {
    if (!context.viewRef)
        return context;
    const positions = [...instructionOf(text).normalize('NFKC').matchAll(/第\s*([一二三四五六七八九十\d]+)\s*(个\s*(?:文件|附件|文档)|[项个份张件条])/gu)];
    if (!positions.length)
        return context;
    const n = positions.at(-1)[1];
    const ordinal = /^\d+$/u.test(n) ? Number(n) : n === '二十' ? 20 : n.startsWith('十')
        ? 10 + '一二三四五六七八九'.indexOf(n.slice(1)) + Number(n.length > 1) : '一二三四五六七八九'.indexOf(n) + 1;
    if (ordinal < 1 || ordinal > 20 || positions.length > 2 || positions.length > 1 && !/不是|不对|改(?:问|成)|我说的是/u.test(text)) {
        return { timeZone: context.timeZone, viewRef: context.viewRef };
    }
    if (/份|文件|附件|文档/u.test(positions.at(-1)[2]))
        selection.fileOrdinal = ordinal;
    return { ...context, ordinal };
}
function describe(item, need) {
    const run = { accepted: '已受理，是否开始还未核实', running: '正在执行', ended: '本轮已结束',
        cancelled: '本轮已取消', failed: '本轮失败', interrupted: '本轮中断', unknown: '当前执行状态未核实' };
    const facts = item.facts ?? [];
    const parts = [item.goal === 'complete' ? '已核实整体完成' : run[item.run ?? 'unknown']];
    for (const fact of facts)
        if (fact.kind === 'recap' || fact.kind === 'pending' || fact.kind === need)
            parts.push(fact.text.replace(/。$/u, ''));
    if (item.goal === 'unverified')
        parts.push('整体完成情况未核实');
    if (item.artifact === 'readable')
        parts.push('已核实本版文件可打开');
    else if (item.artifact === 'declared')
        parts.push('有交付声明，能否打开未核实');
    else if (item.run === 'ended' || ['artifact', 'content', 'readiness'].includes(need))
        parts.push('交付文件未核实');
    const missing = { blocker: '阻塞原因', errors: '报错记录', pending: '本人处理资格',
        content: '本版完整正文', readiness: '交付条件' };
    if (need === 'changes' && !facts.some(f => f.kind === need))
        parts.push(changesGap);
    if (Object.hasOwn(missing, need) && !facts.some(f => f.kind === need))
        parts.push(`${missing[need]}未核实`);
    return `「${item.label}」${parts.join('，')}。`;
}
// A model may omit a qualifier or use the wrong date axis. Never repair that by
// searching additional topics. Ask for a narrower request before inspecting a candidate.
function missingConstraint(text, query, forRequester) {
    if (/缺陷|\bbugs?\b|几个没关|关了几个|未关闭|未解决/iu.test(text) && !/委托|电脑任务|派发记录/u.test(text)) {
        return '还未核实对应项目、查询条件和当前读取权限，请回原应用核对。';
    }
    if (/会议纪要里|(?:选|定).{0,6}(?:颜色|配色)|提醒过了|提醒过吗/u.test(text) && query.need === 'status') {
        return '需要核实原话题、原文或提醒记录，不能从任务进度推断。';
    }
    const period = query.period;
    const correction = explicitChange(text);
    if (correction !== undefined && !query.targetRef && (!query.hint || !correction.includes(normalize(query.hint)))) {
        return '请补充改查的工作名称或从原记录选择。';
    }
    const assignment = /(昨天|昨日|昨晚|今天|今日)(?:我)?(?:让你|请你|托你|叫你|交代|安排|委托|派发)/u.exec(text);
    if (assignment && period?.basis !== 'assigned') {
        return '尚未按委托日期核实，请补充工作名称或从原记录选择。';
    }
    if (/(?:上|本|这)(?:一)?(?:周|星期|礼拜|个?月)/u.test(text) && (!period || !('fromDay' in period)
        || /(?:让你|请你|托你|叫你|交代|安排|委托|派发)/u.test(text) && period.basis !== 'assigned')) {
        return '还没有核实这段时间的记录，请补充日期和工作名称。';
    }
    if (/(?:刚|刚才|刚刚|最近|今天|昨天|昨晚).{0,8}(?:有|哪)(?:了)?(?:一|几|哪|些).{0,5}(?:完成|搞定|做完|结束|交付)/u.test(text)
        && !assignment && period?.basis !== 'finished')
        return '尚未按完成时间核实。你想查看哪个时段完成的工作？';
    // A new requester is a constraint on an omitted object. A title carried over
    // from the previous discussion does not establish that relationship.
    if (requesterOf(text) && !query.targetRef && (!query.hint || !text.includes(normalize(query.hint)) && forRequester !== normalize(query.hint))) {
        return '请确认催办方对应的工作名称，我再核实进度。';
    }
    if (!query.hint && !query.targetRef && /(?:催促?|在等|等着|急着要|赶着用)/u.test(text)) {
        return '请确认在催的是哪件工作，我再核实进度。';
    }
    if (!query.hint && !query.targetRef && /(?:提醒|日历|日程|会议纪要|缺陷|\bbugs?\b)/u.test(text)) {
        return '还未定位到对应的来源，请回原应用核实。';
    }
}
function requesterOf(text) {
    const who = /(?:^|[,。!?;\n])\s*([\p{L}\p{N}]{2,16}?)(?:那边|这边)(?:又|还|一直|已经)?(?:在?催|在等|等着|急着要|赶着用)/u.exec(text)?.[1];
    return who && !/^(?:我们|你们|他们|对方)$/u.test(who) ? who : undefined;
}
/** The return text is constructed only from this turn's private proof table. */
export class WorkTurn {
    turn;
    context;
    instruction;
    focus;
    restricted;
    result;
    openedFile = false;
    need = 'status';
    verified = new Map();
    seen = new Map();
    periods = new Map();
    pending = new Map();
    tail;
    forRequester;
    // Only a direct statement by the user can link an omitted object to its recipient.
    // This validates a proposed name, and does not select a tool or grant access.
    checkRecipient(previous) {
        const who = requesterOf(this.instruction);
        if (!who)
            return;
        const names = new Set();
        for (const clause of normalize(instructionOf(previous)).split(/[,。;!\n]/u)) {
            const match = /^(?:([\p{L}\d ]{2,40})是给([\p{L}\d]{2,16})用的|给([\p{L}\d]{2,16})的是([\p{L}\d ]{2,40}))$/u.exec(clause.trim());
            if (match && (match[2] ?? match[3]) === who)
                names.add((match[1] ?? match[4]).trim());
        }
        this.forRequester = names.size === 1 ? [...names][0] : undefined;
    }
    constructor(turn, context, instruction = '', focus, restricted = false) {
        this.turn = turn;
        this.context = context;
        this.instruction = instruction;
        this.focus = focus;
        this.restricted = restricted;
    }
    get queue() { return this.turn.queue; }
    configure(size, check) { this.turn.configure(size, check); }
    async read(query, signal, started) {
        const key = botValueCanonicalJson({ scope: 'current', ...query });
        const existing = this.pending.get(key);
        if (existing && this.turn.current()) {
            const result = await existing;
            signal.throwIfAborted();
            return this.turn.active() ? result : unavailable;
        }
        // A reader owns one current snapshot and one view. Waiting parents never take inspection slots.
        const run = async () => {
            signal.throwIfAborted();
            if (!this.turn.active() || this.result?.outcome === 'shown_in_app' || this.result?.outcome === 'choose')
                return unavailable;
            return this.lookup(key, query, signal, started);
        };
        const next = this.tail ? this.tail.then(run) : run();
        this.tail = next;
        this.pending.set(key, next);
        try {
            return await next;
        }
        finally {
            if (this.pending.get(key) === next)
                this.pending.delete(key);
            if (this.tail === next)
                this.tail = undefined;
        }
    }
    async lookup(key, query, signal, started) {
        // A follow-up about a verified record keeps its date filter. The reader
        // still validates the opaque ref, binding, revision and current permissions.
        if (query.targetRef && !query.period) {
            const period = this.periods.get(query.targetRef);
            if (period)
                query = { ...query, period };
        }
        const dated = this.context ? constrainPeriod(this.instruction, query, this.context.timeZone, this.turn.time) : query;
        const prompt = !dated ? '还没有核实这段时间的记录，请补充日期和工作名称。' : this.context?.viewRef
            ? !this.context.ordinal && query.hint && !this.instruction.includes(normalize(query.hint)) && '请按原列表重新选择要核对的工作。'
            : missingConstraint(this.instruction, dated, this.forRequester);
        if (prompt) {
            this.result = { outcome: 'choose', coverage: 'unknown', prompt };
            return this.result;
        }
        if (this.seen.has(key) && (this.seen.get(key)?.() ?? true) || query.period && !this.context) {
            this.result = unavailable;
            return unavailable;
        }
        started?.();
        this.seen.set(key, undefined);
        this.need = query.need;
        this.result = unavailable;
        const previous = this.verified.get(key);
        if (previous && !previous.revision)
            return unavailable;
        const result = await this.turn.read(dated, signal, previous?.revision);
        if (result.outcome === 'found') {
            this.openedFile ||= result.items.some(fileContent);
            // The next lookup replaces the reader's current ticket. Keep each answer with its own local revalidation.
            const valid = this.turn.retained();
            if (!valid || !result.items.every(item => this.turn.verifies(item)))
                return unavailable;
            if (dated?.period)
                for (const item of result.items)
                    this.periods.set(item.ref, dated.period);
            const text = result.items.map(item => describe(item, this.need)).join('\n');
            this.verified.set(key, { valid, revision: result.items.length === 1 ? this.turn.revision(result.items[0]) : undefined,
                text: text + (result.coverage === 'complete' ? '' : ' 仅核实了部分来源，其他结果和总数未确认。') });
        }
        this.seen.set(key, this.turn.retained());
        this.result = structuredClone(result);
        return result;
    }
    async quick(signal, started) {
        const r = await this.read({ need: 'status' }, signal, started);
        return r.outcome === 'shown_in_app' || r.outcome === 'choose' || r.outcome === 'found' && r.items.some(i => i.run !== 'unknown' || i.facts?.length);
    }
    answer() {
        if (!this.turn.active())
            return gap;
        const r = this.result;
        if (r?.outcome === 'shown_in_app')
            return '';
        if (r?.outcome === 'choose' && 'prompt' in r)
            return r.prompt;
        if (r?.outcome === 'choose' && r.items.every(item => this.turn.verifies(item))) {
            return `请选要核对的工作。${r.items.map((v, i) => `${i + 1}. ${v.label}`).join('　')}`;
        }
        if (!this.verified.size) {
            // Ask only for missing coordinates. A model question can itself contain an unverified claim.
            if (this.restricted)
                return restrictedHost;
            if (this.need === 'changes')
                return '聊天回复不能证明实际改动，尚未核实对应版本的变更报告。';
            if (otherHost.test(this.instruction))
                return '还没核实另一台电脑上的记录。请补充工作名称或执行时段，以便区分不同批次。';
            if (delivery.test(this.instruction))
                return '还不能核实原请求是否送达，本次未重新提交。请指出是哪次请求或选择原投递记录。';
            if (recap.test(this.instruction))
                return '尚未核实原委托。请补充当时的工作名称或用途，方便找回对应记录。';
            if (/(?:可不可以|能不能|可以|能否)(?:直接|马上)?(?:处理|执行|修改|操作|重做|重跑|重打)(?:吗|么|呢|呀|啊|\?|。|$)/u.test(this.instruction)) {
                return '目前只能查证，尚未确认能否直接处理。需要先核对原对象、版本和操作权限，执行前还需你确认。';
            }
            return !r && !this.context?.ordinal && /[这那](?:件|项|份|次|轮|个)/u.test(this.instruction)
                ? '还不能核实这项工作。请补充工作名称，或在原列表中选择要核对的记录。' : gap;
        }
        const valid = this.proof();
        if (!valid?.())
            return '记录或授权已变化，请重新核对原工作和版本。';
        if (r?.outcome === 'found' && r.items.length === 1 && this.verified.size === 1 && !this.openedFile) {
            const revision = this.turn.revision(r.items[0]);
            if (revision)
                this.focus?.(revision, valid);
        }
        const parts = [...new Set([...this.verified.values()].map(v => v.text))];
        if (/(?:要|需|得|花|大概|预计).{0,8}(?:多久|多长时间|几分钟|几个小时)/u.test(this.instruction)) {
            parts.push('现有记录不足以可靠估算所需时间。');
        }
        const text = parts.join('\n');
        return r?.outcome === 'found' ? text : `${text}\n补查未能核实，请回原卡核对。`;
    }
    proof(recovery = false) {
        if (recovery && this.openedFile)
            return;
        if (!this.turn.active() || !this.verified.size || this.result?.outcome === 'shown_in_app')
            return;
        const checks = [...this.verified.values()].map(v => v.valid);
        return (scans = new Map()) => checks.every(valid => valid(scans));
    }
    end() { this.turn.end(); }
}
/** Owned by one authenticated socket and one active topic. No view is put in the turn event buffer. */
export class WorkConnection {
    threadId;
    live;
    send;
    requests;
    original;
    reader;
    answers = new Map();
    visible = new Map();
    first;
    last;
    focus;
    needsSelection = false;
    constructor(threadId, live, sources, now, send, requests = new Map(), original) {
        this.threadId = threadId;
        this.live = live;
        this.send = send;
        this.requests = requests;
        this.original = original;
        this.reader = new WorkReader(live, sources, now, (conn, device, frame, valid) => {
            const a = live()?.access;
            if (a?.connectionId !== conn || a.context.deviceId !== device || frame.threadId !== threadId)
                return false;
            const first = this.first;
            if (first?.id === frame.requestId && frame.seq === 1) {
                const { t: _, ...body } = frame;
                const result = parseBotWorkLookupResult(first.miss() && frame.phase !== 'clear' && frame.outcome === 'unavailable'
                    ? { schemaVersion: 1, requestId: first.id, outcome: 'needs_context' } : body);
                if (!result || !first.respond(result))
                    return false;
                this.first = undefined;
                if (result.outcome === 'needs_context')
                    return false;
            }
            else if (frame.phase === 'clear') {
                this.clear(frame.requestId, false);
                return send(frame);
            }
            else if (!send(frame))
                return false;
            if (frame.phase !== 'clear') {
                this.needsSelection = true;
                this.visible.set(frame.requestId, { seq: frame.seq, ref: frame.viewRef, valid });
                if (this.visible.size > 8)
                    this.clear(this.visible.keys().next().value);
            }
            return true;
        });
    }
    clear(requestId, notify = true) {
        if (this.last?.result.requestId === requestId)
            this.last = undefined;
        const view = this.visible.get(requestId);
        if (!view)
            return;
        this.reader.clear(view.ref, true);
        this.visible.delete(requestId);
        if (notify)
            this.send({ t: 'bot/work/view', schemaVersion: 1, threadId: this.threadId, requestId, seq: view.seq + 1, phase: 'clear' });
    }
    close() {
        this.reader.close();
        this.original?.clear();
        for (const id of this.visible.keys())
            this.clear(id);
        this.answers.clear();
        this.last = undefined;
        this.first = undefined;
        this.focus = undefined;
    }
    remember(messageId, text, turn) {
        const valid = turn.proof(true);
        if (!valid)
            return;
        this.answers.set(messageId, { text, valid });
        if (this.answers.size > 8)
            this.answers.delete(this.answers.keys().next().value);
    }
    restore(messageId) {
        const answer = this.answers.get(messageId);
        try {
            if (answer?.valid())
                return answer.text;
        }
        catch {
            this.close();
        }
        this.answers.delete(messageId);
        return WORK_RECHECK;
    }
    check(refresh = false) {
        try {
            const across = this.reader.revalidate();
            if (refresh) {
                this.original?.refresh();
                const scans = new Map();
                this.reader.refresh(scans);
                if (this.focus && !this.focus.valid(scans)) {
                    this.focus = undefined;
                    this.needsSelection = true;
                }
                for (const [id, view] of this.visible)
                    if (view.valid && !view.valid(scans))
                        this.clear(id);
                for (const [id, answer] of this.answers)
                    if (!answer.valid(scans))
                        this.answers.delete(id);
                if (this.last?.result.outcome === 'needs_context' && !this.last.valid(scans))
                    this.last = undefined;
            }
            return across;
        }
        catch (error) {
            this.close();
            throw error;
        }
    }
    used(id) { return this.requests.has(id); }
    entry(viewRef, entryRef, signal) {
        this.check(true);
        return this.original?.entry(viewRef, entryRef, signal) ?? this.reader.entry(viewRef, entryRef, signal);
    }
    async lookup(args, signal, reply) {
        const { requestId, threadId, query, schemaVersion: _, ...context } = args;
        const across = this.check();
        if (threadId !== this.threadId || query.scope === 'visible' && !across)
            throw denied();
        const key = createHash('sha256').update(botValueCanonicalJson(args)).digest('hex');
        if (this.requests.has(requestId)) {
            if (this.requests.get(requestId) !== key)
                throw new BotError('turn/request-id-conflict');
            if (this.last?.result.requestId !== requestId)
                throw new BotError('turn/result-unknown');
            if (!this.last.valid()) {
                this.clear(requestId);
                throw new BotError('turn/result-unknown');
            }
            reply(structuredClone(this.last.result));
            return;
        }
        if (this.requests.size >= 512)
            throw new BotError('turn/busy');
        this.requests.set(requestId, key);
        this.focus = undefined;
        const turn = this.reader.begin(requestId, context, { collection: query.need === 'recap' || query.need === 'pending' });
        this.last = undefined;
        let responded = false;
        this.first = { id: requestId, miss: turn.needsContext, respond: result => {
                // A local projection cannot revalidate the bytes of a previously opened file.
                if (result.outcome === 'needs_context' || result.phase === 'final' && !('items' in result && result.items.some(fileContent))) {
                    this.last = { result: structuredClone(result), valid: turn.retained() ?? turn.current };
                }
                responded = reply(result);
                return responded;
            } };
        try {
            await turn.display(query, signal);
        }
        catch (error) {
            if (responded) {
                this.clear(requestId);
                return;
            }
            throw error;
        }
        if (this.first?.id === requestId)
            throw new BotError('turn/result-unknown');
    }
    trial(requestId, text, modelId, context, services) {
        this.check();
        if (this.used(requestId))
            throw new BotError('turn/request-id-conflict');
        // Keep recognizing an explicitly named host after revocation so the query cannot fall through to a sibling.
        const hosts = this.reader.hosts;
        const selection = constraints(text, hosts);
        const instruction = normalize(instructionOf(text));
        if (context?.viewRef && !selection.requireOrdinal && (selection.latest || explicitChange(instruction) !== undefined))
            context = { timeZone: context.timeZone };
        if (!context?.viewRef && this.focus && (selection.earlier || selection.otherHost || continuesWork(instruction)))
            selection.focus = this.focus.revision;
        if (!context?.viewRef && this.needsSelection && continuesWork(instruction))
            selection.requireOrdinal = true;
        this.needsSelection = false;
        this.focus = undefined;
        const selected = correctOrdinal(text, context ?? { timeZone: 'UTC' }, selection);
        const turn = this.reader.begin(requestId, selected, selection);
        const restricted = selection.hostId ? !hosts.some(h => h.hostId === selection.hostId && h.actions.length)
            : namedComputer.test(instruction) && hosts.every(h => selection.exclude?.includes(h.hostId));
        const workTurn = new WorkTurn(turn, context && selected, instruction, (revision, valid) => { this.focus = { revision, valid }; }, restricted);
        return { workTurn, snapshot: () => {
                if (!turn.active())
                    return null;
                this.check();
                const view = this.visible.get(requestId);
                if (view) {
                    view.valid = turn.retained();
                    if (view.valid && !view.valid())
                        this.clear(requestId);
                }
                const grant = this.live();
                if (!grant)
                    return null;
                const { access, hosts } = grant;
                const exclude = selection.exclude ?? [];
                const only = selection.hostId ? [selection.hostId] : null;
                const workHosts = hosts.filter(h => !exclude.includes(h.hostId) && (!only || only.includes(h.hostId)));
                return { access, only, exclude, workHosts, services: services?.() ?? [], revision: access.grantRevision,
                    allowBusiness: !!workHosts.length, modelId, toolCalls: true };
            } };
    }
}
