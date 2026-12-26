export const BOT_CAP_PERSONAL = 'bot/v1/personal';
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
const key = (v) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/u.test(v);
const id = (v) => typeof v === 'string' && /^[\w-]{8,128}$/u.test(v);
const text = (v) => typeof v === 'string' && v.length <= 16000 && !!v.trim() && !/[\0\p{Cs}]/u.test(v);
const bool = (v) => typeof v === 'boolean';
const target = { hostId: (v) => typeof v === 'string' && /^h_[0-9a-f]{32}$/u.test(v), sessionId: key };
const optional = (v, field, check) => Object.hasOwn(v, field) ? { [field]: check } : {};
const oneOf = (...values) => (v) => typeof v === 'string' && values.includes(v);
function request(v) {
    const action = v.action;
    const base = { ...target, action: oneOf(action) };
    switch (action) {
        case 'list': return platformExact(v, base);
        case 'enqueue': return platformExact(v, { ...base, id, text });
        case 'edit': return platformExact(v, { ...base, id, text, revision: platformInteger });
        case 'remove': return platformExact(v, { ...base, id, revision: platformInteger });
        case 'pause':
        case 'resume':
        case 'stop':
        case 'clear': return platformExact(v, { ...base, revision: platformInteger });
        default: return false;
    }
}
const validState = oneOf('idle', 'running', 'waiting', 'completed', 'stopped', 'failed', 'unknown', 'conflict');
function view(v) {
    return platformExact(v, { ...target, revision: platformInteger, paused: bool, ...optional(v, 'state', validState),
        reason: x => typeof x === 'string' && x.length <= 512,
        items: x => Array.isArray(x) && x.length <= 128 && x.every(i => platformExact(i, { id, text, state: oneOf('waiting', 'sending', 'accepted', 'unknown') }))
            && new Set(x.map(i => i.id)).size === x.length });
}
export const parsePersonalRequest = (v) => platformParseData(v, request);
export const parsePersonalView = (v) => platformParseData(v, view);
export const parsePersonalHostRequest = (raw) => platformParseData(raw, v => {
    const action = v.action;
    const base = { action: oneOf(action), botId: key };
    switch (action) {
        case 'discover': return platformExact(v, base);
        case 'open': return platformExact(v, { ...base, workspaceId: key, requestId: id });
        case 'workspace': return platformExact(v, { ...base, mode: oneOf('register', 'create', 'worktree'),
            name: x => typeof x === 'string' && x.length <= 256 && !!x.trim() && !/[\p{Cc}\p{Cs}]/u.test(x), ...optional(v, 'workspaceId', key) });
        case 'send': return platformExact(v, { ...base, sessionId: key, requestId: id, text, cursor: key });
        case 'stop': return platformExact(v, { ...base, sessionId: key, cursor: key });
        case 'observe': return platformExact(v, { ...base, sessionId: key, ...optional(v, 'requestId', id), ...optional(v, 'ack', id), ...optional(v, 'view', view) })
            && (!Object.hasOwn(v, 'view') || v.view.sessionId === v.sessionId);
        default: return false;
    }
});
export const parsePersonalHostReply = (raw) => platformParseData(raw, v => platformExact(v, { personal: x => x === true, ...optional(v, 'defaultWorkspaceId', key) }) ||
    platformExact(v, { accepted: x => x === true }) || platformExact(v, { workspaceId: key, ...optional(v, 'sessionId', key) }) || platformExact(v, {
    observation: x => platformExact(x, { state: validState,
        nativePending: bool, cursor: key, ...optional(x, 'interruption', key), ...optional(x, 'location', key), ...optional(x, 'requestId', id), ...optional(x, 'completedId', id), ...optional(x, 'endedId', id) }),
    ...optional(v, 'command', x => platformExact(x, { id, request }))
}));
