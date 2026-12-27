import { createHash } from "node:crypto";
import { BotError, parseBotKnowledgeConfirmResponse, } from "@dsh-mobile/protocol";
function digest(value) {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function resource(b) {
    return [b.platformId, b.nodeId, b.accountId, b.botId, b.spaceId, b.libraryId, b.connectionId, b.connectionRevision, b.bindingRevision];
}
function refused() { throw new BotError("permission/denied", "knowledge/preview"); }
/** Drafts (including the exact proposed text) are deliberately volatile. Consume before external
 * I/O, and keep only a minimal receipt. A crash may leave an unknown outcome, never a retry. */
export class KnowledgeOperations {
    #drafts = new Map();
    db;
    now;
    constructor(db, now) {
        this.db = db;
        this.now = now;
        db.exec(`CREATE TABLE IF NOT EXISTS knowledge_receipts (
        preview_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, bot_id TEXT NOT NULL, scope TEXT NOT NULL,
        state TEXT NOT NULL, commit_id TEXT, page_id TEXT, at INTEGER NOT NULL
      ) STRICT;
      UPDATE knowledge_receipts SET state='unknown' WHERE state='pending';
      CREATE TABLE IF NOT EXISTS knowledge_events (
        account_id TEXT NOT NULL, bot_id TEXT NOT NULL, scope TEXT NOT NULL, at INTEGER NOT NULL,
        state TEXT NOT NULL, commit_id TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS knowledge_events_scope ON knowledge_events(scope, at);`);
        db.prepare("DELETE FROM knowledge_receipts WHERE at < ?").run(now() - 30 * 86400_000);
    }
    stage(draft) {
        for (const [id, prior] of this.#drafts) {
            if (prior.preview.expiresAt <= this.now() || (prior.grant === draft.grant && prior.turn === draft.turn))
                this.#drafts.delete(id);
        }
        if (this.#drafts.size >= 128)
            throw new BotError("permission/denied", "knowledge/busy");
        this.#drafts.set(draft.preview.previewId, draft);
        return draft.preview;
    }
    receipt(binding, threadId, previewId) {
        const row = this.db.prepare(`SELECT state,commit_id,page_id FROM knowledge_receipts WHERE preview_id=? AND scope=?`)
            .get(previewId, digest([...resource(binding), threadId]));
        if (!row)
            return undefined;
        return parseBotKnowledgeConfirmResponse({ previewId, state: row.state,
            ...(row.commit_id ? { commit: row.commit_id } : {}), ...(row.page_id ? { pageId: row.page_id } : {}) }) ?? refused();
    }
    async confirm(binding, threadId, previewId, approve, grant, write) {
        const previous = this.receipt(binding, threadId, previewId);
        if (previous)
            return previous;
        const draft = this.#drafts.get(previewId);
        if (!draft || draft.grant !== grant.key || draft.turn !== grant.turn || draft.preview.expiresAt <= this.now())
            refused();
        this.#drafts.delete(previewId);
        const result = this.db.prepare(`INSERT OR IGNORE INTO knowledge_receipts
      (preview_id,account_id,bot_id,scope,state,at) VALUES (?,?,?,?,?,?)`)
            .run(previewId, binding.accountId, binding.botId, digest([...resource(binding), threadId]), approve ? "pending" : "cancelled", this.now());
        if (!result.changes)
            refused();
        if (!approve)
            return { state: "cancelled", previewId };
        let receipt = { state: "unknown", previewId };
        try {
            receipt = parseBotKnowledgeConfirmResponse(await write(draft)) ?? receipt;
        }
        finally {
            this.db.prepare(`UPDATE knowledge_receipts SET state=?,commit_id=?,page_id=?,at=? WHERE preview_id=? AND state='pending'`)
                .run(receipt.state, receipt.commit ?? null, receipt.pageId ?? null, this.now(), previewId);
            this.event(binding, receipt.state, receipt.commit);
        }
        return receipt;
    }
    event(binding, state, commit) {
        const scope = digest(resource(binding));
        this.db.prepare("INSERT INTO knowledge_events (account_id,bot_id,scope,at,state,commit_id) VALUES (?,?,?,?,?,?)")
            .run(binding.accountId, binding.botId, scope, this.now(), state, commit ?? null);
        this.db.prepare(`DELETE FROM knowledge_events WHERE scope=? AND rowid NOT IN
      (SELECT rowid FROM knowledge_events WHERE scope=? ORDER BY at DESC,rowid DESC LIMIT 20)`).run(scope, scope);
    }
    events(binding) {
        return this.db.prepare("SELECT at,state,commit_id FROM knowledge_events WHERE scope=? ORDER BY at DESC,rowid DESC LIMIT 20")
            .all(digest(resource(binding))).map(row => ({ at: Number(row.at), state: String(row.state),
            ...(row.commit_id ? { commit: String(row.commit_id) } : {}) }));
    }
    invalidate(target) {
        for (const [id, draft] of this.#drafts) {
            if (!target || (draft.accountId === target.accountId && draft.botId === target.botId && draft.preview.libraryId === target.libraryId)) {
                this.#drafts.delete(id);
            }
        }
    }
    purge(botId, accountId) {
        for (const table of ["knowledge_receipts", "knowledge_events"]) {
            this.db.prepare(`DELETE FROM ${table} WHERE account_id=? AND (? IS NULL OR bot_id=?)`).run(accountId, botId, botId);
        }
        for (const [id, draft] of this.#drafts) {
            if (draft.accountId === accountId && (!botId || botId === draft.botId))
                this.#drafts.delete(id);
        }
    }
}
