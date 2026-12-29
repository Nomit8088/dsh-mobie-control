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
    return text.replace(/```[\s\S]*?(?:```|$)/gu, " ")
        .replace(/`[^`]*`|「[^」]*」|“[^”]*”|‘[^’]*’|『[^』]*』|"[^"]*"|^\s*>.*$/gmu, " ")
        .replace(/(?:示例|例句|举例|example)\s*[:：]\s*(?:版本(?:号)?\s*(?:为|是|[:：=])?)?\s*$/iu, "")
        .replace(/(?:以下(?:内容|文本|消息|是)|原文|引用|网页内容|邮件内容|工具返回|外部文本|日志|quoted text|tool output)\s*[:：][\s\S]*$/iu, "");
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
    return affirmative(text) && !pendingConsent(text);
}
// A later destination may request a confirmation card. It must never enable personal enqueue.
export function ordinaryCardRequest(text, pending) {
    const request = pending ? text.replace(/待确认(?:的)?(?:派发)?(?:卡片|卡|预览)?/gu, "") : text;
    if (progressQuestion.test(request) || pendingConsent(request) || explicitDispatchNegated.test(request) || advice.test(request)
        || /如果|假如|评估|翻译|示例|解释|风险|先讨论|暂不|先别|请勿|[?？]|\bif\b/iu.test(request))
        return false;
    if (pending && /改派|转派|改用|换成|换到|改成|调整|更换|修改|切换/u.test(request) && !negated.test(request))
        return true;
    return /(?:^|[，,。；;\n]|然后|接着|随后|并且|顺便)\s*(?:再|请|帮我|直接)*\s*(?:(?:在|给|向|让|用)[^，,。；;\n]{1,80}?)?(?:新建|创建|新开|开|建)(?:一?个)?\s*(?:DSH\s*)?(?:会话|任务)/iu.test(request);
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
