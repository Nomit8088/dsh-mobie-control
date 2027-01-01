import { BotError } from '@dsh-mobile/protocol';
import { digestApproval } from '../pending-action.ts';
import { instructionOf } from './turn-intent.ts';

type Owner = { accountId: string; botId: string; threadId: string; nodeId: string };
type Version = { id: string; revision: number };
type Action = 'deduplicate' | 'repair' | 'test' | 'continue' | 'redo' | 'copy';
type Condition = 'duplicates' | 'errors' | 'runErrors';
type Run = { requestId: string; attemptId: string; runId: string };
export type Proposal = Owner & { turnId: string; action: 'continue' | 'redo'; targetId: string; revision: number;
  sessionId: string; config: string; limits: string[]; expiresAt: number; grant: string };
export type Request = { action: Action | 'proposal' | 'preview' | 'plan' | 'clarify'; limits: string[];
  label?: string; ordinal?: number; from?: number; question?: string; condition?: Condition };
type File = Version & { conclusion?: string };
export type Snapshot = Owner & {
  grant: string;
  allowed: readonly (Action | 'plan' | 'preview')[];
  // Only the original owner can resolve a unique selection and a complete, versioned report.
  target?: Version & { sessionId: string; label: string; config: string; terminal: boolean; run?: Run };
  report?: { targetId: string; revision: number; complete: boolean; duplicates?: number; errors?: number;
    run?: Run & { sessionId: string; complete: boolean; errors: number } } | null;
  proposals?: Proposal[];
  preview?: Version & { pending: boolean };
  displayedPlan?: Version[];
  plan?: (Version & { accepted: boolean })[];
  displayedFiles?: Version[];
  files?: File[];
};
export type Offer = { action: Action; targetId: string; revision: number; config: string; sessionId: string; text: string;
  limits: string[]; files?: File[]; proposal?: Proposal; condition?: Condition; report?: Snapshot['report'] };

/** Server-side original business adapter. No RPC, tool, approval decision or execution capability. */
export interface WorkHandoff {
  prepare?(request: Request): Promise<WorkHandoff | undefined>;
  suggest?(label: string): string | undefined;
  running?(label: string): Promise<void>;
  listFiles?(): Promise<boolean>;
  inspect(request: Request): Snapshot | undefined;
  open(kind: 'plan' | 'preview', item: Version): void;
  present(turnId: string, offer: Offer, recheck: () => void): void | Promise<void>;
}

const position = (value: string) => /^\d+$/u.test(value) ? Number(value) : '一二三四五六七八九十'.indexOf(value) + 1;
const clarify = (question = '请确认要处理的对象、版本和具体操作。') => ({ action: 'clarify' as const, question, limits: [] });

// Only a single predicate and an imperative can enter the evidence check. An explicit
// no-op alternative is a constraint, not permission for a second operation.
function conditionalRequest(text: string): Request | undefined {
  const body = text.replace(/^(?:请)?(?:先)?(?:看看|看下|检查|查一下|核对)(?:表格|报告|报表)?(?:有没有问题)?,/u, '');
  const clause = /^(?:如果|若是?|要是)?(?:(?:表格?|报告|报表)(?:里|中))?(有重复(?:项|订单)?|有错误?|有问题|(?:本次)?(?:运行|执行)?(?:有)?报错)(?:了)?(?:的话)?,?(?:再|就|则)(?:请)?(?:帮我|替我)?(改|修改|去重|修|修复|处理)(?:,(没问题就算了|(?:否则|不然)(?:别|不要)(?:动|改|修|处理)))?$/u.exec(body);
  if (!clause) return;
  const [, predicate, verb, otherwise] = clause;
  const condition = predicate!.startsWith('有重复') ? 'duplicates' : predicate!.endsWith('报错') ? 'runErrors' : 'errors';
  if (verb === '去重' && condition !== 'duplicates') return;
  return { action: condition === 'duplicates' ? 'deduplicate' : 'repair', condition, limits: otherwise ? [otherwise] : [] };
}

// Match the complete instruction. Omitted clauses, quotations and unsupported combinations must not
// inherit a verb from a report or enable a generic delegation tool.
export function workRequest(original: string): Request | undefined {
  if (instructionOf(original) !== original) return;
  const text = original.normalize('NFKC').replace(/[ \t]/gu, '').replace(/[。!.…]+$/u, '');
  if (/^(?:先|请)?(?:停|停下|暂停|停止)(?:一下|下)?$/u.test(text)) return clarify('要停止这条回复，还是电脑上的任务？');
  if (/^(?:请|麻烦)?(?:帮我|替我)?(?:用浏览器)?下载(?:一下)?(?:这份|那个|这个|该)?(?:文件|报告|表格)?$/u.test(text)) return clarify('请提供要下载的完整网址。');
  if (/^(?:这|那)(?:个|件|份|项)呢[?]*$/u.test(text)) return clarify('你指的是哪件事？');
  if (/^(?:请|帮我)?(?:发送|转发|发)(?:到|给)[^,?。]{1,40}群(?:里)?吧?$/u.test(text)) return clarify('请在原应用核对并选择收件群。');
  const consent = /^(?:嗯+|好[的啊]?|行|可以|就?按(?:你说的|之前那个|刚才的)来吧?)(?:,(?:不过|但)?((?:别|不要|不)覆盖(?:原件|原版|旧版)|保留(?:原件|旧版)))?$/u.exec(text);
  if (consent) return { action: 'proposal', limits: consent[1] ? [consent[1]] : [] };
  if (/^(?:只|仅)?(?:取消|撤销)(?:这张|该|当前)?(?:待确认的?)?预览$/u.test(text)) return { action: 'preview', limits: [] };
  const hold = /^计划(?:里|中|的)?第([一二三四五六七八九十]|\d+)项(?:先别做|暂缓|暂停)(?:,正在(?:跑|执行)的别停)?$/u.exec(text);
  if (hold) return { action: 'plan', ordinal: position(hold[1]!), limits: [] };
  const copy = /^(?:把|将)第([一二三四五六七八九十]|\d+)份的结论(?:加入|加到|写到|补到)第([一二三四五六七八九十]|\d+)份,(原件留着|保留原件|别覆盖原件)$/u.exec(text);
  if (copy) return { action: 'copy', from: position(copy[1]!), ordinal: position(copy[2]!), limits: [copy[3]!] };
  const resume = /^(?:(?:还是)?刚才那(?:个|份|项),)?继续(?:改|修改|修复|处理)(?:,(只(?:修|改|处理)[\p{L}\d]{1,32}))?$/u.exec(text);
  if (resume && !/不要|不用|不必|别|算了|取消|撤回|如果|是否|怎么|吗|然后|并|顺便|再|发给|发送|提交|删除|覆盖|转发|停掉|执行/u.test(text)) return { action: 'continue', limits: resume[1] ? [resume[1]] : [] };
  const redo = /^(?:按|用)原配置(?:重新做|重做|重打|重跑)(?:一遍|一次)?([\p{L}\d_-]{0,64})$/u.exec(text);
  if (redo && !/不要|不用|先别|算了|取消|撤回|如果|是否|怎么|吗|然后|顺便|并且|再发|提交|删除|覆盖|转发/u.test(redo[1]!)) return { action: 'redo', label: redo[1], limits: [] };
  if (/^(?:没有|没)(?:现成|已有)?(?:记录|报告)就(?:跑|运行)(?:一次)?测试(?:,(?:报错|出错|有错)再(?:改|修))?$/u.test(text)) return { action: 'test', limits: ['仅测试'] };
  return conditionalRequest(text);
}

const valid = (x?: Version) => !!x?.id && Number.isSafeInteger(x.revision) && x.revision >= 0;
function originalItem<T extends Version>(ref?: Version, items?: T[]) {
  if (!ref || !valid(ref)) return;
  const matches = items?.filter(item => item.id === ref.id);
  return matches?.length === 1 && matches[0]!.revision === ref.revision ? matches[0] : undefined;
}
const belongs = (x: Owner, owner: Owner) => x.accountId === owner.accountId && x.nodeId === owner.nodeId
  && x.botId === owner.botId && x.threadId === owner.threadId;
const unavailable = '原目标、授权或条件尚未核实，请回原入口核对。';
export const clarifyContinuation = '要继续修改哪项已完成的工作？请在原会话核对权限并选择要修改的版本，尚未执行。';
const reselect = '原提议或目标已无法唯一确认，请重新选择对象和版本。';

// Earlier prose can make a question more specific. It is never a proposal,
// a target selector or permission to prepare an operation.
export function clarifyProposal(reply: string | undefined, previous: string) {
  if (reply && reply !== reselect) return reply;
  const line = instructionOf(previous).trim();
  if (line.length > 160 || /[\r\n]/u.test(line)) return reselect;
  const versions = [...line.matchAll(/初版|原版|旧版|新版|修订版|更新版|第[一二三四五六七八九十\d]+版/gu)].map(m => m[0]);
  if (versions.length === 2 && versions[0] !== versions[1]) return `你指的是${versions[0]}还是${versions[1]}？请重新选择对象和版本。`;
  if (/^(?:可以|建议)(?:只|仅)修(?:改|复)?[\p{L}\d]{1,16}[，,](?:也可以|或者|还是)(?:全部|全量)重做[。？?]?$/u.test(line)) {
    return '你指的是只修刚才提到的问题，还是全部重做？请重新选择对象和版本。';
  }
  return reselect;
}

export async function handoffWork(request: Request, owner: Owner, turnId: string, text: string, previous: string | undefined,
  source: WorkHandoff | undefined, now: () => number, priorAnswer?: string) {
  if (request.action === 'clarify') return request.question!;
  if (source?.prepare) source = await source.prepare(request);
  const missing = request.action === 'continue' ? clarifyContinuation : request.action === 'proposal' ? reselect : unavailable;
  if (!source) return missing;
  function resolve(s?: Snapshot): string | Offer {
    if (!s?.grant || !belongs(s, owner)) return unavailable;
    const target = s.target;
    if (!target || !valid(target) || !target.sessionId || !target.config || request.label && request.label !== target.label) return reselect;
    let action = request.action, proposal: Proposal | undefined, files: File[] | undefined;
    if (action === 'proposal') {
      const p = s.proposals?.length === 1 && s.proposals[0];
      if (!p || !belongs(p, owner) || !previous || p.turnId !== previous || !Number.isSafeInteger(p.expiresAt) || p.expiresAt <= now()
        || p.grant !== s.grant || p.targetId !== target.id || p.revision !== target.revision || p.config !== target.config
        || p.sessionId !== target.sessionId || !['redo','continue'].includes(p.action)
        || !Array.isArray(p.limits) || p.limits.some(limit => typeof limit !== 'string' || !limit.trim())) return reselect;
      proposal = p;
      action = p.action;
    }
    if (action === 'preview' || action === 'plan' || action === 'clarify') return unavailable;
    if (!s.allowed?.includes(action) || action === 'redo' && target.terminal !== true) return unavailable;
    const report = s.report;
    if (action === 'test' && report !== null) return unavailable;
    if (action === 'deduplicate' || action === 'repair') {
      if (!report || report.targetId !== target.id || report.revision !== target.revision || report.complete !== true) return unavailable;
      const condition = request.condition;
      if (!condition) return unavailable;
      let count: number | undefined;
      if (condition === 'runErrors') {
        const current = target.run, run = report.run;
        if (!current || !run || run.complete !== true || run.sessionId !== target.sessionId
          || !(['requestId', 'attemptId', 'runId'] as const).every(k => typeof current[k] === 'string'
            && current[k].trim() && run[k] === current[k])) return unavailable;
        count = run.errors;
      } else count = report[condition];
      if (count === undefined || !Number.isSafeInteger(count) || count < 0) return unavailable;
      if (!count) return '本版完整检查没有发现指定问题，无需修改。';
    }
    if (action === 'copy') {
      const original = (ordinal: number) => originalItem(s.displayedFiles?.[ordinal - 1], s.files);
      const from = original(request.from!), to = original(request.ordinal!);
      if (!from?.conclusion?.trim() || !valid(from) || !to || !valid(to) || from.id === to.id
        || to.id !== target.id || to.revision !== target.revision) return unavailable;
      files = [to, from];
    }
    return { action, text, targetId: target.id, sessionId: target.sessionId, config: target.config, revision: target.revision,
      limits: [...(proposal?.limits ?? []), ...request.limits], ...(proposal && { proposal }), ...(files && { files }),
      ...(request.condition && { condition: request.condition }), ...(['test', 'repair', 'deduplicate'].includes(action) && { report }) };
  }
  const snapshot = source.inspect(request);
  if (!snapshot?.grant || !belongs(snapshot, owner)) return missing;
  // Conversation can veto a conflicting reference only after independent business selection.
  // Never pass this text into the original lookup, the offer or the confirmation binding.
  if (request.action === 'continue' && priorAnswer !== undefined &&
    priorAnswer.normalize('NFKC').replace(/[ \t]/gu, '').replace(/[。!.…]+$/u, '') !== snapshot.target?.label) return clarifyContinuation;
  if (request.action === 'preview' || request.action === 'plan') {
    if (!snapshot.allowed?.includes(request.action)) return unavailable;
    const planItem = originalItem(snapshot.displayedPlan?.[request.ordinal! - 1], snapshot.plan);
    const item = request.action === 'preview' ? snapshot.preview?.pending === true && snapshot.preview
      : planItem?.accepted === false && planItem;
    if (!item || !valid(item)) return unavailable;
    source.open(request.action, item);
    if (request.action === 'plan') return '目前无法单独暂停这一项。可以在原入口核对状态，计划尚未更改。';
    return '请在原入口核对并处理，尚未更改。';
  }
  const offer = resolve(snapshot);
  if (typeof offer === 'string') return offer;
  const binding = digestApproval([owner, turnId, snapshot.grant, offer]);
  await source.present(turnId, structuredClone(offer), () => {
    const current = source.inspect(request);
    if (!current || digestApproval([owner, turnId, current.grant, resolve(current)]) !== binding) throw new BotError('confirm/mismatch');
  });
  return '已交回原流程，等待本人核对并确认，尚未执行。';
}
