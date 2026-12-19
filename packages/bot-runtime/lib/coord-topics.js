import { randomBytes } from 'node:crypto';
import { BOT_THREAD_MAX_PER_BOT, BotError, botCustomThreadId, isBotCoordTopicId } from '@dsh-mobile/protocol';
export const coordOwner = (s) => JSON.stringify([s.nodeId, s.accountId, s.botId, s.spaceId]);
const denied = () => new BotError('permission/denied');
const selectTopic = `SELECT g.goalId,g.originThreadId,g.title,g.createdAt,g.completedAt,g.hold,
  t.threadId,t.pinned,t.archived,g.revision+coalesce(t.revision,0) revision,
  max(g.updatedAt,coalesce(t.updatedAt,0)) updatedAt
  FROM coord_goal g LEFT JOIN coord_topic t USING(goalId) WHERE g.scope=?`;
const summary = (row) => ({
    threadId: row.threadId, title: row.title, pinned: !!row.pinned, archived: !!row.archived,
    isMain: false, messageCount: 0, lastMessageAt: null, createdAt: row.createdAt, updatedAt: row.updatedAt,
});
/** Projection only. Old readers, chat history and retrieval never see a writable bot_threads row. */
export class CoordTopics {
    db;
    ledger;
    constructor(db, ledger) {
        this.db = db;
        this.ledger = ledger;
        db.exec(`CREATE TABLE IF NOT EXISTS coord_topic(
      goalId TEXT PRIMARY KEY REFERENCES coord_goal ON DELETE CASCADE, threadId TEXT UNIQUE,
      revision INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL DEFAULT 0, restoredAt INTEGER NOT NULL DEFAULT 0) STRICT;
      -- A previous runtime may add another item to an archived goal while rolled back.
      CREATE TRIGGER IF NOT EXISTS coord_topic_reopen AFTER UPDATE OF completedAt ON coord_goal
      WHEN OLD.completedAt IS NOT NULL AND NEW.completedAt IS NULL BEGIN
        UPDATE coord_topic SET archived=0 WHERE goalId=NEW.goalId AND archived=1;
      END;`);
    }
    /** Called only for a newly inserted goal, under its writer lock. Capacity never blocks the source operation. */
    bind(source, goalId, { maxPerBot, visible = () => true }) {
        const { botId, accountId } = source;
        if (!this.db.isTransaction || !Number.isSafeInteger(maxPerBot) || maxPerBot <= 1)
            return;
        const threadId = botCustomThreadId(botId, accountId, `ct_${randomBytes(16).toString('hex')}`);
        if (!isBotCoordTopicId(threadId))
            return;
        // Never reveal the existence of an inaccessible projection through the capacity limit.
        const count = this.list({ ...source, visible }, true).length;
        this.db.prepare(`INSERT INTO coord_topic(goalId,threadId) SELECT ?,? WHERE
      1 + (SELECT count(*) FROM bot_threads WHERE bot_id=? AND account_id=? AND is_main=0) + ? < ?`)
            .run(goalId, threadId, botId, accountId, count, Math.min(maxPerBot, BOT_THREAD_MAX_PER_BOT));
    }
    items(view, row) {
        return this.ledger.items({ ...view, threadId: row.originThreadId }, row.goalId);
    }
    get(view, goalId) {
        const row = this.db.prepare(`${selectTopic} AND g.goalId=?`).get(coordOwner(view), goalId);
        if (!row)
            throw denied();
        this.items(view, row);
        return { goalId, originThreadId: row.originThreadId, revision: row.revision,
            ...(row.threadId && { topicThreadId: row.threadId, archived: !!row.archived }) };
    }
    list(view, includeArchived = false) {
        const rows = this.db.prepare(`${selectTopic} AND t.threadId IS NOT NULL AND (? OR t.archived=0)
      ORDER BY t.pinned DESC, updatedAt DESC, g.goalId`).all(coordOwner(view), Number(includeArchived));
        const result = [];
        for (const row of rows) {
            try {
                this.items(view, row);
            }
            catch {
                continue;
            }
            result.push(summary(row));
        }
        return result;
    }
    eligible(view, row) {
        if (!row.threadId || row.archived || row.pinned || row.hold || row.completedAt == null)
            return false;
        const items = this.items(view, row);
        if (!this.db.prepare(`SELECT 1 FROM bot_threads WHERE thread_id=? AND bot_id=? AND account_id=?`)
            .get(row.originThreadId, view.botId, view.accountId))
            return false;
        if (this.db.prepare(`SELECT 1 FROM pending_dispatch JOIN coord_item USING(itemId)
      WHERE goalId=? AND state IN ('pending','claimed')`).get(row.goalId))
            return false;
        // The source writer accepts a final event only with a run and delivery evidence.
        const final = this.db.prepare(`SELECT 1 FROM coord_event WHERE goalId=? AND itemId=?
      AND json_extract(record,'$.itemId')=itemId AND json_extract(record,'$.kind')='final' AND json_extract(record,'$.revision')=?`);
        return items.every(item => item.ended && item.runId && item.delivery === 'accepted' && item.execution === 'succeeded'
            && item.pending === 'none' && item.freshness === 'current' && final.get(row.goalId, item.itemId, item.revision));
    }
    candidates(view, now, archiveDays, goalId) {
        const delay = archiveDays * 86400000;
        if (!Number.isSafeInteger(archiveDays) || archiveDays < 1 || !Number.isSafeInteger(delay))
            return [];
        const rows = this.db.prepare(`${selectTopic} AND t.threadId IS NOT NULL AND t.archived=0 AND t.pinned=0
      AND (? IS NULL OR g.goalId=?) AND max(g.completedAt,g.updatedAt,t.restoredAt)<=? ORDER BY g.goalId`)
            .all(coordOwner(view), goalId, goalId, now - delay);
        const candidates = [];
        for (const row of rows) {
            try {
                if (this.eligible(view, row))
                    candidates.push({ goalId: row.goalId, topicThreadId: row.threadId, revision: row.revision });
            }
            catch { /* No access to one source hides the entire goal. */ }
        }
        return candidates;
    }
    preview(view, now, archiveDays = 7) {
        return this.candidates(view, now, archiveDays, null);
    }
    archive(view, candidate, now, archiveDays = 7) {
        return this.ledger.atomic(() => {
            const [current] = this.candidates(view, now, archiveDays, candidate.goalId);
            if (!current || current.topicThreadId !== candidate.topicThreadId || current.revision !== candidate.revision)
                return false;
            return this.db.prepare(`UPDATE coord_topic SET archived=1, revision=revision+1, updatedAt=max(updatedAt,?)
        WHERE goalId=? AND threadId=? AND archived=0 AND pinned=0`).run(now, current.goalId, current.topicThreadId).changes === 1;
        });
    }
    resolve(view, threadId) {
        const row = this.db.prepare(`${selectTopic} AND t.threadId=?`).get(coordOwner(view), threadId);
        if (!row)
            throw denied();
        this.items(view, row);
        return row;
    }
    update(view, threadId, patch, now) {
        return this.ledger.atomic(() => {
            const row = this.resolve(view, threadId);
            if ('title' in patch || (patch.pinned === undefined && patch.archived === undefined))
                throw new BotError('protocol/args-invalid');
            const pinned = patch.pinned ?? !!row.pinned;
            const archived = patch.archived ?? !!row.archived;
            if (archived && (pinned || (!row.archived && !this.eligible(view, row))))
                throw denied();
            if (pinned === !!row.pinned && archived === !!row.archived)
                return summary(row);
            this.db.prepare(`UPDATE coord_topic SET pinned=?,archived=?,revision=revision+1,updatedAt=max(updatedAt,?),
        restoredAt=max(restoredAt,?) WHERE goalId=?`).run(Number(pinned), Number(archived), now, row.archived && !archived ? now : 0, row.goalId);
            return summary({ ...row, pinned: Number(pinned), archived: Number(archived), updatedAt: Math.max(row.updatedAt, now) });
        });
    }
    delete(view, threadId) {
        this.ledger.atomic(() => {
            const row = this.resolve(view, threadId);
            // Keep only the revision watermark. The original goal still owns its events and pending actions.
            this.db.prepare(`UPDATE coord_topic SET threadId=NULL, revision=revision+1, pinned=0, archived=0, updatedAt=0, restoredAt=0
        WHERE goalId=?`).run(row.goalId);
        });
    }
}
