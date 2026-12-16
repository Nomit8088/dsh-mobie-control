import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BOT_TASK_EXPORT_MAX_BYTES, BOT_TASK_FILE_CHUNK_BYTES, BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT, BotError, parseBotTaskFileAttachPreviewResponse, parseBotTaskFileAttachResponse, parseBotTaskFileReferenceView, parseBotTaskInputAttachments, parseBotTaskInputChunkRequest, parseBotTaskInputChunkResponse, } from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { digest, scopeSchema, taskId as taskIdSchema } from "./task-context.js";
/**
 * N3 (P5) fixed-version task file references: node side of `bot/task/file/attach/preview`,
 * `bot/task/file/attach` and the explicit `bot/task/send.fileReferenceIds` pre-send check.
 *
 * Independent adapter: it shares the ledger SQLite with {@link TaskFileStore} and {@link TaskService},
 * reads their rows, and writes only `task_file_references`. It is not wired into transport and
 * publishes no capability; the transport keeps rejecting `fileReferenceIds` until a host input proof exists.
 *
 * Lifecycle: preview (read-only, stateless HMAC confirmation) → attach (`issued`, no bytes, no quota,
 * no snapshot/task/event change; same confirmation replays to the same reference) → checkSend (read-only)
 * → associate with the original `(taskId, commandId, requestId)` (`staging`, idempotent) → stage chunks
 * (`verified`, target staging only) → consume with a host acceptance proof (`consumed`).
 */
/** Short confirmation window between preview and attach. */
export const TASK_FILE_REFERENCE_CONFIRM_TTL_MS = 5 * 60 * 1000;
/** Default lifetime of an issued reference (also capped by snapshot retention and task expiry). */
export const DEFAULT_TASK_FILE_REFERENCE_TTL_MS = 30 * 60 * 1000;
/** Live (issued/staging/verified) references per destination task. */
export const TASK_FILE_REFERENCE_MAX_LIVE_PER_TASK = 32;
/** Total bytes of all references in one task input. */
export const TASK_FILE_REFERENCE_MAX_INPUT_BYTES = BOT_TASK_EXPORT_MAX_BYTES;
const MAX_VIEWS_PER_TASK = 100;
const REFERENCE_ID_RE = /^fr_[0-9a-f]{32}$/;
const CONFIRMATION_RE = /^frc_(\d{1,16})_([0-9a-f]{32})_([0-9a-f]{64})$/;
const SNAPSHOT_ID_RE = /^fs_[0-9a-f]{32}$/;
const LIVE = ["issued", "staging", "verified"];
/**
 * The original three IDs of a target message command, computed exactly like the task journal
 * (`requestId = task_<hash(identity)>`) so references can be associated before the first write.
 */
export function taskFileReferenceCommand(command) {
    if (command.kind !== "message")
        throw new BotError("protocol/args-invalid");
    return {
        taskId: command.taskId,
        commandId: command.commandId,
        requestId: `task_${taskHash([command.platformId, command.accountId, command.nodeId, command.botId, command.spaceId,
            command.hostId, command.taskId, command.commandId])}`,
    };
}
const fail = (code) => { throw new BotError(code); };
const sha = (value) => createHash("sha256").update(value).digest("hex");
export class TaskFileReferenceStore {
    #db;
    #tasks;
    #files;
    #now;
    #key;
    #ttl;
    constructor(options) {
        this.#db = options.db;
        this.#tasks = options.tasks;
        this.#files = options.files;
        this.#now = options.now ?? Date.now;
        const key = options.confirmationKey ? Buffer.from(options.confirmationKey) : randomBytes(32);
        if (key.length < 32)
            throw new Error("confirmation key too short");
        this.#key = key;
        const ttl = options.referenceTtlMs ?? DEFAULT_TASK_FILE_REFERENCE_TTL_MS;
        this.#ttl = Number.isSafeInteger(ttl) && ttl >= 1 ? ttl : DEFAULT_TASK_FILE_REFERENCE_TTL_MS;
        this.#db.exec(`
      CREATE TABLE IF NOT EXISTS task_file_references (
        reference_id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        confirmation_key TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_epoch INTEGER NOT NULL,
        account_epoch INTEGER NOT NULL,
        node_epoch INTEGER NOT NULL,
        bot_grant_epoch INTEGER NOT NULL,
        snapshot_id TEXT NOT NULL,
        source_task_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        name TEXT NOT NULL,
        mime TEXT,
        destination_task_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        binding_revision INTEGER NOT NULL,
        grant_epoch INTEGER NOT NULL,
        switch_revision INTEGER NOT NULL,
        state TEXT NOT NULL,
        reason TEXT,
        attachment_ref TEXT,
        command_id TEXT,
        request_id TEXT,
        input_index INTEGER,
        consumed_at INTEGER,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_file_references_task ON task_file_references(owner, destination_task_id, updated_at);
      CREATE INDEX IF NOT EXISTS task_file_references_command
        ON task_file_references(owner, destination_task_id, command_id, request_id);
    `);
    }
    // ---------------------------------------------------------------------------
    // App RPCs
    // ---------------------------------------------------------------------------
    /** `bot/task/file/attach/preview`: read-only. No row, no quota, no event; the confirmation is a stateless MAC. */
    preview(ctx, args) {
        const owner = this.owner(ctx.scope);
        ctx.assertAccess();
        const { snapshot, target } = this.resolve(ctx, owner, args);
        const now = this.#now();
        const expiresAt = now + TASK_FILE_REFERENCE_CONFIRM_TTL_MS;
        const nonce = randomBytes(16).toString("hex");
        const mac = this.mac(owner, snapshot, target, expiresAt, nonce);
        const preview = {
            snapshotId: snapshot.snapshot_id, digest: snapshot.digest, bytes: snapshot.bytes, name: snapshot.name,
            ...(snapshot.mime ? { mime: snapshot.mime } : {}),
            sourceTaskId: snapshot.task_id, destinationTaskId: target.taskId,
            destinationBindingRevision: target.bindingRevision, spaceId: ctx.scope.spaceId,
        };
        const response = parseBotTaskFileAttachPreviewResponse({
            confirmationId: `frc_${expiresAt}_${nonce}_${mac}`,
            confirmationDigest: taskHash(["cetus/task-file-ref-preview/v1", preview, expiresAt]),
            expiresAt,
            preview,
        });
        ctx.assertAccess();
        return response ?? fail("internal/error");
    }
    /**
     * `bot/task/file/attach`: verify the confirmation against the current facts and record one `issued`
     * reference. Replaying the same confirmation returns the same reference; it never creates a second one.
     */
    attach(ctx, args) {
        const owner = this.owner(ctx.scope);
        ctx.assertAccess();
        const m = CONFIRMATION_RE.exec(String(args.confirmationId));
        if (!m)
            throw new BotError("protocol/args-invalid");
        const [, expiresRaw, nonce, mac] = m;
        const replay = this.byConfirmation(mac);
        if (replay)
            return this.replayed(ctx, owner, replay, args);
        const expiresAt = Number(expiresRaw);
        if (this.#now() >= expiresAt)
            throw new BotError("file/not-ready");
        const { snapshot, target } = this.resolve(ctx, owner, args);
        // Any change of owner/thread, snapshot digest, target session/revision or host grant breaks the MAC.
        if (!this.macEquals(mac, this.mac(owner, snapshot, target, expiresAt, nonce)))
            throw new BotError("file/conflict");
        const reference = this.atomic(() => {
            ctx.assertAccess();
            const raced = this.byConfirmation(mac);
            if (raced)
                return raced;
            const live = this.#db.prepare(`SELECT COUNT(*) AS n FROM task_file_references WHERE owner=? AND destination_task_id=?
        AND state IN ('issued','staging','verified') AND expires_at>?`).get(owner, target.taskId, this.#now());
            if (Number(live.n) >= TASK_FILE_REFERENCE_MAX_LIVE_PER_TASK)
                throw new BotError("file/quota-exceeded");
            const now = this.#now();
            const task = this.taskRecord(owner, target.taskId);
            const cap = Math.min(now + this.#ttl, task.expiresAt, snapshot.pinned === 1 || snapshot.expires_at === null ? Number.MAX_SAFE_INTEGER : snapshot.expires_at);
            const referenceId = `fr_${randomBytes(16).toString("hex")}`;
            const s = scopeSchema.parse(ctx.scope);
            this.#db.prepare(`INSERT INTO task_file_references (reference_id, owner, confirmation_key, account_id, bot_id, space_id, thread_id,
        device_id, device_epoch, account_epoch, node_epoch, bot_grant_epoch, snapshot_id, source_task_id, digest, bytes, name, mime,
        destination_task_id, host_id, session_id, binding_revision, grant_epoch, switch_revision, state, reason, attachment_ref,
        command_id, request_id, input_index, consumed_at, created_at, expires_at, updated_at, revision)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'issued',NULL,NULL,NULL,NULL,NULL,NULL,?,?,?,1)`).run(referenceId, owner, mac, s.accountId, s.botId, s.spaceId, s.threadId, s.deviceId, s.deviceEpoch, s.accountEpoch, s.nodeEpoch, s.botGrantEpoch, snapshot.snapshot_id, snapshot.task_id, snapshot.digest, snapshot.bytes, snapshot.name, snapshot.mime, target.taskId, target.hostId, target.sessionId, target.bindingRevision, target.grantEpoch, target.switchRevision, now, cap, now);
            return this.row(referenceId);
        });
        ctx.assertAccess();
        return parseBotTaskFileAttachResponse({ reference: this.view(reference) }) ?? fail("internal/error");
    }
    /** `bot/task/get.fileReferences`: bounded views of one destination task (caller authorized the task). */
    referencesForTask(scope, taskId, resolveHost) {
        const owner = this.owner(scope);
        const rows = this.#db.prepare(`SELECT * FROM task_file_references WHERE owner=? AND destination_task_id=?
      ORDER BY updated_at DESC, reference_id ASC LIMIT ?`).all(owner, taskId, MAX_VIEWS_PER_TASK);
        return rows.filter(row => this.hostAuthorized(resolveHost, row)).map(row => this.view(row));
    }
    // ---------------------------------------------------------------------------
    // Explicit send (wiring seam; see the N3 suggested patch)
    // ---------------------------------------------------------------------------
    /**
     * Read-only pre-send check for `bot/task/send.fileReferenceIds`. Throws before any write, host call or
     * command creation. Missing host input proof is `capability/unavailable`: references are never dropped
     * so the text alone could be sent.
     */
    checkSend(ctx, taskIdArg, ids, host) {
        const owner = this.owner(ctx.scope);
        ctx.assertAccess();
        if (!Array.isArray(ids) || ids.length < 1 || ids.length > BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT
            || new Set(ids).size !== ids.length || !ids.every(id => typeof id === "string"))
            throw new BotError("protocol/args-invalid");
        const target = this.currentTarget(ctx, owner, taskIdArg);
        const proof = host?.inputProof(target) ?? null;
        if (!proof || !this.proofMatches(proof, target))
            throw new BotError("capability/unavailable");
        let bytes = 0;
        const references = ids.map(id => {
            const row = REFERENCE_ID_RE.test(id) ? this.row(id) : undefined;
            if (!row || row.owner !== owner || row.destination_task_id !== target.taskId)
                throw new BotError("file/not-found");
            this.requireUsable(ctx, row, target, "issued");
            bytes += row.bytes;
            return { referenceId: row.reference_id, revision: row.revision };
        });
        if (bytes > TASK_FILE_REFERENCE_MAX_INPUT_BYTES)
            throw new BotError("file/too-large");
        ctx.assertAccess();
        return { owner, target, references, bytes };
    }
    /**
     * Persist the association of a checked plan with the original target message command. Idempotent: the same
     * plan and the same three IDs return the stored association; any other command, a changed reference or a
     * command already journaled without these references is `file/conflict` and writes nothing.
     */
    associate(ctx, plan, command) {
        const owner = this.owner(ctx.scope);
        if (owner !== plan.owner || command.taskId !== plan.target.taskId)
            throw new BotError("file/conflict");
        for (const v of [command.taskId, command.commandId, command.requestId]) {
            if (!taskIdSchema.safeParse(v).success)
                throw new BotError("protocol/args-invalid");
        }
        return this.atomic(() => {
            ctx.assertAccess();
            const target = this.currentTarget(ctx, owner, plan.target.taskId);
            if (!sameTarget(target, plan.target))
                throw new BotError("dsh/target-changed");
            const existing = this.commandRows(owner, command);
            const ids = plan.references.map(r => r.referenceId);
            if (!ids.length || ids.length > BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT || new Set(ids).size !== ids.length) {
                throw new BotError("protocol/args-invalid");
            }
            if (existing.length) {
                const same = existing.length === ids.length && existing.every(row => row.reference_id === ids[row.input_index ?? -1]);
                if (!same)
                    throw new BotError("file/conflict");
                return existing.map(row => this.view(row));
            }
            // Reject an attempt to replace just one identifier using a disjoint batch.
            if (this.#db.prepare(`SELECT 1 FROM task_file_references WHERE owner=? AND destination_task_id=?
        AND (command_id=? OR request_id=?)`).get(owner, command.taskId, command.commandId, command.requestId)) {
                throw new BotError("file/conflict");
            }
            // A journaled command without references must never be re-labelled as carrying them.
            if (this.commandJournaled(command.commandId))
                throw new BotError("file/conflict");
            const now = this.#now();
            let bytes = 0;
            const update = this.#db.prepare(`UPDATE task_file_references SET state='staging', command_id=?, request_id=?, input_index=?,
        revision=revision+1, updated_at=? WHERE reference_id=? AND owner=? AND state='issued' AND revision=? AND command_id IS NULL`);
            plan.references.forEach((ref, index) => {
                const row = this.row(ref.referenceId);
                if (!row || row.owner !== owner)
                    throw new BotError("file/not-found");
                this.requireUsable(ctx, row, target, "issued");
                bytes += row.bytes;
                if (bytes > TASK_FILE_REFERENCE_MAX_INPUT_BYTES)
                    throw new BotError("file/too-large");
                if (Number(update.run(command.commandId, command.requestId, index, now, ref.referenceId, owner, ref.revision).changes) !== 1) {
                    throw new BotError("file/conflict");
                }
            });
            if (bytes !== plan.bytes)
                throw new BotError("file/conflict");
            return this.commandRows(owner, command).map(row => this.view(row));
        });
    }
    /**
     * Transfer every `staging` reference of one command to the target staging area through `task/input/chunk`.
     * Already `verified` references are returned without resending. Returns the attachment metadata for the
     * target message payload. Any failure marks the command's unfinished references `failed`/`revoked`; the
     * caller must then not dispatch the command (no automatic retry).
     */
    async stage(ctx, command, host) {
        const owner = this.owner(ctx.scope);
        ctx.assertAccess();
        const rows = this.commandRows(owner, command);
        if (!rows.length)
            throw new BotError("file/not-found");
        const first = rows[0];
        try {
            let target;
            try {
                target = this.currentTarget(ctx, owner, command.taskId);
            }
            catch {
                throw new StageFailure("failed", "binding_changed");
            }
            const proof = host?.inputProof(target) ?? null;
            if (!sameTarget(target, this.rowTarget(first)) || rows.some(row => !sameTarget(this.rowTarget(row), this.rowTarget(first)))) {
                throw new StageFailure("failed", "binding_changed");
            }
            if (!proof || !this.proofMatches(proof, target))
                throw new StageFailure("failed", "copy_failed");
            for (const row of rows) {
                if (row.state === "verified" || row.state === "consumed")
                    continue;
                if (row.state !== "staging")
                    throw new StageFailure("failed", row.reason ?? "copy_failed");
                await this.transfer(ctx, row, target, command, host);
            }
        }
        catch (error) {
            const outcome = this.classify(ctx, error);
            this.#db.prepare(`UPDATE task_file_references SET state=?, reason=?, attachment_ref=NULL, revision=revision+1, updated_at=?
        WHERE owner=? AND destination_task_id=? AND command_id=? AND request_id=? AND state IN ('staging','verified')`)
                .run(outcome.state, outcome.reason, this.#now(), owner, command.taskId, command.commandId, command.requestId);
            if (error instanceof BotError)
                throw error;
            throw new BotError(outcome.state === "revoked" ? "permission/denied" : outcome.reason === "digest_mismatch" ? "file/conflict" : "file/not-ready");
        }
        ctx.assertAccess();
        const done = this.commandRows(owner, command);
        if (!done.every(row => (row.state === "verified" || row.state === "consumed") && row.attachment_ref))
            throw new BotError("file/not-ready");
        const current = this.currentTarget(ctx, owner, command.taskId);
        for (const row of done)
            this.requireUsable(ctx, row, current, "verified");
        const attachments = parseBotTaskInputAttachments(done.map(row => ({
            referenceId: row.reference_id, attachmentRef: row.attachment_ref, digest: row.digest, bytes: row.bytes, name: row.name,
            ...(row.mime ? { mime: row.mime } : {}),
        })));
        return attachments ?? fail("internal/error");
    }
    /**
     * Record that the target message command admitted the attachments. Requires a host acceptance proof whose
     * three IDs, session, revision and attachment set match exactly. Idempotent for the same command.
     */
    consume(ctx, command, proof) {
        const owner = this.owner(ctx.scope);
        ctx.assertAccess();
        return this.atomic(() => {
            const rows = this.commandRows(owner, command);
            if (!rows.length)
                throw new BotError("file/not-found");
            const first = rows[0];
            const current = this.currentTarget(ctx, owner, command.taskId);
            if (!rows.every(row => sameTarget(this.rowTarget(row), current)))
                throw new BotError("dsh/target-changed");
            const refs = new Set(proof.attachmentRefs);
            if (proof.taskId !== command.taskId || proof.commandId !== command.commandId || proof.requestId !== command.requestId
                || proof.sessionId !== first.session_id || proof.bindingRevision !== first.binding_revision
                || refs.size !== proof.attachmentRefs.length || refs.size !== rows.length
                || !rows.every((row, i) => row.input_index === i && row.attachment_ref !== null && proof.attachmentRefs[i] === row.attachment_ref))
                throw new BotError("file/conflict");
            if (rows.every(row => row.state === "consumed"))
                return rows.map(row => this.view(row));
            if (!rows.every(row => row.state === "verified" || row.state === "consumed"))
                throw new BotError("file/not-ready");
            for (const row of rows)
                this.requireUsable(ctx, row, current, "verified");
            const now = this.#now();
            this.#db.prepare(`UPDATE task_file_references SET state='consumed', consumed_at=?, revision=revision+1, updated_at=?
        WHERE owner=? AND destination_task_id=? AND command_id=? AND request_id=? AND state='verified'`)
                .run(now, now, owner, command.taskId, command.commandId, command.requestId);
            return this.commandRows(owner, command).map(row => this.view(row));
        });
    }
    /** Lost-response lookup: only the original `(taskId, commandId, requestId)`; never a task-wide or newest search. */
    byCommand(scope, command, resolveHost) {
        const owner = this.owner(scope);
        const rows = this.commandRows(owner, command);
        if (!rows.length)
            return [];
        const task = this.taskRecord(owner, command.taskId);
        if (task.expiresAt <= this.#now() || !rows.every((row, i) => row.input_index === i && this.hostAuthorized(resolveHost, row)
            && row.session_id === task.target.sessionId && row.host_id === task.target.hostId && row.binding_revision === task.bindingRevision
            && row.grant_epoch === task.target.grantEpoch && row.switch_revision === task.target.switchRevision))
            return [];
        return rows.map(row => this.view(row));
    }
    // ---------------------------------------------------------------------------
    // Maintenance
    // ---------------------------------------------------------------------------
    /** Mark live references of positively revoked stored scopes `revoked`. `unknown` never changes anything. */
    revokeUnauthorized(check) {
        const scopes = this.#db.prepare(`SELECT DISTINCT account_id, bot_id, space_id, thread_id, device_id, device_epoch, account_epoch,
      node_epoch, bot_grant_epoch, host_id, grant_epoch, switch_revision FROM task_file_references
      WHERE state IN ('issued','staging','verified')`).all();
        let revoked = 0;
        for (const s of scopes) {
            let verdict;
            try {
                verdict = check({ accountId: s.account_id, botId: s.bot_id, spaceId: s.space_id, threadId: s.thread_id, deviceId: s.device_id,
                    deviceEpoch: s.device_epoch, accountEpoch: s.account_epoch, nodeEpoch: s.node_epoch, botGrantEpoch: s.bot_grant_epoch,
                    hostId: s.host_id, grantEpoch: s.grant_epoch, switchRevision: s.switch_revision });
            }
            catch {
                verdict = "unknown";
            }
            if (verdict !== "revoked")
                continue;
            const result = this.#db.prepare(`UPDATE task_file_references SET state='revoked', reason='revoked', attachment_ref=NULL,
        revision=revision+1, updated_at=? WHERE account_id=? AND bot_id=? AND space_id=? AND thread_id=? AND device_id=?
        AND device_epoch=? AND account_epoch=? AND node_epoch=? AND bot_grant_epoch=? AND host_id=? AND grant_epoch=?
        AND switch_revision=? AND state IN ('issued','staging','verified')`).run(this.#now(), s.account_id, s.bot_id, s.space_id, s.thread_id, s.device_id, s.device_epoch, s.account_epoch, s.node_epoch, s.bot_grant_epoch, s.host_id, s.grant_epoch, s.switch_revision);
            revoked += Number(result.changes);
        }
        return revoked;
    }
    /** Persist lazy expiry of live references (views already show it). */
    prune(now = this.#now()) {
        return Number(this.#db.prepare(`UPDATE task_file_references SET state='expired', reason='expired', attachment_ref=NULL,
      revision=revision+1, updated_at=? WHERE state IN ('issued','staging','verified') AND expires_at<=?`).run(now, now).changes);
    }
    /** Remove references of one Bot (optionally one account) on Bot/account deletion. */
    purge(botId, accountId) {
        return Number((accountId === undefined
            ? this.#db.prepare("DELETE FROM task_file_references WHERE bot_id=?").run(botId)
            : this.#db.prepare("DELETE FROM task_file_references WHERE bot_id=? AND account_id=?").run(botId, accountId)).changes);
    }
    /** Remove every reference of an account (account deprovisioning). */
    purgeAccount(accountId) {
        return Number(this.#db.prepare("DELETE FROM task_file_references WHERE account_id=?").run(accountId).changes);
    }
    // ---------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------
    async transfer(ctx, row, target, command, host) {
        if (row.bytes < 1 || row.bytes > BOT_TASK_EXPORT_MAX_BYTES)
            throw new StageFailure("failed", "too_large");
        const fileCtx = { scope: ctx.scope, assertAccess: ctx.assertAccess, resolveHost: ctx.resolveHost };
        // Read and hash the immutable snapshot first: a tampered blob never sends a single chunk.
        const parts = [];
        for (let offset = 0; offset < row.bytes;) {
            const window = await this.#files.read(fileCtx, { snapshotId: row.snapshot_id, digest: row.digest, offset, length: BOT_TASK_FILE_CHUNK_BYTES })
                .catch(error => { throw error instanceof BotError && error.code === "file/conflict" ? new StageFailure("failed", "digest_mismatch") : error; });
            const data = Buffer.from(window.data, "base64");
            if (window.offset !== offset || data.length !== window.length || data.length < 1)
                throw new StageFailure("failed", "copy_failed");
            parts.push(data);
            offset += data.length;
        }
        const content = Buffer.concat(parts);
        if (content.length !== row.bytes || sha(content) !== row.digest)
            throw new StageFailure("failed", "digest_mismatch");
        const signal = ctx.signal ?? new AbortController().signal;
        let attachmentRef;
        for (let offset = 0; offset < row.bytes;) {
            signal.throwIfAborted();
            this.fence(ctx, row.reference_id, command, target);
            const data = content.subarray(offset, Math.min(row.bytes, offset + BOT_TASK_FILE_CHUNK_BYTES));
            const request = parseBotTaskInputChunkRequest({
                taskId: target.taskId, bindingRevision: target.bindingRevision, referenceId: row.reference_id,
                digest: row.digest, bytes: row.bytes, offset, data: data.toString("base64"),
            });
            if (!request)
                throw new StageFailure("failed", "copy_failed");
            const raw = await host.chunk(target, request, signal);
            signal.throwIfAborted();
            this.fence(ctx, row.reference_id, command, target);
            const receipt = parseBotTaskInputChunkResponse(raw);
            const next = offset + data.length;
            if (!receipt || receipt.nextOffset !== next || receipt.verified !== (next === row.bytes))
                throw new StageFailure("failed", "copy_failed");
            offset = next;
            if (receipt.verified)
                attachmentRef = receipt.attachmentRef;
        }
        if (!attachmentRef)
            throw new StageFailure("failed", "copy_failed");
        const changed = this.atomic(() => {
            this.fence(ctx, row.reference_id, command, target);
            const taken = this.#db.prepare(`SELECT 1 FROM task_file_references WHERE owner=? AND attachment_ref=? AND reference_id<>?`)
                .get(row.owner, attachmentRef, row.reference_id);
            if (taken)
                throw new StageFailure("failed", "copy_failed");
            return Number(this.#db.prepare(`UPDATE task_file_references SET state='verified', attachment_ref=?, revision=revision+1, updated_at=?
        WHERE reference_id=? AND state='staging' AND command_id=? AND request_id=?`)
                .run(attachmentRef, this.#now(), row.reference_id, command.commandId, command.requestId).changes);
        });
        if (changed !== 1)
            throw new StageFailure("revoked", "revoked");
    }
    /** Per-chunk fence: caller access, host grant, live row still staged for this exact command and target. */
    fence(ctx, referenceId, command, target) {
        ctx.assertAccess();
        const host = ctx.resolveHost(target.hostId);
        if (!host || host.grantEpoch !== target.grantEpoch || (host.switchRevision !== undefined && host.switchRevision !== target.switchRevision)) {
            throw new BotError("permission/denied");
        }
        if (!sameTarget(target, this.currentTarget(ctx, this.owner(ctx.scope), command.taskId))) {
            throw new StageFailure("failed", "binding_changed");
        }
        const row = this.row(referenceId);
        if (!row || row.state !== "staging" || row.command_id !== command.commandId || row.request_id !== command.requestId) {
            throw new StageFailure("revoked", "revoked");
        }
        if (row.expires_at <= this.#now())
            throw new StageFailure("expired", "expired");
    }
    classify(ctx, error) {
        try {
            ctx.assertAccess();
        }
        catch {
            return { state: "revoked", reason: "revoked" };
        }
        if (error instanceof StageFailure)
            return { state: error.state, reason: error.reason };
        if (error instanceof BotError && error.code === "permission/denied")
            return { state: "revoked", reason: "revoked" };
        return { state: "failed", reason: "copy_failed" };
    }
    /** Snapshot and destination checks shared by preview and attach. */
    resolve(ctx, owner, args) {
        const snapshot = SNAPSHOT_ID_RE.test(String(args.snapshotId)) ? this.snapshot(args.snapshotId) : undefined;
        if (!snapshot || snapshot.owner !== owner || !this.hostAuthorized(ctx.resolveHost, snapshot))
            throw new BotError("file/not-found");
        if (snapshot.state !== "ready" || !snapshot.digest || !snapshot.blob || this.snapshotExpired(snapshot))
            throw new BotError("file/not-ready");
        if (args.digest !== snapshot.digest)
            throw new BotError("file/conflict");
        // Bridge `task/input/chunk` carries at least one byte; empty files cannot be referenced.
        if (snapshot.bytes < 1)
            throw new BotError("file/type-denied");
        if (snapshot.bytes > TASK_FILE_REFERENCE_MAX_INPUT_BYTES)
            throw new BotError("file/too-large");
        const target = this.currentTarget(ctx, owner, args.destinationTaskId);
        if (args.destinationBindingRevision !== target.bindingRevision)
            throw new BotError("dsh/target-changed");
        return { snapshot, target };
    }
    /** Current confirmed, bound, unexpired destination; never dials a host and never writes. */
    currentTarget(ctx, owner, id) {
        if (!taskIdSchema.safeParse(id).success)
            throw new BotError("protocol/args-invalid");
        const file = this.#tasks.fileTarget(ctx.scope, id, ctx.resolveHost);
        const task = this.taskRecord(owner, file.taskId);
        if (task.state !== "authorized" && task.state !== "created")
            throw new BotError("dsh/target-changed");
        if (this.#now() >= task.expiresAt || !file.bound || !file.sessionId)
            throw new BotError("dsh/target-changed");
        return {
            taskId: file.taskId, hostId: file.hostId, sessionId: file.sessionId, bindingRevision: file.bindingRevision,
            grantEpoch: file.grantEpoch, switchRevision: file.switchRevision,
        };
    }
    requireUsable(ctx, row, target, state) {
        if (!this.hostAuthorized(ctx.resolveHost, row))
            throw new BotError("permission/denied");
        // Already tied to an original command: never reusable for another input.
        if (state === "issued" && row.command_id !== null)
            throw new BotError("file/conflict");
        if (row.state !== state)
            throw new BotError("file/not-ready");
        if (row.expires_at <= this.#now())
            throw new BotError("file/not-ready");
        if (!sameTarget(this.rowTarget(row), target))
            throw new BotError("dsh/target-changed");
        const snapshot = this.snapshot(row.snapshot_id);
        if (!snapshot || snapshot.owner !== row.owner || !this.hostAuthorized(ctx.resolveHost, snapshot))
            throw new BotError("file/not-found");
        if (snapshot.state !== "ready" || this.snapshotExpired(snapshot))
            throw new BotError("file/not-ready");
        if (snapshot.digest !== row.digest || snapshot.bytes !== row.bytes)
            throw new BotError("file/conflict");
    }
    replayed(ctx, owner, row, args) {
        if (row.owner !== owner || row.snapshot_id !== args.snapshotId || row.digest !== args.digest
            || row.destination_task_id !== args.destinationTaskId || row.binding_revision !== args.destinationBindingRevision) {
            throw new BotError("file/conflict");
        }
        if (!this.hostAuthorized(ctx.resolveHost, row))
            throw new BotError("permission/denied");
        ctx.assertAccess();
        return parseBotTaskFileAttachResponse({ reference: this.view(row) }) ?? fail("internal/error");
    }
    mac(owner, snapshot, target, expiresAt, nonce) {
        return createHmac("sha256", this.#key).update(JSON.stringify([
            "cetus/task-file-ref-confirm/v1", owner, snapshot.snapshot_id, snapshot.digest, snapshot.bytes, snapshot.task_id,
            target.taskId, target.hostId, target.sessionId, target.bindingRevision, target.grantEpoch, target.switchRevision, expiresAt, nonce,
        ])).digest("hex");
    }
    macEquals(a, b) {
        const x = Buffer.from(a, "hex");
        const y = Buffer.from(b, "hex");
        return x.length === y.length && timingSafeEqual(x, y);
    }
    proofMatches(proof, target) {
        return proof.kind === "prompt-file-part" && proof.hostId === target.hostId && proof.sessionId === target.sessionId
            && proof.bindingRevision === target.bindingRevision;
    }
    commandJournaled(commandId) {
        const table = this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_commands'").get();
        return Boolean(table && this.#db.prepare("SELECT 1 FROM task_commands WHERE command_id=?").get(commandId));
    }
    commandRows(owner, command) {
        return this.#db.prepare(`SELECT * FROM task_file_references WHERE owner=? AND destination_task_id=? AND command_id=? AND request_id=?
      ORDER BY input_index ASC`).all(owner, command.taskId, command.commandId, command.requestId);
    }
    taskRecord(owner, id) {
        const row = this.#db.prepare("SELECT data FROM task_records WHERE owner=? AND kind='task' AND id=?").get(owner, id);
        if (!row)
            throw new BotError("permission/denied");
        return JSON.parse(String(row.data));
    }
    snapshot(id) {
        return this.#db.prepare("SELECT * FROM task_file_snapshots WHERE snapshot_id=?").get(id);
    }
    snapshotExpired(row) {
        return row.pinned !== 1 && row.expires_at !== null && row.expires_at <= this.#now();
    }
    byConfirmation(mac) {
        return this.#db.prepare("SELECT * FROM task_file_references WHERE confirmation_key=?").get(mac);
    }
    row(id) {
        return this.#db.prepare("SELECT * FROM task_file_references WHERE reference_id=?").get(id);
    }
    rowTarget(row) {
        return { taskId: row.destination_task_id, hostId: row.host_id, sessionId: row.session_id, bindingRevision: row.binding_revision,
            grantEpoch: row.grant_epoch, switchRevision: row.switch_revision };
    }
    hostAuthorized(resolveHost, row) {
        const host = resolveHost(row.host_id);
        return host !== null && host.grantEpoch === row.grant_epoch
            && (host.switchRevision === undefined || host.switchRevision === row.switch_revision);
    }
    owner(scope) {
        return digest(scopeSchema.parse(scope));
    }
    view(stored) {
        const lapsed = LIVE.includes(stored.state) && stored.expires_at <= this.#now();
        const row = lapsed ? { ...stored, state: "expired", reason: "expired", attachment_ref: null } : stored;
        const exposeRef = row.state === "verified" || row.state === "consumed";
        const failure = row.state === "failed" || row.state === "revoked" || row.state === "expired";
        const view = parseBotTaskFileReferenceView({
            referenceId: row.reference_id, snapshotId: row.snapshot_id, digest: row.digest, bytes: row.bytes, name: row.name,
            ...(row.mime ? { mime: row.mime } : {}),
            sourceTaskId: row.source_task_id, destinationTaskId: row.destination_task_id, destinationBindingRevision: row.binding_revision,
            state: row.state,
            ...(failure && row.reason ? { reason: row.reason } : {}),
            ...(exposeRef && row.attachment_ref ? { attachmentRef: row.attachment_ref } : {}),
            ...(row.state === "consumed" ? { consumedAt: row.consumed_at, consumedCommandId: row.command_id, consumedRequestId: row.request_id } : {}),
            createdAt: row.created_at, expiresAt: row.expires_at, updatedAt: row.updated_at, revision: row.revision,
        });
        return view ?? fail("internal/error");
    }
    atomic(fn) {
        if (this.#db.isTransaction)
            return fn();
        this.#db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            this.#db.exec("COMMIT");
            return result;
        }
        catch (error) {
            this.#db.exec("ROLLBACK");
            throw error;
        }
    }
}
class StageFailure extends Error {
    state;
    reason;
    constructor(state, reason) {
        super(reason);
        this.state = state;
        this.reason = reason;
    }
}
function sameTarget(a, b) {
    return a.taskId === b.taskId && a.hostId === b.hostId && a.sessionId === b.sessionId && a.bindingRevision === b.bindingRevision
        && a.grantEpoch === b.grantEpoch && a.switchRevision === b.switchRevision;
}
