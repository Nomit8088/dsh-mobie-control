import {
  acceptsBotWork, b64urlEncode, BOT_COORD_TOPICS_CHANGED, BotError, checkBotWorkAccess, isBotWorkThread, isOwnedBotThreadId,
  parseBotCoordResult, parseBotWorkLookupResult, type AppBotDirectoryItem, type BotWorkAccess, type BotWorkContext,
  BOT_CAP_WORK_ENTRY, parseBotWorkEntryResult, type BotWorkEntry,
  type BotWorkLookupArgs, type BotWorkQuery, type BotWorkView, type BotWorkViewFrame,
} from '@dsh-mobile/protocol';
import { planOrdinal, workFile, workOrder, workSelection, type WorkOrder, type WorkPosition } from '../chat/work-order.ts';
import { WorkProgress, workDraftGuard, workTimer, type WorkDisplay } from '../chat/work-progress.ts';
import { lookupWorkSource, routeWorkSource, type WorkSource } from '../chat/work-source.ts';
import type { PlatformSessionRecord } from '../contracts/platform-session.ts';
import type { BotCacheRegistration } from './bot-cache.ts';
import { workDraft, type BotConnectionHandle } from '../transport/bot-connection.ts';
import { connectBotRead, type BotHomeTarget } from './bot-home-tasks.ts';
import { parseCoordQuestion } from './bot-coord-topics.ts';
import type { BotStoreOptions } from './bot-store.ts';

type Page = { conn: BotConnectionHandle; threadId: string; serial: number; session: PlatformSessionRecord;
  planSelection?: (ordinal: number) => Selection | undefined;
  registration: BotCacheRegistration; directory: readonly AppBotDirectoryItem[] };
type Selection = { viewRef: string; ordinal: number };
// null means an already submitted selection lost its original list. Never page or renumber it.
type Read = { query: BotWorkQuery; selection?: Selection | null; preview?: boolean };
type Turn = { context: BotWorkContext; current: () => boolean };
type Origin = { conn: BotConnectionHandle; access: BotWorkAccess; timeZone: string; source?: WorkSource };
const same = (a: WorkSource, b: WorkSource) => a.nodeId === b.nodeId && a.botId === b.botId && a.grantEpoch === b.grantEpoch;
const label = (s: WorkSource) => `${s.name} · ${s.nodeName}`;
const unavailable = '当前无法核实，请到原 Bot 的话题或任务卡查看。';
const displayOnly = /发我看|给我看|让我看|给我瞅|打开|预览|在哪[里儿]?看/u;
const content = /里面|正文|内容|结论|说了什|写了什|第.+页|卖得最多|多少钱/u;
const follow = /^(?:那|它|这个|那个|刚才那个)?(?:现在呢|现在怎么样了|做完没|还有吗|进度呢|怎么样了)[？?。]?$/u;
const position = (order: WorkOrder, ordinal: number) => ({ viewRef: order.viewRef, ordinal });
const blocker = /卡[在住着]|阻塞|堵住/u;
const progressQuestion = /进度|进展|状态|[怎咋]么?样|到哪|完成|做完|搞定|好了没/u;
const operationWords = /修改|重做|重打|重跑|提交|取消|停止|停掉|继续|发送|发到|不要|别做|批准|再跑|如果|加到|加入|写到|补到|覆盖|副本|删除|转发|再改|先停/u;

function reselect(text: string) {
  const subject = content.test(text) ? '文件内容' : blocker.test(text) ? '卡点'
    : /报错|错误/u.test(text) ? '报错情况' : /待批|待办|待确认/u.test(text) ? '待办'
    : progressQuestion.test(text) ? '进度' : displayOnly.test(text) || /份|文件|附件/u.test(text) ? '文件' : '';
  return `原来的顺序或版本无法核实。${subject ? `要查${subject}，` : ''}请重新选择或补充名称。`;
}

export function managedDetailQuestion(text: string) {
  if (text.length > 128 || /[\r\n]/u.test(text)) return false;
  const line = text.replace(/\s/gu, '');
  if (operationWords.test(line) || /不用|别查|新建|设计|实现|开发|翻译/u.test(line)) return false;
  return /受管任务/u.test(line) && /详情|原始记录|原文|明细/u.test(line) && /看|查|读|打开|显示|权限|在哪|能否/u.test(line);
}

export const workTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// Use a unique name only while its exact list is on screen. Never retain or send the displayed labels.
function shownSelection(view: BotWorkView | undefined, shown: WorkOrder | undefined, text: string) {
  if (!view || !shown || view.viewRef !== shown.viewRef || !('items' in view)) return;
  const hint = /^(?:刚才)?[那这](?:个|份|件|项|张)(图|[\p{L}\d]{2,32}?)(?:在哪[里儿]?看|怎么样了?|进度如何|做完没|好了没|呢)[?？。]?$/u.exec(text.trim())?.[1]
    ?? /^(?:刚才)?[那这](?:个|份|张)(图(?:片)?|表格)[给让发]我(?:看看?|瞅瞅?)(?:一下|一眼)?[?？。]?$/u.exec(text.trim())?.[1];
  if (!hint) return;
  const type = hint === '表格' ? /\.(?:csv|xlsx?)$/iu : /^图(?:片)?$/u.test(hint) ? /\.(?:png|jpe?g|webp)$/iu : undefined;
  if (type && (view.phase !== 'final' || view.seq !== shown.seq || view.coverage !== 'complete')) return 'choose';
  const rows = shown.tasks.filter(row => {
    const label = view.items[row.ordinal - 1]?.label;
    return type ? row.fileOrdinal && label && type.test(label) : label?.includes(hint);
  });
  return rows.length === 1 ? position(shown, rows[0]!.ordinal) : 'choose';
}

export function supportsWorkEntry(conn: BotConnectionHandle) {
  return !!conn.offeredCaps?.includes(BOT_CAP_WORK_ENTRY) && conn.context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY)
    && acceptsBotWork(conn.offeredCaps, conn.context);
}

// Match whole read-only questions. Never pass an instruction or quoted text as a filter.
function pendingQuery(text: string, conn: BotConnectionHandle): BotWorkQuery | undefined {
  if (text.length > 128 || /[\r\n]/.test(text)) return;
  const line = text.trim().replace(/\s/g, '').replace(/[？?。！!]$/, '').replace(/[吗啊呀呢]$/, '');
  const scope = acceptsBotWork(conn.offeredCaps ?? [], conn.context, 'visible') ? 'visible' : 'current';
  const dispatch = line.replace(/^(?:请)?(?:帮我)?(?:查|看)(?:一下|看)?/u, '')
    .replace(/^(?:上个|上一台|另一台|原来(?:的)?|旧)(?:手机|设备)(?:上|的)?/u, '');
  if (/^(?:我)?(?:待|还?没|未)(?:审批|批|确认)的?(?:那[笔个项])?普通派发(?:还在|还有|有哪些)?$/u.test(dispatch)) {
    return { need: 'pending', hint: '普通派发' };
  }
  const action = /^(?:还)?有(?:哪些|没有|什么|啥)?(?:任务|事项|事情)?(?:需要|要|等|等着)(?:我|本人)(确认|审批|批|回答|答复|处理)的?(?:问题|任务|事项)?$/.exec(line)?.[1];
  if (action && action !== '处理') return { need: 'pending', scope, hint: /回答|答复/.test(action) ? '待回答' : '待审批' };
  if (action || /^(?:还)?有(?:哪些|什么|啥)(?:事|任务|事项)?卡在我这(?:儿|里)?$/.test(line)) return { need: 'pending', scope };
}

/** Only structured read hints leave the device on the independent connection. */
function remoteQuery(text: string, name: string): BotWorkQuery {
  const line = text.replace(name, '');
  const day = /昨天|昨晚/.test(line) ? 'yesterday' : /今天/.test(line) ? 'today' : undefined;
  const need = content.test(line) ? 'content' : displayOnly.test(line) ? 'artifact'
    : /几[项件个]|哪些|多少|全部|所有/.test(line) ? 'recap' : /待批|要我批|等我确认/.test(line) ? 'pending' : 'status';
  const hint = /安装包|打(?:好|出来)?的?包|[个份]包/.test(line) ? '包' : line.match(/表格|报表|报告|分析/u)?.[0];
  return { need, ...(day && { period: { day, basis: 'assigned' } }), ...(hint && { hint }) };
}

/** One mounted private conversation. Nothing here belongs to BotStoreSnapshot, the transcript or a cache. */
export class BotWork {
  private readonly options: BotStoreOptions;
  private readonly page: () => Page | null;
  private state: WorkDisplay | null = null;
  private listeners = new Set<() => void>();
  private remote?: { source: WorkSource; abort: AbortController; conn?: BotConnectionHandle };
  private choices?: { sources: WorkSource[]; text: string };
  private origin?: Origin;
  private shown?: WorkOrder;
  private list?: WorkOrder;
  private focus?: Selection;
  private plan?: Selection;
  private read?: Read;
  private request?: string;
  private anchorRequest?: string;
  private progress?: WorkProgress;
  private expiry?: ReturnType<typeof setTimeout>;
  private cancelDeadline?: () => void;
  private preparing = false;
  private generation = 0;
  private seq = 0;
  private invalidRemote = false;
  private originalBot?: WorkSource;
  private pendingOpen = false;
  private readonly now = () => this.options.account.sampleTrustedTime().now;
  constructor(options: BotStoreOptions, page: () => Page | null) {
    this.options = options;
    this.page = page;
  }
  // Only a live lookup can defer the composer while checking the draft.
  get enabled() { return this.page() !== null; }
  get hasRemote() { return !!this.remote; }
  get isolated() { return this.hasRemote || !!this.choices || this.invalidRemote; }
  get preview() { return this.read?.preview === true; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish = (state: WorkDisplay | null) => {
    if (state?.view !== this.state?.view) this.pendingOpen = false;
    this.state = state;
    for (const fn of this.listeners) fn();
  };
  private resetRequest() {
    this.cancelDeadline?.();
    this.cancelDeadline = undefined;
    this.preparing = false;
    ++this.generation;
    this.request = undefined;
    this.anchorRequest = undefined;
    this.seq = 0;
    this.read = undefined;
    this.shown = this.focus = this.plan = undefined;
    this.pendingOpen = false;
    this.progress?.clear();
    this.progress = undefined;
    if (this.state) this.publish(null);
  }
  clear = () => {
    const remote = this.remote;
    this.remote = undefined;
    this.origin = this.choices = this.list = undefined;
    this.originalBot = undefined;
    this.invalidRemote = false;
    clearTimeout(this.expiry);
    this.resetRequest();
    remote?.abort.abort();
    remote?.conn?.close(1000, 'work-ended');
  };
  revoke() {
    const isolated = this.isolated;
    this.clear();
    this.invalidRemote = isolated;
  }
  revokeLocal() {
    if (!this.hasRemote) this.revoke();
  }
  private access(conn: BotConnectionHandle, page: Page): BotWorkAccess {
    const context = conn.context;
    return { context, offered: conn.offeredCaps ?? [], threadId: page.conn === conn ? page.threadId : context.threadId,
      generation: page.serial, connectionId: context.leaseId, grantRevision: context.authEpoch.botGrant,
      loginSessionId: page.session.loginSessionId, spaceId: null, scene: 'managed-private',
      allowed: conn.isOpen() && !context.managedSkillSpaceId && context.dshDispatch === true && context.coordView === true
        && context.accountId === page.session.accountId && context.deviceId === page.session.deviceId
        && context.registrationId === page.registration.registrationId && context.authEpoch.registration === page.registration.epoch };
  }
  private live(origin: Origin) {
    const page = this.page();
    if (!page || this.origin !== origin || !this.allowedSource(page)) return null;
    if (origin.conn !== (origin.source ? this.remote?.conn : page.conn)) return null;
    return this.access(origin.conn, page);
  }
  private valid(origin: Origin) {
    return checkBotWorkAccess(origin.access, this.live(origin), this.read?.query.scope ?? 'current', this.now()) === 'ok';
  }
  private entry(page: Page, source: WorkSource) {
    return page.directory.find(row => row.bot.botId === source.botId && row.nodeId === source.nodeId
      && row.grantEpoch === source.grantEpoch && row.bot.displayName === source.name && row.bot.status !== 'disabled');
  }
  private allowedSource(page: Page) {
    return (!this.remote || !!this.entry(page, this.remote.source)) && (!this.originalBot || !!this.entry(page, this.originalBot))
      && (!this.choices || this.choices.sources.every(s => this.entry(page, s)));
  }
  check() {
    if (!this.origin && !this.remote && !this.choices && !this.originalBot) return;
    const page = this.page();
    if (page && this.choices && this.state?.options) {
      const sources = this.choices.sources.filter(s => this.entry(page, s));
      if (!sources.length) return this.revoke();
      if (sources.length !== this.choices.sources.length) {
        this.choices.sources = sources;
        this.publish({ ...this.state, options: sources.map(label) });
      }
    }
    if (!page || !this.allowedSource(page) || this.origin && !this.valid(this.origin)) this.revoke();
  }
  private receive(view: BotWorkView) {
    if (view.seq <= this.seq) return;
    this.seq = view.seq;
    this.cancelDeadline?.();
    this.cancelDeadline = undefined;
    if (view.phase === 'partial') {
      const origin = this.origin, { requestId, seq } = view;
      this.cancelDeadline = (this.options.workTimer ?? workTimer)(() => {
        if (this.origin !== origin || this.request !== requestId || this.seq !== seq) return;
        if (!origin || !this.valid(origin)) return this.revoke();
        this.progress?.fail('timeout');
      }, 15_000);
    }
    if (view.outcome === 'found') {
      for (const item of view.items) {
        const bodies = item.facts?.filter(f => f.kind === 'content');
        if (bodies?.length && (this.read?.query.need !== 'content' || bodies.length !== 1 || item.artifact !== 'readable'
          || !bodies[0]!.evidence.every(e => item.evidence.includes(e)))) {
          this.note(unavailable);
          return;
        }
      }
    }
    this.progress?.update(view);
  }
  private async connect(page: Page, source: WorkSource) {
    const entry = this.entry(page, source);
    if (!entry || entry.presence === 'offline') return;
    if (this.remote?.conn && same(this.remote.source, source)) return this.remote.conn;
    const remote: NonNullable<BotWork['remote']> = { source, abort: new AbortController() };
    this.remote = remote;
    const current = () => {
      const live = this.page();
      return this.remote === remote && live?.conn === page.conn && !!this.entry(live, source);
    };
    const cancel = () => { if (this.remote === remote) this.revoke(); };
    const conn = await connectBotRead(this.options, page.session, page.registration, entry, remote.abort.signal, current, {
      onClosed: cancel, onRevoked: cancel, onPush: frame => {
        if (frame.t === 'bot/coord/changed' && !frame.revision && frame.goalId !== BOT_COORD_TOPICS_CHANGED
          || frame.t === 'bot/private/changed' && frame.kind === 'task') cancel();
      }, onWorkView: frame => { if (remote.conn) this.frame(remote.conn, frame); },
    });
    if (!current()) { conn.close(); return; }
    remote.conn = conn;
    return conn;
  }
  route(text: string, bots: readonly WorkSource[], active: {nodeId: string; botId: string}) {
    const route = routeWorkSource(text, bots, active, this.remote?.source);
    if ((this.choices || this.invalidRemote) && route.kind === 'local' && !/^(?:请)?(?:切回|换回|回到|返回)/.test(text.trim())) return { kind: 'blocked' } as const;
    return route;
  }
  // Clear frames for the originating list are relevant even after a follow-up replaced its display.
  frame(conn: BotConnectionHandle, frame: BotWorkViewFrame) {
    const origin = this.origin;
    if (origin?.conn !== conn || frame.threadId !== origin.access.threadId) return;
    if (!this.valid(origin)) return this.revoke();
    if (frame.phase === 'clear') {
      if (frame.requestId === this.request) return this.revoke();
      // A separately authorized detail has its own request and clear frame.
      if (frame.requestId === this.list?.requestId) this.list = undefined;
      if (frame.requestId === this.anchorRequest) {
        if (!this.request) return this.revoke();
        this.anchorRequest = undefined;
        if (this.read) this.read.selection = null;
      }
    } else if (frame.requestId === this.request) this.receive(frame);
  }
  terminal(requestId: string) {
    if (this.request === requestId && !this.seq) {
      this.list = undefined;
      this.resetRequest();
    }
  }
  shownView = (view: BotWorkView) => {
    if (this.state?.view !== view || !this.origin || !this.valid(this.origin) || this.shown?.seq === view.seq) return;
    const order = workOrder(view, this.shown);
    if (!order) {
      if (this.shown) this.revoke();
      this.list = this.focus = undefined;
      return;
    }
    this.shown = order;
    if (this.read?.selection === undefined || order.tasks.length > 1) this.list = order;
    this.focus = order.tasks.length === 1 ? position(order, 1) : undefined;
  };
  // WorkOrder creates new position objects even for a later snapshot of the same page.
  // A tap binds to the displayed row, not the list retained for spoken ordinals.
  askPosition(state: WorkDisplay | null, ordinal: number) {
    const view = state?.view, order = this.shown;
    if (state !== this.state || view?.outcome !== 'found' || !order || order.seq !== view.seq || order.seq !== this.seq
      || order.requestId !== view.requestId || order.viewRef !== view.viewRef || !this.origin || !this.valid(this.origin)) return;
    return order.tasks[ordinal - 1];
  }
  async ask(positionAtTap: WorkPosition, text: string, route: ReturnType<BotWork['route']>, draftCurrent: () => boolean) {
    const page = this.page(), source = this.origin?.source, order = this.shown;
    if (!page || !order || !draftCurrent() || this.askPosition(this.state, positionAtTap.ordinal) !== positionAtTap) return false;
    if (source ? route.kind !== 'remote' || !same(route.source, source) : route.kind !== 'local') return false;
    const selected = workSelection(order, text) ?? shownSelection(this.state?.view, order, text);
    if (selected === 'choose' || selected && selected.ordinal !== positionAtTap.ordinal || operationWords.test(text)
      || /不是|换回|改问|另一台|另一个电脑|不对|我说的是/.test(text) || managedDetailQuestion(text)) return false;
    const preview = displayOnly.test(text);
    const need = content.test(text) ? 'content' : preview || /份|文件/.test(text) ? 'artifact' : blocker.test(text) ? 'blocker' : 'status';
    const scope = this.read?.query.scope;
    const result = await this.run(page, source, { selection: position(order, positionAtTap.ordinal), preview,
      query: { need, ...(scope && { scope }) } }, text, draftCurrent);
    return result === 'handled';
  }
  private note(message: string) {
    this.resetRequest();
    this.publish({ message, source: this.remote && label(this.remote.source) });
  }
  explainTaskAccess(canView: boolean) {
    this.clear();
    this.publish({ message: canView
      ? '受管任务详情按设备登记授权。这台手机无法读取仅绑定在其他设备上的原始详情，请在获授权的原设备打开「任务中心」核对。本机已获授权的任务可在本机查看。'
      : '这台手机无法通过当前连接读取受管任务的原始详情。普通派发的待办权限不包含受管任务详情，请在获授权的原设备打开「任务中心」核对。' });
  }
  async beforeSend(text: string, route: ReturnType<BotWork['route']>, plain: boolean, draftCurrent: () => boolean): Promise<Turn | 'handled' | 'blocked' | undefined> {
    if (route.kind === 'personal') {
      this.clear();
      this.invalidRemote = true;
      this.publish({ personal: true, message: '当前托管 Bot 无法读取单独配对的个人工作台。请在「连接与设备」选择已配对的工作台，确认切换后重新核对授权，再到原会话查看结果。' });
      return plain ? 'handled' : 'blocked';
    }
    if (route.kind === 'local' && this.isolated) {
      this.clear();
      return 'handled';
    }
    const page = this.page();
    if (route.kind !== 'local') {
      if (!page || !plain || route.kind === 'blocked') {
        this.clear();
        this.invalidRemote = true;
        this.note(unavailable);
        return 'blocked';
      }
      if (route.kind === 'choose') {
        this.clear();
        const sources = route.options.filter(s => this.entry(page, s));
        if (!sources.length) { this.invalidRemote = true; this.note(unavailable); return 'blocked'; }
        this.choices = { sources, text };
        this.publish({ options: sources.map(label), message: '请选择要查询的来源。' });
        return 'handled';
      }
      if (!this.remote || !same(this.remote.source, route.source)) this.clear();
    }
    if (!page || !plain) { this.clear(); return; }
    const source = route.kind === 'remote' ? route.source : undefined;
    const plan = planOrdinal(text);
    const operation = plan !== undefined || operationWords.test(text);
    if (operation && source) { this.invalidRemote = true; this.note(unavailable); return 'blocked'; }
    // Multi-object operations and ordinary numbered prose belong to the original turn.
    const ordinalQuery = /刚才|列表|上次|之前|第.{1,3}(?:份|项|个文件)|^第.{1,3}个[？?。]?$/u.test(text.trim())
      || progressQuestion.test(text) && /第.{1,3}(?:个|件|条)(?:任务|工作)?(?:现在|后来)?(?:进|状态|怎|咋|到哪|完成了|做完|搞定|好)/u.test(text);
    const selected = !operation && (this.list || source || ordinalQuery) ? workSelection(this.list, text) : undefined;
    const preview = displayOnly.test(text), body = content.test(text);
    const related = /另一台(?!手机)|另一个电脑|同(?:一)?台(?:电脑|主机)?(?:上|的)?(?:早先|之前|上次|上回)/.test(text);
    const correction = /不对|不是|我说的是|改问/.test(text);
    // A named file may differ from the last open file. Never auto-open an implicit slot for it.
    const namedFile = !source && preview && /图|报表|表格|文档|报告|安装包|附件|\.(?:pdf|csv|xlsx?|png|jpe?g)\b/iu.test(text);
    const named = !operation && !source && !correction ? shownSelection(this.state?.view, this.shown, text) : undefined;
    const anchor = selected ?? named ?? (!operation && !correction && !namedFile && (follow.test(text.trim()) || related || preview || body) ? this.focus : undefined);
    if (source && !anchor && !text.normalize('NFKC').toLowerCase().includes(source.name.normalize('NFKC').toLowerCase())) {
      this.note(reselect(text)); return 'handled';
    }
    if (selected && this.state?.view?.outcome === 'choose' && /(?:刚才|上次|之前|原来)(?:的)?列表/.test(text)) {
      this.publish({ ...this.state, message: reselect(text) }); return 'handled';
    }
    if (anchor === 'choose' || !operation && !anchor && (related || !namedFile && this.list && (preview || body || source && correction || follow.test(text.trim())))) {
      this.note(reselect(text)); return 'handled';
    }
    const fast = parseCoordQuestion(text);
    const pending = !source && !anchor && supportsWorkEntry(page.conn) && pendingQuery(text, page.conn);
    let query: BotWorkQuery | undefined;
    if (source && !anchor) query = remoteQuery(text, source.name);
    else if (pending) query = pending;
    else if (anchor && !related) {
      query = { need: body ? 'content' : preview || /份|文件/.test(text) || named && this.shown?.tasks[anchor.ordinal - 1]?.fileOrdinal
        ? 'artifact' : blocker.test(text) ? 'blocker' : 'status' };
    } else if (!anchor && fast?.kind === 'progress') query = { need: 'status', ...(fast.title && { hint: fast.title }) };
    else if (!anchor && fast?.kind === 'yesterday') query = { need: 'recap', scope: 'visible', period: { basis: 'assigned', day: 'yesterday' } };
    if (source && related) { this.note(reselect(text)); return 'handled'; }
    let context: { viewRef: string; ordinal?: number } | undefined = anchor;
    if (plan !== undefined && supportsWorkEntry(page.conn) && plan > 0 && plan <= 20) context = page.planSelection?.(plan);
    else if (this.list?.phase === 'final' && this.list.files.length && supportsWorkEntry(page.conn)
      && (operation && this.list.files.length >= 2 && /第.{1,3}份.*第.{1,3}份/.test(text)
        || /有重复|有错|有问题.{0,6}再|没(?:有)?(?:现成|已有)?(?:记录|报告)就/.test(text))) {
      context = { viewRef: this.list.viewRef };
    }
    if (!anchor && !context) this.list = this.focus = undefined;
    const turn = await this.run(page, source, query && { query, selection: anchor, preview }, text, draftCurrent, context);
    if (typeof turn === 'object' && plan && context?.ordinal === plan && turn.current()) {
      this.plan = { viewRef: context.viewRef, ordinal: plan };
    }
    return turn;
  }
  private async run(page: Page, source: WorkSource | undefined, read: Read | undefined, text: string,
    draftCurrent: () => boolean, anchor: { viewRef: string; ordinal?: number } | undefined = read?.selection ?? undefined): Promise<Turn | 'handled' | 'blocked'> {
    const previous = anchor && [this.shown, this.list].find(order => order?.viewRef === anchor.viewRef)?.requestId;
    this.resetRequest();
    this.anchorRequest = previous;
    const generation = this.generation;
    const current = () => generation === this.generation && this.page()?.conn === page.conn;
    const guard = workDraftGuard(text, () => current() && draftCurrent());
    this.progress = new WorkProgress(this.publish, () => current() && (!this.origin || this.valid(this.origin)),
      source && label(source), this.options.workTimer, !!read || !!anchor || /任务|工作|交代|进度|进展|做完|好了没|报表|清单|销售表/.test(text));
    try {
      const conn = source ? await this.connect(page, source) : page.conn;
      if (!current()) return 'blocked';
      if (source && conn && !acceptsBotWork(conn.offeredCaps ?? [], conn.context)) {
        this.revoke();
        this.originalBot = source;
        this.publish({ source: label(source), message: unavailable });
        return 'handled';
      }
      if (!conn) {
        this.invalidRemote = !!source;
        this.progress.fail(source && this.entry(page, source)?.presence === 'offline' ? 'offline' : 'unavailable');
        return 'blocked';
      }
      const access = this.access(conn, page);
      const ctx = access.context;
      access.context = { ...ctx, authEpoch: { ...ctx.authEpoch }, negotiatedCaps: [...ctx.negotiatedCaps],
        ...(ctx.threadsSummary && { threadsSummary: { ...ctx.threadsSummary } }) };
      access.offered = [...access.offered];
      const timeZone = read?.query.cursor && this.origin ? this.origin.timeZone : workTimeZone();
      const origin = this.origin = { conn, access, source, timeZone };
      this.read = read;
      const live = () => current() && this.valid(origin);
      if (!live()) throw new BotError('permission/denied');
      clearTimeout(this.expiry);
      const deadline = Math.min(access.context.leaseExpiresAt, access.context.policyExpiresAt, page.session.absoluteExpiresAt,
        page.conn.context.leaseExpiresAt, page.conn.context.policyExpiresAt);
      this.expiry = setTimeout(() => { if (this.origin === origin) this.revoke(); }, Math.max(0, deadline - this.now()));
      const context: BotWorkContext = anchor ? { timeZone, ...anchor } : { timeZone };
      if (read) {
        const requestId = `work_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
        if (!live() || !guard.pending()) throw new BotError('turn/cancelled');
        this.request = requestId;
        const args: BotWorkLookupArgs = { schemaVersion: 1, requestId, threadId: access.threadId, ...context, query: read.query };
        const first = source ? await lookupWorkSource(source, access, () => this.live(origin), this.now,
          q => conn.rpc('bot/work/lookup', q), args, this.remote!.abort.signal)
          : parseBotWorkLookupResult(await workDraft(conn, args, text, live, 'store')());
        if (!first || !live()) throw new BotError('turn/cancelled');
        if (first.outcome !== 'needs_context') {
          this.receive(first);
          return 'handled';
        }
        if (source || anchor || read.query.cursor || read.query.need === 'content') { this.note(unavailable); return 'handled'; }
        this.read = undefined;
      }
      if (source || !text || guard.take() === undefined) throw new BotError('turn/cancelled');
      this.preparing = true;
      return { context, current: () => live() && draftCurrent() && (!previous || previous === this.anchorRequest) };
    } catch (error) {
      if (current()) {
        const timeout = error instanceof BotError && ['transport/idle-timeout', 'turn/timeout'].includes(error.code);
        if (timeout && this.origin && this.valid(this.origin)) this.progress.fail('timeout');
        else {
          this.revoke();
          this.publish({ message: timeout ? '核对超时，请稍后再查。' : unavailable });
        }
      }
      return 'blocked';
    } finally { guard.clear(); }
  }
  endPreparation() { if (this.preparing) this.resetRequest(); }
  track(requestId: string) { this.preparing = false; this.request = requestId; this.seq = 0; }
  async chooseSource(state: WorkDisplay, index: number) {
    const choice = this.choices, source = choice?.sources[index], page = this.page();
    if (state !== this.state || !choice || !source || !page || !this.entry(page, source)) return;
    this.clear();
    const local = source.botId === page.conn.context.botId && source.nodeId === page.conn.context.nodeId;
    await this.run(page, local ? undefined : source, { query: remoteQuery(choice.text, source.name) }, '', () => true);
  }
  async choose(state: WorkDisplay, ordinal?: number) {
    const origin = this.origin, page = this.page(), order = this.shown, view = state.view;
    if (state !== this.state || !origin || !page || !order || !view || order.seq !== view.seq || !this.valid(origin)) return;
    if (ordinal && order.tasks[ordinal - 1]) {
      const scope = this.read?.query.scope;
      await this.run(page, origin.source, { selection: position(order, ordinal), query: { need: 'status', ...(scope && { scope }) } }, '', () => true);
    } else if (!ordinal && this.read?.selection !== null && view.phase === 'final' && view.outcome === 'found' && view.nextCursor) {
      // For an ordinary turn only the node knows the original filters bound to this device cursor.
      const query: BotWorkQuery = this.read?.query ?? { need: 'recap' };
      this.list = undefined;
      await this.run(page, origin.source, { ...this.read, query: { ...query, cursor: view.nextCursor } }, '', () => true);
    }
  }
  async open(state: WorkDisplay, ordinal: number,
    openGoal: (target: BotHomeTarget, remote: boolean, current: () => boolean) => Promise<boolean>,
    openFile: (ref: string, current: () => boolean) => Promise<boolean>, openBot: (s: WorkSource) => void,
    openOriginal?: (entry: BotWorkEntry, current: () => boolean, planOrdinal?: number) => Promise<boolean>) {
    if (this.originalBot && state === this.state && !ordinal) {
      const page = this.page();
      if (page && this.entry(page, this.originalBot)) openBot(this.originalBot);
      return;
    }
    const origin = this.origin, view = state.view, row = this.shown?.tasks[ordinal - 1];
    const item = view && 'items' in view && view.items[ordinal - 1];
    if (!origin || this.pendingOpen || ordinal && this.shown?.seq !== view?.seq) return;
    const current = () => this.state === state && this.valid(origin);
    if (!current()) return;
    if (!ordinal && origin.source) { openBot(origin.source); return; }
    if (view?.outcome !== 'found' || !item || !row?.entryRef || item.entryRef !== row.entryRef) {
      this.publish({ ...state, message: unavailable }); return;
    }
    this.pendingOpen = true;
    try {
      const { conn, access, source } = origin;
      const { botId, nodeId, accountId, authEpoch, bindingId, leaseExpiresAt, policyExpiresAt } = access.context;
      if (row.entryRef.startsWith('we_')) {
        if (source || !openOriginal || !supportsWorkEntry(conn)) throw new BotError('capability/unavailable');
        const result = parseBotWorkEntryResult(await conn.rpc('bot/work/entry', { schemaVersion: 1,
          threadId: access.threadId, viewRef: row.viewRef, entryRef: row.entryRef }));
        if (!result || !current() || !supportsWorkEntry(conn)) throw new BotError('turn/cancelled');
        if (result.entry.kind === 'plan' ? this.plan?.viewRef !== result.entry.goalId : this.plan) throw new BotError('turn/cancelled');
        if (await openOriginal(result.entry, current, this.plan?.ordinal)) return;
      } else if (row.entryRef.startsWith('g_') && acceptsBotWork(access.offered, access.context, 'visible')) {
        const goalId = row.entryRef;
        const link = parseBotCoordResult('bot/coord/topic', await conn.rpc('bot/coord/topic', { threadId: access.threadId, goalId }));
        if (!current() || !link || link.goalId !== goalId || !isBotWorkThread(link.originThreadId)
          || !isOwnedBotThreadId(link.originThreadId, botId, accountId)) throw new BotError('permission/denied');
        if (await openGoal({ origin: { kind: 'bot', botId, nodeId, threadId: link.originThreadId, itemId: goalId },
          link: { kind: 'goal', goalId, revision: link.revision }, bindingId, authEpoch, expiresAt: Math.min(leaseExpiresAt, policyExpiresAt) }, !!source, current)) return;
      } else if (source) { openBot(source); return; }
      else if (workFile(row, item) === 'viewable' && await openFile(row.entryRef, current)) return;
    } catch { /* Never show a source's raw error in this chat. */ }
    finally { if (current()) this.pendingOpen = false; }
    if (current()) this.publish({ ...state, message: unavailable });
  }
}
