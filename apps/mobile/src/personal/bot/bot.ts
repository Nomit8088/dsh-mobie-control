import {
  BOT_THREAD_MAX_PER_BOT, isBotChatModelId, isPersonalResourceId, parseBotModelOptions, parseBotServerFrame,
  parseBotThreadCreateResponse, parseBotThreadListResponse, platformExact, platformInteger,
  type BotModelOptions, type BotThreadSummary, type BotTurnDeltaFrame, type BotTurnTerminalFrame,
  type BotTurnUsage, type PersonalContext,
} from "@dsh-mobile/protocol";
import type { PersonalClient } from "../access.ts";
import { personalWorkQuestion } from "../../chat/work-source.ts";
import { createPersonalAlerts } from "../alerts.ts";
import { blocksWrite, BotJournal, pending, type BotRecord, type BotWrite } from "./journal.ts";
export { pendingBotCount, pending as pendingBotOperation } from "./journal.ts";

type BotContext = Extract<PersonalContext, { kind: "bot" }>;
type Event = BotTurnDeltaFrame | BotTurnTerminalFrame;
interface Message { role: "user" | "assistant"; text: string; createdAt: number; messageId: string; turnId: string }
interface History { threadId: string; items: Message[]; nextCursor: string | null; hasMore: boolean }
interface Stream { turnId: string; requestId: string; seq: number; text: string; at: number }
interface EarlyFrames { requestId: string; turnId?: string; after: number; frames: Event[]; size: number; overflow: boolean }
const maxStreamLength = 1_048_576;
// The node can replay 256 deltas before the subscription receipt, followed by a live terminal.
const maxEarlyFrames = 256 + 1;
interface State {
  threads: readonly BotThreadSummary[]; threadId: string | null; messages: Message[]; cursor: string | null;
  stream: Stream | null; operations: BotRecord[]; models: BotModelOptions | null; usage?: BotTurnUsage;
  issue: string; loading: boolean; subscriptionKey?: number;
}
const empty = (): State => ({ threads: [], threadId: null, messages: [], cursor: null, stream: null, operations: [],
  models: null, issue: "", loading: false });
const bad = () => new Error("protocol/bad-frame");
const denied = () => new Error("permission/denied");
const id = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(v);
const gap = "回复片段不完整，请核对原回合和历史记录。";
const terminalFields = new Set(["t", "turnId", "threadId", "requestId", "seq", "status", "finishedAt", "text", "assistantMessageId", "usage"]);
const unavailable = "模型已变更或不可用，请在话题与设置中刷新模型。没有选模权限时，请到 Bot 节点核对并重新连接。";
const rejection = new Map([
  ["quota/exceeded", "Bot 额度不足，请在节点核对限额。"],
  ["rate/limited", "Bot 正在处理其他请求，请先核对原操作。"],
  ["turn/model-not-allowed", unavailable],
]);

function history(value: unknown, threadId: string, cursor?: string): History {
  const page = value as History;
  if (!platformExact(page, { threadId: v => v === threadId, hasMore: v => typeof v === "boolean",
    nextCursor: v => v === null || typeof v === "string" && v.length > 0 && v.length <= 256 && v !== cursor,
    items: v => Array.isArray(v) && v.length <= 40 && v.every(row => platformExact(row, {
      role: r => r === "assistant" || r === "user", text: t => typeof t === "string", createdAt: platformInteger,
      messageId: isPersonalResourceId, turnId: id,
    })) }) || page.hasMore !== (page.nextCursor !== null) || (page.hasMore && !page.items.length)
    || new Set(page.items.map(m => m.messageId)).size !== page.items.length) throw bad();
  return page;
}

export class PersonalBot {
  readonly client: PersonalClient;
  readonly context: BotContext;
  readonly alerts: ReturnType<typeof createPersonalAlerts>;
  private readonly journal: BotJournal;
  private readonly current: () => boolean;
  private readonly listeners = new Set<() => void>();
  private state = empty();
  private generation = 0;
  private historyRun = 0;
  private disposed = false;
  private writing = false;
  private refreshing = false;
  private reconnectForModel = false;
  private checking = 0;
  private deferredRecovery: boolean | string = false;
  private gapWatch?: { turnId: string; requestId: string; lastSeq: number };
  private buffer?: EarlyFrames;

  constructor(client: PersonalClient) {
    if (client.context.kind !== "bot" || client.binding.kind !== "bot" || client.context.targetId !== client.binding.targetId) throw denied();
    this.client = client;
    this.context = client.context;
    const { binding, connectionId } = client;
    const { keyRef, bindingId, grantRev, targetId } = binding;
    const { botId, ownerRef, policyRev, definitionRev } = this.context;
    this.current = () => client.connectionId === connectionId && client.binding === binding && binding.keyRef === keyRef
      && binding.bindingId === bindingId && binding.grantRev === grantRev && binding.targetId === targetId
      && client.context === this.context && this.context.botId === botId && this.context.ownerRef === ownerRef
      && this.context.policyRev === policyRev && this.context.definitionRev === definitionRev && this.context.targetId === targetId;
    this.alerts = createPersonalAlerts(client);
    this.journal = new BotJournal(client, () => this.check());
  }

  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  pendingCount() { return this.state.operations.filter(pending).length; }

  private check(run = this.generation) {
    if (this.disposed || run !== this.generation || !this.current() ||
      (this.context.validUntil !== undefined && Date.now() >= this.context.validUntil)) throw denied();
    this.client.check();
  }

  private publish(update: Partial<State>, run = this.generation) {
    this.check(run);
    this.state = { ...this.state, ...update };
    this.listeners.forEach(fn => fn());
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.buffer = undefined;
    this.gapWatch = undefined;
    this.alerts.dispose();
    this.state = empty();
    this.listeners.forEach(fn => fn());
    this.listeners.clear();
  }

  private async threads() {
    const data = parseBotThreadListResponse(await this.client.read("bot/thread/list", { limit: BOT_THREAD_MAX_PER_BOT }));
    if (!data || new Set(data.threads.map(t => t.threadId)).size !== data.threads.length ||
      data.threads.some(t => !isPersonalResourceId(t.threadId))) throw bad();
    return data.threads.filter(t => !t.archived);
  }

  private get offersModels() { return this.context.features.modelOptions && this.client.supports("bot/model/options"); }
  private modelIssue(models: BotModelOptions | null) {
    return this.reconnectForModel || this.offersModels && !models?.selectedModel ? unavailable : "";
  }
  private async models() {
    if (!this.offersModels) return null;
    try { return parseBotModelOptions(await this.client.read("bot/model/options", {})); }
    catch { return null; } // Model availability cannot hide already authorized history.
  }

  async refreshSettings() {
    this.check();
    if (this.writing || this.refreshing || this.state.loading || this.checking === this.generation) throw denied();
    const run = this.generation;
    this.refreshing = true;
    try {
      const [threads, models] = await Promise.all([this.threads(), this.models()]);
      this.check(run);
      if (!threads.some(t => t.threadId === this.state.threadId)) throw denied();
      this.publish({ threads, models, issue: this.modelIssue(models) || (this.state.issue === gap ? gap : "") }, run);
    } finally {
      this.refreshing = false;
      if (!this.disposed) this.publish({});
    }
  }

  async load(preferred?: string) {
    this.check();
    if (!this.client.supports("bot/thread/list") || !this.client.supports("bot/history")) throw new Error("protocol/incompatible");
    const run = ++this.generation;
    const [threads, models, operations] = await Promise.all([this.threads(), this.models(), this.journal.list()]);
    this.check(run);
    const threadId = preferred ?? this.context.activeThreadId;
    if (!threads.some(t => t.threadId === threadId)) throw denied();
    this.publish({ threads, models, operations });
    await this.open(threadId);
  }

  async open(threadId: string) {
    this.check();
    if (!this.state.threads.some(t => t.threadId === threadId)) throw denied();
    this.alerts.clear();
    this.buffer = undefined;
    this.gapWatch = undefined;
    this.deferredRecovery = false;
    const run = ++this.generation;
    this.publish({ threadId, subscriptionKey: run, messages: [], stream: null, cursor: null, usage: undefined, loading: true,
      issue: this.modelIssue(this.state.models) });
    try {
      await this.page(run);
      this.publish({ operations: await this.journal.list() }, run);
      if (this.pendingCount()) await this.recover();
    } finally {
      if (run === this.generation) this.publish({ loading: false }, run);
    }
  }

  older() {
    if (!this.state.cursor) return Promise.resolve();
    return this.page(this.generation, this.state.cursor);
  }

  private async page(run: number, cursor?: string) {
    this.check(run);
    const threadId = this.state.threadId;
    if (!threadId) throw denied();
    const serial = ++this.historyRun;
    const recent = this.context.features.recentHistory;
    const data = history(await this.client.read("bot/history", { threadId, limit: 40,
      ...(recent && { order: "recent" as const }), ...(cursor && { cursor }) }), threadId, cursor);
    this.check(run);
    if (serial !== this.historyRun) return;
    const existing = cursor ? this.state.messages : [];
    const seen = new Set(existing.map(m => m.messageId));
    const added = data.items.filter(m => !seen.has(m.messageId));
    this.publish({ messages: recent ? [...added, ...existing] : [...existing, ...added], cursor: data.nextCursor }, run);
  }

  canWrite(method: BotWrite["method"]) {
    const { features } = this.context;
    if (this.disposed || !this.current() || this.writing || this.refreshing || this.checking === this.generation || this.state.loading || !this.state.threadId
      || !features.threadsSummary || !features.turnStatus
      || !this.client.supports("bot/thread/list") || !this.client.supports("bot/turn/status")
      || !this.client.supports("personal/operation/get") || !this.client.supports(method)) return false;
    const resource = method === "bot/turn/send" ? this.state.threadId : this.context.botId;
    if (this.state.operations.some(row => blocksWrite(row, method, resource))) return false;
    if (method === "bot/model/set") return this.offersModels && !!this.state.models;
    if (method === "bot/turn/send") return !this.modelIssue(this.state.models);
    return true;
  }

  send(text: string, onReserved?: (id: string) => void) {
    if (personalWorkQuestion(text, true)) return Promise.reject(new Error('work/independent'));
    return this.write("bot/turn/send", { threadId: this.state.threadId, text }, onReserved);
  }
  createThread(title: string, onReserved?: (id: string) => void) {
    return this.write("bot/thread/create", { title: title.trim() }, onReserved);
  }
  setModel(model: string) { return this.write("bot/model/set", { model }); }

  private async write(method: BotWrite["method"], args: { text?: string; threadId?: string | null; title?: string; model?: string },
    onReserved?: (id: string) => void) {
    this.check();
    const run = this.generation;
    const threadId = this.state.threadId;
    if (!threadId || !this.canWrite(method)) throw denied();
    this.writing = true;
    try {
      if (method === "bot/model/set") {
        if (!args.model || !this.state.models?.modelCatalog.includes(args.model)) throw denied();
        const models = await this.models();
        this.publish({ models }, run);
        if (!models?.modelCatalog.includes(args.model)) throw denied();
      } else if (method === "bot/turn/send" && this.offersModels) {
        const selected = this.state.models?.selectedModel;
        const models = await this.models();
        const changed = !selected || models?.selectedModel !== selected;
        // A changed selection must be reviewed in settings before another tap can send.
        this.publish({ models: changed && models?.selectedModel ? null : models, issue: changed ? unavailable : "" }, run);
        if (changed) throw new Error("turn/model-not-allowed");
      }
      const { req, record } = await this.journal.reserve(method, method === "bot/turn/send" ? threadId : this.context.botId, args)
        .catch(async error => {
          if (run === this.generation && error instanceof Error && error.message === "operation/conflict") {
            this.publish({ operations: await this.journal.list() }, run);
          }
          throw error;
        });
      if (run === this.generation) {
        this.publish({ operations: [...this.state.operations, record], issue: "", usage: undefined }, run);
        if (req && run === this.generation) onReserved?.(record.operationId);
      }
      if (!req) return record;
      // A synchronous subscriber may reopen the same topic before dispatch.
      if (run !== this.generation) return await this.journal.settle(record, "not_dispatched");
      this.check(run);
      if (method === "bot/turn/send") this.buffer = { requestId: record.operationId, after: 0, frames: [], size: 0, overflow: false };
      let value: unknown;
      try { value = await this.client.dispatch(req); }
      catch (error) {
        this.check(run);
        const issue = error instanceof Error && rejection.get(error.message);
        if (!issue) return record;
        if (issue === unavailable && !this.offersModels) this.reconnectForModel = true;
        this.publish({ issue, ...(issue === unavailable && { models: null }) }, run);
        const checked = await this.journal.query(record);
        this.replace(checked, run);
        return checked;
      }
      this.check(run);
      if (method === "bot/turn/send") {
        if (!platformExact(value, { requestId: x => x === record.operationId, threadId: x => x === threadId,
          status: x => x === "started", turnId: id,
          model: v => isBotChatModelId(v) && (!this.offersModels || v === this.state.models?.selectedModel) })) return record;
        const { turnId } = value as { turnId: string };
        if (this.buffer) this.buffer.turnId = turnId;
        const running = await this.settle(record, "running", run, turnId);
        this.historyRun++;
        this.publish({ messages: [...this.state.messages, { role: "user", text: args.text!, createdAt: record.createdAt,
          messageId: `local:${record.operationId}`, turnId }], stream: { turnId, requestId: record.operationId, seq: 0, text: "", at: Date.now() } }, run);
        if (!this.flush(run)) return await this.checkGap(running, run, 0);
        return running;
      }
      if (method === "bot/thread/create") {
        const created = parseBotThreadCreateResponse(value)?.thread;
        if (!created || created.isMain || created.archived || !isPersonalResourceId(created.threadId)
          || this.state.threads.some(t => t.threadId === created.threadId)) return record;
        const row = await this.settle(record, "completed", run, created.threadId);
        this.publish({ threads: [created, ...this.state.threads] }, run);
        await this.open(created.threadId);
        return row;
      }
      if (!platformExact(value, { model: m => m === args.model })) return record;
      const row = await this.settle(record, "completed", run);
      this.publish({ models: { ...this.state.models!, selectedModel: args.model! } }, run);
      return row;
    } finally {
      this.writing = false;
      if (run === this.generation) this.buffer = undefined;
      if (!this.disposed) {
        this.publish({});
        this.drainRecovery();
      }
    }
  }

  private async settle(row: BotRecord, status: BotRecord["status"], run: number, resultId?: string) {
    const saved = await this.journal.settle(row, status, resultId);
    this.replace(saved, run);
    return saved;
  }

  private replace(saved: BotRecord, run: number) {
    this.publish({ operations: this.state.operations.map(row => row.operationId === saved.operationId ? saved : row) }, run);
  }

  private drainRecovery() {
    if (!this.deferredRecovery || this.writing || this.checking === this.generation || this.disposed) return;
    const only = this.deferredRecovery;
    this.deferredRecovery = false;
    void this.recover(only === true ? undefined : only).catch(() => {});
  }

  async recover(only?: string) {
    this.check();
    const run = this.generation;
    if (this.checking === run || !this.context.features.turnStatus || !this.client.supports("bot/turn/status")) return;
    if (this.writing) { this.deferredRecovery = true; return; }
    this.checking = run;
    try {
      for (const row of this.state.operations.filter(pending)) {
        if (only && row.operationId !== only) continue;
        const turn = row.method === "bot/turn/send";
        if (turn && !this.state.threads.some(t => t.threadId === row.resourceId)) continue;
        const saved = await this.journal.query(row);
        this.replace(saved, run);
        if (!pending(saved)) {
          if (turn && saved.resourceId === this.state.threadId) {
            this.gapWatch = undefined;
            this.publish({ stream: null, issue: this.modelIssue(this.state.models) }, run);
            await this.page(run);
          } else if (saved.method === "bot/thread/create") this.publish({ threads: await this.threads() }, run);
          else if (saved.method === "bot/model/set") this.publish({ models: await this.models() }, run);
        } else if (turn && saved.resourceId === this.state.threadId) {
          if (saved.status === "running" && saved.resultId && this.client.supports("bot/turn/subscribe")) {
            await this.resume(saved, saved.resultId, run);
          } else if (this.state.issue === gap || saved.status === "unknown" && this.state.stream) {
            this.publish({ stream: null, issue: gap }, run);
            await this.page(run);
          }
        }
      }
    } finally {
      if (this.checking === run) {
        this.checking = 0;
        if (this.generation === run) this.publish({});
        this.drainRecovery();
      }
    }
  }

  // Check once inside the existing write/recovery. Re-entering recover() here would skip the lookup.
  private async checkGap(row: BotRecord, run: number, watchAfter?: number) {
    this.check(run);
    this.buffer = undefined;
    this.gapWatch = row.resultId && watchAfter !== undefined
      ? { turnId: row.resultId, requestId: row.operationId, lastSeq: watchAfter } : undefined;
    this.publish({ stream: null, issue: gap }, run);
    const checked = await this.journal.query(row);
    this.replace(checked, run);
    if (!pending(checked)) {
      this.gapWatch = undefined;
      this.publish({ issue: this.modelIssue(this.state.models) }, run);
    }
    await this.page(run);
    return checked;
  }

  private async resume(row: BotRecord, turnId: string, run: number) {
    const current = this.state.stream;
    const stream = current?.turnId === turnId ? current : { turnId, requestId: row.operationId, seq: 0, text: "", at: Date.now() };
    this.buffer = { requestId: row.operationId, turnId, after: stream.seq, frames: [], size: stream.text.length, overflow: false };
    try {
      const reply = await this.client.read("bot/turn/subscribe", { threadId: row.resourceId, turnId, afterSeq: stream.seq });
      this.check(run);
      const valid = platformExact(reply, { subscribed: v => v === true, turnId: v => v === turnId, active: v => typeof v === "boolean",
        lastSeq: platformInteger, gap: v => typeof v === "boolean", replayed: platformInteger });
      const result = reply as { gap: boolean; active: boolean; lastSeq: number; replayed: number };
      if (!valid || result.gap || result.lastSeq - stream.seq !== result.replayed || !result.active) {
        const watch = valid && result.active && result.gap && result.replayed === 0;
        await this.checkGap(row, run, watch ? result.lastSeq : undefined);
        return;
      }
      this.gapWatch = undefined;
      this.publish({ stream, issue: "" }, run);
      if (!this.flush(run)) await this.checkGap(row, run, result.lastSeq);
    } finally { if (this.generation === run) this.buffer = undefined; }
  }

  private flush(run: number) {
    this.check(run);
    const buffer = this.buffer;
    this.buffer = undefined;
    if (!buffer || buffer.overflow) return false;
    // Validate the complete queued prefix before displaying any part of it.
    let seq = buffer.after;
    for (const frame of buffer.frames) {
      if (frame.turnId !== buffer.turnId || frame.seq <= seq) continue;
      if (frame.seq !== seq + 1) return false;
      seq = frame.seq;
      if (frame.t === "bot/turn/terminal") break;
    }
    for (const frame of buffer.frames) {
      this.check(run);
      this.apply(frame);
    }
    return true;
  }

  receive(value: unknown) {
    if (this.disposed) return;
    this.check();
    const frame = parseBotServerFrame(JSON.stringify(value), this.context.limits.maxFrameBytes);
    if (frame.t !== "bot/turn/delta" && frame.t !== "bot/turn/terminal") throw bad();
    if (frame.t === "bot/turn/delta" && frame.kind !== "text") throw bad();
    if (frame.t === "bot/turn/terminal" && (Object.keys(frame).some(key => !terminalFields.has(key))
      || (frame.status === "completed" ? frame.text === undefined || !frame.assistantMessageId
        : frame.text !== undefined || frame.assistantMessageId !== undefined))) throw bad();
    if (frame.threadId !== this.state.threadId) return;
    const buffer = this.buffer;
    if (buffer) {
      if (buffer.overflow || frame.seq <= buffer.after || (buffer.turnId && frame.turnId !== buffer.turnId)
        || (frame.t === "bot/turn/terminal" && frame.requestId !== buffer.requestId)) return;
      buffer.size += frame.t === "bot/turn/delta" ? frame.delta.length : (frame.text?.length ?? 0);
      if (buffer.frames.length >= maxEarlyFrames || buffer.size > maxStreamLength) {
        buffer.frames.length = 0;
        buffer.overflow = true;
        return;
      }
      buffer.frames.push(frame);
    } else this.apply(frame);
  }

  private apply(frame: Event) {
    const stream = this.state.stream;
    // The node can still deliver a terminal after its replay window overflowed.
    // It is a wake-up only. Never display or settle from an incomplete stream.
    const watch = this.gapWatch;
    if (!stream && watch && frame.t === "bot/turn/terminal" && frame.turnId === watch.turnId
      && frame.requestId === watch.requestId && frame.threadId === this.state.threadId && frame.seq > watch.lastSeq) {
      this.gapWatch = undefined;
      if (!this.deferredRecovery) this.deferredRecovery = watch.requestId;
      this.drainRecovery();
      return;
    }
    if (!stream || frame.turnId !== stream.turnId || frame.threadId !== this.state.threadId || frame.seq <= stream.seq
      || (frame.t === "bot/turn/terminal" && frame.requestId !== stream.requestId)) return;
    const run = this.generation;
    if (frame.seq !== stream.seq + 1) {
      if (!this.deferredRecovery) this.deferredRecovery = stream.requestId;
      this.publish({ stream: null, issue: gap }, run);
      this.drainRecovery();
      return;
    }
    if (frame.t === "bot/turn/delta") {
      const text = stream.text + frame.delta;
      if (text.length > maxStreamLength) throw bad();
      this.publish({ stream: { ...stream, seq: frame.seq, text } });
      return;
    }
    const row = this.state.operations.find(r => r.operationId === frame.requestId && r.resultId === frame.turnId && r.resourceId === frame.threadId);
    if (!row || !pending(row)) return;
    const messages = this.state.messages;
    const reply: Message | null = frame.status === "completed" && frame.assistantMessageId && frame.text !== undefined
      ? { messageId: frame.assistantMessageId, turnId: frame.turnId, text: frame.text, createdAt: frame.finishedAt, role: "assistant" } : null;
    this.historyRun++;
    this.publish({ stream: null, usage: frame.usage, messages: reply && !messages.some(m => m.messageId === reply.messageId) ? [...messages, reply] : messages });
    this.alerts.receive({ t: frame.t, threadId: frame.threadId, turnId: frame.turnId, requestId: frame.requestId });
    void this.settle(row, frame.status, run, frame.turnId).then(() => {
      // A resumed turn can finish before its user message first appears in durable history.
      if (reply && !messages.some(m => m.turnId === frame.turnId && m.role === "user")) return this.page(run);
    }).catch(() => {
      try { this.publish({ issue: gap }, run); } catch { /* The connection may have ended during persistence. */ }
    });
  }
}
