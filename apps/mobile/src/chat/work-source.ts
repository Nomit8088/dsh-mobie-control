import {
  BOT_SHARED_GROUP_ANCHOR, BotError, checkBotWorkAccess, parseBotWorkLookupArgs, parseBotWorkLookupResult,
  type BotWorkAccess, type BotWorkLookupArgs, type BotWorkLookupResult,
} from "@dsh-mobile/protocol";

export interface WorkSource {
  readonly nodeId: string;
  readonly botId: string;
  readonly grantEpoch: number;
  readonly name: string;
  readonly nodeName: string;
}

type Identity = Pick<WorkSource, "nodeId" | "botId">;
type Route = { kind: "local" } | { kind: "blocked" } | { kind: "personal" } | { kind: "choose"; options: WorkSource[] }
  | { kind: "remote"; source: WorkSource };

const sameBot = (a: Identity, b: Identity) => a.nodeId === b.nodeId && a.botId === b.botId;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();

const work = /任务|工作|分析|进度|进展|状态|结果|待办|派发|交代|审批|(?:做|弄|跑|改|修|打|办|处理)(?:完|好|妥|得|出来)|完成|交付|搞定|报告|回执|卡[在住着]|报错|安装包|表格|报表|文件|文档|打(?:好|出来)?的?包|[个份的]包|构建|交给|委托|详情|内容|(?:几|多少)[项件个]?事|好了没|跑到哪|哪[里儿]?看/u;
const inquiry = /[?吗呢么]|查|核实|看(?:一?看|一下|一眼)|瞅瞅|问问|问下|有没有|木有|哪[个些里]|几[项件个]|多少|怎么样|如何|[完好定]了?没|进度|进展|状态|待办|详情|内容|打开|预览/u;
const followUp = /第\s*[一二两三四五六七八九十\d]+\s*[个份项条件张]|(?:最后|上|下)一[个份项条]|(?:那边|现在|那个|那份|还有)呢|还有吗|现在怎么样了|里面(?:是|写|有)|(?:打开|[给发]我看|预览)(?:看|一下|一眼)?[?。]?$/u;

export function personalWorkQuestion(text: string, independent = false) {
  const line = normalize(text).replace(/\s/gu, '');
  if (!inquiry.test(line)) return false;
  const paired = /配对(?:的|那台|过)|个人(?:直连|工作台)|独立(?:助手|bot|机器人)|直连(?:电脑|工作台)/u.test(line);
  if (paired) return /电脑|主机|那台|工作台|原会话/u.test(line) && work.test(line);
  // The independent chat has no computer tools, even when the user omits its name.
  return independent && /电脑|主机|工作台|受管任务/u.test(line)
    && /任务(?:状态|详情|[呢吗?]|$)|进度|进展|派发|交付|结果|跑到哪|(?:跑|做|弄|改|打)(?:完|好)|卡[在住着]/u.test(line);
}

// A short addressee before a date or a work object can block an ambiguous question, never authorize a lookup.
function unknownAddressee(line: string) {
  if (!work.test(line)) return false;
  const question = line.replace(/^(?:请问|请|麻烦)?(?:帮我)?(?:问问|问下|问一下|查查|查下|查一下|查|看看|看下|看一下)?\s*/u, "");
  // An object nickname immediately before a result verb is not itself an addressee.
  const addresses = question.replace(/小\p{Script=Han}?(?:包|表格?|补丁)(?=做完|搞定|打好)/gu, '#');
  if (/(?:^|让|叫|托|找|交给|问问|昨天|昨晚|刚才|今天)(?:小|阿)\p{Script=Han}{1,2}?(?=手[上里]|那[边个份件]|打包|打的|做的|写的|分析|处理|做完|搞定|打好|还有|还剩|负责|昨[天晚]|的(?:任务|报告|安装包|文件|进度|包))/u.test(addresses)) return true;
  const name = /^(\p{L}{2,4}?|[a-z0-9._-]{2,20})[,、:\s]*(?=昨天|今天|前天|昨晚|上次|刚才|之前|最近|那边|的(?:任务|进度|工作|报告|分析|文件|报表|表格|文档)|bot|机器人)/u.exec(question)?.[1];
  return !!name && !followUp.test(name) && !/^(?:邮件|邮箱|日历|日程|会议|项目|工单|缺陷|附件|文件夹|工作台)[里中上]?$/u.test(name)
    && !/^(?:[你我他她它这那哪]|昨天|今天|前天|昨晚|上次|刚才|之前|最近|现在|目前|帮我|麻烦|查询|查看|还有|关于|刚刚|总结|分析|翻译|解释|整理|列出|修复|执行|修改|优化|实现|处理|排查|适配|改进|重构|验证)/u.test(name);
}

/** Run before ordinary chat or legacy queries, even when lookup is disabled. Only consult the local directory. */
export function routeWorkSource(text: string, bots: readonly WorkSource[], current: Identity, selected?: WorkSource): Route {
  // Do not interpret the user or domain of an ordinary email address as a source.
  const line = normalize(text).replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/g, " ");
  if (personalWorkQuestion(line)) return { kind: 'personal' };
  const blocked = { kind: "blocked" } as const;
  const back = /^(?:请)?(?:切回|换回|回到|返回)(?:当前|原来(?:的)?)\s*(?:bot|机器人|聊天)/u.exec(line);
  if (back) return /^[。!]?$/u.test(line.slice(back[0].length)) ? { kind: "local" } : blocked;
  if (/(?:其[他它]|其余|另(?:外)?(?:一[个台位只]?)?|别的|所有|跨|\b(?:other|another|all))的?\s*(?:bot|机器人|助手)/u.test(line)) return blocked;

  const names = new Map<string, WorkSource[]>();
  for (const bot of bots) {
    const name = normalize(bot.name);
    if (name && line.includes(name)) names.set(name, [...(names.get(name) ?? []), bot]);
  }
  const candidates = [...names.keys()].sort((a, b) => b.length - a.length);
  const exclusion = line.search(/不是|不要|不(?:用|必|查|问|看|想)|别(?:查|问|看)|无需|排除|除了|跳过/u);
  let named: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const explicit = line[i] === "@";
    if (explicit) {
      i++;
      while (i < line.length && /\s/u.test(line[i]!)) i++;
    }
    const hit = candidates.find(name => line.startsWith(name, i)
      && (explicit || !i || !/\w/.test(line[i - 1]!) || !/^\w/.test(name))
      && (!/\w$/.test(name) || !/\w/.test(line[i + name.length] ?? "")));
    if (!hit) {
      if (explicit) return blocked;
      continue;
    }
    if ((named && named !== hit) || (exclusion >= 0 && exclusion < i)) return blocked;
    named = hit;
    i += hit.length - 1;
  }

  if ((named ? line.replaceAll(named, '#') : line).split(/[\r\n。;!]+/u).some(part => unknownAddressee(part.trim()))) return blocked;
  if (!named && !selected) return { kind: "local" };
  // A mention alone (or a quoted, withdrawn or negated request) does not permit a read.
  if (/算了|撤回|作废|取消查询|不用了|(?:不|不要|不用|不必|别|无需)(?:再)?(?:查|问|看)|转述|复述|引用|原话|说[过道,:“‘"']|[“‘「『]/u.test(line)) return blocked;
  if (/帮我写|代写|新建|重新派发|重跑|重发|转发|发送给|发给|删除|批准|提交|执行一下/u.test(line)) return blocked;
  if (!(work.test(line) && inquiry.test(line)) && !followUp.test(line)) {
    return selected || /@|查|核实|问问|问下/u.test(line) || work.test(line) && /[?吗呢么没]|咋样|怎样|进展/u.test(line)
      ? blocked : { kind: "local" };
  }
  const matches = named ? names.get(named)! : [];
  if (selected) {
    const source = bots.find(bot => sameBot(bot, selected) && bot.grantEpoch === selected.grantEpoch && bot.name === selected.name);
    if (!source || source.botId === BOT_SHARED_GROUP_ANCHOR) return blocked;
    if (!named && !followUp.test(line) && !/那[份个件项]|这[份个件项]|^(?:详情|结果|进度|进展|状态|内容|做完|搞定|好了)/.test(line)) return blocked;
    if (!named || matches.includes(source)) {
      if (!sameBot(source, current)) return { kind: "remote", source };
      return named ? { kind: "local" } : blocked;
    }
  }
  if (matches.some(bot => bot.botId === BOT_SHARED_GROUP_ANCHOR)) return blocked;
  if (matches.length > 1) return { kind: "choose", options: matches };
  const source = matches[0]!;
  if (sameBot(source, current)) return selected ? blocked : { kind: "local" };
  return { kind: "remote", source };
}

/** The caller binds this one read to the selected Bot's independent connection, including for follow-ups. */
export async function lookupWorkSource(source: WorkSource, access: BotWorkAccess, live: () => BotWorkAccess | null,
  now: () => number, rpc: (args: BotWorkLookupArgs) => Promise<unknown>, args: BotWorkLookupArgs,
  signal: AbortSignal): Promise<BotWorkLookupResult> {
  const request = parseBotWorkLookupArgs(args);
  if (!request) throw new BotError("protocol/args-invalid");
  const ctx = access.context;
  if (!sameBot(source, ctx) || source.grantEpoch !== ctx.authEpoch.botGrant || access.threadId !== request.threadId
    || access.spaceId !== null || ctx.managedSkillSpaceId) throw new BotError("permission/denied");
  const { requestId, threadId, query: { scope = "current" } } = request;
  const start = { ...access, context: { ...ctx, authEpoch: { ...ctx.authEpoch },
    ...(ctx.threadsSummary && { threadsSummary: { ...ctx.threadsSummary } }) } };
  const check = () => {
    if (signal.aborted) throw new BotError("turn/cancelled");
    let status;
    try { status = checkBotWorkAccess(start, live(), scope, now()); }
    catch { throw new BotError("permission/denied"); }
    if (status !== "ok") throw new BotError(status === "capability/unavailable" ? status : "permission/denied");
  };
  check();
  let raw: unknown;
  try { raw = await rpc(request); }
  catch (error) {
    check();
    if (error instanceof BotError && error.code === "transport/idle-timeout") throw new BotError(error.code);
    throw new BotError("authority/unavailable");
  }
  check();
  const result = parseBotWorkLookupResult(raw);
  if (!result || result.requestId !== requestId
    || (result.outcome !== "needs_context" && result.threadId !== threadId)) throw new BotError("protocol/bad-frame");
  return result;
}
