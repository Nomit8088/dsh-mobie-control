import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { acceptsFollow, deliverWorkNotice, followCommand, followPreference } from "./work-follow.js";
import { BOT_CAP_CHAT_FOLLOW, BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH, BOT_CAP_THREADS, BOT_CAP_PERSONAL, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE, BotError, parseBotCoordResult, parseBotCoordRpcArgs, parseDshObserveRequest } from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { dispatchAuthorization, executePendingAction } from "./pending-action.js";
import { followUpTitle } from "./coord-intent.js";
import { hostPending, independentPlan, pendingDispatch } from "./work-pending.js";
import { ordinaryRequirement, ordinaryChecks, ordinarySettlement } from "./work-settlement.js";
const deny = () => new BotError("permission/denied");
const turnEnd = "本轮已结束，任务结果待核实";
const unknown = "投递结果待核实，请在原电脑查证";
const accepted = "已受理，任务结果待核实";
const observedStatus = { bound: accepted, running: "原请求执行中", turn_end: turnEnd, failed: "本轮执行失败，请在原工作台核查", cancelled: "本轮已取消" };
const sameOwner = (s, row) => s.nodeId === row.nodeId && s.botId === row.botId && s.accountId === row.accountId;
export class CoordService {
    ledger;
    admission;
    dsh;
    now;
    readText;
    publisher;
    readOrigin;
    onFollowChanged;
    followTasks;
    onArchived;
    source = new AsyncLocalStorage();
    checking = new Map();
    executing = new Set();
    following;
    stop = new AbortController();
    draining = false;
    get hasActiveWork() { return this.draining || this.executing.size > 0; }
    nextCheck = 0;
    constructor(ledger, admission, dsh, now, readText, publisher, readOrigin) {
        this.ledger = ledger;
        this.admission = admission;
        this.dsh = dsh;
        this.now = now;
        this.readText = readText;
        this.publisher = publisher;
        this.readOrigin = readOrigin;
        this.following = new Set(ledger.coord.followedBots());
        this.checkFollowSwitch();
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
            hostId: target.host.hostId, grantEpoch: target.host.grantEpoch, switchRevision: target.switchRevision, workspaceId: target.workspaceId ?? undefined,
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
    /** Read the authorized projection directly. rpc/get may settle and notify. */
    workSource(s, includesDispatch = false) {
        const { nodeId, botId, accountId } = s;
        return { id: "coord", projection: "coord", nodeId, botId, accountId, concurrency: 2,
            page: ({ access, across, allows, now, need }, cursor) => {
                const threadId = access.threadId;
                const db = this.ledger.coord;
                if (!this.ledger.spaceScopeReady || !isDeepStrictEqual(access.context, s.context) || s.loginSessionId !== access.loginSessionId
                    || s.groupScope || !this.admission.checkRuntimeAccess(s).allowed || now >= s.loginAbsoluteExpiresAt
                    || !this.admission.coordEnabled(BOT_CAP_COORD_VIEW) || !this.ledger.threads.getThread(botId, accountId, threadId)
                    || db.erasing(botId, accountId, threadId))
                    throw deny();
                const base = across ? this.topicView(s, threadId) : this.view(s, threadId);
                if (base.spaceId !== (access.spaceId ?? ""))
                    throw deny();
                let partial = !includesDispatch && this.ledger.dispatchConfig.hasTopicIntents(s, threadId);
                const epoch = (row) => row.route === 'personal'
                    ? this.dsh.turnGrant(s)?.hosts.find(h => h.hostId === row.auth.hostId)?.grantEpoch : row.auth.grantEpoch;
                const view = { ...base, visible: row => {
                        if (row.configAttempt) {
                            partial ||= !includesDispatch;
                            return false;
                        }
                        if (row.route === 'managed' || row.route === 'personal' && !s.context.personal) {
                            partial = true;
                            return false;
                        }
                        const grant = epoch(row);
                        const visible = grant !== undefined && allows(row.auth.hostId, grant) && base.visible(row);
                        if (!visible)
                            partial = true;
                        return visible;
                    } };
                const page = db.list(view, { threadId, cursor, ...(across && { across: true }) }, now);
                const rows = [];
                if (!("goals" in page))
                    throw deny();
                for (const goal of page.goals) {
                    const origin = { ...view, threadId: goal.originThreadId };
                    const items = db.items(origin, goal.goalId);
                    const events = [];
                    while (events.length < goal.revision && events.length < 10000) {
                        const next = db.events(origin, { threadId: origin.threadId, goalId: goal.goalId, afterSeq: events.length }, now);
                        if (next.resetRequired || !next.events.length)
                            break;
                        events.push(...next.events);
                    }
                    const history = items.map(row => events.filter(e => e.itemId === row.itemId));
                    if (events.length !== goal.revision || history.some((list, i) => !list.length || list.length !== items[i].revision
                        || list.some((e, j) => e.revision !== j + 1 || e.occurredAt > now))) {
                        partial = true;
                        continue;
                    }
                    for (const [i, row] of items.entries()) {
                        const list = history[i], last = list.at(-1);
                        const { hostId, sessionId, workspaceId, switchRevision } = row.auth;
                        // Historical rows may have a local id but no observation key accepted by Bridge.
                        const prepared = row.delivery === 'prepared';
                        const observable = !prepared && row.route === 'ordinary' && !!parseDshObserveRequest({ sessionId, requestId: row.requestId });
                        if (row.route === 'ordinary' && !observable && !prepared)
                            partial = true;
                        const grantEpoch = epoch(row);
                        const observedAt = Math.max(row.updatedAt, row.observation?.verifiedAt ?? 0);
                        const spaceId = this.dsh.resolveTimelineSpaceId?.(s);
                        const attempt = !prepared && spaceId && sessionId && workspaceId && row.route === 'ordinary'
                            ? this.ledger.getDshAttemptByRequest({ ...origin, spaceId, sessionId, workspaceId, hostId, grantEpoch, switchRevision, requestId: row.requestId }) : undefined;
                        const message = row.sourceMessageId;
                        const local = !across || need === 'pending' && origin.threadId === threadId;
                        const human = local && message.startsWith('user:') && this.readOrigin?.(origin, message.slice(5), message);
                        const original = human && human.sourceKind === 'user' && !human.hasAttachments && !human.isQuoteEnvelope ? human : undefined;
                        const member = items.length > 1;
                        const binding = { nodeId, botId, accountId, spaceId: access.spaceId, threadId: origin.threadId,
                            authority: 'coord', originalId: member ? row.itemId : goal.goalId, hostId, grantEpoch, sessionId,
                            requestId: row.requestId, runId: row.runId, requirement: original?.revision,
                            attemptId: attempt?.attemptId ?? row.itemId, dispatchId: attempt?.taskId ?? row.sourceRef };
                        const facts = [];
                        const stamp = { binding, id: last.eventId, at: last.occurredAt, observedAt };
                        const plan = db.planMeta(row.itemId);
                        if (prepared) {
                            if (plan && row.pending === 'none') {
                                if (need === 'pending')
                                    continue;
                            }
                            else {
                                const card = last.kind === 'pending' && this.admission.coordEnabled(BOT_CAP_PENDING_DISPATCH)
                                    && access.offered.includes(BOT_CAP_PENDING_DISPATCH) && pendingDispatch(this.ledger, this.dsh, s, row, now, !local, original);
                                if (!card) {
                                    partial = true;
                                    continue;
                                }
                                facts.push({ ...stamp, kind: 'approval', cardId: card.confirmId, owner: accountId, revision: card.revision,
                                    open: true, label: '普通派发', expiresAt: card.expiresAt,
                                    entry: { kind: 'dispatch', threadId: origin.threadId, confirmId: card.confirmId, revision: card.revision } });
                            }
                        }
                        else if (row.delivery === 'accepted') {
                            const kind = row.observation?.kind;
                            const state = kind === 'turn_end' && row.ended ? 'ended' : kind === row.execution &&
                                (kind === 'running' || kind === 'cancelled' || kind === 'failed') ? kind : 'accepted';
                            if (row.route === 'personal' && (row.ended || row.execution === 'running')) {
                                facts.push({ ...stamp, kind: 'receipt', state: row.execution === 'interrupted' ? 'interrupted' : row.ended ? 'ended' : 'running' });
                            }
                            else {
                                facts.push({ ...stamp, kind: 'run', state });
                                if ((state === 'running' || state === 'failed') && (last.kind === 'progress' || last.kind === 'failure')
                                    && row.observation && last.occurredAt <= row.observation.verifiedAt && last.summary && last.summary !== observedStatus[state]) {
                                    facts.push({ ...stamp, id: `${last.eventId}.step`, kind: 'step', text: last.summary });
                                }
                            }
                        }
                        else if (row.delivery === 'queued' || row.delivery === 'unknown' || row.delivery === 'sending') {
                            facts.push({ ...stamp, kind: 'receipt', state: row.delivery });
                        }
                        else if (row.route === 'personal' && row.delivery === 'denied')
                            facts.push({ ...stamp, kind: 'receipt', state: 'removed' });
                        else {
                            partial = true;
                            continue;
                        }
                        if (need === 'pending' && !prepared && (!observable || !original || !workspaceId || !spaceId))
                            partial = true;
                        const title = member ? `${(!across && plan?.label) || `事项 ${i + 1}`} · ${goal.title}`
                            : prepared ? `普通派发 · ${goal.title}` : goal.title;
                        rows.push({ binding, title, ...(member && { goalId: goal.goalId, attemptAt: list[0].occurredAt, relation: goal.goalId }),
                            ...(row.pending !== 'none' && { pendingKind: row.pending }), searchText: original?.text,
                            ...ordinaryChecks(row, binding, original?.text, member || !!plan),
                            observation: observable ? spaceId && workspaceId ? 'checklist' : 'status' : undefined,
                            assignedAt: events[0].occurredAt, activity: list.map(e => e.occurredAt), sequence: goal.revision, observedAt,
                            events: facts, canonical: true, pending: row.pending !== 'none',
                            freshness: !prepared && row.freshness === 'current' && now - observedAt > 60000 ? 'stale' : row.freshness });
                    }
                }
                // Visible titles and registration times can be exhaustive even though the underlying chats are private.
                return { rows, partial: across || partial, completeAssignments: across && !partial, nextCursor: page.nextCursor };
            },
            needsInspection: ({ binding, freshness, events, observation }, need) => !!observation
                && need !== 'content' && (freshness !== 'current' || !binding.runId || need === 'readiness' || need === 'pending' || need === 'blocker'
                || need === 'status' && observation === 'checklist' && events.some(e => e.kind === 'run' && e.state === 'running')
                || need === 'artifact' || need === 'errors' || need === 'status' && observation === 'checklist' && events.some(e => e.kind === 'run' && e.state === 'ended')),
            inspect: async (binding, need, signal, record) => {
                const { sessionId, threadId, hostId, grantEpoch, requestId, runId } = binding;
                if (!sessionId || threadId !== s.scope.threadId)
                    throw deny();
                const view = this.view(s, threadId), db = this.ledger.coord;
                const current = () => {
                    signal.throwIfAborted();
                    const items = db.items(view, record.goalId ?? binding.originalId);
                    const matches = items.filter(r => r.requestId === requestId && r.auth.hostId === hostId);
                    const row = matches[0];
                    if (matches.length !== 1 || !row || row.route !== 'ordinary' || row.configAttempt || row.auth.grantEpoch !== grantEpoch
                        || row.delivery === 'prepared' || !binding.dispatchId && binding.attemptId !== row.itemId
                        || (items.length > 1 ? row.itemId : row.goalId) !== binding.originalId || !isDeepStrictEqual(binding, record.binding)
                        || row.auth.sessionId !== sessionId || row.runId !== runId || !this.admission.checkRuntimeAccess(s).allowed)
                        throw deny();
                    return row;
                };
                const row = current();
                const target = { sessionId, hostId, grantEpoch, switchRevision: row.auth.switchRevision, requestId, workspaceId: row.auth.workspaceId };
                const fact = await this.dsh.observeWork(s, target, signal);
                if (!isDeepStrictEqual(row, current()))
                    throw deny();
                const prior = row.observation, observedAt = this.now();
                if (!fact || fact.requestId !== requestId || runId && runId !== fact.runId || fact.at > observedAt
                    || prior && (prior.sourceId !== fact.sourceId || prior.revision > fact.revision || prior.revision === fact.revision && prior.kind !== fact.kind)) {
                    throw new BotError('dsh/result-unknown');
                }
                const state = fact.kind === 'bound' ? 'accepted' : fact.kind === 'turn_end' ? 'ended' : fact.kind;
                const stamp = { binding: { ...binding, runId: fact.runId }, at: fact.at, observedAt };
                const facts = [{ ...stamp, kind: 'run', state, id: `${fact.sourceId}.${fact.revision}` }];
                if (fact.checklist)
                    facts.push({ ...stamp, ...fact.checklist, kind: 'checklist', id: `${fact.sourceId}.${fact.revision}.list` });
                if (need === 'pending' && fact.kind === 'running' && !fact.pending)
                    throw new BotError('dsh/result-unknown');
                if (record.observation === 'checklist')
                    facts.push(...hostPending(stamp.binding, fact, observedAt));
                facts.push(...ordinarySettlement(record, row, fact, observedAt));
                return facts;
            } };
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
    checkFollowSwitch() {
        for (const bot of this.following)
            if (!this.admission.workFollowEnabled?.(bot)) {
                this.ledger.coord.stopFollowing(bot, this.now());
                this.following.delete(bot);
            }
    }
    follows(conn, s, thread) {
        return !this.stop.signal.aborted && !conn.closed && conn.session === s && conn.coordWatch === thread
            && conn.coordThread === thread && this.admission.workFollowEnabled?.(s.botId) && acceptsFollow(s)
            && this.now() < Math.min(s.loginAbsoluteExpiresAt, s.context.leaseExpiresAt, s.context.policyExpiresAt)
            && this.admission.checkRuntimeAccess(s).allowed && this.admission.workModel(s.scope)
            && this.admission.workDispatchEnabled(s.scope)
            && this.ledger.spaceScopeReady && !this.admission.managedSkillSpace(s.accountId, s.botId)
            && !!this.ledger.threads.getThread(s.botId, s.accountId, thread);
    }
    /** Local, authenticated event adapter. A hint cannot address a different thread or supply an outcome. */
    async workEvent(conn, s, hint, latest) {
        const { threadId, originalId, nodeId, botId, accountId } = hint.binding;
        const publisher = this.publisher();
        if (!publisher || s.nodeId !== nodeId || s.accountId !== accountId || s.botId !== botId)
            return;
        const watch = conn.followWatch;
        const db = this.ledger.coord;
        let version;
        const current = () => {
            if (!watch || watch !== conn.followWatch || !this.follows(conn, s, threadId))
                return;
            const items = db.items(this.view(s, threadId), originalId);
            const row = items[0];
            if (items.length !== 1 || !row?.workFollow || row.workFollow === 'quiet' || row.route !== 'ordinary'
                || row.configAttempt || row.requestId !== hint.binding.requestId || row.auth.hostId !== hint.binding.hostId
                || row.auth.sessionId !== hint.binding.sessionId || row.runId !== hint.binding.runId)
                return;
            version ??= row.followRevision ?? 0;
            if (version !== (row.followRevision ?? 0))
                return;
            const policyRevision = this.goalPolicy(row);
            if (policyRevision !== s.context.policyRevision)
                return;
            const record = latest(row);
            if (record)
                return { row: { ...row, workSince: Math.max(watch.since, row.workSince ?? 0) }, record, policyRevision };
        };
        try {
            await deliverWorkNotice(db, publisher, hint, current, this.now, AbortSignal.any([conn.closedSignal.signal, this.stop.signal]));
        }
        catch { /* A lost grant or deleted item cannot be recovered from the hint. */ }
    }
    hooks(conn, session, thread, turnId, check, text) {
        const scope = this.scope(session, thread);
        const title = this.topicsEnabled(session) ? followUpTitle(text) : undefined;
        const preference = () => {
            if (!this.follows(conn, session, thread))
                return;
            this.following.add(session.botId);
            // The normal observer already follows accepted requests. Reserve quiet for an explicit stop.
            return followPreference(text);
        };
        const chat = session.context.chatFollow && session.context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW)
            && this.admission.coordEnabled(BOT_CAP_CHAT_FOLLOW);
        const requested = (chat || this.admission.workFollowEnabled?.(session.botId) && acceptsFollow(session)) && followCommand(text);
        const hooks = {
            ...(requested && { workFollow: () => {
                    check();
                    const unavailable = '请回原任务卡核对，本次没有更改跟进设置。';
                    if (chat) {
                        if (conn.closed || conn.session !== session || conn.coordWatch !== thread || !this.admission.checkRuntimeAccess(session).allowed
                            || !this.admission.coordEnabled(BOT_CAP_CHAT_FOLLOW) || !this.ledger.threads.getThread(session.botId, session.accountId, thread))
                            return unavailable;
                        const view = this.view(session, thread), db = this.ledger.coord;
                        const page = db.list(view, { threadId: thread, limit: 2 }, this.now());
                        if (!('goals' in page) || page.goals.length > 1 || page.nextCursor)
                            return unavailable;
                        const rows = page.goals[0] ? db.items(view, page.goals[0].goalId) : [];
                        let target;
                        const overrides = [];
                        if (this.ledger.dispatchConfig.hasTopicIntents(scope, thread)) {
                            const work = this.followTasks?.(session, thread);
                            if (!work || rows.some(row => !work.attempts.some(t => t.attemptId === row.configAttempt)))
                                return unavailable;
                            const { turn, attempts, previews } = work;
                            target = taskHash(['turn', thread, turn]);
                            for (const t of attempts)
                                overrides.push(taskHash(['attempt', thread, turn, t.hostId, t.attemptId]));
                            for (const preview of previews)
                                overrides.push(taskHash(['preview', thread, turn, preview]));
                            for (const row of rows)
                                overrides.push(taskHash(['coord', thread, row.itemId]));
                        }
                        else {
                            const item = rows[0];
                            if (!item || rows.length !== 1 || item.configAttempt || item.delivery !== 'accepted' || item.ended)
                                return unavailable;
                            target = taskHash(['coord', thread, item.itemId]);
                        }
                        const mode = requested === 'quiet' ? 'off' : requested === 'milestones' ? 'detail' : 'key';
                        const previous = db.chatFollow(view, { action: 'get', threadId: thread }, this.now());
                        const result = db.chatFollow(view, { action: 'set', threadId: thread, expectedRevision: previous.revision, target, mode }, this.now(), overrides);
                        this.onFollowChanged?.(session, result.revision, thread);
                        return mode === 'off' ? '已停止这项工作的额外汇报。电脑会继续执行，待办仍可从原卡处理。'
                            : mode === 'detail' ? '这项工作已改为分阶段汇报。' : '这项工作已改为汇报关键变化。';
                    }
                    if (!conn.followWatch || !this.follows(conn, session, thread)
                        || this.ledger.dispatchConfig.listTasksForTopic(scope, { threadId: thread }, 1).length)
                        return unavailable;
                    const view = this.view(session, thread), db = this.ledger.coord;
                    const page = db.list(view, { threadId: thread, limit: 2 }, this.now());
                    if (!('goals' in page) || page.goals.length !== 1 || page.nextCursor)
                        return unavailable;
                    const items = db.items(view, page.goals[0].goalId), row = items[0];
                    if (items.length !== 1 || !row || row.route !== 'ordinary' || row.configAttempt
                        || requested !== 'quiet' && (row.ended || row.delivery !== 'accepted' || !row.auth.sessionId)
                        || !db.setFollowPreference(row, requested, this.now()))
                        return unavailable;
                    if (requested === 'quiet')
                        return '已取消这项工作的跟进提醒。任务和原待办保持不变。';
                    this.following.add(session.botId);
                    return requested === 'finish' ? '只在能核实结果或需要你处理时提醒。断线后请回原卡刷新。'
                        : '有可核实的关键变化时提醒。断线后请回原卡刷新。';
                } }),
            verifyDelivery: async (row) => {
                check();
                const view = this.view(session, thread);
                if (!view.visible(row))
                    return;
                if (row.delivery === "accepted" && row.recovered && row.observation && this.now() - row.observation.verifiedAt < 15000) {
                    return row.observation.kind === "running" ? observedStatus.running : accepted;
                }
                if (row.delivery !== "unknown" && !row.recovered)
                    return;
                const status = await this.observe(conn, session, view, row, true);
                check();
                if (status && view.visible(row))
                    return status;
            },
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
                    // History can have a later creation clock than the turn ledger. Pin the actual user message before detaching.
                    let stored = action;
                    try {
                        const original = this.readOrigin?.(scope, turnId, action.sourceMessageId);
                        if (original?.sourceKind === 'user' && !original.isQuoteEnvelope && !original.hasAttachments && original.text === action.text) {
                            stored = { ...action, sourceMessageRevision: original.revision };
                        }
                    }
                    catch { /* The original dispatch card remains available without the work projection. */ }
                    this.ledger.coord.detach(scope, auth, stored, () => this.ledger.settleTurn(turnId, "completed", action.settlement, this.now()), topic, action.text === text ? preference() : undefined);
                } }),
            trackDispatch: (phase, requestId, target, receipt) => {
                const source = { ...scope, auth: this.binding(session, target), requestId, route: "ordinary", sourceMessageId: `user:${turnId}` };
                if (!session.context.coordView) {
                    if (phase === "sending")
                        check();
                    this.ledger.coord.trackInline(scope, source.auth, requestId, phase, receipt?.sessionId);
                    return;
                }
                if (phase === "sending") {
                    check();
                    const planned = this.ledger.coord.find(source);
                    if (planned && this.ledger.coord.planMeta(planned.itemId)) {
                        this.ledger.coord.claimPlanItem(this.view(session, thread), planned.goalId, planned.itemId, planned.revision, this.now(), this.admission.coordPlanOptions().maxConcurrent);
                        this.ledger.coord.append(planned.itemId, { at: this.now(), revision: planned.sourceRevision + 1, kind: "progress", delivery: "sending", summary: "正在投递" });
                    }
                    else {
                        this.ledger.coord.start({ ...source, workFollow: preference() }, { at: this.now(), revision: 0, kind: "progress", delivery: "sending", summary: "正在投递" }, this.longTerm(conn, session, source, title));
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
            },
        };
        return hooks;
    }
    decide(conn, s, view, args) {
        if (conn.coordThread !== args.threadId)
            throw deny();
        const result = this.ledger.coord.decide(view, args, this.now(), (a, r) => {
            if (args.approved && this.ledger.dispatchConfig.unsettled(s, { threadId: view.threadId }, r.auth))
                throw new BotError("turn/busy");
            return this.valid(s, a, r);
        });
        if ("action" in result && result.action && result.row) {
            const { action, row } = result;
            const assertCurrent = () => {
                if (conn.closed || conn.session !== s || conn.coordThread !== args.threadId || this.stop.signal.aborted || !view.visible(row) || !this.valid(s, action, row)
                    || !this.ledger.coord.claimed(action.confirmId, row.requestId))
                    throw deny();
            };
            let settlement, plan;
            try {
                const original = this.readOrigin?.(row, action.turnId, action.sourceMessageId);
                settlement = ordinaryRequirement(action, row, original);
                if (s.context.coordPlan && s.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)
                    && this.admission.coordEnabled(BOT_CAP_COORD_PLAN))
                    plan = independentPlan(action, original);
            }
            catch { /* Missing work evidence must not change the original dispatch. */ }
            let created = false;
            const task = executePendingAction(action, s, this.dsh, row.requestId, assertCurrent, receipt => {
                created = true;
                this.ledger.coord.append(row.itemId, { revision: 2, at: this.now(), kind: "progress", sessionId: receipt.sessionId, receipt, summary: "会话已创建，等待发送结果" });
            }).then(() => {
                if (plan) {
                    try {
                        assertCurrent();
                        if (!this.admission.coordEnabled(BOT_CAP_COORD_PLAN) || !this.admission.checkRuntimeAccess(s).allowed)
                            plan = undefined;
                    }
                    catch {
                        plan = undefined;
                    }
                }
                this.ledger.coord.finish(action.confirmId, "settled", this.now(), row.itemId, settlement, plan);
            }, error => {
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
        if (method === "bot/coord/follow" && "action" in args) {
            if (!session.context.chatFollow || !session.context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW)
                || !this.admission.coordEnabled(BOT_CAP_CHAT_FOLLOW))
                throw new BotError("capability/unavailable");
            if (conn.coordWatch !== args.threadId || !this.ledger.threads.getThread(session.botId, session.accountId, args.threadId)
                || !session.context.threadsSummary || now >= Math.min(session.context.leaseExpiresAt, session.context.policyExpiresAt, session.loginAbsoluteExpiresAt))
                throw deny();
            const result = db.chatFollow(view, args, now);
            if (args.action === 'set')
                this.onFollowChanged?.(session, result.revision, args.target === 'bot' ? undefined : args.threadId, conn);
            return result;
        }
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
                conn.followWatch = this.follows(conn, session, args.threadId) ? { since: now } : undefined;
            }
            else if (conn.coordWatch === args.threadId) {
                delete conn.coordWatch;
                delete conn.coordThread;
                delete conn.followWatch;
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
                await this.observe(conn, session, view, item, true, !across && item.workFollow && this.follows(conn, session, item.threadId) ? conn.followWatch : undefined);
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
    async observe(conn, session, view, row, historical, watch) {
        const { sessionId, hostId, switchRevision, grantEpoch } = row.auth;
        if (row.route !== "ordinary" || !sessionId || row.configAttempt || row.ended || !["unknown", "accepted"].includes(row.delivery)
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
            if (fact.requestId !== row.requestId || !view.visible(row) || conn.closed || conn.session !== session
                || watch && (watch !== conn.followWatch || !this.follows(conn, session, row.threadId)))
                return;
            const previous = row.observation;
            if ((row.runId && row.runId !== fact.runId) || (previous && (previous.sourceId !== fact.sourceId
                || previous.revision > fact.revision || (previous.revision === fact.revision && previous.kind !== fact.kind))))
                return;
            const proof = { sourceId: fact.sourceId, revision: fact.revision, kind: fact.kind, verifiedAt: this.now() };
            if (previous?.revision === fact.revision) {
                this.ledger.coord.contact(row.itemId, row.revision, "current", proof);
                return observedStatus[fact.kind];
            }
            const ended = !["bound", "running"].includes(fact.kind);
            const summary = observedStatus[fact.kind];
            const applied = this.ledger.coord.append(row.itemId, { at: fact.at, runId: fact.runId, revision: 10 + fact.revision, snapshot: true, historical, observation: proof,
                kind: fact.kind === "failed" ? "failure" : ended ? "closed" : "progress", ended, delivery: "accepted",
                execution: fact.kind === "running" || fact.kind === "failed" || fact.kind === "cancelled" ? fact.kind : "unknown",
                summary });
            if (applied && watch && fact.kind === 'failed' && fact.runId) {
                const db = this.ledger.coord, item = db.row(row.itemId);
                if (item?.workFollow && item.workFollow !== 'quiet' && item.followRevision === row.followRevision) {
                    const { nodeId, botId, accountId, threadId, goalId, requestId } = item;
                    const binding = { nodeId, botId, accountId, threadId, spaceId: null, authority: 'coord', originalId: goalId,
                        requestId, hostId, grantEpoch, sessionId, runId: fact.runId };
                    const sequence = db.get(view, goalId, this.now()).lastSeq;
                    const first = db.events(view, { threadId, goalId, afterSeq: 0, limit: 1 }, this.now()).events[0];
                    const latest = (live) => {
                        if (first?.itemId !== live.itemId || live.execution !== 'failed' || !live.ended || !isDeepStrictEqual(live.observation, proof))
                            return;
                        const events = db.events(view, { threadId, goalId, afterSeq: sequence - 1 }, this.now());
                        const event = events.events[0];
                        if (events.resetRequired || events.nextSeq !== sequence || !event || event.kind !== 'failure'
                            || event.itemId !== live.itemId || event.revision !== live.revision)
                            return;
                        const at = event.occurredAt, observedAt = proof.verifiedAt;
                        return { binding, sequence, assignedAt: first.occurredAt, observedAt, canonical: true, freshness: live.freshness,
                            title: '', activity: [at], pending: live.pending !== 'none',
                            events: [{ binding, id: event.eventId, kind: 'run', state: 'failed', at, observedAt }] };
                    };
                    const event = latest(item)?.events[0];
                    if (event)
                        await this.workEvent(conn, session, { binding, sequence, eventId: event.id, historical: event.at < watch.since }, latest);
                }
            }
            if (applied)
                return summary;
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
        this.checkFollowSwitch();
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
            if (peer.followWatch && (!s || !peer.coordWatch || !this.admission.workFollowEnabled(s.botId)))
                delete peer.followWatch;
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
