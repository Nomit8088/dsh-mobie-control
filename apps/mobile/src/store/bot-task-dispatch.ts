import {
  BOT_CAP_TASK_REFUSAL, BOT_TASK_ACTIONS, BotError, botValueCanonicalJson, checkTaskArgs,
  parseBotTaskCommandReadResponse, parseBotTaskContextReadResponse, parseBotTaskGetResponse, parseBotTaskStatusReceipt,
  type BotContextV1, type BotTaskAction, type BotTaskEvidenceMessage, type BotTaskTargetView,
  type BotTaskView, type TaskRpcMethod,
} from "@dsh-mobile/protocol";
import { MAX_LOCKS } from "./bot-task-cache.ts";
import type { BotTasksSessionState } from "./bot-tasks.ts";
import type { BotChatMessage } from "./bot-store.ts";

interface Candidate extends BotTaskTargetView {
  registered: boolean;
  archived: boolean;
  online: boolean;
  running?: boolean;
  environmentRevision: number;
  enforceableActions: BotTaskAction[];
  expiresAt?: number;
}
interface Route { routeId: string; target: Candidate; action: "resume" | "create"; expiresAt: number }
interface Source { messageId: string; text: string }
interface Evidence { contextId: string; revision: number; digest: string; items: BotTaskEvidenceMessage[]; deniedActions: readonly BotTaskAction[] }
interface Preview { taskId: string; previewId: string; revision: number; digest: string; actions: BotTaskAction[] }
export interface DispatchState {
  busy: boolean;
  sources: readonly Source[];
  selected: readonly Source[];
  routes: readonly (Route & { ordinal: number })[];
  original?: BotTaskView;
  route?: Route;
  evidence?: Evidence;
  preview?: Preview;
  authorized?: boolean;
  notice?: string;
}
type Action = "resolve" | "build" | "revise" | "prepare" | "allow" | "deny" | "send";
type Rpc = (method: TaskRpcMethod, args: Record<string, unknown>) => Promise<unknown>;
interface Host {
  context(): BotContextV1 | null;
  messages(): readonly BotChatMessage[];
  tasks?(): BotTasksSessionState | undefined;
  locks?: Map<string,string>;
  persist?(): Promise<void>;
  login?(): string | undefined;
  used(): ReadonlySet<string>;
  detail(): BotTaskView | undefined;
  now(): number;
  platformId(): string | null;
  sha256(bytes: Uint8Array): string;
  operationId(): Promise<string>;
  request(context: BotContextV1, method: TaskRpcMethod, args: Record<string, unknown>): Promise<unknown>;
  changed(): void;
  refresh(taskId?: string): void;
  denied(error: BotError): void;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new BotError("protocol/bad-frame");
}
function object(value: unknown, keys?: string): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  if (keys) check(Object.keys(value).every(key => keys.split(" ").includes(key)));
}
const id = (v: unknown): v is string => typeof v === "string" && /^[\w.:@+-]{1,256}$/.test(v);
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const revision = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const same = (a: unknown, b: unknown) => botValueCanonicalJson(a) === botValueCanonicalJson(b);
const coordinate = (t: BotTaskTargetView) => JSON.stringify([t.hostId, t.projectId, t.versionFamily, t.workspaceId, t.sessionId]);
const ids = (messages: readonly Source[]) => messages.map(m => m.messageId);
function actions(value: unknown): asserts value is BotTaskAction[] {
  check(Array.isArray(value) && new Set(value).size === value.length && value.every(a => BOT_TASK_ACTIONS.includes(a)));
}
export function knownTaskVersion(version: string) {
  return id(version) && !/^(?:default|unknown|none|null|undefined|unverified|unset|n\.a|0|-+)$/i.test(version);
}
export function routeBlock(route: Route, now: number) {
  const t = route.target;
  if (!knownTaskVersion(t.versionFamily) || !t.environmentRevision) return "缺少可信版本或环境修订";
  if (!t.online || !t.registered || t.archived || route.expiresAt <= now) return "离线、归档或已过期";
  if (t.running !== false) return "忙碌或未证实空闲";
  if (!t.enforceableActions.includes("inspect")) return "未开放分析";
  return null;
}
function parseRoute(raw: unknown): Route {
  object(raw, "routeId target action expiresAt");
  const t = raw.target;
  object(t, "hostId projectId versionFamily workspaceId sessionId title registered archived online environmentRevision catalogRevision grantEpoch policyRevision switchRevision enforceableActions skillIds connectorRevisions skillDigest running updatedAt expiresAt");
  check(id(raw.routeId) && revision(raw.expiresAt) && raw.action === (t.sessionId === undefined ? "create" : "resume"));
  check([t.hostId, t.projectId, t.versionFamily, t.workspaceId].every(id) && (t.sessionId === undefined || id(t.sessionId)));
  check(typeof t.title === "string" && t.title.length <= 512 && !/[\x00-\x1f]/.test(t.title));
  check([t.registered, t.archived, t.online].every(v => typeof v === "boolean") && (t.running === undefined || typeof t.running === "boolean"));
  check([t.environmentRevision, t.catalogRevision, t.grantEpoch, t.policyRevision, t.switchRevision].every(revision));
  check((t.expiresAt === undefined || (revision(t.expiresAt) && t.expiresAt >= raw.expiresAt)) && (t.updatedAt === undefined || revision(t.updatedAt)));
  check(Array.isArray(t.skillIds) && t.skillIds.every(id) && (t.skillDigest === undefined || digest(t.skillDigest)));
  object(t.connectorRevisions);
  check(Object.entries(t.connectorRevisions).every(([key, value]) => id(key) && revision(value)));
  actions(t.enforceableActions);
  return raw as unknown as Route;
}

async function resolve(rpc: Rpc, selected: readonly Source[], original?: Pick<BotTaskView, "taskId" | "revision" | "recordState" | "target">) {
  const routes: Route[] = [];
  const cursors = new Set<string>();
  const targets = new Set<string>();
  const routeIds = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await rpc("bot/task/resolve", { messageIds: ids(selected), limit: 50,
      ...(original ? { taskId: original.taskId } : {}), ...(cursor ? { cursor } : {}) });
    object(page, "routes reason revision state nextCursor");
    check(Array.isArray(page.routes) && page.routes.length <= 50 && page.revision === original?.revision && page.state === original?.recordState);
    check(page.reason === "ready" || page.reason === "ambiguous" || page.reason === "unavailable" || page.reason === "offline");
    for (const value of page.routes) {
      const route = parseRoute(value);
      const key = coordinate(route.target);
      check(!targets.has(key) && !routeIds.has(route.routeId) && (!original || coordinate(original.target) === key));
      targets.add(key);
      routeIds.add(route.routeId);
      if (page.reason === "ready" || page.reason === "ambiguous") routes.push(route);
    }
    if (page.nextCursor === undefined) break;
    check(page.routes.length && id(page.nextCursor) && !cursors.has(page.nextCursor) && cursors.size < 200);
    cursors.add(cursor = page.nextCursor);
  } while (cursor);
  return routes;
}

async function readAll(rpc: Rpc, context: BotContextV1, ref: Pick<Evidence, "contextId" | "revision" | "digest">, taskId?: string): Promise<Evidence> {
  const items: BotTaskEvidenceMessage[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let deniedActions: readonly BotTaskAction[] | undefined;
  do {
    const page = parseBotTaskContextReadResponse(await rpc("bot/task/context/read", {
      contextId: ref.contextId, limit: 50, ...(taskId ? { taskId } : {}), ...(cursor ? { cursor } : {}),
    }));
    check(page && page.digest === ref.digest && page.revision === ref.revision && page.items.length && items.length + page.items.length <= 200);
    check(!deniedActions || same(deniedActions, page.deniedActions));
    deniedActions = page.deniedActions;
    for (const m of page.items) {
      check(m.threadId === context.threadId && m.spaceId === context.managedSkillSpaceId && !m.unavailable && !seen.has(m.messageId));
      seen.add(m.messageId);
      items.push(m);
    }
    cursor = page.nextCursor;
    if (cursor) {
      check(!seen.has(`cursor/${cursor}`));
      seen.add(`cursor/${cursor}`);
    }
  } while (cursor);
  return { ...ref, items, deniedActions };
}

export function canReconfirm(task: BotTaskView) {
  const cmd = task.latestCommand;
  return task.state === "cancelled" && task.recordState === "authorized" && !task.needsVerification
    && cmd?.kind === "message" && cmd.phase === "cancelled" && !!cmd.refusal && !cmd.needsVerification
    && !cmd.turnId && !!cmd.sessionId && cmd.sessionId === task.target.sessionId && task.actions.includes("inspect") && knownTaskVersion(task.target.versionFamily);
}

/** One ephemeral review per active connection. Every tap consumes its rendered snapshot synchronously. */
export class BotTaskDispatch {
  private readonly host: Host;
  private owner: BotContextV1 | null = null;
  private numbers = new Map<string, number>();
  private readonly sent: Map<string,string>;
  state: DispatchState | null = null;
  constructor(host: Host) { this.host = host; this.sent = host.locks ?? new Map(); }
  reset() { this.owner = null; this.state = null; this.numbers.clear(); }
  cancel() { this.reset(); this.host.changed(); }
  private set(state: DispatchState) { this.state = state; this.host.changed(); }
  private key(context: BotContextV1, messageId: string) {
    return this.hash(["source",this.host.platformId(),context.nodeId, context.accountId, context.botId, context.threadId, messageId]);
  }
  // Recompute the node's ordered evidence and preview digests, including the authenticated actor.
  private scope(context: BotContextV1) {
    const { nodeId, accountId, botId, deviceId, threadId, managedSkillSpaceId: spaceId, authEpoch } = context;
    return { platformId: this.host.platformId(), nodeId, accountId, botId, deviceId, threadId, spaceId,
      deviceEpoch: authEpoch.registration, accountEpoch: authEpoch.account, nodeEpoch: authEpoch.node, botGrantEpoch: authEpoch.botGrant };
  }
  private hash(value: unknown) {
    return this.host.sha256(new TextEncoder().encode(botValueCanonicalJson(value)));
  }
  private intent(context: BotContextV1, taskId: string) {
    return this.hash(["intent",this.scope(context),this.host.login?.() ?? "",context.bindingId ?? "",taskId]);
  }
  // Persist only fingerprints. The first nonempty coordinate or decision is immutable.
  private pin(intent: string, field: string, value: unknown) {
    const key = `${intent}/${field}`;
    const digest = this.hash(value);
    const old = this.sent.get(key);
    if (!old) this.sent.set(key,digest);
    else if (old !== digest) this.sent.set(intent,"conflict");
    return !old || old !== digest;
  }
  // Unknown contributes identity only. A positive observation is never overwritten by a late reply.
  private observe(intent: string, request: string, command?: string,
    proof?: {refusal:string;sourceSeq:number}, session?: string, confirmed = false) {
    let changed = this.pin(intent,"request",request);
    if (command) changed = this.pin(intent,"command",command) || changed;
    if (session) {
      changed = this.pin(intent,"proof",["bound"]) || changed;
      changed = this.pin(intent,"session",session) || changed;
    }
    if (proof) {
      changed = this.pin(intent,"proof",[proof.refusal,proof.sourceSeq]) || changed;
      if (confirmed && this.sent.get(intent) === "pending") {
        this.sent.set(intent,"verified");
        changed = true;
      }
    }
    return changed;
  }
  canQuery(context: BotContextV1, taskId: string, command: string, request: string) {
    const intent = this.intent(context,taskId);
    if (!this.sent.has(intent)) return true;
    return !this.sent.has("failed") && this.sent.get(intent) !== "conflict"
      && this.sent.get(`${intent}/request`) === this.hash(request)
      && this.sent.get(`${intent}/command`) === this.hash(command);
  }
  status(context: BotContextV1, taskId: string, command: string, request: string, proof: {refusal:string;sourceSeq:number} | undefined, consistent: boolean, session?: string) {
    const intent = this.intent(context,taskId);
    if (!this.sent.has(intent)) return;
    if (!consistent) this.sent.set(intent,"conflict");
    this.observe(intent,request,command,proof,session,true);
    void this.host.persist?.().catch(() => this.sent.set(intent,"conflict"));
    return this.sent.get(intent) !== "conflict";
  }
  private history(detail: NonNullable<BotTasksSessionState["detail"]>) {
    const { commands, commandAnchors: anchors } = detail;
    if (!anchors) return commands;
    return [anchors.bind, anchors.first, ...commands.slice(anchors.total === 201 ? 1 : 0)];
  }
  // Re-read the original pins without rewriting any decision. An older conflict
  // has no provenance, so even a complete match is only a candidate for review.
  reviewConflict(context: BotContextV1, detail: NonNullable<BotTasksSessionState["detail"]>) {
    const intent = this.intent(context,detail.taskId);
    if (this.sent.has("failed")) return "本机锁记录无法核实，请本人检查存储和原主机，勿重发";
    if (this.sent.get(intent) !== "conflict") return;
    const { task } = detail;
    const [bind,first] = this.history(detail);
    const key = `${intent}/review`;
    const manual = "，锁定保留，请本人在原主机核查，勿重发";
    if (detail.error || task.recordState !== "authorized" || task.target.hostOnline !== true
      || task.expiresAt <= this.host.now()) return "证据不足" + manual;
    // The UI masks a conflicting bind after the first publication.
    if (bind?.kind === "bind" && bind.phase === "unknown" && this.sent.has(key)) {
      return detail.reconcileMessage ?? "证据不足" + manual;
    }
    let result = "证据不足";
    if (bind?.kind === "bind" && bind.phase === "bound" && !bind.needsVerification && bind.sessionId
      && first?.kind === "message" && first.revision === bind.revision + 1) {
      const fields = { command:bind.commandId, request:bind.requestId, session:bind.sessionId, proof:["bound"],
        messageCommand:first.commandId, messageRequest:first.requestId };
      const entries = Object.entries(fields);
      const untyped = this.sent.get(`${intent}/untypedRequest`);
      if (bind.sessionId !== task.target.sessionId || (first.sessionId && first.sessionId !== bind.sessionId)
        || (untyped && untyped !== this.hash(first.requestId) && untyped !== this.hash(bind.requestId))
        || entries.some(([k,v]) => this.sent.has(`${intent}/${k}`) && this.sent.get(`${intent}/${k}`) !== this.hash(v))) {
        result = "证据冲突";
      } else if (entries.every(([k]) => this.sent.has(`${intent}/${k}`))) result = "原绑定与首条消息相符，可能为历史误判";
    }
    const digest = this.hash([intent,result,bind?.commandId ?? null,first?.commandId ?? null]);
    if (this.sent.get(key) !== digest) {
      this.sent.set(key,digest);
      void this.host.persist?.().catch(() => this.sent.set("failed","1"));
    }
    return result + manual;
  }
  conflictCommands(context: BotContextV1, detail: NonNullable<BotTasksSessionState["detail"]>) {
    const intent = this.intent(context,detail.taskId);
    const [bind,first] = this.history(detail);
    if (this.sent.has("failed") || this.sent.get(intent) !== "conflict" || !this.host.persist
      || detail.error || detail.loading || detail.task.recordState !== "authorized"
      || detail.task.target.hostOnline !== true || detail.task.expiresAt <= this.host.now()
      || bind?.kind !== "bind") return;
    if (!first && detail.task.latestCommand?.kind === "bind") return [bind];
    if (first?.kind === "message") return [bind,first];
  }

  async auditConflict(context: BotContextV1, detail: NonNullable<BotTasksSessionState["detail"]>, current: () => boolean) {
    const pair = this.conflictCommands(context,detail);
    if (!pair || !current()) return;
    const intent = this.intent(context,detail.taskId);
    if (this.sent.size >= MAX_LOCKS) return "本机审计空间不足，未复核，保留锁定";
    const observed = [];
    let outcome = "unknown";
    try {
      for (const {commandId,requestId} of pair) {
        const ref = {taskId:detail.taskId,commandId,requestId};
        const raw = await this.host.request(context,"bot/task/command/get",ref);
        if (!current()) return;
        const result = parseBotTaskCommandReadResponse(raw,ref);
        check(result);
        observed.push(result.command);
      }
      const [bind,first] = observed;
      if (pair.length === 1 && bind?.kind === "bind" && bind.bindRefusal && !bind.needsVerification) {
        const pins = {command:bind.commandId,request:bind.requestId,proof:[bind.bindRefusal.refusal,bind.bindRefusal.sourceSeq]};
        const fields = Object.entries(pins);
        if (this.sent.has(`${intent}/session`) || this.sent.has(`${intent}/messageRequest`)
          || fields.some(([k,v]) => this.sent.has(`${intent}/${k}`) && this.sent.get(`${intent}/${k}`) !== this.hash(v))) outcome = "conflict";
        else if (fields.every(([k]) => this.sent.has(`${intent}/${k}`))) outcome = "matched";
      } else if (bind && first && bind.phase === "bound" && bind.sessionId && !bind.needsVerification
        && first.phase !== "unknown" && !first.needsVerification && first.sessionId) {
        const pins = {command:bind.commandId,request:bind.requestId,session:bind.sessionId,proof:["bound"],
          messageCommand:first.commandId,messageRequest:first.requestId};
        const fields = Object.entries(pins);
        const untyped = this.sent.get(`${intent}/untypedRequest`);
        if (bind.kind !== "bind" || first.kind !== "message" || first.revision !== bind.revision + 1
          || first.revision !== detail.task.bindingRevision || bind.sessionId !== detail.task.target.sessionId
          || first.sessionId !== bind.sessionId || (untyped && untyped !== this.hash(bind.requestId) && untyped !== this.hash(first.requestId))
          || fields.some(([k,v]) => this.sent.has(`${intent}/${k}`) && this.sent.get(`${intent}/${k}`) !== this.hash(v))) outcome = "conflict";
        else if (fields.every(([k]) => this.sent.has(`${intent}/${k}`))) outcome = "matched";
      }
    } catch { /* The owner attempted review, but the node did not supply both proofs. */ }
    if (!current() || !this.conflictCommands(context,detail)) return;
    const at = this.host.now();
    let index = this.sent.size;
    while (this.sent.has(`${intent}/audit/${at}/${index}/${outcome}`)) index++;
    const key = `${intent}/audit/${at}/${index}/${outcome}`;
    this.sent.set(key,this.hash([key,pair,observed]));
    await this.host.persist!();
    return (outcome === "matched" ? "原号相符" : outcome === "conflict" ? "原号冲突" : "证据不足") + "，已记录本人复核，保留锁定，勿重发";
  }

  private classifySend(intent: string, detail: NonNullable<BotTasksSessionState["detail"]>) {
    const { task } = detail;
    const commands = this.history(detail);
    if (detail.error || task.recordState !== "authorized" || task.taskId !== detail.taskId) return false;
    const first = commands[1];
    const request = this.sent.get(`${intent}/untypedRequest`) ?? this.sent.get(`${intent}/messageRequest`)
      ?? (this.sent.has(`${intent}/creating`) && first?.kind === "message" ? this.hash(first.requestId) : undefined);
    if (!request) return false;
    const bind = commands.find(c => c.kind === "bind");
    if (!bind) return false;
    if (this.hash(bind.requestId) === request && !this.sent.has(`${intent}/messageRequest`)) {
      return this.pin(intent,"request",bind.requestId);
    }
    // The node returns insertion order (possibly a suffix). Revision identifies the
    // binding, not an individual message. Never substitute the latest for the first.
    const message = commands.find(c => c.kind === "message" && this.hash(c.requestId) === request);
    if (bind.phase === "bound" && !message) {
      if (this.sent.has(`${intent}/messageCommand`) || !commands.some(c => c.kind === "message")) return false;
    }
    if (bind.phase !== "bound" || bind.needsVerification || !bind.sessionId || bind.sessionId !== task.target.sessionId
      || !message || message.commandId === bind.commandId || message.requestId === bind.requestId
      || (message.sessionId && message.sessionId !== bind.sessionId)) {
      this.sent.set(intent,"conflict");
      return true;
    }
    if (commands[0] !== bind || commands[1] !== message || message.revision !== bind.revision + 1) return false;
    const changed = this.pin(intent,"messageRequest",message.requestId);
    return this.pin(intent,"messageCommand",message.commandId) || changed;
  }
  canQueryMessage(context: BotContextV1, taskId: string, command: string, request: string,
    detail = this.host.tasks?.()?.detail) {
    const intent = this.intent(context,taskId);
    if (this.sent.get(intent) === "conflict" || this.sent.has("failed")) return false;
    if (!this.sent.has(intent)) return true;
    if (this.sent.get(`${intent}/resuming`) === this.hash(true) && !this.sent.has(`${intent}/creating`)) return true;
    if (detail?.taskId !== taskId || detail.error || detail.task.taskId !== taskId || detail.task.recordState !== "authorized") return false;
    const { task } = detail;
    const commands = this.history(detail);
    const session = task.target.sessionId;
    const latest = task.latestCommand;
    const bind = commands[0], first = commands[1], current = commands.at(-1);
    if (!session || !task.canExecute || !task.canReconcileStatus || task.target.hostOnline === false
      || latest?.kind !== "message" || latest.commandId !== command || latest.requestId !== request
      || latest.phase === "completed" || latest.phase === "cancelled" || latest.phase === "failed"
      || (latest.sessionId && latest.sessionId !== session) || latest.phase !== current?.phase
      || current.commandId !== command || current.requestId !== request || current.revision !== latest.revision
      || bind?.kind !== "bind" || bind.phase !== "bound" || bind.needsVerification || bind.sessionId !== session
      || !this.canQuery(context,taskId,bind.commandId,bind.requestId)
      || !first || this.sent.get(`${intent}/messageCommand`) !== this.hash(first.commandId)
      || this.sent.get(`${intent}/messageRequest`) !== this.hash(first.requestId)) return false;
    const ids = new Set([bind.commandId]), requests = new Set([bind.requestId]);
    for (const row of commands.slice(1)) {
      if (row.kind !== "message" || row.revision !== bind.revision + 1 || (row.sessionId && row.sessionId !== session)
        || ids.has(row.commandId) || requests.has(row.requestId)) return false;
      ids.add(row.commandId);
      requests.add(row.requestId);
    }
    return true;
  }
  inspect(context: BotContextV1, tasks: BotTasksSessionState, conflicts: Set<string>) {
    const detail = tasks.detail;
    const pending = new Set<string>();
    const rows = [...tasks.items,...tasks.summaryItems,...(detail ? [detail.task] : [])];
    let dirty = false;
    if (detail) {
      const intent = this.intent(context,detail.taskId);
      if (this.sent.get(intent) === "pending") dirty = this.classifySend(intent,detail);
    }
    for (const task of rows) {
      const intent = this.intent(context,task.taskId);
      if (!this.sent.has(intent)) continue;
      if (this.sent.get(intent) === "pending" || this.sent.has("failed")) pending.add(task.taskId);
      const commands = task === detail?.task ? [...this.history(detail),task.latestCommand] : [task.latestCommand];
      for (const cmd of commands) {
        if (cmd?.kind !== "bind" || !cmd.commandId || !cmd.requestId) continue;
        const key = JSON.stringify([tasks.scopeKey,task.taskId,cmd.commandId,cmd.requestId]);
        if (this.sent.get(intent) !== "conflict") {
          const untyped = this.sent.get(`${intent}/untypedRequest`);
          if (untyped && cmd.bindRefusal && untyped !== this.hash(cmd.requestId)) {
            this.sent.set(intent,"conflict");
            dirty = true;
          }
          dirty = this.observe(intent,cmd.requestId,cmd.commandId,cmd.bindRefusal,cmd.sessionId ?? task.target.sessionId) || dirty;
          if (cmd.sessionId && task.target.sessionId) dirty = this.pin(intent,"session",task.target.sessionId) || dirty;
          if (this.sent.has("failed") || conflicts.has(key)) { this.sent.set(intent,"conflict"); dirty = true; }
        }
        if (this.sent.get(intent) === "conflict") conflicts.add(key);
      }
    }
    // A later row can contradict an earlier one in this same publication.
    for (const task of rows) {
      const cmd = task.latestCommand;
      if (cmd?.kind === "bind" && this.sent.get(this.intent(context,task.taskId)) === "conflict") {
        conflicts.add(JSON.stringify([tasks.scopeKey,task.taskId,cmd.commandId,cmd.requestId]));
      }
    }
    const review = this.state;
    if (review && !review.busy && !review.original && this.owner === context) {
      const blocked = (m: Source) => {
        const prior = this.sent.get(this.key(context,m.messageId));
        return !!prior && this.sent.get(prior) !== "verified";
      };
      if (review.selected.some(blocked)) this.reset();
      else if (review.sources.some(blocked)) this.state = { ...review, sources: review.sources.filter(m => !blocked(m)) };
    }
    if (dirty) void this.host.persist?.().catch(() => this.sent.set("failed","1"));
    return pending;
  }
  available(context: BotContextV1 | null, messageId: string) {
    if (!context || this.host.context() !== context || this.sent.has("failed")) return false;
    const prior = this.sent.get(this.key(context, messageId));
    if (!prior) return true;
    return this.canReuse(context,prior);
  }
  private canReuse(context: BotContextV1, prior: string) {
    const tasks = this.host.tasks?.();
    if (this.sent.get(prior) !== "verified" || tasks?.snapshotSource !== "live" || tasks.degradedReason !== "none") return false;
    return [...tasks.items,...tasks.summaryItems,...(tasks.detail ? [tasks.detail.task] : [])].some(task => {
      const cmd = task.latestCommand;
      return this.intent(context,task.taskId) === prior && task.state === "cancelled" && task.recordState === "authorized"
        && task.expiresAt > this.host.now() && task.target.hostOnline !== false && !task.needsVerification
        && cmd?.kind === "bind" && !!cmd.bindRefusal && !cmd.needsVerification
        && this.sent.get(`${prior}/request`) === this.hash(cmd.requestId)
        && this.sent.get(`${prior}/command`) === this.hash(cmd.commandId)
        && this.sent.get(`${prior}/proof`) === this.hash([cmd.bindRefusal.refusal,cmd.bindRefusal.sourceSeq]);
    });
  }
  private candidates(context: BotContextV1) {
    const used = this.host.used();
    return this.host.messages().filter(m => m.role === "user" && !m.truncated && !!m.text.trim() && id(m.messageId)
      && !m.messageId.startsWith("local:") && !used.has(m.messageId) && this.available(context, m.messageId));
  }
  start(context: BotContextV1, original?: BotTaskView) {
    if (!context || this.state || this.host.context() !== context || original !== this.host.detail()) return;
    if (original && (!canReconfirm(original) || !context.negotiatedCaps.includes(BOT_CAP_TASK_REFUSAL))) return;
    this.owner = context;
    const state = { busy: false, sources: original ? [] : this.candidates(context), selected: [], routes: [], ...(original ? { original } : {}) };
    this.set(state);
    if (original) return this.run(state, "resolve");
  }
  toggle(state: DispatchState, item: Source) {
    if (this.state !== state || state.busy || state.original || state.preview || !state.sources.includes(item)) return;
    if (!this.available(this.owner,item.messageId)) return this.cancel();
    const selected = state.selected.includes(item) ? state.selected.filter(x => x !== item) : [...state.selected, item];
    if (selected.length <= 200) this.set({ ...state, selected, routes: [], notice: "" });
  }
  async run(state: DispatchState, action: Action, choice?: Route) {
    const context = this.owner;
    if (!context || this.state !== state || state.busy) return;
    if (this.host.context() !== context) return this.cancel();
    const pending = { ...state, busy: true };
    this.set(pending);
    const { original, evidence, preview } = state;
    const route = action === "build" ? choice : state.route;
    let selected = state.selected;
    let sent = false;
    const live = () => this.state === pending && context === this.host.context();
    const rpc: Rpc = async (method, args) => {
      if (!["bot/task/resolve", "bot/task/context/read", "bot/task/get", "bot/task/send"].includes(method)) {
        args = { ...args, operationId: await this.host.operationId() };
      }
      check(live() && checkTaskArgs(method, { ...args, threadId: context.threadId }));
      if (route && action !== "resolve" && action !== "deny") check(!routeBlock(route, this.host.now()));
      if (method === "bot/task/send") {
        const intent = this.intent(context,String(args.taskId));
        check(!this.sent.has("failed") && this.sent.get(intent) !== "conflict" && (original || !this.sent.has(intent)));
        // Reserve room for the intent, its immutable pins and a later owner review.
        if (this.sent.size + selected.length + 12 > MAX_LOCKS) {
          finish({ ...state, busy: false, notice: "本机锁记录空间不足，已停止投递。请保留原记录并核查存储。" });
          throw Error("lock capacity exhausted");
        }
        const previous = selected.map(m => this.sent.get(this.key(context,m.messageId)));
        this.sent.set(intent,"pending");
        if (!this.sent.has(`${intent}/creating`)) this.pin(intent,route?.target.sessionId ? "resuming" : "creating",true);
        for (const m of selected) this.sent.set(this.key(context,m.messageId),intent);
        await this.host.persist?.();
        check(Math.min(context.leaseExpiresAt,context.policyExpiresAt) > this.host.now());
        check(live() && this.sent.get(intent) === "pending" && !this.sent.has("failed"));
        if (!original) check(previous.every(prior => !prior || this.canReuse(context,prior)));
        sent = true;
      }
      const result = await this.host.request(context, method, args);
      check(live());
      return result;
    };
    const finish = (next: DispatchState) => { if (live()) this.set(next); };
    try {
      if (original && action === "resolve") {
        const detail = parseBotTaskGetResponse(await rpc("bot/task/get", { taskId: original.taskId }));
        check(detail && canReconfirm(detail.task) && detail.task.taskId === original.taskId && detail.task.revision === original.revision
          && detail.task.bindingRevision === original.bindingRevision && coordinate(detail.task.target) === coordinate(original.target)
          && detail.task.contextId === original.contextId && detail.task.contextDigest === original.contextDigest
          && detail.task.latestCommand?.commandId === original.latestCommand?.commandId && detail.task.latestCommand?.requestId === original.latestCommand?.requestId
          && detail.task.originThreadId === context.threadId && detail.task.spaceId === context.managedSkillSpaceId);
        selected = (await readAll(rpc, context, { contextId: original.contextId, revision: original.contextRevision, digest: original.contextDigest }, original.taskId)).items;
      }
      check(selected.length);
      if (!original) {
        const current = this.candidates(context);
        check(selected.every(m => current.some(c => c.messageId === m.messageId && c.text === m.text)));
      }
      if (action === "resolve") {
        check(!preview);
        const routes = (await resolve(rpc, selected, original)).map(r => {
          const key = coordinate(r.target);
          if (!this.numbers.has(key)) this.numbers.set(key, this.numbers.size + 1);
          return { ...r, ordinal: this.numbers.get(key)! };
        }).sort((a, b) => a.ordinal - b.ordinal);
        return finish({ busy: false, sources: state.sources, selected, routes, ...(original ? { original } : {}),
          notice: routes.length ? "请选择匹配的项目和版本" : "没有就绪目标，请核对版本、授权和主机状态" });
      }
      check(route && (action === "deny" || !routeBlock(route, this.host.now())));
      if (action === "build" || action === "revise") {
        check(!preview);
        const messageIds = ids(selected);
        let raw;
        if (action === "build") {
          check(state.routes.some(r => r === route));
          raw = await rpc("bot/task/context/build", { routeId: route.routeId, messageIds });
        } else {
          check(evidence && !original);
          raw = await rpc("bot/task/context/revise", { contextId: evidence.contextId, expectedRevision: evidence.revision, messageIds });
        }
        object(raw, "contextId digest revision missing");
        check(id(raw.contextId) && digest(raw.digest) && Array.isArray(raw.missing) && !raw.missing.length
          && raw.revision === (action === "build" ? 1 : evidence!.revision + 1));
        const next = await readAll(rpc, context, { contextId: raw.contextId, digest: raw.digest, revision: raw.revision });
        check(next.items.length === selected.length && next.items.every((m, i) => m.messageId === selected[i]!.messageId
          && m.text === selected[i]!.text && (original ? same(m, selected[i]) : m.source === "human")));
        const refs = next.items.map(({ text, ...rest }) => ({ ...rest, textDigest: this.host.sha256(new TextEncoder().encode(text)) }));
        check(next.digest === this.hash({ scope: this.scope(context), refs }) && (!original || next.digest === original.contextDigest));
        return finish({ ...state, route, evidence: next, notice: "" });
      }
      check(evidence && same(ids(evidence.items), ids(selected)) && !evidence.deniedActions.includes("inspect"));
      if (action === "prepare") {
        check(!preview);
        const raw = await rpc("bot/task/prepare", { routeId: route.routeId, contextId: evidence.contextId, actions: ["inspect"] });
        object(raw, "taskId previewId target actions contextId contextDigest expiresAt bindingRevision revision state digest deniedActions");
        actions(raw.actions); actions(raw.deniedActions);
        check(id(raw.taskId) && (!original || original.taskId === raw.taskId) && id(raw.previewId) && digest(raw.digest)
          && raw.state === "confirming" && same(raw.target, route.target) && raw.expiresAt === route.expiresAt
          && raw.contextId === evidence.contextId && raw.contextDigest === evidence.digest && same(raw.actions, ["inspect"])
          && !raw.deniedActions.includes("inspect")
          && raw.bindingRevision === (original?.bindingRevision ?? 1) && raw.revision === (original?.revision ?? 0) + 1);
        const { digest: expected, state: _state, deniedActions, ...fields } = raw;
        check(same(evidence.deniedActions, deniedActions) && this.hash([this.scope(context), fields, deniedActions]) === expected);
        return finish({ ...state, preview: { taskId: raw.taskId, previewId: raw.previewId, digest: raw.digest, actions: raw.actions, revision: raw.revision } });
      }
      check(preview);
      const { taskId, revision: rev } = preview;
      if (action === "allow" || action === "deny") {
        check(!state.authorized);
        const raw = await rpc("bot/task/confirm", { taskId, previewId: preview.previewId, digest: preview.digest, decision: action });
        object(raw, "taskId state revision grantId");
        check(raw.taskId === taskId && raw.revision === rev + 1);
        if (action === "deny") {
          check(raw.state === "denied" && raw.grantId === undefined);
          finish({ busy: false, sources: [], selected: [], routes: [], notice: "已拒绝，未投递" });
          this.host.refresh();
          return;
        }
        check(raw.state === "authorized" && id(raw.grantId));
        return finish({ ...state, authorized: true });
      }
      check(action === "send" && state.authorized);
      const detail = parseBotTaskGetResponse(await rpc("bot/task/get", { taskId }));
      check(detail && !detail.pendingHints.some(h => h.state === "open" || h.state === "continued"));
      const current = detail.task;
      check(current && current.taskId === taskId && current.revision === rev + 1 && current.recordState === "authorized"
        && current.canExecute && !current.needsVerification && current.originThreadId === context.threadId && current.spaceId === context.managedSkillSpaceId
        && current.bindingRevision === (original?.bindingRevision ?? 1) && current.contextRevision === evidence.revision
        && same(current.deniedActions, evidence.deniedActions) && current.contextDigest === evidence.digest && current.contextId === evidence.contextId && current.expiresAt === route.expiresAt
        && same(current.actions, preview.actions) && coordinate(current.target) === coordinate(route.target));
      const fresh = await resolve(rpc, selected, current);
      check(fresh.length === 1 && !routeBlock(fresh[0]!, this.host.now()) && same(fresh[0]!.target, route.target));
      if (!original) {
        const latest = this.candidates(context);
        check(selected.every(m => latest.some(c => c.messageId === m.messageId && c.text === m.text)));
      }
      const receipt = parseBotTaskStatusReceipt(await rpc("bot/task/send", { taskId }));
      check(receipt && (!route.target.sessionId || receipt.sessionId === route.target.sessionId));
      if (!route.target.sessionId) {
        const intent = this.intent(context,taskId);
        if (receipt.phase === "unknown" && !receipt.bindRefusal) {
          // send returns either command. Keep the identity without guessing the kind.
          this.pin(intent,"untypedRequest",receipt.requestId);
        } else if (receipt.phase === "unknown" || receipt.phase === "bound") {
          this.observe(intent,receipt.requestId,undefined,receipt.bindRefusal,receipt.sessionId,true);
        } else {
          // After binding, send can return the subsequent message's own request.
          this.pin(intent,"messageRequest",receipt.requestId);
          this.pin(intent,"proof",["bound"]);
          this.pin(intent,"session",receipt.sessionId);
        }
        await this.host.persist?.();
        check(live());
      }
      finish({ busy: false, sources: [], selected: [], routes: [], notice: "请在任务详情核对原命令回执" });
      this.host.refresh(taskId);
    } catch (error) {
      if (!live()) {
        if (this.state === pending) this.cancel();
        return;
      }
      if (error instanceof BotError && error.code === "permission/denied") {
        this.reset();
        this.host.denied(error);
        return;
      }
      finish({ busy: false, sources: [], selected: [], routes: [], notice: sent ? "投递结果未知，只核对原命令，请勿重发" : "目标、原文或授权无法核实，已停止。请刷新任务中心" });
      if (sent) this.host.refresh(preview?.taskId);
    }
  }
}
