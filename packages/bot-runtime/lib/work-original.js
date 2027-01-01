import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { BOT_CAP_COORD_PLAN, BOT_CAP_WORK_ENTRY, BotError, parseBotWorkViewFrame } from '@dsh-mobile/protocol';
import { digestApproval } from "./pending-action.js";
import { inspectOriginalFiles } from "./work-original-files.js";
const denied = () => new BotError('permission/denied');
const changed = () => new BotError('dsh/target-changed');
const planVersion = (p) => digestApproval([p.goalId, p.revision, p.items.map(({ updatedAt: _, ...item }) => item)]);
const unaccepted = (item) => item.delivery === 'prepared' && item.execution === 'unknown'
    && item.pending === 'none' && item.freshness === 'current' && item.ready && !item.reason;
/** Private to a single authenticated work connection. No business operation is exposed on the read tool. */
export class OriginalWork {
    actor;
    ledger;
    coord;
    config;
    dsh;
    now;
    send;
    proposal;
    plan;
    display;
    constructor(actor, ledger, coord, config, dsh, now, send) {
        this.actor = actor;
        this.ledger = ledger;
        this.coord = coord;
        this.config = config;
        this.dsh = dsh;
        this.now = now;
        this.send = send;
    }
    get enabled() {
        return this.actor.context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY) && this.actor.workOffer?.includes(BOT_CAP_WORK_ENTRY);
    }
    previews() {
        const { accountId, botId, nodeId, scope: { threadId } } = this.actor;
        return { id: 'preview', projection: 'current', accountId, botId, nodeId,
            page: ({ need, allows, across }) => {
                if (need !== 'pending' || !this.enabled || !this.config)
                    return { rows: [] };
                const rows = this.config.originalPreviews(this.actor).flatMap(({ preview: p, grantEpoch, createdAt, updatedAt }) => {
                    const origin = this.ledger.dispatchConfig.getOrigin(this.actor, p.originRef);
                    if (!origin || !allows(p.target.hostId, grantEpoch) || !p.ready || p.expiresAt <= this.now())
                        return [];
                    const binding = { accountId, botId, nodeId, threadId, spaceId: null, authority: 'preview', originalId: p.previewId,
                        hostId: p.target.hostId, grantEpoch, requestId: p.source.requestId, attemptId: p.confirmId };
                    return [{ binding, title: '派发配置预览', assignedAt: createdAt, observedAt: updatedAt, sequence: p.revision,
                            activity: [updatedAt], canonical: true, pending: true, audience: 'device', freshness: 'current',
                            events: [{ binding, id: p.confirmId, at: updatedAt, observedAt: updatedAt, kind: 'approval',
                                    owner: accountId, revision: p.revision, expiresAt: p.expiresAt, cardId: p.previewId, label: '派发配置', open: true,
                                    entry: { kind: 'preview', threadId, previewId: p.previewId, revision: p.revision,
                                        originRef: p.originRef, originRevision: origin.revision } }] }];
                });
                return { rows, partial: across };
            } };
    }
    rememberPlan(plan) {
        if (!this.enabled)
            return;
        const version = planVersion(plan);
        if (this.plan?.version !== version || this.plan.expires <= this.now()) {
            this.plan = { goalId: plan.goalId, version, expires: this.now() + 300_000 };
        }
    }
    currentPlan(saved) {
        const { context, scope: { threadId } } = this.actor;
        if (!saved || this.plan !== saved || this.now() >= saved.expires || !context.coordPlan
            || !context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN) || !this.actor.workOffer?.includes(BOT_CAP_COORD_PLAN))
            throw changed();
        const current = this.ledger.coord.plan(this.coord.view(this.actor, threadId), saved.goalId, this.now());
        if (planVersion(current) !== saved.version || current.items.some(item => !this.ledger.coord.planMeta(item.itemId)))
            throw changed();
        return current;
    }
    clear() {
        const previous = this.display;
        this.display = undefined;
        if (previous)
            this.send({ t: 'bot/work/view', phase: 'clear', schemaVersion: 1, seq: 2,
                threadId: this.actor.scope.threadId, requestId: previous.requestId });
    }
    refresh() {
        try {
            if (this.display && !this.display.valid())
                this.clear();
        }
        catch {
            this.clear();
        }
    }
    entry(viewRef, entryRef, signal) {
        this.refresh();
        const shown = this.display;
        if (shown?.viewRef === viewRef && shown.link?.entryRef === entryRef) {
            const { entry, verify } = shown.link;
            return verify ? verify(signal).then(() => {
                if (signal.aborted || shown !== this.display || !shown.valid())
                    throw changed();
                return entry;
            }) : entry;
        }
    }
    show(display, labels) {
        const { requestId, viewRef, link } = display;
        const frame = parseBotWorkViewFrame({ t: 'bot/work/view', schemaVersion: 1, threadId: this.actor.scope.threadId,
            requestId, viewRef, seq: 1, phase: 'final', outcome: 'found', coverage: 'partial',
            items: labels.map(label => ({ label, ref: randomUUID(), observedAt: this.now(), evidence: [randomUUID()],
                ...(link ? { entryRef: link.entryRef } : { artifact: 'declared' }) })) });
        if (!frame || !display.valid())
            throw changed();
        this.clear();
        if (!this.send(frame))
            throw denied();
        this.display = display;
    }
    forTurn(turnId, requestId, context, signal, check) {
        if (!context || !this.enabled)
            return;
        const { actor, config, dsh } = this;
        const { nodeId, botId, accountId, scope: { threadId } } = actor;
        const previous = this.proposal;
        this.proposal = undefined;
        const base = config?.originalWork(actor, { signal, check, proposals: previous ? [previous] : [] });
        const read = async (session, stop, request, id) => {
            const source = config?.originalDispatch(session, id);
            if (!source || session.scope.threadId !== threadId)
                throw changed();
            const proof = await inspectOriginalFiles(source, request, args => dsh.originalFiles(session, source.target.hostId, args, stop));
            if (!proof || !isDeepStrictEqual(config?.originalDispatch(session, id), source))
                throw changed();
            return { ...proof, dispatchId: source.dispatchId };
        };
        return {
            inspect: () => undefined, open: () => { throw denied(); }, present: () => { throw denied(); },
            running: async (label) => {
                check();
                const source = config?.workSource(actor), original = source?.running(label);
                if (!original?.boundSessionId || !source)
                    return;
                const { dispatchId, attemptId, sendRequestId, boundSessionId: sessionId, target: { hostId } } = original;
                const expires = this.now() + 60_000;
                const valid = () => this.now() < expires && isDeepStrictEqual(source.running(label), original);
                const verify = async (stop) => {
                    if (!valid())
                        throw changed();
                    const status = await dsh.configInspect(actor, hostId, 'ordinary', { schemaVersion: 1, dispatchId, attemptId, sendRequestId, sessionId }, stop);
                    if (!status || status.sessionId !== sessionId || status.runId !== original.runId || status.delivery !== 'accepted'
                        || status.executionEnded !== false || !status.sessionBusy || status.revision < original.inspectRevision
                        || status.observedAt < original.inspectObservedAt || status.observedAt > this.now() || this.now() - status.observedAt > 60_000
                        || !valid())
                        throw changed();
                };
                await verify(signal);
                check();
                this.show({ requestId, viewRef: randomUUID(), valid, link: { entryRef: `we_${randomUUID()}`, verify,
                        entry: { kind: 'session', hostId, sessionId } } }, [`无法只停止本次运行，请在工作台核对${label}`]);
            },
            suggest: label => {
                const snapshot = base?.inspect({ action: 'redo', limits: [], label });
                const target = snapshot?.target;
                if (!snapshot?.allowed.includes('redo') || !target?.terminal || !label || target.label !== label)
                    return;
                this.proposal = { nodeId, botId, accountId, threadId, turnId, action: 'redo', targetId: target.id,
                    revision: target.revision, config: target.config, sessionId: target.sessionId, limits: [],
                    grant: snapshot.grant, expiresAt: this.now() + 300_000 };
                return `用原配置重做${label}吗？`;
            },
            listFiles: async () => {
                check();
                const { dispatchId, fileDigest, names } = await read(actor, signal, { action: 'list' });
                check();
                const expires = this.now() + 300_000;
                this.show({ requestId, viewRef: randomUUID(), files: { dispatchId, fileDigest },
                    valid: () => this.now() < expires && !!config?.originalDispatch(actor, dispatchId) }, names);
                return true;
            },
            prepare: async (request) => {
                check();
                if (request.action === 'plan') {
                    const saved = this.plan;
                    if (!saved || context.viewRef !== saved.goalId || request.ordinal !== context.ordinal || !request.ordinal)
                        return;
                    const current = this.currentPlan(saved), item = current.items[request.ordinal - 1];
                    if (!item || !unaccepted(item))
                        return;
                    const plan = current.items.map(i => ({ id: i.itemId, revision: i.revision, accepted: !unaccepted(i) }));
                    return { inspect: () => ({ nodeId, botId, accountId, threadId, allowed: ['plan'], grant: saved.version, plan, displayedPlan: plan }),
                        open: (kind, ref) => {
                            check();
                            if (kind !== 'plan' || ref.id !== item.itemId || ref.revision !== item.revision)
                                throw changed();
                            this.show({ requestId, viewRef: randomUUID(), valid: () => !!this.currentPlan(saved),
                                link: { entryRef: `we_${randomUUID()}`, entry: { kind, threadId, goalId: current.goalId, itemId: item.itemId, revision: item.revision } } }, [`计划第${request.ordinal}项 · ${item.label}`]);
                        }, present: () => { throw denied(); } };
                }
                if (!config || !base)
                    return;
                if (!['copy', 'test', 'deduplicate', 'repair'].includes(request.action))
                    return base;
                const shown = this.display;
                if (!shown?.files || context.ordinal || shown.viewRef !== context.viewRef || !shown.valid())
                    return;
                const proof = await read(actor, signal, request, shown.files.dispatchId);
                check();
                if (shown !== this.display || !shown.valid() || proof.fileDigest !== shown.files.fileDigest)
                    throw changed();
                return config.originalWork(actor, { signal, check, files: { ...proof, recheck: async (session, stop) => {
                            const verified = await read(session, stop, request, proof.dispatchId);
                            if (verified.digest !== proof.digest)
                                throw changed();
                        } } });
            },
        };
    }
}
