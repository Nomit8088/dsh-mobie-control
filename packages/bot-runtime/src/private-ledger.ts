import { createHmac, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_PRIVATE_DEFAULT_LIMIT, BOT_PRIVATE_MAX_STEPS, BOT_PRIVATE_PAGE_BYTES, BotError, botComputerStepLabel, isBotInternalTool, parseBotPrivateResult,
  type BotPrivateCard, type BotPrivateDecideArgs, type BotPrivateDecision, type BotPrivateExecution, type BotPrivateReviseArgs,
  type BotPrivateLookupArgs, type BotPrivateLookupResult, type BotPrivateOperation, type BotPrivateRecordsArgs,
  type BotPrivateRecordsResult, type BotPrivateRetryReadArgs, type BotPrivateSource, type BotPrivateStep,
  type BotAuthEpoch, type BotDeliverableSummary, type BotPrivateTopic, type BotTurnSpaceRoute, type BotTurnTerminalStatus, type BotTurnUsage,
} from "@dsh-mobile/protocol";
import { digestApproval } from "./pending-action.ts";
import type { Retirement } from "./engine/approval-retirement.ts";
import type { BotActorScope } from "./types.ts";
import { replyReadLabels, type ReplyRead } from "./reply-action-read.ts";

export interface PrivateVisibility {
  accountId: string; botId: string; nodeId: string; threadId: string; grantEpoch: number;
  space?: BotTurnSpaceRoute; toolName?: string; encrypted?: string;
  instanceId?: string; connectorRevision?: number; connectorBinding?: string;
}
export interface PrivateNotice {
  id: string; kind: "request" | "closed" | "card" | "operation"; accountId: string; botId: string;
  threadId: string; turnId: string; confirmId?: string; operationId?: string; revision: number; at: number; expiresAt?: number;
}
export interface ApprovalTransfer {
  retirement: Retirement; textDigest: string; settlement: { usage?: BotTurnUsage; estimatedTokens: number };
}
type Visible = (turnId: string, confirmId?: string) => boolean;
type StepState = BotPrivateStep["state"];
type Stored = { card: BotPrivateCard; toolName: string; instanceId?: string; connectorRevision?: number; succeededAt?: number;
  textDigest?: string; sealed?: string; receipt?: string; connectorBinding?: string; reconcileData?: string };
type Retry = { owner: PrivateVisibility; operationId: string; toolCallId: string; args: { query: string; maxResults?: number }; expiresAt: number };
const id = () => randomBytes(16).toString("base64url");
const validId = (s: string) => /^[A-Za-z0-9._:-]{1,128}$/.test(s);
export const sameTopic = (a: BotPrivateTopic, b: BotPrivateTopic) => a.threadId === b.threadId && a.spaceId === b.spaceId && a.contextId === b.contextId;
const owns = (s: BotActorScope, v: PrivateVisibility) => s.accountId === v.accountId && s.nodeId === v.nodeId && s.botId === v.botId
  && s.botGrantEpoch === v.grantEpoch && s.threadId === v.threadId;
// The same read-only scope for native operation receipts and their files. Never sweep or reconcile here.
const workOperations = `JOIN turn_intents t ON t.turn_id=o.turn_id AND t.bot_id=o.bot_id AND t.account_id=o.account_id AND t.thread_id=o.thread_id
  JOIN bot_grants g ON g.bot_id=o.bot_id AND g.account_id=o.account_id AND g.status='enabled'
  JOIN bot_threads h ON h.thread_id=o.thread_id AND h.account_id=o.account_id AND h.bot_id=o.bot_id
  WHERE o.bot_id=? AND o.account_id=? AND o.thread_id=? AND g.grant_epoch=? AND json_extract(o.owner,'$.nodeId')=?
  AND json_extract(o.owner,'$.accountId')=o.account_id AND json_extract(o.owner,'$.botId')=o.bot_id
  AND json_extract(o.owner,'$.threadId')=o.thread_id AND json_extract(o.owner,'$.grantEpoch')=g.grant_epoch
  AND json_extract(o.body,'$.operationId')=o.operation_id AND json_extract(o.body,'$.source.threadId')=o.thread_id
  AND json_extract(o.body,'$.source.turnId')=o.turn_id AND json_extract(o.body,'$.source.requestId')=t.request_id
  AND json_extract(o.owner,'$.space') IS NULL AND json_extract(o.body,'$.source.spaceId') IS NULL
  AND json_extract(o.body,'$.source.contextId') IS NULL
  AND NOT EXISTS (SELECT 1 FROM space_thread_scopes WHERE thread_id=o.thread_id)
  AND NOT EXISTS (SELECT 1 FROM coord_erasing WHERE botId=o.bot_id AND accountId=o.account_id AND threadId=o.thread_id)`;
const workScope = (s: BotActorScope) => [s.botId, s.accountId, s.threadId, s.botGrantEpoch, s.nodeId];
const approvedCard = `a.phase=-1 AND json_extract(a.body,'$.card.decision')='approved'
  AND json_extract(a.body,'$.card.confirmId')=a.confirm_id AND json_extract(a.body,'$.card.toolCallId')=a.tool_call_id
  AND json_extract(a.body,'$.card.turnId')=o.turn_id AND json_extract(a.body,'$.card.source.turnId')=o.turn_id
  AND json_extract(a.body,'$.card.source.requestId')=t.request_id AND json_extract(a.body,'$.card.source.threadId')=o.thread_id
  AND json_extract(a.body,'$.card.source.spaceId') IS NULL AND json_extract(a.body,'$.card.source.contextId') IS NULL`;
const workDelivery = `c.account_epoch=? AND c.node_epoch=? AND c.turn_id=o.turn_id
  AND c.tool_call_id=json_extract(step.value,'$.toolCallId') AND json_extract(c.file,'$.deliverableId')=c.deliverable_id
  AND (c.tool_name='bot_browser_screenshot' OR (c.tool_name='bot_browser_download' AND EXISTS (
    SELECT 1 FROM private_cards a JOIN confirmations k USING(confirm_id,turn_id,tool_call_id)
    WHERE a.turn_id=c.turn_id AND a.tool_call_id=c.tool_call_id AND ${approvedCard}
    AND k.bot_id=o.bot_id AND k.account_id=o.account_id AND k.node_id=json_extract(o.owner,'$.nodeId')
    AND k.status='approved' AND k.tool_name=c.tool_name AND k.args_digest=json_extract(a.body,'$.card.argsDigest')
    AND json_extract(a.body,'$.toolName')=c.tool_name AND json_extract(a.body,'$.card.mode')='live'
    AND json_extract(a.body,'$.card.execution')='succeeded')))`;
const retryKey = (operationId: string, call: string) => `${operationId}/${call}`;
function stepLabel(tool: string) {
  if (tool === "bot_work_read") return "工作查询";
  if (tool === "bot_service_read") return "服务查询";
  if (tool === "bot_reply_issue_check") return "核对查询条件";
  if (tool === "bot_web_search") return "搜索公开网页";
  if (tool === "bot_read_public_url") return "读取公开网页";
  if (tool === "bot_google_calendar_write") return "更新 Google 日历";
  if (tool === "bot_google_gmail_write") return "操作 Gmail";
  if (tool === "bot_google_drive_write") return "更新 Google Drive";
  if (tool === "bot_mail_write") return "操作 QQ 邮箱";
  if (tool === "bot_github_write") return "更新 GitHub";
  if (tool === "bot_feishu_write") return "更新飞书";
  if (tool === "bot_google_workspace") return "查询 Google 应用";
  if (tool.startsWith("bot_gitlab_")) return tool.endsWith("_write") ? "更新 GitLab" : "查询 GitLab";
  if (tool.startsWith("bot_schedule_")) return "处理定时任务";
  if (tool === "bot_dsh_read") return "查询电脑与工作区";
  if (tool === "bot_dsh_dispatch") return "准备电脑任务配置";
  if (tool === "bot_dsh_stop") return "提交会话停止请求";
  if (tool === "bot_dsh_personal") return "查询个人队列";
  if (tool.startsWith("bot_dsh_")) return "处理电脑任务";
  if (tool.startsWith("bot_computer_")) return botComputerStepLabel(tool);
  if (tool.startsWith("bot_obsidian_")) return "处理笔记";
  if (tool.startsWith("bot_memory_")) return "处理记忆";
  if (tool.startsWith("bot_history_")) return "查找历史消息";
  return "调用工具";
}

/** The same SQLite connection and write lock as turn_intents, confirmations and quota settlement. */
export class PrivateLedger {
  readonly #db: DatabaseSync;
  readonly #atomic: <T>(fn: () => T) => T;
  readonly #cursorKey = randomBytes(32);
  readonly #reads = new Map<string, Retry>();

  constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T) {
    this.#db = db;
    this.#atomic = atomic;
    db.exec(`
      CREATE TABLE IF NOT EXISTS private_operations(
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        operation_id TEXT NOT NULL UNIQUE, bot_id TEXT NOT NULL, account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL, created_at INTEGER NOT NULL, owner TEXT NOT NULL, body TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS private_topic ON private_operations(bot_id,account_id,thread_id,created_at);
      CREATE TABLE IF NOT EXISTS private_deliveries(
        turn_id TEXT NOT NULL REFERENCES private_operations(turn_id) ON DELETE CASCADE,
        tool_call_id TEXT NOT NULL, tool_name TEXT NOT NULL, deliverable_id TEXT NOT NULL UNIQUE,
        account_epoch INTEGER NOT NULL, node_epoch INTEGER NOT NULL, file TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY(turn_id,tool_call_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS private_cards(
        confirm_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES private_operations(turn_id) ON DELETE CASCADE,
        tool_call_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
        phase INTEGER NOT NULL DEFAULT -1, transfer TEXT, UNIQUE(turn_id,tool_call_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS private_pending ON private_cards(json_extract(body,'$.card.decision'),json_extract(body,'$.card.expiresAt'));
      CREATE TABLE IF NOT EXISTS private_decisions(
        bot_id TEXT NOT NULL, account_id TEXT NOT NULL, op TEXT NOT NULL, digest TEXT NOT NULL,
        confirm_id TEXT NOT NULL REFERENCES private_cards(confirm_id) ON DELETE CASCADE, PRIMARY KEY(bot_id,account_id,op)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS private_decision_card ON private_decisions(confirm_id);
      CREATE TABLE IF NOT EXISTS private_reconciliation(
        confirm_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, account_id TEXT NOT NULL, grant_epoch INTEGER NOT NULL,
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, args_digest TEXT NOT NULL, receipt TEXT,
        op TEXT NOT NULL, digest TEXT NOT NULL, UNIQUE(bot_id,account_id,op)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS private_notices(
        id TEXT PRIMARY KEY, slot TEXT NOT NULL UNIQUE, turn_id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS private_notices_turn ON private_notices(turn_id);
      CREATE TABLE IF NOT EXISTS private_topic_revision(bot_id TEXT NOT NULL, account_id TEXT NOT NULL, thread_id TEXT NOT NULL,
        revision INTEGER NOT NULL, PRIMARY KEY(bot_id,account_id,thread_id)) STRICT;
      CREATE TABLE IF NOT EXISTS private_synthetic_turns(
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        origin_ref TEXT, source_kind TEXT NOT NULL, label TEXT NOT NULL, revision INTEGER NOT NULL
      ) STRICT;
    `);
  }

  private notice(turnId: string, event: Pick<PrivateNotice, "kind" | "at" | "revision" | "operationId" | "confirmId" | "expiresAt">) {
    const owner = this.visibility(turnId);
    if (!owner) return;
    const slot = `${event.kind}/${event.confirmId ?? event.operationId}`;
    if (event.kind === "closed") this.#db.prepare("DELETE FROM private_notices WHERE slot=?").run(`request/${event.confirmId}`);
    const { botId, accountId, threadId } = owner;
    const item: PrivateNotice = { id: id(), botId, accountId, threadId, turnId, ...event };
    this.#db.prepare("INSERT OR REPLACE INTO private_notices VALUES(?,?,?,?,?)").run(item.id, slot, turnId, event.kind, JSON.stringify(item));
    this.#db.prepare(`INSERT INTO private_topic_revision VALUES(?,?,?,2) ON CONFLICT(bot_id,account_id,thread_id)
      DO UPDATE SET revision=revision+1`).run(botId, accountId, threadId);
  }
  outbox(skip: readonly string[] = []): PrivateNotice[] {
    return this.#db.prepare(`SELECT body FROM private_notices WHERE id NOT IN (SELECT value FROM json_each(?))
      ORDER BY CASE kind WHEN 'closed' THEN 0 WHEN 'request' THEN 2 ELSE 1 END,rowid LIMIT 128`)
      .all(JSON.stringify(skip)).map(row => JSON.parse(String(row.body)));
  }
  hasNotice(eventId: string) { return !!this.#db.prepare("SELECT 1 FROM private_notices WHERE id=?").get(eventId); }
  ack(eventId: string) { this.#db.prepare("DELETE FROM private_notices WHERE id=?").run(eventId); }
  visibility(turnId: string, confirmId?: string): PrivateVisibility | undefined {
    const row = this.#db.prepare("SELECT owner FROM private_operations WHERE turn_id=?").get(turnId);
    if (!row) return;
    const owner: PrivateVisibility = JSON.parse(String(row.owner));
    if (!confirmId) return owner;
    const record = this.stored(confirmId);
    if (!record || record.card.turnId !== turnId) return;
    return { ...owner, toolName: record.toolName, encrypted: record.sealed ?? record.receipt,
      instanceId: record.instanceId, connectorRevision: record.connectorRevision,
      connectorBinding: record.connectorBinding };
  }
  matchesAssistant(source: BotPrivateSource) {
    if (source.sourceKind !== "assistant") return false;
    const row = this.#db.prepare(`SELECT o.body FROM private_operations o JOIN turn_intents t USING(turn_id)
      JOIN thread_history_index h ON h.bot_id=t.bot_id AND h.account_id=t.account_id AND h.thread_id=t.thread_id
      WHERE t.turn_id=? AND t.status='completed' AND h.role='assistant' AND h.message_id=?
        AND h.space_id IS NULL AND h.context_id IS NULL`).get(source.turnId, source.sourceMessageId);
    return !!row && digestApproval(JSON.parse(String(row.body)).source) === digestApproval(source);
  }
  private operation(turnId: string): BotPrivateOperation | undefined {
    const row = this.#db.prepare("SELECT body FROM private_operations WHERE turn_id=?").get(turnId);
    return row && JSON.parse(String(row.body));
  }
  private save(op: BotPrivateOperation, at: number) {
    op.revision++;
    this.#db.prepare("UPDATE private_operations SET body=? WHERE turn_id=?").run(JSON.stringify(op), op.source.turnId);
    this.notice(op.source.turnId, { kind: "operation", at, revision: op.revision, operationId: op.operationId });
  }
  trustChanged(turnId: string, at: number) {
    const op = this.operation(turnId);
    if (op) this.save(op, at);
  }
  begin(scope: BotActorScope, turnId: string, requestId: string, at: number, space?: BotTurnSpaceRoute, originRef?: string, action?: ReplyRead) {
    const { nodeId, botId, accountId, threadId, botGrantEpoch: grantEpoch } = scope;
    const owner: PrivateVisibility = { nodeId, botId, accountId, threadId, grantEpoch, space };
    const operationId = action?.operationId ?? `op_${id()}`;
    const source: BotPrivateSource = { threadId, turnId, requestId, sourceKind: originRef ? "operation" : "user",
      sourceMessageId: originRef ? operationId : `user:${turnId}`, sourceRevision: 1,
      ...(space ? { spaceId: space.spaceId, contextId: space.contextId } : {}) };
    const op: BotPrivateOperation = { operationId, source, at, revision: 0, steps: [], total: 0, truncated: false,
      label: action ? `已选择 · ${replyReadLabels[action.kind]}` : originRef ? "重新查询" : "工具步骤", ...(originRef ? { originRef } : {}) };
    if (!parseBotPrivateResult("bot/private/records", { schemaVersion: 1, operations: [op], cards: [], tasks: [], snapshotRevision: 1, serverTime: at })) return;
    const result = this.#db.prepare(`INSERT INTO private_operations SELECT turn_id,?,bot_id,account_id,thread_id,?,?,? FROM turn_intents
      WHERE turn_id=? AND bot_id=? AND account_id=? AND thread_id=? AND request_id=? AND status IN ('intent','dispatched')`)
      .run(operationId, at, JSON.stringify(owner), JSON.stringify(op), turnId, botId, accountId, threadId, requestId);
    if (result.changes && (originRef || action || source.sourceKind !== "user")) {
      this.#db.prepare(`INSERT OR REPLACE INTO private_synthetic_turns(turn_id,origin_ref,source_kind,label,revision) VALUES(?,?,?,?,?)`)
        .run(turnId, originRef ?? null, source.sourceKind, op.label, op.revision);
    }
    return result.changes ? op : undefined;
  }
  operationMeta(turnId: string): { originRef?: string; sourceKind: string; label: string; revision: number } | undefined {
    const op = this.operation(turnId);
    if (op) return { ...(op.originRef ? { originRef: op.originRef } : {}), sourceKind: op.source.sourceKind, label: op.label, revision: op.revision };
    const row = this.#db.prepare(`SELECT origin_ref, source_kind, label, revision FROM private_synthetic_turns WHERE turn_id=?`).get(turnId) as
      | { origin_ref?: string | null; source_kind: string; label: string; revision: number } | undefined;
    if (!row) return undefined;
    return { ...(row.origin_ref ? { originRef: row.origin_ref } : {}), sourceKind: row.source_kind, label: row.label, revision: row.revision };
  }

  bindAssistant(turnId: string, messageId: string, now: number) {
    if (!validId(messageId)) return;
    this.#atomic(() => {
      const op = this.operation(turnId);
      if (!op || !op.total) return;
      op.source = { ...op.source, sourceKind: "assistant", sourceMessageId: messageId, sourceRevision: op.source.sourceRevision + 1 };
      this.save(op, now);
    });
  }
  step(turnId: string, call: string, tool: string, state: StepState, now: number, read?: { query: string; maxResults?: number }) {
    if (!validId(call) || isBotInternalTool(tool)) return;
    this.#atomic(() => {
      const op = this.operation(turnId);
      if (!op) return;
      const step = op.steps.find(s => s.toolCallId === call);
      if (!step) {
        op.steps.push({ toolCallId: call, order: ++op.total, label: stepLabel(tool), revision: 1, state });
        if (op.steps.length > BOT_PRIVATE_MAX_STEPS) {
          this.#reads.delete(retryKey(op.operationId, op.steps.shift()!.toolCallId));
          op.truncated = true;
        }
      } else {
        if (step.state === state || ["stopped", "failed", "succeeded"].includes(step.state)
          || state === "preparing" || (step.state === "unknown" && state !== "succeeded")) return;
        step.state = state;
        step.revision++;
      }
      const key = retryKey(op.operationId, call);
      if (read && tool === "bot_web_search" && !op.source.spaceId && !op.source.contextId) {
        if (this.#reads.size >= 256) this.#reads.delete(this.#reads.keys().next().value!);
        this.#reads.set(key, { owner: this.visibility(turnId)!, operationId: op.operationId, toolCallId: call, args: read, expiresAt: now + 300_000 });
      } else if (state === "succeeded") this.#reads.delete(key);
      this.save(op, now);
    });
  }
  retry(scope: BotActorScope, args: BotPrivateRetryReadArgs, now: number, consume: boolean) {
    const key = retryKey(args.operationId, args.toolCallId);
    const read = this.#reads.get(key);
    const row = this.#db.prepare("SELECT body FROM private_operations WHERE operation_id=?").get(args.operationId);
    const op: BotPrivateOperation | undefined = row && JSON.parse(String(row.body));
    const step = op?.steps.find(s => s.toolCallId === args.toolCallId);
    if (!op || !read || !step || !owns(scope, read.owner) || scope.threadId !== args.threadId || !sameTopic(op.source, args)
      || !scope.permissions.search || !["failed", "stopped"].includes(step.state) || read.expiresAt <= now
      || step.revision !== args.expectedRevision) throw new BotError("private/stale");
    if (consume) {
      this.#reads.delete(key);
      step.revision++;
      this.save(op, now);
    }
    return read.args;
  }
  private stored(confirmId: string): Stored | undefined {
    const row = this.#db.prepare("SELECT body FROM private_cards WHERE confirm_id=? AND phase=-1").get(confirmId);
    return row && JSON.parse(String(row.body));
  }
  card(scope: BotActorScope, confirmId: string) {
    const record = this.stored(confirmId);
    const owner = record && this.visibility(record.card.turnId);
    return owner && owns(scope, owner) && !this.erasing(scope, owner.threadId) ? record?.card : undefined;
  }
  private erasing(scope: BotActorScope, thread: string) {
    return this.#db.prepare('SELECT 1 FROM coord_erasing WHERE botId=? AND accountId=? AND threadId=?').get(scope.botId, scope.accountId, thread);
  }
  workReceipts(scope: BotActorScope, offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new BotError('protocol/args-invalid');
    if (!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='space_thread_scopes'").get()) return [];
    const rows = this.#db.prepare(`SELECT json_extract(a.body,'$.card') card, json_extract(a.body,'$.toolName') tool,
      o.body, a.created_at, json_extract(a.body,'$.succeededAt') succeededAt FROM private_cards a JOIN private_operations o USING(turn_id) ${workOperations}
      AND ${approvedCard} ORDER BY a.created_at DESC,a.confirm_id LIMIT 100 OFFSET ?`).all(...workScope(scope), offset);
    return rows.map(row => ({ card: JSON.parse(String(row.card)) as BotPrivateCard, toolName: String(row.tool),
      operation: JSON.parse(String(row.body)) as BotPrivateOperation, createdAt: Number(row.created_at),
      succeededAt: typeof row.succeededAt === 'number' ? row.succeededAt : undefined }));
  }
  recordDelivery(scope: BotActorScope, epoch: BotAuthEpoch, turnId: string, call: string, tool: string, file: BotDeliverableSummary, at: number) {
    const owner = this.visibility(turnId);
    if (!owner || !owns(scope, owner) || owner.space || epoch.botGrant !== scope.botGrantEpoch || !scope.permissions.browser
      || this.erasing(scope, scope.threadId) || !validId(call)) return;
    this.#db.prepare(`INSERT INTO private_deliveries SELECT turn_id,?,?,?,?,?,?,? FROM turn_intents
      WHERE turn_id=? AND bot_id=? AND account_id=? AND thread_id=? AND status='dispatched' AND created_at<=?
      ON CONFLICT(turn_id,tool_call_id) DO UPDATE SET file='null'`)
      .run(call, tool, file.deliverableId, epoch.account, epoch.node, JSON.stringify(file), at,
        turnId, scope.botId, scope.accountId, scope.threadId, file.createdAt);
  }
  hasDeliveryGaps(scope: BotActorScope, epoch: BotAuthEpoch) {
    // Older private steps kept only a generic label. They cannot prove absence of a delivery.
    return !!this.#db.prepare(`SELECT 1 FROM private_operations o ${workOperations}
      AND t.status='completed' AND (json_extract(o.body,'$.truncated') OR EXISTS (
        SELECT 1 FROM json_each(o.body,'$.steps') step WHERE json_extract(step.value,'$.label')=?
        AND json_extract(step.value,'$.state')='succeeded' AND NOT EXISTS (
          SELECT 1 FROM private_deliveries c WHERE ${workDelivery}))) LIMIT 1`)
      .get(...workScope(scope), stepLabel('bot_browser_download'), epoch.account, epoch.node);
  }
  workDeliveries(scope: BotActorScope, epoch: BotAuthEpoch, offset: number, id?: string) {
    const rows = this.#db.prepare(`SELECT c.*, t.request_id,t.created_at assigned,t.updated_at observed,
      json_extract(step.value,'$.order') seq FROM private_deliveries c
      JOIN private_operations o USING(turn_id) JOIN json_each(o.body,'$.steps') step
      ${workOperations} AND ${workDelivery} AND t.status='completed' AND json_extract(step.value,'$.state')='succeeded'
      AND (? IS NULL OR c.deliverable_id=?)
      ORDER BY c.created_at DESC,c.deliverable_id LIMIT 100 OFFSET ?`)
      .all(...workScope(scope), epoch.account, epoch.node, id ?? null, id ?? null, offset);
    return rows.map(r => ({ file: JSON.parse(String(r.file)) as BotDeliverableSummary, tool: String(r.tool_name),
      requestId: String(r.request_id), turnId: String(r.turn_id), call: String(r.tool_call_id),
      seq: Number(r.seq), assigned: Number(r.assigned), observed: Number(r.observed), at: Number(r.created_at) }));
  }
  material(scope: BotActorScope, confirmId: string) {
    if (!this.card(scope, confirmId)) throw new BotError("confirm/not-found");
    return this.stored(confirmId)!;
  }
  detached(turnId: string) {
    return !!this.#db.prepare(`SELECT 1 FROM private_cards WHERE turn_id=? AND phase=-1 AND json_extract(body,'$.card.mode')='detached'`).get(turnId);
  }
  pendingDetached() {
    return this.#db.prepare(`SELECT turn_id,confirm_id FROM private_cards WHERE phase=-1 AND json_extract(body,'$.card.decision')='pending'
      AND json_extract(body,'$.card.mode')='detached'`).all().map(r => ({ turnId: String(r.turn_id), confirmId: String(r.confirm_id) }));
  }
  private publish(record: Stored, at: number, opening = false, closing = false) {
    const { card } = record;
    const { turnId, confirmId, mode, decision, execution, expiresAt } = card;
    if (!opening) card.revision++;
    card.updatedAt = at;
    if (decision !== "pending" && execution !== "waiting") delete record.sealed;
    if (execution !== "running" && execution !== "unknown") delete record.receipt;
    this.#db.prepare("UPDATE private_cards SET body=? WHERE confirm_id=?").run(JSON.stringify(record), confirmId);
    const state = decision === "pending" ? "waiting" : execution === "not_executed" ? "stopped" : execution === "not_started" ? "preparing" : execution;
    this.step(turnId, card.toolCallId, record.toolName, state, at);
    const kind = mode === "detached" && opening ? "request" : mode === "detached" && closing ? "closed" : "card";
    this.notice(turnId, { kind, at, confirmId, revision: card.revision, expiresAt });
  }
  register(record: Stored, transfer?: ApprovalTransfer) {
    const { card } = record;
    const op = this.operation(card.turnId);
    if (!op || !sameTopic(op.source, card.source) || op.source.requestId !== card.source.requestId
      || !parseBotPrivateResult("bot/private/card", { schemaVersion: 1, card, complete: false, details: [] })) {
      if (transfer) throw new BotError("confirm/mismatch");
      return;
    }
    this.#atomic(() => {
      if (this.#db.prepare("SELECT 1 FROM private_reconciliation WHERE confirm_id=?").get(card.confirmId)) throw new BotError("private/conflict");
      if (transfer && (!record.sealed || !record.textDigest || card.mode !== "detached" || record.toolName !== "bot_gitlab_write"
        || this.#db.prepare("SELECT 1 FROM confirmations WHERE turn_id=? AND status='pending'").get(card.turnId))) throw new BotError("confirm/mismatch");
      this.#db.prepare("INSERT INTO private_cards VALUES(?,?,?,?,?,?,?)").run(card.confirmId, card.turnId, card.toolCallId,
        JSON.stringify(record), card.updatedAt, transfer ? 0 : -1, transfer ? JSON.stringify(transfer) : null);
      if (!transfer) this.publish(record, card.updatedAt, true);
    });
  }
  retiring() {
    return this.#db.prepare("SELECT phase,body,transfer FROM private_cards WHERE phase>=0").all().map(row => ({
      phase: Number(row.phase), record: JSON.parse(String(row.body)) as Stored, transfer: JSON.parse(String(row.transfer)) as ApprovalTransfer,
    }));
  }
  checkpoint(confirmId: string, phase: number) {
    const row = this.#db.prepare("UPDATE private_cards SET phase=? WHERE confirm_id=? AND phase=?").run(phase, confirmId, phase - 1);
    if (!row.changes) throw new BotError("confirm/mismatch");
  }
  activate(confirmId: string, now: number, settle: (transfer: ApprovalTransfer) => void) {
    this.#atomic(() => {
      const row = this.#db.prepare(`UPDATE private_cards SET phase=-1 WHERE confirm_id=? AND phase=6 AND turn_id IN
        (SELECT turn_id FROM turn_intents WHERE status='dispatched') RETURNING body,transfer`).get(confirmId);
      if (!row) throw new BotError("confirm/mismatch");
      const record: Stored = JSON.parse(String(row.body));
      const v = this.visibility(record.card.turnId)!;
      if (!this.#db.prepare("SELECT 1 FROM bot_grants WHERE account_id=? AND bot_id=? AND grant_epoch=? AND status='enabled'")
        .get(v.accountId, v.botId, v.grantEpoch)) throw new BotError("permission/denied");
      if (record.card.expiresAt <= now) throw new BotError("confirm/expired");
      this.#db.prepare("UPDATE private_cards SET transfer=NULL WHERE confirm_id=?").run(confirmId);
      this.publish(record, now, true);
      settle(JSON.parse(String(row.transfer)));
      if (!this.#db.prepare("SELECT 1 FROM turn_intents WHERE turn_id=? AND status='completed'").get(record.card.turnId)) throw new BotError("turn/failed");
    });
  }
  liveDecision(confirmId: string, decision: Exclude<BotPrivateDecision, "pending">, now: number, grantScope: "once" | "turn" = "once") {
    const stored = this.stored(confirmId);
    if (!stored || stored.card.mode !== "live" || stored.card.decision !== "pending") return;
    stored.card.decision = decision;
    if (decision === "approved") stored.card.grantScope = grantScope;
    stored.card.execution = decision === "approved" ? "waiting" : "not_executed";
    this.publish(stored, now);
  }
  editable(scope: BotActorScope, args: BotPrivateReviseArgs, now: number) {
    const record = this.material(scope, args.confirmId);
    const { card } = record;
    if (card.turnId !== args.turnId || card.toolCallId !== args.toolCallId || !sameTopic(card.source, args)
      || card.argsDigest !== args.argsDigest || card.revision !== args.expectedRevision || card.decision !== "pending"
      || card.allowTurnGrant || card.review || card.mode === "dispatch") throw new BotError("private/stale");
    if (card.expiresAt <= now) throw new BotError("confirm/expired");
    return record;
  }
  revise(scope: BotActorScope, args: BotPrivateReviseArgs, now: number, update: {
    argsDigest: string; sealed?: string; live?: { title: string; summary: string; argsPreview: Record<string, unknown>;
      target: string; impact: string; risk: string; connectorBinding?: string };
  }) {
    return this.#atomic(() => {
      const record = this.editable(scope, args, now);
      const { card } = record;
      if (update.argsDigest === card.argsDigest) throw new BotError("private/stale");
      if (card.mode === "live" && update.live) {
        const { title, summary, argsPreview, target, impact, risk, connectorBinding } = update.live;
        const row = this.#db.prepare(`UPDATE confirmations SET args_digest=?, title=?, summary=?, args_preview_json=?
          WHERE confirm_id=? AND status='pending' AND turn_id=? AND tool_call_id=? AND args_digest=? AND tool_name=?
            AND account_id=? AND bot_id=? AND node_id=? AND expires_at=? AND allow_turn_grant=0`)
          .run(update.argsDigest, title, summary, JSON.stringify(argsPreview), card.confirmId, card.turnId, card.toolCallId,
            card.argsDigest, record.toolName, scope.accountId, scope.botId, scope.nodeId, card.expiresAt);
        if (!row.changes) throw new BotError("private/stale");
        Object.assign(card, { target, impact, risk });
        if (connectorBinding) record.connectorBinding = connectorBinding;
      } else if (card.mode === "detached" && record.toolName === "bot_gitlab_write" && record.sealed && update.sealed) {
        record.sealed = update.sealed;
      } else throw new BotError("private/stale");
      card.argsDigest = update.argsDigest;
      this.publish(record, now);
      return card;
    });
  }
  decide(scope: BotActorScope, args: BotPrivateDecideArgs, now: number, live: () => void) {
    return this.#atomic(() => {
      const { confirmId, operationId, decision } = args;
      const data = this.material(scope, confirmId);
      const { card } = data;
      if (!sameTopic(card.source, args) || args.turnId !== card.turnId || args.toolCallId !== card.toolCallId
        || args.argsDigest !== card.argsDigest || (decision.approved && decision.grantScope === "turn" && !card.allowTurnGrant)) {
        throw new BotError("confirm/mismatch");
      }
      const key = [scope.botId, scope.accountId, operationId];
      if (this.#db.prepare("SELECT 1 FROM private_reconciliation WHERE bot_id=? AND account_id=? AND op=?").get(...key)) throw new BotError("private/conflict");
      const digest = digestApproval(args);
      const prior = this.#db.prepare("SELECT digest FROM private_decisions WHERE bot_id=? AND account_id=? AND op=?").get(...key);
      if (prior && prior.digest !== digest) throw new BotError("private/conflict");
      if (!prior) this.#db.prepare("INSERT INTO private_decisions VALUES(?,?,?,?,?)").run(...key, digest, confirmId);
      if (card.decision !== "pending") return { execute: false, card };
      if (prior || args.expectedRevision !== card.revision || card.mode === "dispatch") throw new BotError("private/stale");
      if (card.expiresAt <= now) throw new BotError("confirm/expired");
      if (card.mode === "live") live();
      else {
        card.decision = decision.approved ? "approved" : "declined";
        card.execution = decision.approved ? "waiting" : "not_executed";
        this.publish(data, now, false, true);
      }
      return { execute: card.mode === "detached" && decision.approved, card: this.card(scope, confirmId)! };
    });
  }
  execution(confirmId: string, next: Exclude<BotPrivateExecution, "not_started" | "waiting">, now: number, reasonCode?: string) {
    return this.#atomic(() => {
      const data = this.stored(confirmId);
      if (!data || data.card.decision !== "approved") throw new BotError("confirm/not-found");
      const { card } = data;
      if (next === "running" && (card.execution !== "waiting" || (card.mode === "detached" && card.expiresAt <= now))) throw new BotError("private/stale");
      if (card.execution !== "running" && !(card.execution === "waiting" && ["not_executed", "running", "unknown"].includes(next))
        && !(card.execution === "unknown" && next === "succeeded" && (data.receipt || data.reconcileData || data.connectorBinding))) throw new BotError("private/conflict");
      // Success after an unknown result proves the outcome, not the day it happened.
      if (card.execution === 'running' && next === 'succeeded') data.succeededAt = now;
      card.execution = next;
      if (reasonCode) card.reasonCode = reasonCode;
      else delete card.reasonCode;
      this.publish(data, now);
      return card;
    });
  }
  receipt(confirmId: string, receipt: string) {
    const update = this.#db.prepare(`UPDATE private_cards SET body=json_set(body,'$.receipt',?) WHERE confirm_id=? AND phase=-1
      AND json_extract(body,'$.card.execution')='running' AND json_extract(body,'$.receipt') IS NULL`).run(receipt, confirmId);
    // A late encrypted receipt can complete the evidence, never the deleted card.
    if (!update.changes && !this.#db.prepare(`UPDATE private_reconciliation AS r SET receipt=? WHERE confirm_id=? AND receipt IS NULL
      AND EXISTS (SELECT 1 FROM bot_grants g WHERE g.bot_id=r.bot_id AND g.account_id=r.account_id
        AND g.status='enabled' AND g.grant_epoch=r.grant_epoch)`)
      .run(receipt, confirmId).changes) throw new BotError("private/conflict");
  }
  liveExecution(turnId: string, call: string, state: "running" | "succeeded" | "failed" | "unknown" | "not_executed", now: number, reasonCode?: string) {
    const row = this.#db.prepare("SELECT body FROM private_cards WHERE turn_id=? AND tool_call_id=?").get(turnId, call);
    if (!row) return false;
    const { card }: Stored = JSON.parse(String(row.body));
    const allowedFrom = state === "running"
      ? card.execution === "waiting"
      : state === "not_executed"
        ? (card.execution === "waiting" || card.execution === "running")
        : card.execution === "running";
    if (card.mode === "live" && card.decision === "approved" && allowedFrom) {
      this.execution(card.confirmId, state, now, reasonCode);
    } else if (state === "running") throw new BotError("confirm/already-consumed");
    return true;
  }
  /** Atomic outbound send-right claim right before a single external connector write. */
  claimLiveOutbound(turnId: string, call: string, now: number, reconcileData?: Record<string, unknown>): string {
    return this.#atomic(() => {
      const row = this.#db.prepare("SELECT body FROM private_cards WHERE turn_id=? AND tool_call_id=? AND phase=-1").get(turnId, call);
      if (!row) throw new BotError("confirm/not-found");
      const data: Stored = JSON.parse(String(row.body));
      const { card } = data;
      if (card.mode !== "live" || card.decision !== "approved" || card.execution !== "waiting") {
        throw new BotError("confirm/already-consumed");
      }
      if (card.expiresAt <= now) {
        card.execution = "not_executed";
        card.reasonCode = "expired";
        this.publish(data, now);
        throw new BotError("confirm/expired");
      }
      if (reconcileData) {
        data.reconcileData = JSON.stringify(reconcileData);
      }
      card.execution = "running";
      delete card.reasonCode;
      this.publish(data, now);
      return card.confirmId;
    });
  }
  countPendingConnectorCards(input: {
    readonly accountId: string;
    readonly nodeId?: string;
    readonly target: { readonly app: string; readonly instance: string };
    readonly service?: string;
    readonly botId?: string;
    readonly now?: number;
  }): number {
    const now = input.now ?? Date.now();
    const rows = this.#db.prepare(`
      SELECT c.body, o.bot_id
      FROM private_cards c
      JOIN private_operations o USING(turn_id)
      WHERE c.phase=-1
        AND o.account_id=?
        AND json_extract(c.body,'$.card.decision')='pending'
        AND json_extract(c.body,'$.card.expiresAt')>?
        AND json_extract(c.body,'$.connectorBinding') IS NOT NULL
    `).all(input.accountId, now);
    let count = 0;
    for (const row of rows) {
      if (input.botId && String(row.bot_id) !== input.botId) continue;
      const stored: Stored = JSON.parse(String(row.body));
      if (!stored.connectorBinding) continue;
      try {
        const binding = JSON.parse(stored.connectorBinding) as { app?: string; instance?: string; service?: string };
        if (binding.app !== input.target.app || binding.instance !== input.target.instance) continue;
        if (input.service && input.service !== "*" && binding.service !== input.service) continue;
        count++;
      } catch {
        // Ignore malformed binding
      }
    }
    return count;
  }
  revokePendingByConnector(
    accountId: string,
    target: { app: string; instance: string },
    options: { service?: string; botId?: string } = {},
    now = Date.now(),
  ): number {
    return this.#atomic(() => {
      const rows = this.#db.prepare(`
        SELECT c.confirm_id, c.body, o.bot_id
        FROM private_cards c
        JOIN private_operations o USING(turn_id)
        WHERE c.phase=-1
          AND o.account_id=?
          AND json_extract(c.body,'$.card.decision')='pending'
          AND json_extract(c.body,'$.connectorBinding') IS NOT NULL
      `).all(accountId);
      let count = 0;
      for (const row of rows) {
        if (options.botId && String(row.bot_id) !== options.botId) continue;
        const stored: Stored = JSON.parse(String(row.body));
        if (!stored.connectorBinding) continue;
        try {
          const binding = JSON.parse(stored.connectorBinding) as { app?: string; instance?: string; service?: string };
          if (binding.app !== target.app || binding.instance !== target.instance) continue;
          if (options.service && options.service !== "*" && binding.service !== options.service) continue;
          this.retire(String(row.confirm_id), "revoked", now);
          count++;
        } catch {
          // Ignore malformed binding
        }
      }
      return count;
    });
  }
  private retire(confirmId: string, decision: "revoked" | "expired", now: number) {
    const data = this.stored(confirmId);
    if (data?.card.decision !== "pending") return;
    data.card.decision = decision;
    data.card.execution = "not_executed";
    this.publish(data, now, false, true);
  }
  revoke(confirmId: string, now: number) { this.#atomic(() => this.retire(confirmId, "revoked", now)); }
  sweep(now: number) {
    for (const [key, item] of this.#reads) if (item.expiresAt <= now) this.#reads.delete(key);
    this.#atomic(() => {
      const rows = this.#db.prepare(`SELECT confirm_id FROM private_cards WHERE phase=-1 AND json_extract(body,'$.card.decision')='pending'
        AND json_extract(body,'$.card.expiresAt')<=?`).all(now);
      for (const row of rows) this.retire(String(row.confirm_id), "expired", now);
    });
  }
  finish(turnId: string, status: BotTurnTerminalStatus, now: number) {
    if (!this.operation(turnId)) return;
    const rows = this.#db.prepare("SELECT body FROM private_cards WHERE turn_id=? AND phase=-1").all(turnId);
    for (const row of rows) {
      const { card }: Stored = JSON.parse(String(row.body));
      if (card.mode !== "live") continue;
      if (card.decision === "pending") this.liveDecision(card.confirmId, "cancelled", now);
      if (card.execution === "waiting" || card.execution === "running") this.execution(card.confirmId, card.execution === "waiting" ? "not_executed" : "unknown", now);
    }
    const op = this.operation(turnId)!;
    for (const step of op.steps) {
      if (step.state === "waiting" && status !== "completed") {
        this.step(turnId, step.toolCallId, "", "stopped", now);
        continue;
      }
      if (step.state !== "preparing" && step.state !== "running") continue;
      this.step(turnId, step.toolCallId, "", status === "cancelled" ? "stopped" : status === "failed" ? "failed" : "unknown", now);
    }
    if (status !== "completed") this.#db.prepare(`UPDATE private_cards SET phase=-2,transfer=NULL,body=json_remove(body,'$.sealed')
      WHERE turn_id=? AND phase>=0`).run(turnId);
    if (!op.total) this.#db.prepare("DELETE FROM private_operations WHERE turn_id=?").run(turnId);
  }
  recover(now: number) {
    this.#reads.clear();
    for (const row of this.#db.prepare(`SELECT body FROM private_cards WHERE phase=-1 AND (json_extract(body,'$.card.execution') IN ('waiting','running')
      OR (json_extract(body,'$.card.mode')='live' AND json_extract(body,'$.card.decision')='pending'))`).all()) {
      const stored: Stored = JSON.parse(String(row.body));
      const { card } = stored;
      if (card.decision === "pending") this.retire(card.confirmId, "expired", now);
      else this.execution(
        card.confirmId,
        card.execution === "waiting" && (card.mode === "detached" || Boolean(stored.connectorBinding))
          ? "not_executed"
          : "unknown",
        now,
      );
    }
    for (const row of this.#db.prepare(`SELECT turn_id FROM turn_intents WHERE status IN ('intent','dispatched')`).all()) this.finish(String(row.turn_id), "unknown", now);
    this.sweep(now);
  }
  purge(botId: string | null, accountId: string, threadId?: string, now = Date.now()) {
    this.#atomic(() => {
      const rows = this.#db.prepare(`SELECT turn_id, operation_id FROM private_operations WHERE account_id=? AND (? IS NULL OR bot_id=?)
        AND (? IS NULL OR thread_id=?)`).all(accountId, botId, botId, threadId ?? null, threadId ?? null);
      const ids = new Set(rows.map(r => r.operation_id));
      for (const [key, read] of this.#reads) if (ids.has(read.operationId)) this.#reads.delete(key);
      for (const { turn_id } of rows) {
        for (const row of this.#db.prepare("SELECT confirm_id FROM private_cards WHERE turn_id=? AND phase=-1").all(turn_id!)) {
          this.retire(String(row.confirm_id), "revoked", now);
        }
        // The first decision consumed the permit. Later submissions only observed that decision.
        this.#db.prepare(`INSERT INTO private_reconciliation
          (confirm_id,bot_id,account_id,grant_epoch,thread_id,turn_id,args_digest,receipt,op,digest)
          SELECT c.confirm_id,o.bot_id,o.account_id,json_extract(o.owner,'$.grantEpoch'),o.thread_id,o.turn_id,
            json_extract(c.body,'$.card.argsDigest'),json_extract(c.body,'$.receipt'),d.op,d.digest
          FROM private_cards c JOIN private_operations o USING(turn_id)
          JOIN private_decisions d ON d.rowid=(SELECT MIN(rowid) FROM private_decisions WHERE confirm_id=c.confirm_id)
          WHERE c.turn_id=? AND c.phase=-1 AND json_extract(c.body,'$.card.mode')='detached'
            AND json_extract(c.body,'$.card.decision')='approved' AND json_extract(c.body,'$.card.execution') IN ('running','unknown')`)
          .run(turn_id!);
        this.#db.prepare("DELETE FROM private_notices WHERE turn_id=? AND kind<>'closed'").run(turn_id!);
        this.#db.prepare("DELETE FROM confirmations WHERE turn_id=? AND status<>'pending'").run(turn_id!);
        this.#db.prepare("DELETE FROM private_operations WHERE turn_id=?").run(turn_id!);
      }
      this.#db.prepare(`DELETE FROM private_topic_revision WHERE account_id=? AND (? IS NULL OR bot_id=?)
        AND (? IS NULL OR thread_id=?)`).run(accountId, botId, botId, threadId ?? null, threadId ?? null);
    });
  }
  lookup(scope: BotActorScope, args: Extract<BotPrivateLookupArgs, { namespace: "decide" }>, visible: Visible): BotPrivateLookupResult {
    const row = this.#db.prepare("SELECT confirm_id FROM private_decisions WHERE bot_id=? AND account_id=? AND op=?").get(scope.botId, scope.accountId, args.operationId);
    const card = row && this.card(scope, String(row.confirm_id));
    return args.namespace === "decide" && card && sameTopic(card.source, args) && visible(card.turnId, card.confirmId)
      ? { schemaVersion: 1, state: "recorded", ref: { kind: "card", confirmId: card.confirmId } } : { schemaVersion: 1, state: "unknown" };
  }
  records(scope: BotActorScope, args: BotPrivateRecordsArgs, visible: Visible, nonce: string, now = Date.now(), withCards = true): BotPrivateRecordsResult {
    this.sweep(now);
    return this.#atomic(() => {
      if (scope.threadId !== args.threadId) throw new BotError("permission/denied");
      const snapshotRevision = Number(this.#db.prepare(`SELECT revision FROM private_topic_revision WHERE bot_id=? AND account_id=? AND thread_id=?`)
        .get(scope.botId, scope.accountId, scope.threadId)?.revision ?? 1);
      const page: BotPrivateRecordsResult = { schemaVersion: 1, operations: [], cards: [], tasks: [], serverTime: now, snapshotRevision };
      if (this.erasing(scope, args.threadId)) return page;
      const cursor = (offset: number) => `${offset}.${createHmac("sha256", this.#cursorKey).update(JSON.stringify([nonce, scope.nodeId, scope.botId,
        scope.accountId, scope.botGrantEpoch, args.threadId, args.spaceId, args.contextId, args.filter, withCards, snapshotRevision, offset])).digest("base64url")}`;
      const offset = args.cursor ? Number(args.cursor.split(".")[0]) : 0;
      if (!Number.isSafeInteger(offset) || offset < 0 || (args.cursor && args.cursor !== cursor(offset))) throw new BotError("private/stale");
      const pending = args.filter === "pending";
      const rows = this.#db.prepare(`SELECT o.owner,o.body,c.body AS approval FROM private_operations o LEFT JOIN private_cards c
        ON c.turn_id=o.turn_id AND c.phase=-1 AND ?=1 WHERE o.bot_id=? AND o.account_id=? AND o.thread_id=?
        AND (?=0 OR json_extract(c.body,'$.card.decision')='pending') AND json_extract(o.body,'$.total')>0
        ORDER BY o.created_at ${pending ? "ASC" : "DESC"},o.operation_id,c.created_at,c.confirm_id LIMIT 512 OFFSET ?`)
        .all(+withCards, scope.botId, scope.accountId, args.threadId, +pending, offset);
      const limit = args.limit ?? BOT_PRIVATE_DEFAULT_LIMIT;
      let bytes = 512;
      let index = offset;
      for (const row of rows) {
        const op: BotPrivateOperation = JSON.parse(String(row.body));
        const card: BotPrivateCard | undefined = row.approval ? JSON.parse(String(row.approval)).card : undefined;
        if (!owns(scope, JSON.parse(String(row.owner))) || ((args.spaceId || args.contextId) && !sameTopic(op.source, args))
          || !visible(op.source.turnId, card?.confirmId)) { index++; continue; }
        const include = !pending && !page.operations.some(item => item.operationId === op.operationId);
        if (include) for (const step of op.steps) {
          if (step.label === "停止电脑任务") step.label = stepLabel("bot_dsh_stop");
          if (scope.permissions.search && ["failed", "stopped"].includes(step.state) && this.#reads.has(retryKey(op.operationId, step.toolCallId))) step.retryable = true;
        }
        bytes += Buffer.byteLength(JSON.stringify([include ? op : null, card]));
        if ((card && page.cards.length >= limit) || (include && page.operations.length >= limit) || bytes > BOT_PRIVATE_PAGE_BYTES) {
          page.nextCursor = cursor(index);
          break;
        }
        if (include) page.operations.push(op);
        if (card) page.cards.push(card);
        index++;
      }
      if (!page.nextCursor && rows.length === 512) page.nextCursor = cursor(index);
      return page;
    });
  }
}
