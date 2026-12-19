import { TaskQueue, parseTaskQueueRequest } from "./task-queue.js";
export { parseTaskQueueRequest } from "./task-queue.js";
import { isMainThread } from "node:worker_threads";
import { BOT_TASK_LIST_FILTERS, BOT_TASK_QUEUE_EVENT_KIND, BotError, parseBotTaskQueueItemResponse, parseBotTaskQueueListResponse, parseBotTaskQueueSubmitResponse, parseBotTaskStatusReceipt, parseBotTaskContextReadResponse, parseBotTaskEventItem, parseBotTaskEventsResponse, parseBotTaskGetResponse, parseBotTaskListResponse, parseBotTaskPendingHintView, } from "@dsh-mobile/protocol";
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
import { encodeTaskCommand, preflightMessage } from "./task-command.js";
import { z } from "zod";
import { candidateSchema, digest, filterFields, newId, readEvidence, readSources, validateReplies, requireTask, scopeSchema, taskAction, taskId, } from "./task-context.js";
const TASK_VIEW_MAX_BYTES = 224 * 1024;
/** Facts projected per task and pass; the durable watermark resumes the rest on the next read. */
const QUEUE_PROJECTION_BATCH = 128;
/** Bounded passes per read: up to 1024 facts per task and read, the rest on later reads. */
const QUEUE_PROJECTION_PASSES = 8;
const QUEUE_EVENT_SUMMARY = {
    staged: "已暂存补充消息",
    withdrawn: "已撤回暂存消息",
    expired: "暂存消息已过期",
    claimed: "已领取暂存消息，准备提交",
    submitted: "暂存消息已提交至任务",
};
const hostAuthorized = (host, task) => host !== null
    && host.grantEpoch === task.target.grantEpoch
    && (host.switchRevision === undefined || host.switchRevision === task.target.switchRevision);
const DEFAULT_MAX_EVENTS_PER_TASK = 500;
const MAX_PENDING_HINTS_PER_TASK = 64;
const ACTIVE_TASK_STATES = new Set([
    "confirming",
    "authorized",
    "binding",
    "queued",
    "running",
    "waiting_answer",
    "waiting_approval",
    "verifying",
    "review_required",
]);
const page = { cursor: taskId.optional(), limit: z.number().int().min(1).max(50).default(20) };
const messageIds = z.array(taskId).min(1).max(200);
const write = { operationId: taskId };
const revision = z.number().int().positive();
const nonNegSafeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const taskListFilter = z.enum(BOT_TASK_LIST_FILTERS);
const request = z.discriminatedUnion("method", [
    z.strictObject({ method: z.literal("bot/task/resolve"), ...filterFields, ...page, messageIds, taskId: taskId.optional() }),
    z.strictObject({ method: z.literal("bot/task/context/build"), ...write, routeId: taskId, messageIds }),
    z.strictObject({ method: z.literal("bot/task/context/read"), ...page, contextId: taskId, taskId: taskId.optional() }),
    z.strictObject({ method: z.literal("bot/task/context/revise"), ...write, contextId: taskId, expectedRevision: revision, messageIds }),
    z.strictObject({ method: z.literal("bot/task/prepare"), ...write, routeId: taskId, contextId: taskId, actions: z.array(taskAction).min(1).max(5) }),
    z.strictObject({ method: z.literal("bot/task/confirm"), ...write, taskId, previewId: taskId, digest: z.string().regex(/^[a-f0-9]{64}$/u), decision: z.enum(["allow", "deny"]) }),
    z.strictObject({ method: z.literal("bot/task/message"), ...write, taskId, expectedRevision: revision, messageIds, actions: z.array(taskAction).min(1).max(5).optional() }),
    z.strictObject({ method: z.literal("bot/task/detach"), ...write, taskId, expectedRevision: revision }),
    z.strictObject({ method: z.literal("bot/task/list"), ...page, hostId: taskId.optional(), state: taskListFilter.optional() }),
    z.strictObject({ method: z.literal("bot/task/get"), taskId }),
    z.strictObject({ method: z.literal("bot/task/events"), taskId, afterSeq: nonNegSafeInt, limit: z.number().int().min(1).max(50).default(20) }),
]);
function isLivePendingHintState(state) {
    return state === "open" || state === "continued";
}
function isTerminalPendingHintState(state) {
    return state === "settled" || state === "expired" || state === "cancelled" || state === "revoked";
}
function isNonInteractiveTaskState(state) {
    return state === "completed"
        || state === "failed"
        || state === "cancelled"
        || state === "detached"
        || state === "denied"
        || state === "expired"
        || state === "verifying";
}
function pendingClosedSummary(kind, state) {
    const label = kind === "approval" ? "宿主审批请求" : "宿主交互提问";
    switch (state) {
        case "settled": return `${label}已处理`;
        case "expired": return `${label}已过期`;
        case "cancelled": return `${label}已取消`;
        case "revoked": return `${label}已撤销`;
        default: return `${label}已关闭`;
    }
}
function truncateText(text, max) {
    if (text.length <= max)
        return text;
    let end = max;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff)
        end--;
    return text.slice(0, end);
}
function commandRequestId(command) {
    return `task_${taskHash([
        command.platformId, command.accountId, command.nodeId, command.botId,
        command.spaceId, command.hostId, command.taskId, command.commandId,
    ])}`;
}
function receiptPhaseSummary(phase, refusal) {
    if (refusal)
        return refusal === 'busy' ? '主机资源被占用，本次未执行' : '主机资源核验未通过，本次未执行';
    switch (phase) {
        case "bound": return "宿主已确认会话绑定";
        case "accepted": return "宿主已受理任务命令";
        case "queued": return "任务已在宿主排队";
        case "running": return "任务正在宿主执行";
        case "completed": return "任务已完成";
        case "failed": return "任务执行失败";
        case "cancelled": return "任务已取消";
        case "unknown": return "命令回执状态未知";
    }
}
function receiptPhaseBusinessState(phase) {
    switch (phase) {
        case "bound": return "binding";
        case "accepted": return "verifying";
        case "queued": return "queued";
        case "running": return "running";
        case "completed": return "completed";
        case "failed": return "failed";
        case "cancelled": return "cancelled";
        case "unknown": return "verifying";
    }
}
const coordinate = ({ hostId, projectId, versionFamily, workspaceId, sessionId }) => ({ hostId, projectId, versionFamily, workspaceId, ...(sessionId ? { sessionId } : {}) });
const matches = (candidate, filter) => Object.keys(filter).every(key => candidate[key] === filter[key]);
function fingerprint({ updatedAt: _updated, running: _running, title: _title, ...target }) {
    return digest(target);
}
function usable(target, actions, now) {
    requireTask(target.registered && !target.archived && target.online && (!target.skillIds.length || target.skillDigest)
        && (target.expiresAt === undefined || now < target.expiresAt)
        && actions.every(action => target.enforceableActions.includes(action)), "capability/unavailable");
}
// An unprojected reply is only a lower bound. It never supplies a successful status by itself.
function covers(next, floor) {
    if (floor.phase !== 'unknown' && floor.refusalDigest !== next.refusalDigest)
        return false;
    if (next.phase === 'accepted' || (floor.turnId && next.turnId !== floor.turnId))
        return false;
    if (floor.phase === 'completed' || floor.phase === 'failed' || floor.phase === 'cancelled')
        return next.phase === floor.phase && next.sourceSeq === floor.sourceSeq && next.turnId === floor.turnId;
    if (floor.phase === 'running' && next.phase === 'queued')
        return false;
    if (floor.sourceSeq === undefined)
        return true;
    return next.sourceSeq !== undefined && (next.sourceSeq > floor.sourceSeq
        || (next.sourceSeq === floor.sourceSeq && next.phase === floor.phase));
}
// Keep explicit completion evidence if cleanup failed. A different module instance
// with an empty registry must not infer that the original caller has stopped.
const localChecks = new Map();
function inFlight(check) {
    if (!check.pid)
        return false;
    if (check.pid === process.pid) {
        const local = localChecks.get(check.token);
        return !local || (local.db !== null && local.db.isOpen);
    }
    // Signal zero checks existence without delivering a signal. Fail closed on access errors.
    try {
        process.kill(check.pid, 0);
        return true;
    }
    catch (error) {
        return error.code !== 'ESRCH';
    }
}
/** No dispatch or lease acquisition. Source callbacks are supplied by the authenticated caller on every invocation. */
export class TaskService {
    onObservation;
    db;
    journal;
    queue;
    // Preserve full evidence (including an accepted prefix) off the wire and out of the ledger.
    snapshots = new WeakMap();
    now;
    maxEventsPerTask;
    constructor(options) {
        this.db = options.db;
        this.journal = new TaskJournal(this.db);
        this.now = options.now ?? Date.now;
        const maxEvents = options.maxEventsPerTask ?? DEFAULT_MAX_EVENTS_PER_TASK;
        this.maxEventsPerTask = Number.isSafeInteger(maxEvents) && maxEvents >= 1 ? maxEvents : DEFAULT_MAX_EVENTS_PER_TASK;
        this.queue = new TaskQueue(this.db, this.now, this.queueSnapshot.bind(this), {
            project: (owner, id, sources) => { this.projectQueue(owner, id, sources); },
            reserved: (messageId, itemId) => this.queueReserved(messageId, itemId),
            stopActive: (owner, id, turnId) => this.stopActive(owner, id, turnId),
        });
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_records (
        owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,kind,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_command_by_task ON task_records(owner,json_extract(data,'$.command.taskId')) WHERE json_valid(data) AND kind='command';
      CREATE INDEX IF NOT EXISTS task_prepared_by_task ON task_records(owner,json_extract(data,'$.taskId')) WHERE json_valid(data) AND kind='prepared';
      CREATE INDEX IF NOT EXISTS task_receipt_by_task ON task_records(owner,json_extract(data,'$.response.taskId')) WHERE json_valid(data) AND kind='receipt';
      CREATE INDEX IF NOT EXISTS task_invalid_metadata ON task_records(owner,kind) WHERE NOT json_valid(data);
      CREATE TABLE IF NOT EXISTS task_bindings (
        session_key TEXT PRIMARY KEY, owner TEXT NOT NULL, task_id TEXT NOT NULL, UNIQUE(owner,task_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_binding_proofs (
        command_id TEXT PRIMARY KEY, digest TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_events (
        owner TEXT NOT NULL,
        task_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY(owner, task_id, seq)
      ) STRICT;
    `);
    }
    taskBaseUpdatedAt(task) {
        if (typeof task.updatedAt === "number" && Number.isSafeInteger(task.updatedAt) && task.updatedAt >= 0) {
            return task.updatedAt;
        }
        if (typeof task.target.updatedAt === "number" && Number.isSafeInteger(task.target.updatedAt) && task.target.updatedAt >= 0) {
            return task.target.updatedAt;
        }
        return Math.max(0, Math.floor(task.expiresAt - 300_000));
    }
    synthesizeBaselineEvent(owner, task) {
        const context = this.get(owner, "context", task.contextId);
        const recordedAt = this.taskBaseUpdatedAt(task);
        const revision = Math.max(1, task.revision);
        const common = {
            taskId: task.taskId,
            seq: 1,
            revision,
            recordedAt,
            contextId: task.contextId,
            ...(context ? { contextRevision: Math.max(1, context.revision) } : {}),
        };
        switch (task.state) {
            case "confirming":
                return { ...common, kind: "task_prepared", source: "human", summary: "已准备任务预览", state: "confirming" };
            case "denied":
                return { ...common, kind: "task_denied", source: "human", summary: "用户已拒绝授权", state: "denied" };
            case "detached":
                return { ...common, kind: "task_detached", source: "human", summary: "已解绑目标任务", state: "detached" };
            case "review-required":
                return { ...common, kind: "task_context_updated", source: "human", summary: "上下文已更新，需重新确认", state: "review_required" };
            case "created":
                return {
                    ...common,
                    kind: "command_bound",
                    source: "system",
                    summary: "已绑定目标会话",
                    ...(task.target.sessionId ? { sessionId: task.target.sessionId } : {}),
                    state: "binding",
                };
            case "authorized":
            default:
                return { ...common, kind: "task_confirmed", source: "human", summary: "用户已确认授权", state: "authorized" };
        }
    }
    appendEvent(owner, task, draft, options) {
        const write = () => {
            const maxRow = this.db.prepare("SELECT MAX(seq) AS maxSeq FROM task_events WHERE owner=? AND task_id=?").get(owner, task.taskId);
            let maxSeq = typeof maxRow?.maxSeq === "number" ? maxRow.maxSeq : 0;
            if (maxSeq === 0 && !options?.isInitialPrepare) {
                const baseline = this.synthesizeBaselineEvent(owner, options?.baselineTask ?? task);
                this.db.prepare("INSERT INTO task_events(owner, task_id, seq, kind, data) VALUES(?,?,?,?,?)")
                    .run(owner, task.taskId, 1, baseline.kind, JSON.stringify(baseline));
                maxSeq = 1;
            }
            const seq = maxSeq + 1;
            const recordedAt = Math.max(0, Math.floor(draft.recordedAt ?? this.now()));
            const item = {
                taskId: task.taskId,
                seq,
                kind: draft.kind,
                source: draft.source,
                revision: Math.max(1, draft.revision ?? task.revision),
                recordedAt,
                summary: truncateText(draft.summary, 512),
                ...(draft.commandId !== undefined ? { commandId: draft.commandId } : {}),
                ...(draft.requestId !== undefined ? { requestId: draft.requestId } : {}),
                ...(draft.phase !== undefined ? { phase: draft.phase } : {}),
                ...(draft.sessionId !== undefined ? { sessionId: draft.sessionId } : {}),
                ...(draft.turnId !== undefined ? { turnId: draft.turnId } : {}),
                ...(draft.sourceSeq !== undefined ? { sourceSeq: draft.sourceSeq } : {}),
                ...(draft.contextId !== undefined ? { contextId: draft.contextId } : {}),
                ...(draft.contextRevision !== undefined ? { contextRevision: Math.max(1, draft.contextRevision) } : {}),
                ...(draft.state !== undefined ? { state: draft.state } : {}),
                ...(draft.interactionKey !== undefined ? { interactionKey: draft.interactionKey } : {}),
                ...(draft.pendingKind !== undefined ? { pendingKind: draft.pendingKind } : {}),
                ...(draft.kind === BOT_TASK_QUEUE_EVENT_KIND ? {
                    itemId: draft.itemId, ordinal: draft.ordinal, queueRevision: draft.queueRevision, queueState: draft.queueState,
                } : {}),
            };
            this.db.prepare("INSERT INTO task_events(owner, task_id, seq, kind, data) VALUES(?,?,?,?,?)")
                .run(owner, task.taskId, seq, item.kind, JSON.stringify(item));
            const cutoff = seq - this.maxEventsPerTask;
            if (cutoff > 0) {
                this.db.prepare("DELETE FROM task_events WHERE owner=? AND task_id=? AND seq<=?")
                    .run(owner, task.taskId, cutoff);
            }
            return item;
        };
        return this.db.isTransaction ? write() : this.atomic(write);
    }
    readTaskEventWindow(owner, task) {
        const rows = this.db.prepare("SELECT seq, data FROM task_events WHERE owner=? AND task_id=? ORDER BY seq ASC").all(owner, task.taskId);
        if (rows.length === 0) {
            const baseline = this.synthesizeBaselineEvent(owner, task);
            return {
                events: [baseline],
                firstRetainedSeq: 1,
                lastSeq: 1,
                lastRecordedAt: baseline.recordedAt,
            };
        }
        const events = rows.map(row => JSON.parse(String(row.data)));
        return {
            events,
            firstRetainedSeq: events[0].seq,
            lastSeq: events[events.length - 1].seq,
            lastRecordedAt: events[events.length - 1].recordedAt,
        };
    }
    readTaskEventMeta(owner, task) {
        const row = this.db.prepare("SELECT seq, data FROM task_events WHERE owner=? AND task_id=? ORDER BY seq DESC LIMIT 1").get(owner, task.taskId);
        if (!row) {
            return { lastSeq: 1, lastRecordedAt: this.taskBaseUpdatedAt(task) };
        }
        const latest = JSON.parse(String(row.data));
        return { lastSeq: Number(row.seq), lastRecordedAt: latest.recordedAt };
    }
    isBindingProofValid(command, receipt) {
        if (receipt.phase !== "bound" || !receipt.sessionId)
            return false;
        const row = this.db.prepare("SELECT digest FROM task_binding_proofs WHERE command_id=?").get(command.commandId);
        return Boolean(row && row.digest === taskHash([command, receipt.requestId, receipt.sessionId]));
    }
    readReceiptSafe(command) {
        try {
            const receipt = this.journal.status(command);
            if (!receipt)
                return null;
            return { receipt, corrupted: false, missingCoordinates: false };
        }
        catch {
            let missingCoordinates = false;
            try {
                const row = this.db.prepare("SELECT receipt FROM task_commands WHERE command_id=?").get(command.commandId);
                if (row) {
                    const parsed = JSON.parse(String(row.receipt));
                    if (parsed.phase === "bound" || parsed.phase === "accepted" || parsed.phase === "queued") {
                        missingCoordinates = !parsed.sessionId;
                    }
                    else if (parsed.phase === "running" || parsed.phase === "completed" || parsed.phase === "failed") {
                        missingCoordinates = !parsed.sessionId || !parsed.turnId || parsed.sourceSeq === undefined;
                    }
                    else if (parsed.phase === "cancelled") {
                        missingCoordinates = !parsed.sessionId || parsed.sourceSeq === undefined;
                    }
                }
            }
            catch {
                // Keep fail-closed receipt_unknown fallback.
            }
            return {
                receipt: { requestId: commandRequestId(command), phase: "unknown" },
                corrupted: true,
                missingCoordinates,
            };
        }
    }
    hasUncorroboratedCommand(owner, task) {
        const candidates = [
            taskHash([task.taskId, "bind", "initial"]),
            taskHash([task.taskId, "message", task.contextId]),
        ];
        for (const cmdId of candidates) {
            if (!this.get(owner, "command", cmdId)
                && this.db.prepare("SELECT 1 FROM task_commands WHERE command_id=?").get(cmdId)) {
                return true;
            }
        }
        return false;
    }
    // Seed only at initial preparation. Extend inside TaskJournal.begin's transaction.
    // The independent head catches loss/reordering even when both tables agree.
    commandHead(owner, task, verified) {
        if (this.db.prepare(`SELECT 1 FROM task_records WHERE owner=? AND kind IN ('command','receipt','prepared')
      AND NOT json_valid(data) LIMIT 1`).get(owner))
            return;
        const stored = this.get(owner, 'commandHead', task.taskId);
        if (!stored || this.hasUncorroboratedCommand(owner, task))
            return;
        let head = taskHash([owner, task.taskId]);
        let previous = 0;
        const rows = this.db.prepare(`SELECT r.id,r.data,j.rowid AS position,j.*,ctx.data AS context FROM task_records r
      LEFT JOIN task_records ctx ON ctx.owner=r.owner AND ctx.kind='context' AND ctx.id=json_extract(r.data,'$.contextId')
      LEFT JOIN task_commands j ON j.command_id=r.id WHERE r.owner=? AND r.kind='command'
      AND json_valid(r.data) AND json_extract(r.data,'$.command.taskId')=? ORDER BY r.rowid`);
        for (const row of rows.iterate(owner, task.taskId)) {
            const { command, contextId } = JSON.parse(String(row.data));
            if (command.commandId !== row.id || !Number.isSafeInteger(row.position) || Number(row.position) <= previous
                || !row.context)
                return;
            const context = JSON.parse(String(row.context));
            if (context?.contextId !== contextId)
                return;
            try {
                const receipt = this.journal.verifyStoredReceipt(command, row);
                verified?.set(command.commandId, { command, context, receipt });
            }
            catch {
                return;
            }
            previous = Number(row.position);
            head = taskHash([head, command, contextId]);
        }
        if (head !== stored.digest)
            return;
        // Only skip the owner-context scan if every journal ID has metadata for this owner.
        if (!this.db.prepare(`SELECT 1 FROM task_commands j WHERE NOT EXISTS
      (SELECT 1 FROM task_records r WHERE r.owner=? AND r.kind='command' AND r.id=j.command_id) LIMIT 1`).get(owner))
            return head;
        // Legacy orphan checks still cover journal-only rows. Stream owner contexts
        // instead of making unrelated tasks compete for a single 8192-row budget.
        const orphan = this.db.prepare(`SELECT 1 FROM task_commands j WHERE command_id=? AND NOT EXISTS
      (SELECT 1 FROM task_records WHERE owner=? AND kind='command' AND id=j.command_id)`);
        for (const row of this.db.prepare("SELECT id FROM task_records WHERE owner=? AND kind='context'").iterate(owner)) {
            if (orphan.get(taskHash([task.taskId, 'message', row.id]), owner))
                return;
        }
        return head;
    }
    commandAnchors(scope, owner, task) {
        const session = task.target.sessionId;
        if (!session || task.state !== "authorized")
            return;
        const firstCall = this.get(owner, "firstCall", task.taskId);
        const statusCheck = this.get(owner, "statusCheck", task.taskId);
        const rows = this.db.prepare(`SELECT r.id,r.data,j.rowid AS position,j.* FROM task_records r
      LEFT JOIN task_commands j ON j.command_id=r.id WHERE r.owner=? AND r.kind='command'
      AND json_extract(r.data,'$.command.taskId')=? ORDER BY r.rowid ASC`);
        let total = 0, previous = 0;
        let bind, first;
        let current;
        for (const row of rows.iterate(owner, task.taskId)) {
            const entry = JSON.parse(String(row.data));
            const { command: c, contextId } = entry;
            const kind = total === 0 ? "bind" : "message";
            if (!Number.isSafeInteger(row.position) || Number(row.position) <= previous || c.kind !== kind
                || c.commandId !== row.id || c.commandId !== taskHash([task.taskId, kind, total ? contextId : "initial"])
                || c.hostId !== task.target.hostId || c.platformId !== scope.platformId || c.nodeId !== scope.nodeId
                || c.accountId !== scope.accountId || c.botId !== scope.botId || c.spaceId !== scope.spaceId
                || c.revision !== task.bindingRevision - (total ? 0 : 1))
                return;
            let receipt;
            try {
                receipt = this.journal.verifyStoredReceipt(c, row);
            }
            catch {
                return;
            }
            if (receipt.sessionId ? receipt.sessionId !== session : contextId !== task.contextId)
                return;
            if (total === 0) {
                bind = this.projectCommandView(entry, firstCall, statusCheck, false).view;
                if (bind.phase !== "bound" || bind.needsVerification || bind.sessionId !== session)
                    return;
            }
            else if (total === 1) {
                if (current !== contextId)
                    return;
                first = this.projectCommandView(entry, firstCall, statusCheck, false).view;
            }
            previous = Number(row.position);
            current = contextId;
            total++;
        }
        if (!bind || !first || current !== task.contextId)
            return;
        return { bind, first, total };
    }
    projectCommandView(entry, firstCall, statusCheck, bindRefusalSupported) {
        const { command, contextId } = entry;
        const status = this.readReceiptSafe(command);
        const receipt = status?.receipt ?? { requestId: commandRequestId(command), phase: "unknown" };
        const guardActive = firstCall?.commandId === command.commandId || statusCheck?.commandId === command.commandId;
        const phase = receipt.phase;
        // Only the node's own durable observation under a negotiated channel counts. A read failure falls back to unknown.
        const confirmed = bindRefusalSupported && status && !status.corrupted && !guardActive && command.kind === "bind"
            ? (() => { try {
                return this.journal.bindDecisions.confirmed(command, receipt.requestId);
            }
            catch {
                return;
            } })()
            : undefined;
        let needsVerification = false;
        let verificationReason;
        if (guardActive) {
            needsVerification = true;
            verificationReason = "in_flight_check";
        }
        else if (confirmed) {
            // The host proved it refused before creating. Nothing was created; no status check is owed.
        }
        else if (!status || status.corrupted || phase === "unknown") {
            needsVerification = true;
            verificationReason = status?.missingCoordinates ? "missing_coordinates" : "receipt_unknown";
        }
        else if (phase === "bound") {
            if (!receipt.sessionId || !this.isBindingProofValid(command, receipt)) {
                needsVerification = true;
                verificationReason = "missing_coordinates";
            }
        }
        else if (phase === "accepted") {
            needsVerification = true;
            verificationReason = receipt.sessionId ? "receipt_unknown" : "missing_coordinates";
        }
        else if (phase === "queued") {
            if (!receipt.sessionId) {
                needsVerification = true;
                verificationReason = "missing_coordinates";
            }
        }
        else if (phase === "running" || phase === "completed" || phase === "failed") {
            if (!receipt.sessionId || !receipt.turnId || receipt.sourceSeq === undefined) {
                needsVerification = true;
                verificationReason = "missing_coordinates";
            }
        }
        else if (phase === "cancelled") {
            if (!receipt.sessionId || receipt.sourceSeq === undefined) {
                needsVerification = true;
                verificationReason = "missing_coordinates";
            }
        }
        const view = {
            commandId: command.commandId,
            requestId: receipt.requestId,
            kind: command.kind,
            revision: command.revision,
            phase,
            ...(!needsVerification && receipt.refusal ? { refusal: receipt.refusal } : {}),
            ...(confirmed && bindRefusalSupported
                ? { bindRefusal: { refusal: confirmed.refusal, sourceSeq: confirmed.sourceSeq } } : {}),
            ...(receipt.sessionId !== undefined ? { sessionId: receipt.sessionId } : {}),
            ...(receipt.turnId !== undefined ? { turnId: receipt.turnId } : {}),
            ...(receipt.sourceSeq !== undefined ? { sourceSeq: receipt.sourceSeq } : {}),
            needsVerification,
            ...(verificationReason !== undefined ? { verificationReason } : {}),
        };
        return { view, contextId };
    }
    readProjectedPendingHints(owner, task, syncedAt) {
        const sessionId = task.target.sessionId;
        if (!sessionId)
            return [];
        const stored = this.get(owner, "pendingHints", task.taskId);
        if (!stored || stored.sessionId !== sessionId || !Array.isArray(stored.entries))
            return [];
        const seen = new Set();
        const out = [];
        const taskClosed = task.state === "detached" || task.state === "denied";
        for (const entry of stored.entries) {
            if (!entry)
                continue;
            const parsed = parseBotTaskPendingHintView(entry.hint);
            if (!parsed || parsed.taskId !== task.taskId || parsed.sessionId !== sessionId || seen.has(parsed.interactionKey)) {
                continue;
            }
            seen.add(parsed.interactionKey);
            if (isLivePendingHintState(parsed.state)) {
                if (taskClosed) {
                    out.push({ ...parsed, state: "revoked" });
                }
                else if (parsed.expiresAt !== undefined && parsed.expiresAt <= syncedAt) {
                    out.push({ ...parsed, state: "expired" });
                }
                else {
                    out.push(parsed);
                }
            }
            else {
                out.push(parsed);
            }
            if (out.length >= MAX_PENDING_HINTS_PER_TASK)
                break;
        }
        return out;
    }
    isTaskPendingSyncable(owner, task, now) {
        if (!task.target.sessionId || task.state === "detached" || task.state === "denied") {
            return false;
        }
        if (now >= task.expiresAt) {
            return false;
        }
        const firstCall = this.get(owner, "firstCall", task.taskId);
        const statusCheck = this.get(owner, "statusCheck", task.taskId);
        const commandRows = this.db.prepare("SELECT data FROM task_records WHERE owner=? AND kind='command' AND json_extract(data,'$.command.taskId')=? ORDER BY rowid DESC LIMIT 200").all(owner, task.taskId).reverse();
        const bindRefusalSupported = false;
        const projectedEntries = commandRows
            .map(row => JSON.parse(String(row.data)))
            .map(entry => this.projectCommandView(entry, firstCall, statusCheck, bindRefusalSupported));
        const currentContextEntry = [...projectedEntries].reverse().find(entry => entry.view.kind === "message" && entry.contextId === task.contextId);
        if (currentContextEntry
            && !currentContextEntry.view.needsVerification
            && (currentContextEntry.view.phase === "completed"
                || currentContextEntry.view.phase === "failed"
                || currentContextEntry.view.phase === "cancelled")) {
            return false;
        }
        return true;
    }
    /**
     * Atomically reconcile zero-content pending interaction hints for a bound task session.
     * Enforces exact taskId/sessionId binding, zero extra fields, monotonic non-reusable
     * interactionKeys, idempotent pending_opened/pending_closed events, and a 64-hint cap.
     */
    syncPendingHints(input, id, hints, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        sources?.assertAccess();
        requireTask(taskId.safeParse(id).success, "protocol/args-invalid");
        requireTask(Array.isArray(hints) && hints.length <= MAX_PENDING_HINTS_PER_TASK, "protocol/args-invalid");
        return this.atomic(() => {
            sources?.assertAccess();
            const task = this.load(owner, "task", id);
            const now = Math.max(0, Math.floor(this.now()));
            requireTask(this.isTaskPendingSyncable(owner, task, now), "dsh/target-changed");
            const sessionId = task.target.sessionId;
            if (!sessionId)
                throw new BotError("dsh/target-changed");
            const validated = [];
            const seenKeys = new Set();
            for (const raw of hints) {
                const parsed = parseBotTaskPendingHintView(raw);
                requireTask(parsed !== null
                    && parsed.taskId === task.taskId
                    && parsed.sessionId === sessionId
                    && !seenKeys.has(parsed.interactionKey), "protocol/args-invalid");
                seenKeys.add(parsed.interactionKey);
                validated.push(parsed);
            }
            const rawStored = this.get(owner, "pendingHints", task.taskId);
            const priorEntries = rawStored && rawStored.sessionId === sessionId && Array.isArray(rawStored.entries)
                ? rawStored.entries.filter(entry => entry
                    && parseBotTaskPendingHintView(entry.hint) !== null
                    && entry.hint.taskId === task.taskId
                    && entry.hint.sessionId === sessionId)
                : [];
            let nextOrder = rawStored
                && rawStored.sessionId === sessionId
                && Number.isSafeInteger(rawStored.nextOrder)
                && rawStored.nextOrder >= 0
                ? rawStored.nextOrder
                : priorEntries.length;
            const byKey = new Map();
            for (const entry of priorEntries) {
                byKey.set(entry.hint.interactionKey, entry);
            }
            let changed = false;
            const incomingKeys = new Set();
            const eventsToAppend = [];
            for (const incoming of validated) {
                incomingKeys.add(incoming.interactionKey);
                const existing = byKey.get(incoming.interactionKey);
                if (existing) {
                    requireTask(existing.hint.kind === incoming.kind, "dsh/target-changed");
                }
                const existingExpired = existing !== undefined
                    && isLivePendingHintState(existing.hint.state)
                    && existing.hint.expiresAt !== undefined
                    && existing.hint.expiresAt <= now;
                const incomingExpired = isLivePendingHintState(incoming.state)
                    && incoming.expiresAt !== undefined
                    && incoming.expiresAt <= now;
                const effectiveState = isLivePendingHintState(incoming.state) && (incomingExpired || existingExpired)
                    ? "expired"
                    : incoming.state;
                const normalizedIncoming = effectiveState === incoming.state
                    ? incoming
                    : {
                        ...incoming,
                        state: effectiveState,
                        ...(existingExpired && existing?.hint.expiresAt !== undefined
                            ? { expiresAt: existing.hint.expiresAt }
                            : {}),
                    };
                if (!existing) {
                    byKey.set(incoming.interactionKey, { hint: normalizedIncoming, order: ++nextOrder });
                    changed = true;
                    if (isLivePendingHintState(normalizedIncoming.state)) {
                        eventsToAppend.push({
                            kind: "pending_opened",
                            source: "dsh",
                            sessionId,
                            interactionKey: normalizedIncoming.interactionKey,
                            pendingKind: normalizedIncoming.kind,
                            state: normalizedIncoming.kind === "approval" ? "waiting_approval" : "waiting_answer",
                            summary: normalizedIncoming.kind === "approval" ? "宿主发起了审批请求" : "宿主发起了交互提问",
                            recordedAt: now,
                        });
                    }
                }
                else if (isTerminalPendingHintState(existing.hint.state)) {
                    // Monotonic non-reusable interactionKey rule: never reopen or overwrite a terminal hint.
                }
                else if (isLivePendingHintState(normalizedIncoming.state)) {
                    if (existing.hint.state !== normalizedIncoming.state
                        || existing.hint.expiresAt !== normalizedIncoming.expiresAt) {
                        byKey.set(incoming.interactionKey, { hint: normalizedIncoming, order: existing.order });
                        changed = true;
                    }
                }
                else {
                    const closedExpiresAt = existingExpired && isLivePendingHintState(incoming.state)
                        ? existing.hint.expiresAt
                        : (normalizedIncoming.expiresAt ?? existing.hint.expiresAt);
                    const closedHint = {
                        taskId: task.taskId,
                        sessionId,
                        kind: existing.hint.kind,
                        interactionKey: existing.hint.interactionKey,
                        state: normalizedIncoming.state,
                        ...(closedExpiresAt !== undefined ? { expiresAt: closedExpiresAt } : {}),
                    };
                    byKey.set(incoming.interactionKey, { hint: closedHint, order: ++nextOrder });
                    changed = true;
                    eventsToAppend.push({
                        kind: "pending_closed",
                        source: "dsh",
                        sessionId,
                        interactionKey: closedHint.interactionKey,
                        pendingKind: closedHint.kind,
                        summary: pendingClosedSummary(closedHint.kind, closedHint.state),
                        recordedAt: now,
                    });
                }
            }
            for (const [key, entry] of byKey) {
                if (incomingKeys.has(key))
                    continue;
                if (!isLivePendingHintState(entry.hint.state))
                    continue;
                const expiredNow = entry.hint.expiresAt !== undefined && entry.hint.expiresAt <= now;
                const closedState = expiredNow ? "expired" : "cancelled";
                const closedHint = {
                    ...entry.hint,
                    state: closedState,
                };
                byKey.set(key, { hint: closedHint, order: ++nextOrder });
                changed = true;
                eventsToAppend.push({
                    kind: "pending_closed",
                    source: "dsh",
                    sessionId,
                    interactionKey: closedHint.interactionKey,
                    pendingKind: closedHint.kind,
                    summary: expiredNow
                        ? pendingClosedSummary(closedHint.kind, "expired")
                        : closedHint.kind === "approval"
                            ? "宿主审批请求已关闭"
                            : "宿主交互提问已关闭",
                    recordedAt: now,
                });
            }
            const liveEntries = [...byKey.values()]
                .filter(entry => isLivePendingHintState(entry.hint.state))
                .sort((a, b) => a.order - b.order);
            const closedBudget = Math.max(0, MAX_PENDING_HINTS_PER_TASK - liveEntries.length);
            const closedEntries = [...byKey.values()]
                .filter(entry => !isLivePendingHintState(entry.hint.state))
                .sort((a, b) => b.order - a.order)
                .slice(0, closedBudget);
            const retainedEntries = [...liveEntries, ...closedEntries];
            if (changed || !rawStored || rawStored.sessionId !== sessionId || retainedEntries.length !== priorEntries.length) {
                const record = {
                    sessionId,
                    nextOrder,
                    entries: retainedEntries,
                };
                this.save(owner, "pendingHints", task.taskId, record);
            }
            for (const draft of eventsToAppend) {
                this.appendEvent(owner, task, draft);
            }
            return retainedEntries.map(entry => entry.hint);
        });
    }
    /**
     * P4-D: resolve the owned task and its current host authorization for `bot/task/file/*`.
     * Throws `permission/denied` when the task is not this scope's or its host grant/switch changed.
     * Never dials a host; snapshots of an expired task stay readable.
     */
    fileTarget(input, id, resolveHost) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(taskId.safeParse(id).success, "protocol/args-invalid");
        const task = this.load(owner, "task", id);
        const host = resolveHost(task.target.hostId);
        requireTask(host !== null && host.grantEpoch === task.target.grantEpoch
            && (host.switchRevision === undefined || host.switchRevision === task.target.switchRevision), "permission/denied");
        const sessionId = task.target.sessionId;
        return {
            taskId: task.taskId,
            hostId: task.target.hostId,
            ...(sessionId ? { sessionId } : {}),
            bindingRevision: task.bindingRevision,
            grantEpoch: task.target.grantEpoch,
            switchRevision: task.target.switchRevision,
            bound: Boolean(sessionId) && task.state !== "detached" && task.state !== "denied",
        };
    }
    /**
     * P5 single-writer event idempotency seam.
     * Atomically deduplicates a source-keyed event against `task_records(owner, 'eventSource', ...)`
     * before appending to `task_events`, so pruned old facts never resurrect on replay while
     * keeping the `task_events(owner, task_id, seq, kind, data)` schema unchanged.
     *
     * The `eventSource` dedupe rows are kept on purpose after their events are pruned from
     * `task_events`: deleting them would let a replayed source fact append again. They are only
     * removed together with the task record itself; this runtime has no task-retirement path yet,
     * so today they live as long as the task record.
     *
     * The optional `sources` argument only adds an access fence. Omitting it skips every access
     * check, so callers outside the internal single-writer seam must always pass it.
     */
    appendDedupedEvent(input, id, sourceKey, draft, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        sources?.assertAccess();
        requireTask(taskId.safeParse(id).success, "protocol/args-invalid");
        requireTask(typeof sourceKey === "string" && sourceKey.trim().length > 0 && sourceKey.length <= 256, "protocol/args-invalid");
        requireTask(draft !== null && typeof draft === "object" && !Array.isArray(draft) && typeof draft.summary === "string", "protocol/args-invalid");
        let dedupeId;
        try {
            dedupeId = taskHash([id, sourceKey]);
        }
        catch {
            throw new BotError("protocol/args-invalid");
        }
        return this.atomic(() => {
            sources?.assertAccess();
            const task = this.load(owner, "task", id);
            return this.appendDeduped(owner, task, dedupeId, draft);
        });
    }
    // Runs inside the caller's write transaction. Dedupe rows outlive event pruning.
    appendDeduped(owner, task, dedupeId, draft) {
        const existing = this.get(owner, "eventSource", dedupeId);
        if (existing) {
            const existingSeq = typeof existing.seq === "number" && Number.isSafeInteger(existing.seq) && existing.seq >= 1
                ? existing.seq
                : null;
            return { appended: false, seq: existingSeq };
        }
        const event = this.appendEvent(owner, task, draft);
        requireTask(parseBotTaskEventItem(event) !== null, "protocol/args-invalid");
        this.save(owner, "eventSource", dedupeId, { seq: event.seq, taskId: task.taskId });
        return { appended: true, seq: event.seq };
    }
    // `revision` is the task revision at append time, like every other event; anchor revisions stay in the queue view.
    queueEventDraft(fact, task) {
        const state = fact.state;
        return {
            kind: BOT_TASK_QUEUE_EVENT_KIND,
            source: state === "expired" ? "system" : state === "submitted" ? "bot" : "human",
            summary: state === "staged" && fact.queueRevision > 1 ? "已修改暂存消息" : QUEUE_EVENT_SUMMARY[state],
            revision: task.revision,
            recordedAt: fact.recordedAt,
            contextId: fact.contextId,
            contextRevision: fact.contextRevision,
            ...(state === "submitted" && fact.commandId ? { commandId: fact.commandId } : {}),
            itemId: fact.itemId,
            ordinal: fact.ordinal,
            queueRevision: fact.queueRevision,
            queueState: state,
        };
    }
    /**
     * Second phase of a queue write: map each committed fact revision to exactly one `queue_item_updated` event,
     * keyed by the fact `sourceKey` through the `eventSource` dedupe rows. A durable per-task watermark (fact rowid
     * plus that fact's sourceKey) bounds the work; legacy facts written before the integration are back-filled the
     * same way. When the fact at the mark is gone or different (queue tables recreated, VACUUM renumbering), the
     * scan restarts from 0 and the dedupe rows keep it exactly-once. At most {@link QUEUE_PROJECTION_PASSES} batches,
     * each in its own transaction, never nested; refused without current access. Returns the number of facts scanned.
     */
    projectQueue(owner, id, sources) {
        requireTask(isMainThread && !this.db.isTransaction, "dsh/target-changed");
        sources.assertAccess();
        const pending = () => {
            const saved = this.get(owner, "queueWatermark", id);
            const valid = !!saved && Number.isSafeInteger(saved.rowid) && saved.rowid > 0
                && typeof saved.sourceKey === "string" && this.queue.factKeyAt(owner, id, saved.rowid) === saved.sourceKey;
            const mark = valid ? saved.rowid : 0;
            return { mark, todo: this.queue.lastFact(owner, id) > mark || (!!saved && !valid) };
        };
        let scanned = 0;
        for (let pass = 0; pass < QUEUE_PROJECTION_PASSES; pass++) {
            // Pure reads stay lock-free when nothing is pending.
            if (!pending().todo)
                break;
            const rows = this.atomic(() => {
                sources.assertAccess();
                const { mark } = pending();
                const task = this.get(owner, "task", id);
                if (!task)
                    return -1;
                const batch = this.queue.pendingFacts(owner, id, mark, QUEUE_PROJECTION_BATCH);
                let last = mark;
                let key;
                for (const { rowid, fact } of batch) {
                    requireTask(fact.taskId === id && rowid > last, "dsh/target-changed");
                    this.appendDeduped(owner, task, taskHash([id, fact.sourceKey]), this.queueEventDraft(fact, task));
                    last = rowid;
                    key = fact.sourceKey;
                }
                if (key)
                    this.save(owner, "queueWatermark", id, { rowid: last, sourceKey: key });
                else
                    this.db.prepare("DELETE FROM task_records WHERE owner=? AND kind='queueWatermark' AND id=?").run(owner, id);
                return batch.length;
            });
            if (rows < 0)
                break;
            scanned += rows;
            if (rows < QUEUE_PROJECTION_BATCH)
                break;
        }
        return scanned;
    }
    // P4 reads re-run the projection. A refused or damaged queue never fails the read itself.
    projectQueueForRead(owner, id, sources) {
        try {
            this.projectQueue(owner, id, sources);
        }
        catch (error) {
            if (!(error instanceof BotError))
                throw error;
        }
    }
    /**
     * Message already part of any task context, or the head of another live queue item.
     * Callers only ask after their own `readMessage` returned this exact message (account, thread and space
     * verified), so the answer only concerns the caller's own message. The scan is deliberately not limited to the
     * caller's owner digest: device, account, node and grant epochs change that digest for the same person, and the
     * same message must stay used across those changes. The only outcome is a generic refusal.
     */
    queueReserved(messageId, itemId) {
        const context = this.db.prepare(`SELECT 1 FROM task_records c, json_each(c.data,'$.messageIds') m
      WHERE c.kind='context' AND m.value=? LIMIT 1`).get(messageId);
        if (context)
            return true;
        return !!this.db.prepare(`SELECT 1 FROM task_queue_items i JOIN task_queue_facts f USING(owner,item_id)
      WHERE f.revision=i.head AND i.item_id<>? AND json_extract(f.data,'$.messageId')=?
        AND json_extract(f.data,'$.state') IN ('staged','claimed') LIMIT 1`).get(itemId, messageId);
    }
    /** A stop request only holds while its own turn has not reached a terminal receipt. */
    stopActive(owner, id, turnId) {
        const rows = this.db.prepare(`SELECT data FROM task_records WHERE owner=? AND kind='command'
      AND json_extract(data,'$.command.taskId')=? AND json_extract(data,'$.command.kind')='message'`).all(owner, id);
        let seen = false;
        for (const row of rows) {
            const receipt = this.journal.status(JSON.parse(String(row.data)).command);
            if (receipt?.turnId !== turnId)
                continue;
            seen = true;
            if (!["completed", "failed", "cancelled"].includes(receipt.phase))
                return true;
        }
        // Fail closed if the stopped turn can no longer be found.
        return !seen;
    }
    projectTaskDetail(scope, owner, task, hostInfo, viewCtx, syncedAt) {
        const context = this.get(owner, "context", task.contextId);
        const contextRevision = Math.max(1, context?.revision ?? 1);
        const firstCall = this.get(owner, "firstCall", task.taskId);
        const statusCheck = this.get(owner, "statusCheck", task.taskId);
        const activeGuard = firstCall ?? statusCheck;
        const commandRows = this.db.prepare("SELECT data FROM task_records WHERE owner=? AND kind='command' AND json_extract(data,'$.command.taskId')=? ORDER BY rowid DESC LIMIT 200").all(owner, task.taskId).reverse();
        const bindRefusalSupported = viewCtx.bindRefusalSupported === true && viewCtx.canExecute
            && hostAuthorized(hostInfo, task) && hostInfo.online === true && !task.target.sessionId
            && task.state === "authorized" && syncedAt < task.expiresAt && !!this.commandHead(owner, task);
        const projectedEntries = commandRows
            .map(row => JSON.parse(String(row.data)))
            .map(entry => this.projectCommandView(entry, firstCall, statusCheck, bindRefusalSupported));
        const commands = projectedEntries.map(({ view }) => {
            if (viewCtx.taskRefusalSupported || !view.refusal)
                return view;
            const { refusal: _reason, ...legacy } = view;
            return legacy;
        });
        const latestCommand = commands.length > 0 ? commands[commands.length - 1] : undefined;
        const currentContextEntry = [...projectedEntries].reverse().find(entry => task.target.sessionId
            ? entry.view.kind === "message" && entry.contextId === task.contextId
            : entry.view.kind === "bind");
        const currentContextCommand = currentContextEntry?.view;
        const blockingHistorical = [...projectedEntries].reverse().find(entry => {
            if (entry === currentContextEntry)
                return false;
            if (!entry.view.needsVerification)
                return false;
            // Superseded `accepted` commands from an already-replaced context are explicitly allowed by P3 history/message rules.
            if (entry.view.phase === "accepted" && entry.contextId !== task.contextId)
                return false;
            return true;
        })?.view;
        const unverifiedCommand = (currentContextCommand?.needsVerification ? currentContextCommand : undefined)
            ?? blockingHistorical;
        const uncorroborated = this.hasUncorroboratedCommand(owner, task);
        const expired = syncedAt >= task.expiresAt;
        let state;
        let needsVerification = false;
        let verificationReason;
        let summary;
        if (task.state === "detached") {
            state = "detached";
            summary = "任务已解绑";
        }
        else if (task.state === "denied") {
            state = "denied";
            summary = "用户已拒绝授权";
        }
        else if (task.state === "review-required") {
            if (activeGuard) {
                state = "verifying";
                needsVerification = true;
                verificationReason = "in_flight_check";
                summary = "正在或需要核对宿主命令回执";
            }
            else if (unverifiedCommand) {
                state = "verifying";
                needsVerification = true;
                verificationReason = unverifiedCommand.verificationReason ?? "receipt_unknown";
                summary = "命令回执尚未确认，需核对宿主状态";
            }
            else {
                state = "review_required";
                needsVerification = true;
                verificationReason = "context_review_required";
                summary = "上下文或权限限制已变更，需重新确认";
            }
        }
        else if (task.state === "confirming") {
            if (expired) {
                state = "expired";
                verificationReason = "grant_expired";
                summary = "任务预览已过期，需重新解析并确认";
            }
            else {
                state = "confirming";
                summary = "等待用户确认授权";
            }
        }
        else if (task.state === "created") {
            if (activeGuard) {
                state = "verifying";
                needsVerification = true;
                verificationReason = "in_flight_check";
                summary = "正在或需要核对宿主命令回执";
            }
            else if (unverifiedCommand) {
                state = "verifying";
                needsVerification = true;
                verificationReason = unverifiedCommand.verificationReason ?? "receipt_unknown";
                summary = "命令回执尚未确认，需核对宿主状态";
            }
            else if (expired) {
                state = "expired";
                verificationReason = "grant_expired";
                summary = "任务授权已过期，需重新确认";
            }
            else {
                state = "binding";
                if (hostInfo.online === false) {
                    verificationReason = "host_offline";
                }
                else if (!viewCtx.canExecute) {
                    verificationReason = "write_disabled";
                }
                summary = "目标会话已绑定，等待发送指令";
            }
        }
        else {
            if (activeGuard) {
                state = "verifying";
                needsVerification = true;
                verificationReason = "in_flight_check";
                summary = "正在或需要核对宿主命令回执";
            }
            else if (uncorroborated) {
                state = "verifying";
                needsVerification = true;
                verificationReason = "receipt_unknown";
                summary = "存在未确认的命令记录，需核对原宿主状态";
            }
            else if (unverifiedCommand) {
                state = "verifying";
                needsVerification = true;
                verificationReason = unverifiedCommand.verificationReason ?? "receipt_unknown";
                summary = verificationReason === "missing_coordinates"
                    ? "命令回执缺少完整坐标，需核对宿主状态"
                    : "等待核对原命令回执";
            }
            else if (currentContextCommand) {
                switch (currentContextCommand.phase) {
                    case "completed":
                        state = "completed";
                        summary = "任务已完成";
                        break;
                    case "failed":
                        state = "failed";
                        summary = "任务执行失败";
                        break;
                    case "cancelled":
                        state = "cancelled";
                        summary = receiptPhaseSummary("cancelled", currentContextCommand.refusal);
                        break;
                    case "running":
                        state = "running";
                        summary = "任务正在宿主执行";
                        break;
                    case "queued":
                        state = "queued";
                        summary = "任务已在宿主排队";
                        break;
                    case "bound":
                        if (expired) {
                            state = "expired";
                            verificationReason = "grant_expired";
                            summary = "任务授权已过期，需重新确认";
                        }
                        else {
                            state = "binding";
                            if (hostInfo.online === false) {
                                verificationReason = "host_offline";
                            }
                            else if (!viewCtx.canExecute) {
                                verificationReason = "write_disabled";
                            }
                            summary = "目标会话已绑定，等待发送指令";
                        }
                        break;
                    default:
                        if (currentContextCommand.bindRefusal) {
                            // Verified pre-create refusal: the session was never created and the task is closed for this intent.
                            state = "cancelled";
                            summary = currentContextCommand.bindRefusal.refusal === "busy"
                                ? "宿主在创建会话前拒绝：工作区资源被占用，未创建会话"
                                : "宿主在创建会话前拒绝：无法核验工作区资源，未创建会话";
                        }
                        else {
                            state = "verifying";
                            needsVerification = true;
                            verificationReason = "receipt_unknown";
                            summary = "等待核对原命令回执";
                        }
                        break;
                }
            }
            else if (expired) {
                state = "expired";
                verificationReason = "grant_expired";
                summary = "任务授权已过期，需重新确认";
            }
            else {
                state = "authorized";
                if (hostInfo.online === false) {
                    verificationReason = "host_offline";
                    summary = "已授权，目标宿主当前离线";
                }
                else if (!viewCtx.canExecute) {
                    verificationReason = "write_disabled";
                    summary = "已授权，当前节点未开启任务写入执行";
                }
                else {
                    summary = "已授权，等待发送至目标宿主";
                }
            }
        }
        const pendingHints = this.readProjectedPendingHints(owner, task, syncedAt);
        if (task.state === "authorized"
            && !activeGuard
            && !uncorroborated
            && !unverifiedCommand
            && !isNonInteractiveTaskState(state)) {
            const hasLiveApproval = pendingHints.some(hint => isLivePendingHintState(hint.state) && hint.kind === "approval");
            const hasLiveQuestion = !hasLiveApproval && pendingHints.some(hint => isLivePendingHintState(hint.state) && hint.kind === "question");
            if (hasLiveApproval) {
                state = "waiting_approval";
                needsVerification = false;
                verificationReason = undefined;
                summary = "等待审批，请前往原工作台或待办卡核对";
            }
            else if (hasLiveQuestion) {
                state = "waiting_answer";
                needsVerification = false;
                verificationReason = undefined;
                summary = "等待回答提问，请前往原工作台核对原问题";
            }
        }
        const hostOffline = hostInfo.online === false;
        const isActiveState = ACTIVE_TASK_STATES.has(state);
        if (hostOffline && isActiveState && verificationReason === undefined) {
            verificationReason = "host_offline";
        }
        const eventMeta = this.readTaskEventMeta(owner, task);
        const updatedAt = Math.max(this.taskBaseUpdatedAt(task), eventMeta.lastRecordedAt);
        const deniedActions = [...new Set([...(task.deniedActions ?? []), ...this.restrictions(owner, task.taskId)])];
        const isTerminal = state === "completed" || state === "failed" || state === "cancelled";
        const canExecute = !hostOffline
            && viewCtx.canExecute
            && (task.state === "authorized" || task.state === "created")
            && Boolean(task.grantId)
            && !expired
            && !isTerminal;
        const canReconcileStatus = !hostOffline
            && viewCtx.canExecute
            && task.state === "authorized"
            && Boolean(task.grantId)
            && !expired
            && Boolean(currentContextCommand)
            && !currentContextCommand.bindRefusal
            && (currentContextCommand.needsVerification
                || !["completed", "failed", "cancelled"].includes(currentContextCommand.phase));
        const target = {
            hostId: task.target.hostId,
            ...(hostInfo.hostName ? { hostName: truncateText(hostInfo.hostName, 256) } : {}),
            projectId: task.target.projectId,
            versionFamily: task.target.versionFamily,
            workspaceId: task.target.workspaceId,
            ...(task.target.sessionId ? { sessionId: task.target.sessionId } : {}),
            title: truncateText(task.target.title, 512),
            ...(hostInfo.online !== undefined ? { hostOnline: hostInfo.online } : {}),
        };
        const taskView = {
            taskId: task.taskId,
            originThreadId: scope.threadId,
            spaceId: scope.spaceId,
            revision: Math.max(1, task.revision),
            bindingRevision: Math.max(1, task.bindingRevision),
            lastSeq: eventMeta.lastSeq,
            state,
            recordState: task.state,
            title: truncateText(task.target.title, 512),
            target,
            actions: [...task.actions],
            deniedActions,
            contextId: task.contextId,
            contextDigest: task.contextDigest,
            contextRevision,
            ...(latestCommand ? { latestCommand } : {}),
            needsVerification,
            ...(verificationReason !== undefined ? { verificationReason } : {}),
            ...(summary !== undefined ? { summary: truncateText(summary, 512) } : {}),
            canExecute,
            canReconcileStatus,
            updatedAt,
            syncedAt,
            expiresAt: Math.max(0, Math.floor(task.expiresAt)),
        };
        return { task: taskView, commands, pendingHints };
    }
    // The unbound task has no session coordinate to compare against a cached receipt.
    bindingVerified(command, receipt) {
        const row = this.db.prepare('SELECT digest FROM task_binding_proofs WHERE command_id=?').get(command.commandId);
        if (!row)
            return false;
        requireTask(receipt.phase === 'bound' && row.digest === taskHash([command, receipt.requestId, receipt.sessionId]), 'dsh/target-changed');
        return true;
    }
    observeCommand(scope, grant, command, receipt) {
        const { hostId, sessionId, grantEpoch, switchRevision } = grant.target;
        if (!this.onObservation || command.kind !== 'message' || !sessionId || !grant.messages.length
            || grant.messages.some(m => m.threadId !== scope.threadId || m.spaceId !== scope.spaceId || m.source !== 'human'))
            return;
        const sourceMessageIds = grant.messages.map(m => m.messageId);
        const requestId = commandRequestId(command);
        const origin = { scope: { ...scope }, sourceMessageIds, sourceMessageId: sourceMessageIds.at(-1),
            hostId, sessionId, grantEpoch, switchRevision, taskId: command.taskId, commandId: command.commandId, requestId };
        const owner = digest(scope);
        const identity = taskHash(origin);
        if (!receipt) {
            this.save(owner, 'coordOrigin', command.commandId, { identity });
            this.onObservation({ ...origin, phase: 'recorded' });
            return;
        }
        // The journal commits independently. An exact status check may repair the projection after a crash.
        const { phase, sourceSeq, turnId } = receipt;
        if (receipt.requestId !== requestId || receipt.sessionId !== sessionId || phase === 'bound' || phase === 'unknown'
            || (phase !== 'accepted' && sourceSeq === undefined))
            return;
        const prior = this.get(owner, 'coordOrigin', command.commandId);
        const progress = taskHash(receipt);
        if (prior?.identity !== identity || prior.progress === progress)
            return;
        this.onObservation({ ...origin, phase, ...(turnId ? { turnId } : {}), ...(sourceSeq === undefined ? {} : { sourceSeq }) });
        this.save(owner, 'coordOrigin', command.commandId, { identity, progress });
    }
    project(owner, command, reply, grant, kind, token) {
        const priorReceipt = this.journal.status(command);
        if (command.kind === 'message') {
            // Persist before projection. A crash or failed write must not let an old accepted reply release the task.
            const current = priorReceipt;
            const { phase, sourceSeq, turnId } = reply;
            const valid = current && reply.requestId === current.requestId && reply.sessionId === grant.target.sessionId
                && ['queued', 'running', 'completed', 'failed', 'cancelled'].includes(phase)
                && sourceSeq !== undefined && Number.isSafeInteger(sourceSeq) && sourceSeq >= 0
                && (taskId.safeParse(turnId).success || ((phase === 'queued' || phase === 'cancelled') && turnId === undefined)) && covers(reply, current);
            const patch = { requireProgress: true, ...(valid ? { floor: { phase, sourceSeq, turnId, refusalDigest: reply.refusalDigest } } : {}) };
            const marked = this.db.prepare(`UPDATE task_records SET data=json_patch(data,?)
        WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.token')=?`)
                .run(JSON.stringify(patch), owner, kind, command.taskId, token);
            requireTask(marked.changes === 1 && reply.sessionId === grant.target.sessionId, 'dsh/target-changed');
        }
        const saved = this.journal.record(command, reply);
        const durable = this.journal.status(command);
        requireTask(durable && taskHash(durable) === taskHash(saved), 'dsh/target-changed');
        if (saved.phase === 'bound') {
            // Only a validated external reply can supply a missing coordinate after interruption.
            this.db.prepare('INSERT INTO task_binding_proofs VALUES(?,?) ON CONFLICT(command_id) DO NOTHING')
                .run(command.commandId, taskHash([command, reply.requestId, reply.sessionId]));
            requireTask(this.bindingVerified(command, saved), 'dsh/target-changed');
        }
        if (!priorReceipt || taskHash(priorReceipt) !== taskHash(saved)) {
            const task = this.get(owner, "task", command.taskId);
            if (task) {
                if (saved.phase === "bound") {
                    this.appendEvent(owner, task, {
                        kind: "command_bound",
                        source: "dsh",
                        summary: "宿主已确认会话绑定",
                        commandId: command.commandId,
                        requestId: saved.requestId,
                        phase: "bound",
                        ...(saved.sessionId !== undefined ? { sessionId: saved.sessionId } : {}),
                        contextId: grant.contextId,
                        state: "binding",
                    });
                }
                else {
                    const projectedState = receiptPhaseBusinessState(saved.phase);
                    this.appendEvent(owner, task, {
                        kind: "command_receipt",
                        source: "dsh",
                        summary: receiptPhaseSummary(saved.phase, saved.refusal),
                        commandId: command.commandId,
                        requestId: saved.requestId,
                        phase: saved.phase,
                        ...(saved.sessionId !== undefined ? { sessionId: saved.sessionId } : {}),
                        ...(saved.turnId !== undefined ? { turnId: saved.turnId } : {}),
                        ...(saved.sourceSeq !== undefined ? { sourceSeq: saved.sourceSeq } : {}),
                        contextId: grant.contextId,
                        state: projectedState,
                    });
                    if (saved.phase === "accepted" || saved.phase === "unknown") {
                        this.appendEvent(owner, task, {
                            kind: "verification_required",
                            source: "system",
                            summary: "命令已受理但尚无执行进度，需核对宿主回执",
                            commandId: command.commandId,
                            requestId: saved.requestId,
                            phase: saved.phase,
                            ...(saved.sessionId !== undefined ? { sessionId: saved.sessionId } : {}),
                            contextId: grant.contextId,
                            state: "verifying",
                        });
                    }
                }
            }
        }
        return saved;
    }
    atomic(fn) {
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
    get(owner, kind, id) {
        const row = this.db.prepare("SELECT data FROM task_records WHERE owner=? AND kind=? AND id=?").get(owner, kind, id);
        return row ? JSON.parse(String(row.data)) : undefined;
    }
    load(owner, kind, id) {
        const value = this.get(owner, kind, id);
        requireTask(value);
        return value;
    }
    save(owner, kind, id, data) {
        this.db.prepare(`INSERT INTO task_records VALUES(?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET data=excluded.data`)
            .run(owner, kind, id, JSON.stringify(data));
    }
    current(owner, task) {
        requireTask(this.load(owner, "task", task.taskId).revision === task.revision, "dsh/target-changed");
    }
    restrictions(owner, id) {
        return this.get(owner, 'restrictions', id) ?? [];
    }
    checkRestrictionSource(owner, taskId, message) {
        const source = this.get(owner, 'restrictionSource', message.messageId);
        requireTask(!source || (source.taskId === taskId && source.digest === digest(message)));
        return source;
    }
    // Called under BEGIN IMMEDIATE. A later explicit preview on another task does
    // not transfer ownership of an already verified direct append.
    saveRestrictions(owner, taskId, delta, restrictions) {
        const unclaimed = delta.filter(m => !this.checkRestrictionSource(owner, taskId, m));
        if (!unclaimed.some(m => m.deniedActions?.length))
            return;
        // Old action-only rows cannot prove which rejected messages they covered.
        const legacy = this.db.prepare(`SELECT 1 FROM task_records r WHERE r.owner=? AND r.kind='restrictions'
      AND r.id<>? AND json_array_length(r.data)>0 AND NOT EXISTS (
        SELECT 1 FROM task_records o WHERE o.owner=r.owner AND o.kind='restrictionOrigin' AND o.id=r.id
      ) LIMIT 1`).get(owner, taskId);
        requireTask(!legacy);
        const foreign = this.db.prepare(`SELECT 1 FROM task_records p JOIN task_records c
      ON c.owner=p.owner AND c.kind='context' AND c.id=p.id, json_each(c.data,'$.messageIds') m
      WHERE p.owner=? AND p.kind='prepared' AND json_extract(p.data,'$.taskId')<>?
        AND m.value IN (SELECT value FROM json_each(?)) LIMIT 1`);
        requireTask(!foreign.get(owner, taskId, JSON.stringify(unclaimed.map(m => m.messageId))));
        // Never certify a pre-upgrade task just because it receives a new denial.
        if (!this.get(owner, 'restrictions', taskId))
            this.save(owner, 'restrictionOrigin', taskId, { complete: true });
        for (const m of unclaimed) {
            if (!m.deniedActions?.length)
                continue;
            this.save(owner, 'restrictionSource', m.messageId, { taskId, sourceRevision: m.sourceRevision, digest: digest(m) });
        }
        this.save(owner, 'restrictions', taskId, [...new Set([...this.restrictions(owner, taskId), ...restrictions])]);
    }
    checkSnapshot(owner, task, messages, target, sources) {
        sources.assertAccess();
        requireTask(sources.matchesSnapshot?.(structuredClone(messages), structuredClone(target)) === true, 'dsh/target-changed');
        sources.assertAccess();
        this.current(owner, task);
        const now = this.now();
        requireTask(now < task.expiresAt && !this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        usable(target, task.actions, now);
    }
    checkGrantSnapshot(grant) {
        const check = this.snapshots.get(grant);
        requireTask(check, 'dsh/target-changed');
        check();
    }
    // Runs inside the journal write transaction, after competing append/detach transactions.
    checkCurrentGrant(scope, grant, command) {
        const owner = digest(scope);
        const task = this.load(owner, 'task', grant.taskId);
        requireTask(task.state === 'authorized' && task.grantId === grant.grantId && task.contextId === grant.contextId
            && task.bindingRevision === grant.bindingRevision && this.now() < task.expiresAt
            && !this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        const existing = this.journal.status(command);
        this.history(owner, task, existing ? 'send' : 'change');
        if (existing) {
            // A dead first caller cannot deliver a late reply. Replace its guard with
            // the exact status check in this transaction, never just on a timeout.
            const first = this.get(owner, 'firstCall', task.taskId);
            if (first) {
                requireTask(first.commandId === command.commandId && first.contextId === task.contextId, 'dsh/target-changed');
                requireTask(first.pid === undefined || (Number.isSafeInteger(first.pid) && first.pid > 0), 'dsh/target-changed');
            }
            const recovering = first && !inFlight(first);
            if (recovering)
                this.db.prepare("DELETE FROM task_records WHERE owner=? AND kind='firstCall' AND id=?").run(owner, task.taskId);
            const prior = this.get(owner, 'statusCheck', task.taskId);
            const bound = existing.phase === 'bound' && this.bindingVerified(command, existing);
            if (!prior && !recovering && (bound || ['completed', 'failed', 'cancelled'].includes(existing.phase)))
                return;
            if (prior)
                requireTask(prior.commandId === command.commandId && prior.contextId === task.contextId
                    && !inFlight(prior), 'dsh/target-changed');
            const requireProgress = command.kind === 'message' && (prior?.requireProgress
                || (recovering && (first.pid === undefined || first.requireProgress)));
            let floor = prior?.floor;
            if (recovering && first.floor) {
                if (!floor || covers(first.floor, floor))
                    floor = first.floor;
                else
                    requireTask(covers(floor, first.floor), 'dsh/target-changed');
            }
            const check = { commandId: command.commandId, contextId: task.contextId, token: newId('check'), pid: process.pid,
                ...(requireProgress ? { requireProgress: true } : {}), floor };
            this.save(owner, 'statusCheck', task.taskId, check);
            requireTask(this.get(owner, 'statusCheck', task.taskId)?.token === check.token, 'dsh/target-changed');
            return check.token;
        }
        requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
        requireTask(!task.actions.some(action => this.restrictions(owner, task.taskId).includes(action)));
        requireTask(!this.queue.stopped(owner, task.taskId), 'dsh/target-changed');
        this.checkGrantSnapshot(grant);
        // Keep original metadata across grant/context replacement, without copying the message body.
        const head = this.commandHead(owner, task);
        if (!head)
            throw new BotError('dsh/result-unknown');
        this.save(owner, 'commandHead', task.taskId, { digest: taskHash([head, command, task.contextId]) });
        this.save(owner, 'command', command.commandId, { command, contextId: task.contextId });
        const first = { commandId: command.commandId, contextId: task.contextId, token: newId('call'), pid: process.pid };
        this.save(owner, 'firstCall', task.taskId, first);
        requireTask(this.get(owner, 'firstCall', task.taskId)?.token === first.token, 'dsh/target-changed');
        this.appendEvent(owner, task, {
            kind: "command_recorded",
            source: "bot",
            summary: command.kind === "bind" ? "已记录会话绑定命令" : "已记录任务执行命令",
            commandId: command.commandId,
            requestId: commandRequestId(command),
            phase: "unknown",
            ...(grant.target.sessionId ? { sessionId: grant.target.sessionId } : {}),
            contextId: task.contextId,
            state: "verifying",
        });
        this.observeCommand(scope, grant, command);
        return first.token;
    }
    bindResult(scope, grant, command, reply, channel) {
        const receipt = this.journal.status(command);
        if (receipt?.phase !== 'unknown' || receipt.requestId !== reply.requestId || this.bindingVerified(command, receipt))
            throw new BotError('dsh/result-unknown');
        const { payload } = encodeTaskCommand(scope, grant, 'bind');
        const bindRefusal = this.journal.bindDecisions.observe(command, receipt.requestId, payload, channel, reply);
        return bindRefusal ? { ...receipt, bindRefusal } : receipt;
    }
    async duringFirstCall(scope, grant, command, token, run, channel) {
        const owner = digest(scope);
        const checkOwner = () => {
            const current = this.get(owner, 'firstCall', command.taskId);
            requireTask(current?.token === token && current.commandId === command.commandId && current.pid === process.pid
                && current.contextId === grant.contextId, 'dsh/target-changed');
        };
        checkOwner();
        requireTask(!localChecks.has(token), 'dsh/target-changed');
        const local = { db: this.db };
        localChecks.set(token, local);
        let projecting = false;
        try {
            // The write lock might have delayed COMMIT past the grant deadline.
            this.checkGrantSnapshot(grant);
            const response = await run();
            // A closed handle can be reopened after another handle recovered its guard.
            checkOwner();
            if (command.kind === 'bind' && response?.phase === 'cancelled') {
                this.checkGrantSnapshot(grant);
                const result = this.bindResult(scope, grant, command, response, channel?.());
                this.checkGrantSnapshot(grant);
                return result;
            }
            projecting = true;
            let receipt;
            if (response && response.phase !== 'unknown') {
                const prior = this.get(owner, 'statusCheck', command.taskId);
                requireTask(!prior?.floor || covers(response, prior.floor), 'dsh/target-changed');
                receipt = this.project(owner, command, response, grant, 'firstCall', token);
                // A discarded older running reply cannot turn accepted into proof of idleness.
                requireTask(receipt.phase !== 'accepted' || response.phase === 'accepted', 'dsh/target-changed');
                this.observeCommand(scope, grant, command, receipt);
            }
            else {
                receipt = this.journal.status(command);
                requireTask(receipt, 'dsh/target-changed');
                const task = this.get(owner, "task", command.taskId);
                if (task) {
                    this.appendEvent(owner, task, {
                        kind: "verification_required",
                        source: "system",
                        summary: "首次调用未获确认回执，需核对宿主状态",
                        commandId: command.commandId,
                        requestId: receipt.requestId,
                        phase: receipt.phase,
                        ...(receipt.sessionId !== undefined ? { sessionId: receipt.sessionId } : {}),
                        contextId: grant.contextId,
                        state: "verifying",
                    });
                }
            }
            projecting = false;
            return receipt;
        }
        catch (error) {
            if (!projecting && this.db.isOpen) {
                try {
                    const task = this.get(owner, "task", command.taskId);
                    const current = this.journal.status(command);
                    if (task && current && current.phase === "unknown") {
                        this.appendEvent(owner, task, {
                            kind: "verification_required",
                            source: "system",
                            summary: "首次调用中断或结果未知，需核对宿主状态",
                            commandId: command.commandId,
                            requestId: current.requestId,
                            phase: "unknown",
                            contextId: grant.contextId,
                            state: "verifying",
                        });
                    }
                }
                catch {
                    // Best-effort audit only; never mask the caller error.
                }
            }
            throw error;
        }
        finally {
            local.db = null;
            // A failed projection must outlive even a successful concurrent status check.
            this.finishCheck(owner, command, token, 'firstCall', !projecting);
        }
    }
    async duringStatusCheck(scope, command, token, run) {
        const local = { db: this.db };
        localChecks.set(token, local);
        let recorded = false;
        try {
            recorded = await run() === true;
        }
        finally {
            local.db = null;
            // Record first. A crash between commits leaves the exact check recoverable.
            // On interruption release the live owner only. Context changes stay blocked.
            this.finishCheck(digest(scope), command, token, 'statusCheck', recorded);
        }
    }
    finishCheck(owner, command, token, kind, release) {
        if (!this.db.isOpen)
            return;
        const finish = release ? 'DELETE FROM task_records' : `UPDATE task_records SET data=json_remove(data,'$.pid')`;
        this.db.prepare(`${finish} WHERE owner=? AND kind=? AND id=?
      AND json_extract(data,'$.token')=? AND json_extract(data,'$.commandId')=?`)
            .run(owner, kind, command.taskId, token, command.commandId);
        localChecks.delete(token);
    }
    acceptedCount(context) {
        // Pre-fix deltaStart was derived from edits alone. Never skip or replay that prefix automatically.
        if ('deltaStart' in context)
            throw new BotError('dsh/result-unknown');
        return context.acceptedCount ?? 0;
    }
    authority(task, messages) {
        return { taskId: task.taskId, grantId: task.grantId ?? 'grant_' + '0'.repeat(32), target: task.target,
            actions: task.actions, contextId: task.contextId, contextDigest: task.contextDigest, messages,
            bindingRevision: task.bindingRevision, expiresAt: task.expiresAt };
    }
    // Initial preparations and append receipts both carry the task/context pair. Early
    // databases did not create a prepared row for every appended context.
    history(owner, task, mode = 'change') {
        if (mode === 'change') {
            // New intents, context changes, detach and expired binding takeover all pass this fence.
            this.queue.assertNoClaim(owner, task.taskId);
            requireTask(!this.get(owner, 'statusCheck', task.taskId) && !this.get(owner, 'firstCall', task.taskId), 'dsh/target-changed');
        }
        const verified = new Map();
        const head = this.commandHead(owner, task, verified);
        const ids = this.db.prepare(`SELECT id FROM task_records
        WHERE owner=? AND json_valid(data) AND kind='prepared' AND json_extract(data,'$.taskId')=?
      UNION SELECT json_extract(data,'$.response.contextId') AS id FROM task_records
        WHERE owner=? AND json_valid(data) AND kind='receipt' AND json_extract(data,'$.response.taskId')=?
          AND json_type(data,'$.response.contextId')='text'
      UNION SELECT json_extract(data,'$.contextId') AS id FROM task_records
        WHERE owner=? AND json_valid(data) AND kind='command' AND json_extract(data,'$.command.taskId')=?`)
            .all(owner, task.taskId, owner, task.taskId, owner, task.taskId);
        const phase = (kind, ref) => {
            const id = taskHash([task.taskId, kind, ref]);
            const cached = verified.get(id);
            const original = cached ? { command: cached.command, contextId: cached.context.contextId }
                : this.get(owner, 'command', id);
            if (!original) {
                // An uncorroborated legacy intent cannot prove either submission or absence.
                if (this.db.prepare('SELECT 1 FROM task_commands WHERE command_id=?').get(id))
                    throw new BotError('dsh/result-unknown');
                return;
            }
            const { command, contextId } = original;
            const receipt = cached?.receipt ?? this.journal.status(command);
            requireTask(command.commandId === id && command.kind === kind && command.taskId === task.taskId
                && command.hostId === task.target.hostId && (kind === 'bind' || contextId === ref), 'dsh/target-changed');
            requireTask(receipt && (!receipt.sessionId || !task.target.sessionId || receipt.sessionId === task.target.sessionId), 'dsh/target-changed');
            // A refused message remains in the unconsumed prefix for the next explicit preview.
            return receipt.refusal ? undefined : receipt.phase;
        };
        const binding = phase('bind', 'initial');
        if (binding && (task.target.sessionId ? binding !== 'bound' : mode !== 'send'))
            throw new BotError('dsh/result-unknown');
        const accepted = [];
        const contexts = new Set([task.contextId, ...ids.map(row => String(row.id))]);
        for (const id of contexts) {
            const context = verified.get(taskHash([task.taskId, 'message', id]))?.context ?? this.get(owner, 'context', id);
            if (!context || context.contextId !== id || 'deltaStart' in context)
                throw new BotError('dsh/result-unknown');
            const state = phase('message', id);
            if (!state)
                continue;
            // Only the current command can be reconciled by a status-only call.
            if (state === 'unknown' && !(mode === 'send' && id === task.contextId))
                throw new BotError('dsh/result-unknown');
            // Replacing the active context would strand the only exact status-only request.
            if (mode !== 'send' || id !== task.contextId)
                requireTask(state !== 'running' && state !== 'queued', 'dsh/target-changed');
            if (['accepted', 'queued', 'running', 'completed', 'failed', 'cancelled'].includes(state))
                accepted.push(context);
        }
        if (!head)
            throw new BotError('dsh/result-unknown');
        return accepted;
    }
    // A failed or pre-turn cancelled command stays submitted. The host may refuse further input on that
    // session, so the task cannot continue there without detaching and choosing a target again.
    // Check every message command of the task: an earlier context may fail or cancel after a later append.
    failedOnSession(owner, task) {
        const rows = this.db.prepare(`SELECT data FROM task_records WHERE owner=? AND kind='command'
      AND json_extract(data,'$.command.taskId')=? AND json_extract(data,'$.command.kind')='message'`).all(owner, task.taskId);
        return rows.some(row => {
            const receipt = this.journal.status(JSON.parse(String(row.data)).command);
            return receipt?.phase === 'failed' || (receipt?.phase === 'cancelled' && !receipt.refusal);
        });
    }
    verifiedPrefix(scope, owner, task, evidence, mode) {
        const accepted = this.history(owner, task, mode === 'send' ? 'send' : 'change');
        const current = this.load(owner, 'context', task.contextId);
        // Verify source revisions, exact text hashes, references and constraints before skipping anything.
        const verify = (context) => {
            const length = context.messageIds.length;
            requireTask(length <= evidence.refs.length && context.digest === digest({ scope, refs: evidence.refs.slice(0, length) }), 'dsh/target-changed');
            return length;
        };
        verify(current);
        let count = 0;
        for (const prior of accepted) {
            // Repeated sends must reconstruct the original command for a status-only lookup.
            if (mode !== 'prepare' && prior.contextId === task.contextId)
                continue;
            count = Math.max(count, verify(prior));
        }
        const saved = this.acceptedCount(current);
        requireTask((mode === 'prepare' ? count >= saved : count === saved) && count < evidence.messages.length, 'dsh/target-changed');
        return count;
    }
    bindingVersion(scope, target) {
        if (!target.sessionId)
            return;
        const key = digest([scope.platformId, scope.accountId, target.hostId, target.sessionId]);
        const row = this.db.prepare('SELECT owner,task_id FROM task_bindings WHERE session_key=?').get(key);
        if (!row)
            return;
        const task = this.load(String(row.owner), 'task', String(row.task_id));
        return digest([row.owner, row.task_id, task.revision]);
    }
    claim(scope, owner, task, current, initial = current) {
        const { hostId, sessionId } = task.target;
        if (!sessionId)
            return;
        const key = digest([scope.platformId, scope.accountId, hostId, sessionId]);
        const { accountEpoch, nodeEpoch, deviceEpoch, botGrantEpoch } = scope;
        const epochs = { accountEpoch, nodeEpoch, deviceEpoch, botGrantEpoch };
        const existing = this.db.prepare('SELECT owner,task_id FROM task_bindings WHERE session_key=?').get(key);
        if (existing && (existing.owner !== owner || existing.task_id !== task.taskId)) {
            const oldOwner = String(existing.owner), oldId = String(existing.task_id);
            const prior = this.get(oldOwner, 'epochs', oldId);
            const old = this.load(oldOwner, 'task', oldId);
            // Reconstruct the old owner digest with only the epochs substituted. Never transfer
            // a claim between accounts, devices, bots, spaces, threads or different workspaces.
            requireTask(prior && digest({ ...scope, ...prior }) === oldOwner && this.now() >= old.expiresAt
                && Object.entries(epochs).every(([k, v]) => v >= prior[k])
                && digest(coordinate(old.target)) === digest(coordinate(task.target)), 'dsh/target-changed');
            this.history(oldOwner, old);
            requireTask(initial.running === false && current.running === false, "dsh/target-changed");
            const priorOld = { ...old };
            old.state = 'detached';
            old.revision++;
            old.updatedAt = this.now();
            delete old.grantId;
            this.save(oldOwner, 'task', oldId, old);
            this.appendEvent(oldOwner, old, {
                kind: "task_detached",
                source: "system",
                summary: "过期会话绑定已被接管并解绑",
                contextId: old.contextId,
                state: "detached",
                recordedAt: old.updatedAt,
            }, { baselineTask: priorOld });
            this.db.prepare('DELETE FROM task_bindings WHERE session_key=?').run(key);
        }
        // Keep this independent of previews: a new context or grant must not reset a pending takeover.
        if (!existing || existing.owner !== owner || existing.task_id !== task.taskId) {
            this.save(owner, 'firstWrite', task.taskId, { requireIdle: !!existing });
        }
        this.db.prepare('INSERT INTO task_bindings VALUES(?,?,?) ON CONFLICT(session_key) DO NOTHING').run(key, owner, task.taskId);
        this.save(owner, 'epochs', task.taskId, epochs);
    }
    async directory(filter, sources) {
        sources.assertAccess();
        const items = await sources.discover({ ...filter });
        sources.assertAccess();
        const candidates = items.map(item => {
            const parsed = candidateSchema.safeParse(item);
            requireTask(parsed.success, "capability/unavailable");
            return parsed.data;
        }).filter(item => item.registered && matches(item, filter));
        const keys = candidates.map(item => digest(coordinate(item)));
        requireTask(new Set(keys).size === keys.length, "dsh/target-changed");
        return candidates;
    }
    refreshTask(owner, task, sources) {
        // A host write (including bind) changes the domain-wide JSONL catalog. Keep
        // previews, takeovers and a resumed session's first write strictly pinned.
        // A lost create reply leaves only the original bind intent, which can be queried but never reissued.
        const dispatched = task.target.sessionId ? !!this.db.prepare(`SELECT 1 FROM task_records
      WHERE owner=? AND kind='command' AND json_extract(data,'$.command.taskId')=? LIMIT 1`).get(owner, task.taskId)
            : !!this.get(owner, 'command', taskHash([task.taskId, 'bind', 'initial']));
        return this.refresh(task.target, sources, dispatched);
    }
    async refresh(target, sources, dispatched = false) {
        const items = await this.directory(coordinate(target), sources);
        const current = items.find(t => t.sessionId === target.sessionId);
        const expected = dispatched && current && current.catalogRevision > target.catalogRevision
            ? { ...target, catalogRevision: current.catalogRevision } : target;
        requireTask(current && fingerprint(current) === fingerprint(expected), "dsh/target-changed");
        return current;
    }
    async evidence(scope, owner, context, sources) {
        const result = await readEvidence(scope, context.messageIds, sources);
        requireTask(result.digest === context.digest && !this.load(owner, "context", context.contextId).replacedBy, "dsh/target-changed");
        return result;
    }
    paginate(owner, items, key, limit, cursor) {
        const start = cursor ? this.load(owner, "cursor", cursor) : undefined;
        requireTask(!start || (start.key === key && this.now() < start.expiresAt), "dsh/target-changed");
        const offset = start?.offset ?? 0;
        // Leave room for the RPC envelope, route metadata and cursor. Never truncate source text.
        let bytes = 0;
        let end = offset;
        while (end < items.length && end - offset < limit) {
            bytes += Buffer.byteLength(JSON.stringify(items[end])) + 1;
            if (bytes > 224 * 1024)
                break;
            end++;
        }
        requireTask(end > offset || offset === items.length, "capability/unavailable");
        const nextCursor = end < items.length ? newId("tc") : undefined;
        if (nextCursor)
            this.save(owner, "cursor", nextCursor, { key, offset: end, expiresAt: this.now() + 300_000 });
        return { items: items.slice(offset, end), ...(nextCursor ? { nextCursor } : {}) };
    }
    async handle(input, method, args, sources, viewCtx) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(args && typeof args === "object" && !Array.isArray(args) && !("method" in args), "protocol/args-invalid");
        const parsed = request.safeParse({ ...args, method });
        requireTask(parsed.success, "protocol/args-invalid");
        const req = parsed.data;
        sources.assertAccess();
        if (req.method === "bot/task/list") {
            requireTask(viewCtx?.tasksViewSupported === true, "capability/unavailable");
            const syncedAt = this.now();
            const rows = this.db.prepare("SELECT data FROM task_records WHERE owner=? AND kind='task'").all(owner);
            const views = [];
            for (const row of rows) {
                const task = JSON.parse(String(row.data));
                const host = viewCtx.resolveHost(task.target.hostId);
                if (!hostAuthorized(host, task))
                    continue;
                if (req.hostId && task.target.hostId !== req.hostId)
                    continue;
                this.projectQueueForRead(owner, task.taskId, sources);
                const { task: view } = this.projectTaskDetail(scope, owner, task, host, viewCtx, syncedAt);
                if (req.state && req.state !== "all") {
                    if (req.state === "active") {
                        if (!ACTIVE_TASK_STATES.has(view.state))
                            continue;
                    }
                    else if (view.state !== req.state) {
                        continue;
                    }
                }
                views.push(view);
            }
            views.sort((a, b) => b.updatedAt - a.updatedAt || a.taskId.localeCompare(b.taskId));
            const key = digest([
                "task-list",
                req.hostId ?? null,
                req.state ?? "all",
                views.map(v => [v.taskId, v.revision, v.lastSeq, v.state, v.needsVerification]),
            ]);
            const page = this.paginate(owner, views, key, req.limit, req.cursor);
            const response = {
                items: page.items,
                ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
                syncedAt,
            };
            const validated = parseBotTaskListResponse(response);
            if (!validated)
                throw new BotError("internal/error");
            return validated;
        }
        if (req.method === "bot/task/get") {
            requireTask(viewCtx?.tasksViewSupported === true, "capability/unavailable");
            let task = this.load(owner, "task", req.taskId);
            let host = viewCtx.resolveHost(task.target.hostId);
            requireTask(hostAuthorized(host, task), "permission/denied");
            if (viewCtx.taskInteractionsSupported === true
                && viewCtx.readPendingHints
                && host.online !== false
                && this.isTaskPendingSyncable(owner, task, this.now())) {
                const targetSessionId = task.target.sessionId;
                const targetBindingRevision = task.bindingRevision;
                let fetchedHints = null;
                try {
                    fetchedHints = await viewCtx.readPendingHints({
                        taskId: task.taskId,
                        hostId: task.target.hostId,
                        sessionId: targetSessionId,
                        bindingRevision: targetBindingRevision,
                    });
                }
                catch {
                    fetchedHints = null;
                }
                sources.assertAccess();
                task = this.load(owner, "task", req.taskId);
                host = viewCtx.resolveHost(task.target.hostId);
                requireTask(hostAuthorized(host, task), "permission/denied");
                if (fetchedHints !== null
                    && task.target.sessionId === targetSessionId
                    && task.bindingRevision === targetBindingRevision
                    && this.isTaskPendingSyncable(owner, task, this.now())) {
                    try {
                        this.syncPendingHints(scope, task.taskId, fetchedHints, sources);
                    }
                    catch (error) {
                        if (!(error instanceof BotError) || (error.code !== "protocol/args-invalid" && error.code !== "dsh/target-changed")) {
                            throw error;
                        }
                    }
                }
            }
            this.projectQueueForRead(owner, task.taskId, sources);
            const syncedAt = this.now();
            const detail = this.projectTaskDetail(scope, owner, task, host, viewCtx, syncedAt);
            // A damaged 201-row history can look like an intact 200-row projection.
            const checkHistory = viewCtx.canExecute && host.online === true && task.state === 'authorized' && syncedAt < task.expiresAt;
            const needsAnchors = task.bindingRevision > 1 && detail.task.latestCommand?.kind === "message";
            const anchors = checkHistory && needsAnchors ? this.commandAnchors(scope, owner, task) : undefined;
            const damaged = checkHistory && (!this.commandHead(owner, task) || (needsAnchors && !anchors));
            const response = {
                task: damaged ? { ...detail.task, canReconcileStatus: false,
                    summary: "历史证据不足或超出查证范围，请本人在原主机核查，勿重发" } : detail.task,
                commands: detail.commands,
                ...(!damaged && viewCtx.taskAnchors && anchors && anchors.total > 200
                    && (!anchors.first.refusal || viewCtx.taskRefusalSupported) ? { commandAnchors: anchors } : {}),
                pendingHints: viewCtx.taskInteractionsSupported === true ? detail.pendingHints : [],
                files: viewCtx.readFiles ? viewCtx.readFiles(task.taskId).slice(0, 100) : [],
                syncedAt,
            };
            const validated = parseBotTaskGetResponse(response);
            if (!validated)
                throw new BotError("internal/error");
            return validated;
        }
        if (req.method === "bot/task/events") {
            requireTask(viewCtx?.tasksViewSupported === true, "capability/unavailable");
            const task = this.load(owner, "task", req.taskId);
            const host = viewCtx.resolveHost(task.target.hostId);
            requireTask(hostAuthorized(host, task), "permission/denied");
            this.projectQueueForRead(owner, task.taskId, sources);
            const syncedAt = this.now();
            const { events: retained, firstRetainedSeq, lastSeq } = this.readTaskEventWindow(owner, task);
            if ((req.afterSeq > 0 && firstRetainedSeq > 1 && req.afterSeq < firstRetainedSeq - 1) || req.afterSeq > lastSeq) {
                const resetResponse = {
                    taskId: task.taskId,
                    revision: Math.max(1, task.revision),
                    events: [],
                    nextSeq: lastSeq,
                    hasMore: false,
                    resetRequired: true,
                    syncedAt,
                };
                const validated = parseBotTaskEventsResponse(resetResponse);
                if (!validated)
                    throw new BotError("internal/error");
                return validated;
            }
            const includeInteractionFields = viewCtx.taskInteractionsSupported === true;
            const includeQueue = viewCtx.taskQueueSupported === true;
            const pending = retained.filter(event => event.seq > req.afterSeq);
            const returned = [];
            let bytes = 0;
            // Old clients never see queue events, but their cursor moves past them.
            let scannedSeq = req.afterSeq;
            for (let i = 0; i < pending.length; i++) {
                const rawItem = pending[i];
                if (!includeQueue && rawItem.kind === BOT_TASK_QUEUE_EVENT_KIND) {
                    scannedSeq = rawItem.seq;
                    continue;
                }
                if (returned.length >= req.limit)
                    break;
                let item = rawItem;
                if (!includeInteractionFields && (rawItem.interactionKey !== undefined || rawItem.pendingKind !== undefined)) {
                    const { interactionKey: _ik, pendingKind: _pk, ...legacyItem } = rawItem;
                    item = legacyItem;
                }
                const itemBytes = Buffer.byteLength(JSON.stringify(item)) + 1;
                if (bytes + itemBytes > TASK_VIEW_MAX_BYTES)
                    break;
                bytes += itemBytes;
                returned.push(item);
                scannedSeq = rawItem.seq;
            }
            requireTask(scannedSeq > req.afterSeq || pending.length === 0, "capability/unavailable");
            const nextSeq = scannedSeq;
            const hasMore = pending.some(event => event.seq > nextSeq);
            const response = {
                taskId: task.taskId,
                revision: Math.max(1, task.revision),
                events: returned,
                nextSeq,
                hasMore,
                resetRequired: false,
                syncedAt,
            };
            const validated = parseBotTaskEventsResponse(response);
            if (!validated)
                throw new BotError("internal/error");
            return validated;
        }
        if (req.method === "bot/task/resolve") {
            const { method: _method, cursor, limit, messageIds, taskId, ...filter } = req;
            const task = taskId ? this.load(owner, "task", taskId) : undefined;
            if (task)
                requireTask(task.state !== "detached" && matches(task.target, filter), "dsh/target-changed");
            const evidence = await readEvidence(scope, messageIds, sources);
            const candidates = await this.directory(task ? coordinate(task.target) : filter, sources);
            if (task)
                this.current(owner, task);
            const matching = task ? candidates.filter(c => c.sessionId === task.target.sessionId) : candidates;
            const key = digest([filter, taskId ?? null, task?.revision ?? null, evidence.digest, matching.map(c => digest(c))]);
            const page = this.paginate(owner, matching, key, limit, cursor);
            const routes = page.items.map(target => {
                const route = { routeId: newId("route"), target, messageIds, evidence: evidence.digest,
                    expiresAt: Math.min(this.now() + 300_000, target.expiresAt ?? Infinity),
                    ...(task ? { taskId: task.taskId, taskRevision: task.revision } : {}) };
                this.save(owner, "route", route.routeId, route);
                return { routeId: route.routeId, target, action: target.sessionId ? "resume" : "create", expiresAt: route.expiresAt };
            });
            const first = matching[0];
            const reason = matching.length > 1 ? "ambiguous" : !first ? "unavailable" : !first.online ? "offline"
                : first.archived || !first.enforceableActions.length || (first.expiresAt ?? Infinity) <= this.now() ? "unavailable" : "ready";
            return { routes, reason, ...(task ? { revision: task.revision, state: task.state } : {}), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
        }
        if (req.method === "bot/task/context/read") {
            if (req.taskId !== undefined) {
                requireTask(viewCtx?.tasksViewSupported === true, "capability/unavailable");
                const task = this.load(owner, "task", req.taskId);
                const host = viewCtx.resolveHost(task.target.hostId);
                requireTask(hostAuthorized(host, task), "permission/denied");
                const context = this.load(owner, "context", req.contextId);
                requireTask(task.contextId === context.contextId && !context.replacedBy && task.contextDigest === context.digest, "dsh/target-changed");
                const evidence = await this.evidence(scope, owner, context, sources);
                const hostAfter = viewCtx.resolveHost(task.target.hostId);
                requireTask(hostAuthorized(hostAfter, task), "permission/denied");
                const page = this.paginate(owner, evidence.messages, digest(["task-ctx", task.taskId, context.contextId, context.digest]), req.limit, req.cursor);
                const response = {
                    ...page,
                    digest: context.digest,
                    revision: context.revision,
                    deniedActions: [...new Set([...evidence.deniedActions, ...this.restrictions(owner, task.taskId)])],
                };
                const validated = parseBotTaskContextReadResponse(response);
                if (!validated)
                    throw new BotError("internal/error");
                return validated;
            }
            const context = this.load(owner, "context", req.contextId);
            const route = this.load(owner, "route", context.routeId);
            await this.refresh(route.target, sources);
            const evidence = await this.evidence(scope, owner, context, sources);
            requireTask(this.now() < route.expiresAt, "dsh/target-changed");
            return { ...this.paginate(owner, evidence.messages, digest([context.contextId, context.digest]), req.limit, req.cursor),
                digest: context.digest, revision: context.revision, deniedActions: evidence.deniedActions };
        }
        const hash = digest(req);
        const prior = () => {
            const row = this.get(owner, "receipt", req.operationId);
            requireTask(!row || row.hash === hash, "turn/request-id-conflict");
            return row?.response;
        };
        const commit = (apply) => this.atomic(() => {
            sources.assertAccess();
            const replay = prior();
            if (replay)
                return replay;
            const response = apply();
            this.save(owner, "receipt", req.operationId, { hash, response });
            return response;
        });
        const replay = prior();
        if (req.method === "bot/task/detach") {
            return commit(() => {
                const task = this.load(owner, "task", req.taskId);
                requireTask(task.revision === req.expectedRevision && task.state !== "detached", "dsh/target-changed");
                this.history(owner, task);
                const priorTask = { ...task };
                this.db.prepare("DELETE FROM task_bindings WHERE owner=? AND task_id=?").run(owner, task.taskId);
                task.state = "detached";
                delete task.grantId;
                task.revision++;
                task.updatedAt = this.now();
                this.save(owner, "task", task.taskId, task);
                this.appendEvent(owner, task, {
                    kind: "task_detached",
                    source: "human",
                    summary: "已解绑目标任务",
                    contextId: task.contextId,
                    state: "detached",
                    recordedAt: task.updatedAt,
                }, { baselineTask: priorTask });
                return { taskId: task.taskId, state: task.state, revision: task.revision };
            });
        }
        if (req.method === "bot/task/message") {
            const task = this.load(owner, "task", req.taskId);
            requireTask(task.target.sessionId && (task.state === "authorized" || (replay && task.state === "review-required")));
            const context = this.load(owner, "context", task.contextId);
            await this.refreshTask(owner, task, sources);
            const ids = replay ? context.messageIds : [...context.messageIds, ...req.messageIds];
            requireTask(ids.length <= 200, "protocol/args-invalid");
            const evidence = await readSources(scope, ids, sources);
            this.current(owner, task);
            requireTask(!this.load(owner, "context", context.contextId).replacedBy && this.now() < task.expiresAt, "dsh/target-changed");
            usable(task.target, task.actions, this.now());
            if (replay) {
                validateReplies(evidence.messages);
                requireTask(task.contextId === replay.contextId && task.contextDigest === evidence.digest, "dsh/target-changed");
                return replay;
            }
            requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
            const start = context.messageIds.length;
            const delta = evidence.messages.slice(start);
            requireTask(task.revision === req.expectedRevision && task.contextDigest === digest({ scope, refs: evidence.refs.slice(0, start) }), "dsh/target-changed");
            requireTask(delta.every(m => m.source === "human" && m.text.trim()));
            const requested = req.actions ?? task.actions;
            requireTask(new Set(requested).size === requested.length && requested.every(a => task.actions.includes(a)));
            const restrictions = delta.flatMap(m => m.deniedActions ?? []);
            if (restrictions.length) {
                // Commit independently: a rejected answer or a concurrent status check must
                // never re-enable a denied action. Keep the original status payload intact.
                this.atomic(() => {
                    sources.assertAccess();
                    this.current(owner, task);
                    requireTask(!this.load(owner, 'context', context.contextId).replacedBy && this.now() < task.expiresAt, 'dsh/target-changed');
                    this.saveRestrictions(owner, task.taskId, delta, restrictions);
                });
            }
            validateReplies(evidence.messages);
            return commit(() => this.applyAppend(scope, owner, task, context, evidence, ids, requested).response);
        }
        if (req.method === "bot/task/confirm") {
            const task = this.load(owner, "task", req.taskId);
            requireTask(task.previewId === req.previewId && task.digest === req.digest, "dsh/target-changed");
            const context = this.load(owner, "context", task.contextId);
            const priorBinding = this.bindingVersion(scope, task.target);
            const initial = await this.refresh(task.target, sources);
            const evidence = await this.evidence(scope, owner, context, sources);
            const current = task.target.sessionId && req.decision === 'allow' && !replay ? await this.refresh(task.target, sources) : initial;
            this.current(owner, task);
            requireTask(this.now() < task.expiresAt && task.state !== "detached", "dsh/target-changed");
            if (replay) {
                requireTask(task.revision === replay.revision && task.state === replay.state, "dsh/target-changed");
                return replay;
            }
            return commit(() => {
                this.current(owner, task);
                requireTask(task.state === "confirming", "dsh/target-changed");
                const priorTask = { ...task };
                if (req.decision === "allow") {
                    requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
                    requireTask(this.bindingVersion(scope, task.target) === priorBinding, 'dsh/target-changed');
                    requireTask(!this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
                    requireTask(!task.actions.some(action => this.restrictions(owner, task.taskId).includes(action)));
                    usable(task.target, task.actions, this.now());
                    this.verifiedPrefix(scope, owner, task, evidence, 'confirm');
                    task.grantId = newId("grant");
                    preflightMessage(scope, this.authority(task, evidence.messages.slice(this.acceptedCount(context))));
                    this.claim(scope, owner, task, current, initial);
                    task.state = "authorized";
                }
                else
                    task.state = "denied";
                task.revision++;
                task.updatedAt = this.now();
                this.save(owner, "task", task.taskId, task);
                this.appendEvent(owner, task, {
                    kind: req.decision === "allow" ? "task_confirmed" : "task_denied",
                    source: "human",
                    summary: req.decision === "allow" ? "用户已确认授权" : "用户已拒绝授权",
                    contextId: task.contextId,
                    contextRevision: context.revision,
                    state: req.decision === "allow" ? "authorized" : "denied",
                    recordedAt: task.updatedAt,
                }, { baselineTask: priorTask });
                return { taskId: task.taskId, state: task.state, revision: task.revision, ...(task.grantId ? { grantId: task.grantId } : {}) };
            });
        }
        const priorContext = req.method === "bot/task/context/build" ? undefined : this.load(owner, "context", req.contextId);
        const route = this.load(owner, "route", req.method === "bot/task/context/revise" ? priorContext.routeId : req.routeId);
        await this.refresh(route.target, sources);
        if (req.method === "bot/task/prepare") {
            const context = priorContext;
            requireTask(context.routeId === route.routeId, "dsh/target-changed");
            const evidence = await this.evidence(scope, owner, context, sources);
            const actions = req.actions;
            requireTask(new Set(actions).size === actions.length && !actions.some(action => evidence.deniedActions.includes(action)));
            usable(route.target, actions, this.now());
            requireTask(this.now() < route.expiresAt, "dsh/target-changed");
            if (replay) {
                const task = this.load(owner, "task", String(replay.taskId));
                requireTask(task.previewId === replay.previewId && task.state !== "detached", "dsh/target-changed");
                return replay;
            }
            return commit(() => {
                const previous = route.taskId ? this.load(owner, "task", route.taskId) : undefined;
                requireTask(previous?.revision === route.taskRevision && !this.get(owner, "prepared", context.contextId), "dsh/target-changed");
                if (previous) {
                    requireTask(!this.failedOnSession(owner, previous), 'dsh/target-changed');
                    for (const action of this.restrictions(owner, previous.taskId)) {
                        requireTask(!actions.includes(action));
                        if (!evidence.deniedActions.includes(action))
                            evidence.deniedActions.push(action);
                    }
                    context.acceptedCount = this.verifiedPrefix(scope, owner, previous, evidence, 'prepare');
                    this.save(owner, 'context', context.contextId, context);
                }
                const preview = { taskId: previous?.taskId ?? newId("task"), previewId: newId("preview"), target: route.target,
                    actions, contextId: context.contextId, contextDigest: context.digest, expiresAt: route.expiresAt,
                    bindingRevision: previous?.bindingRevision ?? 1, revision: (previous?.revision ?? 0) + 1 };
                const updatedAt = this.now();
                const task = {
                    ...preview,
                    state: "confirming",
                    digest: digest([scope, preview, evidence.deniedActions]),
                    updatedAt,
                    deniedActions: [...evidence.deniedActions],
                };
                this.save(owner, "task", task.taskId, task);
                if (!previous)
                    this.save(owner, 'commandHead', task.taskId, { digest: taskHash([owner, task.taskId]) });
                preflightMessage(scope, this.authority(task, evidence.messages.slice(this.acceptedCount(context))));
                this.save(owner, "prepared", context.contextId, { taskId: task.taskId });
                this.appendEvent(owner, task, {
                    kind: "task_prepared",
                    source: "human",
                    summary: previous ? "已重新准备任务预览" : "已准备任务预览",
                    contextId: context.contextId,
                    contextRevision: context.revision,
                    state: "confirming",
                    recordedAt: updatedAt,
                }, { isInitialPrepare: !previous, baselineTask: previous });
                const { updatedAt: _updatedAt, deniedActions: _deniedActions, ...publicTask } = task;
                return { ...publicTask, deniedActions: evidence.deniedActions };
            });
        }
        const evidence = await readEvidence(scope, req.messageIds, sources);
        requireTask(this.now() < route.expiresAt, "dsh/target-changed");
        if (replay) {
            const context = this.load(owner, "context", String(replay.contextId));
            requireTask(!context.replacedBy && context.digest === evidence.digest, "dsh/target-changed");
            return replay;
        }
        return commit(() => {
            if (req.method === "bot/task/context/revise") {
                const previous = this.load(owner, "context", req.contextId);
                requireTask(!previous.replacedBy && previous.revision === req.expectedRevision, "dsh/target-changed");
                const prepared = this.get(owner, 'prepared', previous.contextId);
                const bound = prepared?.taskId ?? this.db.prepare(`SELECT id FROM task_records WHERE owner=? AND kind='task'
          AND json_extract(data,'$.contextId')=?`).get(owner, previous.contextId)?.id;
                if (bound)
                    this.history(owner, this.load(owner, 'task', String(bound)));
                this.acceptedCount(previous);
            }
            else
                requireTask(evidence.digest === route.evidence, "dsh/target-changed");
            const context = { contextId: newId("ctx"), routeId: route.routeId, messageIds: req.messageIds,
                digest: evidence.digest, revision: (priorContext?.revision ?? 0) + 1 };
            if (priorContext)
                this.save(owner, "context", priorContext.contextId, { ...priorContext, replacedBy: context.contextId });
            this.save(owner, "context", context.contextId, context);
            return { contextId: context.contextId, digest: context.digest, revision: context.revision, missing: [] };
        });
    }
    /**
     * Shared guard of `bot/task/queue/*`. Same host check as `bot/task/get` for writes, review and submit;
     * `list` and `withdraw` also serve tasks that are no longer authorized (reported as `revoked`).
     */
    queueAccess(input, method, id, viewCtx) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(viewCtx.tasksViewSupported === true && viewCtx.taskQueueSupported === true, "capability/unavailable");
        const task = this.load(owner, "task", id);
        const host = viewCtx.resolveHost(task.target.hostId);
        const authorized = hostAuthorized(host, task);
        if (method !== "bot/task/queue/list" && method !== "bot/task/queue/withdraw")
            requireTask(authorized, "permission/denied");
        const sessionId = task.target.sessionId;
        const binding = sessionId ? this.db.prepare("SELECT owner,task_id FROM task_bindings WHERE session_key=?")
            .get(digest([scope.platformId, scope.accountId, task.target.hostId, sessionId])) : undefined;
        const revoked = !authorized || task.state !== "authorized" || !task.grantId || !sessionId || this.now() >= task.expiresAt
            || binding?.owner !== owner || binding.task_id !== id;
        return { owner, revoked, taskRevision: task.revision, hostOnline: host?.online };
    }
    /** Wire projection of one queue head. Never message text, target or authorization snapshot. */
    queueItemView(result) {
        const live = result.state === "staged" || result.state === "claimed";
        const reason = live ? result.reason : undefined;
        const original = reason === "verify-original" && result.original ? parseBotTaskStatusReceipt(result.original) : null;
        return {
            taskId: result.taskId,
            itemId: result.itemId,
            ordinal: result.ordinal,
            queueRevision: result.queueRevision,
            state: result.state,
            ...(reason ? { reason } : {}),
            messageId: result.messageId,
            taskRevision: result.taskRevision,
            contextRevision: result.contextRevision,
            expiresAt: result.expiresAt,
            recordedAt: result.recordedAt,
            ...(result.state === "submitted" && result.commandId ? { commandId: result.commandId } : {}),
            ...(original ? { original } : {}),
        };
    }
    queueItemResponse(result) {
        const validated = parseBotTaskQueueItemResponse({ item: this.queueItemView(result), syncedAt: result.syncedAt });
        if (!validated)
            throw new BotError("internal/error");
        return validated;
    }
    queueSubmitResponse(result, receipt) {
        const { refusalDigest: _proof, ...visible } = receipt ?? {};
        const status = receipt ? parseBotTaskStatusReceipt(visible) : null;
        const validated = parseBotTaskQueueSubmitResponse({
            item: this.queueItemView(result), ...(status ? { receipt: status } : {}), syncedAt: result.syncedAt,
        });
        if (!validated)
            throw new BotError("internal/error");
        return validated;
    }
    /** Node-local queue RPCs: `list`, `stage`, `edit`, `withdraw` and the offline `review`. Never dial or send. */
    async queueRpc(input, method, args, sources, viewCtx) {
        const scope = scopeSchema.parse(input);
        const req = parseTaskQueueRequest(method, args);
        requireTask(req.method !== "bot/task/queue/submit", "capability/unavailable");
        sources.assertAccess();
        const { revoked } = this.queueAccess(scope, req.method, req.taskId, viewCtx);
        if (req.method === "bot/task/queue/list") {
            const items = await this.queue.list(scope, req.taskId, sources, revoked);
            const response = { taskId: req.taskId, items: items.map(item => this.queueItemView(item)), syncedAt: this.now() };
            const validated = parseBotTaskQueueListResponse(response);
            if (!validated)
                throw new BotError("internal/error");
            return validated;
        }
        const { taskId: id } = req;
        let result;
        switch (req.method) {
            case "bot/task/queue/stage":
                result = await this.queue.handle(scope, { action: "stage", taskId: id, operationId: req.operationId,
                    taskRevision: req.expectedRevision, messageId: req.messageId, expiresAt: req.expiresAt }, sources);
                break;
            case "bot/task/queue/edit":
                result = await this.queue.handle(scope, { action: "edit", taskId: id, itemId: req.itemId, operationId: req.operationId,
                    expectedRevision: req.expectedRevision, messageId: req.messageId }, sources);
                break;
            case "bot/task/queue/withdraw":
                result = await this.queue.handle(scope, { action: "withdraw", taskId: id, itemId: req.itemId, operationId: req.operationId,
                    expectedRevision: req.expectedRevision }, sources, { revoked });
                break;
            default:
                result = await this.queue.handle(scope, { action: "get", taskId: id, itemId: req.itemId }, sources, { revoked });
        }
        return this.queueItemResponse(result);
    }
    /** Message command id of the task's current context (the only command `TaskCommands.send` may touch). */
    currentMessageCommandId(input, id) {
        const task = this.load(digest(scopeSchema.parse(input)), "task", id);
        return taskHash([task.taskId, "message", task.contextId]);
    }
    /** Settled submit responses by operation id. Replays return them verbatim without new facts or events. */
    queueSubmitted(input, operationId) {
        return this.get(digest(scopeSchema.parse(input)), "queueSubmit", operationId);
    }
    saveQueueSubmitted(input, operationId, hash, response, sources) {
        const owner = digest(scopeSchema.parse(input));
        return this.atomic(() => {
            sources.assertAccess();
            const prior = this.get(owner, "queueSubmit", operationId);
            if (prior) {
                requireTask(prior.hash === hash, "turn/request-id-conflict");
                return prior.response;
            }
            this.save(owner, "queueSubmit", operationId, { hash, response });
            return response;
        });
    }
    /**
     * Consume exactly one claim with one context append. The `submitted` fact (carrying the new message
     * command id) and the append commit together; nothing is sent here.
     */
    async consumeQueued(input, id, itemId, revision, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        const snapshot = await this.queueSnapshot(scope, id, sources, true);
        const head = this.queue.head(owner, id, itemId);
        requireTask(head.state === "claimed" && head.queueRevision === revision, "dsh/target-changed");
        const before = this.load(owner, "task", id);
        const context = this.load(owner, "context", before.contextId);
        const ids = [...context.messageIds, head.messageId];
        requireTask(ids.length <= 200, "protocol/args-invalid");
        const evidence = await readEvidence(scope, ids, sources);
        const note = evidence.messages[evidence.messages.length - 1];
        requireTask(note.messageId === head.messageId
            && digest({ scope, refs: [evidence.refs[evidence.refs.length - 1]] }) === head.contentDigest, "dsh/target-changed");
        return this.queue.consume(owner, id, itemId, revision, snapshot.anchor, sources, () => {
            const { blocked, idle } = snapshot.check([note]);
            requireTask(!blocked && idle, "dsh/target-changed");
            // Another context or item may have started using this message after staging.
            requireTask(!this.queueReserved(note.messageId, itemId), "dsh/target-changed");
            const task = this.load(owner, "task", id);
            requireTask(task.revision === before.revision && task.state === "authorized", "dsh/target-changed");
            const current = this.load(owner, "context", task.contextId);
            requireTask(current.contextId === context.contextId && !current.replacedBy, "dsh/target-changed");
            return this.applyAppend(scope, owner, task, current, evidence, ids, [...task.actions], "已提交暂存消息至任务上下文").command.commandId;
        });
    }
    // Runs inside a write transaction. Shared by direct appends and the queue claim consumption.
    applyAppend(scope, owner, task, context, evidence, ids, requested, summary) {
        const start = context.messageIds.length;
        const delta = evidence.messages.slice(start);
        this.current(owner, task);
        requireTask(task.contextId === context.contextId && task.contextDigest === digest({ scope, refs: evidence.refs.slice(0, start) })
            && delta.length > 0 && delta.every(m => m.source === "human" && m.text.trim()), "dsh/target-changed");
        requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
        // Check every direct append even if a newer source revision omits deniedActions.
        for (const m of delta)
            this.checkRestrictionSource(owner, task.taskId, m);
        const denied = new Set([...evidence.deniedActions, ...this.restrictions(owner, task.taskId)]);
        const actions = requested.filter(a => !denied.has(a));
        const priorStart = this.verifiedPrefix(scope, owner, task, evidence, 'confirm');
        const previous = this.authority(task, evidence.messages.slice(priorStart, start));
        const { command: prior } = encodeTaskCommand(scope, previous, 'message');
        const receipt = this.journal.status(prior);
        if (receipt && !['accepted', 'queued', 'running', 'completed'].includes(receipt.phase)) {
            throw new BotError('dsh/result-unknown');
        }
        const acceptedCount = receipt ? start : priorStart;
        const next = { contextId: newId("ctx"), routeId: context.routeId, messageIds: ids,
            digest: evidence.digest, revision: context.revision + 1, acceptedCount };
        this.save(owner, "context", next.contextId, next);
        this.save(owner, "prepared", next.contextId, { taskId: task.taskId });
        this.save(owner, "context", context.contextId, { ...context, replacedBy: next.contextId });
        const priorTask = { ...task };
        task.contextId = next.contextId;
        task.contextDigest = next.digest;
        task.revision++;
        task.actions = actions;
        task.deniedActions = [...denied];
        task.updatedAt = this.now();
        const grant = this.authority(task, evidence.messages.slice(acceptedCount));
        preflightMessage(scope, grant);
        const { command } = encodeTaskCommand(scope, grant, 'message');
        if (!actions.length || delta.some(m => m.supersedes)) {
            task.state = "review-required";
            delete task.grantId;
        }
        this.save(owner, "task", task.taskId, task);
        this.appendEvent(owner, task, {
            kind: "task_context_updated",
            source: "human",
            summary: task.state === "review-required" ? "追加上下文触发重新确认" : summary ?? "已追加后续任务上下文",
            contextId: next.contextId,
            contextRevision: next.revision,
            state: task.state === "review-required" ? "review_required" : "authorized",
            recordedAt: task.updatedAt,
        }, { baselineTask: priorTask });
        return { command, response: { taskId: task.taskId, contextId: next.contextId, revision: task.revision, state: task.state, actions, contextDigest: next.digest } };
    }
    async queueSnapshot(scope, id, sources, online) {
        sources.assertAccess();
        const owner = digest(scope);
        const task = this.load(owner, 'task', id);
        requireTask(task.state === 'authorized' && task.grantId && task.target.sessionId);
        const key = digest([scope.platformId, scope.accountId, task.target.hostId, task.target.sessionId]);
        const context = this.load(owner, 'context', task.contextId);
        const result = await this.evidence(scope, owner, context, sources);
        const target = online ? await this.refreshTask(owner, task, sources) : task.target;
        const count = this.acceptedCount(context);
        const grant = this.authority(task, result.messages.slice(count));
        const { command } = encodeTaskCommand(scope, grant, 'message');
        const anchor = { taskRevision: task.revision, bindingRevision: task.bindingRevision, contextId: task.contextId,
            contextRevision: context.revision, contextDigest: task.contextDigest, targetDigest: fingerprint(task.target),
            expiresAt: task.expiresAt, command };
        return { anchor, check: (extra = []) => {
                const messages = [...result.messages, ...extra];
                sources.assertAccess();
                if (extra.length)
                    validateReplies(messages);
                requireTask(messages.length <= 200 && extra.every(m => !context.messageIds.includes(m.messageId))
                    && sources.matchesLocal(structuredClone(messages), structuredClone(target)) === true);
                if (online)
                    this.checkSnapshot(owner, task, messages, target, sources);
                sources.assertAccess();
                this.current(owner, task);
                const binding = this.db.prepare('SELECT owner,task_id FROM task_bindings WHERE session_key=?').get(key);
                requireTask(binding?.owner === owner && binding.task_id === id, 'dsh/target-changed');
                requireTask(this.now() < task.expiresAt && task.contextDigest === result.digest
                    && !this.load(owner, 'context', task.contextId).replacedBy
                    && !task.actions.some(action => this.restrictions(owner, id).includes(action)));
                usable(target, task.actions, this.now());
                requireTask(this.verifiedPrefix(scope, owner, task, result, 'send') === count, 'dsh/target-changed');
                const receipt = this.journal.status(command);
                const guards = ['firstCall', 'statusCheck'].map(kind => this.get(owner, kind, id));
                for (const guard of guards) {
                    if (guard)
                        requireTask(receipt && guard.commandId === command.commandId && guard.contextId === context.contextId, 'dsh/target-changed');
                }
                // P3 can append after acceptance. A superseded command cannot be looked up as the current one.
                const predecessors = this.db.prepare(`SELECT data FROM task_records WHERE owner=? AND kind='command'
        AND json_extract(data,'$.command.taskId')=? AND json_extract(data,'$.command.kind')='message' AND id<>?`)
                    .all(owner, id, command.commandId);
                const unresolved = predecessors.some(row => {
                    const prior = this.journal.status(JSON.parse(String(row.data)).command);
                    return !prior?.refusal && prior?.phase !== 'completed';
                });
                const blocked = guards.some(Boolean) || unresolved || (!!receipt && receipt.phase !== 'completed');
                return { blocked, idle: target.running === false, ...(receipt ? { receipt } : {}) };
            } };
    }
    async verifyTask(input, id, sources, mode) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        sources.assertAccess();
        const task = this.load(owner, "task", id);
        requireTask((task.state === "authorized" || (mode === 'send' && task.state === "created")) && task.grantId);
        const context = this.load(owner, "context", task.contextId);
        const result = await this.evidence(scope, owner, context, sources);
        const target = await this.refreshTask(owner, task, sources);
        requireTask(!this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        this.current(owner, task);
        requireTask(task.contextDigest === result.digest && this.now() < task.expiresAt);
        usable(target, task.actions, this.now());
        return { scope, owner, task, result, target };
    }
    // Node journal only. No host status acquisition, queue projection or decision writes.
    async readCommand(input, ref, sources, viewCtx) {
        requireTask(viewCtx.tasksViewSupported && viewCtx.canExecute && viewCtx.taskAnchors, 'capability/unavailable');
        ref = { ...ref };
        const { scope, owner, task, result, target } = await this.verifyTask(input, ref.taskId, sources, 'status');
        this.checkSnapshot(owner, task, result.messages, target, sources);
        const host = viewCtx.resolveHost(task.target.hostId);
        requireTask(hostAuthorized(host, task) && host.online === true, 'permission/denied');
        if (!this.commandHead(owner, task))
            throw new BotError('dsh/result-unknown');
        const entry = this.load(owner, 'command', ref.commandId);
        requireTask(entry.command.taskId === task.taskId && entry.command.commandId === ref.commandId, 'dsh/target-changed');
        if (task.bindingRevision > 1 && entry.command.kind === 'message' && !this.commandAnchors(scope, owner, task)) {
            throw new BotError('dsh/result-unknown');
        }
        const { view } = this.projectCommandView(entry, this.get(owner, 'firstCall', task.taskId), this.get(owner, 'statusCheck', task.taskId), !!viewCtx.bindRefusalSupported && !task.target.sessionId);
        requireTask(view.requestId === ref.requestId && (!view.refusal || viewCtx.taskRefusalSupported), 'dsh/target-changed');
        sources.assertAccess();
        return { taskId: task.taskId, command: view };
    }
    // Reconstruct the original payload from verified sources. No claim, first-write guard or intent creation.
    async withStatus(input, ref, sources, operation, run) {
        const { scope, owner, task, result, target } = await this.verifyTask(input, ref.taskId, sources, 'status');
        const check = () => this.checkSnapshot(owner, task, result.messages, target, sources);
        const verify = () => {
            const count = this.verifiedPrefix(scope, owner, task, result, 'send');
            const grant = this.authority(task, result.messages.slice(count));
            const { command } = encodeTaskCommand(scope, grant, task.target.sessionId ? 'message' : 'bind');
            requireTask(command.commandId === ref.commandId, 'dsh/target-changed');
            if (task.bindingRevision > 1 && command.kind === 'message' && !this.commandAnchors(scope, owner, task)) {
                throw new BotError('dsh/result-unknown');
            }
            const receipt = this.journal.status(command);
            requireTask(receipt && receipt.requestId === ref.requestId, 'dsh/target-changed');
            requireTask(command.kind !== 'message' || receipt.phase === 'unknown' || receipt.sessionId === grant.target.sessionId, 'dsh/target-changed');
            check();
            return run(scope, grant, command, receipt, check);
        };
        // Only acquisition needs a transaction. The durable check pins the task while
        // TaskJournal.record performs its own autocommit compare-and-swap.
        return operation === 'acquire' ? this.atomic(verify) : verify();
    }
    statusCommand(input, ref, sources) {
        return this.withStatus(input, ref, sources, 'acquire', (scope, grant, command, receipt, check) => {
            const token = this.checkCurrentGrant(scope, grant, command);
            this.observeCommand(scope, grant, command, receipt);
            return { command, receipt, check, grantEpoch: grant.target.grantEpoch, token };
        });
    }
    recordStatus(input, ref, sources, token, reply, channel) {
        return this.withStatus(input, ref, sources, 'record', (scope, grant, command, _receipt, verifySnapshot) => {
            const owner = digest(scope);
            const check = this.get(owner, 'statusCheck', command.taskId);
            requireTask(check?.token === token && check.commandId === command.commandId && check.contextId === grant.contextId
                && reply.requestId === ref.requestId, 'dsh/target-changed');
            const first = this.get(owner, 'firstCall', command.taskId);
            if (command.kind === 'message' && ((reply.phase === 'accepted' && (check.requireProgress || first?.requireProgress))
                || (check.floor && !covers(reply, check.floor)) || (first?.floor && !covers(reply, first.floor)))) {
                requireTask(reply.sessionId === grant.target.sessionId, 'dsh/target-changed');
                return;
            }
            if (command.kind === 'bind' && reply.phase === 'cancelled') {
                const receipt = this.bindResult(scope, grant, command, reply, channel);
                return { receipt, verifySnapshot };
            }
            const saved = this.project(owner, command, reply, grant, 'statusCheck', token);
            this.observeCommand(scope, grant, command, saved);
            return saved.phase === reply.phase && saved.sourceSeq === reply.sourceSeq ? { receipt: saved, verifySnapshot } : undefined;
        });
    }
    async authorized(input, id, sources) {
        const { scope, owner, task, result, target } = await this.verifyTask(input, id, sources, 'send');
        if (task.state === "created") {
            this.atomic(() => {
                this.checkSnapshot(owner, task, result.messages, target, sources);
                this.claim(scope, owner, task, target);
                task.state = 'authorized';
                task.revision++;
                task.updatedAt = this.now();
                this.save(owner, "task", task.taskId, task);
            });
        }
        const count = this.verifiedPrefix(scope, owner, task, result, 'send');
        // Presentation metadata may have changed. Replays must hash the original confirmed payload.
        const grant = this.authority(task, result.messages.slice(count));
        if (task.target.sessionId && !this.journal.status(encodeTaskCommand(scope, grant, 'message').command)) {
            requireTask(!task.actions.some(action => this.restrictions(owner, id).includes(action)));
            const guard = this.get(owner, 'firstWrite', id);
            // A refused intent consumes no text and cannot satisfy the takeover first-write fence.
            if (guard?.requireIdle !== false && count === 0)
                requireTask(target.running === false, 'dsh/target-changed');
            // A running root keeps its actions only so the original command can be looked up. That
            // includes a completed root still holding resources. Never open a new intent from it.
            requireTask(target.running !== true, 'dsh/target-changed');
        }
        this.snapshots.set(grant, () => this.checkSnapshot(owner, task, result.messages, target, sources));
        return grant;
    }
    /** Persist the host's creation receipt before attempting any further discovery or submission. */
    async recordBinding(input, authority, sessionId, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(taskId.safeParse(sessionId).success, "protocol/args-invalid");
        const task = this.atomic(() => {
            sources.assertAccess();
            const t = this.load(owner, "task", authority.taskId);
            requireTask(this.now() < t.expiresAt && !this.load(owner, 'context', t.contextId).replacedBy, 'dsh/target-changed');
            requireTask(!this.get(owner, 'statusCheck', t.taskId) && !this.get(owner, 'firstCall', t.taskId), 'dsh/target-changed');
            const { command } = encodeTaskCommand(scope, authority, 'bind');
            const receipt = this.journal.status(command);
            requireTask(!authority.target.sessionId && receipt?.phase === 'bound' && receipt.sessionId === sessionId
                && this.bindingVerified(command, receipt), 'dsh/target-changed');
            this.history(owner, t, 'send');
            this.checkGrantSnapshot(authority);
            requireTask(t.grantId === authority.grantId && t.contextDigest === authority.contextDigest);
            if (t.target.sessionId) {
                requireTask(t.target.sessionId === sessionId, "dsh/target-changed");
                return t;
            }
            requireTask(t.state === "authorized" && t.bindingRevision === authority.bindingRevision);
            const priorTask = { ...t };
            t.target = { ...t.target, sessionId };
            t.bindingRevision++;
            t.revision++;
            t.state = "created";
            t.updatedAt = this.now();
            this.save(owner, "task", t.taskId, t);
            this.appendEvent(owner, t, {
                kind: "command_bound",
                source: "system",
                summary: "已绑定目标会话",
                commandId: command.commandId,
                requestId: receipt.requestId,
                phase: "bound",
                sessionId,
                contextId: t.contextId,
                state: "binding",
                recordedAt: t.updatedAt,
            }, { baselineTask: priorTask });
            return t;
        });
        return this.authorized(scope, task.taskId, sources);
    }
}
