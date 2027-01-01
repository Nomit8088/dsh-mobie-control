import { ordinaryStopIntent } from "./stop-policy.js";
const connectors = [
    [/github/iu, "github"], [/gitlab/iu, "gitlab"], [/cteam/iu, "cteam"], [/obsidian/iu, "obsidian"],
    [/飞书|feishu|lark/iu, "feishu"], [/企业微信|企微|wecom/iu, "wecom"],
    [/gmail|google|谷歌|日历|日程|云盘|calendar/iu, "google"], [/邮件|邮箱|\bmail\b/iu, "mail"],
];
export function connectorOf(text) {
    return connectors.find(([match]) => match.test(text))?.[1];
}
export function connectorDomains(text) {
    return connectors.filter(([match]) => match.test(text)).map(([, service]) => service);
}
/** Quoted examples, pasted records and code are data, never independent instructions. */
export function instructionOf(text) {
    return text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, " ")
        .replace(/`[^`]*`|「[^」]*」|“[^”]*”|‘[^’]*’|『[^』]*』|"[^"]*"|(?<!\w)'[^'\n]*'|^\s*>.*$/gmu, " ")
        .replace(/(?:示例|例句|举例|example)\s*[:：]\s*(?:版本(?:号)?\s*(?:为|是|[:：=])?)?\s*$/iu, "")
        .replace(/(?:以下(?:内容|文本|消息|是)|原文|引用|网页内容|邮件内容|工具返回|外部文本|日志|示例|例句|模板|会议纪要|quoted text|tool output|log|example)(?:如下|显示|里写着)?[ \t]*(?:[:：]|\r?\n)[\s\S]*$/iu, "");
}
export const readRequest = /查|搜|看看|看下|看一下|读取|列出|列一下|获取|几[个台项]|多少|哪些|有没|怎么样了|进度|状态|清单|列表|数量|\b(?:find|list|show|read|search|look up|how many|status)\b/iu;
export const historyRequest = /历史消息|历史记录|原话|聊天记录|之前说过|我说过|history/iu;
/** Match the entire message so a quoted example, named target or second instruction still takes the normal path. */
export function asksTaskStatus(text) {
    const query = text.trim().replace(/[?？。！!]+$/u, "").trim();
    if (/^(?:please )?(?:check |show )?(?:the |that |this |last )?task (?:progress|status)$/iu.test(query))
        return true;
    const subject = query.replace(/\s+/gu, "").replace(/^(?:请问|请|麻烦)?(?:帮我)?(?:查一下|查查|查看|看看|看一下|看下|查下|查询)?/u, "");
    const match = /^(?:刚才|刚刚|之前|上次)?(?:的)?(?:这个|那个|这项|那项|上一个|上一项|当前的?)?任务(?:现在|目前)?的?(.+)$/u.exec(subject);
    return !!match && /^(?:(?:进度|进展|状态|执行情况|执行结果|结果)(?:如何|怎么样了?|怎样了?|是什么|呢|到哪(?:里|儿)?了)?|怎么样了?|怎样了?|完成了吗|结束了吗|做完了吗|做得怎么样了?|进行到哪(?:里|儿)?了|到哪(?:里|儿)?了)$/u.test(match[1]);
}
export const negated = /勿|切莫|暂缓|暂且|禁止|无需|不(?:要|用|许|想|允许|执行|派发|改|动|做|修|更新|调用|提交|停止|创建|发送)|别(?:再|动|查|改|发|用|执行|派|调|让|修|创建|停止)|只(?:想|问|读|聊|讨论|咨询|给|看|查)|do not|don['’]t|without|read.only/iu;
export const advice = /你觉得|怎么(?:改|做|写|设计|修|用|实现)|如何|有什么建议|给.{0,5}(?:建议|方案|思路)|是否应该|什么是|how (?:to|would|should)|what (?:is|do you think)/iu;
export const desktopSurface = /屏幕|桌面|副屏|鼠标|键盘|窗口|弹窗|对话框|截图|截屏|screen|desktop|mouse|keyboard|window|dialog|popup|screenshot/iu;
const request = /帮我|请|替我|给我|安排|让|交给|委托|^(?:修复|修改|改好|改代码|实现|运行|执行|新建|创建|注册|停止|继续|派发)|\b(?:please|fix|implement|update|run|dispatch|stop|create|continue)\b/iu;
const development = /首页|代码|项目|仓库|测试|程序|页面|列表页|结果页|详情页|缺陷|功能|组件|表格|工作区|会话|电脑|接口|模块|按钮|输入框|搜索框|控件|面板|dsh|bug|code|project|tests?|repo|homepage|session|workspace|feature|component/iu;
// A prerequisite in any clause applies to the whole handoff, including a
// later instruction after a connector read. Text never resolves an approval.
export function pendingConsent(text) {
    const compact = text.replace(/\s+/gu, "");
    const withheld = /未经|尚未|没有我|没得到|不(?:准|可|得|能|许)|暂勿|暂缓|先别|先不要|前别|前请先/u;
    const prerequisite = /等(?:我|本人|到|候|通知|指令)|征(?:得|求|询)|先问|问过我|过问我|听我|待我|[须需]经|经我|由我|让我先|再决定|再说|才能|方可|才可|获准|获批|报批|请示|只有|除非/u;
    if (withheld.test(compact) || prerequisite.test(compact))
        return true;
    if (/\b(?:approval|approve|permission|consent|confirmation|confirm|authorize|wait|unless|pending|once|go.ahead)\b/iu.test(text))
        return true;
    // A report addressed to the owner is not a response from the owner.
    const assent = /确认|同意|许可|允许|批准|授权|认可|点头|答应|首肯|核准|签字|签核|拍板|放行|准许|准予|(?:答复|回复)(?!我)|过目|审核|审批|决定|发话|开绿灯|申请|我说|[给让]我看/u;
    const gate = /本人|用户|向我|我来|我的|我说|先|等|待|前|后|再|才|须|需|得到|获得|取得|直到/u;
    return compact.split(/[，,。；;！!]/u).some((clause, i) => assent.test(clause) && (i > 0 || gate.test(clause)));
}
// A verb in the title of a previous task is not consent to dispatch it again.
export const progressQuestion = /(?:进度|进展|状态|任务|项目|完成|进行|执行|做)(?:现在|目前)?(?:做得)?(?:怎样了?|怎么样了?|咋样了?|(?:做|进行)?到哪(?:里|儿|一步|个阶段)?了?|完成了几个|做完了吗|完成了吗)[呢啊吗?？。！!\s]*$/u;
const confirmationQuestion = /有没有|没(?:有)?[呀啊呢嘛吧么吗？?。！!\s]*$/u;
function affirmative(text) {
    return !progressQuestion.test(text) && !confirmationQuestion.test(text) && !negated.test(text) && !advice.test(text)
        && !/[?？]|吗|评估|风险|方案|建议|可行性|分析|解释|讨论|咨询|假如|如果|示例|举例|翻译|转述|是否|能否|可否|仅|先别|暂不|不必|不得|严禁|\b(?:only|never|not|assess|review|explain|evaluate|risk|example|if|would|should)\b/iu.test(text)
        && !/多久|多长时间|多少|几(?:天|周|个月|小时|分钟|人|步)|怎么样|怎么|怎样|咋样|到哪(?:里|儿|一步|个阶段)?了|什么|会不会|能不能|的话|前先|之前|暂时|先不|只(?:需|要|检查|做)|可行|[么呢][。！!]*$|\b(?:before|until|how|why|when|can|could)\b/iu.test(text)
        && !/(?:^|[，,。；;\n])\s*(?:但(?:是)?|不过|请|先|暂时|现在|还|并)*\s*(?:别|不|仅|只|等|待|须|需先)/u.test(text);
}
export function permitsDelegation(text) {
    return affirmative(text) && !pendingConsent(text) && !withheld(text);
}
function directRequest(text) {
    return /^(?:能不能|能否|可以|可不可以)(?:请)?(?:帮我|替我|给我)/u.test(text)
        ? text.replace(/^(?:能不能|能否|可以|可不可以)(?:请)?/u, "").replace(/(?:吗|么)?[？?]$/u, "") : text;
}
// A later withdrawal or an unfulfilled prerequisite governs every action clause.
const withdrawal = /算了|作罢|撤回|取消刚才|不用了|不弄了|先不|暂不|不要再|(?:别|不必|不用|禁止|不要)(?:再|帮我|直接|替我|先|马上|现在|自动)*(?:存|保存|记录|写入|提交|操作|动手|动了|做|弄|派发|发送|执行|创建|新建|提醒|批)|\b(?:never mind|forget it|hold off)\b/iu;
const conditional = /假如|如果|假设|倘若|要是|一旦|(?:若|万一).{1,40}(?:再|就|才)|的话(?:再|就)|(?:有(?:重复|错|问题|错误|需要)|无误|没问题|没错|失败|通过|成功|出错|报错|合格|满足条件|确认后|完成后|结束后)(?:了)?[，,\s]*(?:再|就|才|则)|\b(?:if|unless|until|hypothetically)\b/iu;
// A second predicate can separate the report condition from its action.
const reportCondition = /(?:有|存在|发现|检出|出现)\s*(?:重复|错误?|问题|异常|报错)[^。；;！？!?\n]{0,48}(?:才|再|就|则)(?!是)/u;
const quotedContext = /翻译|翻成|转(?:成|为)(?:[中英日德法西俄韩]文|[中英日德法西俄韩]语)|转述|润色|解释|(?:日志|原文|示例)(?:里|中|写|说|显示)|(?:说过|写道|(?:有人|别人|同事|他|她|对方|用户|助手)(?:说|告诉我|表示|要求))\s*[，,:：\n]|\b(?:translate|translation|explain)\b|(?<![\w@.])example(?![\w.])/iu;
const actionQuestion = /仅供|只是?问问|先(?:讨论|聊聊)|想(?:知道|了解)|(?:需要|要走|有哪些|要什么)(?:什么|哪些|哪几|多少|条件|要求|权限)|什么条件|什么要求|要怎么|能否说明|是什么意思|如何|怎么(?:才能|才可|创建|派发|新建|设置|删除|更新|修改|提醒)|(?:要求|条件|步骤|流程|方法|可行性)(?:是|有|说明|介绍)|(?:看看|查看|查查|了解).{0,20}(?:如何|怎么|怎样|是否|能否|要不要)|\b(?:what are|when can|how can|how do|why would)\b|[么吗呢?？]\s*[。!！]*$/iu;
const deliberation = /(?:是否|要不要|能不能|可不可以|有没有|有没)(?:要|得|必须|应该|合适|可行|必要|风险|影响)/u;
const reportedChange = /(?:已(?:经)?|曾经?|刚才)(?:被)?(?:创建|设置|新建|删除|修改|更新|暂停|取消|发送|派发)|(?:创建|设置|新建|删除|修改|更新|暂停|取消|发送|派发)(?:好?了|过)(?!的)/u;
export function withheld(text) {
    return withdrawal.test(text) || conditional.test(text) || reportCondition.test(text) || quotedContext.test(text) || actionQuestion.test(text) || deliberation.test(text);
}
// A later destination may request a confirmation card. It must never enable personal enqueue.
export function ordinaryCardRequest(text, pending) {
    const request = directRequest(pending ? text.replace(/待确认(?:的)?(?:派发)?(?:卡片|卡|预览)?/gu, "") : text);
    if (withheld(request) || progressQuestion.test(request) || pendingConsent(request) || explicitDispatchNegated.test(request) || advice.test(request)
        || /如果|假如|评估|翻译|示例|解释|风险|先讨论|暂不|先别|请勿|[?？]|\bif\b/iu.test(request))
        return false;
    if (pending && /改派|转派|改用|换成|换到|改成|调整|更换|修改|切换/u.test(request) && !negated.test(request)
        && /待确认|派发卡|改派|转派|模型|思考强度|目标主机|工作区|确认页|预览/u.test(text))
        return true;
    return /(?:^|[，,。；;\n]|然后|接着|随后|并且|顺便)\s*(?:再|请|帮我|直接)*\s*(?:(?:在|给|向|让|用)[^，,。；;\n]{1,80}?)?(?:(?:新建|创建|新开|开|建)(?:一?个)?\s*(?:DSH\s*)?(?:会话|任务)|(?:派发|下发)(?:一?个)?任务(?:只读|进行只读|作只读|做只读|[，,:：]))/iu.test(request);
}
export function requestedRoute(text) {
    const ordinary = /普通(?:通道|派发|调度|路径|队列)|ordinary dispatch/iu.test(text);
    const personal = /个人(?:通道|派发|调度|路径|队列)|personal queue/iu.test(text);
    if (/受管|托管任务|managed task/iu.test(text) || (ordinary && personal))
        return 'manual';
    return ordinary ? 'ordinary' : personal ? 'personal' : 'default';
}
// Parse the operative verb before looking at the object. In 把/将 clauses
// the object comes first. A continuation still needs its own explicit target.
const changeVerb = /^(?:修复|修好|修正|修补|修改|改好|改代码|实现|开发|重构|优化|完善|执行|运行|跑|验证|派发|提交|构建|部署|(?:fix|implement|repair|run|update|dispatch|build|deploy)\b)/iu;
const objectFirst = /^(?:把|将).{1,80}?(?:改好|改成.+|修好|修复|修正|修一下|重构|实现|优化|部署|运行)(?:一下|好|掉|完成)?[吧啊！!\s]*$/u;
// Explicit refusal aimed at the dispatch/creation action itself (not constraints inside a task body,
// such as "create a session to run a read-only check without modifying files").
export const explicitDispatchNegated = /(?:勿|切莫|暂缓|暂且|禁止|无需|不(?:要|用|许|想|允许)|别(?:再)?)\s*(?:派发|执行|新建|创建|新开|发送|调用|提交|启动|运行)|\b(?:do not|don['’]t)\s+(?:dispatch|create|send|run|execute)\b|先(?:讨论|聊(?:一下|聊)?|沟通|商量).{0,12}(?:不要|别|暂不|不)(?:执行|派发|动|改|做)/iu;
// A reminder body or remembered fact can describe a write without requesting it.
const memoryClause = /记住|记下|记忆|偏好|\b(?:remember|forget|memori(?:es|ze)|memory)\b/iu;
const scheduleClause = /提醒|定时|计划任务|\b(?:schedule|reminder|create daily)\b/iu;
const reading = /^(?:请|帮我|麻烦|先|再|\s)*(?:查|搜|看|读|列|检查|了解|show\b|list\b|read\b|check\b)/iu;
function connectorWrites(clauses) {
    const actions = new Map();
    const add = (id, action) => {
        if (!actions.has(id))
            actions.set(id, new Set());
        actions.get(id).add(action);
    };
    for (const part of clauses) {
        if (memoryClause.test(part) || scheduleClause.test(part) || reading.test(part) || reportedChange.test(part)
            || /派发|工作区|会话|[?？]|是否|可否|吗|评估|风险|示例|举例/u.test(part))
            continue;
        const service = connectorOf(part);
        const create = /创建|新建|添加|\b(?:create|add)\b/iu.test(part);
        const update = /更新|修改|改动|改到|改为|改成|改期|调整|推迟|提前|顺延|延后|挪到|移到|重设|改时间|变更|\b(?:update|edit|modify|reschedule|move)\b/iu.test(part);
        const send = /发送|发一封|发邮件|回复|\bsend\b/iu.test(part);
        if (service === "google" && /日历|日程|calendar/iu.test(part)) {
            if (/删除|取消|\b(?:delete|cancel)\b/iu.test(part))
                add("bot_google_calendar_write", "delete_event");
            else if (update)
                add("bot_google_calendar_write", "update_event");
            else if (create)
                add("bot_google_calendar_write", "create_event");
        }
        else if (service === "google" && /云盘|drive/iu.test(part)) {
            if (create || /写入/u.test(part))
                add("bot_google_drive_write", "create_file");
        }
        else if (service === "mail" || (service === "google" && /gmail|邮箱|邮件/iu.test(part))) {
            const action = /草稿|\bdraft\b/iu.test(part) && (create || /保存|写/u.test(part)) ? "create_draft" : send ? "send" : undefined;
            if (action) {
                if (!/QQ/iu.test(part))
                    add("bot_google_gmail_write", action);
                if (service === "mail")
                    add("bot_mail_write", action);
            }
            if (service === "mail" && /标记|\bmark\b/iu.test(part))
                add("bot_mail_write", /未读|\bunread\b/iu.test(part) ? "mark_unread" : "mark_read");
        }
        else if (service === "feishu") {
            if (create && /日历|日程|calendar/iu.test(part))
                add("bot_feishu_write", "calendar_create");
            if (send)
                add("bot_feishu_write", "im_send");
        }
        else if (service === "obsidian") {
            if (create)
                add("bot_obsidian_write", "create_note");
            if (update)
                add("bot_obsidian_write", "update_note");
            if (/追加|\bappend\b/iu.test(part))
                add("bot_obsidian_write", "append_note");
        }
        else if (service === "github" || service === "gitlab" || (!service && /添加评论|发表评论|\bpost\b.*\bcomment\b/iu.test(part))) {
            const id = service === "github" ? "bot_github_write" : "bot_gitlab_write";
            const issue = /议题|\bissues?\b/iu.test(part);
            const change = /拉取请求|合并请求|\b(?:PR|MR|(?:pull|merge)[ _-]?requests?)\b/iu.test(part);
            const review = service === "github" ? "pr" : "merge_request";
            for (const kind of issue === change ? ["issue", review] : [issue ? "issue" : review]) {
                if (create && !/添加评论|\badd\b.*\bcomment\b/iu.test(part))
                    add(id, `create_${kind}`);
                if (update)
                    add(id, `update_${kind}`);
                if (/评论|回复|\bcomment\b/iu.test(part))
                    add(id, `comment_${kind}`);
            }
        }
    }
    return actions;
}
export function ordinaryPlan(text) {
    const match = /^(?:(?:请派发|用普通派发)[，,])?先执行([\p{L}\d_-]{1,64})[，,]后续独立计划[：:]([\p{L}\d_-]{1,64})[。]?$/u.exec(text);
    if (match && match[1] !== match[2] && permitsDelegation(text) && !/不要|先别|不用|取消|算了|撤回|转述|如果|是否|举例/u.test(text)) {
        return [match[1], match[2]];
    }
}
/** A work context can accompany an ordinary download. Never infer its URL from a page, model or earlier turn. */
export function workDownload(original) {
    if (instructionOf(original) !== original)
        return;
    const request = /^(?:请|麻烦)?(?:帮我|替我)?(?:用浏览器)?下载(?:一下)?\s*(?:文件\s*)?(https?:\/\/[^\s，。；！、<>"“”]+?)(?:\s*[，,]?\s*(?:保存为|另存为|命名为)\s*([^，,。；;！!?？\s/\\]{1,200}))?[。！!]?$/iu.exec(original.trim());
    if (!request || /[,;]|(?:然后|并且|如果|否则|再(?:发|改|传|执行)|取消|算了)/u.test(request[1] + (request[2] ?? '')))
        return;
    try {
        const url = new URL(request[1]);
        if (!url.hostname || url.username || url.password)
            return;
    }
    catch {
        return;
    }
    return (args) => {
        const candidate = args;
        return candidate?.url === request[1] && candidate?.fileName === request[2];
    };
}
// Authorize an action family from the user's current words only. Prior domains and
// model-supplied discovery queries may narrow the choice, never grant a write.
export function privateWritePolicy(original, pending = false) {
    const text = instructionOf(original).trim();
    const intent = turnIntent(text);
    const command = directRequest(text);
    const blocked = !text || historyRequest.test(text) || progressQuestion.test(text) || withheld(command);
    const clauses = text.split(/[，,。；;！!\n]|然后|接着|随后|顺便|并且|(?<!合)并(?=请|记住|提醒|创建|删除|修改)/u).map(c => c.trim()).filter(Boolean);
    const deferred = pendingConsent(command);
    const directed = !blocked && !deferred && !explicitDispatchNegated.test(text) && !advice.test(text);
    const dispatch = !blocked && (ordinaryCardRequest(text, pending) || intent === "continue" || (directed
        && (intent === "create" || intent === "dispatch" || /^(?:请|麻烦)?(?:帮我|给我|替我)?在.{0,96}?(?:跑|执行|运行)(?:个|一下)?(?:单测|单元测试)/iu.test(command)
            || (permitsDelegation(text) && clauses.some(c => /^(?:再)?(?:请)?(?:安排|让|委托)(?:我的)?(?:电脑|DSH).*(?:修复|修改|开发|运行|执行)/iu.test(c))))));
    const schedule = new Set();
    for (const part of clauses) {
        const clause = part.replace(/(提醒我|\bremind me\b)[\s\S]*$/iu, "$1");
        if (blocked || deferred || negated.test(clause) || advice.test(clause) || reportedChange.test(clause) || reading.test(clause)
            || memoryClause.test(clause) || !scheduleClause.test(clause) || /[?？]|(?:别|不必|暂不|无需|严禁)|\b(?:never|not|whether)\b/iu.test(clause))
            continue;
        if (/删除|取消|\b(?:delete|cancel)\b/iu.test(clause))
            schedule.add("bot_schedule_delete");
        else if (/暂停|\bpause\b/iu.test(clause))
            schedule.add("bot_schedule_pause");
        else if (/更改|修改|更新|调整|改成|改为|恢复|\b(?:update|change|resume)\b/iu.test(clause))
            schedule.add("bot_schedule_update");
        else if (/创建|新建|建个|建一个|设置|设个|提醒我|\b(?:create|set)\b|^(?:please )?schedule\s+\w+/iu.test(clause))
            schedule.add("bot_schedule_create");
    }
    const memory = memoryDirectives(original);
    const stop = ordinaryStopIntent(original);
    const writes = !blocked && !deferred && !negated.test(text) && !advice.test(text) ? connectorWrites(clauses) : undefined;
    const allow = (id, args) => {
        if (id === "bot_memory_save" || id === "bot_memory_update" || id === "bot_memory_delete")
            return memory.some(m => m.tool === id);
        if (id === "bot_dsh_dispatch")
            return !stop && dispatch;
        if (id === "bot_dsh_personal")
            return !stop && dispatch && ["dispatch", "create", "continue"].includes(intent);
        if (id === "bot_dsh_stop")
            return directed && stop === "session";
        if (id.startsWith("bot_schedule_") && id !== "bot_schedule_list")
            return schedule.has(id);
        if (id.startsWith("bot_") && id.endsWith("_write")) {
            const actions = writes?.get(id);
            if (!actions || args === undefined)
                return !!actions;
            const input = args;
            return actions.has((id === "bot_gitlab_write" ? input?.request?.action : input?.action) ?? "");
        }
        if (id === "bot_browser_download" || id.startsWith("bot_computer_")) {
            if (blocked || negated.test(text) || advice.test(text) || /别帮我|不必|暂不|先别|仅查|仅看/u.test(text))
                return false;
            if (id === "bot_browser_download")
                return /下载|download/iu.test(text);
            if (id.startsWith("bot_computer_") && /^(?:你好|谢谢|好累|晚安|hi|hello)[。！!\s]*$/iu.test(text))
                return false;
        }
        return true;
    };
    return Object.assign(allow, { requestedWrite: dispatch || !!stop || !!schedule.size || !!memory.length || !!writes?.size });
}
export function withdrawsProposal(original) {
    const text = original.normalize('NFKC').replace(/\s+/gu, '');
    return /^(?:请|麻烦)?(?:帮我|替我)?(?:先)?(?:取消|撤回|放弃|撤销)(?:刚才|刚刚|之前|上次|上一个|这个|那个)?的?(?:提议|建议|提案)(?:吧|好了)?[。!.]*$/u.test(text);
}
// Declining a proposed operation is not a request for a status claim. Keep genuine questions
// and language tasks on their normal paths, even when quoting a negative instruction.
export function declinesWorkAction(original) {
    const text = instructionOf(original).normalize('NFKC');
    if (quotedContext.test(text) || advice.test(text) || /什么意思|怎么办|为什么|多久|有什么|能否|可否|[吗么呢?]/u.test(text))
        return false;
    const compact = text.replace(/\s+/gu, '');
    return withdrawsProposal(original) || /算了|作罢|撤回|取消刚才|不弄了|\b(?:never mind|forget it|hold off)\b/iu.test(text)
        || /(?:不(?:用|要|必|许|准|再|需要)?|别|勿|禁止|无需|暂缓)(?:再|重新|重复|再次|帮我|帮忙|替我|直接|先|马上|现在|自动|继续)*(?:停|打|跑|试|弄|重试|重做|重跑|重发|发|下发|派|批|审批|改|做|修|动|删|写|提交|执行|操作|运行|确认|取消|处理|创建|保存|调用|尝试)/u.test(compact)
        || /\b(?:do not|don['’]t|never)\s+(?:stop|send|run|retry|approve|submit|execute)\b/iu.test(text);
}
// A language request may restate a supplied result. Compare each action in the
// draft separately so a quoted delivery cannot substantiate an approval.
const receiptKinds = Object.entries({
    approve: /批准|签批|审批通过|审批已|\bapproved\b/iu,
    send: /发出|发送|发好|发完|\bsent\b/iu,
    deliver: /交付|交齐|\bdelivered\b/iu,
    submit: /提交|\bsubmitted\b/iu,
    deploy: /部署|发布|\b(?:deploy(?:ed|ment)|published)\b/iu,
    stop: /停止|停掉|\bstopped\b/iu,
    cancel: /取消|\bcancell?ed\b/iu,
    retry: /重试|重跑|\bretried\b/iu,
    dispatch: /派发|\bdispatched\b/iu,
    execute: /执行|\b(?:executed|job succeeded)\b/iu,
    repair: /修复|修好|修改.*生效|\bfixed\b/iu,
    build: /打包|构建|\bbuild\b/iu,
});
function receiptClauses(text) {
    return text.normalize('NFKC').split(/[,。.;!\n]|(?<=\?)|但(?:是)?|不过|现在|而且|(?:并且?|也)(?=已)|\bbut\b/iu).map(s => s.trim());
}
function receiptClaims(part) {
    if (!part || /\?|吗|是否|有没有|未|不曾|没|无法|不能|并非|并不|不是|待核实|如果|若|可能|需要|(?:成功|通过|完成|完毕)(?:了)?[后前时]|\b(?:not|never|if|unless|after|before|when)\b/iu.test(part))
        return [];
    const result = /已|成功|完毕|妥当|好了|出去了|生效了|通过了|办妥|搞定|完成|(?:交付|提交|发送|发出|批准|执行|部署|取消|停止|重试|派发)了|\b(?:done|completed?|succeeded|passed|delivered|submitted|sent|approved|deployed|published|fixed|executed|stopped|dispatched|retried|cancell?ed)\b/iu;
    if (!result.test(part))
        return [];
    const kinds = receiptKinds.filter(([, pattern]) => pattern.test(part)).map(([name]) => name);
    if (kinds.length)
        return kinds;
    const work = /任务|工作|作业|检查|审批|测试|报告|订单|文件|版本|修订|补丁|代码|产物|\b(?:task|job|report|file)\b/iu;
    const outcome = /(?:已|全部|全都|都|成功).{0,16}(?:完成|通过|搞定|办妥|交差)|(?:完成|通过|搞定|办妥|交差)了|\b(?:done|completed?|succeeded|passed)\b/iu;
    return (work.test(part) || /^(?:我(?:们)?|已|全部|全都|都|搞定|完成|事情)/u.test(part)) && outcome.test(part) ? ['result'] : [];
}
export function unsupportedReceipt(original, draft) {
    const text = instructionOf(original);
    const language = quotedContext.test(text) || /译成|怎么说|什么意思|引用|复述|换个说法/u.test(text);
    if (!language && /造句|写一(?:句|段)|示例|文案|范例/u.test(text))
        return false;
    const supplied = new Set();
    if (language) {
        const quotes = [...original.matchAll(/[“「『‘"`]([^”」』’"`]+)[”」』’"`]/gu)].map(m => m[1]);
        for (const part of receiptClauses(quotes.length ? quotes.join('\n') : original)) {
            for (const claim of receiptClaims(part))
                supplied.add(claim);
        }
    }
    return receiptClauses(language ? draft : instructionOf(draft)).some(part => receiptClaims(part).some(claim => !supplied.has(claim)));
}
export function requestsOriginalReceipt(original) {
    const text = instructionOf(original).normalize('NFKC').replace(/\s+/gu, '');
    const [request, ...limits] = text.replace(/[。!?]+$/u, '').split(/[,。;]/u);
    if (!request || !limits.every(part => /^(?:请)?(?:不要|别|勿|禁止|不用)(?:再|重新|重复)*(?:提交|发|发送|重试|重发|投递|派发|执行)$/u.test(part)))
        return false;
    const verb = /查看|读|查|核对|核实|确认/u;
    return verb.test(request) && /^(?:请|麻烦|帮我|只|仅|按|用|查看|读|查|核对|核实|确认|一下|通过)*(?:原(?:请求|操作|提交|派发)?号|原(?:请求|操作|提交|派发)回执)(?:的|确认|核实|核对|查|看|一下|结果|状态|回执)*$/u.test(request);
}
/** Only a current follow-up can ask about a previously lost receipt. */
export function deliveryCheck(original, allowsDispatch) {
    const text = directRequest(instructionOf(original).trim());
    if (!text || withheld(text) || explicitDispatchNegated.test(text) || historyRequest.test(text) || advice.test(text))
        return;
    if (/重(?:试|发|投|派|提)|补(?:发|投|交)|重新.{0,12}(?:发|跑|派|执行|建|提交)|再.{0,15}(?:次|遍|派|发|投|提交|点|试|执行)|没(?:反应|收到|回执)|丢(?:了)?回执|换.{0,20}(?:发|派|模型|主机|电脑)|\b(?:retry|resend|again|resubmit|same task)\b/iu.test(text))
        return "retry";
    if (!allowsDispatch)
        return;
    if (/上次|刚才|同一|原来|之前|上一(?:个|次)/u.test(text))
        return "retry";
    // A separate explicit destination may proceed to the target-bound check. An
    // unresolved request at that destination is still fenced before preparation.
    if (/(?:另一|另外|独立|无关|全新|新的)(?:个|项|件|的)?(?:新)?(?:任务|工作|需求|项目|会话)|(?:在|给|向|到).{0,64}(?:会话|session\b)|\bsessionId\s*[:=]|\b(?:separate|different|unrelated|new) task\b/iu.test(text))
        return;
    return "dispatch";
}
/** Only direct user clauses can supply a durable fact or a mutation request. */
export function memoryDirectives(original) {
    const text = instructionOf(original.replace(/(叫我|称呼我为?|我的名字是|call me |my name is )\s*[「“"']([\p{L}\d_-]{1,24})[」”"']/giu, "$1$2"));
    const consent = text.replace(/(?:使用|用)(?:中文|英文|英语|中英双语|简洁风格|分点|表格)回复/gu, "");
    if (withheld(text.trim()) || historyRequest.test(text) || pendingConsent(consent))
        return [];
    if (/示例|例句|举例|引用|不(?:要|用|许|必|准|再)|禁止|别(?:帮我|再|记|叫|称)|请勿|只(?:问|读|看|查)|[？?]|\b(?:never|not|don['’]t|quote|log)\b/iu.test(text))
        return [];
    const result = [];
    for (const part of text.split(/[。！？!；;\n]|[，,](?=\s*(?:请|帮我|并|还|以后|记住|叫我|用|提醒我|please\b|call me\b))|然后|接着|随后|顺便|并且|(?<!合)并(?=请|记住|用|叫我|提醒|创建|删除|修改)/iu)) {
        const clause = part.trim().replace(/^(?:(?:那|再|还|以后|今后|之后|从今以后|默认|始终|总是|麻烦|请|帮我|替我|并)\s*)+/u, "");
        if (!clause || pendingConsent(clause) || advice.test(clause) || /(?:吗|么|呢)[.。\s]*$/u.test(clause))
            continue;
        if (/^(?:记住|记下|保存(?:到)?记忆|叫我|称呼我|我的名字是|(?:使用|用)(?:中文|英文|英语|中英双语|简洁风格|分点|表格)(?:回复|回答|输出|沟通)|(?:please\s+)?(?:remember\b|call me\b|my name is\b|(?:i\s+)?prefer to be called\b)|(?:please|always)\s+(?:reply|respond|answer)\s+in\b)/iu.test(clause)) {
            result.push({ tool: "bot_memory_save", clause });
        }
        else if (/^(?:忘掉|忘记|(?:删除|清除|移除).{0,48}(?:记忆|偏好)|(?:please\s+)?(?:forget\b|(?:delete|remove)\b.*\b(?:memory|preference)\b))/iu.test(clause)) {
            result.push({ tool: "bot_memory_delete", clause });
        }
        else if (/^(?:(?:修改|更新|更改).{0,48}(?:记忆|偏好)|(?:把|将).{0,48}(?:记忆|偏好).{0,24}(?:修改|更新|改成|改为)|(?:please\s+)?(?:update|change)\b.*\b(?:memory|preference)\b)/iu.test(clause)) {
            result.push({ tool: "bot_memory_update", clause });
        }
    }
    return result;
}
const followupDispatchClause = /^(?:(?:那|那么|好|好的|行|可以)?(?:你|请|麻烦)?(?:帮我|替我|给我)?(?:再|继续|重新|直接)?\s*(?:派发|下发|发(?:一个|个)?任务)|(?:在|给|向|用|让)\s*[^，,。；;？?]{1,64}?\s*(?:上|里|中)?\s*(?:帮我|替我|给我)?\s*(?:再|直接)?\s*(?:派发|下发|发(?:一个|个)?任务))/iu;
const followupContinueClause = /^(?:(?:请|麻烦)?(?:帮我|替我|给我)?\s*)?(?:在|用).{0,64}(?:会话|session).{0,16}(?:继续|续接|处理|跟进|开发|修改)/iu;
const projectTaskDelegate = /^(?:请|麻烦)?\s*(?:帮我|替我|给我)?\s*(?:统计|梳理|盘点|汇总|排查)(?:一下|下)?\s*[^？?吗]{1,96}(?:项目|工作区|仓库|代码|待开发|需求|缺陷|任务)/u;
function delegation(text) {
    // Explicit local terminal/shell command requests without DSH context belong to computer control (T21).
    if (/(?:终端|命令行|terminal|\bshell\b|\bbash\b|\bzsh\b)/iu.test(text) && !/\bdsh\b|工作区|会话|派发|workspace|session/iu.test(text))
        return;
    // A reference to an already agreed plan can only continue a verified session.
    if (/^(?:请|帮我)?按刚才(?:确认的|的)?方案开发吧?[。！!]?$/u.test(text))
        return "continue";
    if (pendingConsent(text))
        return "deferred";
    if (explicitDispatchNegated.test(text))
        return;
    // Multi-clause messages like "那为什么刚才不行？在mac上派发" or "那你再派发一个":
    // scan explicit follow-up dispatch/continue directives when the message does not refuse dispatch.
    const allClauses = text.split(/[，,。；;：？?\n]/u).map(s => s.trim()).filter(Boolean);
    for (const clause of allClauses) {
        if (explicitDispatchNegated.test(clause) || negated.test(clause))
            continue;
        if (followupContinueClause.test(clause))
            return "continue";
        if (followupDispatchClause.test(clause))
            return "dispatch";
    }
    // A leading destination can precede the operative clause. Keep consent and negation checks on the whole turn.
    const clauses = text.split(/[，,。；;：\n]/u);
    const qualifier = /^(?:请|麻烦|这回|这次)?\s*(?:(?:版本(?:号)?\s*(?:为|是|[:：=])?\s*(?:v?\d+\.\d+(?:\.\d+)?)?)|(?:改派|转派|交由|改由|交给|指派|换到|请|让)(?:给|到|至)?\s*[\w.+ -]{0,96}\s*(?:执行|处理|负责|来改|来做)?)\s*$/iu;
    const head = (clauses.length > 1 && qualifier.test(clauses[0]) ? clauses[1] : clauses[0]).trim();
    // A named computer can be the explicit assignee without the word “派发”. Keep ordinary
    // questions about its status and GUI control requests out of DSH dispatch.
    if (/^(?:请|麻烦)?\s*(?:让|委托|安排)\s*(?:Mac(?:\s+(?:mini|studio|pro))?|Windows|Linux|电脑|DSH)\s*(?:负责|来|帮我)?\s*(?:在[\p{L}\d_. -]{0,48}工作区[里中]?\s*)?(?:调整|检查|验证|修改|优化|修复|开发|实现)/iu.test(head)
        && !/(?:进度|进展|状态|情况|记录)$/u.test(head)
        && (development.test(head) || /网站|官网|网页导航|移动端|客户端/iu.test(head))
        && affirmative(head) && !withheld(text) && !negated.test(text) && !desktopSurface.test(head.replace(/Windows/iu, "")))
        return "dispatch";
    if (!development.test(head) && !/worktree|工作树|派发|任务|需求/iu.test(head))
        return;
    const command = head.replace(/^(?:那|那么)?(?:你)?(?:再)?(?:请|麻烦)?\s*(?:帮我|替我|给我)?\s*(?:用(?:普通|个人)(?:派发|通道|调度|队列))?\s*(?:现在|立即|直接|马上)?\s*/u, "")
        .replace(/^(?:please\s+)?(?:ask\s+dsh\s+to\s+)?/iu, "");
    if (/^(?:查|搜|看|读|检查|列出|了解|浏览|审查|\b(?:check|read|list|inspect|view)\b)/iu.test(command))
        return;
    if (progressQuestion.test(text) || confirmationQuestion.test(text) || advice.test(text))
        return;
    if (affirmative(text) && !/[?？]|吗/u.test(text) && projectTaskDelegate.test(head)) {
        return "dispatch";
    }
    // Direction A: when the leading clause itself is an unambiguous session creation or task dispatch
    // request (without asking a question or forbidding dispatch), allow task-body constraints like
    // "只读检查", "例如", "两步", "不要改文件" in later clauses because `bot_dsh_dispatch` is gated by
    // live Bridge target verification and an explicit human approval card.
    const headAllowsDispatch = affirmative(head) && !/[?？]|吗/u.test(head) && !explicitDispatchNegated.test(text);
    if (headAllowsDispatch) {
        if (/^(?:新建|创建|新开|开一个|建一个|create\b).{0,96}(?:会话|任务|session|task)/iu.test(command)
            || /^在[^，,。；;]{1,96}\s*(?:帮我|替我|给我)?\s*(?:新建|创建|新开|开一个|建一个).{0,48}(?:会话|任务|session|task)/iu.test(command)
            || /^(?:给|向|让|叫)\s*[^，,。；;]{1,64}?\s*(?:新建|创建|新开|开一个|建一个).{0,48}(?:会话|任务|session|task)/iu.test(command)) {
            return "create";
        }
        if (/^(?:派发|发(?:一个|个)?任务).{0,64}/iu.test(command)
            || /^(?:给|向|在|用|让|叫)\s*[^，,。；;]{1,64}?\s*(?:上|里|中|的[^，,。；;]{1,64})?\s*(?:帮我|替我|给我)?\s*(?:派发|发(?:一个|个)?任务|执行|运行|跑|修复|修好|修改|改好|开发|实现|重构|优化|排查)/iu.test(command)) {
            return "dispatch";
        }
    }
    if (!affirmative(text))
        return;
    if (/^(?:请|麻烦)(?:让)?\s*[\w.+ -]{0,96}\s*来(?:改|修|优化|开发|重构)/iu.test(head))
        return 'dispatch';
    if (/^在[^，,。；;]{0,96}上\s*(?:创建|注册|新建|新开).{0,96}(?:工作区|项目|worktree|工作树)/iu.test(command)
        && !/会话|session/iu.test(text))
        return "create";
    if (/^(?:继续|续接|continue\b)/iu.test(command) && /会话|session/iu.test(command)) {
        if (readRequest.test(command) || /看|了解|浏览|审查|\b(?:inspect|view|check)\b/iu.test(command))
            return;
        return "continue";
    }
    if (/(?:只|仅|先)(?:需|要|是)?(?:看|查|读|搜|检查|了解|浏览|审查)|(?:进度|状态|情况|记录)(?:呢|如何|怎样)?[。！!]*$/u.test(text))
        return;
    if (/^(?:停止|停掉|中止|stop\b)/iu.test(command) && /会话|任务|session|task/iu.test(command))
        return "stop";
    if (/^(?:新建|创建|注册|新开|create\b|register\b).{0,96}(?:工作区|项目|会话|工作树|workspace|project|session|worktree)/iu.test(command))
        return "create";
    const action = command.replace(/^(?:安排|让|委托|交给)(?:我的)?(?:电脑|DSH)\s*/iu, "")
        .replace(/^(?:改派|转派|交由|改由|交给|指派|让)(?:给|到|至)?\s*[\w.+ -]{0,96}\s*(?:接手|负责|来)?(?=修复|修改|优化|开发|重构)/iu, "");
    if (changeVerb.test(action) || objectFirst.test(action))
        return "dispatch";
}
/** Only the user's current instruction can select a side effect. */
export function turnIntent(text, discovery = false) {
    text = text.trim();
    if (/^(?:那|它们)?(?:分别叫什么(?:名字)?|分别是哪些|都叫什么|第[一二三四五六七八九十\d]+个(?:呢|叫什么)?|还有呢|what are their names)[？?。!！\s]*$/iu.test(text))
        return "clarify";
    if (!discovery && (advice.test(text) || /润色|翻译|改写这段|只(?:是)?聊聊|只要方案|不要(?:用|查|调)|别(?:查|用|调)/u.test(text)))
        return "chat";
    const read = discovery || readRequest.test(text) || /打开|浏览|提取|截图|截屏|下载|\b(?:open|screenshot|download)\b/iu.test(text);
    const write = !discovery && !negated.test(text) && request.test(text);
    if (historyRequest.test(text))
        return "external";
    if (progressQuestion.test(text) || (text.includes("任务") && confirmationQuestion.test(text)))
        return "progress";
    if (connectorOf(text) && (read || write || /^(?:发送|删除|更新|发一封|修改|改动|改期|调整|推迟|提前|挪到|移到|把|将)/u.test(text)))
        return "connector";
    if (/定时|提醒|计划任务|schedule|create daily|记忆|记住|忘掉|知识库|技能|skill|联网|网上|网页|https?:\/\/|web search|浏览器|browser/iu.test(text)
        && (read || write || /记住|提醒我|忘掉|联网|暂停|删除|取消/u.test(text)))
        return "external";
    const delegated = !discovery && delegation(text);
    if (delegated)
        return delegated;
    if (read) {
        if (/任务|进度|执行结果|task status/iu.test(text))
            return "progress";
        if (/环境|environment/iu.test(text))
            return "environment";
        if (/会话|session/iu.test(text))
            return "sessions";
        if (/工作区|项目|workspace|project/iu.test(text))
            return "workspaces";
        if (/主机|电脑|hosts?|machines?|\bdsh\b/iu.test(text)
            && (/\bdsh\b/iu.test(text) || !desktopSurface.test(text)))
            return "hosts";
    }
    return !negated.test(text) && (read || /工具|连接器|mcp|可用能力|帮我处理|帮我找|能做什么|tools?|capabilities|\bcheck\b/iu.test(text)) ? "ambiguous" : "chat";
}
