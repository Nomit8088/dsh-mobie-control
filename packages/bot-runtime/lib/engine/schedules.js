import { randomUUID } from "node:crypto";
import { BotError, botAgentId, botResourceId } from "@dsh-mobile/protocol";
// Mastra distinguishes omitted fields from an explicit clear (e.g. endAt: null).
function timerFields({ name, cron, runAt, timezone, status }) {
    return {
        ...(name !== undefined ? { name } : {}),
        ...(cron !== undefined ? { cron } : {}),
        ...(runAt !== undefined ? { runAt } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(status !== undefined ? { status } : {}),
    };
}
function view(owner, row) {
    // The worker consults the ledger before every wake. A failed backend pause must not appear active.
    const status = owner.status === "active" ? row.status : owner.status === "pending" ? "paused" : owner.status;
    return {
        scheduleId: owner.scheduleId,
        botId: owner.botId,
        threadId: owner.threadId,
        ...(row.name !== undefined ? { name: row.name } : {}),
        prompt: row.prompt,
        ...(row.cron ? { cron: row.cron } : {}),
        ...(row.runAt !== undefined ? { runAt: row.runAt } : {}),
        ...(row.endAt !== undefined ? { endAt: row.endAt } : {}),
        ...(row.timezone !== undefined ? { timezone: row.timezone } : {}),
        status,
        ...(row.nextFireAt !== undefined ? { nextFireAt: row.nextFireAt } : {}),
        ...(row.lastFireAt !== undefined ? { lastFireAt: row.lastFireAt } : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}
/** The ledger owns grants, quotas and suspension. Mastra owns the timer and prompt. */
export class BotSchedules {
    ledger;
    timers;
    now;
    nodeId;
    admission;
    // Keep same-timer mutations out until compensation completes, even after a slot was released.
    #mutating = new Set();
    constructor(ledger, timers, now, nodeId, admission) {
        this.ledger = ledger;
        this.timers = timers;
        this.now = now;
        this.nodeId = nodeId;
        this.admission = admission;
    }
    assertEnabled(scope) {
        if (!scope.permissions.schedules)
            throw new BotError("capability/unavailable", "定时任务未对该账号开放");
        const check = this.admission?.checkScheduleAccess(scope.botId, scope.accountId);
        if (check && !check.allowed)
            throw new BotError("capability/unavailable", `定时任务不可用: ${check.reason}`);
    }
    owner(scope, scheduleId) {
        this.assertEnabled(scope);
        const owner = this.ledger.getScheduleOwner(scheduleId);
        if (!owner || owner.status === "deleted")
            throw new BotError("schedule/not-found");
        if (owner.botId !== scope.botId || owner.accountId !== scope.accountId || owner.status === "revoked" ||
            owner.status === "pending" || this.#mutating.has(scheduleId)) {
            throw new BotError("schedule/forbidden");
        }
        return owner;
    }
    audit(scope, id, action, outcome) {
        this.ledger.appendAudit({ at: this.now(), event: `schedule.${action}`, nodeId: scope.nodeId,
            botId: scope.botId, accountId: scope.accountId, subject: id, outcome });
    }
    async list(scope, threadId) {
        this.assertEnabled(scope);
        const { botId, accountId } = scope;
        const rows = await this.timers.list({
            agentId: botAgentId(botId), resourceId: botResourceId(botId, accountId),
            ...(threadId ? { threadId: this.ledger.threads.resolveOwnedThread(botId, accountId, threadId, this.now()).threadId } : {}),
        });
        const owners = new Map(this.ledger.listSchedulesForUser(botId, accountId).map(row => [row.scheduleId, row]));
        const result = [];
        for (const row of rows) {
            const owner = owners.get(row.id);
            if (owner && row.agentId === owner.agentId && row.threadId === owner.threadId && row.resourceId === owner.resourceId) {
                result.push(view(owner, row));
            }
        }
        return result;
    }
    async create(scope, spec, thread) {
        this.assertEnabled(scope);
        const { botId, accountId } = scope;
        const agentId = botAgentId(botId);
        const id = `agent_${randomUUID()}`;
        const { name, cron, runAt, prompt, endAt, status } = spec;
        const quotas = this.admission?.getLiveAccountQuotas(accountId) ?? scope.quotas;
        const owner = this.ledger.reserveScheduleSlot({
            scheduleId: id, botId, accountId, agentId, ...thread, name, cron, runAt, targetStatus: status,
            maxActiveSchedules: quotas.maxActiveSchedules, minScheduleIntervalSec: quotas.minScheduleIntervalSec, now: this.now(),
        });
        let created;
        try {
            created = await this.timers.create({ id, agentId, ...thread, prompt, ...timerFields(spec),
                ...(endAt !== undefined ? { endAt } : {}) });
        }
        catch (error) {
            this.ledger.markScheduleStatus(id, "deleted", this.now(), "pending");
            if (error instanceof BotError)
                throw error;
            throw new BotError("schedule/invalid-params", error instanceof Error ? error.message : String(error));
        }
        if (!this.ledger.activateSchedule(id, created.status, this.now())) {
            await this.pauseTimer(id);
            throw new BotError("schedule/forbidden");
        }
        this.audit(scope, id, "create", "ok");
        return view({ ...owner, status: created.status }, created);
    }
    async update(scope, id, patch) {
        const owner = this.owner(scope, id);
        const { botId, accountId } = scope;
        const quotas = () => this.admission?.getLiveAccountQuotas(accountId) ?? scope.quotas;
        const { name, prompt, cron, runAt, endAt, status } = patch;
        if (cron !== undefined)
            this.ledger.validateCronCadence(cron, quotas().minScheduleIntervalSec);
        // Reserve a slot before the async write. A simultaneous create/resume must see this reservation.
        const resume = status === "active" && owner.status !== "active";
        const pause = status === "paused" && owner.status === "active";
        const expectedStatus = resume ? "pending" : pause ? "paused" : owner.status;
        if (resume || pause) {
            this.ledger.updateScheduleOwnership(id, botId, accountId, { status: resume ? "pending" : "paused" }, { ...quotas(), expectedStatus: owner.status, now: this.now() });
        }
        this.#mutating.add(id);
        try {
            const updated = await this.timers.update(id, { ...timerFields(patch),
                ...(prompt !== undefined ? { prompt } : {}), ...(endAt !== undefined ? { endAt } : {}) });
            if (updated.agentId !== owner.agentId || updated.threadId !== owner.threadId || updated.resourceId !== owner.resourceId) {
                throw new BotError("schedule/forbidden");
            }
            if (status !== undefined && updated.status !== status)
                throw new BotError("internal/error", "调度器未确认目标状态");
            this.assertEnabled(scope);
            // A metadata edit cannot implicitly resume an out-of-sync, paused timer.
            const next = status === undefined && (owner.status === "paused" || owner.status === "completed") ? owner.status : updated.status;
            const saved = this.ledger.updateScheduleOwnership(id, botId, accountId, { name, cron, runAt, status: next }, { ...quotas(), expectedStatus, now: this.now() });
            this.audit(scope, id, "update", "ok");
            return view(saved, updated);
        }
        catch (error) {
            if (resume)
                this.ledger.markScheduleStatus(id, owner.status, this.now(), "pending");
            if (this.ledger.getScheduleOwner(id)?.status !== "active")
                await this.pauseTimer(id);
            this.audit(scope, id, "update", "unconfirmed");
            throw error;
        }
        finally {
            this.#mutating.delete(id);
        }
    }
    async stop(scope, id, action) {
        const owner = this.owner(scope, id);
        // Disable wakes before I/O. Failed deletes remain paused and can be retried by the owner.
        this.#mutating.add(id);
        try {
            if (!this.ledger.markScheduleStatus(id, "paused", this.now(), owner.status))
                throw new BotError("schedule/forbidden");
            if (action === "delete") {
                await this.timers.delete(id);
                if (!this.ledger.markScheduleStatus(id, "deleted", this.now(), "paused"))
                    throw new BotError("schedule/forbidden");
            }
            else if ((await this.timers.pause(id)).status !== "paused") {
                throw new BotError("internal/error", "调度器未确认暂停");
            }
        }
        catch (error) {
            this.audit(scope, id, action, "unconfirmed");
            if (error instanceof BotError)
                throw error;
            throw new BotError("internal/error", "定时任务已停止触发，调度器尚未确认操作，请刷新核对");
        }
        finally {
            this.#mutating.delete(id);
        }
        this.audit(scope, id, action, "ok");
    }
    /** Background revocation and recovery must continue even when a timer is unavailable. */
    async pauseTimer(id) {
        try {
            await this.timers.pause(id);
        }
        catch {
            const owner = this.ledger.getScheduleOwner(id);
            this.ledger.appendAudit({ at: this.now(), nodeId: this.nodeId, event: "schedule.reconcile", subject: id,
                botId: owner?.botId, accountId: owner?.accountId, outcome: "pause_unconfirmed" });
        }
    }
}
