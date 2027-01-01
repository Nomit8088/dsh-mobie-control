import { ID_TOKEN_RE, positiveInt } from './bot-fields.ts';
import { isBotWorkThread } from './bot-work.ts';
import { platformExact } from './platform.ts';
import { PUSH_EVENT_LIFETIME_MS } from './push.ts';

/** Only a correlation key crosses the Bot connection. The workbench owns the reply handle. */
export interface DshWorkPending {
  kind: 'approval' | 'question';
  interactionKey: string;
  revision: number;
  createdAt: number;
  expiresAt: number;
}

export type BotWorkPendingEntry =
  | { kind: 'dispatch'; threadId: string; confirmId: string; revision: number }
  | { kind: 'preview'; threadId: string; previewId: string; revision: number; originRef: string; originRevision: number }
  | { kind: 'workbench'; hostId: string; sessionId: string; interactionKey: string };

const id = (v: unknown) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/u.test(v);
const shortId = (v: unknown) => typeof v === 'string' && ID_TOKEN_RE.test(v);
const interactionKey = (v: unknown) => typeof v === 'string'
  && /^ik_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(v);

export function isBotWorkPendingEntry(value: unknown): value is BotWorkPendingEntry {
  return platformExact(value, { kind: k => k === 'dispatch', threadId: isBotWorkThread, confirmId: id, revision: positiveInt })
    || platformExact(value, { kind: k => k === 'preview', threadId: isBotWorkThread,
      previewId: shortId, revision: positiveInt, originRef: shortId, originRevision: positiveInt })
    || platformExact(value, { kind: k => k === 'workbench', hostId: id, sessionId: id, interactionKey });
}

export function isDshWorkPendingList(value: unknown): value is DshWorkPending[] {
  if (!Array.isArray(value) || value.length > 20) return false;
  const keys = new Set<string>(), revisions = new Set<number>();
  for (const item of value) {
    if (!platformExact(item, { kind: k => k === 'approval' || k === 'question', interactionKey,
      revision: positiveInt, createdAt: positiveInt, expiresAt: positiveInt }) || keys.has(item.interactionKey)
      || revisions.has(item.revision) || item.expiresAt <= item.createdAt
      || item.expiresAt - item.createdAt > PUSH_EVENT_LIFETIME_MS) return false;
    keys.add(item.interactionKey);
    revisions.add(item.revision);
  }
  return true;
}
