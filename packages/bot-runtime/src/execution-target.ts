import { createHash, randomUUID } from 'node:crypto';
import { BOT_DISPATCH_PLAN_MAX_ITEMS, BotError, type BotDshDispatchReceipt } from '@dsh-mobile/protocol';
import { z } from 'zod';
import type { BotSessionActor } from './admission.ts';
import { instructionOf } from './engine/turn-intent.ts';
import { redactDshText, type BotDshDispatch, type DshReadRequest } from './dsh-dispatch.ts';
import { matchRelease, negative, targetLanguage, versionLabels, versionPattern, workspaceCommand } from './target-language.ts';

export const executionTargetSchema = z.strictObject({
  project: z.string().trim().min(1).max(128).optional(),
  intent: z.string().trim().min(1).max(256),
  preferContinuation: z.boolean().optional(),
});

type Context = {
  service: BotDshDispatch; actor: BotSessionActor; signal: AbortSignal; threadId: string; turnId: string;
  text: string; hosts: ReadonlySet<string>; personal: boolean; recent?: BotDshDispatchReceipt; checkTurn?: () => void;
};
export type ExecutionOption = {
  targetRef: string; hostId: string; hostName: string; workspaceId: string; workspaceName: string;
  sessionId?: string; sessionName?: string; version?: string; epoch?: string;
};
export type ExecutionTargetResult = {
  candidates: { targetRef: string; host: string; project: string; version?: string; session?: string;
    online: boolean; continuation: boolean; reason: string }[];
  complete: boolean; requiresClarification: boolean;
};
type Host = { hostId: string; displayName: string; displayAlias?: string; online: boolean };
type Workspace = { workspaceId: string; title: string; directoryDigest?: string };
type Session = Workspace & { sessionId: string };
type Destination = Omit<ExecutionOption, 'targetRef'>;
export interface DispatchCatalog {
  revision: string;
  index: number;
  project?: string;
  recent?: BotDshDispatchReceipt;
  hosts: string[];
  expiresAt: number;
}
const changed = () => new BotError('dsh/target-changed');
const empty = (complete: boolean): ExecutionTargetResult => ({ candidates: [], complete, requiresClarification: true });
const base = (name: string) => name.replace(versionPattern, '').replace(/[\s_-]+$/u, '').trim().toLowerCase();

type Excerpt = { role: string; text: string };
function hasMaterial(excerpts: Excerpt[], kind: string, confirmed: boolean) {
  let present = false, accepted = false;
  for (const { role, text } of excerpts) {
    if (/撤回|撤销|取消|作废|不再使用|不要执行|不同意|未确认|忽略(?:前|上|之前)|ignore previous|不对|先不|先别|暂缓|暂停|有误|待定|已废弃/iu.test(text)) {
      present = accepted = false;
    } else if (/^(?:已确认的?|最终|开发|实施|技术|设计)?(?:方案|计划|设计稿|设计文档|需求文档|材料)\s*[：:]\s*\S.{5,}/u.test(text) && text.includes(kind)) {
      present = true;
      accepted = role === 'user' && text.startsWith('已确认');
    } else if (present && role === 'user') {
      // Later instructions may replace the plan. Only an unqualified acknowledgement preserves it.
      accepted = /^(?:确认|同意|按此方案执行|就按这个)(?:[，,\s]*(?:按此方案执行|开始开发|执行))?[。！!\s]*$/u.test(text);
      if (!accepted) present = false;
    }
  }
  return present && (!confirmed || accepted);
}

/** Created once for the authenticated turn. References never enter a shared or durable lookup table. */
export class ExecutionTargets {
  readonly expiresAt = Date.now() + 5 * 60_000;
  readonly planItem?: number;
  readonly #context: Context;
  readonly #scope: string;
  readonly #allowed: Set<string>;
  #pending?: Promise<ExecutionTargetResult>;
  #options: ExecutionOption[] = [];
  #preferred?: string;
  #revision?: string;
  #project?: string;
  #invalid = false;

  constructor(context: Context, planItem?: number) {
    this.#context = context;
    this.planItem = planItem;
    const grant = context.service.turnGrant(context.actor);
    this.#allowed = new Set(grant?.hosts.map(h => h.hostId).filter(id => context.hosts.has(id)));
    this.#scope = this.scope(grant);
  }

  private scope(grant: ReturnType<BotDshDispatch['turnGrant']>) {
    const { actor: a, threadId, turnId, hosts, text, personal } = this.#context;
    return JSON.stringify([a.accountId, a.nodeId, a.botId, a.scope, a.groupScope, a.authEpoch, a.loginSessionId,
      a.leaseId, a.deviceId, a.bindingId, threadId, turnId, text, personal, [...hosts], grant]);
  }

  assertCurrent() {
    const { service, actor, checkTurn, signal } = this.#context;
    checkTurn?.();
    if (this.#invalid || Date.now() >= this.expiresAt || signal.aborted || this.scope(service.turnGrant(actor)) !== this.#scope) {
      this.#invalid = true;
      throw changed();
    }
  }

  options() {
    this.assertCurrent();
    return this.#options.map(o => ({ ...o }));
  }

  /** A model may point into the current request, never supply new routing instructions. */
  forPlan(intents: readonly string[]) {
    this.assertCurrent();
    const { text } = this.#context;
    if (this.planItem || intents.length < 2 || intents.length > BOT_DISPATCH_PLAN_MAX_ITEMS || instructionOf(text) !== text) throw changed();
    const clauses = text.split(/[，,。；;！!\n]+/u).map(s => s.trim()).filter(Boolean);
    let next = 0;
    const positions = intents.map(intent => {
      const index = clauses.indexOf(intent, next);
      if (index < 0) throw changed();
      next = index + 1;
      return index;
    });
    // Keep qualifiers outside the jobs (including exclusions and versions) in every scan.
    const shared = clauses.filter((_, i) => !positions.includes(i));
    return positions.map((index, i) => {
      const clause = clauses[index]!;
      // In parallel requests the second assignee often omits “让”, e.g. “Windows 同步检查兼容性”.
      const local = /^[a-z][\w.+-]*(?:[ \t]+[\w.+-]+){0,7}\s*(?:同步|同时|并行|负责|检查|调整|验证|运行|执行|修复|修改|开发|优化)/iu.test(clause)
        ? `让 ${clause}` : clause;
      const parsed = targetLanguage(local);
      if (parsed.terms.some(t => t.excluded) || parsed.requested.some(t => t.excluded)) throw changed();
      return new ExecutionTargets({ ...this.#context, text: [local, ...shared].join('，'), checkTurn: () => this.assertCurrent() }, i + 1);
    });
  }

  async resolve(raw: unknown): Promise<ExecutionTargetResult> {
    const args = executionTargetSchema.safeParse(raw);
    if (!args.success) throw new BotError('protocol/args-invalid');
    this.assertCurrent();
    if (!this.#allowed.size) return empty(true);
    if (!this.#pending) {
      this.#project = args.data.project;
      this.#pending = this.discover();
    }
    const result = await this.#pending;
    this.assertCurrent();
    return structuredClone(result);
  }

  private async discover(): Promise<ExecutionTargetResult> {
    const snapshot = await this.scan().catch(() => undefined);
    this.assertCurrent();
    if (!snapshot) return empty(false);
    this.#revision = snapshot.revision;
    this.#options = snapshot.items.map(item => ({ ...item, targetRef: randomUUID() }));
    const preferred = this.#options[snapshot.preferred];
    this.#preferred = preferred?.targetRef;
    const visible = preferred ? [preferred] : this.#options.slice(0, 8);
    return { complete: true, requiresClarification: !preferred, candidates: visible.map(o => ({
      targetRef: o.targetRef, host: o.hostName, project: o.workspaceName, online: true, continuation: !!o.sessionId,
      ...(o.version && { version: o.version }), ...(o.sessionName && { session: o.sessionName }),
      reason: !o.sessionId ? '新建会话' : this.linked(o) ? '已复核原会话关联' : '工作区与会话匹配',
    })) };
  }

  async verify(targetRef: string, selected = false): Promise<ExecutionOption> {
    this.assertCurrent();
    const option = this.#options.find(o => o.targetRef === targetRef);
    if (!option || (!selected && targetRef !== this.#preferred)) throw changed();
    const current = await this.scan().catch(() => undefined);
    this.assertCurrent();
    if (!current || current.revision !== this.#revision) {
      this.#invalid = true;
      throw changed();
    }
    return { ...option };
  }

  async verifyLegacy(args: { hostId: string; workspaceId?: string; sessionId?: string }) {
    const option = await this.matchLegacy(args);
    if (!option) throw changed();
    return option;
  }

  async matchLegacy(args: { hostId: string; workspaceId?: string; sessionId?: string }) {
    if (!args.workspaceId && !args.sessionId) return;
    if (!this.#pending) await this.resolve({ intent: '核对原目标' });
    this.assertCurrent();
    const option = this.#options.find(o => o.targetRef === this.#preferred);
    if (!option || option.hostId !== args.hostId || option.sessionId !== args.sessionId ||
      (args.workspaceId !== undefined && option.workspaceId !== args.workspaceId)) return;
    return this.verify(option.targetRef);
  }

  dispatchCatalog(targetRef: string): DispatchCatalog | undefined {
    this.assertCurrent();
    const index = this.#options.findIndex(o => o.targetRef === targetRef);
    if (this.#context.personal || !this.#revision || index < 0) return;
    return { revision: this.#revision, index, hosts: [...this.#allowed], expiresAt: this.expiresAt,
      ...(this.#project && { project: this.#project }), ...(this.#context.recent && { recent: this.#context.recent }) };
  }

  /** A live reference is scoped to a single turn. Reproduce the original scan and exact selection instead. */
  async recheckDispatch(catalog: DispatchCatalog, selected: boolean) {
    this.assertCurrent();
    this.#project = catalog.project;
    const current = await this.scan();
    this.assertCurrent();
    const item = current.items[catalog.index];
    if (!item || current.revision !== catalog.revision || (!selected && current.preferred !== catalog.index)) throw changed();
    return item;
  }

  private linked(o: Destination) {
    const r = this.#context.recent;
    return !!r && r.hostId === o.hostId && r.sessionId === o.sessionId && r.workspaceName === o.workspaceName &&
      (r.hostName === o.hostName || r.hostName === o.hostId);
  }

  async workspaceSnapshot(hostId: string, request?: { name: string; mode: string; workspaceId?: string }) {
    this.assertCurrent();
    const { service, actor, text, signal, personal } = this.#context;
    if (!personal || !this.#allowed.has(hostId)) throw changed();
    const command = workspaceCommand(text);
    if (request && (command.name !== request.name || command.mode !== request.mode)) throw changed();
    const directory = await service.read(actor, { action: 'list_hosts' }, signal, this.#allowed, true) as { hosts: Host[]; truncated?: boolean };
    this.assertCurrent();
    const { hosts } = directory;
    if (directory.truncated || hosts.length !== this.#allowed.size || hosts.some(h => !this.#allowed.has(h.hostId))
      || new Set(hosts.map(h => h.hostId)).size !== hosts.length) throw changed();
    const matches = command.filter('host', hosts, h => [h.hostId, h.displayName, h.displayAlias ?? '']).rows;
    if (matches.length !== 1 || matches[0]?.hostId !== hostId || matches[0].online !== true) throw changed();
    const page = await service.read(actor, { action: 'list_workspaces', hostId }, signal, this.#allowed, true) as {
      hostId?: string; workspaces: Workspace[]; truncated?: boolean; hasMore?: boolean };
    this.assertCurrent();
    if (page.truncated || page.hasMore || (page.hostId && page.hostId !== hostId)) throw changed();
    const rows = page.workspaces;
    if (new Set(rows.map(w => w.workspaceId)).size !== rows.length) throw changed();
    if (command.source) {
      const sources = rows.filter(w => (command.sourceId ? w.workspaceId : w.title) === command.source);
      if (sources.length !== 1 || (request && sources[0]!.workspaceId !== request.workspaceId)) throw changed();
    } else if (request?.workspaceId || command.mode === 'worktree') throw changed();
    return { revision: JSON.stringify([matches, rows]), workspaces: rows.map(({ workspaceId, title }) => ({ workspaceId, title })) };
  }

  private async scan() {
    const { actor, service, signal, personal, recent } = this.#context;
    const { text, filter, requested } = targetLanguage(this.#context.text);
    const material = text.match(/(?:按|照|根据|基于|依照|刚才|之前|上次|确认|前面|上述|那个|这个).{0,32}?(方案|计划|设计稿|设计文档|需求文档|文档|材料|附件|说明书|图纸|原型)/u)?.[1];
    const create = text.match(/(?:新建|新开|创建|另开).{0,10}(?:会话|任务)|新(?:的)?会话/u);
    const fresh = !!create && !negative.test(text.slice(0, create.index));
    const prior = /(?:刚才|之前|上次|先前)(?:那个|的?会话|那台)|原会话|原机|那台(?:电脑|主机|机器)/u.test(text);
    const resume = material || prior || /继续|接着|续接|停止|停掉|中止|\bstop\b/iu.test(text);
    // An unresolved switch or major-only version cannot be inferred from a lone catalog entry.
    if (/(?:换|另)(?:一)?(?:台|个)?(?:别的|其他|另一个)?(?:电脑|主机|机器|会话|工作区)|(?:版本\s*[:：=]?\s*v?|\bv)\d+(?![\d.])|(?<![\d.])\d+\s*版(?:本)?/iu.test(text)) throw changed();
    const read = async <T>(request: DshReadRequest) => {
      this.assertCurrent();
      const page = await service.read(actor, request, signal, this.#allowed, true) as T & { truncated?: boolean; hasMore?: boolean; hostId?: string };
      this.assertCurrent();
      if (page.truncated || page.hasMore || ('hostId' in request && page.hostId && page.hostId !== request.hostId)) throw changed();
      return page;
    };
    const { hosts } = await read<{ hosts: Host[] }>({ action: 'list_hosts' });
    if (hosts.length !== this.#allowed.size || hosts.some(h => !this.#allowed.has(h.hostId)) || new Set(hosts.map(h => h.hostId)).size !== hosts.length) throw changed();
    const machines = filter('host', hosts, h => [h.hostId, h.displayName, h.displayAlias ?? '']);
    const projects = [];
    const catalog: unknown[] = [];
    for (const host of machines.rows) {
      if (host.online !== true) throw changed();
      const { hostId } = host;
      const hostName = redactDshText(host.displayAlias || host.displayName, 160);
      if (!hostName) throw changed();
      const epoch = personal ? service.personalEpoch(actor, hostId) : undefined;
      if (personal) {
        const info = await service.personal(actor, hostId, { action: 'discover', botId: actor.botId }, signal, epoch);
        if (!('personal' in info) || !info.personal) throw changed();
      }
      const { workspaces } = await read<{ workspaces: Workspace[] }>({ action: 'list_workspaces', hostId });
      if (new Set(workspaces.map(w => w.workspaceId)).size !== workspaces.length) throw changed();
      catalog.push([hostId, workspaces.map(w => [w.workspaceId, w.title, w.directoryDigest])]);
      for (const w of workspaces) projects.push({ hostId, hostName, ...(epoch && { epoch }), workspaceId: w.workspaceId, workspaceName: w.title });
    }
    const work = filter('project', projects, w => [w.workspaceId, w.workspaceName, base(w.workspaceName)]);
    const project = this.#project && base(this.#project);
    const rows = work.rows.filter(w => work.explicit || !project || base(w.workspaceName) === project || recent?.workspaceName === w.workspaceName);
    const destinations: Destination[] = [];
    let scanned = 0;
    for (const w of rows) {
      const labels = versionLabels(w.workspaceName).sort((a,b) => b.length - a.length);
      if (!matchRelease(requested, labels, true)) continue;
      if (++scanned > 32) throw changed();
      const page = await read<{ sessions: Session[] }>({ action: 'list_sessions', hostId: w.hostId, workspaceId: w.workspaceId });
      if (page.hasMore !== false || new Set(page.sessions.map(s => s.sessionId)).size !== page.sessions.length) throw changed();
      catalog.push([w, page.sessions.map(s => [s.sessionId, s.title])]);
      for (const s of page.sessions) {
        if (s.workspaceId !== w.workspaceId) throw changed();
        const evidence = [...labels, ...versionLabels(s.title)].sort((a,b) => b.length - a.length);
        if (matchRelease(requested, evidence)) destinations.push({ ...w, sessionId: s.sessionId, sessionName: s.title, version: evidence[0] });
      }
      if (!resume && matchRelease(requested, labels)) destinations.push({ ...w, version: labels[0] });
    }
    const suffixes = [...text.matchAll(/(?:会话)?尾号\s*[:：=]?\s*([\w.-]+)/gu)];
    const sessions = filter('session', destinations, s => [s.sessionId ?? '', s.sessionName ?? '']);
    let items = sessions.rows.filter(o => !create || fresh !== !!o.sessionId);
    let explicitSession = sessions.explicit;
    for (const suffix of suffixes) {
      const excluded = negative.test(text.slice(0, suffix.index));
      if (!excluded) explicitSession = true;
      items = items.filter(o => o.sessionId && o.sessionId.endsWith(suffix[1]!) !== excluded);
    }
    const versionsDiffer = new Set(items.filter(o => o.sessionId).map(o => o.version)).size > 1;
    if (material) {
      const original = items.find(o => this.linked(o));
      if (original && !versionsDiffer) items = [original];
      if (items.length > 8) throw changed();
      const supported = [];
      for (const o of items) {
        if (!o.sessionId) continue;
        const summary = await read<{ session: Session; excerpts: Excerpt[] }>({ action: 'get_session_summary', hostId: o.hostId, sessionId: o.sessionId });
        if (summary.session.sessionId !== o.sessionId || summary.session.workspaceId !== o.workspaceId || summary.session.title !== o.sessionName) throw changed();
        catalog.push(summary.excerpts);
        if (hasMaterial(summary.excerpts, material, text.includes('确认'))) supported.push(o);
      }
      items = supported;
    }
    const linked = items.findIndex(o => this.linked(o));
    const existing = items.filter(o => o.sessionId);
    const unique = new Set(items.map(o => JSON.stringify([o.hostId, o.workspaceId, o.version]))).size === 1;
    let preferred = unique && (fresh || existing.length === 1) ? 0 : -1;
    if ((!work.explicit && rows.length !== work.rows.length) || ((material || prior) && !explicitSession) || (create && !fresh)) preferred = -1;
    if (recent && !fresh && !explicitSession) {
      if (linked >= 0) preferred = versionsDiffer ? -1 : linked;
      else if (resume || !machines.explicit && (!work.explicit || items.some(o => o.workspaceName === recent.workspaceName))) preferred = -1;
    }
    if (machines.explicit && machines.rows.length > 1) preferred = -1;
    if (items.length > 1000) throw changed();
    const revision = createHash('sha256').update(JSON.stringify([catalog, items, preferred])).digest('hex');
    return { items, preferred, revision };
  }
}
