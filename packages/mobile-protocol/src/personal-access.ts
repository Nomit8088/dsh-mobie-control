/** Personal v1 has no platform principal. A pairing does not grant control of either peer. */
import { isPlatformBase64url, isPlatformSessionId, platformExact } from './platform.ts';
import { platformDataSnapshot } from './platform-data.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { parsePlatformCanonicalWire } from './platform-wire.ts';
import { literal, positiveInt } from './bot-fields.ts';
import { trustSha256Hex } from './trust-keys.ts';
import { b64urlDecode, b64urlEncode, utf8 } from './util.ts';

export type PersonalKind = 'workbench' | 'bot';
export const PERSONAL_PATH = { pair: '/personal/pair/v1', workbench: '/personal/workbench/v1', bot: '/personal/bot/v1' } as const;
export const PERSONAL_INVITE_MS = 120_000;
const prefix = 'cetus-pair:v1:';
const actions = {
  session: ['session.read', 'session.send', 'pending.question', 'pending.approval', 'file.read'],
  workspace: ['session.create'],
  bot: ['bot.read', 'bot.chat', 'bot.model'],
} as const;
export type PersonalResource = keyof typeof actions;
export type PersonalPermission = (typeof actions)[PersonalResource][number];
export interface PersonalRule { type: PersonalResource; id: string; actions: PersonalPermission[] }
export interface PersonalScope { rules: PersonalRule[]; validUntil?: number }
export interface PersonalIdentity { kind: PersonalKind; targetId: string; signKey: string; pin: string }
export interface PersonalInvite extends PersonalIdentity {
  v: 1; name: string; endpoint: string; inviteId: string; secret: string; expiresAt: number;
  scopeHint: { actions: PersonalPermission[]; resources: number }; scopeHash: string;
}

export const isPersonalKind = (v: unknown): v is PersonalKind => v === 'workbench' || v === 'bot';
export const isPersonalId = (v: unknown): v is string => typeof v === 'string' && v.length <= 128
  && (v.length === 22 ? isPlatformBase64url(v, 16) : /^[a-z][a-z0-9]*_/.test(v) && isPlatformBase64url(v.slice(v.indexOf('_') + 1), 16));
export const isPersonalName = (v: unknown): v is string => typeof v === 'string' && v.trim() === v && v.length > 0
  && [...v].length <= 64 && !/[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
export const isPersonalKey = (v: unknown): v is string => isPlatformBase64url(v, 32);
export const isPersonalResourceId = (v: unknown): v is string => isPlatformSessionId(v) && v.trim() === v && !v.includes('*');

export function personalHash(value: unknown): string {
  const hex = trustSha256Hex(utf8(platformCanonicalJson(value)));
  return b64urlEncode(Uint8Array.from(hex.match(/../g)!, pair => parseInt(pair, 16)));
}

function uniqueActions(value: unknown, allowed: readonly string[]): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= allowed.length
    && value.every(a => allowed.includes(a)) && new Set(value).size === value.length;
}

/** Sort a detached copy. Duplicated rows must never compose a broader permission. */
export function parsePersonalScope(value: unknown, kind: PersonalKind): PersonalScope | null {
  try {
    const scope = platformDataSnapshot(value) as PersonalScope;
    if (!isPersonalKind(kind) || !platformExact(scope, { rules: Array.isArray,
      ...(Object.hasOwn(scope, 'validUntil') ? { validUntil: positiveInt } : {}) })
      || !scope.rules.length || scope.rules.length > (kind === 'bot' ? 1 : 256)) return null;
    const seen = new Set<string>();
    for (const rule of scope.rules) {
      if (!platformExact(rule, { type: v => v === 'session' || v === 'workspace' || v === 'bot',
        id: isPersonalResourceId, actions: Array.isArray }) || (rule.type === 'bot') !== (kind === 'bot')
        || !uniqueActions(rule.actions, actions[rule.type])
        || (rule.type === 'session' && !rule.actions.includes('session.read'))
        || (rule.type === 'bot' && !rule.actions.includes('bot.read'))) return null;
      const key = JSON.stringify([rule.type, rule.id]);
      if (seen.has(key)) return null;
      seen.add(key);
      rule.actions.sort();
    }
    scope.rules.sort((a, b) => a.type === b.type ? (a.id < b.id ? -1 : 1) : (a.type < b.type ? -1 : 1));
    return scope;
  } catch { return null; }
}

export function personalAllows(scope: PersonalScope, type: PersonalResource, id: string, action: PersonalPermission, now = Date.now()): boolean {
  return (scope.validUntil === undefined || now < scope.validUntil)
    && scope.rules.some(r => r.type === type && r.id === id && r.actions.includes(action));
}

export function isPersonalLanHost(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(p => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Match raw bytes before URL normalization (in particular decimal, octal and dot segment forms). */
export function parsePersonalEndpoint(value: unknown): { host: string; port: number } | null {
  if (typeof value !== 'string' || !value.endsWith(PERSONAL_PATH.pair)) return null;
  const m = /^wss:\/\/([0-9.]{7,15}):([1-9]\d{0,4})$/.exec(value.slice(0, -PERSONAL_PATH.pair.length));
  return m && isPersonalLanHost(m[1]) && Number(m[2]) <= 65535 ? { host: m[1], port: Number(m[2]) } : null;
}

function validInvite(v: unknown, kind: PersonalKind): v is PersonalInvite {
  const allowed = kind === 'bot' ? actions.bot : [...actions.session, ...actions.workspace];
  return isPersonalKind(kind) && platformExact(v, {
    v: literal(1), kind: literal(kind), name: isPersonalName, targetId: isPersonalId, signKey: isPersonalKey,
    endpoint: e => !!parsePersonalEndpoint(e), pin: isPersonalKey, inviteId: isPersonalId, secret: isPersonalKey,
    expiresAt: positiveInt, scopeHash: isPersonalKey,
    scopeHint: h => platformExact(h, { actions: a => uniqueActions(a, allowed),
      resources: n => positiveInt(n) && n <= (kind === 'bot' ? 1 : 256) }),
  });
}

export function encodePersonalInvite(invite: PersonalInvite): string {
  const data = platformDataSnapshot(invite) as PersonalInvite;
  if (!validInvite(data, data.kind)) throw new TypeError('pair/invalid');
  const qr = prefix + b64urlEncode(utf8(platformCanonicalJson(data)));
  if (qr.length > 2048) throw new RangeError('pair/invalid');
  return qr;
}

export function parsePersonalInvite(text: string, kind: PersonalKind, now = Date.now()): PersonalInvite | null {
  try {
    if (text.length > 2048 || !text.startsWith(prefix) || !Number.isSafeInteger(now)) return null;
    const payload = text.slice(prefix.length);
    const bytes = b64urlDecode(payload);
    if (b64urlEncode(bytes) !== payload) return null;
    const parsed = parsePlatformCanonicalWire(bytes);
    return parsed.ok && validInvite(parsed.value, kind) && parsed.value.expiresAt > now
      && parsed.value.expiresAt - now <= PERSONAL_INVITE_MS + 30_000 ? parsed.value : null;
  } catch { return null; }
}
