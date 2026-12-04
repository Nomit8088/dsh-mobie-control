/** Bot node registration, HTTP proof, and control polling. */
import {
  BOT_MAX_MODELS_PER_NODE,
  BOT_MAX_USAGE_ACCOUNTS,
  type BotApprovalStatus,
  type BotHandshakeRejectCode,
  type BotModelMetadata,
  type BotNodeCapabilitiesReport,
  type BotNodeStatus,
  type BotResult,
  type BotSigned,
  type BotTransportKind,
  type BotVerify,
  type Check,
  botCanonicalJson,
  checkArray,
  checkBotModelMetadata,
  checkBotNodeCapabilitiesReport,
  checkBotSigned,
  checkLifetime,
  isAccountId,
  isBotNodeId,
  isChallengeId,
  isOperationId,
  isSha256Hex,
  isSpkiB64,
  isValidBotSocketUrl,
  literal,
  nullable,
  oneOf,
  positiveInt,
  safeDisplayName,
  sameBotAudience,
  shortText,
} from "./bot-contracts.ts";
import { platformDataSnapshot, platformParseData } from "./platform-data.ts";
import { type PlatformTime, checkPlatformWindow } from "./platform-sign.ts";
import {
  PLATFORM_CHALLENGE_LIFETIME_MS,
  isPlatformBase64url,
  isPublicPlatformOrigin,
  platformExact,
  platformInteger,
} from "./platform.ts";
import { b64urlDecode, utf8 } from "./util.ts";

export const PLATFORM_BOT_NODE_CHALLENGES_PATH = "/api/v1/bot-nodes/challenges" as const;
export const PLATFORM_BOT_NODE_REGISTER_PATH = "/api/v1/bot-nodes/register" as const;
export const PLATFORM_BOT_NODE_REPORT_PATH = "/api/v1/bot-nodes/report" as const;
export const PLATFORM_BOT_NODE_USAGE_PATH = "/api/v1/bot-nodes/usage" as const;
export const PLATFORM_BOT_NODE_CONTROL_PATH = "/api/v1/bot-nodes/control" as const;
export const PLATFORM_BOT_NODE_CONTROL_ACKS_PATH = "/api/v1/bot-nodes/control-acks" as const;

export const BOT_CONTROL_MAX_WAIT_MS = 25_000 as const;

export const BOT_NODE_PROOF_HEADER = "x-bot-node-proof" as const;
export const BOT_NODE_IDENTITY_HEADER = "x-bot-node-identity" as const;
export const BOT_NODE_POLL_HEADER = "x-bot-node-poll" as const;

// ---------------------------------------------------------------------------
// Bot node HTTP challenge & proof (independent of DSH PlatformChallenge)
// ---------------------------------------------------------------------------

export const BOT_NODE_PROOF_PURPOSES = [
  "bot-node-register",
  "bot-node-control",
  "bot-node-control-ack",
  "bot-node-push",
] as const;

export type BotNodeProofPurpose = (typeof BOT_NODE_PROOF_PURPOSES)[number];

export interface BotNodeChallengeRequest {
  readonly path: string;
  readonly bodyDigest: string;
  readonly nodeId: string;
  readonly publicKey: string | null;
}

export interface BotNodeHttpChallenge {
  readonly schemaVersion: 1;
  readonly challengeId: string;
  readonly nonce: string;
  readonly purpose: BotNodeProofPurpose;
  readonly issuer: string;
  readonly audience: { readonly kind: "platform"; readonly platformId: string };
  readonly origin: string;
  readonly method: "POST" | "GET";
  readonly path: string;
  readonly bodyDigest: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface BotNodeHttpProofPayload {
  readonly schemaVersion: 1;
  readonly challenge: BotNodeHttpChallenge;
  readonly keyFingerprint: string;
}

export interface BotNodeHttpSignedProof {
  readonly schemaVersion: 1;
  readonly purpose: "bot-node-http-proof";
  readonly issuer: string;
  readonly audience: { readonly kind: "platform"; readonly platformId: string };
  readonly kid: string;
  readonly payload: BotNodeHttpProofPayload;
  readonly signature: string;
}

const isBotNodePath: Check = p => typeof p === "string" && /^\/api\/v1\/bot-nodes\/[A-Za-z0-9/_-]+$/.test(p) && !p.includes("//");

const checkPlatformOnlyAudience: Check = v =>
  platformExact(v, { kind: literal("platform"), platformId: shortText });

const checkBotNodeChallengeRequest: Check = v =>
  platformExact(v, {
    path: isBotNodePath,
    bodyDigest: isSha256Hex,
    nodeId: isBotNodeId,
    publicKey: nullable(k => isPlatformBase64url(k, 32)),
  });

const checkBotNodeHttpChallenge: Check = v => {
  if (
    !platformExact(v, {
      schemaVersion: literal(1),
      challengeId: isChallengeId,
      nonce: n => isPlatformBase64url(n, 32),
      purpose: oneOf(BOT_NODE_PROOF_PURPOSES),
      issuer: isBotNodeId,
      audience: checkPlatformOnlyAudience,
      origin: isPublicPlatformOrigin,
      method: oneOf(["POST", "GET"]),
      path: isBotNodePath,
      bodyDigest: isSha256Hex,
      issuedAt: platformInteger,
      expiresAt: platformInteger,
    })
  ) {
    return false;
  }
  return checkLifetime(v as BotNodeHttpChallenge, PLATFORM_CHALLENGE_LIFETIME_MS);
};

const checkBotNodeHttpProofPayload: Check = v =>
  platformExact(v, {
    schemaVersion: literal(1),
    challenge: checkBotNodeHttpChallenge,
    keyFingerprint: isSha256Hex,
  });

const checkBotNodeHttpSignedProof: Check = v => {
  if (
    !platformExact(v, {
      schemaVersion: literal(1),
      purpose: literal("bot-node-http-proof"),
      issuer: isBotNodeId,
      audience: checkPlatformOnlyAudience,
      kid: isSha256Hex,
      payload: checkBotNodeHttpProofPayload,
      signature: s => isPlatformBase64url(s, 64),
    })
  ) {
    return false;
  }
  const s = v as BotNodeHttpSignedProof;
  return (
    s.issuer === s.payload.challenge.issuer &&
    s.kid === s.payload.keyFingerprint &&
    sameBotAudience(s.audience, s.payload.challenge.audience)
  );
};

export const parseBotNodeChallengeRequest = (v: unknown): BotNodeChallengeRequest | null =>
  platformParseData<BotNodeChallengeRequest>(v, checkBotNodeChallengeRequest);

export const parseBotNodeHttpChallenge = (v: unknown): BotNodeHttpChallenge | null =>
  platformParseData<BotNodeHttpChallenge>(v, checkBotNodeHttpChallenge);

export const parseBotNodeHttpSignedProof = (v: unknown): BotNodeHttpSignedProof | null =>
  platformParseData<BotNodeHttpSignedProof>(v, checkBotNodeHttpSignedProof);

export function botNodeHttpProofSigningBytes(
  value: Omit<BotNodeHttpSignedProof, "signature"> | BotNodeHttpSignedProof,
): Uint8Array {
  const snapshot = platformDataSnapshot(value);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Invalid bot node HTTP proof envelope");
  }
  const parsed = parseBotNodeHttpSignedProof(
    Object.hasOwn(snapshot, "signature") ? snapshot : { ...snapshot, signature: "A".repeat(86) },
  );
  if (!parsed) throw new TypeError("Invalid bot node HTTP proof envelope");
  const { signature: _ignored, ...unsigned } = parsed;
  return utf8(botCanonicalJson(unsigned));
}

export interface BotNodeHttpProofVerifyContext {
  readonly nodeId: string;
  readonly publicKey: string;
  readonly keyFingerprint: string;
  readonly expectedChallenge: BotNodeHttpChallenge;
  readonly time: PlatformTime;
  readonly verify: BotVerify;
}

export function verifyBotNodeHttpProof(
  value: unknown,
  context: BotNodeHttpProofVerifyContext,
): BotResult<BotNodeHttpSignedProof, BotHandshakeRejectCode> {
  const challenge = parseBotNodeHttpChallenge(context.expectedChallenge);
  if (!challenge || !isPlatformBase64url(context.publicKey, 32) || !isSha256Hex(context.keyFingerprint)) {
    return { ok: false, error: "auth/invalid" };
  }
  const signed = parseBotNodeHttpSignedProof(value);
  if (!signed) return { ok: false, error: "auth/invalid" };
  if (
    signed.issuer !== context.nodeId ||
    signed.kid !== context.keyFingerprint ||
    signed.payload.keyFingerprint !== context.keyFingerprint ||
    botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)
  ) {
    return { ok: false, error: "auth/invalid" };
  }
  const win = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
  if (!win.ok) {
    return {
      ok: false,
      error: win.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
    };
  }
  try {
    if (!context.verify(b64urlDecode(context.publicKey), botNodeHttpProofSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/invalid" };
    }
  } catch {
    return { ok: false, error: "auth/invalid" };
  }
  return { ok: true, value: signed };
}

// ---------------------------------------------------------------------------
// Bot node registration, catalog report, control long-poll & ACK
// ---------------------------------------------------------------------------

const safeVersionText: Check = v =>
  shortText(v) && (v as string).trim() === v && (v as string).length <= 64;

export interface BotNodeRegisterRequest {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly publicKey: string;
  readonly displayName: string;
  readonly transport: BotTransportKind;
  readonly endpoint: string;
  readonly tlsSpkiSha256B64: string | null;
  readonly runtimeVersion: string;
}

export interface BotNodeRegisterResponse {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly publicKey: string;
  readonly keyFingerprint: string;
  readonly displayName: string;
  readonly transport: BotTransportKind;
  readonly endpoint: string;
  readonly tlsSpkiSha256B64: string | null;
  readonly approval: BotApprovalStatus;
  readonly status: BotNodeStatus;
  readonly nodeEpoch: number;
  readonly desiredRevision: number;
  readonly appliedRevision: number;
  readonly runtimeVersion: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const checkBotNodeEndpointFields = (transport: BotTransportKind, endpoint: string, spki: string | null): boolean => {
  if (!isValidBotSocketUrl(endpoint, transport)) return false;
  if (transport === "public-wss" && spki !== null) return false;
  if (transport === "tailnet-wss" && spki === null) return false;
  return true;
};

export function parseBotNodeRegisterRequest(value: unknown): BotNodeRegisterRequest | null {
  return platformParseData<BotNodeRegisterRequest>(value, v => {
    if (
      !platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        publicKey: k => isPlatformBase64url(k, 32),
        displayName: safeDisplayName,
        transport: oneOf(["public-wss", "tailnet-wss"]),
        endpoint: shortText,
        tlsSpkiSha256B64: nullable(isSpkiB64),
        runtimeVersion: safeVersionText,
      })
    ) {
      return false;
    }
    const r = v as BotNodeRegisterRequest;
    return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
  });
}

export function parseBotNodeRegisterResponse(value: unknown): BotNodeRegisterResponse | null {
  return platformParseData<BotNodeRegisterResponse>(value, v => {
    if (
      !platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        publicKey: k => isPlatformBase64url(k, 32),
        keyFingerprint: isSha256Hex,
        displayName: safeDisplayName,
        transport: oneOf(["public-wss", "tailnet-wss"]),
        endpoint: shortText,
        tlsSpkiSha256B64: nullable(isSpkiB64),
        approval: oneOf(["pending", "approved", "rejected"]),
        status: oneOf(["enabled", "disabled", "revoked"]),
        nodeEpoch: positiveInt,
        desiredRevision: platformInteger,
        appliedRevision: platformInteger,
        runtimeVersion: safeVersionText,
        createdAt: platformInteger,
        updatedAt: platformInteger,
      })
    ) {
      return false;
    }
    const r = v as BotNodeRegisterResponse;
    return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
  });
}

export interface BotNodeReportRequest {
  readonly schemaVersion: 1;
  readonly reportRevision: number;
  readonly capabilities: BotNodeCapabilitiesReport;
  readonly models: readonly BotModelMetadata[];
}

export interface BotNodeReportResponse {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly reportRevision: number;
  readonly acceptedCount: number;
  readonly reportedAt: number;
}

export function parseBotNodeReportRequest(value: unknown): BotNodeReportRequest | null {
  return platformParseData<BotNodeReportRequest>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      reportRevision: positiveInt,
      capabilities: checkBotNodeCapabilitiesReport,
      models: checkArray<BotModelMetadata>(checkBotModelMetadata, m => m.id, BOT_MAX_MODELS_PER_NODE),
    }),
  );
}

export function parseBotNodeReportResponse(value: unknown): BotNodeReportResponse | null {
  return platformParseData<BotNodeReportResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      nodeId: isBotNodeId,
      reportRevision: positiveInt,
      acceptedCount: platformInteger,
      reportedAt: platformInteger,
    }),
  );
}

export function isUtcDayKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day;
}

export interface BotAccountUsageItem {
  readonly accountId: string;
  readonly turnsCount: number;
  readonly tokensUsed: number;
  readonly searchCalls: number;
  readonly browserPages: number;
  readonly activeSchedules: number;
  readonly updatedAt: number;
}

export interface BotNodeUsageReportRequest {
  readonly schemaVersion: 1;
  readonly dayKey: string;
  readonly accounts: readonly BotAccountUsageItem[];
}

export interface BotNodeUsageReportResponse {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly dayKey: string;
  readonly acceptedCount: number;
  readonly reportedAt: number;
}

const checkBotAccountUsageItem: Check = v =>
  platformExact(v, {
    accountId: isAccountId,
    turnsCount: platformInteger,
    tokensUsed: platformInteger,
    searchCalls: platformInteger,
    browserPages: platformInteger,
    activeSchedules: platformInteger,
    updatedAt: platformInteger,
  });

export function parseBotNodeUsageReportRequest(value: unknown): BotNodeUsageReportRequest | null {
  return platformParseData<BotNodeUsageReportRequest>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      dayKey: isUtcDayKey,
      accounts: checkArray<BotAccountUsageItem>(checkBotAccountUsageItem, a => a.accountId, BOT_MAX_USAGE_ACCOUNTS),
    }),
  );
}

export function parseBotNodeUsageReportResponse(value: unknown): BotNodeUsageReportResponse | null {
  return platformParseData<BotNodeUsageReportResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      nodeId: isBotNodeId,
      dayKey: isUtcDayKey,
      acceptedCount: platformInteger,
      reportedAt: platformInteger,
    }),
  );
}

export interface BotNodeControlPollRequest {
  readonly afterCursor: number;
  readonly reconcileOperationIds: readonly string[];
  readonly waitMs: number;
}

export function parseBotNodeControlPollRequest(value: unknown): BotNodeControlPollRequest | null {
  return platformParseData<BotNodeControlPollRequest>(value, v =>
    platformExact(v, {
      afterCursor: platformInteger,
      reconcileOperationIds: checkArray<string>(isOperationId, id => id, 16),
      waitMs: x => platformInteger(x) && (x as number) <= BOT_CONTROL_MAX_WAIT_MS,
    }),
  );
}

export const BOT_NODE_CONTROL_ACK_STATUSES = ["applied", "failed", "unknown"] as const;
export type BotNodeControlAckStatus = (typeof BOT_NODE_CONTROL_ACK_STATUSES)[number];

export interface BotNodeControlAckRequest {
  readonly operationId: string;
  readonly status: BotNodeControlAckStatus;
  readonly resultRevision: number | null;
  readonly controlCursor: number;
  readonly error: string | null;
  readonly resultDigest: string;
}

const checkBotControlAckErrorCode: Check = v =>
  typeof v === "string" && v.length > 0 && v.length <= 128 && /^[a-z][a-z0-9/_-]+$/.test(v);

const checkBotNodeControlAckRequest: Check = v => {
  if (
    !platformExact(v, {
      operationId: isOperationId,
      status: oneOf(BOT_NODE_CONTROL_ACK_STATUSES),
      resultRevision: nullable(positiveInt),
      controlCursor: positiveInt,
      error: nullable(checkBotControlAckErrorCode),
      resultDigest: isSha256Hex,
    })
  ) {
    return false;
  }
  const a = v as BotNodeControlAckRequest;
  return (a.status === "applied") === (a.resultRevision !== null) && (a.status === "failed") === (a.error !== null);
};

export const parseBotNodeControlAckRequest = (value: unknown): BotNodeControlAckRequest | null =>
  platformParseData<BotNodeControlAckRequest>(value, checkBotNodeControlAckRequest);

export function botNodeControlAckDigestBytes(
  nodeId: string,
  desiredRevision: number,
  result: Omit<BotNodeControlAckRequest, "resultDigest">,
): Uint8Array {
  return utf8(
    botCanonicalJson({
      nodeId,
      desiredRevision,
      operationId: result.operationId,
      status: result.status,
      resultRevision: result.resultRevision,
      controlCursor: result.controlCursor,
      error: result.error,
    }),
  );
}

export type BotNodeControlDeliveryKind = "policy" | "login-revocation" | "operation";

export interface BotNodeControlDelivery {
  readonly cursor: number;
  readonly operationId: string;
  readonly kind: BotNodeControlDeliveryKind;
  readonly desiredRevision: number;
  readonly baseAppliedRevision: number;
  readonly snapshot: BotSigned<"bot-policy"> | null;
  readonly revocation: BotSigned<"bot-login-revocation"> | null;
}

export interface BotNodeControlReconciliation {
  readonly delivery: BotNodeControlDelivery;
  readonly ack: BotNodeControlAckRequest;
}

export interface BotNodeControlPollResponse {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly desiredRevision: number;
  readonly appliedRevision: number;
  readonly controlCursor: number;
  readonly restrictionPendingRevision: number | null;
  readonly deliveries: readonly BotNodeControlDelivery[];
  readonly reconciliation: readonly BotNodeControlReconciliation[];
}

const checkBotNodeControlDelivery: Check = v =>
  platformExact(v, {
    cursor: positiveInt,
    operationId: isOperationId,
    kind: oneOf(["policy", "login-revocation", "operation"]),
    desiredRevision: platformInteger,
    baseAppliedRevision: platformInteger,
    snapshot: nullable(s => checkBotSigned(s) && (s as BotSigned).purpose === "bot-policy"),
    revocation: nullable(r => checkBotSigned(r) && (r as BotSigned).purpose === "bot-login-revocation"),
  });

const checkBotNodeControlReconciliation: Check = v =>
  platformExact(v, {
    delivery: checkBotNodeControlDelivery,
    ack: checkBotNodeControlAckRequest,
  });

export const parseBotNodeControlDelivery = (value: unknown): BotNodeControlDelivery | null =>
  platformParseData<BotNodeControlDelivery>(value, checkBotNodeControlDelivery);

export function parseBotNodeControlPollResponse(value: unknown): BotNodeControlPollResponse | null {
  return platformParseData<BotNodeControlPollResponse>(value, v =>
    platformExact(v, {
      schemaVersion: literal(1),
      nodeId: isBotNodeId,
      desiredRevision: platformInteger,
      appliedRevision: platformInteger,
      controlCursor: platformInteger,
      restrictionPendingRevision: nullable(positiveInt),
      deliveries: checkArray<BotNodeControlDelivery>(checkBotNodeControlDelivery, d => String(d.cursor), 16),
      reconciliation: checkArray<BotNodeControlReconciliation>(
        checkBotNodeControlReconciliation,
        r => r.delivery.operationId,
        16,
      ),
    }),
  );
}
