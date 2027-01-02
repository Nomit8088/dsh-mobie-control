import { parseBotRpcArgs, isBotRpcMethod, type BotRpcArgsMap } from './bot-frames.ts';
import { DEFAULT_LIMITS, MAX_INBOUND_FRAME_BYTES } from './constants.ts';
import { platformDataSnapshot } from './platform-data.ts';
import { platformExact, platformInteger } from './platform.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { literal, positiveInt, bool } from './bot-fields.ts';
import { isSessionResume } from './session-resume.ts';
import { isPersonalResourceId, isPersonalKind, type PersonalKind } from './personal-access.ts';
import { isPersonalError, type PersonalErrorCode } from './personal-handshake.ts';
import {
  isTerminalMethod,
  parseTerminalAttachArgs,
  parseTerminalCloseArgs,
  parseTerminalCreateArgs,
  parseTerminalDetachArgs,
  parseTerminalEnvironmentArgs,
  parseTerminalHandBackArgs,
  parseTerminalInputArgs,
  parseTerminalListArgs,
  parseTerminalRenameArgs,
  parseTerminalResizeArgs,
  parseTerminalShellsArgs,
  TERMINAL_METHODS,
} from './terminal.ts';
import type { MethodArgsMap } from './methods.ts';
import { utf8 } from './util.ts';

const common = ['personal/operation/get', 'personal/device/unbind', 'personal/routes/get'] as const;
const workbench = ['session/list/page', 'session/subscribe', 'session/unsubscribe', 'session/history', 'session/send',
  'session/create', 'pending/list', 'approval/respond', 'question/respond', 'file/list', 'file/stat', 'file/read', 'file/read/abort',
  ...TERMINAL_METHODS] as const;
const bot = ['bot/thread/list', 'bot/thread/create', 'bot/history', 'bot/turn/send', 'bot/turn/subscribe', 'bot/turn/status',
  'bot/model/options', 'bot/model/set'] as const;
export const PERSONAL_METHODS = { workbench: [...common, ...workbench], bot: [...common, ...bot] } as const;
export const PERSONAL_WRITES = ['session/send', 'session/create', 'approval/respond', 'question/respond', 'bot/thread/create',
  'bot/turn/send', 'bot/model/set', 'personal/device/unbind'] as const;
export const PERSONAL_STATUSES = ['not_dispatched', 'intent', 'dispatching', 'accepted', 'running', 'completed',
  'failed', 'cancelled', 'incomplete', 'unknown'] as const;
export type PersonalStatus = typeof PERSONAL_STATUSES[number];
export type PersonalWrite = typeof PERSONAL_WRITES[number];
export type PersonalOperation = { operationId: string; status: 'unknown' }
  | { operationId: string; method: PersonalWrite; status: PersonalStatus; resourceId?: string; resultId?: string };
type PendingEvidence = { sessionId: string; interactionKey: string };
type PersonalArgs = Pick<BotRpcArgsMap, typeof bot[number]> & Pick<MethodArgsMap, Exclude<typeof workbench[number],
  'session/list/page' | 'session/create' | 'approval/respond' | 'question/respond' | 'session/send'>> & {
  'session/list/page': { limit: number; cursor?: string };
  'session/create': { workspaceId: string };
  'session/send': { sessionId: string; requestId: string; mode: 'queue'; content: [{ type: 'text'; text: string }] };
  'approval/respond': MethodArgsMap['approval/respond'] & PendingEvidence;
  'question/respond': MethodArgsMap['question/respond'] & PendingEvidence;
  'personal/operation/get': { operationId: string };
  'personal/routes/get': Record<string, never>;
  'personal/device/unbind': { expectedRev: number };
};
export type PersonalMethod = keyof PersonalArgs;
export type PersonalRpc<M extends PersonalMethod = PersonalMethod> = M extends PersonalMethod
  ? { t: 'req'; id: string; method: M; args: PersonalArgs[M] } & (M extends PersonalWrite ? { operationId: string } : { operationId?: never }) : never;
export type PersonalResponse = { t: 'res'; id: string } & ({ ok: true; value: unknown } | { ok: false; error: { code: PersonalErrorCode } });

export const isPersonalOperationId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
export const isPersonalWrite = (v: unknown): v is PersonalWrite => (PERSONAL_WRITES as readonly unknown[]).includes(v);
const token = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 64_000 && !/\p{Cs}/u.test(v);
const limit = (v: unknown) => positiveInt(v) && v <= 100;
const session = { sessionId: isPersonalResourceId };
const pending = { ...session, pendingId: isPersonalResourceId, interactionKey: isPersonalResourceId };
const file = { ...session, target: (v: unknown) => platformExact(v, { seq: platformInteger, index: platformInteger }) };
type Fields = Record<string, (v: unknown) => boolean>;
function optional(value: unknown, fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => Object.hasOwn(value as object, k)));
}

function checkArgs({ args: a, method, operationId }: PersonalRpc): boolean {
  switch (method) {
    case 'personal/operation/get': return platformExact(a, { operationId: isPersonalOperationId });
    case 'personal/device/unbind': return platformExact(a, { expectedRev: positiveInt });
    case 'session/list/page': return platformExact(a, { limit, ...optional(a, { cursor: token }) });
    case 'session/create': return platformExact(a, { workspaceId: isPersonalResourceId });
    case 'session/history': return platformExact(a, { ...session, throughSeq: platformInteger,
      ...optional(a, { beforeSeq: positiveInt, maxMessages: limit, turnWindow: limit }) });
    case 'session/subscribe': return platformExact(a, { ...session, ...optional(a, {
      assistantStream: bool, maxMessages: limit, turnWindow: limit, resume: isSessionResume,
    }) });
    case 'session/unsubscribe': return platformExact(a, { subId: token });
    case 'session/send': return platformExact(a, { ...session, mode: literal('queue'), requestId: literal(operationId),
      content: c => Array.isArray(c) && c.length === 1 && platformExact(c[0], { type: literal('text'), text }) });
    case 'personal/routes/get': case 'pending/list': return platformExact(a, {});
    case 'approval/respond': return platformExact(a, { ...pending, value: v => v === 'allowed-once' || v === 'rejected' });
    case 'question/respond': return platformExact(a, { ...pending, answers: v => Array.isArray(v) && v.length > 0 && v.length <= 64
      && v.every(item => platformExact(item, { id: isPersonalResourceId, ...optional(item, { custom: text }),
        selected: s => Array.isArray(s) && s.length <= 64 && s.every(text) && new Set(s).size === s.length }))
      && new Set(v.map(item => item.id)).size === v.length });
    case 'file/list': return platformExact(a, session);
    case 'file/stat': case 'file/read/abort': return platformExact(a, file);
    case 'file/read': return platformExact(a, { ...file, offset: platformInteger, length: n => positiveInt(n) && n <= DEFAULT_LIMITS.fileReadChunkBytes,
      purpose: v => v === 'preview' || v === 'download', expectedVersion: isPersonalResourceId });
    case 'terminal/list': parseTerminalListArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/environment': parseTerminalEnvironmentArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/shells': parseTerminalShellsArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/create': parseTerminalCreateArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/rename': parseTerminalRenameArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/close': parseTerminalCloseArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/hand-back': parseTerminalHandBackArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/attach': parseTerminalAttachArgs(a); return isPersonalResourceId(a.sessionId);
    case 'terminal/detach': parseTerminalDetachArgs(a); return true;
    case 'terminal/input': parseTerminalInputArgs(a); return true;
    case 'terminal/resize': parseTerminalResizeArgs(a); return true;
    default: {
      if (isTerminalMethod(method)) return false;
      if (!isBotRpcMethod(method)) return false;
      parseBotRpcArgs(method, a);
      if (method === 'bot/turn/send') return platformExact(a, { requestId: literal(operationId), text, threadId: isPersonalResourceId });
      if (method === 'bot/turn/status') return isPersonalOperationId(a.requestId);
      if (method === 'bot/turn/subscribe') return !!a.threadId && !!a.turnId;
      if (method === 'bot/history') return !!a.threadId;
      return true;
    }
  }
}

/** The caller still intersects this allowlist with negotiated methods, current grant and resource ownership. */
export function parsePersonalRpc(value: unknown, kind: PersonalKind): PersonalRpc | null {
  try {
    const req = platformDataSnapshot(value) as PersonalRpc;
    if (!isPersonalKind(kind) || !platformExact(req, { t: literal('req'), id: token,
      method: m => (PERSONAL_METHODS[kind] as readonly unknown[]).includes(m), args: v => !!v && typeof v === 'object' && !Array.isArray(v),
      ...(isPersonalWrite(req.method) ? { operationId: isPersonalOperationId } : {}),
    }) || !checkArgs(req) || utf8(platformCanonicalJson(req)).length > MAX_INBOUND_FRAME_BYTES) return null;
    return req;
  } catch { return null; }
}

export function parsePersonalOperation(value: unknown): PersonalOperation | null {
  try {
    const v = platformDataSnapshot(value) as PersonalOperation;
    if (platformExact(v, { operationId: isPersonalOperationId, status: literal('unknown') })) return v;
    if (!platformExact(v, { operationId: isPersonalOperationId, method: isPersonalWrite,
      status: s => (PERSONAL_STATUSES as readonly unknown[]).includes(s),
      resourceId: isPersonalResourceId, ...optional(v, { resultId: isPersonalResourceId }),
    }) || !('method' in v)) return null;
    const { method, status, resultId } = v;
    if (status === 'intent' || status === 'dispatching') return resultId ? null : v;
    if (['not_dispatched', 'unknown', 'failed', 'incomplete', 'cancelled'].includes(status)) return !resultId || method === 'bot/turn/send' ? v : null;
    switch (method) {
      case 'bot/turn/send': return (status === 'running' || status === 'completed') && resultId ? v : null;
      case 'session/create': case 'bot/thread/create': return status === 'completed' && resultId ? v : null;
      case 'bot/model/set': return status === 'completed' && !resultId ? v : null;
      case 'approval/respond': case 'question/respond': return (status === 'accepted' || status === 'completed') && !resultId ? v : null;
      case 'session/send': return status === 'accepted' && !resultId ? v : null;
      default: return null;
    }
  } catch { return null; }
}

/** Response values use method-specific business codecs, e.g. maps keyed by opaque session IDs. */
export function parsePersonalResponse(v: unknown): PersonalResponse | null {
  const base = { t: literal('res'), id: token };
  return platformExact(v, { ...base, ok: literal(true), value: () => true })
    || platformExact(v, { ...base, ok: literal(false), error: e => platformExact(e, { code: isPersonalError }) })
    ? v as PersonalResponse : null;
}
