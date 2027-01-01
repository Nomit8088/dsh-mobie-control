/**
 * CET-055 persistent ledger for dispatch origins, option pages, previews, phased intents,
 * cross-entry resource occupancy, and idempotent client operation results.
 *
 * Unlike process-local locks (`coord_resource_claim`), `dispatch_occupancy` survives restart
 * and keeps blocking conflicting writes until an in-flight or unknown intent is authoritatively
 * resolved as `not_sent` or execution-ended.
 */
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { BOT_DISPATCH_ACTUAL_MAX_INLINE, BOT_PRIVATE_MAX_LIMIT, BotError, platformCanonicalJson, sameDispatchModelChoice, } from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "./admission.js";
import { dispatchReceiptText } from "./dispatch-receipt-text.js";
const sha256 = (value) => nodeSha256Hex(Buffer.from(value));
const randomSendReqId = () => `bot_${randomBytes(16).toString("hex")}`;
const randomId = (prefix) => `${prefix}_${randomBytes(12).toString("hex")}`;
export const dispatchOwnerKey = (o) => sha256(platformCanonicalJson([o.nodeId, o.accountId, o.botId]));
export const dispatchTopicKey = (t) => sha256(platformCanonicalJson([t.threadId, t.spaceId ?? null, t.contextId ?? null]));
export const workspaceResourceKey = (hostId, workspaceId) => `workspace:${hostId}:${workspaceId}`;
export const sessionResourceKey = (hostId, sessionId) => `session:${hostId}:${sessionId}`;
const ACTIVE_OCCUPANCY_DELIVERIES = new Set(["prepared", "creating", "created", "configuring", "configured", "sending", "accepted", "unknown"]);
const EXECUTION_DONE_RESULTS = new Set(["not_sent", "cancelled", "turn_end", "succeeded", "failed", "interrupted"]);
export function currentDispatchFiles(intent) {
    return intent.freshness === "current" && intent.filesReported && intent.runId && intent.delivery === "accepted"
        ? intent.files.filter(f => f.hostId === intent.target.hostId && f.sessionId === intent.boundSessionId) : [];
}
export function dispatchDependencyMet(intent) {
    return !!intent && intent.result === "succeeded" && intent.delivery === "accepted" && intent.verification === "matched"
        && !!intent.runId && intent.completedGoalRunId === intent.runId && !!intent.evidenceRef && intent.freshness === "current";
}
function holdsExecutionOccupancy(intent) {
    if (intent.delivery === "denied")
        return false;
    if (intent.delivery === "unknown")
        return true;
    if (intent.result === "not_sent" || intent.result === "cancelled")
        return false;
    if (intent.delivery === "queued" && intent.result === "paused")
        return false;
    if (intent.delivery === "queued" && intent.result === "pending")
        return false;
    if (intent.delivery === "accepted" && EXECUTION_DONE_RESULTS.has(intent.result))
        return false;
    return ACTIVE_OCCUPANCY_DELIVERIES.has(intent.delivery);
}
export class DispatchConfigLedger {
    db;
    runInTx;
    recovering = false;
    /** Optional internal crash-injection callback for C07 tests. */
    onPhaseWrite;
    /** Optional change listener invoked synchronously after commit (never performs I/O). */
    onTaskChanged;
    constructor(db, runInTx) {
        this.db = db;
        this.runInTx = runInTx;
        db.exec(`
      CREATE TABLE IF NOT EXISTS dispatch_origin (
        origin_ref TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        data TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_origin_owner ON dispatch_origin(owner, topic_key);
      CREATE INDEX IF NOT EXISTS dispatch_origin_account ON dispatch_origin(account_id, bot_id);

      CREATE TABLE IF NOT EXISTS dispatch_option_page (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        ref_key TEXT NOT NULL,
        revision INTEGER NOT NULL,
        policy_revision INTEGER NOT NULL,
        data TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_option_account ON dispatch_option_page(account_id, bot_id);

      CREATE TABLE IF NOT EXISTS dispatch_preview (
        preview_id TEXT PRIMARY KEY,
        origin_ref TEXT NOT NULL,
        confirm_id TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        state TEXT NOT NULL,
        revision INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        data TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_preview_owner ON dispatch_preview(owner, topic_key, state);
      CREATE INDEX IF NOT EXISTS dispatch_preview_account ON dispatch_preview(account_id, bot_id);
      CREATE INDEX IF NOT EXISTS dispatch_preview_turn ON dispatch_preview(owner, topic_key, json_extract(data,'$.preview.source.turnId'))
        WHERE json_type(data,'$.plan')='object';

      CREATE TABLE IF NOT EXISTS dispatch_intent (
        dispatch_id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL UNIQUE,
        send_request_id TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        preview_id TEXT NOT NULL,
        origin_ref TEXT NOT NULL,
        host_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        bound_session_id TEXT,
        plan_item_id TEXT,
        queue_item_id TEXT,
        delivery TEXT NOT NULL,
        result TEXT NOT NULL,
        revision INTEGER NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_intent_owner ON dispatch_intent(owner, topic_key, updated_at DESC);
      CREATE INDEX IF NOT EXISTS dispatch_intent_account ON dispatch_intent(account_id, bot_id);
      CREATE INDEX IF NOT EXISTS dispatch_intent_preview ON dispatch_intent(owner, preview_id);
      CREATE INDEX IF NOT EXISTS dispatch_intent_origin ON dispatch_intent(owner, origin_ref);
      CREATE INDEX IF NOT EXISTS dispatch_intent_plan ON dispatch_intent(plan_item_id) WHERE plan_item_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS dispatch_intent_session ON dispatch_intent(owner, host_id, bound_session_id) WHERE bound_session_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS dispatch_occupancy (
        resource_key TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        dispatch_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT,
        phase TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS dispatch_operation_result (
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        namespace TEXT NOT NULL,
        client_key TEXT NOT NULL,
        digest TEXT NOT NULL,
        status TEXT NOT NULL,
        result_ref TEXT,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (owner, topic_key, namespace, client_key)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_op_account ON dispatch_operation_result(account_id, bot_id);

      CREATE TABLE IF NOT EXISTS dispatch_receipt_messages (
        message_id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        dispatch_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        milestone TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (owner, attempt_id, milestone)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS dispatch_receipt_topic ON dispatch_receipt_messages(bot_id, account_id, thread_id);

      CREATE TABLE IF NOT EXISTS assistant_turn_bindings (
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (bot_id, account_id, thread_id, message_id)
      ) STRICT;
    `);
    }
    atomic(fn) {
        if (this.runInTx)
            return this.runInTx(fn);
        if (this.db.isTransaction) {
            const sp = "sp_dispatch_cfg";
            this.db.exec(`SAVEPOINT ${sp}`);
            try {
                const result = fn();
                this.db.exec(`RELEASE SAVEPOINT ${sp}`);
                return result;
            }
            catch (error) {
                this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
                this.db.exec(`RELEASE SAVEPOINT ${sp}`);
                throw error;
            }
        }
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            this.db.exec("COMMIT");
            return result;
        }
        catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }
    assertReady() {
        if (this.recovering)
            throw new BotError("dsh/unavailable", "dispatch ledger recovering");
    }
    /**
     * Restart recovery: MUST run before opening new writes or starting the personal queue consumer.
     * Transitions in-flight creating/configuring/sending intents to unknown and rebuilds
     * persistent `dispatch_occupancy` without clearing held resources.
     */
    recoverInTx(now = Date.now()) {
        const rows = this.db.prepare("SELECT dispatch_id, data FROM dispatch_intent").all();
        let recoveredIntents = 0;
        let lockedResources = 0;
        for (const row of rows) {
            const intent = JSON.parse(row.data);
            if (intent.delivery === "accepted" && !EXECUTION_DONE_RESULTS.has(intent.result) && intent.freshness === "current") {
                intent.freshness = "stale";
                intent.revision++;
                this.writeIntentRow(intent);
            }
            if (intent.delivery === "creating" || intent.delivery === "configuring" || intent.delivery === "sending") {
                intent.delivery = "unknown";
                intent.result = "unknown";
                intent.freshness = "stale";
                intent.reasonCode = "restarted_in_flight";
                intent.revision++;
                intent.updatedAt = Math.max(intent.updatedAt, now);
                this.writeIntentRow(intent);
                recoveredIntents++;
            }
            if (intent.boundSessionId) {
                this.db.prepare("DELETE FROM dispatch_occupancy WHERE resource_key=? AND dispatch_id=?")
                    .run(workspaceResourceKey(intent.target.hostId, intent.target.workspaceId), intent.dispatchId);
            }
            if (holdsExecutionOccupancy(intent)) {
                const key = intent.boundSessionId
                    ? sessionResourceKey(intent.target.hostId, intent.boundSessionId)
                    : workspaceResourceKey(intent.target.hostId, intent.target.workspaceId);
                this.db.prepare(`INSERT INTO dispatch_occupancy(resource_key, owner, dispatch_id, attempt_id, host_id, workspace_id, session_id, phase, revision, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(resource_key) DO UPDATE SET dispatch_id=excluded.dispatch_id, attempt_id=excluded.attempt_id,
            phase=excluded.phase, revision=excluded.revision, updated_at=excluded.updated_at`)
                    .run(key, intent.owner, intent.dispatchId, intent.attemptId, intent.target.hostId, intent.target.workspaceId, intent.boundSessionId ?? null, intent.delivery, intent.revision, now);
                lockedResources++;
            }
        }
        return { recoveredIntents, lockedResources };
    }
    recover(now = Date.now()) {
        this.recovering = true;
        try {
            return this.atomic(() => this.recoverInTx(now));
        }
        finally {
            this.recovering = false;
        }
    }
    writeIntentRow(intent, ownerIdentity) {
        const existing = ownerIdentity ?? this.db.prepare("SELECT account_id, bot_id FROM dispatch_intent WHERE dispatch_id=?").get(intent.dispatchId);
        const accountId = ownerIdentity?.accountId ?? existing?.account_id ?? "";
        const botId = ownerIdentity?.botId ?? existing?.bot_id ?? "";
        this.db.prepare(`INSERT INTO dispatch_intent(
      dispatch_id, attempt_id, send_request_id, owner, account_id, bot_id, topic_key, thread_id, preview_id, origin_ref,
      host_id, workspace_id, bound_session_id, plan_item_id, queue_item_id, delivery, result, revision, data, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(dispatch_id) DO UPDATE SET
      bound_session_id=excluded.bound_session_id,
      queue_item_id=excluded.queue_item_id,
      delivery=excluded.delivery,
      result=excluded.result,
      revision=excluded.revision,
      data=excluded.data,
      updated_at=excluded.updated_at`).run(intent.dispatchId, intent.attemptId, intent.sendRequestId, intent.owner, accountId, botId, dispatchTopicKey(intent.topic), intent.topic.threadId, intent.previewId, intent.originRef, intent.target.hostId, intent.target.workspaceId, intent.boundSessionId ?? null, intent.planItemId ?? null, intent.queueItemId ?? null, intent.delivery, intent.result, intent.revision, JSON.stringify(intent), intent.createdAt, intent.updatedAt);
    }
    getOp(owner, topicKey, namespace, clientKey) {
        return this.db.prepare("SELECT digest, status, result_ref, expires_at FROM dispatch_operation_result WHERE owner=? AND topic_key=? AND namespace=? AND client_key=?")
            .get(owner, topicKey, namespace, clientKey);
    }
    putOp(ownerIdentity, owner, topic, namespace, clientKey, digest, ref, expiresAt) {
        this.db.prepare(`INSERT INTO dispatch_operation_result VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner, topic_key, namespace, client_key) DO NOTHING`)
            .run(owner, ownerIdentity.accountId, ownerIdentity.botId, dispatchTopicKey(topic), topic.threadId, namespace, clientKey, digest, "recorded", JSON.stringify(ref), expiresAt);
    }
    lookup(owner, topic, namespace, clientKey) {
        const row = this.getOp(dispatchOwnerKey(owner), dispatchTopicKey(topic), namespace, clientKey);
        if (!row || !row.result_ref)
            return null;
        return JSON.parse(row.result_ref);
    }
    saveOrigin(owner, operationId, argsDigest, origin, now) {
        this.assertReady();
        const ok = dispatchOwnerKey(owner);
        const tk = dispatchTopicKey(origin.topic);
        return this.atomic(() => {
            const prior = this.getOp(ok, tk, "origin", operationId);
            if (prior) {
                if (prior.digest !== argsDigest)
                    throw new BotError("private/conflict");
                const ref = prior.result_ref ? JSON.parse(prior.result_ref) : null;
                if (ref?.kind === "origin") {
                    const found = this.getOrigin(owner, ref.originRef);
                    if (found)
                        return found;
                }
                throw new BotError("private/stale");
            }
            this.db.prepare("INSERT INTO dispatch_origin VALUES (?,?,?,?,?,?,?,?)")
                .run(origin.originRef, ok, owner.accountId, owner.botId, tk, origin.topic.threadId, JSON.stringify(origin), origin.expiresAt);
            this.putOp(owner, ok, origin.topic, "origin", operationId, argsDigest, { kind: "origin", originRef: origin.originRef, originRevision: origin.revision }, Math.max(origin.expiresAt, now + 86_400_000));
            return origin;
        });
    }
    getOrigin(owner, originRef) {
        const row = this.db.prepare("SELECT data FROM dispatch_origin WHERE origin_ref=? AND owner=?")
            .get(originRef, dispatchOwnerKey(owner));
        return row ? JSON.parse(row.data) : null;
    }
    updateOrigin(origin) {
        this.db.prepare("UPDATE dispatch_origin SET data=?, expires_at=? WHERE origin_ref=? AND owner=?")
            .run(JSON.stringify(origin), origin.expiresAt, origin.originRef, origin.owner);
    }
    saveOptionPage(owner, refKey, revision, policyRevision, page, expiresAt) {
        const id = sha256(platformCanonicalJson([refKey, revision]));
        this.db.prepare(`INSERT INTO dispatch_option_page VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data, expires_at=excluded.expires_at, policy_revision=excluded.policy_revision`)
            .run(id, dispatchOwnerKey(owner), owner.accountId, owner.botId, refKey, revision, policyRevision, JSON.stringify(page), expiresAt);
    }
    findOptionRef(owner, refKey, revision, policyRevision, targetRef, now) {
        const id = sha256(platformCanonicalJson([refKey, revision]));
        const row = this.db.prepare("SELECT policy_revision, expires_at, data FROM dispatch_option_page WHERE id=? AND owner=?")
            .get(id, dispatchOwnerKey(owner));
        if (!row || row.policy_revision !== policyRevision || row.expires_at <= now)
            return null;
        const page = JSON.parse(row.data);
        return page.items.find(item => item.kind === "target" && item.targetRef === targetRef) ?? null;
    }
    savePreview(owner, operationId, argsDigest, entry, now) {
        this.assertReady();
        const ok = dispatchOwnerKey(owner);
        const tk = dispatchTopicKey(entry.topic);
        return this.atomic(() => {
            if (operationId && argsDigest) {
                const prior = this.getOp(ok, tk, "prepare", operationId);
                if (prior) {
                    if (prior.digest !== argsDigest)
                        throw new BotError("private/conflict");
                    const ref = prior.result_ref ? JSON.parse(prior.result_ref) : null;
                    if (ref?.kind === "preview") {
                        const found = this.getPreview(owner, ref.previewId);
                        if (found)
                            return found;
                    }
                    throw new BotError("private/stale");
                }
            }
            const origin = this.getOrigin(owner, entry.preview.originRef);
            if (!origin || origin.state !== "active" || origin.expiresAt <= now)
                throw new BotError("confirm/expired");
            if (origin.previewId && origin.previewId !== entry.preview.previewId)
                throw new BotError("private/conflict");
            entry.previewDigest = sha256(JSON.stringify(entry.preview));
            this.db.prepare(`INSERT INTO dispatch_preview VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
                .run(entry.preview.previewId, entry.preview.originRef, entry.preview.confirmId, ok, owner.accountId, owner.botId, tk, entry.topic.threadId, entry.state, entry.preview.revision, entry.preview.expiresAt, JSON.stringify(entry));
            origin.previewId = entry.preview.previewId;
            if (entry.preview.executeBy !== undefined) {
                if (origin.executeBy !== undefined && entry.preview.executeBy > origin.executeBy) {
                    throw new BotError("protocol/args-invalid");
                }
                if (origin.executeBy === undefined)
                    origin.executeBy = entry.preview.executeBy;
            }
            origin.revision++;
            this.updateOrigin(origin);
            if (operationId && argsDigest) {
                this.putOp(owner, ok, entry.topic, "prepare", operationId, argsDigest, { kind: "preview", previewId: entry.preview.previewId }, Math.max(entry.preview.expiresAt, now + 86_400_000));
            }
            return entry;
        });
    }
    getPreview(owner, previewId) {
        const row = this.db.prepare("SELECT data FROM dispatch_preview WHERE preview_id=? AND owner=?")
            .get(previewId, dispatchOwnerKey(owner));
        return row ? JSON.parse(row.data) : null;
    }
    getPreviewByConfirmId(owner, confirmId) {
        const row = this.db.prepare("SELECT data FROM dispatch_preview WHERE confirm_id=? AND owner=?")
            .get(confirmId, dispatchOwnerKey(owner));
        return row ? JSON.parse(row.data) : null;
    }
    getLatestPendingPreview(owner, topic, now, includePlans = false) {
        const row = this.db.prepare(`SELECT data FROM dispatch_preview
      WHERE owner=? AND topic_key=? AND ((state='pending' AND expires_at > ?)
        OR (? AND state='planned' AND COALESCE(json_extract(data,'$.plan.grant.executeBy'),expires_at)>?))
      ORDER BY rowid DESC LIMIT 1`)
            .get(dispatchOwnerKey(owner), dispatchTopicKey(topic), now, Number(includePlans), now);
        return row ? JSON.parse(row.data) : null;
    }
    pendingPage(owner, topic, cursor, now, visible) {
        const key = dispatchOwnerKey(owner), tk = dispatchTopicKey(topic);
        const start = cursor ? this.db.prepare(`SELECT rowid FROM dispatch_preview WHERE owner=? AND topic_key=? AND preview_id=?`)
            .get(key, tk, cursor)?.rowid : Number.MAX_SAFE_INTEGER;
        if (!start)
            throw new BotError("private/stale");
        const entries = [];
        const accessible = new Map();
        for (const row of this.db.prepare(`SELECT data FROM dispatch_preview WHERE owner=? AND topic_key=? AND rowid<?
      AND state IN ('pending','planned') AND COALESCE(json_extract(data,'$.plan.grant.executeBy'),expires_at)>?
      ORDER BY rowid DESC`).iterate(key, tk, start, now)) {
            const entry = JSON.parse(String(row.data));
            const { previewId, source: { turnId } } = entry.preview;
            if (entry.originalWork || !visible(entry))
                continue;
            if (entry.plan) {
                // A mixed plan must disappear as a unit on revocation. Never expose a renumbered subset.
                if (!accessible.has(turnId))
                    accessible.set(turnId, this.planRows(owner, topic, turnId).every(item => visible(item.entry)));
                if (!accessible.get(turnId))
                    continue;
            }
            const origin = this.getOrigin(owner, entry.preview.originRef);
            if (!origin || origin.state !== "active" || origin.previewId !== previewId)
                continue;
            if (entries.length === BOT_PRIVATE_MAX_LIMIT)
                return { schemaVersion: 1, entries, nextCursor: entries.at(-1).previewId };
            entries.push({ previewId, turnId, originRevision: origin.revision, state: entry.plan?.grant ? "waiting" : "pending" });
        }
        return { schemaVersion: 1, entries };
    }
    savePlan(owner, rows, now) {
        this.atomic(() => {
            const first = rows[0].entry;
            if (this.planRows(owner, first.topic, first.preview.source.turnId).length)
                throw new BotError("private/conflict");
            for (const { origin, entry } of rows) {
                this.saveOrigin(owner, origin.originRef, sha256(origin.originRef), origin, now);
                this.savePreview(owner, undefined, undefined, entry, now);
            }
        });
    }
    planRows(owner, topic, turnId) {
        return this.db.prepare(`SELECT p.data AS preview, i.data AS intent FROM dispatch_preview p
      LEFT JOIN dispatch_intent i ON p.owner=i.owner AND p.preview_id=i.preview_id AND p.topic_key=i.topic_key
      WHERE p.owner=? AND p.topic_key=? AND json_type(p.data,'$.plan')='object'
        AND json_extract(p.data,'$.preview.source.turnId')=? ORDER BY p.rowid`)
            .all(dispatchOwnerKey(owner), dispatchTopicKey(topic), turnId).map(row => ({
            entry: JSON.parse(String(row.preview)),
            intent: row.intent ? JSON.parse(String(row.intent)) : undefined,
        }));
    }
    waitingPlans(owner, actor, now) {
        return this.db.prepare(`SELECT DISTINCT p.thread_id, json_extract(p.data,'$.preview.source.turnId') AS turn_id
      FROM dispatch_preview p LEFT JOIN dispatch_intent i ON p.owner=i.owner AND p.preview_id=i.preview_id AND p.topic_key=i.topic_key
      WHERE p.owner=? AND json_extract(p.data,'$.plan.grant.actor')=? AND json_extract(p.data,'$.plan.grant.executeBy')>?
        AND (p.state='planned' OR (p.state='claimed' AND (i.delivery='unknown' OR
          (i.delivery='accepted' AND i.result IN ('pending','running','needs_user'))))) LIMIT 50`).all(dispatchOwnerKey(owner), actor, now)
            .map(row => ({ threadId: String(row.thread_id), turnId: String(row.turn_id) }));
    }
    planView(owner, topic, turnId, now, visible, operationId) {
        const rows = this.planRows(owner, topic, turnId);
        const op = operationId && this.lookup(owner, topic, "control", operationId);
        return {
            schemaVersion: 1, turnId, paused: !!rows[0]?.entry.plan.paused,
            revision: rows.reduce((n, { entry }) => n + entry.plan.version + entry.preview.revision, 1),
            ...(operationId && { operationRecorded: !!op && op.kind === "preview" && op.previewId === rows[0]?.entry.preview.previewId }),
            items: rows.map(({ entry, intent }) => {
                if (!visible(entry))
                    throw new BotError("permission/denied");
                const { plan, preview } = entry;
                const common = { previewId: preview.previewId, title: plan.title, dependsOn: plan.dependsOn };
                if (intent)
                    return { ...common, state: "submitted", dispatchId: intent.dispatchId, attemptId: intent.attemptId };
                if (entry.state === "claimed")
                    throw new BotError("private/stale");
                return { ...common, state: entry.state === "cancelled" ? "cancelled"
                        : (plan.grant?.executeBy ?? preview.expiresAt) <= now ? "expired" : plan.grant ? "waiting" : "pending" };
            }),
        };
    }
    /** Record the entire user selection before scheduling any work, including independent roots. */
    controlPlan(owner, args, actor, executeBy, now, visible, verify) {
        this.assertReady();
        return this.atomic(() => {
            const { turnId, operationId, action } = args;
            const key = dispatchOwnerKey(owner), digest = sha256(platformCanonicalJson(args));
            const prior = this.getOp(key, dispatchTopicKey(args), "control", operationId);
            if (prior) {
                if (prior.digest !== digest)
                    throw new BotError("private/conflict");
                return false;
            }
            const view = this.planView(owner, args, turnId, now, visible);
            if (!view.items.length)
                throw new BotError("confirm/not-found");
            if (view.revision !== args.expectedRevision)
                throw new BotError("private/stale");
            if (action === "authorize" && view.paused)
                throw new BotError("private/stale");
            const rows = this.planRows(owner, args, turnId);
            const first = rows[0].entry;
            const save = (entry) => {
                entry.plan.version++;
                entry.updatedAt = now;
                this.db.prepare("UPDATE dispatch_preview SET state=?, data=? WHERE owner=? AND preview_id=?")
                    .run(entry.state, JSON.stringify(entry), key, entry.preview.previewId);
            };
            if (!("items" in args) && !("previewIds" in args)) {
                first.plan.paused = action === "pause";
                save(first);
            }
            else {
                const ids = "items" in args ? args.items.map(item => item.previewId) : args.previewIds;
                for (const id of ids) {
                    const index = view.items.findIndex(item => item.previewId === id);
                    if (index < 0)
                        throw new BotError("confirm/not-found");
                    const { entry } = rows[index];
                    if (entry.state !== "planned" || view.items[index]?.state !== (action === "withdraw" ? "waiting" : "pending")) {
                        throw new BotError("confirm/already-consumed");
                    }
                    if (action === "authorize") {
                        const item = args.items.find(a => a.previewId === id);
                        verify(entry, item);
                        entry.plan.grant = { ...item, operationId: randomId("plan"), actor, executeBy };
                    }
                    else if (action === "withdraw") {
                        delete entry.plan.grant;
                    }
                    else {
                        const origin = this.getOrigin(owner, entry.preview.originRef);
                        if (!origin || origin.state !== "active")
                            throw new BotError("private/stale");
                        origin.state = "cancelled";
                        origin.instruction = "";
                        origin.revision++;
                        this.updateOrigin(origin);
                        entry.state = "cancelled";
                        entry.preview = { ...entry.preview, instruction: "已取消", ready: false };
                    }
                    save(entry);
                }
            }
            this.putOp(owner, key, first.topic, "control", operationId, digest, { kind: "preview", previewId: first.preview.previewId }, now + 7 * 86_400_000);
            return true;
        });
    }
    pendingWorkPreviews(owner, threadId, now, previewId) {
        return this.db.prepare(`SELECT data FROM dispatch_preview WHERE owner=? AND topic_key=? AND thread_id=?
      AND state='pending' AND expires_at>? AND (? IS NULL OR preview_id=?)
      AND preview_id=json_extract(data,'$.preview.previewId') AND origin_ref=json_extract(data,'$.preview.originRef')
      AND confirm_id=json_extract(data,'$.preview.confirmId') AND revision=json_extract(data,'$.preview.revision')
      AND expires_at=json_extract(data,'$.preview.expiresAt')`)
            .all(dispatchOwnerKey(owner), dispatchTopicKey({ threadId }), threadId, now, previewId ?? null, previewId ?? null)
            .map(row => JSON.parse(String(row.data)));
    }
    cancelPendingPreviewsForTopic(owner, topic, now, canReplace) {
        this.assertReady();
        const ok = dispatchOwnerKey(owner);
        const tk = dispatchTopicKey(topic);
        return this.atomic(() => {
            const rows = this.db.prepare(`SELECT preview_id, origin_ref, data FROM dispatch_preview
        WHERE owner=? AND topic_key=? AND state='pending'`)
                .all(ok, tk);
            let count = 0;
            for (const row of rows) {
                const entry = JSON.parse(row.data);
                if (!canReplace(entry))
                    continue;
                entry.state = "cancelled";
                entry.updatedAt = now;
                entry.preview = { ...entry.preview, instruction: "已取消", ready: false };
                this.db.prepare("UPDATE dispatch_preview SET state='cancelled', data=? WHERE preview_id=? AND owner=?")
                    .run(JSON.stringify(entry), row.preview_id, ok);
                const origin = this.getOrigin(owner, row.origin_ref);
                if (origin && origin.state === "active") {
                    origin.state = "cancelled";
                    origin.instruction = "";
                    origin.revision++;
                    this.updateOrigin(origin);
                }
                count++;
            }
            return count;
        });
    }
    revisePreview(owner, topic, previewId, operationId, argsDigest, expectedRevision, now, updater) {
        this.assertReady();
        const ok = dispatchOwnerKey(owner);
        const tk = dispatchTopicKey(topic);
        return this.atomic(() => {
            const prior = this.getOp(ok, tk, "revise", operationId);
            if (prior) {
                if (prior.digest !== argsDigest)
                    throw new BotError("private/conflict");
                const found = this.getPreview(owner, previewId);
                if (!found)
                    throw new BotError("private/stale");
                return found;
            }
            const current = this.getPreview(owner, previewId);
            if (!current || dispatchTopicKey(current.topic) !== tk)
                throw new BotError("confirm/not-found");
            if (current.originalWork)
                throw new BotError("confirm/mismatch");
            if (current.state !== "pending" && (current.state !== "planned" || current.plan?.grant))
                throw new BotError("confirm/already-consumed");
            if (current.plan && this.planRows(owner, topic, current.preview.source.turnId)
                .some(({ entry }) => entry.plan.grant && entry.plan.dependsOn.includes(previewId)))
                throw new BotError("private/conflict");
            if (current.preview.expiresAt <= now) {
                current.state = "expired";
                this.db.prepare("UPDATE dispatch_preview SET state='expired', data=? WHERE preview_id=?").run(JSON.stringify(current), previewId);
                throw new BotError("confirm/expired");
            }
            if (current.preview.revision !== expectedRevision)
                throw new BotError("private/stale");
            if (current.previewDigest && current.previewDigest !== sha256(JSON.stringify(current.preview))) {
                // A legacy preview may have had its lifetime shortened. Only a new revision can use it.
                const row = this.db.prepare("SELECT expires_at FROM dispatch_preview WHERE preview_id=? AND owner=?")
                    .get(previewId, ok);
                if (current.preview.expiresAt >= row.expires_at
                    || current.previewDigest !== sha256(JSON.stringify({ ...current.preview, expiresAt: row.expires_at }))) {
                    throw new BotError("confirm/mismatch");
                }
            }
            const next = updater(structuredClone(current));
            const origin = this.getOrigin(owner, current.preview.originRef);
            if (next.preview.instruction !== current.preview.instruction) {
                if (!origin || origin.state !== "active" || (origin.kind !== "message" && origin.kind !== "direct")
                    || current.preview.target.route !== "ordinary" || origin.replaceItemId || next.preview.instructionDigest !== sha256(next.preview.instruction)) {
                    throw new BotError("confirm/mismatch");
                }
                origin.instruction = next.preview.instruction;
                origin.instructionDigest = next.preview.instructionDigest;
                // Preserve the original message revocation guard, but never enqueue edited text as verbatim input.
                origin.edited = true;
                origin.revision++;
                this.updateOrigin(origin);
            }
            // Modifying options NEVER extends preview expiresAt or personal executeBy!
            if (next.preview.expiresAt > current.preview.expiresAt)
                throw new BotError("protocol/args-invalid");
            if (next.preview.executeBy !== undefined) {
                if (origin?.executeBy !== undefined && next.preview.executeBy > origin.executeBy) {
                    throw new BotError("protocol/args-invalid");
                }
                if (current.preview.executeBy !== undefined && next.preview.executeBy > current.preview.executeBy) {
                    throw new BotError("protocol/args-invalid");
                }
                if (origin && origin.executeBy === undefined) {
                    origin.executeBy = next.preview.executeBy;
                    this.updateOrigin(origin);
                }
            }
            next.preview = { ...next.preview, revision: current.preview.revision + 1 };
            next.previewDigest = sha256(JSON.stringify(next.preview));
            next.updatedAt = now;
            this.db.prepare("UPDATE dispatch_preview SET revision=?, data=?, expires_at=? WHERE preview_id=?")
                .run(next.preview.revision, JSON.stringify(next), next.preview.expiresAt, previewId);
            this.putOp(owner, ok, topic, "revise", operationId, argsDigest, { kind: "preview", previewId }, Math.max(next.preview.expiresAt, now + 86_400_000));
            return next;
        });
    }
    /**
     * Single atomic claim transaction shared across ordinary, plan, detached, and personal entries.
     */
    confirmAtomic(params) {
        this.assertReady();
        const ok = dispatchOwnerKey(params.owner);
        const tk = dispatchTopicKey(params.topic);
        return this.atomic(() => {
            const prior = this.getOp(ok, tk, "confirm", params.operationId);
            if (prior) {
                if (prior.digest !== params.argsDigest)
                    throw new BotError("private/conflict");
                const ref = prior.result_ref ? JSON.parse(prior.result_ref) : null;
                if (ref?.kind === "task") {
                    const found = this.getIntentByIds(params.owner, ref.dispatchId, ref.attemptId);
                    if (found) {
                        const origin = this.getOrigin(params.owner, found.originRef);
                        return { intent: found, origin, replayed: true };
                    }
                }
                throw new BotError("private/stale");
            }
            const entry = this.getPreview(params.owner, params.previewId);
            if (!entry || dispatchTopicKey(entry.topic) !== tk)
                throw new BotError("confirm/not-found");
            if (entry.preview.confirmId !== params.confirmId)
                throw new BotError("confirm/mismatch");
            if (entry.state === "cancelled")
                throw new BotError("confirm/closed");
            const grant = entry.plan?.grant;
            if (entry.plan || params.planActor) {
                if (entry.state !== "planned" || !grant || !params.planActor || grant.actor !== params.planActor
                    || grant.operationId !== params.operationId || grant.bindingDigest !== params.bindingDigest
                    || grant.expectedRevision !== params.expectedRevision || grant.confirmId !== params.confirmId
                    || entry.preview.target.route !== "ordinary" || !sameDispatchModelChoice(grant.choice, params.choice))
                    throw new BotError("confirm/mismatch");
                const rows = this.planRows(params.owner, params.topic, entry.preview.source.turnId);
                if (rows[0]?.entry.plan.paused || !entry.plan?.dependsOn.every(id => {
                    const previous = rows.find(r => r.entry.preview.previewId === id)?.intent;
                    return dispatchDependencyMet(previous);
                }))
                    throw new BotError("turn/busy");
            }
            else if (entry.state !== "pending")
                throw new BotError("confirm/already-consumed");
            if ((grant?.executeBy ?? entry.preview.expiresAt) <= params.now) {
                entry.state = "expired";
                this.db.prepare("UPDATE dispatch_preview SET state='expired', data=? WHERE preview_id=?").run(JSON.stringify(entry), params.previewId);
                throw new BotError("confirm/expired");
            }
            if (entry.preview.revision !== params.expectedRevision)
                throw new BotError("private/stale");
            if (entry.preview.bindingDigest !== params.bindingDigest)
                throw new BotError("confirm/mismatch");
            if (entry.previewDigest && entry.previewDigest !== sha256(JSON.stringify(entry.preview)))
                throw new BotError("confirm/mismatch");
            if (!entry.preview.ready || !entry.preview.choice || !sameDispatchModelChoice(entry.preview.choice, params.choice)) {
                throw new BotError("dsh/target-changed");
            }
            if (entry.preview.needsSecondCheck && params.secondCheckConfirmed !== true) {
                throw new BotError("confirm/mismatch");
            }
            const origin = this.getOrigin(params.owner, entry.preview.originRef);
            if (!origin || origin.state !== "active")
                throw new BotError("confirm/closed");
            if ((grant?.executeBy ?? origin.expiresAt) <= params.now)
                throw new BotError("confirm/expired");
            if (entry.preview.target.route === "personal") {
                const effectiveCeiling = origin.executeBy ?? entry.preview.executeBy;
                if (!entry.preview.executeBy || !effectiveCeiling || entry.preview.executeBy > effectiveCeiling || entry.preview.executeBy <= params.now || !entry.preview.humanSource) {
                    throw new BotError("confirm/expired");
                }
            }
            params.extraCheck?.(origin, entry);
            // Resource occupancy check (exempt only when rechecking the exact same waiting/paused item).
            const { target } = entry.preview;
            // Binding a new session moves the workspace lock. The original create is still
            // in flight until send has a known outcome, including across process restarts.
            if (target.route === "ordinary" && this.unsettled(params.owner, params.topic, target)) {
                throw new BotError("turn/busy", "previous delivery needs verification");
            }
            const resourceKey = target.mode === "continue"
                ? sessionResourceKey(target.hostId, target.sessionId)
                : workspaceResourceKey(target.hostId, target.workspaceId);
            const occupied = this.db.prepare("SELECT dispatch_id, attempt_id, owner FROM dispatch_occupancy WHERE resource_key=?").get(resourceKey);
            if (occupied && !(origin.kind === "recheck" && occupied.dispatch_id === origin.recheckDispatchId)) {
                throw new BotError("turn/busy", "target resource has an active or unverified dispatch");
            }
            const dispatchId = origin.kind === "recheck" && origin.recheckDispatchId
                ? origin.recheckDispatchId
                : randomId("dp");
            const attemptId = randomId("att");
            const sendRequestId = randomSendReqId();
            // If rechecking an existing personal item, close the superseded waiting/paused intent cleanly.
            if (origin.kind === "recheck" && origin.recheckDispatchId) {
                const old = this.getIntentByIds(params.owner, origin.recheckDispatchId, origin.recheckAttemptId ?? "");
                if (!old || old.delivery === "accepted" || old.delivery === "sending" || old.delivery === "unknown") {
                    throw new BotError("dsh/target-changed");
                }
                old.result = "cancelled";
                old.reasonCode = "rechecked_superseded";
                old.revision++;
                old.updatedAt = Math.max(old.updatedAt, params.now);
                this.writeIntentRow(old, params.owner);
            }
            const effectiveDispatchId = origin.kind === "recheck" ? randomId("dp") : dispatchId;
            const intent = {
                dispatchId: effectiveDispatchId,
                attemptId,
                sendRequestId,
                owner: ok,
                topic: entry.topic,
                route: target.route,
                source: entry.preview.source,
                confirmId: entry.preview.confirmId,
                previewId: entry.preview.previewId,
                originRef: entry.preview.originRef,
                ...(origin.planGoalId ? { planGoalId: origin.planGoalId } : {}),
                ...(origin.planItemId ? { planItemId: origin.planItemId } : {}),
                ...(origin.replaceItemId ? { queueItemId: origin.replaceItemId } : {}),
                target,
                hostName: entry.preview.hostName,
                workspaceName: entry.preview.workspaceName,
                ...(entry.preview.sessionName ? { sessionName: entry.preview.sessionName } : {}),
                origin: entry.preview.catalog.origin,
                title: params.title,
                ...(target.mode === "continue" ? { boundSessionId: target.sessionId } : {}),
                requested: entry.preview.choice,
                actual: [],
                actualTruncated: false,
                verification: "pending",
                delivery: "prepared",
                result: "pending",
                bindingDigest: entry.preview.bindingDigest,
                catalogRevision: entry.preview.catalog.catalogRevision,
                configRevision: entry.preview.catalog.configRevision,
                instructionDigest: entry.preview.instructionDigest,
                executeBy: grant?.executeBy ?? entry.preview.executeBy ?? entry.preview.expiresAt,
                originRevision: origin.revision,
                sourceRevision: entry.preview.source.sourceRevision,
                revision: 1,
                freshness: "current",
                files: [],
                ...(entry.preview.humanSource ? { humanSource: entry.preview.humanSource } : {}),
                createdAt: params.now,
                updatedAt: params.now,
            };
            entry.state = "claimed";
            if (entry.plan)
                entry.plan.version++;
            entry.updatedAt = params.now;
            this.db.prepare("UPDATE dispatch_preview SET state='claimed', data=? WHERE preview_id=?").run(JSON.stringify(entry), params.previewId);
            origin.state = "claimed";
            origin.revision++;
            this.updateOrigin(origin);
            this.writeIntentRow(intent, params.owner);
            if (target.route === "ordinary") {
                this.db.prepare(`INSERT INTO dispatch_occupancy VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(resource_key) DO UPDATE SET dispatch_id=excluded.dispatch_id, attempt_id=excluded.attempt_id,
            phase=excluded.phase, revision=excluded.revision, updated_at=excluded.updated_at`)
                    .run(resourceKey, ok, intent.dispatchId, intent.attemptId, target.hostId, target.workspaceId, target.mode === "continue" ? target.sessionId : null, "prepared", intent.revision, params.now);
            }
            this.putOp(params.owner, ok, params.topic, "confirm", params.operationId, params.argsDigest, { kind: "task", dispatchId: intent.dispatchId, attemptId: intent.attemptId }, params.now + 7 * 86_400_000);
            params.onClaimed?.(intent, origin);
            this.onTaskChanged?.(intent);
            return { intent, origin, replayed: false };
        });
    }
    dismissAtomic(params) {
        this.assertReady();
        const ok = dispatchOwnerKey(params.owner);
        const tk = dispatchTopicKey(params.topic);
        return this.atomic(() => {
            const prior = this.getOp(ok, tk, "dismiss", params.operationId);
            if (prior) {
                if (prior.digest !== params.argsDigest)
                    throw new BotError("private/conflict");
                const ref = prior.result_ref ? JSON.parse(prior.result_ref) : null;
                if (ref?.kind === "dismissed")
                    return { state: "cancelled" };
                if (ref?.kind === "task")
                    return { state: "already_claimed", dispatchId: ref.dispatchId, attemptId: ref.attemptId };
                throw new BotError("private/stale");
            }
            if (params.previewId) {
                const entry = this.getPreview(params.owner, params.previewId);
                if (!entry || dispatchTopicKey(entry.topic) !== tk)
                    throw new BotError("confirm/not-found");
                if (entry.state === "claimed") {
                    const intent = this.db.prepare("SELECT dispatch_id, attempt_id FROM dispatch_intent WHERE owner=? AND preview_id=? ORDER BY created_at DESC LIMIT 1")
                        .get(ok, params.previewId);
                    const res = { state: "already_claimed", ...(intent ? { dispatchId: intent.dispatch_id, attemptId: intent.attempt_id } : {}) };
                    if (intent)
                        this.putOp(params.owner, ok, params.topic, "dismiss", params.operationId, params.argsDigest, { kind: "task", dispatchId: intent.dispatch_id, attemptId: intent.attempt_id }, params.now + 86_400_000);
                    return res;
                }
                if (entry.state === "planned")
                    throw new BotError("confirm/mismatch");
                if (entry.state !== "pending")
                    return { state: "cancelled" };
                if (entry.preview.revision !== params.expectedRevision)
                    throw new BotError("private/stale");
                entry.state = "cancelled";
                entry.updatedAt = params.now;
                // Destroy temporary instruction text from cancelled preview.
                entry.preview = { ...entry.preview, instruction: "已取消", ready: false };
                this.db.prepare("UPDATE dispatch_preview SET state='cancelled', data=? WHERE preview_id=?").run(JSON.stringify(entry), params.previewId);
                const origin = this.getOrigin(params.owner, entry.preview.originRef);
                if (origin && origin.state === "active") {
                    origin.state = "cancelled";
                    origin.instruction = "";
                    origin.revision++;
                    this.updateOrigin(origin);
                    params.onCancelled?.(origin, entry);
                }
                this.putOp(params.owner, ok, params.topic, "dismiss", params.operationId, params.argsDigest, { kind: "dismissed", originRef: entry.preview.originRef, previewId: params.previewId }, params.now + 86_400_000);
                return { state: "cancelled" };
            }
            const origin = params.originRef ? this.getOrigin(params.owner, params.originRef) : null;
            if (!origin || dispatchTopicKey(origin.topic) !== tk)
                throw new BotError("confirm/not-found");
            if (origin.state === "claimed") {
                const intent = this.db.prepare("SELECT dispatch_id, attempt_id FROM dispatch_intent WHERE owner=? AND origin_ref=? ORDER BY created_at DESC LIMIT 1")
                    .get(ok, origin.originRef);
                return { state: "already_claimed", ...(intent ? { dispatchId: intent.dispatch_id, attemptId: intent.attempt_id } : {}) };
            }
            if (origin.previewId)
                throw new BotError("private/stale");
            if (origin.revision !== params.expectedRevision)
                throw new BotError("private/stale");
            origin.state = "cancelled";
            origin.instruction = "";
            origin.revision++;
            this.updateOrigin(origin);
            this.putOp(params.owner, ok, params.topic, "dismiss", params.operationId, params.argsDigest, { kind: "dismissed", originRef: origin.originRef }, params.now + 86_400_000);
            params.onCancelled?.(origin);
            return { state: "cancelled" };
        });
    }
    bindSessionAtomic(owner, dispatchId, sessionId, boundConfigRevision, now) {
        const out = this.atomic(() => {
            const intent = this.getIntentByDispatch(owner, dispatchId);
            if (!intent)
                throw new BotError("private/stale");
            if (intent.boundSessionId && intent.boundSessionId !== sessionId)
                throw new BotError("private/conflict");
            const oldKey = workspaceResourceKey(intent.target.hostId, intent.target.workspaceId);
            const newKey = sessionResourceKey(intent.target.hostId, sessionId);
            intent.boundSessionId = sessionId;
            intent.boundConfigRevision = boundConfigRevision;
            intent.delivery = intent.delivery === "creating" || intent.delivery === "prepared" ? "created" : intent.delivery;
            intent.revision++;
            intent.updatedAt = now;
            this.writeIntentRow(intent);
            const held = this.db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE resource_key=?").get(oldKey);
            if (held?.dispatch_id === dispatchId) {
                this.db.prepare("DELETE FROM dispatch_occupancy WHERE resource_key=? AND dispatch_id=?").run(oldKey, dispatchId);
            }
            if (holdsExecutionOccupancy(intent)) {
                const holder = this.db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE resource_key=?").get(newKey);
                if (holder && holder.dispatch_id !== intent.dispatchId) {
                    throw new BotError("turn/busy", "target session occupied by another unresolved dispatch");
                }
                this.db.prepare(`INSERT INTO dispatch_occupancy VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(resource_key) DO UPDATE SET attempt_id=excluded.attempt_id,
            session_id=excluded.session_id, phase=excluded.phase, revision=excluded.revision, updated_at=excluded.updated_at
          WHERE dispatch_occupancy.dispatch_id=excluded.dispatch_id`)
                    .run(newKey, intent.owner, intent.dispatchId, intent.attemptId, intent.target.hostId, intent.target.workspaceId, sessionId, intent.delivery, intent.revision, now);
            }
            this.onTaskChanged?.(intent);
            return intent;
        });
        this.onPhaseWrite?.("session_bound", dispatchId);
        return out;
    }
    updateIntentPhase(owner, dispatchId, patch, now) {
        const out = this.atomic(() => {
            const intent = this.getIntentByDispatch(owner, dispatchId);
            if (!intent)
                throw new BotError("private/stale");
            // The host's inspection revision and clock are independent of the local card revision.
            if (patch.inspectRevision !== undefined && intent.inspectRevision !== undefined
                && (patch.inspectRevision < intent.inspectRevision || (patch.verifiedAt ?? 0) < (intent.inspectObservedAt ?? 0)))
                return intent;
            const prevObservedAt = intent.inspectObservedAt;
            if (patch.verifiedAt !== undefined)
                intent.inspectObservedAt = patch.verifiedAt;
            const changedRun = !!intent.runId && !!patch.runId && patch.runId !== intent.runId;
            const regressesDelivery = intent.delivery === "accepted" && patch.delivery && patch.delivery !== "accepted";
            const regressesResult = !changedRun && EXECUTION_DONE_RESULTS.has(intent.result) && patch.result && patch.result !== intent.result
                && (intent.result !== "turn_end" || !EXECUTION_DONE_RESULTS.has(patch.result));
            if (regressesDelivery || regressesResult) {
                if (patch.inspectRevision === undefined)
                    return intent;
                // A weaker probe cannot undo the last verified outcome or refresh its files.
                patch = { inspectRevision: patch.inspectRevision, freshness: "stale", filesReported: false, files: [] };
            }
            const semantic = () => platformCanonicalJson({
                delivery: intent.delivery,
                result: intent.result,
                applied: intent.applied ?? null,
                actual: intent.actual,
                actualTruncated: intent.actualTruncated,
                verification: intent.verification,
                runId: intent.runId ?? null,
                taskId: intent.taskId ?? null,
                evidenceRef: intent.evidenceRef ?? null,
                completedGoalRunId: intent.completedGoalRunId ?? null,
                reasonCode: intent.reasonCode ?? null,
                freshness: intent.freshness,
                progress: intent.progress ?? null,
                filesReported: intent.filesReported ?? false,
                files: intent.files,
                queueItemId: intent.queueItemId ?? null,
                queueRevision: intent.queueRevision ?? null,
                boundSessionId: intent.boundSessionId ?? null,
                boundConfigRevision: intent.boundConfigRevision ?? null,
            });
            const beforeSemantic = semantic();
            const prevVerifiedAt = intent.verifiedAt, prevInspectRevision = intent.inspectRevision;
            if (changedRun) {
                intent.actual = [];
                intent.actualTruncated = false;
                delete intent.evidenceRef;
                delete intent.completedGoalRunId;
                delete intent.receiptMessageId;
                delete intent.progress;
                intent.files = [];
                intent.filesReported = false;
                intent.verification = "pending";
            }
            if (intent.route === "ordinary" && intent.delivery === "unknown" && patch.delivery === "accepted")
                intent.recoveredDelivery = true;
            if (patch.boundSessionId && patch.boundSessionId !== intent.boundSessionId) {
                if (intent.boundSessionId)
                    throw new BotError("private/conflict");
                // A lost create reply can first bind the session during a read-only inspection.
                this.db.prepare("DELETE FROM dispatch_occupancy WHERE resource_key=? AND dispatch_id=?")
                    .run(workspaceResourceKey(intent.target.hostId, intent.target.workspaceId), intent.dispatchId);
            }
            Object.assign(intent, patch);
            if (patch.actual)
                intent.actual = patch.actual.slice(0, BOT_DISPATCH_ACTUAL_MAX_INLINE);
            if (intent.result === "succeeded" && (intent.delivery !== "accepted" || intent.verification !== "matched" || !intent.runId || !intent.evidenceRef || !intent.actual.length)) {
                intent.result = "turn_end";
            }
            // Avoid revision churn and changed -> inspect -> changed loops on identical observations.
            if (beforeSemantic === semantic()) {
                if (intent.verifiedAt !== prevVerifiedAt || intent.inspectRevision !== prevInspectRevision || intent.inspectObservedAt !== prevObservedAt) {
                    this.writeIntentRow(intent);
                }
                return intent;
            }
            intent.revision++;
            intent.updatedAt = Math.max(intent.updatedAt, now);
            this.writeIntentRow(intent);
            const resourceKey = intent.boundSessionId
                ? sessionResourceKey(intent.target.hostId, intent.boundSessionId)
                : workspaceResourceKey(intent.target.hostId, intent.target.workspaceId);
            if (holdsExecutionOccupancy(intent)) {
                const holder = this.db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE resource_key=?").get(resourceKey);
                if (holder && holder.dispatch_id !== intent.dispatchId) {
                    throw new BotError("turn/busy", "target resource occupied by another unresolved dispatch");
                }
                this.db.prepare(`INSERT INTO dispatch_occupancy VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(resource_key) DO UPDATE SET attempt_id=excluded.attempt_id,
            session_id=excluded.session_id, phase=excluded.phase, revision=excluded.revision, updated_at=excluded.updated_at
          WHERE dispatch_occupancy.dispatch_id=excluded.dispatch_id`)
                    .run(resourceKey, intent.owner, intent.dispatchId, intent.attemptId, intent.target.hostId, intent.target.workspaceId, intent.boundSessionId ?? null, intent.delivery, intent.revision, now);
            }
            else {
                this.db.prepare("DELETE FROM dispatch_occupancy WHERE resource_key=? AND dispatch_id=?").run(resourceKey, intent.dispatchId);
            }
            this.onTaskChanged?.(intent);
            return intent;
        });
        if (patch.delivery)
            this.onPhaseWrite?.(`phase_${patch.delivery}`, dispatchId);
        return out;
    }
    getIntentByDispatch(owner, dispatchId) {
        const row = this.db.prepare("SELECT data FROM dispatch_intent WHERE dispatch_id=? AND owner=?")
            .get(dispatchId, dispatchOwnerKey(owner));
        return row ? JSON.parse(row.data) : null;
    }
    getIntentByIds(owner, dispatchId, attemptId) {
        const row = this.db.prepare("SELECT data FROM dispatch_intent WHERE dispatch_id=? AND attempt_id=? AND owner=?")
            .get(dispatchId, attemptId, dispatchOwnerKey(owner));
        return row ? JSON.parse(row.data) : null;
    }
    listTasksForTopic(owner, topic, limit = 50) {
        const rows = this.db.prepare("SELECT data FROM dispatch_intent WHERE owner=? AND topic_key=? ORDER BY updated_at DESC LIMIT ?")
            .all(dispatchOwnerKey(owner), dispatchTopicKey(topic), limit);
        return rows.map(r => JSON.parse(r.data));
    }
    hasTopicIntents(owner, threadId) {
        return !!this.db.prepare('SELECT 1 FROM dispatch_intent WHERE owner=? AND topic_key=? AND thread_id=? LIMIT 1')
            .get(dispatchOwnerKey(owner), dispatchTopicKey({ threadId }), threadId);
    }
    /** A later send on the same session invalidates the selected edition even if it already finished. */
    superseded(intent, exceptDispatchId) {
        return !!this.db.prepare(`SELECT 1 FROM dispatch_intent WHERE owner=? AND host_id=? AND bound_session_id=?
      AND rowid > (SELECT rowid FROM dispatch_intent WHERE dispatch_id=?) AND dispatch_id IS NOT ?
      AND result != 'not_sent' LIMIT 1`)
            .get(intent.owner, intent.target.hostId, intent.boundSessionId ?? null, intent.dispatchId, exceptDispatchId ?? null);
    }
    /** A purged topic can retain occupancy for recovery. Only a claimed original and preview make it visible. */
    workPage(owner, threadId, cursor, dispatchId) {
        this.assertReady();
        const rows = this.db.prepare(`SELECT i.rowid AS position, i.data, p.data AS preview, o.data AS origin,
        json_extract(i.data,'$.route')='ordinary' AND i.plan_item_id IS NULL AND i.queue_item_id IS NULL
        AND i.dispatch_id=json_extract(i.data,'$.dispatchId') AND i.attempt_id=json_extract(i.data,'$.attemptId')
        AND i.send_request_id=json_extract(i.data,'$.sendRequestId') AND i.bound_session_id IS json_extract(i.data,'$.boundSessionId')
        AND i.host_id=json_extract(i.data,'$.target.hostId') AND i.workspace_id=json_extract(i.data,'$.target.workspaceId')
        AND i.created_at=json_extract(i.data,'$.createdAt') AND i.revision=json_extract(i.data,'$.revision')
        AND i.delivery=json_extract(i.data,'$.delivery') AND i.result=json_extract(i.data,'$.result')
        AND p.preview_id=json_extract(p.data,'$.preview.previewId') AND p.confirm_id=json_extract(p.data,'$.preview.confirmId')
        AND p.revision=json_extract(p.data,'$.preview.revision') AND o.origin_ref=json_extract(o.data,'$.originRef') AS linked
      FROM dispatch_intent i LEFT JOIN dispatch_preview p ON p.preview_id=i.preview_id AND p.origin_ref=i.origin_ref
        AND p.owner=i.owner AND p.topic_key=i.topic_key AND p.thread_id=i.thread_id AND p.state='claimed'
      LEFT JOIN dispatch_origin o ON o.origin_ref=i.origin_ref AND o.owner=i.owner AND o.topic_key=i.topic_key AND o.thread_id=i.thread_id
      WHERE i.owner=? AND i.account_id=? AND i.bot_id=? AND i.thread_id=? AND i.topic_key=?
        AND i.rowid < ? ${dispatchId === undefined ? '' : 'AND i.dispatch_id=?'}
      ORDER BY i.rowid DESC LIMIT 51`).all(dispatchOwnerKey(owner), owner.accountId, owner.botId, threadId, dispatchTopicKey({ threadId }), cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(cursor), ...(dispatchId === undefined ? [] : [dispatchId]));
        const page = rows.slice(0, 50);
        return {
            partial: page.some(row => row.linked !== 1),
            entries: page.filter(row => row.linked === 1).map(row => ({ intent: JSON.parse(String(row.data)),
                entry: JSON.parse(String(row.preview)), origin: JSON.parse(String(row.origin)) })),
            ...(rows.length > 50 && { nextCursor: String(rows[49].position) }),
        };
    }
    /** An operational guard must not page through the presentation history. */
    unsettled(owner, topic, target) {
        return this.unsettledForTopic(owner, topic, target)[0];
    }
    unsettledForTopic(owner, topic, target, includeRecovered = false) {
        const rows = this.db.prepare(`SELECT data FROM dispatch_intent WHERE owner=? AND topic_key=?
      AND json_extract(data,'$.route')='ordinary'
      AND (delivery IN ('prepared','creating','created','configuring','sending','unknown') OR result='unknown'
        OR (?=1 AND delivery='accepted' AND json_extract(data,'$.recoveredDelivery')=1))
      AND result NOT IN ('not_sent','cancelled','turn_end','succeeded','failed','interrupted')
      AND (? IS NULL OR host_id=?) AND (? IS NULL OR workspace_id=?)
      AND (? IS NULL OR bound_session_id=?) ORDER BY updated_at DESC LIMIT 2`)
            .all(dispatchOwnerKey(owner), dispatchTopicKey(topic), Number(includeRecovered), target?.hostId ?? null, target?.hostId ?? null, target?.workspaceId ?? null, target?.workspaceId ?? null, target?.sessionId ?? null, target?.sessionId ?? null);
        return rows.map(row => JSON.parse(String(row.data)));
    }
    isOccupiedForPlan(planItemId) {
        const row = this.db.prepare(`SELECT 1 FROM dispatch_occupancy o JOIN dispatch_intent i ON o.dispatch_id=i.dispatch_id
      WHERE i.plan_item_id=? LIMIT 1`).get(planItemId);
        return Boolean(row);
    }
    isSessionOccupiedByOther(hostId, sessionId, dispatchId) {
        const row = this.db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE resource_key=?")
            .get(sessionResourceKey(hostId, sessionId));
        return Boolean(row && (!dispatchId || row.dispatch_id !== dispatchId));
    }
    acquireExecutionOccupancy(owner, dispatchId, attemptId, hostId, workspaceId, sessionId, phase, now) {
        const key = sessionResourceKey(hostId, sessionId);
        const ok = dispatchOwnerKey(owner);
        const existing = this.db.prepare("SELECT dispatch_id FROM dispatch_occupancy WHERE resource_key=?").get(key);
        if (existing && existing.dispatch_id !== dispatchId)
            return false;
        this.db.prepare(`INSERT INTO dispatch_occupancy VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(resource_key) DO UPDATE SET dispatch_id=excluded.dispatch_id, attempt_id=excluded.attempt_id,
        phase=excluded.phase, revision=revision+1, updated_at=excluded.updated_at`)
            .run(key, ok, dispatchId, attemptId, hostId, workspaceId, sessionId, phase, 1, now);
        return true;
    }
    releaseExecutionOccupancy(dispatchId, hostId, sessionId) {
        this.db.prepare("DELETE FROM dispatch_occupancy WHERE resource_key=? AND dispatch_id=?")
            .run(sessionResourceKey(hostId, sessionId), dispatchId);
    }
    isResourceOccupied(hostId, workspaceId, sessionId) {
        const keys = sessionId
            ? [sessionResourceKey(hostId, sessionId), workspaceResourceKey(hostId, workspaceId)]
            : [workspaceResourceKey(hostId, workspaceId)];
        for (const k of keys) {
            if (this.db.prepare("SELECT 1 FROM dispatch_occupancy WHERE resource_key=?").get(k))
                return true;
        }
        return false;
    }
    hasPreviewForConfirm(confirmId) {
        return Boolean(this.db.prepare("SELECT 1 FROM dispatch_preview WHERE confirm_id=? LIMIT 1").get(confirmId));
    }
    purge(botId, accountId, nodeId, threadId) {
        if (threadId && botId) {
            this.db.prepare("DELETE FROM dispatch_origin WHERE account_id=? AND bot_id=? AND thread_id=?").run(accountId, botId, threadId);
            this.db.prepare("DELETE FROM dispatch_preview WHERE account_id=? AND bot_id=? AND thread_id=?").run(accountId, botId, threadId);
            this.db.prepare("DELETE FROM dispatch_operation_result WHERE account_id=? AND bot_id=? AND thread_id=?").run(accountId, botId, threadId);
            this.db.prepare("DELETE FROM assistant_turn_bindings WHERE account_id=? AND bot_id=? AND thread_id=?").run(accountId, botId, threadId);
            const rows = this.db.prepare("SELECT dispatch_id, data FROM dispatch_intent WHERE account_id=? AND bot_id=? AND thread_id=?").all(accountId, botId, threadId);
            const retained = new Set();
            for (const row of rows) {
                if (!holdsExecutionOccupancy(JSON.parse(row.data))) {
                    this.db.prepare("DELETE FROM dispatch_intent WHERE dispatch_id=?").run(row.dispatch_id);
                }
                else {
                    retained.add(row.dispatch_id);
                }
            }
            if (retained.size === 0) {
                this.db.prepare("DELETE FROM dispatch_receipt_messages WHERE account_id=? AND bot_id=? AND thread_id=?").run(accountId, botId, threadId);
            }
            else {
                const keep = [...retained];
                const ph = keep.map(() => "?").join(",");
                this.db.prepare(`DELETE FROM dispatch_receipt_messages WHERE account_id=? AND bot_id=? AND thread_id=? AND dispatch_id NOT IN (${ph})`).run(accountId, botId, threadId, ...keep);
            }
            return;
        }
        if (nodeId && botId) {
            const ok = dispatchOwnerKey({ nodeId, accountId, botId });
            this.db.prepare("DELETE FROM dispatch_origin WHERE owner=?").run(ok);
            this.db.prepare("DELETE FROM dispatch_option_page WHERE owner=?").run(ok);
            this.db.prepare("DELETE FROM dispatch_preview WHERE owner=?").run(ok);
            this.db.prepare("DELETE FROM dispatch_operation_result WHERE owner=?").run(ok);
            this.db.prepare("DELETE FROM assistant_turn_bindings WHERE account_id=? AND bot_id=?").run(accountId, botId);
            const rows = this.db.prepare("SELECT dispatch_id, data FROM dispatch_intent WHERE owner=?").all(ok);
            const retained = new Set();
            for (const row of rows) {
                if (!holdsExecutionOccupancy(JSON.parse(row.data))) {
                    this.db.prepare("DELETE FROM dispatch_intent WHERE dispatch_id=?").run(row.dispatch_id);
                }
                else {
                    retained.add(row.dispatch_id);
                }
            }
            if (retained.size === 0) {
                this.db.prepare("DELETE FROM dispatch_receipt_messages WHERE owner=?").run(ok);
            }
            else {
                const keep = [...retained];
                const ph = keep.map(() => "?").join(",");
                this.db.prepare(`DELETE FROM dispatch_receipt_messages WHERE owner=? AND dispatch_id NOT IN (${ph})`).run(ok, ...keep);
            }
            return;
        }
        const where = botId ? "account_id=? AND bot_id=?" : "account_id=?";
        const params = botId ? [accountId, botId] : [accountId];
        this.db.prepare(`DELETE FROM dispatch_origin WHERE ${where}`).run(...params);
        this.db.prepare(`DELETE FROM dispatch_option_page WHERE ${where}`).run(...params);
        this.db.prepare(`DELETE FROM dispatch_preview WHERE ${where}`).run(...params);
        this.db.prepare(`DELETE FROM dispatch_operation_result WHERE ${where}`).run(...params);
        this.db.prepare(`DELETE FROM assistant_turn_bindings WHERE ${where}`).run(...params);
        const rows = this.db.prepare(`SELECT dispatch_id, data FROM dispatch_intent WHERE ${where}`).all(...params);
        const retained = new Set();
        for (const row of rows) {
            if (!holdsExecutionOccupancy(JSON.parse(row.data))) {
                this.db.prepare("DELETE FROM dispatch_intent WHERE dispatch_id=?").run(row.dispatch_id);
            }
            else {
                retained.add(row.dispatch_id);
            }
        }
        if (retained.size === 0) {
            this.db.prepare(`DELETE FROM dispatch_receipt_messages WHERE ${where}`).run(...params);
        }
        else {
            const keep = [...retained];
            const ph = keep.map(() => "?").join(",");
            this.db.prepare(`DELETE FROM dispatch_receipt_messages WHERE ${where} AND dispatch_id NOT IN (${ph})`).run(...params, ...keep);
        }
    }
    /** Atomically claim a follow-up receipt milestone so watch + poll + restart never duplicate messages/pushes. */
    claimReceiptMilestoneAtomic(owner, dispatchId, milestone, messageId, meta, now, expectedRevision) {
        return this.atomic(() => {
            const intent = this.getIntentByDispatch(owner, dispatchId);
            if (!intent || intent.revision !== expectedRevision || intent.result !== milestone)
                return null;
            const seen = new Set(intent.notifiedMilestones ?? []);
            if (seen.has(milestone))
                return { claimed: false, intent };
            const ok = dispatchOwnerKey(owner);
            const inserted = this.db.prepare(`INSERT OR IGNORE INTO dispatch_receipt_messages(
        message_id, owner, account_id, bot_id, thread_id, dispatch_id, attempt_id, milestone, meta_json, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(messageId, ok, owner.accountId, owner.botId, intent.topic.threadId, intent.dispatchId, intent.attemptId, milestone, JSON.stringify(meta), now);
            seen.add(milestone);
            intent.notifiedMilestones = [...seen];
            if (inserted.changes === 1) {
                intent.receiptMessageId = messageId;
                intent.revision++;
                intent.updatedAt = Math.max(intent.updatedAt, now);
                this.writeIntentRow(intent);
                this.onTaskChanged?.(intent);
                return { claimed: true, intent };
            }
            this.writeIntentRow(intent);
            return { claimed: false, intent };
        });
    }
    readDispatchReceipts(botId, accountId, threadId, messageIds) {
        const out = new Map();
        if (messageIds.length === 0)
            return out;
        const placeholders = messageIds.map(() => "?").join(", ");
        const rows = this.db.prepare(`SELECT message_id, meta_json FROM dispatch_receipt_messages
      WHERE bot_id=? AND account_id=? AND thread_id=? AND message_id IN (${placeholders})`)
            .all(botId, accountId, threadId, ...messageIds);
        for (const row of rows) {
            try {
                out.set(row.message_id, JSON.parse(row.meta_json));
            }
            catch { /* ignore corrupted row */ }
        }
        return out;
    }
    bindAssistantTurn(botId, accountId, threadId, turnId, messageId, now) {
        if (!turnId || !messageId)
            return;
        this.db.prepare(`INSERT OR IGNORE INTO assistant_turn_bindings(bot_id, account_id, thread_id, message_id, turn_id, created_at)
      VALUES (?,?,?,?,?,?)`).run(botId, accountId, threadId, messageId, turnId, now);
    }
    /**
     * Read authoritative `messageId -> turnId` bindings for assistant messages from
     * `assistant_turn_bindings`, `private_operations`, and `turn_evidence` (never guessed).
     */
    readAssistantTurnIds(botId, accountId, threadId, messageIds) {
        const out = new Map();
        if (messageIds.length === 0)
            return out;
        const placeholders = messageIds.map(() => "?").join(", ");
        const bound = this.db.prepare(`SELECT message_id, turn_id FROM assistant_turn_bindings
      WHERE bot_id=? AND account_id=? AND thread_id=? AND message_id IN (${placeholders})`)
            .all(botId, accountId, threadId, ...messageIds);
        for (const row of bound)
            out.set(row.message_id, row.turn_id);
        if (out.size === messageIds.length)
            return out;
        try {
            const evRows = this.db.prepare(`SELECT e.message_id, e.turn_id FROM turn_evidence e
        JOIN turn_intents t ON t.turn_id = e.turn_id
        WHERE t.bot_id=? AND t.account_id=? AND t.thread_id=? AND e.message_id IN (${placeholders})`)
                .all(botId, accountId, threadId, ...messageIds);
            for (const row of evRows) {
                if (!out.has(row.message_id))
                    out.set(row.message_id, row.turn_id);
            }
        }
        catch { /* Optional table absent in isolated unit fixtures. */ }
        if (out.size === messageIds.length)
            return out;
        try {
            const opRows = this.db.prepare(`SELECT turn_id, json_extract(body, '$.source.sourceMessageId') AS message_id
        FROM private_operations
        WHERE bot_id=? AND account_id=? AND thread_id=?
          AND json_extract(body, '$.source.sourceKind')='assistant'
          AND json_extract(body, '$.source.sourceMessageId') IN (${placeholders})`)
                .all(botId, accountId, threadId, ...messageIds);
            for (const row of opRows) {
                if (row.message_id && !out.has(row.message_id))
                    out.set(row.message_id, row.turn_id);
            }
        }
        catch { /* Optional table absent in isolated unit fixtures. */ }
        return out;
    }
    toWireTask(intent, hostVisible, includeReceipt = false) {
        if (!hostVisible) {
            // The wire shape requires a target and model even on a non-actionable historical card.
            const target = { hostId: `h_${"0".repeat(32)}`, workspaceId: "hidden", route: intent.route };
            return {
                dispatchId: intent.dispatchId, attemptId: intent.attemptId, sendRequestId: intent.sendRequestId,
                source: intent.source, revision: intent.revision, updatedAt: intent.updatedAt, origin: intent.origin,
                target: intent.target.mode === "continue" ? { ...target, mode: "continue", sessionId: "hidden" } : { ...target, mode: "create" },
                title: "电脑任务", hostName: "电脑不可见", workspaceName: "工作区不可见", statusText: "当前无权查看原电脑的执行详情",
                requested: { provider: "hidden", model: "hidden", effortMode: "unsupported" }, actualTruncated: false,
                delivery: intent.delivery, result: intent.result === "succeeded" ? "turn_end" : intent.result,
                verification: "unknown", freshness: "stale", files: [], canOpenWorkbench: false,
            };
        }
        const statusText = this.describeStatus(intent);
        return {
            dispatchId: intent.dispatchId,
            attemptId: intent.attemptId,
            sendRequestId: intent.sendRequestId,
            source: intent.source,
            target: intent.target,
            ...(intent.boundSessionId ? { boundSessionId: intent.boundSessionId } : {}),
            ...(intent.taskId ? { taskId: intent.taskId } : {}),
            ...(intent.runId ? { runId: intent.runId } : {}),
            revision: intent.revision,
            title: intent.title,
            hostName: intent.hostName,
            workspaceName: intent.workspaceName,
            ...(intent.sessionName ? { sessionName: intent.sessionName } : {}),
            origin: intent.origin,
            ...(intent.queueItemId && intent.queueRevision ? { queue: { itemId: intent.queueItemId, revision: intent.queueRevision, executeBy: intent.executeBy } } : {}),
            statusText,
            ...(intent.boundSessionId ? { workbenchRef: `wb_${intent.attemptId}` } : {}),
            actualTruncated: intent.actualTruncated,
            requested: intent.requested,
            ...(intent.applied ? { applied: intent.applied } : {}),
            ...(intent.actual.length ? { actual: intent.actual.slice(0, BOT_DISPATCH_ACTUAL_MAX_INLINE) } : {}),
            verification: intent.verification,
            delivery: intent.delivery,
            result: intent.result,
            freshness: intent.freshness,
            updatedAt: intent.updatedAt,
            ...(intent.verifiedAt ? { verifiedAt: intent.verifiedAt } : {}),
            ...(intent.progress ? { progress: intent.progress } : {}),
            ...(intent.evidenceRef ? { evidenceRef: intent.evidenceRef } : {}),
            files: currentDispatchFiles(intent).map(f => ({ ref: f.ref, name: f.name })),
            canOpenWorkbench: Boolean(intent.boundSessionId),
            ...(intent.reasonCode ? { reasonCode: intent.reasonCode } : {}),
            ...(includeReceipt && intent.receiptMessageId ? { receiptMessageId: intent.receiptMessageId } : {}),
        };
    }
    describeStatus(intent) {
        if (intent.freshness === "offline")
            return "电脑离线，仅有上次记录，当前状态待核实";
        if (intent.result === "cancelled") {
            if (intent.delivery === "accepted")
                return dispatchReceiptText.cancelled;
            if (intent.delivery === "queued")
                return "队列项已取消";
            return intent.delivery === "denied" ? "已取消，未投递" : "已取消，投递情况待核实";
        }
        if (intent.freshness === "stale")
            return "仅有上次记录，当前状态待核实，请只查原单";
        if (intent.delivery === "created" && intent.result === "not_sent")
            return "会话已创建，尚未投递";
        if (intent.delivery === "configured" && intent.result === "not_sent")
            return "配置已修改，尚未投递";
        if (intent.delivery === "queued" && intent.result === "paused")
            return "个人队列已暂停，请重新核对";
        if (intent.delivery === "queued")
            return "已入队，等待电脑受理";
        if (intent.delivery === "unknown" || intent.result === "unknown")
            return "投递结果待核实，请只查原单";
        if (intent.delivery === "denied" || intent.result === "not_sent")
            return "复核未通过，未派发";
        if (intent.result === "succeeded" || intent.result === "turn_end")
            return dispatchReceiptText[intent.result];
        if (intent.result === "failed")
            return "执行失败，请查看原会话";
        if (intent.result === "interrupted")
            return "本轮已中断，任务结果待核实";
        if (intent.result === "needs_user")
            return "等待电脑处理审批或提问";
        if (intent.result === "running")
            return "电脑执行中";
        if (intent.delivery === "accepted")
            return "电脑已受理，任务结果待核实";
        return "等待电脑受理";
    }
}
export { randomId as newDispatchOpaqueId, randomSendReqId as newDispatchSendRequestId };
