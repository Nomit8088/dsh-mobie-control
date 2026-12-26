import { AsyncLocalStorage } from "node:async_hooks";
import { BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH, BOT_CAP_THREADS, BOT_CAP_PERSONAL, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE, BotError, parseBotCoordResult, parseBotCoordRpcArgs } from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { dispatchAuthorization, executePendingAction } from "./pending-action.js";
import { followUpTitle } from "./coord-intent.js";
const deny = () => new BotError("permission/denied");
const turnEnd = "本轮已结束，任务结果待核实";
const unknown = "投递结果待核实，请在原电脑查证";
const accepted = "已受理，任务结果待核实";
const sameOwner = (s, row) => s.nodeId === row.nodeId && s.botId === row.botId && s.accountId === row.accountId;
export class CoordService {
    ledger;
    admission;
    dsh;
    now;
    readText;
    publisher;
    onArchived;
    source = new AsyncLocalStorage();
    checking = new Map();
    executing = new Set();
    stop = new AbortController();
    draining = false;
    get hasActiveWork() { return this.draining || this.executing.size > 0; }
    nextCheck = 0;
    constructor(ledger, admission, dsh, now, readText, publisher) {
        this.ledger = ledger;
        this.admission = admission;
        this.dsh = dsh;
        this.now = now;
        this.readText = readText;
        this.publisher = publisher;
        if (!admission.coordEnabled(BOT_CAP_COORD_VIEW))
            return;
        ledger.personal.onObservation = e => {
            if (!admission.coordEnabled(BOT_CAP_COORD_VIEW))
                return;
            const turn = ledger.getTurnById(e.sourceTurnId);
            if (!turn || turn.botId !== e.botId || turn.accountId !== e.accountId || turn.threadId !== e.threadId
                || e.sourceMessageId !== `user:${turn.turnId}` || ledger.spaces.threadScope(e.botId, e.accountId, e.threadId))
                return;
            const source = { ...this.scope(e, e.threadId), route: "personal", sourceRef: e.itemId, requestId: e.requestId, sourceMessageId: e.sourceMessageId,
                auth: { accountEpoch: e.authEpoch.account, nodeEpoch: e.authEpoch.node, botGrantEpoch: e.botGrantEpoch,
                    hostId: e.hostId, sessionId: e.sessionId, personalEpoch: e.epoch, grantEpoch: 0, switchRevision: ledger.getDshDispatchSettings(e.botId, e.accountId).revision } };
            const row = ledger.coord.find(source);
            if (e.phase === "waiting" && !row) {
                const ctx = this.source.getStore();
                const topic = ctx && ctx.turnId === e.sourceTurnId && turn.status === "dispatched"
                    ? this.longTerm(ctx.conn, ctx.session, source, ctx.title) : undefined;
                ledger.coord.start(source, { revision: e.revision, at: now(), delivery: "queued", kind: "progress", summary: "个人消息已排队，等待投递" }, topic);
            }
            else if (row && row.requestId === e.requestId && row.auth.personalEpoch === e.epoch) {
                const ended = ["turn_end", "interrupted", "removed"].includes(e.phase);
                ledger.coord.append(row.itemId, { at: now(), revision: e.revision, ended,
                    delivery: e.phase === "sending" ? "sending" : e.phase === "unknown" ? "unknown" : e.phase === "removed" ? "denied" : e.phase === "waiting" ? "queued" : "accepted",
                    execution: e.phase === "running" ? "running" : e.phase === "interrupted" ? "interrupted" : "unknown",
                    kind: e.phase === "unknown" || e.phase === "interrupted" ? "failure" : ended ? "closed" : "progress",
                    summary: { waiting: "个人消息已排队", sending: "正在投递", unknown, accepted, running: "原请求执行中", turn_end: turnEnd,
                        interrupted: "本轮已中断，任务结果待核实", removed: "已移出队列" }[e.phase] });
            }
        };
        ledger.tasks.onObservation = e => {
            if (!admission.coordEnabled(BOT_CAP_COORD_VIEW))
                return;
            const s = e.scope;
            if (this.scope(s, s.threadId).spaceId !== s.spaceId || ledger.spaces.threadScope(s.botId, s.accountId, s.threadId))
                return;
            const source = { ...this.scope(s, s.threadId), route: "managed", requestId: e.requestId, sourceMessageId: e.sourceMessageId,
                sourceRef: JSON.stringify([e.taskId, e.commandId, e.requestId]), auth: { accountEpoch: s.accountEpoch, nodeEpoch: s.nodeEpoch,
                    botGrantEpoch: s.botGrantEpoch, hostId: e.hostId, sessionId: e.sessionId, grantEpoch: e.grantEpoch, switchRevision: e.switchRevision } };
            const row = ledger.coord.find(source);
            if (e.phase === "recorded" && !row) {
                const ctx = this.source.getStore();
                let topic;
                if (ctx && !ctx.turnId && !ctx.conn.closed && ctx.conn.session === ctx.session && sameOwner(ctx.session, source)
                    && s.deviceId === ctx.session.deviceId && this.admission.checkRuntimeAccess(ctx.session).allowed
                    && s.deviceEpoch === ctx.session.authEpoch.registration && e.sourceMessageIds.at(-1) === e.sourceMessageId
                    && ctx.session.context.tasksExecute && ctx.session.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE)) {
                    let text = null;
                    try {
                        text = this.readText(ctx.session, s.threadId, e.sourceMessageId);
                    }
                    catch { /* Keep the original task without a topic. */ }
                    const input = ledger.taskInput(s, e.sourceMessageId, text);
                    topic = this.longTerm(ctx.conn, ctx.session, source, followUpTitle(input?.text));
                }
                ledger.coord.start(source, { revision: 0, at: now(), kind: "progress", summary: "已记录受管命令，等待投递" }, topic);
            }
            else if (row && e.phase !== "recorded" && row.auth.grantEpoch === e.grantEpoch && row.auth.sessionId === e.sessionId) {
                const ended = ["completed", "cancelled", "failed"].includes(e.phase);
                ledger.coord.append(row.itemId, { at: now(), revision: e.sourceSeq === undefined ? 1 : e.sourceSeq + 2, snapshot: true,
                    ended, ...(e.turnId && { runId: e.turnId }), delivery: e.phase === "queued" ? "queued" : "accepted",
                    execution: e.phase === "running" || e.phase === "failed" || e.phase === "cancelled" ? e.phase : "unknown",
                    kind: e.phase === "failed" ? "failure" : ended ? "closed" : "progress",
                    summary: { accepted, queued: "受管命令已排队", running: "受管命令执行中", completed: turnEnd, failed: "受管命令失败，请核查原任务", cancelled: "受管命令已取消" }[e.phase] });
            }
        };
    }
    // Queue and command callbacks run inside their own authenticated request, including across awaits.
    withSource(conn, session, run, turnId, text) {
        if ((turnId && !session.context.personal) || !this.topicsEnabled(session) || !this.admission.coordTopicOptions().autoCreate)
            return this.source.exit(run);
        const title = turnId ? followUpTitle(text) : undefined;
        if (turnId && !title)
            return this.source.exit(run);
        return this.source.run({ conn, session, turnId, title }, run);
    }
    topicsEnabled(s) {
        const { context } = s;
        return !s.groupScope && context.coordTopics === true && context.coordView === true && !!context.threadsSummary
            && context.dshDispatch === true && this.admission.coordEnabled(BOT_CAP_COORD_TOPICS)
            && [BOT_CAP_THREADS, BOT_CAP_COORD_VIEW, BOT_CAP_COORD_TOPICS].every(cap => context.negotiatedCaps.includes(cap));
    }
    longTerm(conn, s, source, title) {
        if (!title || conn.closed || conn.session !== s || !this.topicsEnabled(s) || !this.admission.checkRuntimeAccess(s).allowed
            || !this.dsh.usable(s) || !this.visible(s, source))
            return;
        if (source.route === "ordinary") {
            const turn = this.ledger.getTurnById(source.sourceMessageId.slice("user:".length));
            if (turn?.status !== "dispatched" || turn.accountId !== s.accountId || turn.botId !== s.botId || turn.threadId !== source.threadId)
                return;
        }
        const { autoCreate, maxPerBot } = this.admission.coordTopicOptions();
        if (autoCreate)
            return { title, maxPerBot, visible: this.topicView(s, source.threadId).visible };
    }
    scope(s, threadId) {
        const { accountId, botId, nodeId } = s;
        return { accountId, botId, nodeId, threadId, spaceId: this.admission.managedSkillSpace(accountId, botId)?.spaceId ?? "" };
    }
    binding(session, target) {
        return { accountEpoch: session.authEpoch.account, botGrantEpoch: session.authEpoch.botGrant, nodeEpoch: session.authEpoch.node,
            hostId: target.host.hostId, grantEpoch: target.host.grantEpoch, switchRevision: target.switchRevision,
            ...(target.sessionId && { sessionId: target.sessionId }), loginSessionId: session.loginSessionId, loginExpiresAt: session.loginAbsoluteExpiresAt };
    }
    allowed(row) {
        const { accountId, botId, auth, threadId } = row;
        const access = this.admission.checkAccountBotAccess(botId, accountId, "dshDispatch");
        if (!access.allowed || access.policy.nodeId !== row.nodeId || access.policy.nodeEpoch !== auth.nodeEpoch
            || this.scope(row, threadId).spaceId !== row.spaceId || this.ledger.spaces.threadScope(botId, accountId, threadId)
            || auth.loginSessionId && (this.ledger.isLoginSessionRevoked(auth.loginSessionId, this.now()) || this.now() >= auth.loginExpiresAt))
            return;
        const settings = this.ledger.getDshDispatchSettings(botId, accountId);
        const grant = access.policy.grants.find(g => g.botId === botId && g.accountId === accountId);
        const host = access.accountPolicy.dshHosts?.find(h => h.hostId === auth.hostId);
        if (!settings.enabled || settings.revision !== auth.switchRevision || grant?.grantEpoch !== auth.botGrantEpoch
            || !host || (auth.personalEpoch ? auth.personalEpoch !== taskHash([accountId, botId, row.nodeId, auth.hostId, settings.revision,
            host.grantEpoch, host.tailnetEndpoint, host.tlsSpkiSha256B64]) : host.grantEpoch !== auth.grantEpoch)
            || !access.policy.subjectEpochs.some(s => s.accountId === accountId && s.botId === botId && s.authEpoch.account === auth.accountEpoch))
            return;
        return access.policy.policyRevision;
    }
    // A notification refers to the whole goal. Keep per-request recovery independent of this check.
    goalPolicy(row) {
        let revision;
        try {
            this.ledger.coord.items({ ...row, visible: item => {
                    const current = this.allowed(item);
                    revision ??= current;
                    return current !== undefined && current === revision;
                } }, row.goalId);
            return revision;
        }
        catch (error) {
            if (!(error instanceof BotError) || error.code !== "permission/denied")
                throw error;
            return undefined;
        }
    }
    visible(s, row) {
        if (!sameOwner(s, row) || row.auth.accountEpoch !== s.authEpoch.account || row.auth.botGrantEpoch !== s.authEpoch.botGrant
            || row.auth.nodeEpoch !== s.authEpoch.node || this.allowed(row) === undefined || !this.dsh.canSee(s, row.auth.hostId))
            return false;
        if (row.route === "managed")
            return !!s.context.tasksView && s.context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW)
                && !!row.spaceId && s.context.managedSkillSpaceId === row.spaceId;
        if (row.route === "personal") {
            try {
                return !!s.context.personal && s.context.negotiatedCaps.includes(BOT_CAP_PERSONAL)
                    && row.auth.personalEpoch === this.dsh.personalEpoch(s, row.auth.hostId);
            }
            catch {
                return false;
            }
        }
        return true;
    }
    view(s, thread) {
        if (s.groupScope || !s.context.dshDispatch || !this.dsh.usable(s) || this.ledger.spaces.threadScope(s.botId, s.accountId, thread))
            throw deny();
        return { ...this.scope(s, thread), visible: row => row.threadId === thread && this.visible(s, row) };
    }
    topicView(s, thread = s.scope.threadId) {
        if (!this.topicsEnabled(s))
            throw new BotError("capability/unavailable");
        if (!this.admission.checkRuntimeAccess(s).allowed)
            throw deny();
        return { ...this.view(s, thread), visible: row => this.visible(s, row)
                && !!this.ledger.threads.getThread(s.botId, s.accountId, row.threadId) };
    }
    listTopics(s, includeArchived = false) {
        if (!this.topicsEnabled(s) || !this.admission.checkRuntimeAccess(s).allowed || !this.dsh.usable(s))
            return [];
        return this.ledger.coord.topics.list(this.topicView(s), includeArchived);
    }
    updateTopic(s, threadId, patch) {
        return this.ledger.coord.topics.update(this.topicView(s), threadId, patch, this.now());
    }
    deleteTopic(s, threadId) {
        this.ledger.coord.topics.delete(this.topicView(s), threadId);
    }
    valid(s, a, row) {
        this.ledger.coord.items(this.view(s, row.threadId), row.goalId);
        const turn = this.ledger.getTurnById(a.turnId);
        return turn?.status === "completed" && turn.threadId === row.threadId && turn.requestId === a.requestId && turn.accountId === s.accountId
            && turn.botId === s.botId && a.sourceMessageId === row.sourceMessageId && a.expiresAt > this.now()
            && a.authorization === dispatchAuthorization(s, this.dsh) && this.readText(s, row.threadId, a.sourceMessageId) === a.text;
    }
    hooks(conn, session, thread, turnId, check, text) {
        const scope = this.scope(session, thread);
        const title = this.topicsEnabled(session) ? followUpTitle(text) : undefined;
        const hooks = {
            ...(session.context.coordView && { coordStatus: async () => {
                    check();
                    if (!this.dsh.usable(session))
                        return;
                    const view = this.view(session, thread);
                    const pageOfGoals = this.ledger.coord.list(view, { threadId: thread, limit: 2 }, this.now());
                    if (!("goals" in pageOfGoals) || !pageOfGoals.goals.length)
                        return "本话题暂无可核实的任务记录，请在原工作台查证。";
                    const { goals } = pageOfGoals;
                    if (goals.length > 1)
                        return "本话题有多项任务，请在跟进卡中选择要核实的事项。";
                    const goalId = goals[0].goalId;
                    const items = this.ledger.coord.items(view, goalId);
                    if (items.length !== 1)
                        return "请在跟进卡中查看各事项的最新状态。";
                    if (this.now() - items[0].updatedAt > 60000)
                        await this.observe(conn, session, view, items[0], true);
                    check();
                    const snapshot = this.ledger.coord.get(view, goalId, this.now());
                    const item = snapshot.items[0];
                    if (item.pending !== "none")
                        return item.pending === "approval" ? "正在等待本人审批，请查看原入口。" : "任务等待补充信息。";
                    if (item.freshness !== "current")
                        return "暂时无法核实最新状态，请查看原工作台。";
                    const page = this.ledger.coord.events(view, { threadId: thread, goalId, afterSeq: snapshot.lastSeq - 1 }, this.now());
                    return page.events[0]?.summary ?? "任务结果待核实。";
                } }),
            ...(session.context.pendingDispatch && session.context.coordView && { detachDispatch: (action) => {
                    check();
                    const turn = this.ledger.getTurnById(turnId);
                    if (conn.closed || conn.session !== session || turn?.status !== "dispatched" || action.turnId !== turnId || action.threadId !== thread
                        || action.requestId !== turn.requestId || action.sourceMessageId !== `user:${turnId}` || action.expiresAt <= this.now()
                        || action.authorization !== dispatchAuthorization(session, this.dsh) || this.ledger.spaces.threadScope(session.botId, session.accountId, thread))
                        throw deny();
                    const auth = this.binding(session, action.target);
                    const topic = action.text === text ? this.longTerm(conn, session, { ...scope, auth, route: "ordinary",
                        requestId: action.requestId, sourceMessageId: action.sourceMessageId }, title) : undefined;
                    this.ledger.coord.detach(scope, auth, action, () => this.ledger.settleTurn(turnId, "completed", action.settlement, this.now()), topic);
                } }),
            ...(session.context.coordView && { trackDispatch: (phase, requestId, target, receipt) => {
                    const source = { ...scope, auth: this.binding(session, target), requestId, route: "ordinary", sourceMessageId: `user:${turnId}` };
                    if (phase === "sending") {
                        check();
                        const planned = this.ledger.coord.find(source);
                        if (planned && this.ledger.coord.planMeta(planned.itemId)) {
                            this.ledger.coord.claimPlanItem(this.view(session, thread), planned.goalId, planned.itemId, planned.revision, this.now(), this.admission.coordPlanOptions().maxConcurrent);
                            this.ledger.coord.append(planned.itemId, { at: this.now(), revision: planned.sourceRevision + 1, kind: "progress", delivery: "sending", summary: "正在投递" });
                        }
                        else {
                            this.ledger.coord.start(source, { at: this.now(), revision: 0, kind: "progress", delivery: "sending", summary: "正在投递" }, this.longTerm(conn, session, source, title));
                        }
                    }
                    else {
                        const row = this.ledger.coord.find(source);
                        if (row)
                            this.ledger.coord.append(row.itemId, { at: this.now(), revision: row.sourceRevision + 1,
                                kind: phase === "unknown" ? "failure" : "progress", delivery: phase === "created" ? "sending" : phase,
                                summary: phase === "created" ? "会话已创建，等待发送结果" : phase === "unknown" ? unknown : accepted,
                                ...(receipt && { sessionId: receipt.sessionId, receipt }) });
                    }
                } }),
        };
        return hooks;
    }
    decide(conn, s, view, args) {
        if (conn.coordThread !== args.threadId)
            throw deny();
        const result = this.ledger.coord.decide(view, args, this.now(), (a, r) => this.valid(s, a, r));
        if ("action" in result && result.action && result.row) {
            const { action, row } = result;
            const assertCurrent = () => {
                if (conn.closed || conn.session !== s || conn.coordThread !== args.threadId || this.stop.signal.aborted || !view.visible(row) || !this.valid(s, action, row)
                    || !this.ledger.coord.claimed(action.confirmId, row.requestId))
                    throw deny();
            };
            let created = false;
            const task = executePendingAction(action, s, this.dsh, row.requestId, assertCurrent, receipt => {
                created = true;
                this.ledger.coord.append(row.itemId, { revision: 2, at: this.now(), kind: "progress", sessionId: receipt.sessionId, receipt, summary: "会话已创建，等待发送结果" });
            }).then(() => this.ledger.coord.finish(action.confirmId, "settled", this.now(), row.itemId), error => {
                const rejected = !created && error instanceof BotError && ["dsh/target-changed", "permission/denied", "confirm/mismatch", "confirm/expired"].includes(error.code);
                this.ledger.coord.finish(action.confirmId, rejected ? "invalidated" : "unknown", this.now(), row.itemId);
            });
            this.executing.add(task);
            void task.finally(() => this.executing.delete(task)).catch(() => { });
        }
        return result.value;
    }
    async rpc(conn, session, method, raw) {
        const args = parseBotCoordRpcArgs(method, raw);
        if (!args)
            throw new BotError("protocol/args-invalid");
        const pending = method.startsWith("bot/dispatch/");
        const cap = pending ? BOT_CAP_PENDING_DISPATCH : BOT_CAP_COORD_VIEW;
        if (!(pending ? session.context.pendingDispatch : session.context.coordView) || !session.context.negotiatedCaps.includes(cap))
            throw new BotError("capability/unavailable");
        if ((method === "bot/coord/plan" || method === "bot/coord/hold" || method === "bot/coord/cancel")
            && (session.context.coordPlan !== true || !session.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)))
            throw new BotError("capability/unavailable");
        if (conn.closed || conn.session !== session || !this.admission.checkRuntimeAccess(session).allowed)
            throw deny();
        const across = method === "bot/coord/topic" || "across" in args && args.across === true;
        const view = across ? this.topicView(session, args.threadId) : this.view(session, args.threadId);
        const db = this.ledger.coord;
        const now = this.now();
        if (pending)
            db.sweep(now);
        let value;
        if ("approved" in args)
            value = this.decide(conn, session, view, args);
        else if (method === "bot/coord/plan") {
            const planArgs = args;
            value = db.plan(view, planArgs.goalId, now);
        }
        else if (method === "bot/coord/hold") {
            const holdArgs = args;
            value = db.holdPlan(view, holdArgs.goalId, holdArgs.operationId, holdArgs.expectedRevision, holdArgs.held, now);
        }
        else if (method === "bot/coord/cancel") {
            const cancelArgs = args;
            value = db.cancelPlanItem(view, cancelArgs.goalId, cancelArgs.itemId, cancelArgs.operationId, cancelArgs.expectedRevision, now);
        }
        else if ("enabled" in args) {
            if (args.enabled) {
                conn.coordThread = args.threadId;
                conn.coordWatch = args.threadId;
            }
            else if (conn.coordWatch === args.threadId) {
                delete conn.coordWatch;
                delete conn.coordThread;
            }
            value = { enabled: args.enabled };
        }
        else if (method === "bot/coord/topic" && "goalId" in args)
            value = db.topics.get(view, args.goalId);
        else if ("afterSeq" in args)
            value = db.events(view, args, now);
        else if ("goalId" in args) {
            const currentThread = conn.coordThread;
            for (const item of db.items(view, args.goalId))
                await this.observe(conn, session, view, item, true);
            if (currentThread !== conn.coordThread || conn.session !== session)
                throw deny();
            value = db.get(view, args.goalId, this.now());
        }
        else {
            if (pending && !session.context.coordView)
                conn.coordThread = args.threadId;
            value = db.list(view, args, now, pending);
        }
        if (conn.closed || !this.admission.checkRuntimeAccess(session).allowed || !this.dsh.usable(session))
            throw deny();
        const parsed = parseBotCoordResult(method, value);
        if (!parsed)
            throw new BotError("internal/error");
        return parsed;
    }
    async observe(conn, session, view, row, historical) {
        const { sessionId, hostId, switchRevision, grantEpoch } = row.auth;
        if (row.route !== "ordinary" || !sessionId || row.ended || !["unknown", "accepted"].includes(row.delivery)
            || (this.checking.get(row.itemId) ?? 0) > this.now() || !view.visible(row))
            return;
        this.checking.set(row.itemId, this.now() + 15000);
        try {
            const fact = await this.dsh.observe({ ...session, scope: { ...session.scope, threadId: row.threadId } }, { sessionId, hostId, grantEpoch, switchRevision, requestId: row.requestId }, AbortSignal.any([this.stop.signal, conn.closedSignal.signal, AbortSignal.timeout(5000)]));
            if (!fact) {
                this.checking.set(row.itemId, this.now() + 300000);
                this.ledger.coord.contact(row.itemId, row.revision, "stale");
                return;
            }
            if (fact.requestId !== row.requestId || !view.visible(row) || conn.closed || conn.session !== session)
                return;
            const previous = row.observation;
            if ((row.runId && row.runId !== fact.runId) || (previous && (previous.sourceId !== fact.sourceId
                || previous.revision > fact.revision || (previous.revision === fact.revision && previous.kind !== fact.kind))))
                return;
            const proof = { sourceId: fact.sourceId, revision: fact.revision, kind: fact.kind, verifiedAt: this.now() };
            if (previous?.revision === fact.revision) {
                this.ledger.coord.contact(row.itemId, row.revision, "current", proof);
                return;
            }
            const ended = !["bound", "running"].includes(fact.kind);
            this.ledger.coord.append(row.itemId, { at: fact.at, runId: fact.runId, revision: 10 + fact.revision, snapshot: true, historical, observation: proof,
                kind: fact.kind === "failed" ? "failure" : ended ? "closed" : "progress", ended, delivery: "accepted",
                execution: fact.kind === "running" || fact.kind === "failed" || fact.kind === "cancelled" ? fact.kind : "unknown",
                summary: { bound: accepted, running: "原请求执行中", turn_end: turnEnd, failed: "本轮执行失败，请在原工作台核查", cancelled: "本轮已取消" }[fact.kind] });
        }
        catch (error) {
            if (!conn.closed && !this.stop.signal.aborted)
                this.ledger.coord.contact(row.itemId, row.revision, error instanceof BotError && error.code === "dsh/host-offline" ? "offline" : "stale");
        }
    }
    archiveDue(peer, s, now) {
        if (!this.topicsEnabled(s) || !this.dsh.usable(s))
            return;
        const { autoArchive, archiveDays } = this.admission.coordTopicOptions();
        if (!autoArchive)
            return;
        const view = this.topicView(s);
        const { topics } = this.ledger.coord;
        for (const candidate of topics.preview(view, now, archiveDays)) {
            const current = this.admission.coordTopicOptions();
            if (!current.autoArchive || current.archiveDays !== archiveDays || peer.closed || peer.session !== s
                || this.stop.signal.aborted || !this.admission.checkRuntimeAccess(s).allowed)
                return;
            if (topics.archive(view, candidate, now, archiveDays))
                this.onArchived?.(s, candidate.topicThreadId);
        }
    }
    tick(peers) {
        const now = this.now();
        if (this.nextCheck > now || this.stop.signal.aborted)
            return;
        this.nextCheck = now + 1000;
        for (const [id, until] of this.checking)
            if (until <= now)
                this.checking.delete(id);
        this.ledger.coord.sweep(now);
        const fresh = this.admission.coordEnabled(BOT_CAP_COORD_VIEW) && this.admission.loadFreshPolicy().ok;
        if (fresh) {
            this.ledger.coord.revalidate(now, row => this.goalPolicy(row) !== undefined);
        }
        for (const peer of peers) {
            const s = peer.session;
            if (peer.closed || !s?.context.coordView || !this.admission.checkRuntimeAccess(s).allowed)
                continue;
            if (fresh) {
                try {
                    this.archiveDue(peer, s, now);
                }
                catch { /* Leave the projection intact and recheck on the next tick. */ }
            }
            for (const row of this.ledger.coord.following(s)) {
                try {
                    const view = this.view(s, row.threadId);
                    if (view.visible(row))
                        void this.observe(peer, s, view, row, false);
                }
                catch { /* revoked */ }
            }
        }
        const publisher = this.publisher();
        if (publisher && !this.draining)
            void this.drain(publisher, peers).catch(() => { });
    }
    async drain(publisher, peers) {
        this.draining = true;
        const db = this.ledger.coord;
        try {
            for (const r of db.due(this.now())) {
                if (this.stop.signal.aborted)
                    return;
                const retryAt = this.now() + Math.min(60000, 2000 * 2 ** Math.min(r.attempts, 5));
                if (r.status === 'revoke') {
                    if (!db.report(r, 'revoke', retryAt))
                        continue;
                    try {
                        await publisher.revokeTaskOnce(r, this.stop.signal);
                        db.report({ ...r, attempts: r.attempts + 1 }, 'suppressed', 0);
                    }
                    catch { /* Retry the same event only until its original expiry. */ }
                    continue;
                }
                const row = db.row(r.itemId);
                if (!row)
                    continue;
                const policyRevision = this.goalPolicy(row);
                const current = () => this.admission.coordEnabled(BOT_CAP_TASK_PUSH) && policyRevision !== undefined && this.goalPolicy(row) === policyRevision
                    && db.isPendingReport(r.eventId) && ![...peers].some(p => {
                    if (p.closed || !p.session || !sameOwner(p.session, row) || p.coordWatch !== row.threadId)
                        return false;
                    try {
                        db.items(this.view(p.session, row.threadId), row.goalId);
                        return true;
                    }
                    catch {
                        return false;
                    }
                });
                if (!this.admission.loadFreshPolicy().ok)
                    continue;
                if (!current() || policyRevision === undefined) {
                    db.report(r, r.attempts ? "revoke" : "suppressed", 0);
                    continue;
                }
                if (!db.report(r, r.status, retryAt))
                    continue;
                try {
                    const result = await publisher.publishTaskOnce({ ...r, policyRevision, botId: row.botId, accountId: row.accountId,
                        threadId: row.threadId, reauthorize: current }, this.stop.signal);
                    if (this.stop.signal.aborted)
                        return;
                    const status = result === 'recorded' ? (current() ? 'sent' : 'revoke')
                        : result === 'revoked' || r.attempts === 0 ? 'suppressed' : 'revoke';
                    db.report({ ...r, attempts: r.attempts + 1 }, status, 0);
                }
                catch { /* Lease expires or nextAt schedules the same event ID. */ }
            }
        }
        finally {
            this.draining = false;
        }
    }
    async close() {
        this.stop.abort();
        this.source.disable();
        await Promise.allSettled(this.executing);
    }
}
