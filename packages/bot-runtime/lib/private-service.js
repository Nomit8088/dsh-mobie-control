import { BOT_CAP_AUTO_REVIEW, BOT_CAP_COMPUTER, BOT_CAP_REVIEW_ROUTING, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_REVISE, BOT_CAP_REPLY_ACTIONS, BOT_PUSH_EVENT_LIFETIME_MS, BotError, isBotPrivateChanged, makeBotPushEventId, parseBotPrivateResult, parseBotPrivateRpcArgs, } from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "./admission.js";
import { appConnectorAccessForSession } from "./app-connector-access.js";
import { privateChatAccountEnabled } from "./config.js";
import { isDshWriteTool } from "./capabilities/dsh-dispatch.js";
import { isCet079ConnectorWriteTool } from "./capabilities/google-writes.js";
import { canSeeConnectorWriteCard } from "./private-connectors.js";
import { actionRpc } from "./reply-action-service.js";
export function privateRecordsEnabled({ context, groupScope }) {
    return !groupScope && context.privateRecords === true && context.negotiatedCaps.includes(BOT_CAP_PRIVATE_RECORDS);
}
export function privateApprovalEnabled(session) {
    return privateRecordsEnabled(session) && session.context.privateApproval === true
        && session.context.negotiatedCaps.includes(BOT_CAP_PRIVATE_APPROVAL);
}
export function reviewRoutingEnabled({ context }) {
    return context.reviewRouting === true && context.negotiatedCaps.includes(BOT_CAP_REVIEW_ROUTING);
}
export function replyActionsEnabled(session) {
    return privateRecordsEnabled(session) && session.context.replyActions === true
        && session.context.negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS);
}
function recipientKey(s) {
    return nodeSha256Hex(Buffer.from(JSON.stringify([s.nodeId, s.botId, s.accountId, s.registrationId, s.deviceId,
        s.loginSessionId, s.deviceKeyFingerprint, s.bindingId, s.leaseId, s.authEpoch])));
}
/** A connection authorizes reads and decisions. Detached notifications have no lease and never authorize execution. */
export class PrivateService {
    options;
    hooks;
    #stopping = new AbortController();
    #reports = new Set();
    #retryAfter = new Map();
    #deliveries = new WeakMap();
    #displays = new WeakMap();
    #now;
    #nextCheck = 0;
    constructor(options, hooks) {
        this.options = options;
        this.hooks = hooks;
        this.#now = options.now ?? Date.now;
    }
    visible(session, threadId, turnId, confirmId) {
        try {
            const { ledger, privateGitlab, appConnections, admission, connectorAccess } = this.options;
            const owner = ledger.privateRecords.visibility(turnId, confirmId);
            if (!owner || owner.nodeId !== session.nodeId || owner.threadId !== threadId || owner.grantEpoch !== session.authEpoch.botGrant
                || !this.hooks.visible(session, owner, turnId))
                return false;
            if (!confirmId)
                return true;
            if (!privateApprovalEnabled(session))
                return false;
            const name = owner.toolName;
            if (!name || isDshWriteTool(name))
                return false;
            if (isCet079ConnectorWriteTool(name)) {
                if (!session.scope.permissions.connectors || !admission.checkAccountBotAccess(session.botId, session.accountId, "connectors").allowed) {
                    return false;
                }
                return canSeeConnectorWriteCard(connectorAccess, session, owner.connectorBinding);
            }
            if (name === "bot_gitlab_write" || name === "bot_obsidian_write") {
                const actor = appConnectorAccessForSession(admission, session);
                if (owner.encrypted)
                    return privateGitlab?.canSee(actor, owner.encrypted, { threadId, confirmId }) === true;
                if (owner.instanceId || owner.connectorRevision !== undefined) {
                    const current = appConnections?.listGitlabForTools(actor);
                    return !!current && current.revision === owner.connectorRevision && current.instances.some(item => item.instanceId === owner.instanceId);
                }
                return appConnections?.status(actor, name === "bot_gitlab_write" ? "gitlab" : "obsidian")?.status === "connected";
            }
            if (name.startsWith("bot_computer_"))
                return !!session.context.computer && ledger.getBotComputerSettings(session.botId, session.accountId).enabled
                    && admission.checkAccountBotAccess(session.botId, session.accountId, "computer").allowed;
            if (name.startsWith("bot_schedule_"))
                return session.scope.permissions.schedules
                    && admission.checkAccountBotAccess(session.botId, session.accountId, "schedules").allowed;
            if (name.startsWith("bot_browser_"))
                return session.scope.permissions.browser
                    && admission.checkAccountBotAccess(session.botId, session.accountId, "browser").allowed;
            if (name === "bot_web_search" || name === "bot_read_public_url")
                return session.scope.permissions.search
                    && admission.checkAccountBotAccess(session.botId, session.accountId, "search").allowed;
            if (name.startsWith("bot_memory_") || name.startsWith("bot_history_") || name.startsWith("bot_knowledge_")
                || name.startsWith("bot_skill_") || name.startsWith("bot_reply_")) {
                return true;
            }
            // Fail closed for any unrecognized approval tool (never fall through to allow).
            return false;
        }
        catch {
            return false;
        }
    }
    /** Only previously approved operations. Do not open a card, reconcile a write or sweep on a query. */
    workSource(session) {
        const { ledger, admission } = this.options;
        const { botId, accountId, nodeId, scope } = session;
        const hostId = 'bot-local', grantEpoch = session.authEpoch.botGrant;
        return { id: 'receipts', projection: 'current', botId, accountId, nodeId, hostId,
            page: ({ access, across, now, allows, need }, cursor) => {
                const { threadId } = scope;
                if (!privateApprovalEnabled(session) || !admission.privateChatEnabled(accountId, BOT_CAP_PRIVATE_APPROVAL)
                    || !admission.checkRuntimeAccess(session).allowed || access.loginSessionId !== session.loginSessionId
                    || access.threadId !== threadId || threadId !== session.context.threadsSummary?.activeThreadId
                    || access.spaceId !== null || !ledger.spaceScopeReady || !allows(hostId, grantEpoch)
                    || ledger.spaces.threadScope(botId, accountId, threadId) || ledger.coord.erasing(botId, accountId, threadId)) {
                    throw new BotError('permission/denied');
                }
                if (across || need === 'artifact' || need === 'content')
                    return { rows: [], partial: across };
                const rows = [];
                const offset = Number(cursor ?? 0);
                const page = ledger.privateRecords.workReceipts(scope, offset);
                let partial = false;
                for (const { card, operation, createdAt, toolName, succeededAt } of page) {
                    if (!isCet079ConnectorWriteTool(toolName) || card.mode !== 'live')
                        continue;
                    if (!this.visible(session, threadId, card.turnId, card.confirmId)) {
                        partial = true;
                        continue;
                    }
                    const source = card.source;
                    const step = operation.steps.find(s => s.toolCallId === card.toolCallId);
                    const confirmation = ledger.getConfirmation(card.confirmId);
                    if (!confirmation || confirmation.nodeId !== nodeId || confirmation.accountId !== accountId || confirmation.botId !== botId
                        || confirmation.status !== 'approved' || confirmation.toolName !== toolName || confirmation.toolCallId !== card.toolCallId
                        || confirmation.turnId !== card.turnId || confirmation.argsDigest !== card.argsDigest
                        || !step || card.decision !== 'approved' || card.grantScope !== 'once' || source.threadId !== threadId
                        || operation.source.requestId !== source.requestId || operation.source.turnId !== source.turnId
                        || card.updatedAt < createdAt || createdAt < operation.at || card.updatedAt > now
                        || !parseBotPrivateResult('bot/private/card', { schemaVersion: 1, card, complete: false, details: [] })) {
                        partial = true;
                        continue;
                    }
                    const binding = { accountId, botId, nodeId, threadId, spaceId: null, authority: 'private', hostId, grantEpoch,
                        originalId: card.confirmId, requirement: source.sourceRevision, requestId: source.requestId,
                        sessionId: threadId, dispatchId: operation.operationId, attemptId: card.toolCallId, runId: card.turnId };
                    const stamp = { binding, at: card.updatedAt, observedAt: card.updatedAt };
                    const verified = card.execution === 'succeeded' && step.state === 'succeeded' && !card.reasonCode;
                    const events = [];
                    if (verified) {
                        events.push({ ...stamp, kind: 'operation', id: card.confirmId,
                            ...(succeededAt === card.updatedAt && { finishedAt: succeededAt }) });
                    }
                    else if (card.execution === 'failed' || card.execution === 'running') {
                        events.push({ ...stamp, kind: 'run', state: card.execution, id: card.toolCallId });
                    }
                    else if (card.execution === 'unknown')
                        events.push({ ...stamp, kind: 'receipt', state: 'unknown', id: card.confirmId });
                    rows.push({ binding, title: step.label, assignedAt: operation.at, activity: [operation.at, createdAt, card.updatedAt],
                        sequence: card.revision, observedAt: card.updatedAt, canonical: true, completionScope: 'operation', events,
                        pending: false, freshness: 'current' });
                }
                return { rows, partial, ...(page.length === 100 && { nextCursor: String(offset + page.length) }) };
            } };
    }
    invalidate(owner, taskOnly = false, withdrawn) {
        for (const peer of this.hooks.peers) {
            const display = this.#displays.get(peer);
            const s = peer.session;
            if (!display || !s || s.accountId !== owner.accountId || (owner.botId && s.botId !== owner.botId)
                || (owner.threadId && display.threadId !== owner.threadId) || (taskOnly && !display.task))
                continue;
            if (withdrawn && withdrawn.get(peer.id) !== display.revision)
                continue;
            this.#displays.delete(peer);
            if (!withdrawn)
                this.options.ledger.replyActions.withdraw(peer.id, display.revision);
            if (!peer.closed && replyActionsEnabled(s) && this.options.admission.checkRuntimeAccess(s).allowed) {
                // Only withdraw a set delivered to this socket. Never forward another device's action ID.
                this.hooks.send(peer, { t: "bot/private/changed", schemaVersion: 1, threadId: display.threadId,
                    kind: "action", id: "retire", revision: display.revision });
            }
        }
    }
    async rpc(peer, session, method, raw, retry, startRead) {
        const { admission, ledger, engine } = this.options;
        if (!privateRecordsEnabled(session))
            throw new BotError("capability/unavailable");
        const args = parseBotPrivateRpcArgs(method, raw);
        if (!args)
            throw new BotError("protocol/args-invalid");
        const action = "displayGeneration" in args || "actionId" in args || ("namespace" in args && args.namespace === "action");
        if (action ? !replyActionsEnabled(session) : method !== "bot/private/records" && method !== "bot/private/retryRead"
            && !privateApprovalEnabled(session))
            throw new BotError("capability/unavailable");
        const scope = { ...session.scope, threadId: args.threadId };
        const visible = (turnId, confirmId) => this.visible(session, scope.threadId, turnId, confirmId);
        const assertSubjectAccess = (require) => {
            if (peer.closed || peer.session !== session || this.#stopping.signal.aborted)
                throw new BotError("permission/denied");
            const access = admission.checkRuntimeAccess(session);
            if (!access.allowed)
                throw new BotError(access.code);
            const perm = require === true ? "search" : require;
            if (perm && (!scope.permissions[perm] || !admission.checkAccountBotAccess(scope.botId, scope.accountId, perm).allowed)) {
                throw new BotError("permission/denied");
            }
            return access.policy.policyRevision;
        };
        const assertAccess = (require) => {
            const revision = assertSubjectAccess(require);
            if ("confirmId" in args) {
                const card = ledger.privateRecords.card(scope, args.confirmId);
                if (!card || !visible(card.turnId, args.confirmId) || (args.spaceId !== undefined && args.spaceId !== card.source.spaceId)
                    || (args.contextId !== undefined && args.contextId !== card.source.contextId))
                    throw new BotError("confirm/not-found");
            }
            return revision;
        };
        const revision = assertAccess();
        const revisions = session.context.privateRevise === true && session.context.negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE) && !!engine.revisePrivate;
        const review = privateApprovalEnabled(session) && session.context.autoReview && session.context.computer
            && session.context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW) && session.context.negotiatedCaps.includes(BOT_CAP_COMPUTER);
        let result;
        if ("action" in args) {
            if (!review || !engine.browserTrust || session.context.autoReview !== admission.autoReviewStage(session.accountId)) {
                throw new BotError("capability/unavailable");
            }
            assertAccess("computer");
            if (args.spaceId || args.contextId || !visible(args.turnId) || ledger.spaces.threadScope(scope.botId, scope.accountId, scope.threadId)
                || !ledger.getBotComputerSettings(scope.botId, scope.accountId).enabled)
                throw new BotError("permission/denied");
            result = engine.browserTrust(scope, args);
            if (args.action !== "get")
                this.tick();
        }
        else if (action) {
            const response = await actionRpc(this.options, session, args, {
                scope, assertAccess, actor: appConnectorAccessForSession(admission, session),
                signal: AbortSignal.any([peer.closedSignal.signal, this.#stopping.signal]),
                approval: privateApprovalEnabled(session), connectionId: peer.id, subject: recipientKey(session),
                coord: this.hooks.coord?.(), dispatchConfig: this.hooks.dispatchConfig?.(), visible, startRead, now: this.#now, consumed: () => this.invalidate(scope),
                withdrawn: revisions => this.invalidate(scope, false, revisions),
            });
            assertAccess();
            result = response;
            if ("items" in response && "displayGeneration" in args && ledger.replyActions.currentDisplay(peer.id, args.displayGeneration)) {
                if (response.items.length)
                    this.#displays.set(peer, { threadId: scope.threadId, revision: response.setRevision, policy: revision,
                        task: response.items.some(item => item.kind === "locateTask" || item.kind === "refreshTask") });
                else
                    this.#displays.delete(peer);
            }
            this.tick();
        }
        else if ("filter" in args) {
            if (args.filter === "pending" && !privateApprovalEnabled(session))
                throw new BotError("capability/unavailable");
            const canSearch = scope.permissions.search && admission.checkAccountBotAccess(scope.botId, scope.accountId, "search").allowed;
            result = ledger.privateRecords.records({ ...scope, permissions: { ...scope.permissions, search: canSearch } }, args, visible, `${peer.id}:${revision}`, this.#now(), privateApprovalEnabled(session));
        }
        else if ("namespace" in args) {
            if (args.namespace !== "decide")
                throw new BotError("protocol/args-invalid");
            result = ledger.privateRecords.lookup(scope, args, visible);
        }
        else if ("requestId" in args) {
            assertAccess("search");
            if (args.spaceId || args.contextId || ledger.spaces.threadScope(scope.botId, scope.accountId, scope.threadId))
                throw new BotError("private/stale");
            result = { schemaVersion: 1, requestId: args.requestId, turnId: await retry(args) };
        }
        else {
            const ctx = { scope, assertAccess, assertSubjectAccess, revisions, actor: appConnectorAccessForSession(admission, session),
                signal: AbortSignal.any([peer.closedSignal.signal, this.#stopping.signal]) };
            if ("changes" in args || "prompt" in args) {
                if (!revisions || !admission.privateChatEnabled(session.accountId, BOT_CAP_PRIVATE_APPROVAL))
                    throw new BotError("capability/unavailable");
                assertAccess("connectors");
                result = await engine.revisePrivate(ctx, args);
            }
            else
                result = "decision" in args ? await engine.decidePrivate?.(ctx, args) : await engine.privateDetails?.(ctx, args);
            assertAccess();
            this.tick();
        }
        const checked = parseBotPrivateResult(method, result);
        if (!checked)
            throw new BotError("internal/error");
        // Older clients reject unknown fields on otherwise valid private cards.
        if ("editable" in checked && !revisions)
            delete checked.editable;
        if (!review || !reviewRoutingEnabled(session)) {
            const cards = "cards" in checked ? checked.cards : "card" in checked ? [checked.card] : [];
            for (const card of cards) {
                if (!review || card.review?.route === "node")
                    delete card.review;
                else if (card.review?.route) {
                    const { route, ...legacy } = card.review;
                    card.review = legacy;
                }
            }
        }
        return checked;
    }
    /** Recheck the stored connector and grant without the originating phone. No network or write tool here. */
    canNotify({ turnId, confirmId }) {
        const { admission, ledger, privateGitlab, privateChat } = this.options;
        if (!admission.loadFreshPolicy().ok)
            return;
        const v = ledger.privateRecords.visibility(turnId, confirmId);
        if (!v?.encrypted || !privateGitlab || v.space || v.nodeId !== admission.nodeId || !privateChatAccountEnabled(privateChat, v.accountId))
            return false;
        const { accountId, botId, nodeId } = v;
        if (ledger.spaces.threadScope(botId, accountId, v.threadId))
            return false;
        const auth = admission.checkAccountBotAccess(botId, accountId, "connectors");
        if (!auth.allowed)
            return false;
        const grant = auth.policy.grants.find(g => g.accountId === accountId && g.botId === botId);
        if (grant?.grantEpoch !== v.grantEpoch)
            return false;
        const epochs = new Set(auth.policy.subjectEpochs.filter(s => s.accountId === accountId
            && s.accountStatus === "active").map(s => s.authEpoch.account));
        if (epochs.size !== 1)
            return;
        if (!privateGitlab.canSee({ nodeId, botId, accountId, negotiated: ["gitlab"], permissions: () => auth.accountPolicy.permissions,
            authEpoch: { account: [...epochs][0], botGrant: v.grantEpoch, node: auth.policy.nodeEpoch },
        }, v.encrypted, { threadId: v.threadId, confirmId }))
            return false;
        // Only confirmed loss revokes a card. Defer delivery until the erase commits or rolls back.
        return ledger.coord.erasing(botId, accountId, v.threadId) ? undefined : true;
    }
    // Only a delivered request can justify a content-free withdrawal after the owner was erased.
    mayWithdraw(s, row, delivery) {
        if (delivery.session.deref() !== s || delivery.key !== recipientKey(s) || !privateApprovalEnabled(s)
            || delivery.expiresAt <= this.#now())
            return false;
        const { admission, privateGitlab, privateChat, ledger } = this.options;
        const { accountId, botId, threadId, turnId } = row;
        if (!privateChatAccountEnabled(privateChat, accountId) || !s.scope.permissions.connectors || s.nodeId !== admission.nodeId
            || ledger.spaces.threadScope(botId, accountId, threadId))
            return false;
        const auth = admission.checkAccountBotAccess(botId, accountId, "connectors");
        const grantEpoch = s.authEpoch.botGrant;
        return auth.allowed && auth.policy.grants.some(g => g.botId === botId && g.accountId === accountId && g.grantEpoch === grantEpoch)
            && this.hooks.visible(s, { accountId, botId, threadId, nodeId: s.nodeId, grantEpoch }, turnId)
            && privateGitlab?.canSeeInstance(appConnectorAccessForSession(admission, s), delivery.instanceId, delivery.revision) === true;
    }
    broadcast(row, pushEventId) {
        const { admission, ledger } = this.options;
        const { accountId, botId, threadId, confirmId, operationId, revision, turnId } = row;
        const frame = { t: "bot/private/changed", schemaVersion: 1, threadId, kind: confirmId ? "card" : "operation",
            id: confirmId ?? operationId, revision, ...(pushEventId ? { pushEventId } : {}),
            ...(row.kind === "request" ? { expiresAt: row.expiresAt } : {}) };
        if (!isBotPrivateChanged(frame))
            return;
        const owner = pushEventId ? ledger.privateRecords.visibility(turnId, confirmId) : undefined;
        for (const peer of this.hooks.peers) {
            const s = peer.session;
            const entries = this.#deliveries.get(peer);
            const delivery = row.kind === "closed" && pushEventId ? entries?.get(pushEventId) : undefined;
            if (delivery && pushEventId)
                entries?.delete(pushEventId);
            if (peer.closed || !s || s.botId !== botId || s.accountId !== accountId || !privateRecordsEnabled(s)
                || !admission.checkRuntimeAccess(s).allowed)
                continue;
            if (row.kind === "closed" && !owner) {
                if (!delivery || !this.mayWithdraw(s, row, delivery))
                    continue;
            }
            else if (!this.visible(s, threadId, turnId, confirmId))
                continue;
            if (this.hooks.send(peer, frame) === false)
                continue;
            if (row.kind === "request" && pushEventId && row.expiresAt && owner?.instanceId && owner.connectorRevision !== undefined) {
                const sent = entries ?? new Map();
                sent.set(pushEventId, { expiresAt: row.expiresAt, instanceId: owner.instanceId, revision: owner.connectorRevision,
                    session: new WeakRef(s), key: recipientKey(s) });
                if (sent.size > 2048)
                    sent.delete(sent.keys().next().value);
                this.#deliveries.set(peer, sent);
            }
        }
    }
    get hasActiveWork() { return this.#reports.size > 0; }
    tick() {
        const { ledger: { privateRecords: db }, admission, coordPublisher } = this.options;
        if (!db || this.#stopping.signal.aborted || this.options.canStartWork?.() === false)
            return;
        const now = this.#now();
        if (now >= this.#nextCheck) {
            this.#nextCheck = now + 1000;
            if (this.options.privateChat?.replyActions)
                this.options.ledger.replyActions.sweep(now);
            for (const peer of this.hooks.peers) {
                const display = this.#displays.get(peer);
                if (display && peer.session) {
                    const access = admission.checkRuntimeAccess(peer.session);
                    if (!access.allowed) {
                        this.options.ledger.replyActions.withdraw(peer.id, display.revision);
                        this.#displays.delete(peer);
                    }
                    else if (access.policy.policyRevision !== display.policy)
                        this.invalidate({ ...peer.session, threadId: display.threadId });
                }
                const sent = this.#deliveries.get(peer);
                if (!sent)
                    continue;
                const s = peer.session;
                if (peer.closed || !s || !privateApprovalEnabled(s) || !admission.checkRuntimeAccess(s).allowed) {
                    this.#deliveries.delete(peer);
                    continue;
                }
                const current = recipientKey(s);
                for (const [key, delivery] of sent) {
                    if (delivery.expiresAt <= now || delivery.session.deref() !== s || delivery.key !== current)
                        sent.delete(key);
                }
                if (!sent.size)
                    this.#deliveries.delete(peer);
            }
            db.sweep(now);
            for (const row of db.pendingDetached())
                if (this.canNotify(row) === false)
                    db.revoke(row.confirmId, now);
        }
        const publisher = coordPublisher?.();
        const skip = [];
        for (const [id, until] of this.#retryAfter) {
            if (!db.hasNotice(id))
                this.#retryAfter.delete(id);
            else if (until > now)
                skip.push(id);
        }
        for (const row of db.outbox(skip)) {
            const { id, kind, botId, accountId, threadId, confirmId, at } = row;
            if (kind === "card" || kind === "operation") {
                this.broadcast(row, undefined);
                db.ack(id);
                continue;
            }
            if (!confirmId)
                continue;
            const expiresAt = Math.min(at + BOT_PUSH_EVENT_LIFETIME_MS, kind === "request" ? row.expiresAt ?? at : Infinity);
            if (expiresAt <= now) {
                db.ack(id);
                continue;
            }
            if (kind === "request" && !this.canNotify({ turnId: row.turnId, confirmId }))
                continue;
            const eventId = makeBotPushEventId(admission.nodeId, botId, "bot/confirm-request", threadId, `${botId}:${accountId}:${confirmId}`, nodeSha256Hex);
            if (!this.#retryAfter.has(id))
                this.broadcast(row, eventId);
            // The phone can already refresh. A disabled or unavailable Gateway must not consume its pending delivery.
            if (!publisher || this.#reports.size >= 8) {
                this.#retryAfter.set(id, publisher ? now + 500 : expiresAt);
                continue;
            }
            this.#retryAfter.set(id, Infinity);
            const signal = this.#stopping.signal;
            const report = (kind === "request"
                ? publisher.publishPrivateApprovalOnce({ botId, accountId, threadId, confirmId, occurredAt: at, expiresAt }, signal)
                : publisher.revokeTaskOnce({ eventId, expiresAt }, signal))
                .then(() => { db.ack(id); this.#retryAfter.delete(id); })
                .catch(() => { this.#retryAfter.set(id, this.#now() + 5000); })
                .finally(() => this.#reports.delete(report));
            this.#reports.add(report);
        }
    }
    async close() {
        this.#stopping.abort();
        for (const peer of this.hooks.peers)
            this.#deliveries.delete(peer);
        await Promise.allSettled(this.#reports);
    }
}
