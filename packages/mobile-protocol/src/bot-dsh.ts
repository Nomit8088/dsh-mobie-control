import { platformParseData } from "./platform-data.ts";
import { platformCanonicalJson } from "./platform-sign.ts";
import {
  isBotNodeId, isPlatformBase64url, parsePlatformSigned, platformExact, platformInteger,
  type PlatformSigned,
} from "./platform.ts";
import { isTailnetHost } from "./tailnet.ts";
import { utf8 } from "./util.ts";
import { BOT_CAP_DSH_TIMELINE_READ } from "./bot-dsh-timeline.ts";
import { BOT_DSH_CONFIG, parseBotDshConfigSignedLease } from "./bot-dispatch-config.ts";
import { isDshWorkPendingList, type DshWorkPending } from './work-pending.ts';
import { isDshWorkSettlement, type DshWorkSettlement } from './work-observation.ts';

export const BOT_DSH_PATH = "/mobile/bot-v1" as const;
export const BOT_CAP_DSH_DISPATCH = "bot/v1/dsh-dispatch" as const;
export const PLATFORM_APP_BOT_DSH_HOSTS_PATH = "/api/v1/app/bot-dsh/hosts" as const;
export const PLATFORM_APP_BOT_DSH_GRANTS_PATH = "/api/v1/app/bot-dsh/grants" as const;
export const PLATFORM_BOT_NODE_DSH_LEASES_PATH = "/api/v1/bot-nodes/dsh-leases" as const;
export const BOT_DSH_MAX_HOSTS = 256;
export const BOT_DSH_MAX_RECEIPTS_PER_TURN = 8;
export const BOT_DSH_OBSERVE = 'coord/observe-v1' as const;
export const BOT_DSH_OBSERVE_HEADER = 'x-cetus-observe' as const;
export const BOT_DSH_WORK_OBSERVE = 'coord/work-observe-v1' as const;
export const BOT_DSH_WORK_OBSERVE_HEADER = 'x-cetus-work-observe' as const;
export const BOT_DSH_WORK_DETAIL = 'work/detail-v1';
export const BOT_DSH_WORK_DETAIL_HEADER = 'x-cetus-work-detail';
export const BOT_DSH_TIMELINE_HEADER = 'x-cetus-dsh-timeline-read' as const;
export const BOT_DSH_KNOWLEDGE = "knowledge/host-v1" as const;
export const BOT_DSH_KNOWLEDGE_HEADER = "x-cetus-knowledge-host" as const;
export const BOT_DSH_KNOWLEDGE_METHOD = "knowledge/host" as const;

export const BOT_DSH_METHODS = [
  "workspace/list", "session/list", "session/list/page", "session/search", "session/history",
  "session/activity", "session/settings/get", "pending/snapshot", "session/create", "session/send", "session/stop", "personal/control", "coord/observe",
  "session/timeline/summary", "session/timeline/locate",
] as const;
export type BotDshMethod = typeof BOT_DSH_METHODS[number];

interface HostLabel {
  readonly hostId: string;
  readonly displayName: string;
  readonly displayAlias: string | null;
}
export interface BotDshHostSummary extends HostLabel {
  readonly grantEpoch: number;
  readonly tailnetEndpoint: string;
  /** Unpadded base64url encoding of the 32-byte SHA-256 digest. */
  readonly tlsSpkiSha256B64: string;
}
export interface BotDshHostGrantView extends HostLabel {
  readonly status: "enabled" | "revoked";
  readonly grantEpoch: number;
  readonly revision: number;
}
export interface BotDshHostsDirectory {
  readonly nodeId: string;
  readonly hosts: readonly BotDshHostGrantView[];
}
export interface BotDshGrantRequest {
  readonly nodeId: string;
  readonly hostId: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
  readonly registrationId: string;
}
export interface BotDshLeaseRequest {
  readonly accountId: string;
  readonly hostId: string;
  readonly grantEpoch: number;
}

export interface BotDshOffer {
  readonly t: "platform/bot-offer";
  readonly schemaVersion: 1;
  readonly lease: PlatformSigned<"bot-dsh-lease">;
  readonly connectionNonce: string;
  /** Present only after discovery on this pinned socket. Both proofs cover the complete offer. */
  readonly observe?: { capability: typeof BOT_DSH_OBSERVE; scopeDigest: string };
  readonly timeline?: { capability: typeof BOT_CAP_DSH_TIMELINE_READ; scopeDigest: string };
  readonly knowledge?: { capability: typeof BOT_DSH_KNOWLEDGE; scopeDigest: string };
  readonly config?: { capability: typeof BOT_DSH_CONFIG; configLease: PlatformSigned<"bot-dsh-config-lease">; scopeDigest: string };
}
export interface BotDshChallenge {
  readonly t: "platform/bot-challenge";
  readonly schemaVersion: 1;
  readonly nonce: string;
  readonly hostProof: string;
}
export interface BotDshHello {
  readonly t: "platform/bot-hello";
  readonly schemaVersion: 1;
  readonly botNodeProof: string;
}
export type BotDshBridgeReply = BotDshChallenge
  | { readonly t: "platform/bot-accepted"; readonly schemaVersion: 1; readonly observe?: typeof BOT_DSH_OBSERVE; readonly timeline?: typeof BOT_CAP_DSH_TIMELINE_READ; readonly config?: typeof BOT_DSH_CONFIG; readonly knowledge?: typeof BOT_DSH_KNOWLEDGE }
  | { readonly t: "platform/bot-rejected"; readonly schemaVersion: 1; readonly code: string };

export interface BotDshOnlineHost extends HostLabel { readonly online: boolean }
export type BotDshConnectionRequest = { readonly action: "list" }
  | { readonly action: "toggle"; readonly botEnabled: boolean };
export interface BotDshConnectionView {
  readonly botEnabled: boolean;
  readonly hosts: readonly BotDshOnlineHost[];
}
export interface BotDshDispatchReceipt {
  readonly hostId: string;
  readonly hostName: string;
  readonly sessionId: string;
  readonly workspaceName: string;
}

const version = (v: unknown) => v === 1;
const positive = (v: unknown) => platformInteger(v) && (v as number) > 0;
const hostId = (v: unknown) => typeof v === "string" && /^h_[a-f0-9]{32}$/u.test(v);
const accountId = (v: unknown) => typeof v === "string" && v.startsWith("acc_") && isPlatformBase64url(v.slice(4), 16);
const registrationId = (v: unknown) => typeof v === "string" && v.startsWith("reg_") && isPlatformBase64url(v.slice(4), 16);
const shortText = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const pin = (v: unknown) => isPlatformBase64url(v, 32);
const nonce = (v: unknown) => isPlatformBase64url(v, 32);
const proof = (v: unknown) => isPlatformBase64url(v, 64);
const boolean = (v: unknown) => typeof v === "boolean";
const hostLabel = { hostId, displayName: shortText, displayAlias: (v: unknown) => v === null || shortText(v) };

/** Canonical pinned Bridge target. Relay mode adds a DNS-only constraint at the dialer. */
export function parseBotDshEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    return url.protocol === "wss:" && !url.username && !url.password && isTailnetHost(url.hostname)
      && value === `${url.origin}${BOT_DSH_PATH}` ? value : null;
  } catch { return null; }
}

export const checkBotDshHostSummary = (v: unknown): boolean => platformExact(v, {
  ...hostLabel, grantEpoch: positive, tailnetEndpoint: value => parseBotDshEndpoint(value) !== null, tlsSpkiSha256B64: pin,
});
const checkGrantView = (v: unknown): boolean => platformExact(v, {
  ...hostLabel, status: value => value === "enabled" || value === "revoked",
  grantEpoch: platformInteger, revision: platformInteger,
}) && ((v as BotDshHostGrantView).status === "revoked" || ((v as BotDshHostGrantView).grantEpoch > 0 && (v as BotDshHostGrantView).revision > 0));

function hostList(v: unknown, check: (row: unknown) => boolean): boolean {
  return Array.isArray(v) && v.length <= BOT_DSH_MAX_HOSTS && v.every(check)
    && new Set(v.map((row: HostLabel) => row.hostId)).size === v.length;
}

export const parseBotDshHostGrantView = (v: unknown) => platformParseData<BotDshHostGrantView>(v, checkGrantView);
export const parseBotDshHostsDirectory = (v: unknown) => platformParseData<BotDshHostsDirectory>(v, value => platformExact(value, {
  nodeId: isBotNodeId, hosts: rows => hostList(rows, checkGrantView),
}));
export const parseBotDshGrantRequest = (v: unknown) => platformParseData<BotDshGrantRequest>(v, value => platformExact(value, {
  nodeId: isBotNodeId, hostId, enabled: boolean, expectedRevision: platformInteger, registrationId,
}));
export const parseBotDshLeaseRequest = (v: unknown) => platformParseData<BotDshLeaseRequest>(v, value => platformExact(value, {
  accountId, hostId, grantEpoch: positive,
}));

export function parseBotDshSignedLease(v: unknown): PlatformSigned<"bot-dsh-lease"> | null {
  const lease = parsePlatformSigned(v);
  return lease?.purpose === "bot-dsh-lease" ? lease : null;
}
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const observeCapability = (v: unknown) => v === BOT_DSH_OBSERVE;
const timelineCapability = (v: unknown) => v === BOT_CAP_DSH_TIMELINE_READ;
const knowledgeCapability = (v: unknown) => v === BOT_DSH_KNOWLEDGE;
const configCapability = (v: unknown) => v === BOT_DSH_CONFIG;
const offerFields = {
  t: (t: unknown) => t === "platform/bot-offer", schemaVersion: version, lease: (l: unknown) => parseBotDshSignedLease(l) !== null, connectionNonce: nonce,
};
const observeField = (o: unknown) => platformExact(o, { capability: observeCapability, scopeDigest: digest });
const timelineField = (o: unknown) => platformExact(o, { capability: timelineCapability, scopeDigest: digest });
const knowledgeField = (o: unknown) => platformExact(o, { capability: knowledgeCapability, scopeDigest: digest });
const configField = (o: unknown) => platformExact(o, {
  capability: configCapability,
  configLease: (l: unknown) => parseBotDshConfigSignedLease(l) !== null,
  scopeDigest: digest,
});
export const parseBotDshOffer = (v: unknown) => platformParseData<BotDshOffer>(v, value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return platformExact(value, {
    ...offerFields,
    ...(Object.hasOwn(value, "observe") ? { observe: observeField } : {}),
    ...(Object.hasOwn(value, "timeline") ? { timeline: timelineField } : {}),
    ...(Object.hasOwn(value, "knowledge") ? { knowledge: knowledgeField } : {}),
    ...(Object.hasOwn(value, "config") ? { config: configField } : {}),
  });
});
export function isBotDshAccepted(v: unknown, observe: boolean, timeline = false, config = false, knowledge = false): boolean {
  const fields = {
    t: (t: unknown) => t === 'platform/bot-accepted',
    schemaVersion: version,
    ...(observe ? { observe: observeCapability } : {}),
    ...(timeline ? { timeline: timelineCapability } : {}),
    ...(knowledge ? { knowledge: knowledgeCapability } : {}),
    ...(config ? { config: configCapability } : {}),
  };
  return platformExact(v, fields);
}

/** One exact request has one current snapshot. No event history or continuation cursor is exposed. */
export interface DshObserveRequest {sessionId: string; requestId: string}
export interface DshObserveRecord {
  sourceId: string; requestId: string; runId: string; revision: number; at: number;
  kind: 'bound' | 'running' | 'turn_end' | 'failed' | 'cancelled';
}
export interface DshObserveReply {records: [DshObserveRecord]; resetRequired: false}
const dispatchId = (v: unknown) => typeof v === 'string' && /^bot_[a-f0-9]{32}$/u.test(v);
const observeId = (s: unknown) => typeof s === 'string' && /^[\w.:@+-]{1,256}$/u.test(s);
const observeFields = { sessionId: observeId, requestId: dispatchId };
export const parseDshObserveRequest = (v: unknown) => platformParseData<DshObserveRequest>(v, value => platformExact(value, observeFields));

/** Optional on a socket which admitted both observation and Timeline. No file or task text. */
export interface DshWorkObserveRequest extends DshObserveRequest {
  work: { botId: string; spaceId: string; threadId: string; workspaceId: string; botGrantEpoch: number; switchRevision: number; detail?: true };
}
export interface DshWorkObserveRecord extends DshObserveRecord {
  checklist?: { passed: number; total: number; truncated: false };
  pending?: DshWorkPending[];
  settlement?: DshWorkSettlement;
}
export const parseDshWorkObserveRequest = (v: unknown) => platformParseData<DshWorkObserveRequest>(v, value => platformExact(value, {
  ...observeFields, work: w => platformExact(w, { botId: observeId, spaceId: observeId, threadId: observeId,
    workspaceId: observeId, botGrantEpoch: positive, switchRevision: platformInteger,
    ...(w && typeof w === 'object' && Object.hasOwn(w, 'detail') ? { detail: (d: unknown) => d === true } : {}) }),
}));
const observeReply = (value: unknown, work: boolean, detail = false) => platformExact(value, {
  resetRequired: r => r === false,
  records: r => Array.isArray(r) && r.length === 1 && platformExact(r[0], {
    sourceId: digest, requestId: dispatchId, runId: digest, revision: positive, at: positive,
    kind: k => k === 'bound' || k === 'running' || k === 'turn_end' || k === 'failed' || k === 'cancelled',
    ...(detail && r[0]?.kind === 'running' && Object.hasOwn(r[0], 'pending') ? { pending: isDshWorkPendingList } : {}),
    ...(detail && r[0]?.kind === 'turn_end' && !Object.hasOwn(r[0], 'checklist') && Object.hasOwn(r[0], 'settlement')
      ? { settlement: isDshWorkSettlement } : {}),
    ...(work && r[0]?.kind === 'turn_end' && Object.hasOwn(r[0], 'checklist') ? {
      checklist: (c: unknown) => platformExact(c, { passed: positive, total: positive, truncated: t => t === false })
        && (c as { passed: number }).passed === (c as { total: number }).total,
    } : {}),
  }),
});
export const parseDshObserveReply = (v: unknown) => platformParseData<DshObserveReply>(v, value => observeReply(value, false));
export const parseDshWorkObserveReply = (v: unknown, detail = false) => platformParseData<{ records: [DshWorkObserveRecord]; resetRequired: false }>(v, value => observeReply(value, true, detail));
export const parseBotDshChallenge = (v: unknown) => platformParseData<BotDshChallenge>(v, value => platformExact(value, {
  t: t => t === "platform/bot-challenge", schemaVersion: version, nonce, hostProof: proof,
}));
export const parseBotDshHello = (v: unknown) => platformParseData<BotDshHello>(v, value => platformExact(value, {
  t: t => t === "platform/bot-hello", schemaVersion: version, botNodeProof: proof,
}));

/** Bind each proof to its direction, the exact lease and client nonce in the offer, and a fresh host nonce. */
export function botDshProofSigningBytes(role: "host-proof" | "bot-node-proof", offerDigest: string, hostNonce: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/u.test(offerDigest) || !nonce(hostNonce)) throw new TypeError("Invalid Bot DSH transcript");
  return utf8(platformCanonicalJson(["dsh-mobile/bot-dsh/v1", role, offerDigest, hostNonce]));
}

export function parseBotDshConnectionRequest(v: unknown): BotDshConnectionRequest | null {
  return platformParseData<BotDshConnectionRequest>(v, value => platformExact(value, { action: action => action === "list" })
    || platformExact(value, { action: action => action === "toggle", botEnabled: boolean }));
}
export const parseBotDshConnectionView = (v: unknown) => platformParseData<BotDshConnectionView>(v, value => platformExact(value, {
  botEnabled: boolean, hosts: rows => hostList(rows, row => platformExact(row, { ...hostLabel, online: boolean })),
}));
export const checkBotDshDispatchReceipt = (v: unknown): boolean => platformExact(v, {
  hostId, hostName: shortText, sessionId: shortText, workspaceName: shortText,
});
export const parseBotDshDispatches = (v: unknown) => platformParseData<readonly BotDshDispatchReceipt[]>(v, value =>
  Array.isArray(value) && value.length <= BOT_DSH_MAX_RECEIPTS_PER_TURN && value.every(checkBotDshDispatchReceipt));
