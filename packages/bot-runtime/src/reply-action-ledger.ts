import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_REPLY_ACTION_MAX_ITEMS, BOT_REPLY_ACTION_TTL_MS, BotError, parseBotPrivateResult,
  type BotActionInvokeArgs, type BotActionKind, type BotActionListArgs, type BotActionListResult,
  type BotActionResult, type BotActionSource, type BotPrivateOperation, type BotPrivateTopic, type BotTurnSpaceRoute,
} from "@dsh-mobile/protocol";
import { sameTopic, type PrivateVisibility } from "./private-ledger.ts";
import type { ReplyIssue } from "./reply-action-read.ts";
import type { BotActorScope } from "./types.ts";

export interface ReplyMaterial {
  source: BotActionSource; operation?: BotPrivateOperation; originRef: string; text: string;
  kind?: "query" | "result" | "brief" | "plan"; issue?: ReplyIssue;
}
export interface ReplyCandidate { kind: BotActionKind; revision: string; expiresAt?: number }
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const subject = (s: BotActorScope) => JSON.stringify([s.nodeId, s.botId, s.accountId, s.botGrantEpoch]);
// The source is shared across authorized devices. A receipt belongs to the initiating login, across lease renewals.
type ReceiptScope = BotActorScope & { receiptOwner?: string };
type ReadRefusal = "turn/quota-exceeded" | "turn/busy" | "turn/request-id-conflict";
const receiptOwner = (s: ReceiptScope) => JSON.stringify([subject(s), s.receiptOwner]);
const fingerprint = (m: ReplyMaterial) => hash(JSON.stringify(m));
const digest = (a: BotActionInvokeArgs) => hash(JSON.stringify([a.threadId, a.spaceId, a.contextId, a.sourceMessageId, a.setRevision, a.actionId]));
const stale = () => new BotError("private/stale");
type SaveCheck = { turnId: string; order: number; requiredSnapshot?: string };

/** Offers are connection-bound. Only the immutable result reference survives a claimed group. */
export class ReplyActionLedger {
  readonly #db: DatabaseSync;
  readonly #atomic: <T>(fn: () => T) => T;
  readonly #display = new Map<string, { generation: number; issued: boolean; checkingSave?: SaveCheck }>();
  #saveOrder = 0;
  #revision = 0;

  constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T) {
    this.#db = db;
    this.#atomic = atomic;
    db.exec(`
      CREATE INDEX IF NOT EXISTS reply_turn_topic ON turn_intents(bot_id,account_id,thread_id);
      CREATE TABLE IF NOT EXISTS reply_sources(
        turn_id TEXT PRIMARY KEY REFERENCES turn_intents(turn_id) ON DELETE CASCADE,
        subject TEXT NOT NULL, message_id TEXT UNIQUE REFERENCES thread_history_index(message_id) ON DELETE CASCADE,
        operation_id TEXT REFERENCES private_operations(operation_id) ON DELETE CASCADE,
        source TEXT NOT NULL, material TEXT, CHECK(message_id IS NOT NULL OR operation_id IS NOT NULL)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reply_source_operation ON reply_sources(operation_id);
      CREATE TABLE IF NOT EXISTS reply_actions(
        action_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES reply_sources(turn_id) ON DELETE CASCADE,
        connection TEXT NOT NULL, generation INTEGER NOT NULL, revision INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        binding TEXT NOT NULL, kind TEXT NOT NULL, target_revision TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reply_connection ON reply_actions(connection);
      CREATE INDEX IF NOT EXISTS reply_group ON reply_actions(turn_id);
      CREATE INDEX IF NOT EXISTS reply_expiry ON reply_actions(expires_at);
      CREATE TABLE IF NOT EXISTS reply_results(
        turn_id TEXT PRIMARY KEY REFERENCES reply_sources(turn_id) ON DELETE CASCADE,
        subject TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
        UNIQUE(subject,request_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS retire_reply_actions AFTER INSERT ON turn_intents BEGIN
        DELETE FROM reply_actions WHERE turn_id IN (SELECT turn_id FROM turn_intents
          WHERE bot_id=new.bot_id AND account_id=new.account_id AND thread_id=new.thread_id);
      END;
      CREATE TRIGGER IF NOT EXISTS retire_changed_reply AFTER UPDATE OF content ON thread_history_index
        WHEN old.content<>new.content BEGIN DELETE FROM reply_sources WHERE message_id=old.message_id; END;
    `);
  }

  track(scope: BotActorScope, operation: BotPrivateOperation) {
    this.#db.prepare(`INSERT INTO reply_sources(turn_id,subject,operation_id,source)
      SELECT turn_id,?,operation_id,? FROM private_operations WHERE operation_id=? AND bot_id=? AND account_id=? AND thread_id=?`)
      .run(subject(scope), JSON.stringify(operation.source), operation.operationId, scope.botId, scope.accountId, scope.threadId);
  }

  bind(scope: BotActorScope, turnId: string, messageId: string, space?: BotTurnSpaceRoute) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(messageId) || /^(turn|user):/.test(messageId)) return;
    const { botId, accountId, threadId } = scope;
    const row = this.#db.prepare(`SELECT t.request_id,o.body FROM turn_intents t LEFT JOIN private_operations o USING(turn_id)
      JOIN thread_history_index h ON h.bot_id=t.bot_id AND h.account_id=t.account_id AND h.role='assistant'
      WHERE t.turn_id=? AND t.bot_id=? AND t.account_id=? AND t.thread_id=? AND t.status IN ('intent','dispatched')
        AND h.message_id=? AND h.thread_id=? AND h.space_id IS ? AND h.context_id IS ?`)
      .get(turnId, botId, accountId, threadId, messageId, space?.contextId ?? threadId, space?.spaceId ?? null, space?.contextId ?? null);
    if (!row) return;
    const op: BotPrivateOperation | undefined = row.body ? JSON.parse(String(row.body)) : undefined;
    const source: BotActionSource = { threadId, turnId, requestId: String(row.request_id), sourceKind: "assistant",
      sourceMessageId: messageId, sourceRevision: op?.source.sourceRevision ?? 1,
      ...(space && { spaceId: space.spaceId, contextId: space.contextId }) };
    this.#db.prepare(`INSERT OR IGNORE INTO reply_sources(turn_id,subject,message_id,operation_id,source) VALUES(?,?,?,?,?)
      ON CONFLICT(turn_id) DO UPDATE SET message_id=excluded.message_id,operation_id=excluded.operation_id,source=excluded.source
      WHERE reply_sources.subject=excluded.subject AND reply_sources.message_id IS NULL`)
      .run(turnId, subject(scope), messageId, op?.total ? op.operationId : null, JSON.stringify(source));
  }

  record(turnId: string, issue: ReplyIssue, kind: NonNullable<ReplyMaterial["kind"]>) {
    const { instanceId, revision, projectId, projectPath, iid, issueId, updatedAt, messageDigest } = issue;
    const material = { kind, issue: { instanceId, revision, projectId, projectPath, iid, issueId, updatedAt, messageDigest } };
    this.#db.prepare(`UPDATE reply_sources SET material=? WHERE turn_id=? AND operation_id IS NOT NULL
      AND turn_id IN (SELECT turn_id FROM turn_intents WHERE turn_id=? AND status IN ('intent','dispatched'))`)
      .run(JSON.stringify(material), turnId, turnId);
  }

  latest(scope: BotActorScope, topic: BotPrivateTopic): ReplyMaterial | undefined {
    if (scope.threadId !== topic.threadId) return;
    const { botId, accountId, threadId } = scope;
    // Select the last intent first. A later turn without an operation must still retire its predecessor.
    const row = this.#db.prepare(`SELECT t.turn_id,t.status,s.subject,s.source,s.material,h.content,o.owner,o.body,r.request_id AS claimed
      FROM turn_intents t LEFT JOIN reply_sources s USING(turn_id) LEFT JOIN private_operations o USING(turn_id)
      LEFT JOIN thread_history_index h ON h.message_id=s.message_id LEFT JOIN reply_results r USING(turn_id)
      WHERE t.bot_id=? AND t.account_id=? AND t.thread_id=? AND NOT EXISTS
        (SELECT 1 FROM coord_erasing WHERE botId=t.bot_id AND accountId=t.account_id AND threadId=t.thread_id)
      ORDER BY t.rowid DESC LIMIT 1`).get(botId, accountId, threadId);
    if (!row || row.subject !== subject(scope) || row.claimed || row.status === "intent" || row.status === "dispatched") return;
    const operation: BotPrivateOperation | undefined = row.body ? JSON.parse(String(row.body)) : undefined;
    if (operation) {
      const owner: PrivateVisibility = JSON.parse(String(row.owner));
      if (owner.nodeId !== scope.nodeId || owner.grantEpoch !== scope.botGrantEpoch || owner.botId !== botId
        || owner.accountId !== accountId || owner.threadId !== threadId || !sameTopic(operation.source, topic)) return;
    }
    if (row.content && row.status === "completed") {
      const source: BotActionSource = JSON.parse(String(row.source));
      if (!sameTopic(source, topic)) return;
      const text = String(row.content);
      const data = row.material ? JSON.parse(String(row.material)) : {};
      if (data.issue?.messageDigest && hash(text) !== data.issue.messageDigest) return;
      return { source, operation, originRef: operation?.operationId ?? source.sourceMessageId, text, ...data };
    }
    if (!operation?.total || operation.source.sourceKind === "assistant" || row.content) return;
    const source: BotActionSource = { ...operation.source, sourceKind: "operation", sourceMessageId: operation.operationId,
      sourceRevision: operation.revision };
    return { source, operation, originRef: operation.operationId, text: "" };
  }

  /** Retire before any asynchronous candidate checks. A late response cannot replace a newer display. */
  retire(connection: string, generation: number) {
    if (generation <= (this.#display.get(connection)?.generation ?? 0)) return false;
    this.#display.set(connection, { generation, issued: false });
    this.#db.prepare("DELETE FROM reply_actions WHERE connection=?").run(connection);
    return true;
  }

  list(scope: BotActorScope, args: BotActionListArgs, connection: string, material: ReplyMaterial | undefined,
    candidates: readonly ReplyCandidate[], now: number): BotActionListResult {
    const result: BotActionListResult = { schemaVersion: 1, setRevision: ++this.#revision, serverTime: now, items: [] };
    this.retire(connection, args.displayGeneration);
    const display = this.#display.get(connection);
    if (!display || display.issued || display.generation !== args.displayGeneration) return result;
    display.issued = true;
    return this.#atomic(() => {
      this.sweep(now);
      const current = this.latest(scope, args);
      if (!current || !material || fingerprint(current) !== fingerprint(material)) return result;
      const { source } = current;
      if (args.sourceMessageId && args.sourceMessageId !== source.sourceMessageId) return result;
      if (source.sourceKind === "operation") {
        this.#db.prepare("UPDATE reply_sources SET source=? WHERE turn_id=?").run(JSON.stringify(source), source.turnId);
      }
      const binding = fingerprint(current);
      for (const { kind, revision, expiresAt: cutoff } of candidates) {
        const expiresAt = Math.min(now + BOT_REPLY_ACTION_TTL_MS, cutoff ?? Infinity);
        if (expiresAt <= now || result.items.some(i => i.kind === kind)) continue;
        const actionId = randomBytes(16).toString("base64url");
        this.#db.prepare("INSERT INTO reply_actions VALUES(?,?,?,?,?,?,?,?,?)")
          .run(actionId, source.turnId, connection, args.displayGeneration, result.setRevision, expiresAt, binding, kind, revision);
        result.items.push({ actionId, source, kind, setRevision: result.setRevision, labelKey: kind, iconKey: kind, expiresAt });
        if (result.items.length === BOT_REPLY_ACTION_MAX_ITEMS) break;
      }
      if (!parseBotPrivateResult("bot/action/list", result)) throw stale();
      return result;
    });
  }

  private offer(scope: BotActorScope, args: BotActionInvokeArgs, connection: string, now: number) {
    const row = this.#db.prepare(`SELECT * FROM reply_actions WHERE action_id=? AND connection=? AND generation=?
      AND revision=? AND expires_at>?`).get(args.actionId, connection, this.#display.get(connection)?.generation ?? 0, args.setRevision, now);
    const current = row && this.latest(scope, args);
    if (!row || !current || current.source.sourceMessageId !== args.sourceMessageId || row.binding !== fingerprint(current)) throw stale();
    return { kind: row.kind as BotActionKind, revision: row.target_revision, binding: row.binding };
  }

  peek(scope: BotActorScope, args: BotActionInvokeArgs, connection: string, now: number) {
    return this.offer(scope, args, connection, now).kind;
  }

  /** A list started before another peer observed a change must not publish its old snapshot. */
  checkingSave(connection: string, turnId: string) {
    const display = this.#display.get(connection);
    if (!display) throw stale();
    const check: SaveCheck = { turnId, order: ++this.#saveOrder };
    display.checkingSave = check;
    return (snapshot?: string) => {
      if (this.#display.get(connection) !== display || display.checkingSave !== check) throw stale();
      delete display.checkingSave;
      if (check.requiredSnapshot !== undefined && check.requiredSnapshot !== snapshot) throw stale();
      return check.order;
    };
  }

  /** Only the snapshot prefix is shared. The rest of the revision remains login and policy bound. */
  reconcileSave(material: ReplyMaterial, snapshot?: string, listOrder?: number) {
    const { turnId } = material.source;
    const removed = this.#db.prepare(`DELETE FROM reply_actions WHERE turn_id=? AND binding=? AND kind='save'
      AND (? IS NULL OR instr(target_revision, ?) <> 1) RETURNING connection, revision`)
      .all(turnId, fingerprint(material), snapshot ?? null, `${snapshot}:`);
    // The first accepted list may have no old rows to delete. Constrain only checks
    // started earlier for this source, allowing concurrent identical snapshots.
    if (listOrder !== undefined || removed.length || !snapshot) {
      for (const display of this.#display.values()) {
        const pending = display.checkingSave;
        if (pending?.turnId !== turnId || (listOrder !== undefined && pending.order >= listOrder)) continue;
        if (listOrder === undefined || !snapshot || (pending.requiredSnapshot !== undefined && pending.requiredSnapshot !== snapshot)) {
          delete display.checkingSave;
        } else pending.requiredSnapshot = snapshot;
      }
    }
    return new Map(removed.map(row => [String(row.connection), Number(row.revision)]));
  }

  consume(scope: ReceiptScope, args: BotActionInvokeArgs, connection: string, material: ReplyMaterial | undefined,
    candidates: readonly ReplyCandidate[], now: number, prepare: (kind: BotActionKind) => BotActionResult): BotActionResult {
    const claimed = this.#atomic(() => {
      const previous = this.replay(scope, args);
      if (previous) return previous;
      const { kind, revision, binding } = this.offer(scope, args, connection, now);
      if (!material || fingerprint(material) !== binding) throw stale();
      if (!candidates.some(c => c.kind === kind && c.revision === revision && (c.expiresAt ?? Infinity) > now)) {
        // Commit withdrawal before reporting stale. Restoring settings must not revive this ID.
        this.#db.prepare("DELETE FROM reply_actions WHERE action_id=?").run(args.actionId);
        return;
      }
      const turnId = material.source.turnId;
      this.#db.prepare("DELETE FROM reply_actions WHERE turn_id=?").run(turnId);
      const result = prepare(kind);
      if (result.requestId !== args.requestId || !parseBotPrivateResult("bot/action/invoke", result)) throw stale();
      this.#db.prepare("INSERT INTO reply_results VALUES(?,?,?,?,?)").run(turnId, receiptOwner(scope), args.requestId, digest(args), JSON.stringify(result));
      this.#db.prepare("UPDATE reply_sources SET material=NULL WHERE turn_id=?").run(turnId);
      return result;
    });
    if (!claimed) throw stale();
    return claimed;
  }

  /** Retain the original digest and refusal across restarts. Never replace a real turn's receipt. */
  refuseRead(scope: ReceiptScope, result: Extract<BotActionResult, { kind: "read" }>,
    refusal: ReadRefusal) {
    this.#db.prepare(`UPDATE reply_results SET result=? WHERE subject=? AND request_id=? AND result=?
      AND NOT EXISTS (SELECT 1 FROM turn_intents WHERE turn_id=?)`)
      .run(JSON.stringify({ refusal }), receiptOwner(scope), result.requestId, JSON.stringify(result), result.turnId);
  }

  private receipt(scope: ReceiptScope, requestId: string) {
    const row = this.#db.prepare(`SELECT s.source,r.digest,r.result FROM reply_results r JOIN reply_sources s USING(turn_id)
      JOIN turn_intents t USING(turn_id) WHERE r.subject=? AND r.request_id=? AND NOT EXISTS
      (SELECT 1 FROM coord_erasing WHERE botId=t.bot_id AND accountId=t.account_id AND threadId=t.thread_id)`)
      .get(receiptOwner(scope), requestId);
    if (!row) return;
    const result = JSON.parse(String(row.result)) as BotActionResult | { refusal: ReadRefusal };
    return { source: JSON.parse(String(row.source)) as BotActionSource, digest: row.digest, result };
  }
  resultSource(scope: ReceiptScope, requestId: string) {
    const source = this.receipt(scope, requestId)?.source;
    return source?.threadId === scope.threadId ? source : undefined;
  }
  lookup(scope: ReceiptScope, args: BotPrivateTopic & { requestId: string }) {
    const receipt = this.receipt(scope, args.requestId);
    if (!receipt || scope.threadId !== args.threadId || !sameTopic(receipt.source, args)) return;
    if ("refusal" in receipt.result) throw new BotError(receipt.result.refusal);
    return receipt.result;
  }
  replay(scope: ReceiptScope, args: BotActionInvokeArgs) {
    const receipt = this.receipt(scope, args.requestId);
    if (!receipt) return;
    if (receipt.digest !== digest(args) || scope.threadId !== args.threadId) throw new BotError("private/conflict");
    if ("refusal" in receipt.result) throw new BotError(receipt.result.refusal);
    return receipt.result;
  }
  currentDisplay(connection: string, generation: number) {
    return this.#display.get(connection)?.generation === generation;
  }
  withdraw(connection: string, revision: number) {
    this.#db.prepare("DELETE FROM reply_actions WHERE connection=? AND revision=?").run(connection, revision);
  }
  disconnect(connection: string) {
    if (!this.#display.delete(connection) || !this.#db.isOpen) return;
    this.#db.prepare("DELETE FROM reply_actions WHERE connection=?").run(connection);
  }
  sweep(now: number) {
    this.#db.prepare("DELETE FROM reply_actions WHERE expires_at<=?").run(now);
  }
  recover() {
    this.#display.clear();
    this.#db.exec("DELETE FROM reply_actions");
  }
  purge(botId: string, accountId: string, threadId?: string) {
    this.#db.prepare(`DELETE FROM reply_sources WHERE turn_id IN (SELECT turn_id FROM turn_intents
      WHERE bot_id=? AND account_id=? AND (? IS NULL OR thread_id=?))`).run(botId, accountId, threadId ?? null, threadId ?? null);
  }
}
