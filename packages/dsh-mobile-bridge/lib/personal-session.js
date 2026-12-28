var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { BridgeError } from '@dsh-mobile/protocol';
import { validEventPage } from "./sessions.js";
export function deny() { throw new BridgeError('permission/denied'); }
export function hostSessions({ ctx }) { return ctx.get('sessions'); }
export function checkLiveWrite(deps, id, expected) {
    const session = hostSessions(deps).get(id);
    if (!session || deps.workspaces.localSessionEnvironment(id, session)?.identity !== expected.environment
        || permission(deps, session) !== expected.permission)
        deny();
    return session;
}
function permission(deps, session, cold) {
    const sandbox = deps.ctx.get('sandboxPolicy');
    const approval = deps.ctx.get('approval');
    const presets = deps.ctx.get('permissionPresets');
    if (typeof approval?.request !== 'function')
        deny();
    const policy = sandbox.resolve(session ? { session } : {});
    if (policy.additionalWritableRoots?.length)
        deny();
    let mode = policy.mode;
    let ask = approval.config.policy;
    if (session) {
        ask = approval.overrideOf(session) ?? ask;
    }
    else if (cold) {
        const state = (key) => {
            const entry = cold.data.getState(key);
            if (!entry?.meta.registered || entry.meta.error !== false || entry.meta.seq !== cold.cursor)
                deny();
            return entry.value;
        };
        mode = state('sandboxMode') ?? mode;
        ask = state('approvalState').policy ?? ask;
    }
    else if (presets) {
        const spec = presets.resolve(presets.defaultPreset);
        mode = spec.sandbox;
        ask = spec.approval;
    }
    if ((mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') || (ask !== 'ask' && ask !== 'never'))
        deny();
    return `${mode} / ${ask}`;
}
export function workspaceProof(deps, id) {
    const environment = deps.workspaces.localWorkspaceEnvironment(id);
    if (!environment || typeof hostSessions(deps)?.flush !== 'function' || typeof deps.controller.create !== 'function')
        deny();
    return { environment: environment.identity, permission: permission(deps) };
}
/** A cold policy must come from the recorded overrides, without activating the Agent. */
export async function captureWrite(deps, id) {
    try {
        if (typeof deps.controller.prompt !== 'function')
            deny();
        const environment = await deps.workspaces.captureSessionEnvironment(id);
        const session = hostSessions(deps).get(id);
        let expected;
        if (session)
            expected = permission(deps, session);
        else {
            const env_1 = { stack: [], error: void 0, hasError: false };
            try {
                const query = deps.ctx.get('sessionQuery');
                const observation = __addDisposableResource(env_1, await query.observeSession(id, { signal: AbortSignal.timeout(5000), projectionMode: 'none' }), false);
                if (observation.source !== 'prepared' || observation.header.id !== id
                    || deps.workspaces.localSessionEnvironment(id, observation)?.identity !== environment.identity)
                    deny();
                expected = permission(deps, undefined, observation);
            }
            catch (e_1) {
                env_1.error = e_1;
                env_1.hasError = true;
            }
            finally {
                __disposeResources(env_1);
            }
        }
        const check = () => {
            if (!deps.workspaces.environmentCurrent(id, environment))
                deny();
            const live = hostSessions(deps).get(id);
            if (live && permission(deps, live) !== expected)
                deny();
        };
        check();
        return { proof: { environment: environment.identity, permission: expected }, check };
    }
    catch {
        deny();
    }
}
const row = (v) => v && typeof v === 'object' ? v : {};
const textContent = (parts) => Array.isArray(parts) ? parts.flatMap(part => part?.type === 'text' && typeof part.text === 'string' ? [{ type: 'text', text: part.text }] : []) : [];
/** Keep the durable sequence dense while withholding internal context, tool input, files and host coordinates. */
export function projectEvent({ type, seq, time, data, surfaceOp }) {
    if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(time))
        deny();
    const value = row(data);
    const source = row(value.source);
    const base = { seq, time, ...(surfaceOp === 'append' ? { surfaceOp } : {}) };
    if (type === 'user/message' && source.kind === 'user') {
        return { ...base, type, data: { role: 'user', source: { kind: 'user' }, content: textContent(value.content) } };
    }
    const step = { ...(Number.isSafeInteger(value.turn) ? { turn: value.turn } : {}),
        ...(Number.isSafeInteger(value.step) ? { step: value.step } : {}) };
    if (type === 'assistant/message' || type === 'assistant/attempt') {
        return { ...base, type, data: { ...step, message: { role: 'assistant', content: textContent(row(value.message).content) },
                ...(value.interrupted === true ? { interrupted: true } : {}) } };
    }
    if (type === 'step/start' || type === 'step/end' || type === 'turn/start' || type === 'turn/end') {
        const status = row(value.reason).kind ?? value.status;
        const known = typeof status === 'string' && ['completed', 'cancelled', 'blocked', 'failed', 'interrupted'].includes(status);
        return { type, seq, time, data: { ...step, ...(known ? { reason: { kind: status } } : {}) } };
    }
    return { type: 'plugin:private', seq, time, data: {} };
}
export function projectRecord(record) {
    return { type: 'event', event: projectEvent(record.event), ...(record.truncated ? { truncated: true } : {}) };
}
function projectChunk(input) {
    const { type, index, text, block } = row(input);
    if (!Number.isSafeInteger(index))
        return {};
    if (type === 'text-delta' && typeof text === 'string')
        return { type, index, text };
    if (type === 'block-end' && row(block).type === 'text' && typeof row(block).text === 'string') {
        return { type, index, block: { type: 'text', text: row(block).text } };
    }
    // Hidden chunks keep their outer transport index. Dropping them would simulate a stream gap.
    return {};
}
export function projectAssistant(frame) {
    const { type, attemptId, revision } = frame;
    if (typeof attemptId !== 'string' || !Number.isSafeInteger(revision))
        deny();
    if (type === 'start') {
        const { startedAfterSeq, turn, step } = frame;
        if (![startedAfterSeq, turn, step].every(Number.isSafeInteger))
            deny();
        return { type, attemptId, revision, startedAfterSeq, turn, step };
    }
    const { index } = frame;
    if (!Number.isSafeInteger(index))
        deny();
    if (type === 'chunk' && Number.isFinite(frame.time))
        return { type, attemptId, revision, index, time: frame.time, chunk: projectChunk(frame.chunk) };
    if (type !== 'end')
        deny();
    const { outcome } = frame;
    if (outcome.kind === 'abandoned')
        return { type, attemptId, revision, index, outcome: { kind: 'abandoned' } };
    if (outcome.kind !== 'committed' || !Number.isSafeInteger(outcome.seq)
        || (outcome.eventType !== 'assistant/message' && outcome.eventType !== 'assistant/attempt'))
        deny();
    return { type, attemptId, revision, index, outcome: { kind: 'committed', eventType: outcome.eventType, seq: outcome.seq } };
}
export function projectSnapshot(id, opening, pendingOnHost) {
    const { header, cursor, records, hasMore, assistantStream } = opening;
    if (row(header).id !== id || row(header).origin === 'subagent' || !validEventPage(opening))
        deny();
    const view = { header: { id }, cursor, records: records.map(projectRecord), hasMore,
        projections: pendingOnHost === undefined ? {} : { pendingOnHost } };
    if (!assistantStream)
        return view;
    const { revision, activeAttempt } = assistantStream;
    if (!Number.isSafeInteger(revision))
        deny();
    view.assistantStream = { revision };
    if (activeAttempt) {
        const { attemptId, turn, step, startedAfterSeq, nextIndex, stream } = activeAttempt;
        if (typeof attemptId !== 'string' || ![turn, step, startedAfterSeq, nextIndex].every(Number.isSafeInteger))
            deny();
        view.assistantStream.activeAttempt = { attemptId, turn, step, startedAfterSeq, nextIndex, stream: stream.map(item => {
                const { type, index, texts, chunk } = row(item);
                if (type === 'text-chunks' && Number.isSafeInteger(index) && Array.isArray(texts) && texts.every(text => typeof text === 'string')) {
                    return { type, index, texts };
                }
                return { chunk: projectChunk(chunk ?? item) };
            }) };
    }
    return view;
}
