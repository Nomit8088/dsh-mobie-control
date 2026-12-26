import { randomBytes, sign as cryptoSign } from "node:crypto";
import { join } from "node:path";
import { SkillConsumer } from "@dsh-mobile/protocol/skill-consumer";
import { BotSkillInventoryCache, botManifestAllowed, botSkillAuthority, projectBotSkill } from "./managed-skills.js";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BOT_CONTROL_MAX_WAIT_MS, BOT_LOCAL_REVIEW_TTL_MS, PLATFORM_BOT_NODE_REVIEW_STATUS_PATH, parseBotLocalReviewReceipt, parseBotLocalReviewStatus, CAP_RESOURCES_V1, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, CAP_ENVIRONMENTS_V1, ENVIRONMENT_HEADER, ENVIRONMENT_NODE_LIST_PATH, isEnvironmentSummaryList, parseEnvironmentRequest, skillMethodForPath, BOT_NODE_IDENTITY_HEADER, BOT_NODE_POLL_HEADER, BOT_NODE_PROOF_HEADER, BOT_PERSONAL_SYNC_BATCH, BotError, PLATFORM_BOT_NODE_CHALLENGES_PATH, PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, PLATFORM_BOT_NODE_CONTROL_PATH, PLATFORM_BOT_NODE_DSH_LEASES_PATH, PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH, checkConfigLeaseMatchesOrdinary, parseBotDshConfigLeasePair, PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH, PLATFORM_BOT_NODE_TASK_LEASES_PATH, parseBotTaskDirectoryRequest, parseBotTaskLeaseRequest, parseBotTaskSignedDirectory, parseBotTaskSignedLease, verifyBotTaskDirectory, verifyBotTaskLease, PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, PLATFORM_BOT_NODE_REGISTER_PATH, PLATFORM_BOT_NODE_REPORT_PATH, PLATFORM_BOT_NODE_USAGE_PATH, PLATFORM_TIME_PATH, advancePlatformTime, b64urlDecode, b64urlEncode, botCanonicalJson, botNodeControlAckDigestBytes, botNodeHttpProofSigningBytes, botPersonalCommandSigningBytes, checkPlatformWindow, parseBotNodeControlAckRequest, parseBotNodeControlDelivery, parseBotNodeControlPollResponse, parseBotNodeHttpChallenge, parseBotNodeRegisterResponse, parseBotNodeReportResponse, parseBotNodeUsageReportResponse, parseBotPersonalNodeSyncResponse, parseBotGroupPushEventResponse, parseBotPushEventResponse, parseBotTaskPushCapabilitiesResponse, parseBotSigned, parseBotDshSignedLease, parsePlatformSigned, verifyPlatformSigned, platformCanonicalJson, verifyBotSigned, verifyPlatformTimeResponse, PLATFORM_BOT_NODE_OBSERVATION_PATH, parseUpgradeObservation, PLATFORM_TRUST_KEYS_PATH, applyTrustBundle, bootstrapTrust, trustEffectiveKeyset, verifyBotPersonalCommand, } from "@dsh-mobile/protocol";
import { nodeSha256Hex, nodeVerifyEd25519, } from "./admission.js";
import { utcDayKey } from "./ledger.js";
import { BOT_RUNTIME_VERSION } from "./types.js";
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 32_000;
const DEFAULT_POLL_WAIT_MS = 20_000;
const DEFAULT_INITIAL_RETRY_MS = 500;
const DEFAULT_MAX_RETRY_MS = 15_000;
const DEFAULT_TRUST_REFRESH_MS = 60_000;
const MAX_CONSUMED_TIME_CHALLENGES = 128;
const PERSONAL_POLICY_POLL_WAIT_MS = 4_000;
const PERSONAL_REQUEST_TIMEOUT_MS = 5_000;
const USAGE_REPORT_DEBOUNCE_MS = 2_000;
export class PlatformSyncHttpError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message ?? `Gateway HTTP ${status}: ${code}`);
        this.name = "PlatformSyncHttpError";
        this.status = status;
        this.code = code;
    }
}
function makeChallengeId() {
    return `ch_${b64urlEncode(randomBytes(16))}`;
}
function encodeHeaderJson(value) {
    return b64urlEncode(Buffer.from(botCanonicalJson(value), "utf8"));
}
/**
 * Gateway control-plane synchronizer for a standalone `bot-runtime` node:
 * - Follows the unified root-signed trust bundle (`GET /api/v1/trust/keys`) and signed time
 *   (`POST /api/v1/trust/time`).
 * - Registers node identity (`POST /api/v1/bot-nodes/register`) and reports
 *   strictly sanitized Bot catalog (`POST /api/v1/bot-nodes/report`).
 * - Runs persistent long-poll (`GET /api/v1/bot-nodes/control`) and idempotent
 *   ACK (`POST /api/v1/bot-nodes/control-acks`), always persisting policy /
 *   revocations and enforcing runtime cuts BEFORE ACKing Gateway.
 * - Exposes `publishPushEvent` (`POST /api/v1/bot-nodes/push/events`) with the
 *   same single-use challenge Ed25519 proof authentication.
 */
export class BotPlatformSync {
    #config;
    #nodeKeyPair;
    #ledger;
    #admission;
    #modelCatalog;
    #getNodeCapabilities;
    #getUpgradeObservation;
    #getReviewStatus;
    #reviewSupported = false;
    #reviewReport;
    #reviewPending = false;
    #lastReviewSample = 0;
    #reviewControlAt = -Infinity;
    #reviewApplied = 0;
    #reviewRestriction = 0;
    #reviewRetryAt = Infinity;
    #observationLoop;
    #runtimeVersion;
    #pollWaitMs;
    #initialRetryMs;
    #maxRetryMs;
    #trustRefreshIntervalMs;
    #gatewayLoopbackUrl;
    #getWallClockMs;
    #getMonotonicMs;
    #onPolicyApplied;
    #onLoginRevoked;
    #onSyncError;
    #onPersonalDefinition;
    #bootId = `boot_${b64urlEncode(randomBytes(12))}`;
    #consumedTimeChallenges = [];
    #timeAnchor = null;
    #lastTrustSyncMonotonic = -Infinity;
    #lastReportedCatalogDigest = null;
    #catalogReportInFlight = null;
    #catalogReportPending = false;
    #lastReportedUsageDigest = null;
    #usageDirty = false;
    #usageTimer = null;
    #nodeApproved = false;
    #personalSyncUnsupported = false;
    #groupPushUnsupported = false;
    #personalSyncInFlight = null;
    #skillConsumer;
    #skillInventory;
    #skillSync;
    #running = false;
    #registeredEpoch = null;
    #reported = false;
    #usageReports = new Set();
    #abortController = null;
    #loopPromise = null;
    get registeredEpoch() { return this.#nodeApproved ? this.#registeredEpoch : null; }
    get observationReported() { return this.#nodeApproved && this.#reported; }
    get hasBackgroundWork() {
        return !!(this.#personalSyncInFlight || this.#skillSync || this.#catalogReportInFlight || this.#usageReports.size);
    }
    constructor(options) {
        this.#config = options.config;
        this.#nodeKeyPair = options.nodeKeyPair;
        this.#ledger = options.ledger;
        this.#admission = options.admission;
        this.#modelCatalog = options.modelCatalog ?? options.admission.modelCatalog;
        this.#getNodeCapabilities = options.getNodeCapabilities ?? (() => options.admission.getNodeCapabilities());
        this.#getUpgradeObservation = options.getUpgradeObservation;
        this.#getReviewStatus = options.getReviewStatus;
        this.#runtimeVersion = options.runtimeVersion ?? BOT_RUNTIME_VERSION;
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
        if (this.#config.skills?.managedSpaces?.length) {
            this.#skillConsumer = new SkillConsumer({
                kind: "node", targetId: this.#config.nodeId, root: join(this.#config.dataDir, "managed-skills"),
                capabilities: () => [CAP_RESOURCES_V1],
                trust: () => {
                    const keyset = this.#admission.getKeyset();
                    if (!keyset)
                        throw new BotError("authority/unavailable");
                    return { keyset, issuer: this.#config.platformId, time: this.#admission.getEffectiveTime(), verify: nodeVerifyEd25519 };
                },
                request: async (method, body) => (await this.authenticatedNodeRequest({
                    method: "POST", purpose: "bot-node-control", path: `/api/v1/bot-nodes/resources/skills/${method}`,
                    body, signal: this.#abortController?.signal,
                })).body,
                authority: target => botSkillAuthority(this.#admission, target),
                available: (_target, manifest) => botManifestAllowed(manifest),
                validate: skill => { try {
                    projectBotSkill(skill);
                    return true;
                }
                catch {
                    return false;
                } },
            });
            this.#skillInventory = new BotSkillInventoryCache(this.#config.nodeId, async (body) => (await this.authenticatedNodeRequest({
                method: "POST", purpose: "bot-node-control", path: "/api/v1/bot-nodes/resources/skills/inventory",
                body, signal: this.#abortController?.signal,
            })).body);
        }
    }
    /** Skills this node's Bots may start on a computer. `unknown` until the Gateway answers, and after any failure. */
    skillInventory() {
        return this.#skillInventory?.current() ?? { state: "unknown", items: [] };
    }
    managedSkills() {
        return this.#skillConsumer?.active() ?? [];
    }
    /** Tombstones of completed removals, used to keep removed names reserved. */
    removedManagedSkills() {
        return this.#skillConsumer?.removed() ?? [];
    }
    async syncSkillsOnce() {
        if (!this.#skillConsumer)
            return;
        if (!this.#skillSync) {
            // Inventory follows every round, whatever the sync result. It never throws, so sync errors pass through unchanged.
            this.#skillSync = this.#skillConsumer.sync().then(() => { }).finally(() => this.#skillInventory?.refresh())
                .finally(() => { this.#skillSync = undefined; });
        }
        await this.#skillSync;
    }
    get isRunning() {
        return this.#running;
    }
    get nodeApproved() {
        return this.#nodeApproved;
    }
    sampleClock() {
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
    getTrustedTime() {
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
    async requestJson(opts) {
        const originUrl = new URL(this.#config.platformOrigin);
        const targetBase = this.#gatewayLoopbackUrl ? new URL(this.#gatewayLoopbackUrl) : originUrl;
        if (!this.#gatewayLoopbackUrl && targetBase.protocol !== "https:") {
            throw new BotError("authority/unavailable", "platformOrigin must use HTTPS");
        }
        const reqHeaders = {
            Host: originUrl.host,
            Accept: "application/json",
            ...(opts.headers ?? {}),
        };
        let payloadBuf;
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
            const req = requestFn({
                protocol: targetBase.protocol,
                hostname: targetBase.hostname,
                port: targetBase.port ? Number(targetBase.port) : isHttps ? 443 : 80,
                method: opts.method,
                path: opts.path,
                headers: reqHeaders,
                timeout: timeoutMs,
            }, res => {
                const status = res.statusCode ?? 0;
                // Strictly forbid HTTP redirects (fail closed against origin confusion)
                if (status >= 300 && status < 400) {
                    res.resume();
                    reject(new PlatformSyncHttpError(status, "authority/unavailable", "HTTP redirects are forbidden"));
                    return;
                }
                const chunks = [];
                let totalBytes = 0;
                res.on("data", (chunk) => {
                    totalBytes += chunk.byteLength;
                    if (totalBytes > MAX_RESPONSE_BYTES) {
                        req.destroy(new Error("response too large"));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on("end", () => {
                    const raw = Buffer.concat(chunks).toString("utf8");
                    let parsed = null;
                    if (raw.length > 0) {
                        try {
                            parsed = JSON.parse(raw);
                        }
                        catch {
                            reject(new PlatformSyncHttpError(status, "authority/unavailable", "invalid JSON response"));
                            return;
                        }
                    }
                    if (status >= 200 && status < 300) {
                        if (opts.headers?.["x-cetus-resources"] && res.headers["x-cetus-resources"] !== CAP_RESOURCES_V1) {
                            reject(new PlatformSyncHttpError(400, "resources/unsupported"));
                            return;
                        }
                        if (opts.headers?.[ENVIRONMENT_HEADER] && res.headers[ENVIRONMENT_HEADER] !== CAP_ENVIRONMENTS_V1) {
                            reject(new PlatformSyncHttpError(400, "environments/unsupported"));
                            return;
                        }
                        resolve({ status, body: parsed });
                        return;
                    }
                    const errCode = parsed && typeof parsed === "object" && typeof parsed.error === "string"
                        ? String(parsed.error)
                        : `http_${status}`;
                    reject(new PlatformSyncHttpError(status, errCode));
                });
                res.on("error", reject);
            });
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
            if (payloadBuf)
                req.write(payloadBuf);
            req.end();
        });
    }
    /**
     * Synchronizes the unified root-signed trust bundle (`GET /api/v1/trust/keys`): DSH leaf keys sign
     * platform time, Bot leaf keys sign Bot leases, policies, revocations and personal commands.
     * No trusted clock is needed, so a node that was offline past its document expiry recovers.
     */
    async syncKeysets(signal) {
        const res = await this.requestJson({ method: "GET", path: PLATFORM_TRUST_KEYS_PATH, signal });
        const current = this.#ledger.getTrustState();
        const applied = current === null
            ? bootstrapTrust(res.body, { issuer: this.#config.platformId, verify: nodeVerifyEd25519 })
            : applyTrustBundle(current, res.body, { verify: nodeVerifyEd25519 });
        if (!applied.ok) {
            throw new BotError(applied.error === "trust/key-conflict" ? "auth/invalid" : "authority/unavailable", `platform trust bundle rejected: ${applied.error}`);
        }
        if (applied.changed)
            this.#ledger.saveTrustState(applied.value, Math.floor(this.#getWallClockMs()));
        return { keyset: trustEffectiveKeyset(applied.value) };
    }
    /**
     * Obtains a freshly signed platform timestamp from `POST /api/v1/trust/time`,
     * verifies it against `PlatformKeyset`, updates the monotonic high-water mark
     * in `ledger.sqlite`, and returns trusted time.
     */
    async syncTrustedTime(signal) {
        let platformKeyset = this.#ledger.getKeyset();
        if (!platformKeyset) {
            const synced = await this.syncKeysets(signal);
            platformKeyset = synced.keyset;
        }
        const challengeId = makeChallengeId();
        const request = {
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
    async bootstrapTrust(signal) {
        await this.syncKeysets(signal);
        await this.syncTrustedTime(signal);
    }
    async authenticatedNodeRequest(opts) {
        const isRegister = opts.purpose === "bot-node-register";
        const bodyText = opts.method === "POST" ? botCanonicalJson(opts.body) : undefined;
        const digestSource = opts.method === "GET" ? botCanonicalJson(opts.poll) : bodyText;
        const bodyDigest = nodeSha256Hex(Buffer.from(digestSource, "utf8"));
        // 1. Obtain single-use challenge from Gateway
        const chReq = {
            path: opts.path,
            bodyDigest,
            nodeId: this.#config.nodeId,
            publicKey: isRegister ? this.#nodeKeyPair.publicKeyB64Url : null,
        };
        const resourceHeaders = skillMethodForPath("node", opts.path)
            ? { "x-cetus-resources": CAP_RESOURCES_V1 }
            : opts.path === ENVIRONMENT_NODE_LIST_PATH ? { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 } : {};
        const chRes = await this.requestJson({
            headers: resourceHeaders,
            method: "POST",
            path: PLATFORM_BOT_NODE_CHALLENGES_PATH,
            bodyText: botCanonicalJson(chReq),
            signal: opts.signal,
            timeoutMs: opts.timeoutMs,
        }).catch(error => {
            if (opts.path === PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH && error instanceof PlatformSyncHttpError &&
                error.status === 400 && error.code === "request/invalid") {
                throw new PlatformSyncHttpError(404, "personal/sync-unsupported");
            }
            if (opts.path === PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH && error instanceof PlatformSyncHttpError &&
                error.status === 400 && error.code === "request/invalid") {
                throw new PlatformSyncHttpError(404, "group-push/unsupported");
            }
            throw error;
        });
        const challenge = parseBotNodeHttpChallenge(chRes.body);
        if (!challenge ||
            challenge.purpose !== opts.purpose ||
            challenge.issuer !== this.#config.nodeId ||
            challenge.audience.platformId !== this.#config.platformId ||
            challenge.origin !== this.#config.platformOrigin ||
            challenge.method !== opts.method ||
            challenge.path !== opts.path ||
            challenge.bodyDigest !== bodyDigest) {
            throw new BotError("auth/invalid", "Gateway returned mismatched bot-node challenge");
        }
        opts.reauthorize?.();
        // 2. Sign Ed25519 node HTTP proof
        const unsigned = {
            schemaVersion: 1,
            purpose: "bot-node-http-proof",
            issuer: this.#config.nodeId,
            audience: { kind: "platform", platformId: this.#config.platformId },
            kid: this.#nodeKeyPair.fingerprint,
            payload: {
                schemaVersion: 1,
                challenge,
                keyFingerprint: this.#nodeKeyPair.fingerprint,
            },
        };
        const sig = cryptoSign(null, Buffer.from(botNodeHttpProofSigningBytes(unsigned)), this.#nodeKeyPair.privateKey);
        const proof = {
            ...unsigned,
            signature: b64urlEncode(sig),
        };
        const headers = {
            ...resourceHeaders,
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
    /** Read only Gateway observations. No host connection, dispatch lease or cached fallback. */
    async listEnvironments(session, input, signal) {
        const filter = parseEnvironmentRequest("list", input);
        if (!filter?.hostId)
            throw new BotError("permission/denied");
        const { nodeId, accountId, botId, scope, context } = session;
        const spaceId = context.managedSkillSpaceId;
        const authorize = () => {
            signal.throwIfAborted();
            const access = this.#admission.checkRuntimeAccess(session);
            if (!access.allowed || session.groupScope || nodeId !== this.#config.nodeId || access.policy.nodeId !== nodeId
                || [scope, context].some(actor => actor.nodeId !== nodeId || actor.accountId !== accountId || actor.botId !== botId)
                || scope.botGrantEpoch !== session.authEpoch.botGrant || scope.permissions.dshDispatch !== true || !context.dshDispatch
                || !context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH) || !context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS)
                || !spaceId || context.managedSkillSpaceId !== spaceId || this.#admission.managedSkillSpace(accountId, botId)?.spaceId !== spaceId) {
                throw new BotError("permission/denied");
            }
            const account = this.#admission.getAccountPolicy(access.policy, accountId);
            const host = account?.dshHosts?.find(h => h.hostId === filter.hostId);
            const settings = this.#ledger.getDshDispatchSettings(botId, accountId);
            if (!settings.enabled || !host || account?.status !== "enabled" || account.accountId !== accountId
                || account.permissions.dshDispatch !== true || account.policyRevision !== scope.accountPolicyRevision) {
                throw new BotError("permission/denied");
            }
            return { grantEpoch: host.grantEpoch, switchRevision: settings.revision, policyRevision: access.policy.policyRevision };
        };
        const original = authorize();
        const reauthorize = () => {
            const live = authorize();
            if (live.grantEpoch !== original.grantEpoch || live.switchRevision !== original.switchRevision
                || live.policyRevision !== original.policyRevision)
                throw new BotError("dsh/target-changed");
        };
        const body = parseEnvironmentRequest("nodeList", { ...filter, accountId, botId, spaceId, grantEpoch: original.grantEpoch });
        if (!body)
            throw new BotError("permission/denied");
        const response = await this.authenticatedNodeRequest({ path: ENVIRONMENT_NODE_LIST_PATH, method: "POST",
            purpose: "bot-node-control", body, signal, reauthorize, timeoutMs: 4_000 }).catch(error => {
            signal.throwIfAborted();
            if (error instanceof PlatformSyncHttpError && error.status === 403)
                throw new BotError("permission/denied");
            throw new BotError("capability/unavailable");
        });
        reauthorize();
        if (!isEnvironmentSummaryList(response.body) || response.body.items.length > (filter.limit ?? 20)
            || response.body.items.some(item => filter.projectId && item.projectId !== filter.projectId)) {
            throw new BotError("capability/unavailable");
        }
        return response.body;
    }
    async taskAuthority(body, signal, reauthorize) {
        signal.throwIfAborted();
        reauthorize();
        const path = "purpose" in body ? PLATFORM_BOT_NODE_TASK_LEASES_PATH : PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH;
        const response = await this.authenticatedNodeRequest({ path, method: "POST", purpose: "bot-node-control",
            body, signal, reauthorize, timeoutMs: 4_000 }).catch(error => {
            signal.throwIfAborted();
            if (error instanceof BotError)
                throw error;
            if (error instanceof PlatformSyncHttpError && (error.status === 403 || error.status === 409))
                throw new BotError("dsh/target-changed");
            throw new BotError("dsh/unavailable");
        });
        const kid = ("purpose" in body ? parseBotTaskSignedLease : parseBotTaskSignedDirectory)(response.body)?.kid;
        if (!kid)
            throw new BotError("auth/invalid");
        let keyset = this.#ledger.getKeyset();
        if (!keyset?.keys.some(key => key.kid === kid))
            keyset = (await this.syncKeysets(signal)).keyset;
        signal.throwIfAborted();
        reauthorize();
        return { signed: response.body, ctx: { issuer: this.#config.platformId, keyset, time: this.getTrustedTime(), verify: nodeVerifyEd25519,
                hostId: body.hostId, accountId: body.accountId, grantEpoch: body.grantEpoch, nodeId: this.#config.nodeId,
                nodeKeyFingerprint: this.#nodeKeyPair.fingerprint } };
    }
    async taskDirectory(input, signal, reauthorize) {
        const body = parseBotTaskDirectoryRequest(input);
        if (!body)
            throw new BotError("permission/denied");
        const { signed, ctx } = await this.taskAuthority(body, signal, reauthorize);
        const directory = parseBotTaskSignedDirectory(signed);
        if (!directory || !verifyBotTaskDirectory(directory, ctx))
            throw new BotError("auth/invalid");
        return directory;
    }
    async issueTaskLease(input, signal, reauthorize) {
        const body = parseBotTaskLeaseRequest(input);
        if (!body)
            throw new BotError("permission/denied");
        const { signed, ctx } = await this.taskAuthority(body, signal, reauthorize);
        const lease = parseBotTaskSignedLease(signed);
        const p = verifyBotTaskLease(lease, ctx);
        if (!lease || !p || p.purpose !== body.purpose || p.taskId !== body.taskId || p.scopeDigest !== body.scopeDigest
            || p.policyRevision !== body.policyRevision || p.tailnetEndpoint !== body.tailnetEndpoint || p.tlsSpkiSha256B64 !== body.tlsSpkiSha256B64
            || platformCanonicalJson(p.requestedCaps) !== platformCanonicalJson(body.requestedCaps))
            throw new BotError("auth/invalid");
        return lease;
    }
    async issueDshLease(body, signal) {
        const response = await this.authenticatedNodeRequest({ path: PLATFORM_BOT_NODE_DSH_LEASES_PATH,
            method: "POST", purpose: "bot-node-control", body, signal, timeoutMs: 10_000 }).catch(error => {
            signal.throwIfAborted();
            if (error instanceof PlatformSyncHttpError) {
                console.warn(JSON.stringify({ component: "bot-dsh-lease", stage: "http", hostId: body.hostId,
                    accountId: body.accountId, outcome: "rejected", status: error.status, code: error.code }));
            }
            else if (error instanceof BotError) {
                console.warn(JSON.stringify({ component: "bot-dsh-lease", stage: "node-auth", hostId: body.hostId,
                    accountId: body.accountId, outcome: "rejected", code: error.code }));
            }
            else {
                const msg = error instanceof Error ? error.message : "";
                const reason = /timeout/i.test(msg) ? "timeout" : /abort/i.test(msg) ? "aborted"
                    : error instanceof Error ? error.name : "unknown";
                console.warn(JSON.stringify({ component: "bot-dsh-lease", stage: "transport", hostId: body.hostId,
                    accountId: body.accountId, outcome: "error", reason }));
            }
            if (error instanceof PlatformSyncHttpError && (error.status === 403 || error.status === 409)) {
                throw new BotError("dsh/target-changed");
            }
            throw new BotError("dsh/unavailable");
        });
        const lease = parseBotDshSignedLease(response.body);
        if (!lease) {
            const raw = response.body && typeof response.body === "object" && !Array.isArray(response.body)
                ? response.body : null;
            const rawAudience = raw?.audience && typeof raw.audience === "object" && !Array.isArray(raw.audience)
                ? raw.audience : null;
            console.warn(JSON.stringify({
                component: "bot-dsh-lease",
                stage: "parse-lease",
                hostId: body.hostId,
                accountId: body.accountId,
                status: response.status,
                outcome: "auth-invalid",
                kid: typeof raw?.kid === "string" ? raw.kid : null,
                issuer: typeof raw?.issuer === "string" ? raw.issuer : null,
                purpose: typeof raw?.purpose === "string" ? raw.purpose : null,
                audienceKind: typeof rawAudience?.kind === "string" ? rawAudience.kind : null,
                audienceHostId: typeof rawAudience?.hostId === "string" ? rawAudience.hostId : null,
            }));
            throw new BotError("auth/invalid");
        }
        const derivedHostId = `h_${nodeSha256Hex(b64urlDecode(lease.payload.hostPublicKey)).slice(0, 32)}`;
        const checks = {
            accountMatch: lease.payload.accountId === body.accountId,
            hostMatch: lease.payload.hostId === body.hostId,
            grantEpochMatch: lease.payload.botHostGrantEpoch === body.grantEpoch,
            nodeIdMatch: lease.payload.nodeId === this.#config.nodeId,
            nodeKeyFingerprintMatch: lease.payload.nodeKeyFingerprint === this.#nodeKeyPair.fingerprint,
            hostPublicKeyMatchesHostId: derivedHostId === body.hostId,
        };
        if (!checks.accountMatch || !checks.hostMatch || !checks.grantEpochMatch
            || !checks.nodeIdMatch || !checks.nodeKeyFingerprintMatch || !checks.hostPublicKeyMatchesHostId) {
            console.warn(JSON.stringify({
                component: "bot-dsh-lease",
                stage: "payload-mismatch",
                hostId: body.hostId,
                accountId: body.accountId,
                status: response.status,
                outcome: "auth-invalid",
                kid: lease.kid,
                issuer: lease.issuer,
                audienceKind: lease.audience.kind,
                audienceHostId: lease.audience.kind === "host" ? lease.audience.hostId : null,
                payloadHostId: lease.payload.hostId,
                payloadAccountId: lease.payload.accountId,
                payloadNodeId: lease.payload.nodeId,
                payloadGrantEpoch: lease.payload.botHostGrantEpoch,
                payloadPolicyRevision: lease.payload.policyRevision ?? null,
                derivedHostId,
                checks,
            }));
            throw new BotError("auth/invalid");
        }
        let keyset = this.#ledger.getKeyset();
        const hadKidBeforeSync = Boolean(keyset?.keys.some(key => key.kid === lease.kid));
        if (!keyset || !hadKidBeforeSync)
            keyset = (await this.syncKeysets(signal)).keyset;
        const hasKidAfterSync = Boolean(keyset?.keys.some(key => key.kid === lease.kid));
        const trustedTime = this.getTrustedTime();
        const timeWindow = checkPlatformWindow(lease.payload.issuedAt, lease.payload.expiresAt, trustedTime);
        const verified = verifyPlatformSigned(lease, { purpose: "bot-dsh-lease", issuer: this.#config.platformId,
            audience: { kind: "host", hostId: body.hostId }, keyset, time: trustedTime, verify: nodeVerifyEd25519 });
        if (!verified.ok) {
            console.warn(JSON.stringify({
                component: "bot-dsh-lease",
                stage: "verify-signed",
                hostId: body.hostId,
                accountId: body.accountId,
                status: response.status,
                outcome: "auth-invalid",
                kid: lease.kid,
                issuer: lease.issuer,
                audienceKind: lease.audience.kind,
                audienceHostId: lease.audience.kind === "host" ? lease.audience.hostId : null,
                payloadHostId: lease.payload.hostId,
                payloadAccountId: lease.payload.accountId,
                payloadNodeId: lease.payload.nodeId,
                payloadGrantEpoch: lease.payload.botHostGrantEpoch,
                payloadPolicyRevision: lease.payload.policyRevision ?? null,
                timeTrusted: trustedTime.trusted,
                timeWindowOk: timeWindow.ok,
                timeWindowError: timeWindow.ok ? null : timeWindow.error,
                hadKidBeforeSync,
                hasKidAfterSync,
                verifyError: verified.error,
            }));
            throw new BotError("auth/invalid");
        }
        return lease;
    }
    /**
     * Request a paired ordinary + config lease in one Gateway authorization snapshot.
     * Both signatures and cross-lease digest bindings are verified before returning.
     */
    async issueDshConfigLeasePair(body, signal) {
        const response = await this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH,
            method: "POST",
            purpose: "bot-node-control",
            body,
            signal,
            timeoutMs: 10_000,
        }).catch(error => {
            signal.throwIfAborted();
            if (error instanceof PlatformSyncHttpError && (error.status === 403 || error.status === 409)) {
                throw new BotError("dsh/target-changed");
            }
            throw new BotError("dsh/unavailable");
        });
        const pair = parseBotDshConfigLeasePair(response.body);
        if (!pair)
            throw new BotError("auth/invalid");
        const { lease, configLease } = pair;
        const derivedHostId = `h_${nodeSha256Hex(b64urlDecode(lease.payload.hostPublicKey)).slice(0, 32)}`;
        const ordinaryDigest = nodeSha256Hex(Buffer.from(platformCanonicalJson(lease)));
        if (!checkConfigLeaseMatchesOrdinary(lease, configLease, ordinaryDigest)
            || lease.payload.accountId !== body.accountId
            || lease.payload.hostId !== body.hostId
            || lease.payload.botHostGrantEpoch !== body.grantEpoch
            || lease.payload.nodeId !== this.#config.nodeId
            || lease.payload.nodeKeyFingerprint !== this.#nodeKeyPair.fingerprint
            || derivedHostId !== body.hostId
            || configLease.payload.botId !== body.botId
            || configLease.payload.route !== body.route
            || body.requestedCaps.some(cap => !configLease.payload.allowedMethods.includes(cap))) {
            throw new BotError("auth/invalid");
        }
        let keyset = this.#ledger.getKeyset();
        if (!keyset || !keyset.keys.some(k => k.kid === lease.kid) || !keyset.keys.some(k => k.kid === configLease.kid)) {
            keyset = (await this.syncKeysets(signal)).keyset;
        }
        const trustedTime = this.getTrustedTime();
        const ordOk = verifyPlatformSigned(lease, {
            purpose: "bot-dsh-lease",
            issuer: this.#config.platformId,
            audience: { kind: "host", hostId: body.hostId },
            keyset,
            time: trustedTime,
            verify: nodeVerifyEd25519,
        });
        const cfgOk = verifyPlatformSigned(configLease, {
            purpose: "bot-dsh-config-lease",
            issuer: this.#config.platformId,
            audience: { kind: "host", hostId: body.hostId },
            keyset,
            time: trustedTime,
            verify: nodeVerifyEd25519,
        });
        if (!ordOk.ok || !cfgOk.ok)
            throw new BotError("auth/invalid");
        return pair;
    }
    async registerNode(signal) {
        const transport = this.#config.transport ?? "public-wss";
        const defaultHost = new URL(this.#config.platformOrigin).hostname;
        const endpoint = this.#config.publicEndpoint ?? `wss://${defaultHost}/bot/v1`;
        const body = {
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
        if (!parsed || parsed.nodeId !== body.nodeId || parsed.publicKey !== body.publicKey || parsed.keyFingerprint !== this.#nodeKeyPair.fingerprint) {
            throw new BotError("authority/unavailable", "invalid bot-node register response");
        }
        this.#nodeApproved = parsed.approval === "approved" && parsed.status === "enabled";
        this.#registeredEpoch = parsed.nodeEpoch;
        this.#lastReportedCatalogDigest = null;
        this.#reviewSupported = false;
        this.#reviewControlAt = -Infinity;
        this.#reviewRestriction = 0;
        this.#reviewApplied = 0;
        this.#reported = false;
        return parsed;
    }
    async observeRuntime(signal) {
        while (this.#getUpgradeObservation && this.#nodeApproved && !signal.aborted) {
            let delay = 30_000;
            try {
                const body = parseUpgradeObservation(this.#getUpgradeObservation(), "bot-runtime");
                if (!body)
                    throw new BotError("protocol/args-invalid");
                const result = await this.authenticatedNodeRequest({
                    path: PLATFORM_BOT_NODE_OBSERVATION_PATH, method: "POST", purpose: "bot-node-control",
                    body, signal, timeoutMs: 5_000,
                });
                if (!Number.isSafeInteger(result.body?.reportedAt)) {
                    throw new BotError("authority/unavailable", "invalid bot-node observation response");
                }
                this.#reported = body.health === "healthy" && !!body.actualReference;
            }
            catch (error) {
                // Older Gateways may reject the new path before issuing a challenge.
                if (error instanceof PlatformSyncHttpError && ([404, 405, 501].includes(error.status)
                    || (error.status === 400 && error.code === "request/invalid")))
                    delay = 15 * 60_000;
                else if (!signal.aborted)
                    this.#onSyncError?.(error, "runtime-observation");
            }
            await this.sleep(delay, signal);
        }
    }
    reviewControlCurrent(policy) {
        const elapsed = this.#getMonotonicMs() - this.#reviewControlAt;
        return this.#reviewSupported && policy.nodeId === this.#config.nodeId && policy.nodeEpoch === this.registeredEpoch
            && elapsed >= 0 && elapsed < BOT_LOCAL_REVIEW_TTL_MS && policy.policyRevision >= this.#reviewRestriction
            && policy.policyRevision === this.#reviewApplied;
    }
    triggerReviewReport() {
        if (!this.#running || !this.#reviewSupported || !this.#getReviewStatus || !this.registeredEpoch)
            return;
        if (this.#reviewReport) {
            this.#reviewPending = true;
            return;
        }
        const signal = this.#abortController?.signal;
        this.#reviewReport = this.reportReviewStatus(signal).catch(error => {
            if (!signal?.aborted)
                this.#onSyncError?.(error, "review-status");
        }).finally(() => {
            this.#reviewReport = undefined;
            if (this.#reviewPending) {
                this.#reviewPending = false;
                this.triggerReviewReport();
            }
        });
    }
    async reportReviewStatus(signal) {
        const time = this.getTrustedTime(), epoch = this.registeredEpoch;
        if (!time.trusted || !epoch || !this.#reviewSupported)
            return;
        const sampledAt = Math.max(time.now, this.#lastReviewSample + 1);
        const body = parseBotLocalReviewStatus(this.#getReviewStatus?.(epoch, sampledAt));
        if (!body || body.nodeEpoch !== epoch || body.sampledAt !== sampledAt)
            throw new BotError("protocol/args-invalid");
        this.#lastReviewSample = sampledAt;
        const res = await this.authenticatedNodeRequest({ path: PLATFORM_BOT_NODE_REVIEW_STATUS_PATH, method: "POST",
            purpose: "bot-node-control", body, signal, timeoutMs: 5_000 });
        if (!parseBotLocalReviewReceipt(res.body))
            throw new BotError("authority/unavailable", "invalid review receipt");
    }
    async reportCatalog(signal, force = false) {
        if (this.#catalogReportInFlight) {
            this.#catalogReportPending = true;
            return this.#catalogReportInFlight;
        }
        const reportPromise = this.reportCatalogOnce(signal, force);
        this.#catalogReportInFlight = reportPromise;
        try {
            return await reportPromise;
        }
        finally {
            this.#catalogReportInFlight = null;
            if (this.#catalogReportPending && this.#running && this.#nodeApproved && !this.#abortController?.signal.aborted) {
                this.#catalogReportPending = false;
                void this.reportCatalog(this.#abortController?.signal).catch(err => {
                    if (!this.#abortController?.signal.aborted)
                        this.#onSyncError?.(err, "catalog-report");
                });
            }
            else {
                this.#catalogReportPending = false;
            }
        }
    }
    async reportCatalogOnce(signal, force = false) {
        const capabilities = this.#getNodeCapabilities();
        const models = this.#modelCatalog.listModels();
        const catalogDigest = nodeSha256Hex(Buffer.from(botCanonicalJson({ capabilities, models }), "utf8"));
        if (!force && this.#lastReportedCatalogDigest === catalogDigest && this.#getMonotonicMs() < this.#reviewRetryAt) {
            return null;
        }
        const prevRev = this.#ledger.getLastReportRevision();
        const nextRev = prevRev + 1;
        const body = {
            schemaVersion: 1,
            reportRevision: nextRev,
            capabilities,
            models,
        };
        const report = (reportBody) => this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_REPORT_PATH,
            method: "POST",
            purpose: "bot-node-control",
            body: reportBody,
            signal,
        });
        // Older Gateways validate exact records. Remove one extension at a time only on schema rejection.
        const offered = { ...capabilities };
        let res;
        for (;;) {
            try {
                res = await report({ ...body, capabilities: { ...offered } });
                break;
            }
            catch (error) {
                if (!(error instanceof PlatformSyncHttpError) || error.status !== 400 || error.code !== "request/invalid")
                    throw error;
                if (offered.localReview)
                    delete offered.localReview;
                else if (offered.multiUserGroups !== undefined)
                    delete offered.multiUserGroups;
                else
                    throw error;
            }
        }
        const parsed = parseBotNodeReportResponse(res.body);
        if (!parsed || parsed.nodeId !== this.#config.nodeId || parsed.reportRevision !== nextRev || parsed.acceptedCount !== models.length) {
            throw new BotError("authority/unavailable", "invalid bot-node report response");
        }
        const first = !this.#reviewSupported && offered.localReview;
        this.#reviewSupported = offered.localReview === true;
        this.#reviewRetryAt = capabilities.localReview && !offered.localReview ? this.#getMonotonicMs() + 15 * 60_000 : Infinity;
        if (first)
            this.triggerReviewReport();
        this.#ledger.setLastReportRevision(parsed.reportRevision, Math.floor(this.#getWallClockMs()));
        this.#lastReportedCatalogDigest = catalogDigest;
        return parsed;
    }
    /**
     * Notifies the synchronizer that the local model pool or node capabilities changed
     * (for example after a periodic Magpie `/v1/models` refresh) and schedules an immediate re-report.
     */
    triggerCatalogReport() {
        this.#lastReportedCatalogDigest = null;
        if (this.#running && this.#nodeApproved) {
            void this.reportCatalog(this.#abortController?.signal).catch(err => {
                if (!this.#abortController?.signal.aborted) {
                    this.#onSyncError?.(err, "catalog-report");
                }
            });
        }
    }
    /**
     * Reports today's UTC sanitized account usage counters to Gateway for display in the console.
     * Contains strictly numeric counts — zero conversation text, prompts, URLs, or model outputs.
     */
    async reportUsage(signal, force = false) {
        const trusted = this.getTrustedTime();
        const now = trusted.trusted ? trusted.now : Math.floor(this.#getWallClockMs());
        const dayKey = utcDayKey(now);
        const accounts = this.#ledger.listAccountDailyUsageForDay(dayKey, now);
        const digestPayload = {
            dayKey,
            accounts: accounts.map(a => ({
                accountId: a.accountId,
                turnsCount: a.turnsCount,
                tokensUsed: a.tokensUsed,
                searchCalls: a.searchCalls,
                browserPages: a.browserPages,
                activeSchedules: a.activeSchedules,
            })),
        };
        const usageDigest = nodeSha256Hex(Buffer.from(botCanonicalJson(digestPayload), "utf8"));
        if (!force && this.#lastReportedUsageDigest === usageDigest) {
            this.#usageDirty = false;
            return null;
        }
        const body = {
            schemaVersion: 1,
            dayKey,
            accounts,
        };
        const res = await this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_USAGE_PATH,
            method: "POST",
            purpose: "bot-node-control",
            body,
            signal,
        });
        const parsed = parseBotNodeUsageReportResponse(res.body);
        if (!parsed)
            throw new BotError("authority/unavailable", "invalid bot-node usage report response");
        this.#lastReportedUsageDigest = usageDigest;
        this.#usageDirty = false;
        return parsed;
    }
    scheduleUsageReport() {
        this.#usageDirty = true;
        if (!this.#running || !this.#nodeApproved || this.#usageTimer)
            return;
        this.#usageTimer = setTimeout(() => {
            this.#usageTimer = null;
            if (!this.#running || !this.#nodeApproved)
                return;
            const report = this.reportUsage(this.#abortController?.signal).catch(err => {
                if (!this.#abortController?.signal.aborted) {
                    this.#onSyncError?.(err, "usage-report");
                }
            }).finally(() => { this.#usageReports.delete(report); });
            this.#usageReports.add(report);
        }, USAGE_REPORT_DEBOUNCE_MS);
        this.#usageTimer.unref?.();
    }
    async processDelivery(delivery, signal) {
        let ackStatus = "applied";
        let ackError = null;
        let appliedPolicyDiff = null;
        let appliedLoginRev = null;
        try {
            if (delivery.snapshot) {
                appliedPolicyDiff = this.#admission.applySignedPolicy(delivery.snapshot, {
                    controlCursor: delivery.cursor,
                });
                const snap = delivery.snapshot.payload;
                this.#nodeApproved = snap.nodeApproval === "approved" && snap.nodeStatus === "enabled";
                if (this.#registeredEpoch !== snap.nodeEpoch) {
                    this.#registeredEpoch = snap.nodeEpoch;
                    this.#lastReportedCatalogDigest = null;
                    this.#reviewSupported = false;
                    this.#reviewRestriction = 0;
                }
                if (delivery.revocation) {
                    // Persist revocation metadata too (snapshot already includes active revocations)
                    this.#ledger.recordLoginRevocation(delivery.revocation.payload, this.getTrustedTime().now, delivery.cursor);
                    appliedLoginRev = {
                        loginSessionId: delivery.revocation.payload.loginSessionId,
                        accountId: delivery.revocation.payload.accountId,
                        operationId: delivery.revocation.payload.operationId,
                    };
                }
            }
            else if (delivery.revocation) {
                appliedLoginRev = this.#admission.applyLoginRevocation(delivery.revocation, {
                    controlCursor: delivery.cursor,
                });
            }
            else {
                this.#ledger.setControlCursor(delivery.cursor, Math.floor(this.#getWallClockMs()));
            }
        }
        catch (error) {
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
        const resultDigest = nodeSha256Hex(botNodeControlAckDigestBytes(this.#config.nodeId, delivery.desiredRevision, resultFields));
        const ackPayload = parseBotNodeControlAckRequest({
            ...resultFields,
            resultDigest,
        });
        if (!ackPayload) {
            throw new BotError("internal/error", "failed to construct canonical control ACK");
        }
        const receipt = await this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
            method: "POST",
            purpose: "bot-node-control-ack",
            body: ackPayload,
            signal,
        });
        if (delivery.snapshot?.payload.localReview && ackStatus === "applied") {
            const value = receipt.body;
            const confirmed = parseBotNodeControlDelivery(value?.delivery);
            const ack = parseBotNodeControlAckRequest(value?.ack);
            if (!confirmed || !ack || botCanonicalJson(ack) !== botCanonicalJson(ackPayload)
                || confirmed.cursor !== delivery.cursor || confirmed.operationId !== delivery.operationId
                || confirmed.desiredRevision !== delivery.snapshot.payload.policyRevision
                || confirmed.snapshot?.signature !== delivery.snapshot.signature) {
                throw new BotError("authority/unavailable", "invalid local review policy receipt");
            }
        }
        return ackStatus === "applied";
    }
    async pollOnce(waitMs = this.#pollWaitMs, signal) {
        const effectiveWait = Math.max(0, Math.min(waitMs, BOT_CONTROL_MAX_WAIT_MS));
        const poll = {
            afterCursor: this.#ledger.getControlCursor(),
            reconcileOperationIds: [],
            waitMs: effectiveWait,
        };
        const fetchControl = (afterCursor) => this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_CONTROL_PATH,
            method: "GET",
            purpose: "bot-node-control",
            poll: { ...poll, afterCursor },
            signal,
            timeoutMs: Math.max(REQUEST_TIMEOUT_MS, effectiveWait + 7_000),
        });
        const res = await fetchControl(poll.afterCursor).catch(error => {
            if (!poll.afterCursor || !(error instanceof PlatformSyncHttpError) || error.status !== 409 || error.code !== "revision/conflict")
                throw error;
            // The snapshot and cursor commit locally before ACK. On a lost ACK let the Gateway
            // redeliver its first unconsumed operation. Neither side moves its cursor backwards.
            this.#reviewControlAt = -Infinity;
            return fetchControl(0);
        });
        const parsed = parseBotNodeControlPollResponse(res.body);
        if (!parsed || parsed.nodeId !== this.#config.nodeId) {
            throw new BotError("authority/unavailable", "invalid bot-node control poll response");
        }
        this.#admission.observeSharedRestriction(parsed.restrictionPendingRevision);
        this.#reviewRestriction = Math.max(this.#reviewRestriction, parsed.restrictionPendingRevision ?? 0);
        let applied = parsed.appliedRevision;
        if (parsed.deliveries.length)
            this.#reviewControlAt = -Infinity;
        for (const delivery of parsed.deliveries) {
            if (await this.processDelivery(delivery, signal) && delivery.snapshot)
                applied = delivery.snapshot.payload.policyRevision;
        }
        // A cumulative policy can be withheld after downgrade. Never use its predecessor while draining old cursors.
        this.#reviewApplied = applied === parsed.desiredRevision ? applied : 0;
        this.#reviewControlAt = this.#getMonotonicMs();
        return parsed;
    }
    async processPersonalCommand(signed) {
        const command = signed.payload;
        if (command.nodeId !== this.#config.nodeId || command.platformId !== this.#config.platformId) {
            throw new BotError("auth/invalid", "personal Bot command scope mismatch");
        }
        const time = this.getTrustedTime();
        const keyset = this.#ledger.getKeyset();
        if (!keyset)
            throw new BotError("authority/unavailable", "platform trust not bootstrapped");
        const verified = verifyBotPersonalCommand(signed, { keyset, issuer: this.#config.platformId, time, verify: nodeVerifyEd25519 });
        if (!verified.ok) {
            throw new BotError(verified.error === "auth/invalid" ? "auth/invalid" : "auth/expired", "invalid personal Bot command signature, signing key or freshness");
        }
        const { schemaVersion, platformId, nodeId, operationId, botId, ownerAccountId, revision, change } = command;
        const digest = nodeSha256Hex(Buffer.from(botCanonicalJson({
            schemaVersion, platformId, nodeId, operationId, botId, ownerAccountId, revision, change,
        }), "utf8"));
        const definition = this.#ledger.beginPersonalOperation(command, digest);
        if (!definition)
            return;
        let descriptor;
        try {
            if (!this.#onPersonalDefinition)
                throw new BotError("internal/error", "personal Bot runtime unavailable");
            descriptor = await this.#onPersonalDefinition(definition);
            if (definition.deleted !== (descriptor === null))
                throw new BotError("internal/error", "personal Bot ACK descriptor mismatch");
        }
        catch (error) {
            // A deletion is already fenced by its tombstone. Keep cleanup pending for retry.
            if (definition.deleted)
                throw error;
            this.#ledger.finishPersonalOperation({ operationId, botId, revision, status: "failed", descriptor: null, error: "apply-failed" });
            throw error;
        }
        this.#ledger.finishPersonalOperation({ operationId, botId, revision, status: "applied", descriptor, error: null });
    }
    async syncPersonalOnce(signal) {
        if (this.#personalSyncUnsupported)
            return;
        if (this.#personalSyncInFlight)
            return this.#personalSyncInFlight;
        this.#personalSyncInFlight = this.exchangePersonal(signal);
        try {
            await this.#personalSyncInFlight;
        }
        finally {
            this.#personalSyncInFlight = null;
        }
    }
    async exchangePersonal(signal) {
        const acknowledgements = this.#ledger.listPersonalAcknowledgements(this.#config.platformId, this.#config.nodeId, BOT_PERSONAL_SYNC_BATCH);
        const body = { schemaVersion: 1, acknowledgements };
        const timeout = AbortSignal.timeout(PERSONAL_REQUEST_TIMEOUT_MS);
        let response;
        try {
            response = await this.authenticatedNodeRequest({
                path: PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
                method: "POST",
                purpose: "bot-node-control",
                body,
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
        }
        catch (error) {
            if (error instanceof PlatformSyncHttpError && [404, 405, 501].includes(error.status)) {
                this.#personalSyncUnsupported = true;
                return;
            }
            throw error;
        }
        const parsed = parseBotPersonalNodeSyncResponse(response.body);
        if (!parsed)
            throw new BotError("authority/unavailable", "invalid personal Bot node sync response");
        this.#ledger.acknowledgePersonalOperations(acknowledgements);
        for (const command of parsed.commands) {
            if (signal?.aborted)
                break;
            try {
                await this.processPersonalCommand(command);
            }
            catch (error) {
                this.#onSyncError?.(error, "personal-command");
                // Avoid letting a slow delete batch postpone subsequent policy polls.
                if (command.payload.change.type === "delete")
                    break;
            }
        }
    }
    async taskPushCapabilities(request, signal) {
        const response = await this.authenticatedNodeRequest({
            path: PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, method: "POST", purpose: "bot-node-push", body: request, signal,
        }).catch(error => {
            // An old Gateway only recognizes publish/revoke on this endpoint.
            if (error instanceof PlatformSyncHttpError && error.status === 400 && error.code === "request/invalid")
                return null;
            throw error;
        });
        if (!response)
            return { schemaVersion: 1, action: "capabilities", kinds: [] };
        const parsed = parseBotTaskPushCapabilitiesResponse(response.body);
        if (!parsed)
            throw new BotError("authority/unavailable", "invalid bot-push capabilities");
        return parsed;
    }
    async publishPushEvent(request, signal) {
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
    async publishGroupPushEvent(request, signal) {
        if (this.#groupPushUnsupported)
            return null;
        let res;
        try {
            res = await this.authenticatedNodeRequest({
                path: PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
                method: "POST",
                purpose: "bot-node-push",
                body: request,
                signal,
            });
        }
        catch (error) {
            if (error instanceof PlatformSyncHttpError && [404, 405, 501].includes(error.status)) {
                this.#groupPushUnsupported = true;
                return null;
            }
            throw error;
        }
        const parsed = parseBotGroupPushEventResponse(res.body);
        if (!parsed) {
            throw new BotError("authority/unavailable", "invalid bot-group-push event response");
        }
        return parsed;
    }
    async sleep(ms, signal) {
        if (signal.aborted || ms <= 0)
            return;
        await new Promise(resolve => {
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
    start() {
        if (this.#running)
            return;
        this.#running = true;
        this.#abortController = new AbortController();
        const signal = this.#abortController.signal;
        this.#loopPromise = this.runLoop(signal).finally(() => {
            this.#running = false;
        });
    }
    async stop() {
        this.#running = false;
        if (this.#usageTimer) {
            clearTimeout(this.#usageTimer);
            this.#usageTimer = null;
        }
        this.#abortController?.abort();
        this.#reviewControlAt = -Infinity;
        this.#reviewSupported = false;
        await this.#reviewReport;
        await this.#observationLoop?.catch(() => { });
        await this.#skillSync?.catch(() => { });
        await Promise.allSettled(this.#usageReports);
        await this.#catalogReportInFlight?.catch(() => { });
        if (this.#loopPromise) {
            await this.#loopPromise.catch(() => { });
            this.#loopPromise = null;
        }
    }
    async runLoop(signal) {
        let retryMs = this.#initialRetryMs;
        let registered = false;
        while (!signal.aborted) {
            try {
                const monoNow = Math.floor(this.#getMonotonicMs());
                const needTrust = !this.#timeAnchor ||
                    !this.#ledger.getKeyset() ||
                    monoNow - this.#lastTrustSyncMonotonic >= this.#trustRefreshIntervalMs;
                if (needTrust) {
                    await this.bootstrapTrust(signal);
                }
                if (!registered) {
                    await this.registerNode(signal);
                    registered = true;
                }
                if (this.#nodeApproved) {
                    try {
                        await this.reportCatalog(signal);
                    }
                    catch (err) {
                        if (!(err instanceof PlatformSyncHttpError && err.code === "permission/denied")) {
                            throw err;
                        }
                        this.#nodeApproved = false;
                    }
                }
                if (this.#nodeApproved && this.#getUpgradeObservation && !this.#observationLoop) {
                    this.#observationLoop = this.observeRuntime(signal).finally(() => { this.#observationLoop = undefined; });
                }
                if (this.#nodeApproved && (this.#usageDirty || this.#lastReportedUsageDigest === null)) {
                    try {
                        await this.reportUsage(signal);
                    }
                    catch (err) {
                        if (!signal.aborted)
                            this.#onSyncError?.(err, "usage-report");
                    }
                }
                const personalEnabled = !this.#personalSyncUnsupported;
                const waitMs = personalEnabled ? Math.min(this.#pollWaitMs, PERSONAL_POLICY_POLL_WAIT_MS) : this.#pollWaitMs;
                const polled = await this.pollOnce(waitMs, signal);
                // If approval just transitioned via policy snapshot, report catalog immediately
                if (this.#nodeApproved && this.#lastReportedCatalogDigest === null) {
                    await this.reportCatalog(signal);
                }
                if (this.#nodeApproved && personalEnabled) {
                    try {
                        await this.syncPersonalOnce(signal);
                    }
                    catch (error) {
                        if (!signal.aborted)
                            this.#onSyncError?.(error, "personal-sync");
                    }
                }
                // Package download must not postpone policy revocation or login checks.
                if (this.#nodeApproved && this.#skillConsumer && !this.#skillSync && !signal.aborted) {
                    void this.syncSkillsOnce().catch(error => {
                        if (!signal.aborted)
                            this.#onSyncError?.(error, "managed-skills");
                    });
                }
                // If we got deliveries, immediately poll again without waiting
                if (polled.deliveries.length > 0) {
                    retryMs = this.#initialRetryMs;
                    continue;
                }
                retryMs = this.#initialRetryMs;
            }
            catch (error) {
                if (signal.aborted)
                    break;
                this.#onSyncError?.(error, "sync-loop");
                // On failure/outage, force trust refresh once Gateway returns
                this.#lastTrustSyncMonotonic = -Infinity;
                await this.sleep(retryMs, signal);
                retryMs = Math.min(this.#maxRetryMs, retryMs * 2);
            }
        }
    }
}
