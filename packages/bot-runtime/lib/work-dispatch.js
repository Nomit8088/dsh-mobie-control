import { isDeepStrictEqual } from 'node:util';
import { BOT_CAP_DISPATCH_CONFIG, BotError, checkBotWorkAccess, isBotWorkThread, isOwnedBotThreadId, parseDshConfigInspectArgs, parseDshConfigInspectReply, platformCanonicalJson, sameDispatchModelChoice } from '@dsh-mobile/protocol';
import { nodeSha256Hex } from "./admission.js";
import { currentDispatchFiles, dispatchOwnerKey, dispatchTopicKey } from "./dispatch-config-ledger.js";
import { natural } from "./work-evidence.js";
const sha = (value) => nodeSha256Hex(Buffer.from(value));
const denied = () => new BotError('permission/denied');
const stale = () => new BotError('private/stale');
const valid = (value) => !!value?.trim() && value.length <= 256 && !/[\p{Cc}\p{Cs}]/u.test(value);
export const dispatchEvidenceRef = (attempt, run, header) => `ev_${sha(`${attempt}:${run}:${header}`).slice(0, 16)}`;
export const dispatchWorkLabel = (instruction) => instruction.normalize('NFKC').replace(/[ \t]/gu, '')
    .replace(/^(?:请)?(?:帮我)?(?:制作|生成|做|准备|重打|打包)(?:一份|一个)?/u, '').replace(/[。!.…]+$/u, '');
function matched(intent, actual) {
    return actual.length > 0 && actual.every((call, index) => natural(call.headerSeq) && natural(call.eventSeq)
        && call.eventSeq > call.headerSeq && (!index || call.eventSeq > actual[index - 1].eventSeq)
        && natural(call.step) && call.step > 0 && natural(call.attempt) && call.attempt > 0
        && (call.eventKind === 'assistant/attempt' || call.eventKind === 'assistant/message')
        && sameDispatchModelChoice(call.choice, intent.requested));
}
function facts(binding, at, state, evidence, files) {
    const base = { binding, at, observedAt: at };
    const events = [{ ...base, id: `run_${at}`, kind: 'run', state }];
    if (evidence)
        events.push({ ...base, id: evidence, kind: 'result', success: true });
    // Bridge reports presented coordinates, not an immutable file version or permission to open it.
    if (binding.runId && files?.length && files.every(f => natural(f.seq) && natural(f.index) && valid(f.name)
        && !/[\\/]/u.test(f.name)) && new Set(files.map(f => `${f.seq}:${f.index}`)).size === files.length) {
        events.push({ ...base, kind: 'manifest', id: `files_${at}_${sha(platformCanonicalJson(files.map(f => [f.seq, f.index, f.name])))}`,
            names: files.map(f => f.name) });
    }
    return events;
}
function recorded(intent, binding, at) {
    if (intent.delivery !== 'accepted')
        return [];
    const { runId, result, actual } = intent;
    if (!runId || !intent.verifiedAt || intent.verifiedAt !== intent.inspectObservedAt || !intent.inspectRevision) {
        return facts(binding, at, 'accepted');
    }
    const evidence = result === 'succeeded' && intent.verification === 'matched' && !intent.actualTruncated && matched(intent, actual)
        && intent.evidenceRef === dispatchEvidenceRef(intent.attemptId, runId, actual[0].headerSeq) ? intent.evidenceRef : undefined;
    const state = result === 'succeeded' || result === 'turn_end' ? 'ended'
        : result === 'failed' || result === 'cancelled' || result === 'interrupted' ? result
            : result === 'running' && actual.length ? 'running' : 'accepted';
    return facts(binding, at, state, evidence, currentDispatchFiles(intent));
}
/** Only read the original ledger and dispatch/inspect. The private RPC also settles, subscribes and notifies. */
export function dispatchWorkSource(session, deps, now, closed, access, allowed) {
    const { botId, nodeId, accountId, context, scope: { threadId } } = session;
    const { ledger, dsh } = deps;
    const owner = dispatchOwnerKey(session), topic = dispatchTopicKey({ threadId });
    const check = () => {
        const policy = access(), time = now();
        if (closed.aborted || !ledger.spaceScopeReady || deps.accountDispatchConfigEnabled?.(accountId) === false
            || !context.workLookup || context.threadsSummary?.activeThreadId !== threadId || !isBotWorkThread(threadId)
            || !isOwnedBotThreadId(threadId, botId, accountId) || context.managedSkillSpaceId
            || context.botId !== botId || context.accountId !== accountId || context.nodeId !== nodeId
            || !isDeepStrictEqual(context.authEpoch, session.authEpoch) || context.policyRevision !== policy.policyRevision
            || time >= Math.min(policy.expiresAt, context.policyExpiresAt, session.leaseExpiresAt, session.loginAbsoluteExpiresAt)
            || ledger.isLoginSessionRevoked(session.loginSessionId, time) || !ledger.threads.getThread(botId, accountId, threadId)
            || ledger.spaces.threadScope(botId, accountId, threadId) || ledger.coord.erasing(botId, accountId, threadId))
            throw denied();
    };
    function project({ intent, entry, origin }, time) {
        const { source, target, createdAt, boundSessionId, runId, dispatchId, attemptId, sendRequestId } = intent;
        const { preview, grantEpoch } = entry;
        if (intent.route !== 'ordinary' || target.route !== 'ordinary' || intent.planGoalId || intent.planItemId || intent.queueItemId
            || origin.kind === 'recheck' || origin.state !== 'claimed' || entry.state !== 'claimed'
            || [intent, entry, origin].some(r => r.owner !== owner || dispatchTopicKey(r.topic) !== topic)
            || dispatchTopicKey(source) !== topic || source.sourceKind !== 'user' || !valid(source.turnId) || !valid(source.sourceMessageId)
            || !natural(source.sourceRevision) || source.sourceRevision < 1 || intent.sourceRevision !== source.sourceRevision
            || !isDeepStrictEqual(source, origin.source) || !isDeepStrictEqual(source, preview.source)
            || origin.revision !== intent.originRevision + 1 || origin.originRef !== intent.originRef || preview.originRef !== intent.originRef
            || intent.previewId !== preview.previewId || origin.previewId !== preview.previewId || intent.confirmId !== preview.confirmId
            || !preview.ready || !preview.choice || !sameDispatchModelChoice(preview.choice, intent.requested)
            || !isDeepStrictEqual(target, preview.target) || (target.mode === 'continue' && target.sessionId !== boundSessionId)
            || intent.bindingDigest !== preview.bindingDigest || intent.instructionDigest !== preview.instructionDigest
            || origin.instructionDigest !== preview.instructionDigest || origin.instruction !== preview.instruction
            || sha(origin.instruction) !== intent.instructionDigest || entry.previewDigest && entry.previewDigest !== sha(JSON.stringify(preview))
            || !natural(createdAt) || createdAt !== entry.updatedAt || createdAt > time || !natural(intent.updatedAt)
            || intent.updatedAt < createdAt || intent.updatedAt > time || !natural(intent.revision)
            || !parseDshConfigInspectArgs({ schemaVersion: 1, dispatchId, attemptId, sendRequestId, ...(boundSessionId && { sessionId: boundSessionId }) })
            || runId !== undefined && (!boundSessionId || !valid(runId)) || !allowed(entry, origin))
            return;
        const human = origin.humanSource;
        if (origin.kind === 'message' && human?.origin !== 'user_message' || human && (dispatchTopicKey(human) !== topic
            || human.textDigest !== intent.instructionDigest || human.turnId !== source.turnId || human.userMessageId !== source.sourceMessageId
            || human.revision !== source.sourceRevision))
            return;
        const activity = [createdAt];
        let goalId;
        if (origin.kind === 'pending') {
            const auth = origin.pendingGrant;
            if (!auth?.workspaceId || !origin.pendingConfirmId || !origin.pendingBindingDigest)
                return;
            const originalTarget = { hostId: auth.hostId, workspaceId: auth.workspaceId, route: 'ordinary',
                ...(auth.sessionId ? { mode: 'continue', sessionId: auth.sessionId } : { mode: 'create' }) };
            if (sha(platformCanonicalJson([auth, originalTarget])) !== origin.pendingBindingDigest)
                return;
            // find uses the reservation saved before the claim. The claimed row now points at the actual send number.
            const scope = { accountId, botId, nodeId, threadId, spaceId: '' };
            const row = ledger.coord.find({ ...scope, route: 'ordinary', auth, requestId: source.requestId, sourceMessageId: source.sourceMessageId });
            if (!row || row.route !== 'ordinary' || row.configAttempt !== attemptId || row.requestId !== sendRequestId
                || row.sourceMessageId !== source.sourceMessageId || !isDeepStrictEqual(auth, row.auth))
                return;
            const view = { ...scope, visible: (item) => item.itemId === row.itemId };
            try {
                const first = ledger.coord.events(view, { threadId, goalId: row.goalId, afterSeq: 0, limit: 1 }, time);
                const event = first.events[0];
                if (first.resetRequired || !event || event.itemId !== row.itemId || event.occurredAt > createdAt)
                    return;
                activity.unshift(event.occurredAt);
                goalId = row.goalId;
            }
            catch {
                return;
            }
        }
        else if (source.requestId !== `req_${origin.originRef}` || origin.pendingConfirmId || origin.pendingGrant)
            return;
        const binding = { nodeId, accountId, botId, threadId, spaceId: null, authority: 'dispatch',
            originalId: sha(platformCanonicalJson([source.turnId, source.sourceMessageId])), requirement: source.sourceRevision,
            hostId: target.hostId, grantEpoch, sessionId: boundSessionId, requestId: sendRequestId, dispatchId, attemptId, runId };
        const observedAt = intent.verifiedAt ?? intent.updatedAt;
        if (!natural(observedAt) || observedAt < createdAt || observedAt > time)
            return;
        const current = intent.freshness === 'current' && time - observedAt <= 60_000;
        const events = current ? recorded(intent, binding, observedAt) : [];
        if (intent.delivery === 'unknown')
            events.push({ binding, kind: 'receipt', state: 'unknown', at: observedAt, observedAt, id: 'receipt' });
        const assignedAt = activity[0];
        const title = `电脑派发 · ${new Date(assignedAt).toISOString().replace('T', ' ')}`;
        const searchText = [preview.instruction, ...events.flatMap(e => e.kind === 'manifest' ? e.names : [])].join('\n');
        return { binding, title, goalId, searchText, assignedAt, activity, observedAt, sequence: intent.revision,
            events, canonical: true, freshness: current ? 'current' : 'stale' };
    }
    return { id: 'dispatch', projection: 'current', nodeId, botId, accountId, concurrency: 2,
        check,
        running(label) {
            check();
            const page = ledger.dispatchConfig.workPage(session, threadId);
            if (page.partial || page.nextCursor || !label)
                return;
            const matches = page.entries.filter(item => item.origin.instruction === label);
            const item = matches[0];
            if (matches.length !== 1 || !item || !project(item, now()) || !item.entry.previewDigest
                || item.origin.kind !== 'direct' || item.entry.policyRevision !== session.context.policyRevision)
                return;
            const { intent } = item;
            if (intent.result === 'running' && intent.delivery === 'accepted' && intent.boundSessionId && intent.runId
                && intent.inspectRevision && intent.inspectObservedAt && intent.freshness === 'current')
                return intent;
        },
        original(dispatchId, label, continuation) {
            check();
            const runningPeers = [];
            let chosen, cursor;
            do {
                // An implicit continuation must still be unique when the original card is reopened.
                const page = ledger.dispatchConfig.workPage(session, threadId, cursor, continuation ? undefined : dispatchId);
                if (page.partial)
                    return;
                for (const item of page.entries) {
                    if (!allowed(item.entry, item.origin))
                        return;
                    if (continuation?.claimId && item.intent.dispatchId === continuation.claimId)
                        continue;
                    if (!continuation && label && dispatchWorkLabel(item.origin.instruction) !== label)
                        continue;
                    const row = project(item, now());
                    const { intent, entry, origin } = item;
                    if (!row || origin.kind === 'work' || !entry.previewDigest || intent.delivery !== 'accepted' || !intent.runId
                        || !intent.boundSessionId || !intent.inspectRevision || !intent.verifiedAt || intent.inspectObservedAt !== intent.verifiedAt
                        || intent.freshness !== 'current' || !sameDispatchModelChoice(intent.applied, intent.requested)
                        || intent.catalogRevision !== entry.preview.catalog.catalogRevision || intent.configRevision !== entry.preview.catalog.configRevision)
                        return;
                    if (continuation) {
                        if (row.freshness !== 'current' || entry.policyRevision !== session.context.policyRevision)
                            return;
                        if (intent.result === 'running' && origin.kind === 'direct' && intent.verification === 'matched'
                            && !intent.actualTruncated && matched(intent, intent.actual)
                            && intent.evidenceRef === dispatchEvidenceRef(intent.attemptId, intent.runId, intent.actual[0].headerSeq)) {
                            runningPeers.push(intent);
                            continue;
                        }
                        if (intent.result !== 'succeeded' || dispatchId && intent.dispatchId !== dispatchId)
                            return;
                    }
                    if (chosen || !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(intent.result)
                        || intent.verification !== 'matched' || intent.actualTruncated || !matched(intent, intent.actual)
                        || intent.evidenceRef !== dispatchEvidenceRef(intent.attemptId, intent.runId, intent.actual[0].headerSeq))
                        return;
                    chosen = item;
                }
                cursor = page.nextCursor;
            } while (cursor);
            if (!chosen)
                return;
            const { intent } = chosen;
            if (runningPeers.some(peer => peer.target.hostId === intent.target.hostId && peer.boundSessionId === intent.boundSessionId))
                return;
            return continuation ? { ...chosen, runningPeers } : chosen;
        },
        page({ access: view, across, allows, now: time, period, need }, cursor) {
            check();
            if (!isDeepStrictEqual(view.context, context) || view.threadId !== threadId || view.spaceId !== null
                || view.loginSessionId !== session.loginSessionId || !view.offered.includes(BOT_CAP_DISPATCH_CONFIG)
                || checkBotWorkAccess(view, view, across ? 'visible' : 'current', time) !== 'ok')
                throw denied();
            const page = ledger.dispatchConfig.workPage(session, threadId, cursor);
            const rows = [];
            // Only the latest inspection survives. Neither a complete activity log nor a goal completion date is available.
            let partial = across || page.partial || page.entries.length > 0 && (need === 'pending'
                || period?.basis === 'activity' || period?.basis === 'finished');
            for (const item of page.entries) {
                if (!allows(item.intent.target.hostId, item.entry.grantEpoch)) {
                    partial = true;
                    continue;
                }
                const row = project(item, time);
                if (!row) {
                    partial = true;
                    continue;
                }
                const { intent } = item;
                if (intent.actualTruncated || intent.result === 'succeeded' && !row.events.some(e => e.kind === 'result')
                    || intent.files.length && !row.events.some(e => e.kind === 'manifest'))
                    partial = true;
                rows.push(row);
            }
            return { rows, nextCursor: page.nextCursor, partial };
        },
        needsInspection(row, need) {
            if (!dsh.supportsDispatchConfig || need === 'pending')
                return false;
            if (row.events.some(e => e.kind === 'receipt' && e.state === 'unknown'))
                return true;
            if (row.freshness !== 'current')
                return true;
            const run = row.events.find(e => e.kind === 'run');
            return !!run && (run.state === 'accepted' || run.state === 'running'
                || run.state === 'ended' && !row.events.some(e => e.kind === 'result'));
        },
        async inspect(binding, _need, signal, row) {
            const { dispatchId, attemptId, requestId: sendRequestId, sessionId, hostId } = binding;
            if (!dispatchId || !attemptId || binding.threadId !== threadId || !dsh.supportsDispatchConfig)
                throw denied();
            const stop = AbortSignal.any([signal, closed]);
            const recheck = () => {
                stop.throwIfAborted();
                check();
                const item = ledger.dispatchConfig.workPage(session, threadId, undefined, dispatchId).entries[0];
                const current = item && project(item, now());
                if (!item || !current || !isDeepStrictEqual(current.binding, binding))
                    throw denied();
                if (row && !isDeepStrictEqual(current, row))
                    throw stale();
                return item.intent;
            };
            const intent = recheck();
            if (intent.delivery !== 'accepted' && intent.delivery !== 'unknown')
                return [];
            const read = async (cursor, expectedSession = sessionId) => {
                const reply = parseDshConfigInspectReply(await dsh.configInspect(session, hostId, 'ordinary', {
                    schemaVersion: 1, dispatchId, attemptId, sendRequestId, ...(expectedSession && { sessionId: expectedSession }), ...(cursor && { cursor }),
                }, stop));
                if (!isDeepStrictEqual(recheck(), intent) || !reply || reply.delivery !== 'accepted' || !reply.sessionId
                    || expectedSession && reply.sessionId !== expectedSession
                    || binding.runId && reply.runId !== binding.runId || reply.revision < (intent.inspectRevision ?? 0)
                    || reply.boundConfigRevision && intent.boundConfigRevision && reply.boundConfigRevision !== intent.boundConfigRevision
                    || reply.observedAt < (intent.inspectObservedAt ?? intent.createdAt) || reply.observedAt > now()
                    || now() - reply.observedAt > 60_000 || reply.turnOutcome && !reply.executionEnded)
                    throw stale();
                return reply;
            };
            const first = await read();
            const observed = { ...binding, sessionId: first.sessionId, runId: first.runId };
            if (!first.runId)
                return facts(observed, first.observedAt, 'accepted');
            const actual = [...(first.actual ?? [])];
            let last = first;
            const seen = new Set();
            if (first.executionEnded && first.turnOutcome === 'completed' && first.verification === 'matched') {
                while (last.nextCursor) {
                    if (!last.actual?.length || seen.has(last.nextCursor))
                        throw stale();
                    seen.add(last.nextCursor);
                    const next = await read(last.nextCursor, first.sessionId);
                    if (next.runId !== first.runId || next.revision !== first.revision || next.observedAt < last.observedAt
                        || !next.executionEnded || next.turnOutcome !== first.turnOutcome || next.verification !== first.verification
                        || !next.actual?.length || !isDeepStrictEqual(first.files, next.files))
                        throw stale();
                    actual.push(...next.actual);
                    last = next;
                }
            }
            const evidence = first.executionEnded && first.turnOutcome === 'completed' && first.verification === 'matched'
                && (!first.actualTruncated || seen.size) && matched(intent, actual)
                ? dispatchEvidenceRef(attemptId, first.runId, actual[0].headerSeq) : undefined;
            const state = first.executionEnded ? first.turnOutcome === 'failed' || first.turnOutcome === 'cancelled'
                || first.turnOutcome === 'interrupted' ? first.turnOutcome : 'ended'
                : first.sessionBusy && first.verification === 'matched' && matched(intent, actual) ? 'running' : 'accepted';
            return facts(observed, last.observedAt, state, evidence, first.files);
        },
    };
}
