import { isDeepStrictEqual } from 'node:util';
import { isDshWorkPendingList, PUSH_EVENT_LIFETIME_MS } from '@dsh-mobile/protocol';
function sameQuestions(args, questions) {
    if (typeof args !== 'string' || !questions.length)
        return false;
    try {
        const raw = JSON.parse(args).questions;
        return isDeepStrictEqual(raw.map(({ multi_select, ...q }) => multi_select === undefined ? q : { ...q, multiSelect: multi_select }), questions);
    }
    catch {
        return false;
    }
}
/** The caller has verified exclusive ownership, the original send, live agent and environment. */
export function workPending(manager, session, events, trace, workspaceId, now) {
    if (trace.status !== 'running' || trace.sourceSeq === undefined || !trace.messageId || !trace.turnId
        || String(trace.openTurn) !== trace.turnId || session.seq !== events.length)
        return;
    const start = events.findIndex(e => e.type === 'turn/start' && e.data.turn === trace.openTurn);
    const turn = events.slice(start + 1), messages = turn.filter(e => e.type === 'user/message');
    if (start < 0 || messages.length !== 1 || messages[0].seq !== trace.sourceSeq || messages[0].data.id !== trace.messageId
        || turn.some(e => e.type === 'session/migration' || e.type === 'turn/end' || e.type === 'turn/start'))
        return;
    // No connection argument: listing must neither create an audience nor advance phone revisions.
    const { items } = manager.list(undefined, id => id === session.id);
    if (items.length > 20)
        return;
    const result = [];
    const calls = new Set();
    const answered = (id) => events.some(e => e.type === 'tool/result'
        && e.data.message?.toolCallId === id);
    const decided = (id) => events.some(e => e.type === 'approval/decided' && e.data.id === id);
    for (const item of items) {
        const { kind, interactionKey, callId, createdAt } = item;
        if (!callId || calls.has(callId) || !interactionKey || !item.answerable || item.agentId !== session.id
            || item.sessionId !== session.id || item.workspaceId !== workspaceId || !manager.reminderCurrent(item.pendingId))
            return;
        // RC1 does not promise a card deadline. Bound this evidence by the actual live reminder instead.
        const expiresAt = Math.min(createdAt + PUSH_EVENT_LIFETIME_MS, item.expiresAt ?? Infinity);
        if (createdAt > now || expiresAt <= now)
            return;
        const matching = events.filter(e => e.type === 'tool/call' && e.data.callId === callId);
        const call = matching[0];
        if (matching.length !== 1 || call.seq <= trace.sourceSeq || call.data.turn !== trace.openTurn || call.time > createdAt
            || answered(callId))
            return;
        let origin = call;
        if (kind === 'approval') {
            const asks = events.filter(e => e.type === 'approval/asked' && e.data.callId === callId);
            if (asks.length !== 1 || !item.toolName || item.toolName !== call.data.name)
                return;
            origin = asks[0];
            const { id, toolName } = origin.data;
            if (typeof id !== 'string' || !id || toolName !== item.toolName || origin.seq <= call.seq || origin.time > createdAt
                || events.some(e => e.type === 'approval/asked' && e !== origin && e.data.id === id) || decided(id))
                return;
        }
        else if (item.phase !== 'open' || item.answerPath !== 'waterfall' || call.data.name !== 'ask_user_question'
            || !sameQuestions(call.data.arguments, item.questions))
            return;
        calls.add(callId);
        result.push({ kind, interactionKey, revision: origin.seq + 1, createdAt, expiresAt });
    }
    // A durable request can precede the owner stream. A gap is not a verified empty inbox.
    if (turn.some(e => !calls.has(String(e.data.callId)) && (e.type === 'approval/asked' && !decided(e.data.id)
        || e.type === 'tool/call' && e.data.name === 'ask_user_question' && !answered(e.data.callId))))
        return;
    return session.seq === events.length && isDshWorkPendingList(result) ? result : undefined;
}
