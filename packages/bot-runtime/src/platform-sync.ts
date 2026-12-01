import { randomBytes, sign as cryptoSign } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  BOT_CONTROL_MAX_WAIT_MS,
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  BOT_PERSONAL_SYNC_BATCH,
  BotError,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_BOT_TRUST_KEYS_PATH,
  PLATFORM_TIME_PATH,
  advancePlatformTime,
  b64urlDecode,
  b64urlEncode,
  bootstrapBotTrust,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  botPersonalCommandSigningBytes,
  checkPlatformWindow,
  parseBotKeyset,
  parseBotNodeControlAckRequest,
  parseBotNodeControlPollResponse,
  parseBotNodeHttpChallenge,
  parseBotNodeRegisterResponse,
  parseBotNodeReportResponse,
  parseBotPersonalNodeSyncResponse,
  parseBotPushEventResponse,
  parseBotSigned,
  parsePlatformKeyset,
  parsePlatformSigned,
  platformCanonicalJson,
  rotateBotKeyset,
  verifyBotSigned,
  verifyPlatformTimeResponse,
  type BotDescriptor,
  type BotKeyset,
  type BotNodeControlAckRequest,
  type BotNodeControlDelivery,
  type BotNodeControlPollRequest,
  type BotNodeControlPollResponse,
  type BotNodeHttpSignedProof,
  type BotNodeProofPurpose,
  type BotNodeRegisterRequest,
  type BotNodeRegisterResponse,
  type BotNodeReportRequest,
  type BotNodeReportResponse,
  type BotPersonalNodeSyncRequest,
  type BotPersonalSignedCommand,
  type BotPushEventRequest,
  type BotPushEventResponse,
  type PlatformClockSample,
  type PlatformKeyset,
  type PlatformTime,
  type PlatformTimeAnchor,
  type PlatformTimeRequest,
} from "@dsh-mobile/protocol";
import {
  nodeSha256Hex,
  nodeVerifyEd25519,
  type BotAdmissionController,
  type Ed25519KeyPair,
  type PolicyApplyDiff,
} from "./admission.ts";
import { getPersonalBotTemplate, projectBotCatalog, type BotRuntimeConfig } from "./config.ts";
import type { BotLedger, PersonalBotDefinition } from "./ledger.ts";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 32_000;
const DEFAULT_POLL_WAIT_MS = 20_000;
const DEFAULT_INITIAL_RETRY_MS = 500;
const DEFAULT_MAX_RETRY_MS = 15_000;
const DEFAULT_TRUST_REFRESH_MS = 60_000;
const MAX_CONSUMED_TIME_CHALLENGES = 128;
const PERSONAL_POLICY_POLL_WAIT_MS = 4_000;
const PERSONAL_REQUEST_TIMEOUT_MS = 5_000;

export interface BotPlatformSyncOptions {
  readonly config: BotRuntimeConfig;
  readonly nodeKeyPair: Ed25519KeyPair;
  readonly ledger: BotLedger;
  readonly admission: BotAdmissionController;
  readonly runtimeVersion?: string;
  readonly pollWaitMs?: number;
  readonly initialRetryMs?: number;
  readonly maxRetryMs?: number;
  readonly trustRefreshIntervalMs?: number;
  /**
   * Optional HTTP loopback target URL (e.g. `http://127.0.0.1:8444`) used when
   * communicating with a local Gateway listener behind loopback while preserving
   * the canonical `Host` header of `config.platformOrigin`.
   */
  readonly gatewayLoopbackUrl?: string;
  readonly getWallClockMs?: () => number;
  readonly getMonotonicMs?: () => number;
  readonly onPolicyApplied?: (diff: PolicyApplyDiff) => Promise<void> | void;
  readonly onLoginRevoked?: (revocation: {
    readonly loginSessionId: string;
    readonly accountId: string;
    readonly operationId: string;
  }) => Promise<void> | void;
  readonly onPersonalDefinition?: (definition: PersonalBotDefinition) => Promise<BotDescriptor | null> | BotDescriptor | null;
  readonly onSyncError?: (error: unknown, phase: string) => void;
}

export class PlatformSyncHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? `Gateway HTTP ${status}: ${code}`);
    this.name = "PlatformSyncHttpError";
    this.status = status;
    this.code = code;
  }
}

function makeChallengeId(): string {
  return `ch_${b64urlEncode(randomBytes(16))}`;
}

function encodeHeaderJson(value: unknown): string {
  return b64urlEncode(Buffer.from(botCanonicalJson(value), "utf8"));
}

/**
 * Gateway control-plane synchronizer for a standalone `bot-runtime` node:
 * - Bootstraps & rotates `BotKeyset` (`GET /api/v1/trust/bot-keys`) and main
 *   `PlatformKeyset` (`GET /api/v1/trust/keys`) for signed time (`POST /api/v1/trust/time`).
 * - Registers node identity (`POST /api/v1/bot-nodes/register`) and reports
 *   strictly sanitized Bot catalog (`POST /api/v1/bot-nodes/report`).
 * - Runs persistent long-poll (`GET /api/v1/bot-nodes/control`) and idempotent
 *   ACK (`POST /api/v1/bot-nodes/control-acks`), always persisting policy /
 *   revocations and enforcing runtime cuts BEFORE ACKing Gateway.
 * - Exposes `publishPushEvent` (`POST /api/v1/bot-nodes/push/events`) with the
 *   same single-use challenge Ed25519 proof authentication.
 */
export class BotPlatformSync {
  readonly #config: BotRuntimeConfig;
  readonly #nodeKeyPair: Ed25519KeyPair;
  readonly #ledger: BotLedger;
  readonly #admission: BotAdmissionController;
  readonly #runtimeVersion: string;
  readonly #pollWaitMs: number;
  readonly #initialRetryMs: number;
  readonly #maxRetryMs: number;
  readonly #trustRefreshIntervalMs: number;
  readonly #gatewayLoopbackUrl: string | undefined;
  readonly #getWallClockMs: () => number;
  readonly #getMonotonicMs: () => number;
  readonly #onPolicyApplied?: BotPlatformSyncOptions["onPolicyApplied"];
  readonly #onLoginRevoked?: BotPlatformSyncOptions["onLoginRevoked"];
  readonly #onSyncError?: BotPlatformSyncOptions["onSyncError"];
  readonly #onPersonalDefinition?: BotPlatformSyncOptions["onPersonalDefinition"];

  readonly #bootId = `boot_${b64urlEncode(randomBytes(12))}`;
  readonly #consumedTimeChallenges: string[] = [];
  #timeAnchor: PlatformTimeAnchor | null = null;
  #lastTrustSyncMonotonic = -Infinity;
  #lastReportedCatalogDigest: string | null = null;
  #nodeApproved = false;
  #personalSyncUnsupported = false;
  #personalSyncInFlight: Promise<void> | null = null;
  #running = false;
  #abortController: AbortController | null = null;
  #loopPromise: Promise<void> | null = null;

  constructor(options: BotPlatformSyncOptions) {
    this.#config = options.config;
    this.#nodeKeyPair = options.nodeKeyPair;
    this.#ledger = options.ledger;
    this.#admission = options.admission;
    this.#runtimeVersion = options.runtimeVersion ?? "0.1.0-m3";
    this.#pollWaitMs = Math.max(0, Math.min(options.pollWaitMs ?? DEFAULT_POLL_WAIT_MS, BOT_CONTROL_MAX_WAIT_MS));
    this.#initialRetryMs = options.initialRetryMs ?? DEFAULT_INITIAL_RETRY_MS;
    this.#maxRetryMs = options.maxRetryMs ?? DEFAULT_MAX_RETRY_MS;
    this.#trustRefreshIntervalMs = options.trustRefreshIntervalMs ?? DEFAULT_TRUST_REFRESH_MS;
    this.#gatewayLoopbackUrl = options.gatewayLoopbackUrl;
    this.#getWallClockMs = options.getWallClockMs ?? (() => Date.now());
    this.#getMonotonicMs = options.getMonotonicMs ?? (() => Math.floor(performance.now()));
    this.#onPolicyApplied = options.onPolicyApplied;
    this.#onLoginRevoked = options.onLoginRevoked;
    this.#onSyncError = options.onSyncError;
    this.#onPersonalDefinition = options.onPersonalDefinition;
  }

  get isRunning(): boolean {
    return this.#running;
  }

  get nodeApproved(): boolean {
    return this.#nodeApproved;
  }

  private sampleClock(): PlatformClockSample {
    return {
      bootId: this.#bootId,
      monotonicMs: Math.floor(this.#getMonotonicMs()),
      wallClockMs: Math.floor(this.#getWallClockMs()),
    };
  }

  /**
   * Computes trusted platform time from the current signed anchor and monotonic clock.
   * Fails closed (`trusted: false`) before bootstrap or on clock rollback.
   */
  getTrustedTime(): PlatformTime {
    const persisted = this.#ledger.getTrustedClockHighWater();
    if (!this.#timeAnchor) {
      return { now: Math.floor(this.#getWallClockMs()), lastTrustedNow: persisted, trusted: false };
    }
    const advanced = advancePlatformTime(this.#timeAnchor, this.sampleClock(), persisted);
    if (!advanced.ok) {
      return { now: Math.floor(this.#getWallClockMs()), lastTrustedNow: persisted, trusted: false };
    }
    return advanced.value.time;
  }

  private async requestJson(opts: {
    readonly method: "GET" | "POST";
    readonly path: string;
    readonly bodyText?: string;
    readonly headers?: Record<string, string>;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<{ status: number; body: unknown }> {
    const originUrl = new URL(this.#config.platformOrigin);
    const targetBase = this.#gatewayLoopbackUrl ? new URL(this.#gatewayLoopbackUrl) : originUrl;
    if (!this.#gatewayLoopbackUrl && targetBase.protocol !== "https:") {
      throw new BotError("authority/unavailable", "platformOrigin must use HTTPS");
    }

    const reqHeaders: Record<string, string> = {
      Host: originUrl.host,
      Accept: "application/json",
      ...(opts.headers ?? {}),
    };
    let payloadBuf: Buffer | undefined;
    if (opts.bodyText !== undefined) {
      payloadBuf = Buffer.from(opts.bodyText, "utf8");
      reqHeaders["Content-Type"] = "application/json; charset=utf-8";
      reqHeaders["Content-Length"] = String(payloadBuf.byteLength);
    }

    const isHttps = targetBase.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }

      const req = requestFn(
        {
          protocol: targetBase.protocol,
          hostname: targetBase.hostname,
          port: targetBase.port ? Number(targetBase.port) : isHttps ? 443 : 80,
          method: opts.method,
          path: opts.path,
          headers: reqHeaders,
          timeout: timeoutMs,
        },
        res => {
          const status = res.statusCode ?? 0;
          // Strictly forbid HTTP redirects (fail closed against origin confusion)
          if (status >= 300 && status < 400) {
            res.resume();
            reject(new PlatformSyncHttpError(status, "authority/unavailable", "HTTP redirects are forbidden"));
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              req.destroy(new Error("response too large"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let parsed: unknown = null;
            if (raw.length > 0) {
              try {
                parsed = JSON.parse(raw);
              } catch {
                reject(new PlatformSyncHttpError(status, "authority/unavailable", "invalid JSON response"));
                return;
              }
            }
            if (status >= 200 && status < 300) {
              resolve({ status, body: parsed });
              return;
            }
            const errCode =
              parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
                ? String((parsed as { error: string }).error)
                : `http_${status}`;
            reject(new PlatformSyncHttpError(status, errCode));
          });
          res.on("error", reject);
        },
      );

      const onAbort = () => {
        req.destroy(new Error("aborted"));
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      req.on("timeout", () => {
        req.destroy(new Error("request timeout"));
      });
      req.on("error", err => {
        opts.signal?.removeEventListener("abort", onAbort);
        reject(err);
      });
      req.on("close", () => {
        opts.signal?.removeEventListener("abort", onAbort);
      });

      if (payloadBuf) req.write(payloadBuf);
      req.end();
    });
  }

  /**
   * Synchronizes both the main `PlatformKeyset` (for `/api/v1/trust/time`) and
   * the independent `BotKeyset` (`GET /api/v1/trust/bot-keys`).
   */
  async syncKeysets(signal?: AbortSignal): Promise<{ botKeyset: BotKeyset; platformKeyset: PlatformKeyset }> {
    // 1. Main PlatformKeyset for signed time verification
    const mainRes = await this.requestJson({
      method: "GET",
      path: "/api/v1/trust/keys",
      signal,
    });
    const mainEnvelope =
      mainRes.body && typeof mainRes.body === "object" && "keyset" in mainRes.body
        ? (mainRes.body as { keyset: unknown }).keyset
        : mainRes.body;
    const mainSigned = parsePlatformSigned(mainEnvelope);
    if (!mainSigned || mainSigned.purpose !== "keyset" || mainSigned.issuer !== this.#config.platformId) {
      throw new BotError("authority/unavailable", "invalid PlatformKeyset envelope");
    }
    const platformKeyset = parsePlatformKeyset(mainSigned.payload);
    if (!platformKeyset) {
      throw new BotError("authority/unavailable", "invalid PlatformKeyset payload");
    }
    this.#ledger.savePlatformKeyset(platformKeyset, Math.floor(this.#getWallClockMs()));

    // 2. Independent BotKeyset (initial bootstrap or version-by-version verified rotation)
    let trustState = this.#ledger.getBotTrustState();
    for (let step = 0; step < 32; step++) {
      const headers: Record<string, string> = {};
      if (trustState) {
        headers["x-platform-keyset-version"] = String(trustState.keyset.version);
      }
      const botRes = await this.requestJson({
        method: "GET",
        path: PLATFORM_BOT_TRUST_KEYS_PATH,
        headers,
        signal,
      });
      const botEnvelope =
        botRes.body && typeof botRes.body === "object" && "keyset" in botRes.body
          ? (botRes.body as { keyset: unknown }).keyset
          : botRes.body;
      const signed = parseBotSigned(botEnvelope);
      if (!signed || signed.purpose !== "bot-keyset" || signed.issuer !== this.#config.platformId) {
        throw new BotError("authority/unavailable", "invalid BotKeyset envelope");
      }
      const nextKeyset = parseBotKeyset(signed.payload);
      if (!nextKeyset) {
        throw new BotError("authority/unavailable", "invalid BotKeyset payload");
      }

      if (!trustState) {
        const checkTime: PlatformTime = {
          now: nextKeyset.issuedAt,
          lastTrustedNow: nextKeyset.issuedAt,
          trusted: true,
        };
        const selfCheck = verifyBotSigned(signed, {
          purpose: "bot-keyset",
          issuer: this.#config.platformId,
          audience: { kind: "platform", platformId: this.#config.platformId },
          keyset: nextKeyset,
          time: checkTime,
          verify: nodeVerifyEd25519,
        });
        if (!selfCheck.ok) {
          throw new BotError("auth/invalid", `BotKeyset bootstrap verification failed: ${selfCheck.error}`);
        }
        const bootstrapped = bootstrapBotTrust(nextKeyset);
        if (!bootstrapped) {
          throw new BotError("authority/unavailable", "failed to bootstrap BotTrustState");
        }
        this.#ledger.saveBotTrustState(bootstrapped, Math.floor(this.#getWallClockMs()));
        trustState = bootstrapped;
        break;
      }

      if (nextKeyset.version === trustState.keyset.version) {
        if (botCanonicalJson(nextKeyset) !== botCanonicalJson(trustState.keyset)) {
          throw new BotError("auth/invalid", "conflicting BotKeyset for existing version");
        }
        break;
      }

      const currentTime = this.getTrustedTime();
      const effectiveTime: PlatformTime = currentTime.trusted
        ? currentTime
        : { now: nextKeyset.issuedAt, lastTrustedNow: nextKeyset.issuedAt, trusted: true };
      const rotated = rotateBotKeyset(trustState, signed, {
        issuer: this.#config.platformId,
        audience: { kind: "platform", platformId: this.#config.platformId },
        time: effectiveTime,
        verify: nodeVerifyEd25519,
      });
      if (!rotated.ok) {
        throw new BotError(rotated.error, "BotKeyset rotation verification failed");
      }
      this.#ledger.saveBotTrustState(rotated.value, Math.floor(this.#getWallClockMs()));
      trustState = rotated.value;
    }

    if (!trustState) {
      throw new BotError("authority/unavailable", "BotKeyset not available");
    }
    return { botKeyset: trustState.keyset, platformKeyset };
  }

  /**
   * Obtains a freshly signed platform timestamp from `POST /api/v1/trust/time`,
   * verifies it against `PlatformKeyset`, updates the monotonic high-water mark
   * in `ledger.sqlite`, and returns trusted time.
   */
  async syncTrustedTime(signal?: AbortSignal): Promise<PlatformTime> {
    let platformKeyset = this.#ledger.getPlatformKeyset();
    if (!platformKeyset) {
      const synced = await this.syncKeysets(signal);
      platformKeyset = synced.platformKeyset;
    }

    const challengeId = makeChallengeId();
    const request: PlatformTimeRequest = {
      schemaVersion: 1,
      challengeId,
      nonce: b64urlEncode(randomBytes(32)),
      origin: this.#config.platformOrigin,
      audience: { kind: "platform", platformId: this.#config.platformId },
    };

    const started = this.sampleClock();
    const res = await this.requestJson({
      method: "POST",
      path: PLATFORM_TIME_PATH,
      bodyText: platformCanonicalJson(request),
      signal,
    });
    const received = this.sampleClock();

    const verified = verifyPlatformTimeResponse(res.body, {
      keyset: platformKeyset,
      issuer: this.#config.platformId,
      expected: request,
      consumedChallengeIds: this.#consumedTimeChallenges,
      transport: {
        authenticatedHttps: true,
        origin: this.#config.platformOrigin,
        redirected: false,
      },
      started,
      received,
      lastTrustedNow: this.#ledger.getTrustedClockHighWater(),
      verify: nodeVerifyEd25519,
    });
    if (!verified.ok) {
      throw new BotError("authority/unavailable", `platform time verification failed: ${verified.error}`);
    }

    this.#consumedTimeChallenges.push(verified.value.consumeChallengeId);
    while (this.#consumedTimeChallenges.length > MAX_CONSUMED_TIME_CHALLENGES) {
      this.#consumedTimeChallenges.shift();
    }

    this.#ledger.advanceTrustedClock(verified.value.anchor.trustedNow, verified.value.anchor.trustedNow);
    this.#timeAnchor = verified.value.anchor;
    this.#lastTrustSyncMonotonic = Math.floor(this.#getMonotonicMs());
    return verified.value.time;
  }

  async bootstrapTrust(signal?: AbortSignal): Promise<void> {
    await this.syncKeysets(signal);
    await this.syncTrustedTime(signal);
  }

  private async authenticatedNodeRequest(opts: {
    readonly path: string;
    readonly method: "POST" | "GET";
    readonly purpose: BotNodeProofPurpose;
    readonly body?: unknown;
    readonly poll?: BotNodeControlPollRequest;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<{ status: number; body: unknown }> {
    const isRegister = opts.purpose === "bot-node-register";
    const bodyText = opts.method === "POST" ? botCanonicalJson(opts.body) : undefined;
    const digestSource = opts.method === "GET" ? botCanonicalJson(opts.poll) : bodyText!;
    const bodyDigest = nodeSha256Hex(Buffer.from(digestSource, "utf8"));

    // 1. Obtain single-use challenge from Gateway
    const chReq = {
      path: opts.path,
      bodyDigest,
      nodeId: this.#config.nodeId,
      publicKey: isRegister ? this.#nodeKeyPair.publicKeyB64Url : null,
    };
    const chRes = await this.requestJson({
      method: "POST",
      path: PLATFORM_BOT_NODE_CHALLENGES_PATH,
      bodyText: botCanonicalJson(chReq),
      signal: opts.signal,
    }).catch(error => {
      if (opts.path === PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH && error instanceof PlatformSyncHttpError &&
          error.status === 400 && error.code === "request/invalid") {
        throw new PlatformSyncHttpError(404, "personal/sync-unsupported");
      }
      throw error;
    });
    const challenge = parseBotNodeHttpChallenge(chRes.body);
    if (
      !challenge ||
      challenge.purpose !== opts.purpose ||
      challenge.issuer !== this.#config.nodeId ||
      challenge.audience.platformId !== this.#config.platformId ||
      challenge.origin !== this.#config.platformOrigin ||
      challenge.method !== opts.method ||
      challenge.path !== opts.path ||
      challenge.bodyDigest !== bodyDigest
    ) {
      throw new BotError("auth/invalid", "Gateway returned mismatched bot-node challenge");
    }

    // 2. Sign Ed25519 node HTTP proof
    const unsigned = {
      schemaVersion: 1 as const,
      purpose: "bot-node-http-proof" as const,
      issuer: this.#config.nodeId,
      audience: { kind: "platform" as const, platformId: this.#config.platformId },
      kid: this.#nodeKeyPair.fingerprint,
      payload: {
        schemaVersion: 1 as const,
        challenge,
        keyFingerprint: this.#nodeKeyPair.fingerprint,
      },
    };
    const sig = cryptoSign(null, Buffer.from(botNodeHttpProofSigningBytes(unsigned)), this.#nodeKeyPair.privateKey);
    const proof: BotNodeHttpSignedProof = {
      ...unsigned,
      signature: b64urlEncode(sig),
    };

    const headers: Record<string, string> = {
      [BOT_NODE_PROOF_HEADER]: encodeHeaderJson(proof),
      [BOT_NODE_IDENTITY_HEADER]: encodeHeaderJson({
        nodeId: this.#config.nodeId,
        publicKey: isRegister ? this.#nodeKeyPair.publicKeyB64Url : null,
      }),
    };
    if (opts.method === "GET" && opts.poll) {
      headers[BOT_NODE_POLL_HEADER] = encodeHeaderJson(opts.poll);
    }

    return this.requestJson({
      method: opts.method,
      path: opts.path,
      bodyText,
      headers,
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
    });
  }

  async registerNode(signal?: AbortSignal): Promise<BotNodeRegisterResponse> {
    const transport = this.#config.transport ?? "public-wss";
    const defaultHost = new URL(this.#config.platformOrigin).hostname;
    const endpoint = this.#config.publicEndpoint ?? `wss://${defaultHost}/bot/v1`;
    const body: BotNodeRegisterRequest = {
      schemaVersion: 1,
      nodeId: this.#config.nodeId,
      publicKey: this.#nodeKeyPair.publicKeyB64Url,
      displayName: this.#config.nodeDisplayName ?? this.#config.nodeId,
      transport,
      endpoint,
      tlsSpkiSha256B64: this.#config.tlsSpkiSha256B64 ?? null,
      runtimeVersion: this.#runtimeVersion,
    };
    const res = await this.authenticatedNodeRequest({
      path: PLATFORM_BOT_NODE_REGISTER_PATH,
      method: "POST",
      purpose: "bot-node-register",
      body,
      signal,
    });
    const parsed = parseBotNodeRegisterResponse(res.body);
    if (!parsed) throw new BotError("authority/unavailable", "invalid bot-node register response");
    this.#nodeApproved = parsed.approval === "approved" && parsed.status === "enabled";
    return parsed;
  }

  async reportCatalog(signal?: AbortSignal, force = false): Promise<BotNodeReportResponse | null> {
    const bots = projectBotCatalog(this.#config);
    const catalogDigest = nodeSha256Hex(Buffer.from(botCanonicalJson(bots), "utf8"));
    if (!force && this.#lastReportedCatalogDigest === catalogDigest) {
      return null;
    }

    const prevRev = this.#ledger.getLastReportRevision();
    const nextRev = prevRev + 1;
    const body: BotNodeReportRequest = {
      schemaVersion: 1,
      reportRevision: nextRev,
      bots,
    };
    const res = await this.authenticatedNodeRequest({
      path: PLATFORM_BOT_NODE_REPORT_PATH,
      method: "POST",
      purpose: "bot-node-control",
      body,
      signal,
    });
    const parsed = parseBotNodeReportResponse(res.body);
    if (!parsed) throw new BotError("authority/unavailable", "invalid bot-node report response");
    this.#ledger.setLastReportRevision(parsed.reportRevision, Math.floor(this.#getWallClockMs()));
    this.#lastReportedCatalogDigest = catalogDigest;
    return parsed;
  }

  private async processDelivery(delivery: BotNodeControlDelivery, signal?: AbortSignal): Promise<void> {
    let ackStatus: BotNodeControlAckRequest["status"] = "applied";
    let ackError: string | null = null;
    let appliedPolicyDiff: PolicyApplyDiff | null = null;
    let appliedLoginRev: { readonly loginSessionId: string; readonly accountId: string; readonly operationId: string } | null = null;

    try {
      if (delivery.snapshot) {
        appliedPolicyDiff = this.#admission.applySignedPolicy(delivery.snapshot, {
          controlCursor: delivery.cursor,
        });
        const snap = delivery.snapshot.payload;
        this.#nodeApproved = snap.nodeApproval === "approved" && snap.nodeStatus === "enabled";
        if (delivery.revocation) {
          // Persist revocation metadata too (snapshot already includes active revocations)
          this.#ledger.recordLoginRevocation(delivery.revocation.payload, this.getTrustedTime().now, delivery.cursor);
          appliedLoginRev = {
            loginSessionId: delivery.revocation.payload.loginSessionId,
            accountId: delivery.revocation.payload.accountId,
            operationId: delivery.revocation.payload.operationId,
          };
        }
      } else if (delivery.revocation) {
        appliedLoginRev = this.#admission.applyLoginRevocation(delivery.revocation, {
          controlCursor: delivery.cursor,
        });
      } else {
        this.#ledger.setControlCursor(delivery.cursor, Math.floor(this.#getWallClockMs()));
      }
    } catch (error) {
      ackStatus = "failed";
      ackError = error instanceof BotError ? error.code : "internal/error";
    }

    // Enforce runtime revocation & schedule cuts BEFORE acknowledging Gateway!
    if (ackStatus === "applied") {
      if (appliedPolicyDiff) {
        await this.#onPolicyApplied?.(appliedPolicyDiff);
      }
      if (appliedLoginRev) {
        await this.#onLoginRevoked?.(appliedLoginRev);
      }
    }

    const resultFields = {
      operationId: delivery.operationId,
      status: ackStatus,
      resultRevision: ackStatus === "applied" ? delivery.desiredRevision : null,
      controlCursor: delivery.cursor,
      error: ackError,
    };
    const resultDigest = nodeSha256Hex(
      botNodeControlAckDigestBytes(this.#config.nodeId, delivery.desiredRevision, resultFields),
    );
    const ackPayload = parseBotNodeControlAckRequest({
      ...resultFields,
      resultDigest,
    });
    if (!ackPayload) {
      throw new BotError("internal/error", "failed to construct canonical control ACK");
    }

    await this.authenticatedNodeRequest({
      path: PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
      method: "POST",
      purpose: "bot-node-control-ack",
      body: ackPayload,
      signal,
    });
  }

  async pollOnce(waitMs = this.#pollWaitMs, signal?: AbortSignal): Promise<BotNodeControlPollResponse> {
    const effectiveWait = Math.max(0, Math.min(waitMs, BOT_CONTROL_MAX_WAIT_MS));
    const poll: BotNodeControlPollRequest = {
      afterCursor: this.#ledger.getControlCursor(),
      reconcileOperationIds: [],
      waitMs: effectiveWait,
    };
    const res = await this.authenticatedNodeRequest({
      path: PLATFORM_BOT_NODE_CONTROL_PATH,
      method: "GET",
      purpose: "bot-node-control",
      poll,
      signal,
      timeoutMs: Math.max(REQUEST_TIMEOUT_MS, effectiveWait + 7_000),
    });
    const parsed = parseBotNodeControlPollResponse(res.body);
    if (!parsed) {
      throw new BotError("authority/unavailable", "invalid bot-node control poll response");
    }
    for (const delivery of parsed.deliveries) {
      await this.processDelivery(delivery, signal);
    }
    return parsed;
  }

  private async processPersonalCommand(signed: BotPersonalSignedCommand, templateId: string): Promise<void> {
    const command = signed.payload;
    if (command.nodeId !== this.#config.nodeId || command.platformId !== this.#config.platformId) {
      throw new BotError("auth/invalid", "personal Bot command scope mismatch");
    }
    const time = this.getTrustedTime();
    const keyset = this.#ledger.getKeyset();
    if (!keyset || keyset.issuer !== command.platformId ||
        !checkPlatformWindow(keyset.issuedAt, keyset.expiresAt, time).ok ||
        !checkPlatformWindow(command.issuedAt, command.expiresAt, time).ok) {
      throw new BotError("auth/expired", "personal Bot command or signing keyset expired");
    }
    const key = keyset.keys.find(k => k.kid === signed.keyId);
    if (!key || key.algorithm !== "Ed25519" || !key.purposes.includes("bot-policy") ||
        time.now < key.notBefore || time.now >= key.expiresAt || key.notBefore > command.issuedAt ||
        key.expiresAt < command.expiresAt || keyset.expiresAt < command.expiresAt ||
        !nodeVerifyEd25519(b64urlDecode(key.publicKey), botPersonalCommandSigningBytes(command), b64urlDecode(signed.signature))) {
      throw new BotError("auth/invalid", "invalid personal Bot command signature or signing key");
    }

    const { schemaVersion, platformId, nodeId, operationId, botId, templateId: commandTemplateId, ownerAccountId, revision, change } = command;
    const digest = nodeSha256Hex(Buffer.from(botCanonicalJson({
      schemaVersion, platformId, nodeId, operationId, botId, templateId: commandTemplateId, ownerAccountId, revision, change,
    }), "utf8"));
    const templateAvailable = commandTemplateId === templateId &&
      getPersonalBotTemplate(this.#config)?.botId === templateId && !this.#config.bots.some(bot => bot.botId === botId);
    const definition = this.#ledger.beginPersonalOperation(command, digest, templateId, templateAvailable);
    if (!definition) return;

    let descriptor: BotDescriptor | null;
    try {
      if (!this.#onPersonalDefinition) throw new BotError("internal/error", "personal Bot runtime unavailable");
      descriptor = await this.#onPersonalDefinition(definition);
      if (definition.deleted !== (descriptor === null)) throw new BotError("internal/error", "personal Bot ACK descriptor mismatch");
    } catch (error) {
      // A deletion is already fenced by its tombstone. Keep cleanup pending for retry.
      if (definition.deleted) throw error;
      this.#ledger.finishPersonalOperation({ operationId, botId, revision, status: "failed", descriptor: null, error: "apply-failed" });
      throw error;
    }
    this.#ledger.finishPersonalOperation({ operationId, botId, revision, status: "applied", descriptor, error: null });
  }

  async syncPersonalOnce(signal?: AbortSignal): Promise<void> {
    if (!this.#config.personalBotTemplateId || this.#personalSyncUnsupported) return;
    if (this.#personalSyncInFlight) return this.#personalSyncInFlight;
    this.#personalSyncInFlight = this.exchangePersonal(this.#config.personalBotTemplateId, signal);
    try {
      await this.#personalSyncInFlight;
    } finally {
      this.#personalSyncInFlight = null;
    }
  }

  private async exchangePersonal(templateId: string, signal?: AbortSignal): Promise<void> {
    const acknowledgements = this.#ledger.listPersonalAcknowledgements(
      this.#config.platformId, this.#config.nodeId, templateId, BOT_PERSONAL_SYNC_BATCH,
    );
    const body: BotPersonalNodeSyncRequest = { schemaVersion: 1, templateId, acknowledgements };
    const timeout = AbortSignal.timeout(PERSONAL_REQUEST_TIMEOUT_MS);
    let response: { status: number; body: unknown };
    try {
      response = await this.authenticatedNodeRequest({
        path: PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
        method: "POST",
        purpose: "bot-node-control",
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (error instanceof PlatformSyncHttpError && [404, 405, 501].includes(error.status)) {
        this.#personalSyncUnsupported = true;
        return;
      }
      throw error;
    }
    const parsed = parseBotPersonalNodeSyncResponse(response.body);
    if (!parsed) throw new BotError("authority/unavailable", "invalid personal Bot node sync response");
    this.#ledger.acknowledgePersonalOperations(acknowledgements);
    for (const command of parsed.commands) {
      if (signal?.aborted) break;
      try {
        await this.processPersonalCommand(command, templateId);
      } catch (error) {
        this.#onSyncError?.(error, "personal-command");
        // Avoid letting a slow delete batch postpone subsequent policy polls.
        if (command.payload.change.type === "delete") break;
      }
    }
  }

  async publishPushEvent(
    request: BotPushEventRequest,
    signal?: AbortSignal,
  ): Promise<BotPushEventResponse> {
    const res = await this.authenticatedNodeRequest({
      path: PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
      method: "POST",
      purpose: "bot-node-push",
      body: request,
      signal,
    });
    const parsed = parseBotPushEventResponse(res.body);
    if (!parsed) {
      throw new BotError("authority/unavailable", "invalid bot-push event response");
    }
    return parsed;
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || ms <= 0) return;
    await new Promise<void>(resolve => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#abortController = new AbortController();
    const signal = this.#abortController.signal;
    this.#loopPromise = this.runLoop(signal).finally(() => {
      this.#running = false;
    });
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.#abortController?.abort();
    if (this.#loopPromise) {
      await this.#loopPromise.catch(() => {});
      this.#loopPromise = null;
    }
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    let retryMs = this.#initialRetryMs;
    let registered = false;

    while (!signal.aborted) {
      try {
        const monoNow = Math.floor(this.#getMonotonicMs());
        const needTrust =
          !this.#timeAnchor ||
          !this.#ledger.getKeyset() ||
          monoNow - this.#lastTrustSyncMonotonic >= this.#trustRefreshIntervalMs;
        if (needTrust) {
          await this.bootstrapTrust(signal);
        }

        if (!registered) {
          await this.registerNode(signal);
          registered = true;
        }

        if (this.#nodeApproved && this.#lastReportedCatalogDigest === null) {
          try {
            await this.reportCatalog(signal);
          } catch (err) {
            if (!(err instanceof PlatformSyncHttpError && err.code === "permission/denied")) {
              throw err;
            }
            this.#nodeApproved = false;
          }
        }

        const personalEnabled = this.#config.personalBotTemplateId && !this.#personalSyncUnsupported;
        const waitMs = personalEnabled ? Math.min(this.#pollWaitMs, PERSONAL_POLICY_POLL_WAIT_MS) : this.#pollWaitMs;
        const polled = await this.pollOnce(waitMs, signal);
        // If approval just transitioned via policy snapshot, report catalog immediately
        if (this.#nodeApproved && this.#lastReportedCatalogDigest === null) {
          await this.reportCatalog(signal);
        }
        if (this.#nodeApproved && personalEnabled) {
          try {
            await this.syncPersonalOnce(signal);
          } catch (error) {
            if (!signal.aborted) this.#onSyncError?.(error, "personal-sync");
          }
        }
        // If we got deliveries, immediately poll again without waiting
        if (polled.deliveries.length > 0) {
          retryMs = this.#initialRetryMs;
          continue;
        }
        retryMs = this.#initialRetryMs;
      } catch (error) {
        if (signal.aborted) break;
        this.#onSyncError?.(error, "sync-loop");
        // On failure/outage, force trust refresh once Gateway returns
        this.#lastTrustSyncMonotonic = -Infinity;
        await this.sleep(retryMs, signal);
        retryMs = Math.min(this.#maxRetryMs, retryMs * 2);
      }
    }
  }
}
