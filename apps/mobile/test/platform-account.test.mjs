/**
 * App platform account client (phase C, items 16–18) against a fake gateway.
 *
 * The fake gateway speaks the real Phase-B HTTP wire: it issues challenges, verifies the App
 * app-proof with REAL Ed25519 (node:crypto) over the exact canonical signing bytes, enforces
 * single-use challenges, recomputes the body digest, and signs BusinessLeases with a real key.
 *
 * Covered here (pure / isolated): login, refresh (30s recovery window, restart, concurrent
 * single-flight), logout (offline + unconfirmed server logout + storage failure), register,
 * instance/registration discovery, lease math, single-account switch retirement, future-schema
 * reject, secure-store-failure paths.
 *
 * NOT covered here (needs Android A-04 / device): real system-CA, MagicDNS/SNI, lockscreen,
 * network switch, cold-start replay. See PlatformApiTransport.kt / PlatformTransportPolicy.kt.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from "node:crypto";

import {
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  fromUtf8,
  generateEd25519Identity,
  parsePlatformChallenge,
  parseTrustKeyset,
  trustKeyWindows,
  trustSigningBytes,
  TRUST_DOMAIN_PURPOSES,
  parsePlatformSigned,
  PLATFORM_KEY_PREPUBLISH_MS,
  PLATFORM_INSTANCE_PRESENCE_HEADER,
  PLATFORM_INSTANCE_PRESENCE_VERSION,
  PLATFORM_APP_BOT_DSH_GRANTS_PATH,
  PLATFORM_APP_BOT_SPACES_LIST_PATH,
  PLATFORM_APP_BOT_SPACES_POLICY_PATH,
  PLATFORM_APP_BOT_DSH_HOSTS_PATH,
  PLATFORM_APP_PROFILE_PATH,
  PLATFORM_APP_PROFILE_NAME_PATH,
  PLATFORM_APP_PROFILE_AVATAR_PATH,
  PLATFORM_APP_ACCOUNT_AVATAR_PATH,
  parsePlatformAvatarRequest,
  PLATFORM_APP_PROFILE_PASSWORD_PATH,
  parsePlatformProfileNameRequest,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  platformCanonicalJson,
  platformSigningBytes,
  randomBytes,
  sha256,
  toHex,
  utf8,
  verifyPlatformTimeResponse,
} from "@dsh-mobile/protocol";

import { PlatformTransportError } from "../src/contracts/platform-transport.ts";
import { createNodePlatformTransport } from "./support/platform-node.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import { platformEd25519Verify, platformSha256 } from "../src/agent/platform-verify.ts";
import { platformAccountProfileStorageKey, platformLoginStorageKey } from "../src/contracts/platform-session.ts";
import {
  PLATFORM_RETIREMENT_CATEGORIES,
  PLATFORM_SCOPE_RECORD_KEY,
  createPlatformScope,
  platformScopedStorageKey,
} from "../src/store/platform-scope.ts";

// -------------------------------------------------------------------------------------------------
// Ed25519 helpers (real crypto, standard Ed25519, interoperable with the App WebCrypto signer).
// -------------------------------------------------------------------------------------------------
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function rawOf(publicKeyObject) {
  const der = publicKeyObject.export({ type: "spki", format: "der" });
  return der.subarray(der.length - 32);
}
function fingerprintOfRaw(raw) {
  return createHash("sha256").update(Buffer.from(raw)).digest("hex");
}
function sha256Hex(input) {
  return createHash("sha256").update(typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input)).digest("hex");
}
function verifyEd25519(rawPub, message, signature) {
  const spki = Buffer.concat([SPKI_PREFIX, Buffer.from(rawPub)]);
  const key = createPublicKey({ key: spki, format: "der", type: "spki" });
  return nodeVerify(null, Buffer.from(message), key, Buffer.from(signature));
}

// Issuer (gateway) signing key for keyset / business-lease.
const issuerPair = generateKeyPairSync("ed25519");
const issuerRaw = rawOf(issuerPair.publicKey);
const issuerKid = fingerprintOfRaw(issuerRaw);

// Platform trust ROOT: signs only the keyset document; the issuer key above is the dsh leaf.
const rootPair = generateKeyPairSync("ed25519");
const rootRaw = rawOf(rootPair.publicKey);
const trustRoot = { kid: fingerprintOfRaw(rootRaw), publicKey: b64urlEncode(rootRaw) };
function dshLeaf(raw, notBefore) {
  return { kid: fingerprintOfRaw(raw), algorithm: "Ed25519", publicKey: b64urlEncode(raw), domain: "dsh",
    purposes: [...TRUST_DOMAIN_PURPOSES.dsh], ...trustKeyWindows(notBefore) };
}

// A key the gateway does NOT control for signing envelopes (used to forge signatures while keeping
// the honest issuer kid, so a structurally-correct-but-forged envelope must fail verification).
const forgedPair = generateKeyPairSync("ed25519");

// The enrolled host's transport identity (the business endpoint pin + host public key).
const hostPair = generateKeyPairSync("ed25519");
const hostRaw = rawOf(hostPair.publicKey);
const hostPublicKeyB64 = b64urlEncode(hostRaw);
const hostKeyFingerprint = fingerprintOfRaw(hostRaw);
const hostPinB64 = Buffer.from(randomBytes(32)).toString("base64");

function signEnvelopeWith(unsigned, privateKey) {
  const signature = nodeSign(null, Buffer.from(platformSigningBytes(unsigned)), privateKey).toString("base64url");
  return { ...unsigned, signature };
}
function signEnvelope(unsigned) {
  return signEnvelopeWith(unsigned, issuerPair.privateKey);
}

// -------------------------------------------------------------------------------------------------
// Fake gateway
// -------------------------------------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, code, detail = undefined) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const ROUTES = new Map([
  ["/api/v1/auth/login", ["app-login", "POST"]],
  ["/api/v1/auth/refresh", ["app-refresh", "POST"]],
  ["/api/v1/auth/logout", ["app-refresh", "POST"]],
  ["/api/v1/registrations/phones", ["app-register", "POST"]],
  ["/api/v1/overlay/enroll", ["app-register", "POST"]],
  ["/api/v1/overlay/nodes", ["app-register", "POST"]],
  ["/api/v1/app/instances", ["app-register", "GET"]],
  ["/api/v1/app/registrations", ["app-register", "GET"]],
  [PLATFORM_APP_BOT_DSH_HOSTS_PATH, ["app-register", "GET"]],
  [PLATFORM_APP_BOT_DSH_GRANTS_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_BOT_SPACES_LIST_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_BOT_SPACES_POLICY_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_PROFILE_PATH, ["app-register", "GET"]],
  [PLATFORM_APP_PROFILE_NAME_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_PROFILE_AVATAR_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_ACCOUNT_AVATAR_PATH, ["app-register", "POST"]],
  [PLATFORM_APP_PROFILE_PASSWORD_PATH, ["app-register", "POST"]],
  ["/api/v1/business-leases", ["lease-request", "POST"]],
  ["/api/v1/business-bindings", ["lease-request", "POST"]],
]);

class FakeGateway {
  constructor(options = {}) {
    this.clock = options.clock ?? { value: 1_700_000_000_000 };
    this.origin = "https://gw.tailnet.example.com"; // logical origin (public DNS FQDN)
    this.issuer = "gw-test";
    this.accounts = new Map();
    this.sessions = new Map();
    this.accessIndex = new Map();
    this.refreshIndex = new Map();
    this.retry = new Map();
    this.devices = new Map();
    this.registrations = new Map();
    this.challenges = new Map();
    this.consumed = new Set();
    this.requestLog = [];
    this.failLogout = false;
    this.leaseTamper = null;
    // C-10: a structured denial detail for POST /business-leases only (mirrors the production
    // gateway, which attaches `reason` exclusively to that endpoint's authenticated 403).
    this.leaseDenial = options.leaseDenial ?? null;
    // "id": the center re-labels the enrollment instead of deriving the id from the subject.
    this.bindingTamper = null;
    this.keysetVersion = options.keysetVersion ?? 1;
    this.forgeKeyset = false;
    this.failTrustKeys = false;
    /** Additional pre-published leaf keys served in the trust document. */
    this.extraKeys = [];
    this.forgeLease = false;
    this.hostId = "h_" + Buffer.from("host-one-tailnet").toString("hex").padEnd(32, "0").slice(0, 32);
    this.server = null;
    this.originUrl = null;
  }

  now() {
    return this.clock.value;
  }
  token() {
    return b64urlEncode(randomBytes(32));
  }
  addAccount(username, password, displayName = username) {
    const accountId = "acc_" + b64urlEncode(randomBytes(16));
    this.accounts.set(username, { accountId, username, displayName, password, accountRevision: 1, createdAt: this.now() });
    return accountId;
  }

  accountView(accountId) {
    const { username, displayName, accountRevision, createdAt } = [...this.accounts.values()].find(account => account.accountId === accountId);
    return {
      schemaVersion: 1,
      accountId,
      username,
      displayName,
      role: "user",
      status: "active",
      accountEpoch: 1,
      accountRevision,
      createdAt,
      updatedAt: createdAt,
    };
  }

  reply(session) {
    return {
      principal: {
        account: this.accountView(session.accountId),
        loginSessionId: session.loginSessionId,
        clientType: "app",
        deviceKeyFingerprint: session.fingerprint,
        accessExpiresAt: session.accessExpiresAt,
        absoluteExpiresAt: session.absoluteExpiresAt,
        rotation: session.rotation,
      },
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      rotation: session.rotation,
    };
  }

  resolveSession(token, kind) {
    if (token === null) return null;
    if (kind === "refresh") {
      const ls = this.refreshIndex.get(token);
      if (ls !== undefined) {
        const s = this.sessions.get(ls);
        if (s && !s.revoked) return s;
      }
      const entry = this.retry.get(sha256Hex(token));
      if (entry && this.now() <= entry.deadline) {
        const s = this.sessions.get(entry.loginSessionId);
        if (s && !s.revoked) return s;
      }
      return null;
    }
    const ls = this.accessIndex.get(token);
    if (ls === undefined) return null;
    const s = this.sessions.get(ls);
    return s && !s.revoked ? s : null;
  }

  bearer(req) {
    const h = req.headers["authorization"];
    if (typeof h !== "string" || !h.startsWith("Bearer ")) return null;
    return h.slice(7);
  }

  skillPath(path) {
    return this.skillResources && typeof path === "string" && path.startsWith("/api/v1/app/resources/skills/");
  }

  createChallenge(req, body) {
    if (this.skillPath(body.path) && req.headers["x-cetus-resources"] !== "resources/v1") throw new HttpError(400, "request/invalid");
    const route = ROUTES.get(body.path) ?? (this.skillPath(body.path) ? ["app-register", "POST"] : undefined);
    if (!route) throw new HttpError(400, "request/invalid");
    const [purpose, method] = route;
    let session = null;
    if (purpose !== "app-login") {
      const kind = purpose === "app-refresh" ? "refresh" : "access";
      session = this.resolveSession(this.bearer(req), kind);
      if (!session) throw new HttpError(401, "auth/expired");
      if (session.deviceId !== body.deviceId) throw new HttpError(401, "auth/invalid");
    } else {
      if (typeof body.publicKey !== "string" || typeof body.deviceId !== "string") throw new HttpError(400, "request/invalid");
    }
    const now = this.now();
    const challenge = {
      schemaVersion: 1,
      challengeId: "ch_" + b64urlEncode(randomBytes(16)),
      nonce: b64urlEncode(randomBytes(32)),
      purpose,
      issuer: body.deviceId,
      audience: { kind: "platform", platformId: this.issuer },
      subject: null,
      origin: this.origin,
      method,
      path: body.path,
      bodyDigest: body.bodyDigest,
      connectionNonce: null,
      loginSessionId: session ? session.loginSessionId : null,
      leaseId: null,
      bindingId: null,
      issuedAt: now,
      expiresAt: now + 60_000,
    };
    if (parsePlatformChallenge(challenge) === null) throw new HttpError(500, "server/invalid-challenge");
    this.challenges.set(challenge.challengeId, {
      challenge,
      identity: { deviceId: body.deviceId, publicKey: body.publicKey, hostId: body.hostId, registrationId: body.registrationId },
      purpose,
      path: body.path,
      method,
      loginSessionId: session ? session.loginSessionId : null,
    });
    return challenge;
  }

  verifyProof(req, path, bodyBuf) {
    const idHeader = req.headers["x-platform-identity"];
    const proofHeader = req.headers["x-platform-proof"];
    if (typeof idHeader !== "string" || typeof proofHeader !== "string") throw new HttpError(400, "request/invalid");
    let proof;
    try {
      proof = parsePlatformSigned(JSON.parse(fromUtf8(b64urlDecode(proofHeader))));
    } catch {
      throw new HttpError(400, "request/invalid");
    }
    if (proof === null || proof.purpose !== "app-proof") throw new HttpError(400, "auth/purpose");
    const ch = proof.payload.challenge;
    const stored = this.challenges.get(ch.challengeId);
    if (stored === undefined) throw new HttpError(400, "auth/replay");
    if (platformCanonicalJson(stored.challenge) !== platformCanonicalJson(ch)) throw new HttpError(400, "auth/replay");
    if (this.consumed.has(ch.challengeId)) throw new HttpError(400, "auth/replay");
    let identity;
    try {
      identity = JSON.parse(fromUtf8(b64urlDecode(idHeader)));
    } catch {
      throw new HttpError(400, "request/invalid");
    }
    if (platformCanonicalJson(identity) !== platformCanonicalJson(stored.identity)) throw new HttpError(400, "request/invalid");
    if (stored.path !== path) throw new HttpError(400, "request/invalid");

    let publicKeyB64;
    if (stored.purpose === "app-login") publicKeyB64 = stored.identity.publicKey;
    else {
      const dev = this.devices.get(stored.loginSessionId);
      publicKeyB64 = dev ? dev.publicKey : null;
    }
    if (typeof publicKeyB64 !== "string") throw new HttpError(400, "request/invalid");
    const rawPub = b64urlDecode(publicKeyB64);
    const fp = fingerprintOfRaw(rawPub);
    if (proof.kid !== fp || proof.payload.keyFingerprint !== fp) throw new HttpError(400, "auth/issuer");
    if (!verifyEd25519(rawPub, platformSigningBytes(proof), b64urlDecode(proof.signature))) throw new HttpError(400, "auth/issuer");
    const digest = createHash("sha256").update(bodyBuf).digest("hex");
    if (ch.bodyDigest !== digest || stored.challenge.bodyDigest !== digest) throw new HttpError(400, "request/invalid");
    this.consumed.add(ch.challengeId);
    return { stored, identity };
  }

  handleLogin(identity, body) {
    if (body.clientType !== "app") throw new HttpError(400, "request/invalid");
    const acct = this.accounts.get(body.username);
    if (!acct || acct.password !== body.password) throw new HttpError(401, "auth/invalid");
    if (typeof identity.publicKey !== "string") throw new HttpError(400, "request/invalid");
    if (identity.hostId !== null || identity.registrationId !== null) throw new HttpError(400, "request/invalid");
    const rawPub = b64urlDecode(identity.publicKey);
    const fp = fingerprintOfRaw(rawPub);
    const now = this.now();
    const session = {
      loginSessionId: "ls_" + b64urlEncode(randomBytes(16)),
      accountId: acct.accountId,
      deviceId: identity.deviceId,
      publicKey: identity.publicKey,
      fingerprint: fp,
      accessToken: this.token(),
      refreshToken: this.token(),
      rotation: 1,
      accessExpiresAt: now + 900_000,
      absoluteExpiresAt: now + 2_592_000_000,
      revoked: false,
    };
    this.sessions.set(session.loginSessionId, session);
    this.accessIndex.set(session.accessToken, session.loginSessionId);
    this.refreshIndex.set(session.refreshToken, session.loginSessionId);
    this.devices.set(session.loginSessionId, { deviceId: session.deviceId, publicKey: session.publicKey, fingerprint: fp });
    return this.reply(session);
  }

  handleRefresh(req, body, bodyBuf) {
    if (typeof body.requestId !== "string") throw new HttpError(400, "request/invalid");
    const token = this.bearer(req);
    const digest = createHash("sha256").update(bodyBuf).digest("hex");
    const now = this.now();
    const ls = this.refreshIndex.get(token);
    if (ls !== undefined) {
      const s = this.sessions.get(ls);
      if (!s || s.revoked) throw new HttpError(401, "auth/expired");
      const oldRefresh = s.refreshToken;
      s.accessToken = this.token();
      s.refreshToken = this.token();
      s.rotation += 1;
      s.accessExpiresAt = Math.min(now + 900_000, s.absoluteExpiresAt);
      this.accessIndex.set(s.accessToken, s.loginSessionId);
      this.refreshIndex.delete(oldRefresh);
      this.refreshIndex.set(s.refreshToken, s.loginSessionId);
      const reply = this.reply(s);
      this.retry.set(sha256Hex(oldRefresh), {
        deadline: Math.min(now + 30_000, s.absoluteExpiresAt),
        requestId: body.requestId,
        bodyDigest: digest,
        loginSessionId: s.loginSessionId,
        reply,
      });
      return reply;
    }
    const entry = this.retry.get(sha256Hex(token));
    if (entry && now <= entry.deadline) {
      if (entry.requestId !== body.requestId || entry.bodyDigest !== digest) throw new HttpError(409, "operation/conflict");
      return structuredClone(entry.reply);
    }
    throw new HttpError(401, "auth/expired");
  }

  handleLogout(req) {
    const s = this.resolveSession(this.bearer(req), "access");
    if (!s) throw new HttpError(401, "auth/expired");
    if (this.failLogout) throw new HttpError(503, "authority/unavailable");
    s.revoked = true;
    this.accessIndex.delete(s.accessToken);
    this.refreshIndex.delete(s.refreshToken);
    return { revoked: true };
  }

  handleRegister(session, body) {
    if (typeof body.deviceId !== "string" || typeof body.publicKey !== "string") throw new HttpError(400, "request/invalid");
    const fp = fingerprintOfRaw(b64urlDecode(body.publicKey));
    const now = this.now();
    const registration = {
      schemaVersion: 1,
      registrationId: "reg_" + b64urlEncode(randomBytes(16)),
      accountId: session.accountId,
      deviceId: body.deviceId,
      publicKey: body.publicKey,
      deviceKeyFingerprint: fp,
      approval: "approved",
      status: "enabled",
      registrationEpoch: 1,
      reviewedBy: session.accountId,
      reviewedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.registrations.set(registration.registrationId, registration);
    return { status: 202, body: registration };
  }

  instanceFor(accountId) {
    const now = this.now();
    return {
      schemaVersion: 1,
      hostId: this.hostId,
      publicKey: b64urlEncode(issuerRaw),
      hostKeyFingerprint: issuerKid,
      displayName: "Host One",
      description: "test host",
      osVersion: "linux",
      dshVersion: "0.6.5",
      bridgeVersion: "0.6.5",
      approval: "approved",
      status: "enabled",
      hostEpoch: 1,
      mode: "exclusive",
      exclusiveOwnerAccountId: accountId,
      desiredRevision: 1,
      appliedRevision: 1,
      policyIssuedAt: now - 1000,
      policyExpiresAt: now + 3_600_000,
      pendingModeOperationId: null,
      createdAt: now - 1000,
      updatedAt: now,
    };
  }

  handleLease(session, body) {
    if (typeof body.hostId !== "string" || typeof body.registrationId !== "string") throw new HttpError(400, "request/invalid");
    const reg = this.registrations.get(body.registrationId);
    if (!reg || reg.accountId !== session.accountId || reg.deviceId !== session.deviceId || reg.approval !== "approved" || reg.status !== "enabled") {
      throw new HttpError(409, "device/not-approved");
    }
    if (body.hostId !== this.hostId) throw new HttpError(404, "resource/not-found");
    const now = this.now();
    let hostId = body.hostId;
    let absolute = session.absoluteExpiresAt;
    if (this.leaseTamper === "host") hostId = "h_" + "0".repeat(32);
    if (this.leaseTamper === "absolute") absolute = session.absoluteExpiresAt + 1000;
    const lease = {
      schemaVersion: 1,
      accountId: session.accountId,
      hostId,
      registrationId: body.registrationId,
      deviceId: session.deviceId,
      leaseId: "lease_" + b64urlEncode(randomBytes(16)),
      loginSessionId: this.leaseTamper === "login" ? "ls_" + b64urlEncode(randomBytes(16)) : session.loginSessionId,
      deviceKeyFingerprint: session.fingerprint,
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: 1,
      issuedAt: now,
      expiresAt: Math.min(now + 86_400_000, absolute),
      loginAbsoluteExpiresAt: absolute,
    };
    const unsigned = {
      schemaVersion: 1,
      purpose: "business-lease",
      issuer: this.issuer,
      audience: { kind: "host", hostId },
      kid: issuerKid,
      payload: lease,
    };
    return signEnvelopeWith(unsigned, this.forgeLease ? forgedPair.privateKey : issuerPair.privateKey);
  }

  /** The center-derived business enrollment: the id is a hash of the exact subject tuple. */
  handleBinding(session, body) {
    if (typeof body.hostId !== "string" || typeof body.registrationId !== "string") throw new HttpError(400, "request/invalid");
    const reg = this.registrations.get(body.registrationId);
    if (reg === undefined || reg.accountId !== session.accountId || reg.deviceId !== session.deviceId) {
      throw new HttpError(403, "permission/denied");
    }
    const subject = {
      platformId: this.issuer,
      platformOrigin: this.origin,
      accountId: session.accountId,
      hostId: body.hostId,
      registrationId: body.registrationId,
      deviceId: session.deviceId,
      deviceKeyFingerprint: session.fingerprint,
    };
    const bindingId = this.bindingTamper === "id"
      ? "b_" + "9".repeat(32)
      : platformBindingIdFromDigest(createHash("sha256").update(platformBindingIdInput(subject), "utf8").digest("hex"));
    return {
      status: 200,
      body: {
        binding: {
          ...subject,
          bindingId,
          socketUrl: "wss://bridge.fixture.ts.net/mobile/v3",
          tlsSpkiSha256B64: hostPinB64,
          hostPublicKey: hostPublicKeyB64,
          hostKeyFingerprint,
          expiresAt: this.now() + 86_400_000,
        },
      },
    };
  }

  /** Body of GET /api/v1/trust/keys: a root-signed bundle whose dsh leaf is the issuer key. */
  keysetEnvelope(version = this.keysetVersion) {
    // Like the real gateway, one version is one immutable signed document.
    const cacheKey = `${this.issuer}:${version}:${this.forgeKeyset}`;
    this.bundleCache ??= new Map();
    if (this.bundleCache.has(cacheKey)) return this.bundleCache.get(cacheKey);
    const now = this.now();
    const payload = {
      schemaVersion: 2, issuer: this.issuer, version, issuedAt: now - 1_000, expiresAt: now - 1_000 + 72 * 3_600_000,
      root: trustRoot, keys: [dshLeaf(issuerRaw, this.issuerNotBefore ?? now - 1_000), ...this.extraKeys], revokedKeys: [],
    };
    this.issuerNotBefore ??= now - 1_000;
    const unsigned = { schemaVersion: 1, purpose: "trust-keyset", issuer: this.issuer, kid: trustRoot.kid, payload };
    // A forged document names the honest root but is signed by a key the gateway does not own.
    const signature = nodeSign(null, Buffer.from(trustSigningBytes(unsigned)), this.forgeKeyset ? forgedPair.privateKey : rootPair.privateKey);
    const bundle = { keyset: { ...unsigned, signature: b64urlEncode(signature) }, rootChain: [] };
    if (!this.forgeKeyset) this.bundleCache.set(cacheKey, bundle);
    return bundle;
  }

  timeEnvelope(request) {
    const now = this.now();
    return signEnvelope({
      schemaVersion: 1,
      purpose: "platform-time",
      issuer: this.issuer,
      audience: { kind: "platform", platformId: this.issuer },
      kid: issuerKid,
      payload: { schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + 60_000 },
    });
  }

  dispatch(req, path, bodyBuf) {
    const verified = this.verifyProof(req, path, bodyBuf);
    const body = bodyBuf.length === 0 ? null : JSON.parse(fromUtf8(bodyBuf));
    const stored = verified.stored;
    if (stored.purpose === "app-login") {
      if (body === null || body.clientType !== "app") throw new HttpError(400, "request/invalid");
      return { status: 200, body: this.handleLogin(verified.identity, body) };
    }
    const session = this.resolveSession(this.bearer(req), stored.purpose === "app-refresh" ? "refresh" : "access");
    if (!session) throw new HttpError(401, "auth/expired");
    if (this.skillPath(path)) {
      if (req.headers["x-cetus-resources"] !== "resources/v1") throw new HttpError(400, "request/invalid");
      return { status: 200, body: this.skillResources.handle(path.slice("/api/v1/app/resources/skills/".length), body, verified.identity) };
    }
    switch (path) {
      case "/api/v1/auth/refresh":
        return { status: 200, body: this.handleRefresh(req, body ?? {}, bodyBuf) };
      case "/api/v1/auth/logout":
        return { status: 200, body: this.handleLogout(req) };
      case PLATFORM_APP_PROFILE_PASSWORD_PATH: {
        const account = [...this.accounts.values()].find(account => account.accountId === session.accountId);
        if (body.currentPassword !== account.password) throw new HttpError(403, "auth/invalid");
        account.password = body.newPassword;
        for (const login of this.sessions.values()) {
          if (login.accountId === session.accountId) login.revoked = true;
        }
        return { status: 200, body: { changed: true } };
      }
      case PLATFORM_APP_PROFILE_AVATAR_PATH: {
        const update = parsePlatformAvatarRequest(body);
        if (!update) throw new HttpError(400, "request/invalid");
        this.avatars ??= new Map();
        if (update.avatar) this.avatars.set(session.accountId, update.avatar);
        else this.avatars.delete(session.accountId);
        const avatar = this.avatars.get(session.accountId) ?? null;
        return { status: 200, body: { schemaVersion: 1, accountId: session.accountId, avatar, updatedAt: avatar ? 1 : null } };
      }
      case PLATFORM_APP_ACCOUNT_AVATAR_PATH: {
        if (body.accountId !== session.accountId && !this.visibleAvatars?.has(body.accountId)) throw new HttpError(404, "resource/not-found");
        const avatar = this.avatars?.get(body.accountId) ?? null;
        return { status: 200, body: { schemaVersion: 1, accountId: body.accountId, avatar, updatedAt: avatar ? 1 : null } };
      }
      case PLATFORM_APP_PROFILE_NAME_PATH:
      case PLATFORM_APP_PROFILE_PATH: {
        if (path === PLATFORM_APP_PROFILE_NAME_PATH) {
          const update = parsePlatformProfileNameRequest(body);
          if (!update) throw new HttpError(400, "request/invalid");
          const account = [...this.accounts.values()].find(account => account.accountId === session.accountId);
          account.displayName = update.displayName;
          account.accountRevision++;
        }
        const { accountEpoch, ...profile } = this.accountView(session.accountId);
        return { status: 200, body: profile };
      }
      case "/api/v1/registrations/phones":
        return this.handleRegister(session, body ?? {});
      case "/api/v1/overlay/enroll":
      case "/api/v1/overlay/nodes":
        if (body.registrationId !== verified.identity.registrationId || body.deviceId !== verified.identity.deviceId) throw new HttpError(403, "permission/denied");
        return { status: 200, body: this.overlayReply };
      case "/api/v1/app/instances": {
        const rows = [this.instanceFor(session.accountId)];
        return { status: 200, body: req.headers[PLATFORM_INSTANCE_PRESENCE_HEADER] === PLATFORM_INSTANCE_PRESENCE_VERSION
          ? this.computerDirectory?.(rows) ?? rows : rows };
      }
      case "/api/v1/app/registrations":
        return { status: 200, body: [...this.registrations.values()].filter((r) => r.accountId === session.accountId) };
      case PLATFORM_APP_BOT_DSH_HOSTS_PATH:
      case PLATFORM_APP_BOT_DSH_GRANTS_PATH: {
        const registration = this.registrations.get(verified.identity.registrationId);
        if (!registration || registration.approval !== "approved" || registration.accountId !== session.accountId
          || registration.deviceId !== session.deviceId) throw new HttpError(403, "device/not-approved");
        const fixture = this.botDshDirectory;
        if (!fixture) throw new HttpError(403, "permission/denied");
        if (path === PLATFORM_APP_BOT_DSH_HOSTS_PATH) {
          if (req.method !== "GET" || bodyBuf.length) throw new HttpError(400, "request/invalid");
          return { status: 200, body: fixture };
        }
        const host = fixture.hosts.find(row => row.hostId === body.hostId);
        if (req.method !== "POST" || !host || fixture.nodeId !== body.nodeId || body.registrationId !== registration.registrationId) {
          throw new HttpError(403, "permission/denied");
        }
        if (body.expectedRevision !== host.revision) throw new HttpError(409, "revision/conflict");
        host.status = body.enabled ? "enabled" : "revoked";
        host.revision += 1;
        host.grantEpoch += 1;
        return { status: 200, body: host };
      }
      case PLATFORM_APP_BOT_SPACES_LIST_PATH:
      case PLATFORM_APP_BOT_SPACES_POLICY_PATH: {
        const registration = this.registrations.get(verified.identity.registrationId);
        if (!registration || registration.approval !== "approved" || registration.accountId !== session.accountId) throw new HttpError(403, "device/not-approved");
        const fixture = this.botSpaces;
        if (!fixture) throw new HttpError(404, "resource/not-found");
        if (body.nodeId !== fixture.nodeId || body.botId !== fixture.botId || body.registrationId !== registration.registrationId) {
          throw new HttpError(403, "permission/denied");
        }
        if (path === PLATFORM_APP_BOT_SPACES_LIST_PATH) return { status: 200, body: fixture.reply?.() ?? { policyRevision: fixture.policyRevision, items: fixture.items } };
        const current = fixture.items.find(item => item.spaceId === body.spaceId);
        if ((current?.revision ?? 0) !== body.expectedRevision) throw new HttpError(409, "revision/conflict");
        const revision = (current?.revision ?? 0) + 1;
        const grant = { botId: body.botId, spaceId: body.spaceId, kind: body.kind, revision, enabled: body.enabled, egress: body.egress,
          resources: body.resources.map(resource => ({ ...resource, revision })) };
        fixture.items = [...fixture.items.filter(item => item.spaceId !== body.spaceId), grant];
        fixture.policyRevision += 1;
        return { status: 200, body: fixture.policyReply?.(body) ?? { spaceId: body.spaceId, revision, policyRevision: fixture.policyRevision } };
      }
      case "/api/v1/business-leases":
        if (this.leaseDenial !== null) throw new HttpError(403, "permission/denied", this.leaseDenial);
        return { status: 200, body: this.handleLease(session, body ?? {}) };
      case "/api/v1/business-bindings":
        return this.handleBinding(session, body ?? {});
      default:
        throw new HttpError(404, "resource/not-found");
    }
  }

  async start() {
    this.server = createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyBuf = Buffer.concat(chunks);
        this.requestLog.push({ path: req.url, method: req.method, headers: req.headers, body: bodyBuf.length === 0 ? null : fromUtf8(bodyBuf) });
        try {
          let result;
          if (req.url === "/api/v1/trust/keys" && req.method === "GET") {
            if (this.failTrustKeys) throw new HttpError(503, "authority/unavailable");
            result = { status: 200, body: this.keysetEnvelope() };
          } else if (req.url === "/api/v1/trust/time" && req.method === "POST") {
            const body = JSON.parse(fromUtf8(bodyBuf));
            // Mirror the production gateway: the echoed request must name THIS authority's origin and
            // platform id, so a stale keyset from a replaced platform can never pass silently here.
            if (body?.origin !== this.origin || body?.audience?.platformId !== this.issuer) throw new HttpError(400, "request/invalid");
            result = { status: 200, body: this.timeEnvelope(body) };
          } else if (req.url === "/api/v1/auth/challenges") {
            const body = JSON.parse(fromUtf8(bodyBuf));
            result = { status: 201, body: this.createChallenge(req, body) };
          } else {
            result = this.dispatch(req, req.url, bodyBuf);
          }
          const text = JSON.stringify(result.body);
          const skill = this.skillPath(req.url) || (req.url === "/api/v1/auth/challenges" && this.skillPath(JSON.parse(fromUtf8(bodyBuf)).path));
          res.writeHead(result.status, { "content-type": "application/json",
            ...(skill && this.skillResources.echo !== false ? { "x-cetus-resources": "resources/v1" } : {}) });
          res.end(text);
        } catch (error) {
          const status = error instanceof HttpError ? error.status : 500;
          const code = error instanceof HttpError ? error.code : "server/error";
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(error instanceof HttpError && error.detail !== undefined
            ? { error: code, reason: error.detail } : { error: code }));
        }
      });
    });
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    this.port = port;
    this.originUrl = "http://127.0.0.1:" + String(port);
    return this.originUrl;
  }

  async stop() {
    if (this.server === null) return;
    this.server.closeAllConnections?.();
    await new Promise((resolve) => this.server.close(() => resolve()));
  }
}

// -------------------------------------------------------------------------------------------------
// Test harness helpers
// -------------------------------------------------------------------------------------------------
// Durable platform store keys (module-private in platform-account.ts; mirrored here to assert state).
const TRUST_STORE_KEY = "dsh-mobile.platform.trust.v1";
const TIME_STORE_KEY = "dsh-mobile.platform.time.v1";

function makeStore() {
  const map = new Map();
  let failSet = 0;
  let failDelete = 0;
  let deleteCount = 0;
  let failDeleteAt = 0;
  return {
    map,
    failNextSet() {
      failSet += 1;
    },
    failNextDelete() {
      failDelete += 1;
    },
    /** Let the next `count` deletes succeed, then fail the following one (interruption injection). */
    failDeleteAfter(count) {
      failDeleteAt = deleteCount + count + 1;
    },
    clearDeleteFailures() {
      failDelete = 0;
      failDeleteAt = 0;
    },
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async set(key, value) {
      if (failSet > 0) {
        failSet -= 1;
        throw new Error("secure-store set failed");
      }
      map.set(key, value);
    },
    async delete(key) {
      deleteCount += 1;
      if (failDelete > 0) {
        failDelete -= 1;
        throw new Error("secure-store delete failed");
      }
      if (failDeleteAt !== 0 && deleteCount === failDeleteAt) {
        failDeleteAt = 0;
        throw new Error("secure-store delete interrupted");
      }
      map.delete(key);
    },
    async keys(prefix) {
      return [...map.keys()].filter((k) => prefix === undefined || k.startsWith(prefix));
    },
  };
}

async function makeSeedIdentity() {
  const generated = await generateEd25519Identity();
  return { publicKey: generated.publicKey, privateKeyPkcs8: generated.privateKey };
}

async function makeClient({ gateway, clock, store, seed, bootId = "boot-1", loopbackOrigin = false, sha256, nativeSign = false, platformId }) {
  const crypto = createNodeDeviceCrypto({ identity: seed });
  if (nativeSign) {
    const key = createPrivateKey({ key: Buffer.from(seed.privateKeyPkcs8), format: "der", type: "pkcs8" });
    crypto.signText = async (context) => nodeSign(null, Buffer.from(context, "utf8"), key).toString("base64url");
  }
  // Production-shaped transport: the logical Serve origin is the `*.ts.net` FQDN (so the wire-time
  // contract is satisfied), while the isolated test dials the loopback gateway. `loopbackOrigin`
  // keeps the older loopback-origin transport for the "syncTime fails closed" negative test.
  const transport = loopbackOrigin
    ? createNodePlatformTransport({ origin: gateway.originUrl, allowLoopback: true })
    : createNodePlatformTransport({ origin: gateway.origin, dial: { host: "127.0.0.1", port: gateway.port } });
  const options = { transport, crypto, store, now: () => clock.value, monotonic: () => clock.value, bootId };
  if (sha256 !== undefined) options.sha256 = sha256;
  if (platformId !== undefined) options.platformId = platformId;
  const client = createPlatformAccountClient(options);
  return { client, crypto, transport };
}

/**
 * Establish a REAL verified time anchor by driving the client's own `syncTime()` against the fake
 * gateway (Ed25519-signed trust/time). Tests that activate a lease (or rotate the keyset) must call
 * this first — the production client refuses to invent a time from a signed object's issuance window.
 */
async function primeTime(client) {
  const result = await client.syncTime();
  assert.equal(result.ok, true, "syncTime must succeed for a trusted-time test: " + JSON.stringify(result));
}

async function withGateway(options, fn) {
  const gateway = new FakeGateway(options);
  await gateway.start();
  try {
    return await fn(gateway);
  } finally {
    await gateway.stop();
  }
}

// -------------------------------------------------------------------------------------------------
// Tests
// -------------------------------------------------------------------------------------------------
test("login: proof-gated app-login persists the single session and exposes the account", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "correct-horse");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    assert.equal((await client.init()).ok, true);

    const res = await client.login({ username: "alice", password: "correct-horse" });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.value.rotation, 1);
    assert.equal(res.value.accessExpiresAt, clock.value + 900_000);
    assert.equal(res.value.absoluteExpiresAt, clock.value + 2_592_000_000);
    assert.equal(client.getSession()?.accountId, res.value.accountId);
    // Durable record written under the device-keyed login key.
    const raw = store.map.get(platformLoginStorageKey(res.value.deviceId));
    assert.ok(typeof raw === "string" && raw.includes(res.value.accountId));
    // Wrong password is rejected, not silently accepted.
    const bad = await client.login({ username: "alice", password: "nope" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "unauthorized");
  });
});

test("account profile: old login restores without profile and first successful refresh fills the separate cache", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    const accountId = gateway.addAccount("alice", "pw", "林舟");
    const options = { gateway, clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client } = await makeClient(options);
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    assert.ok(login.ok);
    const key = platformAccountProfileStorageKey(login.value.deviceId);
    const rawSession = JSON.parse(options.store.map.get(platformLoginStorageKey(login.value.deviceId)));
    assert.equal("profile" in rawSession, false);
    assert.equal("username" in rawSession, false);
    assert.equal("displayName" in rawSession, false);
    const cached = JSON.parse(options.store.map.get(key));
    assert.equal(cached.profile.accountId, accountId);
    assert.equal(cached.profile.username, "alice");
    assert.equal(cached.profile.displayName, "林舟");
    assert.equal(cached.profile.role, "user");
    assert.equal(cached.profile.status, "active");
    assert.ok(!Object.hasOwn(cached.profile, "accountEpoch"));
    assert.equal("accessToken" in cached, false);
    assert.equal("refreshToken" in cached, false);

    options.store.map.delete(key);
    const { client: upgraded } = await makeClient({ ...options, bootId: "upgrade" });
    const names = [];
    upgraded.subscribeAccountProfile(() => names.push(upgraded.getAccountDisplayName()));
    assert.ok((await upgraded.init()).ok);
    assert.equal(upgraded.getAuthorizedSession().loginSessionId, login.value.loginSessionId);
    assert.equal(upgraded.getAccountDisplayName(), "平台账号");
    assert.ok((await upgraded.refresh()).ok);
    gateway.accounts.get("alice").displayName = "新名字";
    assert.ok((await upgraded.refresh()).ok);
    assert.ok((await upgraded.refresh()).ok);
    assert.deepEqual(names, ["林舟", "新名字"]);

    const { client: restarted } = await makeClient({ ...options, bootId: "restart" });
    assert.ok((await restarted.init()).ok);
    assert.equal(restarted.getAccountDisplayName(), "新名字");
    assert.equal(restarted.getPlatformOrigin(), gateway.origin);

    options.store.map.set(key, JSON.stringify({ ...cached, profile: { accountId, username: "alice", displayName: "旧缓存" } }));
    const { client: legacy } = await makeClient({ ...options, bootId: "legacy-cache" });
    assert.ok((await legacy.init()).ok);
    assert.deepEqual(legacy.getAccountProfile(), { accountId, username: "alice", displayName: "旧缓存" });
    assert.ok((await legacy.getProfile()).ok);
    assert.equal(legacy.getAccountProfile().role, "user");
  });
});

test("account profile: rejects malformed and foreign cached data without losing a valid login", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw", "林舟");
    const accountId = gateway.addAccount("bob", "pw", "小柏");
    const options = { gateway, clock, store: makeStore(), seed: await makeSeedIdentity(), platformId: gateway.issuer };
    const { client } = await makeClient(options);
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    assert.ok(login.ok);
    const key = platformAccountProfileStorageKey(login.value.deviceId);
    const cached = JSON.parse(options.store.map.get(key));
    for (const foreign of [
      { ...cached, schemaVersion: 2 },
      { ...cached, platformOrigin: "https://other.example.com" },
      { ...cached, platformId: "other-platform" },
      { ...cached, deviceKeyFingerprint: "f".repeat(64) },
      { ...cached, loginSessionId: "different-login" },
      { ...cached, profile: { ...cached.profile, accountId } },
      { ...cached, profile: { ...cached.profile, username: "invalid username" } },
      { ...cached, profile: { ...cached.profile, displayName: "Hidden\u0000Name" } },
    ]) {
      options.store.map.set(key, JSON.stringify(foreign));
      const { client: restarted } = await makeClient(options);
      assert.ok((await restarted.init()).ok);
      assert.equal(restarted.getAuthorizedSession().loginSessionId, login.value.loginSessionId);
      assert.equal(restarted.getAccountDisplayName(), "平台账号");
    }
    gateway.accounts.get("alice").displayName = "x".repeat(81);
    assert.ok((await client.refresh()).ok);
    assert.equal(client.getAccountDisplayName(), "林舟");
    clock.value = login.value.absoluteExpiresAt;
    assert.equal(client.getAccountProfile(), null);
  });
});

test("account profile: a refresh response from the previous login cannot update the new account", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw", "林舟");
    const accountId = gateway.addAccount("bob", "pw", "小柏");
    const options = { gateway, clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client, transport } = await makeClient(options);
    await client.init();
    assert.ok((await client.login({ username: "alice", password: "pw" })).ok);
    gateway.accounts.get("alice").displayName = "迟到的名字";
    const responded = Promise.withResolvers();
    const release = Promise.withResolvers();
    const request = transport.request.bind(transport);
    let holdRefresh = true;
    transport.request = async input => {
      const response = await request(input);
      if (holdRefresh && input.path === "/api/v1/auth/refresh") {
        holdRefresh = false;
        responded.resolve();
        await release.promise;
      }
      return response;
    };
    const previousRefresh = client.refresh();
    await responded.promise;
    try {
      const next = await client.login({ username: "bob", password: "pw" });
      assert.ok(next.ok);
      assert.equal(next.value.accountId, accountId);
      const nextRefresh = await client.refresh();
      assert.ok(nextRefresh.ok);
      assert.equal(nextRefresh.value.accountId, accountId);
    } finally {
      release.resolve();
    }
    assert.equal((await previousRefresh).error, "stale-generation");
    assert.equal(client.getAccountDisplayName(), "小柏");
    const { client: restarted } = await makeClient({ ...options, bootId: "restart" });
    assert.ok((await restarted.init()).ok);
    assert.equal(restarted.getAccountProfile().accountId, accountId);
    assert.equal(restarted.getAccountProfile().username, "bob");
    assert.equal(restarted.getAccountDisplayName(), "小柏");
  });
});

test("account profile: logout fences a refresh whose profile write is still in flight", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw", "林舟");
    const options = { gateway, clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client } = await makeClient(options);
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    assert.ok(login.ok);
    const key = platformAccountProfileStorageKey(login.value.deviceId);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const set = options.store.set.bind(options.store);
    options.store.set = async (storageKey, value) => {
      if (storageKey === key) {
        started.resolve();
        await release.promise;
      }
      await set(storageKey, value);
    };
    const names = [];
    client.subscribeAccountProfile(() => names.push(client.getAccountDisplayName()));
    gateway.accounts.get("alice").displayName = "迟到的名字";
    const refresh = client.refresh();
    await started.promise;
    const logout = client.logout({ offline: true });
    await Promise.resolve(); // Allow the queued logout to fence its predecessor before disk unblocks.
    release.resolve();
    assert.equal((await refresh).error, "stale-generation");
    assert.ok((await logout).ok);
    assert.deepEqual(names, ["平台账号"]);
    assert.equal(options.store.map.has(key), false);
    assert.equal(options.store.map.has(platformLoginStorageKey(login.value.deviceId)), false);
  });
});

test("native profile: validates inputs, updates the profile and fences a delayed old read", async () => {
  await withGateway({}, async gateway => {
    gateway.addAccount("alice", "old password", "Alice");
    const options = { gateway, clock: gateway.clock, store: makeStore(), seed: await makeSeedIdentity(), platformId: gateway.issuer };
    const { client, transport } = await makeClient(options);
    assert.ok((await client.init()).ok);
    const login = await client.login({ username: "alice", password: "old password" });
    assert.ok(login.ok);
    const requestCount = gateway.requestLog.length;
    for (const name of [" ", "x".repeat(81), "alice\nname", "name\u2028more", "\ud800"]) {
      assert.equal((await client.updateDisplayName(name)).error, "invalid-input");
    }
    assert.equal(gateway.requestLog.length, requestCount);

    const responded = Promise.withResolvers();
    const release = Promise.withResolvers();
    const request = transport.request.bind(transport);
    transport.request = async input => {
      const response = await request(input);
      if (input.path === PLATFORM_APP_PROFILE_PATH) {
        responded.resolve();
        await release.promise;
      }
      return response;
    };
    const delayedRead = client.getProfile();
    await responded.promise;
    try {
      const renamed = await client.updateDisplayName("  海鲸🐋  ");
      assert.ok(renamed.ok);
      assert.equal(renamed.value.displayName, "海鲸🐋");
      assert.equal(renamed.value.accountRevision, 2);
      assert.equal(client.getAuthorizedSession(), login.value);
    } finally {
      release.resolve();
    }
    assert.equal((await delayedRead).value.displayName, "海鲸🐋");
    assert.equal(client.getAccountDisplayName(), "海鲸🐋");
    const { client: restart } = await makeClient({ ...options, bootId: "renamed-cache" });
    assert.ok((await restart.init()).ok);
    assert.equal(restart.getAccountDisplayName(), "海鲸🐋");
  });
});

test("account avatars: saves, caches per login, and treats a hidden account as having none", async () => {
  await withGateway({}, async gateway => {
    gateway.addAccount("alice", "old password", "Alice");
    const options = { gateway, clock: gateway.clock, store: makeStore(), seed: await makeSeedIdentity(), platformId: gateway.issuer };
    const { client } = await makeClient(options);
    assert.ok((await client.init()).ok);
    const login = await client.login({ username: "alice", password: "old password" });
    assert.ok(login.ok);
    const self = login.value.accountId;
    assert.equal(client.getAccountAvatar(self), undefined);
    assert.equal((await client.updateAvatar({ kind: "preset", preset: "moon:green" })).error, "invalid-input");
    let changes = 0;
    client.subscribeAvatars(() => changes++);
    const saved = await client.updateAvatar({ kind: "preset", preset: "moon:violet" });
    assert.ok(saved.ok);
    assert.deepEqual(client.getAccountAvatar(self).avatar, { kind: "preset", preset: "moon:violet" });
    const before = gateway.requestLog.length;
    assert.deepEqual((await client.ensureAccountAvatar(self)).value.avatar, saved.value.avatar);
    assert.equal(gateway.requestLog.length, before, "a fresh cache entry needs no request");
    const stranger = "acc_ZZZZZZZZZZZZZZZZZZZZZZ";
    const hidden = await client.ensureAccountAvatar(stranger);
    assert.equal(hidden.status, 404);
    assert.equal(client.getAccountAvatar(stranger).avatar, null);
    assert.ok(changes >= 2);
    assert.ok((await client.logout({ offline: true })).ok);
    assert.equal(client.getAccountAvatar(self), undefined);
  });
});

test("native password: requires confirmation, preserves a rejected login and retires on success", async () => {
  await withGateway({}, async gateway => {
    gateway.addAccount("alice", "old password", "Alice");
    const options = { gateway, clock: gateway.clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client } = await makeClient(options);
    assert.ok((await client.init()).ok);
    const login = await client.login({ username: "alice", password: "old password" });
    assert.ok(login.ok);
    const newPassword = "  新密码🐋  ";
    const input = { currentPassword: "old password", newPassword, confirmation: newPassword };
    const requestCount = gateway.requestLog.length;
    assert.equal((await client.changePassword({ ...input, confirmation: newPassword.trim() })).error, "invalid-input");
    assert.equal(gateway.requestLog.length, requestCount);
    const rejected = await client.changePassword({ ...input, currentPassword: "wrong password" });
    assert.equal(rejected.status, 403);
    assert.equal(client.getAuthorizedSession(), login.value);
    assert.equal(client.getPasswordChangeNotice(), null);
    options.store.failNextSet();
    assert.equal((await client.changePassword(input)).error, "storage");
    assert.equal(gateway.requestLog.filter(request => request.path === PLATFORM_APP_PROFILE_PASSWORD_PATH).length, 1);
    assert.equal(client.getAuthorizedSession(), login.value);

    assert.ok((await client.changePassword(input)).ok);
    assert.equal(client.getPasswordChangeNotice(), "changed");
    assert.equal(client.getAuthorizedSession(), null);
    assert.equal(client.getAccountProfile(), null);
    const wire = gateway.requestLog.filter(request => request.path === PLATFORM_APP_PROFILE_PASSWORD_PATH).at(-1);
    assert.deepEqual(JSON.parse(wire.body), { currentPassword: input.currentPassword, newPassword });
    assert.equal(gateway.requestLog.some(request => request.path === "/api/v1/auth/logout"), false);
    assert.equal(options.store.map.has(platformLoginStorageKey(login.value.deviceId)), false);
    assert.equal(options.store.map.has(platformAccountProfileStorageKey(login.value.deviceId)), false);
    assert.ok((await client.login({ username: "alice", password: newPassword })).ok);
    assert.equal(client.getPasswordChangeNotice(), null);
  });
});

test("native password: an unauthorized response after dispatch retires the possibly revoked login", async () => {
  await withGateway({}, async gateway => {
    gateway.addAccount("alice", "old password");
    const options = { gateway, clock: gateway.clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client, transport } = await makeClient(options);
    assert.ok((await client.init()).ok);
    const login = await client.login({ username: "alice", password: "old password" });
    assert.ok(login.ok);
    const request = transport.request.bind(transport);
    transport.request = async input => {
      const response = await request(input);
      return input.path === PLATFORM_APP_PROFILE_PASSWORD_PATH
        ? { ...response, status: 401, body: '{"error":"auth/invalid"}' } : response;
    };
    const result = await client.changePassword({ currentPassword: "old password", newPassword: "new password", confirmation: "new password" });
    assert.equal(result.status, 401);
    assert.equal(client.getPasswordChangeNotice(), "outcome-unknown");
    assert.equal(client.getAuthorizedSession(), null);
    assert.equal(options.store.map.has(platformLoginStorageKey(login.value.deviceId)), false);
    assert.equal(gateway.requestLog.filter(request => request.path === PLATFORM_APP_PROFILE_PASSWORD_PATH).length, 1);
  });
});

test("native password: a lost response and interrupted cleanup cannot revive stale credentials", async () => {
  await withGateway({}, async gateway => {
    gateway.addAccount("alice", "old password");
    const options = { gateway, clock: gateway.clock, store: makeStore(), seed: await makeSeedIdentity() };
    const { client, transport } = await makeClient(options);
    assert.ok((await client.init()).ok);
    const login = await client.login({ username: "alice", password: "old password" });
    assert.ok(login.ok);
    const request = transport.request.bind(transport);
    transport.request = async input => {
      const result = await request(input);
      if (input.path === PLATFORM_APP_PROFILE_PASSWORD_PATH) throw new PlatformTransportError("network", "reply lost after commit");
      return result;
    };
    options.store.failNextDelete();
    const result = await client.changePassword({ currentPassword: "old password", newPassword: "new password", confirmation: "new password" });
    assert.equal(result.error, "storage");
    assert.equal(client.getPasswordChangeNotice(), "local-retirement-pending");
    assert.equal(client.getAuthorizedSession(), null);
    assert.equal(options.store.map.has(platformLoginStorageKey(login.value.deviceId)), true);
    assert.equal((await client.login({ username: "alice", password: "new password" })).error, "storage");
    const { client: restart } = await makeClient({ ...options, bootId: "password-retirement" });
    assert.ok((await restart.init()).ok);
    assert.equal(restart.getAuthorizedSession(), null);
    assert.equal(options.store.map.has(platformLoginStorageKey(login.value.deviceId)), false);
    assert.ok((await restart.login({ username: "alice", password: "new password" })).ok);
  });
});

test("logout: a confirmation queued behind a different login cannot sign out that account", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    gateway.addAccount("bob", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    assert.ok((await client.init()).ok);
    const original = await client.login({ username: "alice", password: "pw" });
    assert.ok(original.ok);
    const switchLogin = client.login({ username: "bob", password: "pw" });
    const logout = client.logout({ offline: true, expectedLoginSessionId: original.value.loginSessionId });
    assert.ok((await switchLogin).ok);
    assert.equal((await logout).error, "stale-generation");
    assert.equal(client.getAccountProfile().username, "bob");
  });
});

test("navigation admission tracks durable login, expiry and revoked refresh", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    const observed = [];
    const unsubscribe = client.subscribeSession(() => observed.push(client.getAuthorizedSession()?.loginSessionId ?? null));
    assert.equal(client.getAuthorizedSession(), null);
    const login = await client.login({ username: "alice", password: "pw" });
    assert.ok(login.ok);
    assert.deepEqual(observed, [login.value.loginSessionId]);
    gateway.sessions.get(login.value.loginSessionId).revoked = true;
    assert.equal((await client.refresh()).ok, false);
    assert.equal(client.getAuthorizedSession(), null);
    assert.equal(observed.at(-1), null);
    const second = await client.login({ username: "alice", password: "pw" });
    assert.ok(second.ok);
    clock.value = second.value.absoluteExpiresAt;
    assert.equal(client.getAuthorizedSession(), null);
    unsubscribe();
  });
});

test("login: an injected Hermes-safe digest produces byte-identical fingerprints and proofs", async () => {
  // Device evidence (app-release.apk on an Android 16 emulator): Hermes has no `crypto.subtle`, so
  // the shared protocol's default SHA-256 throws inside `init()` ("Cannot read property 'subtle' of
  // undefined") and the whole platform account silently failed to wire. The Android bootstrap now
  // injects `platformSha256` (@noble/hashes). This test pins that a rejected `crypto.subtle` path is
  // never used and that the digest is byte-identical to the gateway's own SHA-256, because the fake
  // gateway recomputes every key fingerprint with node:crypto and rejects a mismatch.
  const clock = { value: 1_700_000_000_000 };
  const probe = new Uint8Array([0, 1, 2, 253, 254, 255, 128, 127]);
  assert.equal(
    Buffer.from(await platformSha256(probe)).toString("hex"),
    createHash("sha256").update(probe).digest("hex"),
    "the Hermes-safe digest must be byte-identical to the gateway's SHA-256",
  );
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed, sha256: platformSha256 });
    assert.equal((await client.init()).ok, true, "init must not depend on crypto.subtle");
    const res = await client.login({ username: "alice", password: "pw" });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(client.getSession()?.accountId, res.value.accountId);
  });
});

test("login: a secure-store write failure is recoverable and never commits a session", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    store.failNextSet();
    const res = await client.login({ username: "alice", password: "pw" });
    assert.equal(res.ok, false);
    assert.equal(res.error, "storage");
    assert.equal(res.recoverable, true);
    assert.equal(client.getSession(), null);
    assert.equal(store.map.size, 0);
  });
});

test("refresh: 30s recovery window reuses the same requestId and does not double-rotate", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    assert.equal(login.ok, true);

    // Access expired → a refresh is due.
    clock.value += 900_001;
    store.failNextSet();
    const first = await client.refresh();
    assert.equal(first.ok, false);
    assert.equal(first.error, "storage");
    assert.equal(client.getSession()?.rotation, 1, "durable record must not advance on storage failure");

    // Retry within the window: same requestId + same (old) refresh token recovers the committed reply.
    const second = await client.refresh();
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.value.rotation, 2, "rotation advanced exactly once");
    assert.equal(client.getSession()?.rotation, 2);

    // Only ONE rotation reached the gateway even though two target requests were sent.
    const rotations = [...gateway.sessions.values()].map((s) => s.rotation);
    assert.deepEqual(rotations, [2]);
  });
});

test("refresh: after the 30s window a replay must reauthenticate (no infinite retry)", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });

    clock.value += 900_001;
    store.failNextSet();
    await client.refresh(); // server rotated, client storage failed

    // Move past both the client pending window and the gateway retry window.
    clock.value += 31_000;
    const res = await client.refresh();
    assert.equal(res.ok, false);
    assert.ok(["unauthorized", "conflict"].includes(res.error), "expected reauth, got " + res.error);
  });
});

test("refresh: a client restart must reauthenticate rather than reuse a rotated token", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const first = await makeClient({ gateway, clock, store, seed, bootId: "boot-1" });
    await first.client.init();
    await first.client.login({ username: "alice", password: "pw" });

    clock.value += 900_001;
    store.failNextSet();
    await first.client.refresh(); // committed server-side, client persisted nothing

    // A fresh client instance shares the same store + device key: it recovers rotation 1 only.
    const second = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    await second.client.init();
    assert.equal(second.client.getSession()?.rotation, 1);
    const res = await second.client.refresh(); // new requestId + now-rotated token
    assert.equal(res.ok, false);
    assert.ok(["conflict", "unauthorized"].includes(res.error), "expected reauth, got " + res.error);
  });
});

test("refresh: two concurrent callers share one in-flight rotation", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });

    clock.value += 900_001;
    const [a, b] = await Promise.all([client.refresh(), client.refresh()]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(a.value.rotation, 2);
    assert.equal(b.value.rotation, 2);
    assert.equal(a.value.accessToken, b.value.accessToken);
    const rotations = [...gateway.sessions.values()].map((s) => s.rotation);
    assert.deepEqual(rotations, [2], "exactly one rotation");
  });
});

test("refresh: a response that tries to extend the absolute expiry is rejected", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });

    // Tamper: every refresh reply reports a later absolute expiry.
    const originalReply = gateway.reply.bind(gateway);
    gateway.reply = (session) => {
      const reply = originalReply(session);
      reply.principal.absoluteExpiresAt += 60_000;
      return reply;
    };
    clock.value += 900_001;
    const res = await client.refresh();
    assert.equal(res.ok, false);
    assert.equal(res.error, "invalid-response");
  });
});

// Seed previously established binding state independently of lease issuance.
async function seedBoundScope(store, lease, marker = "a") {
  const scope = createPlatformScope({ accountId: lease.accountId, hostId: lease.hostId,
    registrationId: lease.registrationId, bindingId: `b_${marker.repeat(32)}` });
  await store.set(PLATFORM_SCOPE_RECORD_KEY, platformCanonicalJson(scope));
  return scope;
}

test("logout: offline retires durable state locally without claiming a center revocation", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const accountId = gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    assert.equal(login.ok, true);
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(act.ok, true, JSON.stringify(act));
    const scope = await seedBoundScope(store, act.value.lease);
    await store.set(platformScopedStorageKey(scope, "drafts"), "draft-1");

    const out = await client.logout({ offline: true });
    assert.equal(out.ok, true);
    assert.equal(out.value.serverRevoked, false);
    assert.equal(out.value.localRetired, true);
    assert.equal(client.getSession(), null);
    assert.equal(client.getScope(), null);
    assert.equal(store.map.get(platformLoginStorageKey(login.value.deviceId)), undefined);
    assert.equal(store.map.get(platformScopedStorageKey(scope, "drafts")), undefined);
    assert.equal(store.map.get(PLATFORM_SCOPE_RECORD_KEY), undefined);
  });
});

test("overlay requests bind bearer, device, registration and signed body; reject invalid responses", async () => {
  const clock = { value: Date.now() };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const { client } = await makeClient({ gateway, clock, store, seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const { value: { registrationId } } = await client.registerPhone();
    const hostname = "cetus-phone-abcdefgh";
    gateway.overlayReply = { authKey: "one-use-secret", keyId: "key-id", expiresAt: clock.value + 60_000, hostname };
    assert.deepEqual((await client.enrollOverlay(registrationId)).value, gateway.overlayReply);
    assert.equal((await client.reportOverlay(registrationId, "n123", hostname)).error, "invalid-response");
    gateway.overlayReply = { status: "enrolled" };
    assert.deepEqual((await client.reportOverlay(registrationId, "n123", hostname)).value, gateway.overlayReply);
    assert.equal((await client.enrollOverlay(registrationId)).error, "invalid-response");
    assert.equal(JSON.stringify([...store.map]).includes("one-use-secret"), false);
    assert.equal(JSON.stringify(gateway.requestLog).includes("one-use-secret"), false);
  });
});

test("logout: an unconfirmed server logout is reported serverRevoked:false but local is retired", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    gateway.failLogout = true;
    const out = await client.logout();
    assert.equal(out.ok, true);
    assert.equal(out.value.serverRevoked, false, "never display an unconfirmed logout as center-revoked");
    assert.equal(out.value.localRetired, true);
    assert.equal(client.getSession(), null);
  });
});

test("logout: a secure-store delete failure is a recoverable error, not a fake safe logout", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    store.failNextDelete();
    const out = await client.logout({ offline: true });
    assert.equal(out.ok, false, "a failed durable delete is a recoverable error");
    assert.equal(out.error, "storage");
    // C-08: the durable retirement intent is staged BEFORE the failing delete, so
    // the credentials are fenced in memory immediately. The error is about the
    // cleanup, never a claim that the account is still usable.
    assert.equal(client.getSession(), null, "a staged retirement fences in-memory credentials");
    // Recovery: clearing the failure and booting again finishes the persisted
    // retirement instead of hydrating the credentials that remain on disk.
    store.clearDeleteFailures();
    const { client: restored } = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    assert.equal((await restored.init()).ok, true);
    assert.equal(restored.getSession(), null, "recoverable cleanup failure never re-hydrates credentials");
    assert.equal(restored.getScope(), null, "no business scope is revived by a failed logout");
    assert.equal(store.map.get(platformLoginStorageKey(restored.getDeviceId())), undefined);
  });
});

test("lease: a structured denial distinguishes a missing member from a missing phone grant (C-10)", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock, leaseDenial: "missing-phone-grant" }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    await primeTime(client);

    // The production gateway attaches `reason` only to this endpoint's authenticated 403, so the
    // client may surface it as a structured detail. The UI must then say "this phone has no grant"
    // instead of a generic permission refused that also covers a missing host membership.
    const deniedGrant = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(deniedGrant.ok, false);
    assert.equal(deniedGrant.error, "server");
    assert.equal(deniedGrant.recoverable, false);
    assert.equal(deniedGrant.code, "permission/denied");
    assert.equal(deniedGrant.detail, "missing-phone-grant");

    gateway.leaseDenial = "missing-member";
    const deniedMember = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(deniedMember.ok, false);
    assert.equal(deniedMember.detail, "missing-member");

    // Unknown and invisible hosts deliberately produce the SAME detail (no host-existence oracle).
    const unknownHost = "h_" + "f".repeat(32);
    const deniedUnknown = await client.activate({ hostId: unknownHost, registrationId: reg.value.registrationId });
    assert.equal(deniedUnknown.ok, false);
    assert.equal(deniedUnknown.detail, "missing-member");

    gateway.leaseDenial = null;
    const granted = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(granted.ok, true, JSON.stringify(granted));
    assert.equal(granted.value.lease.hostId, gateway.hostId);
  });
});

test("register + discovery: phone registration and instance/registration listing round-trip", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });

    const reg = await client.registerPhone();
    assert.equal(reg.ok, true, JSON.stringify(reg));
    assert.equal(reg.value.approval, "approved");
    assert.equal(reg.value.deviceId, client.getDeviceId());

    const instances = await client.listInstances();
    assert.equal(instances.ok, true);
    assert.equal(instances.value.length, 1);
    assert.equal(instances.value[0].hostId, gateway.hostId);

    const registrations = await client.listRegistrations();
    assert.equal(registrations.ok, true);
    assert.equal(registrations.value.length, 1);
  });
});

test("computer directory negotiates presence on the existing proof route with legacy fallback", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const list = await client.listInstances();
    assert.equal(list.ok, true);
    const requestsBefore = gateway.requestLog.length;
    assert.deepEqual(await client.listComputerDirectory(), { ok: true, value: { rows: list.value, presence: null } });
    const requests = gateway.requestLog.slice(requestsBefore);
    assert.deepEqual(requests.map(request => request.path), ["/api/v1/auth/challenges", "/api/v1/app/instances"]);
    assert.equal(requests[0].headers[PLATFORM_INSTANCE_PRESENCE_HEADER], undefined);
    assert.equal(requests[1].headers[PLATFORM_INSTANCE_PRESENCE_HEADER], PLATFORM_INSTANCE_PRESENCE_VERSION);

    const sample = { hostId: gateway.hostId, state: "online", validForMs: 40_000 };
    gateway.computerDirectory = rows => ({ schemaVersion: 1, rows, presence: [sample] });
    assert.deepEqual(await client.listComputerDirectory(), { ok: true, value: { rows: list.value, presence: [sample] } });
    assert.deepEqual(await client.listInstances(), list, "legacy calls still receive strict instance rows");
    for (const presence of [[{ ...sample, hostId: "h_" + "f".repeat(32) }], [sample, sample],
      [{ ...sample, validForMs: 60_001 }], [{ ...sample, validForMs: 0 }], [{ ...sample, state: "unknown" }]]) {
      gateway.computerDirectory = rows => ({ schemaVersion: 1, rows, presence });
      assert.equal((await client.listComputerDirectory()).error, "invalid-response");
    }
    gateway.computerDirectory = rows => ({ schemaVersion: 1, rows, presence: Array(1_500).fill(sample) });
    assert.deepEqual(await client.listComputerDirectory(), { ok: true, value: { rows: list.value, presence: null } },
      "an opt-in response over the existing size limit retries the legacy rows");
  });
});

test("Bot DSH host reads and CAS writes use approved registration proof and exact paths", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    const { registrationId } = reg.value;
    assert.equal((await client.listBotDshHosts(registrationId)).code, "permission/denied");

    const nodeId = "bn_" + "a".repeat(32);
    const host = { hostId: gateway.hostId, displayName: "Host One", displayAlias: "Studio", status: "revoked", revision: 0, grantEpoch: 0 };
    gateway.botDshDirectory = { nodeId, hosts: [host] };
    const start = gateway.requestLog.length;
    assert.deepEqual(await client.listBotDshHosts(registrationId), { ok: true, value: gateway.botDshDirectory });
    const input = { nodeId, hostId: host.hostId, registrationId, enabled: true, expectedRevision: 0 };
    assert.deepEqual(await client.setBotDshHostGrant(input), {
      ok: true, value: { ...host, status: "enabled", revision: 1, grantEpoch: 1 },
    });
    const [getProof, get, postProof, post] = gateway.requestLog.slice(start);
    assert.deepEqual([get.method, get.path, get.body], ["GET", PLATFORM_APP_BOT_DSH_HOSTS_PATH, null]);
    assert.deepEqual([post.method, post.path, post.body], ["POST", PLATFORM_APP_BOT_DSH_GRANTS_PATH, platformCanonicalJson(input)]);
    for (const [proof, target] of [[getProof, get], [postProof, post]]) {
      const challenge = JSON.parse(proof.body);
      assert.equal(challenge.path, target.path);
      assert.equal(challenge.registrationId, registrationId);
      assert.equal(challenge.hostId, null);
      assert.equal(challenge.bodyDigest, sha256Hex(target.body ?? ""));
      assert.equal(JSON.parse(fromUtf8(b64urlDecode(target.headers["x-platform-identity"]))).registrationId, registrationId);
    }
    assert.equal((await client.setBotDshHostGrant(input)).code, "revision/conflict");
    assert.equal((await client.setBotDshHostGrant({ ...input, registrationId: "wrong" })).error, "invalid-input");
    const revoked = await client.setBotDshHostGrant({ ...input, enabled: false, expectedRevision: 1 });
    assert.equal(revoked.value.status, "revoked");
    assert.equal(revoked.value.revision, 2);
    const fakeRegistration = "reg_" + b64urlEncode(randomBytes(16));
    assert.equal((await client.listBotDshHosts(fakeRegistration)).code, "device/not-approved");
  });
});

test("P7 space policy list and CAS writes use registered App proof, exact bodies and strict response checks", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    gateway.addAccount("alice", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const { registrationId } = (await client.registerPhone()).value;
    const nodeId = "bn_" + "a".repeat(32);
    const target = { registrationId, nodeId, botId: "mybot" };

    assert.deepEqual(await client.listBotSpacePolicies(target), { ok: true, value: null }, "a Gateway without the route hides the entry");
    gateway.botSpaces = { nodeId, botId: "mybot", policyRevision: 0, items: [] };
    const start = gateway.requestLog.length;
    assert.deepEqual(await client.listBotSpacePolicies(target), { ok: true, value: { policyRevision: 0, items: [] } });
    const input = {
      ...target, spaceId: "sp_personal", kind: "personal", enabled: true, egress: false, expectedRevision: 0,
      resources: [
        { resourceType: "knowledge-library", resourceId: "lib_notion", provider: "notion", actions: ["read", "write"] },
        { resourceType: "connector", resourceId: "google", actions: ["read"] },
      ],
    };
    assert.deepEqual(await client.setBotSpacePolicy(input), { ok: true, value: { spaceId: "sp_personal", revision: 1, policyRevision: 1 } });
    const [listProof, list, postProof, post] = gateway.requestLog.slice(start);
    assert.deepEqual([list.method, list.path, list.body], ["POST", PLATFORM_APP_BOT_SPACES_LIST_PATH, platformCanonicalJson(target)]);
    assert.deepEqual([post.method, post.path, post.body], ["POST", PLATFORM_APP_BOT_SPACES_POLICY_PATH, platformCanonicalJson(input)]);
    for (const [proof, request] of [[listProof, list], [postProof, post]]) {
      const challenge = JSON.parse(proof.body);
      assert.equal(challenge.path, request.path);
      assert.equal(challenge.registrationId, registrationId);
      assert.equal(challenge.bodyDigest, sha256Hex(request.body));
    }
    const listed = await client.listBotSpacePolicies(target);
    assert.equal(listed.value.items[0].resources[0].revision, 1);

    assert.equal((await client.setBotSpacePolicy(input)).code, "revision/conflict");
    // Local validation with the shared parser: no request leaves the phone.
    const count = gateway.requestLog.length;
    for (const bad of [
      { ...input, registrationId: undefined },
      { ...input, resources: [{ resourceType: "knowledge-library", resourceId: "lib", provider: "obsidian", actions: ["write"] }] },
      { ...input, resources: [{ resourceType: "connector", resourceId: "google", actions: ["write"] }] },
      { ...input, resources: [{ resourceType: "dsh-host", resourceId: "h_1", actions: ["dispatch"], revision: 1 }] },
      { ...input, kind: "admin" },
    ]) assert.equal((await client.setBotSpacePolicy(bad)).error, "invalid-input");
    assert.equal(gateway.requestLog.length, count);

    // Responses are validated strictly.
    gateway.botSpaces.policyReply = body => ({ spaceId: "sp_other", revision: 9, policyRevision: 9 });
    assert.equal((await client.setBotSpacePolicy({ ...input, expectedRevision: 1 })).error, "invalid-response");
    gateway.botSpaces.policyReply = () => ({ spaceId: "sp_personal", revision: 2, policyRevision: 3, extra: true });
    assert.equal((await client.setBotSpacePolicy({ ...input, expectedRevision: 2 })).error, "invalid-response");
    gateway.botSpaces.reply = () => ({ policyRevision: 1, items: [{ ...listed.value.items[0], botId: "other" }] });
    assert.equal((await client.listBotSpacePolicies(target)).error, "invalid-response", "grant of another Bot");
    gateway.botSpaces.reply = () => ({ policyRevision: 1, items: [{ ...listed.value.items[0], resources: [{ resourceType: "connector", resourceId: "google", actions: ["read"] }] }] });
    assert.equal((await client.listBotSpacePolicies(target)).error, "invalid-response", "resource without revision");
    delete gateway.botSpaces.reply;
    assert.equal((await client.listBotSpacePolicies({ ...target, botId: "nobot" })).code, "permission/denied");
  });
});

test("Gateway Skill resources send the capability header on challenge and request and require its echo", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async gateway => {
    const accountId = gateway.addAccount("alice", "pw");
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const { registrationId } = (await client.registerPhone()).value;

    // An older Gateway has no such proof route: its challenge answers 400 request/invalid.
    assert.deepEqual(await client.skillResource("list", registrationId, { limit: 50 }), { ok: true, value: { supported: false } });

    const id = c => c.repeat(32);
    const target = { targetKind: "host", targetId: gateway.hostId, accountId };
    const item = { skillId: `skill_${id("a")}`, slug: "plan", name: "Roadmap", description: "", ownerKind: "personal", ownerId: accountId,
      revision: 3, publishMode: "confirm", role: "maintain", currentReleaseId: `release_${id("2")}`, currentVersion: "2.0", grants: [],
      targets: [target], installs: [{ target, desiredReleaseId: `release_${id("2")}`, desiredVersion: "2.0", desiredRevision: 2, state: "applied",
        action: "install", appliedReleaseId: `release_${id("2")}`, appliedVersion: "2.0", appliedRevision: 2 }],
      canFork: false, releases: [{ releaseId: `release_${id("2")}`, version: "2.0", createdAt: 2 }], removals: [] };
    const requests = [];
    let listReply = { items: [item] };
    gateway.skillResources = {
      handle(method, body, identity) {
        requests.push({ method, body, identity });
        if (method === "list") return listReply;
        if (method === "preview") return { revision: 3, changeDigest: "d".repeat(64), diff: { files: [], scopeChanges: ["targets"], targets: [target] },
          confirmationId: `confirmation_${id("c")}`, expiresAt: clock.value + 300_000 };
        return { revision: 4, state: "uninstalled" };
      },
    };
    const start = gateway.requestLog.length;
    assert.deepEqual(await client.skillResource("list", registrationId, { limit: 50 }), { ok: true, value: { supported: true, value: listReply } });
    const [challenge, list] = gateway.requestLog.slice(start);
    assert.equal(challenge.headers["x-cetus-resources"], "resources/v1");
    assert.equal(list.headers["x-cetus-resources"], "resources/v1");
    // Every skill request asks for library mode; only the list body reports whether it is on.
    assert.equal(list.headers["x-cetus-skill-library"], "resources/library/v1");
    assert.deepEqual([list.method, list.path, list.body], ["POST", "/api/v1/app/resources/skills/list", platformCanonicalJson({ limit: 50 })]);
    const challengeBody = JSON.parse(challenge.body);
    assert.equal(challengeBody.path, list.path);
    assert.equal(challengeBody.registrationId, registrationId);
    assert.equal(challengeBody.bodyDigest, sha256Hex(list.body));

    const preview = { operationId: `operation_${id("1")}`, expectedRevision: 3, action: "remove",
      change: { skillId: item.skillId, mode: "local", targetId: gateway.hostId } };
    const previewed = await client.skillResource("preview", registrationId, preview);
    assert.equal(previewed.value.value.confirmationId, `confirmation_${id("c")}`);
    const commit = { operationId: `operation_${id("2")}`, expectedRevision: 3, skillId: item.skillId, mode: "local", targetId: gateway.hostId,
      confirmationId: `confirmation_${id("c")}` };
    assert.deepEqual(await client.skillResource("remove", registrationId, commit), { ok: true, value: { supported: true, value: { revision: 4, state: "uninstalled" } } });
    assert.deepEqual(requests.slice(1).map(r => [r.method, r.body, r.identity.registrationId]), [["preview", preview, registrationId], ["remove", commit, registrationId]]);

    // Invalid input is refused locally; an unexpected result shape is never accepted.
    const count = gateway.requestLog.length;
    assert.equal((await client.skillResource("remove", registrationId, { ...commit, confirmationId: "nope" })).error, "invalid-input");
    assert.equal(gateway.requestLog.length, count);
    listReply = { items: [{ ...item, extra: true }] };
    assert.equal((await client.skillResource("list", registrationId, { limit: 50 })).error, "invalid-response");

    listReply = { items: [item], library: true };
    assert.deepEqual(await client.skillResource("list", registrationId, { limit: 50 }), { ok: true, value: { supported: true, value: listReply } });
    assert.equal(gateway.requestLog.at(-1).headers["x-cetus-skill-library"], "resources/library/v1");
    listReply = { items: [item], library: false };
    assert.equal((await client.skillResource("list", registrationId, { limit: 50 })).error, "invalid-response");

    // A 2xx without the echoed header is treated as a Gateway without this API.
    listReply = { items: [item] };
    gateway.skillResources.echo = false;
    assert.deepEqual(await client.skillResource("list", registrationId, { limit: 50 }), { ok: true, value: { supported: false } });
  });
});

test("lease: bounded expiry and signed envelope without establishing a binding", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const accountId = gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    const login = await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(act.ok, true, JSON.stringify(act));
    const lease = act.value.lease;
    assert.equal(lease.accountId, accountId);
    assert.equal(lease.expiresAt, Math.min(lease.issuedAt + 86_400_000, login.value.absoluteExpiresAt));
    assert.ok(lease.expiresAt <= login.value.absoluteExpiresAt);
    assert.deepEqual(act.value.signedLease.payload, lease);
    assert.equal(client.getScope(), null);
    assert.equal(store.map.has(PLATFORM_SCOPE_RECORD_KEY), false);

    // A lease that outlives the login absolute expiry cannot be minted within a short absolute window.
    assert.ok(lease.expiresAt - lease.issuedAt <= 86_400_000);
  });
});

test("lease: signed leases for the wrong host or login are rejected", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    await primeTime(client);
    for (const tamper of ["host", "login"]) {
      gateway.leaseTamper = tamper;
      const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
      assert.equal(act.ok, false, tamper);
      assert.equal(act.error, "lease-invalid");
      assert.equal(client.getScope(), null, "no scope committed on a rejected lease");
    }
  });
});

test("lease: a lease whose absolute expiry differs from the session is rejected", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    gateway.leaseTamper = "absolute";
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(act.ok, false);
    assert.equal(act.error, "lease-invalid");
  });
});

test("lease: a 15-min access expiry does not invalidate a still-valid lease", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(act.ok, true);
    const scopeBefore = client.getScope();

    // Past the 15-minute access window but well inside the 24h lease.
    clock.value += 900_001;
    assert.ok(act.value.lease.expiresAt > clock.value);
    const list = await client.listInstances(); // triggers transparent access refresh
    assert.equal(list.ok, true);
    assert.deepEqual(client.getScope(), scopeBefore, "lease scope survives an access-token refresh");
  });
});

test("single-account switch: switching account durably retires the old scope's state", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw-a");
    gateway.addAccount("bob", "pw-b");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await primeTime(client);

    await client.login({ username: "alice", password: "pw-a" });
    const regA = await client.registerPhone();
    const actA = await client.activate({ hostId: gateway.hostId, registrationId: regA.value.registrationId });
    assert.equal(actA.ok, true);
    const scopeA = await seedBoundScope(store, actA.value.lease);
    const draftKeyA = platformScopedStorageKey(scopeA, "drafts");
    await store.set(draftKeyA, "alice-draft");

    // Switch to bob: old account's scoped state + scope record must be gone BEFORE the new record.
    const switchRes = await client.login({ username: "bob", password: "pw-b" });
    assert.equal(switchRes.ok, true);
    assert.equal(client.getSession()?.accountId, switchRes.value.accountId);
    assert.notEqual(switchRes.value.accountId, actA.value.lease.accountId);
    assert.equal(store.map.get(draftKeyA), undefined, "old account draft state was retired");
    assert.equal(store.map.get(PLATFORM_SCOPE_RECORD_KEY), undefined, "old scope record was retired");
    assert.equal(client.getScope(), null);

    // Different account on the SAME host maps to a different scoped key → cannot read/overwrite.
    const regB = await client.registerPhone();
    const actB = await client.activate({ hostId: gateway.hostId, registrationId: regB.value.registrationId });
    assert.equal(actB.ok, true);
    assert.equal(client.getScope(), null);
    const scopeB = await seedBoundScope(store, actB.value.lease, "b");
    assert.notEqual(platformScopedStorageKey(scopeA, "drafts"), platformScopedStorageKey(scopeB, "drafts"));
  });
});

test("scope: scoped storage keys stay inside the native secure-store key bound", () => {
  // Real identifiers are fixed-length (acc_/reg_ + 22 base64url chars, h_/b_ + 32 hex chars) and the
  // native PlatformSecureStore rejects logical keys longer than 200 characters. The key must be
  // derived from a bounded digest, never from the verbose canonical scope JSON.
  const scope = {
    schemaVersion: 1,
    accountId: "acc_" + "a".repeat(22),
    hostId: "h_" + "b".repeat(32),
    registrationId: "reg_" + "c".repeat(22),
    bindingId: "b_" + "d".repeat(32),
  };
  const keys = PLATFORM_RETIREMENT_CATEGORIES.map((category) => platformScopedStorageKey(scope, category));
  for (const key of keys) assert.ok(key.length <= 200, `secure-store key too long (${key.length}): ${key}`);
  assert.equal(new Set(keys).size, keys.length, "each category has its own key");
  assert.equal(platformScopedStorageKey(scope, "drafts"), platformScopedStorageKey(scope, "drafts"));
  assert.match(platformScopedStorageKey(scope, "drafts"), /^dsh-mobile\.platform\.drafts\.v1\.[A-Za-z0-9_-]{43}$/);
});

for (const change of ["legacy", "origin", "platformId", "scope-only"]) {
  test(`init: ${change} authority migration retires the binding before business requests`, async () => {
    const clock = { value: 1_700_000_000_000 };
    await withGateway({ clock }, async (gateway) => {
      gateway.addAccount("alice", "pw");
      const store = makeStore();
      const seed = await makeSeedIdentity();
      const options = { gateway, clock, store, seed, platformId: gateway.issuer };
      const { client } = await makeClient(options);
      await client.init();
      const { value: login } = await client.login({ username: "alice", password: "pw" });
      const key = platformLoginStorageKey(login.deviceId);
      const scope = createPlatformScope({ accountId: login.accountId, hostId: gateway.hostId,
        registrationId: "reg_" + "r".repeat(16), bindingId: "b_" + "a".repeat(32) });
      const storedScope = change === "legacy" || change === "scope-only" ? scope : { ...scope, platformOrigin: gateway.origin, platformId: gateway.issuer };
      await store.set(PLATFORM_SCOPE_RECORD_KEY, JSON.stringify(storedScope));
      await store.set(platformScopedStorageKey(scope, "drafts"), "old draft");
      if (change === "legacy") {
        const { platformOrigin, platformId, ...unbound } = login;
        await store.set(key, JSON.stringify({ ...unbound, schemaVersion: 1 }));
      }
      if (change === "origin") gateway.origin = "https://new-platform.example";
      if (change === "platformId") options.platformId = "replacement";
      gateway.requestLog.length = 0;
      const { client: restarted } = await makeClient(options);
      assert.equal((await restarted.init()).ok, true);
      assert.equal(restarted.getScope(), null);
      assert.equal(store.map.has(platformScopedStorageKey(scope, "drafts")), false);
      if (change !== "scope-only") {
        assert.equal(restarted.getSession(), null);
        assert.equal(store.map.has(key), false);
        assert.equal((await restarted.registerPhone()).error, "not-logged-in");
        assert.equal((await restarted.refresh()).error, "not-logged-in");
        assert.equal(gateway.requestLog.length, 0);
      } else {
        assert.equal(restarted.getSession()?.loginSessionId, login.loginSessionId);
      }
    });
  });
}

test("init: a future-schema session record is refused and never deleted", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const deviceId = await deriveDeviceId(seed.publicKey);
    const key = platformLoginStorageKey(deviceId);
    const future = JSON.stringify({ schemaVersion: 3, deviceId, accountId: "acc_future_future_future" });
    await store.set(key, future);

    const { client } = await makeClient({ gateway, clock, store, seed });
    const init = await client.init();
    assert.equal(init.ok, true);
    assert.equal(client.isFutureSchemaBlocked(), true);
    assert.equal(client.getSession(), null);
    assert.equal(store.map.get(key), future, "future-schema record must not be deleted/reinterpreted");
    // A blocked client refuses to log in over the future record.
    const res = await client.login({ username: "alice", password: "pw" });
    assert.equal(res.ok, false);
    assert.equal(res.error, "storage");
  });
});

test("init: a future-schema scope record is refused and never deleted", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const futureScope = JSON.stringify({ schemaVersion: 2, accountId: "acc_x", hostId: "h_" + "0".repeat(32), registrationId: "reg_x", bindingId: "b_" + "0".repeat(32) });
    await store.set(PLATFORM_SCOPE_RECORD_KEY, futureScope);
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    assert.equal(client.isFutureSchemaBlocked(), true);
    assert.equal(store.map.get(PLATFORM_SCOPE_RECORD_KEY), futureScope);
  });
});

test("status: describeStatus discriminates lease-expired vs ready without a UI state machine", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });

    const ready = client.describeStatus({
      hasNetwork: true,
      registration: { approval: "approved" },
      instance: { approval: "approved", mode: "exclusive", exclusiveOwnerAccountId: act.value.lease.accountId, pendingModeOperationId: null },
      membership: { status: "enabled" },
      phoneGrant: { status: "enabled" },
      policy: { policyRevision: 1, appliedRevision: 1, unconfirmed: false },
      lease: { issuedAt: act.value.lease.issuedAt, expiresAt: act.value.lease.expiresAt },
      hasActionCapability: true,
    });
    assert.equal(ready.kind, "ready");
    assert.equal(ready.ready, true);

    clock.value = act.value.lease.expiresAt + 1;
    const expired = client.describeStatus({
      hasNetwork: true,
      registration: { approval: "approved" },
      instance: { approval: "approved", mode: "exclusive", exclusiveOwnerAccountId: act.value.lease.accountId, pendingModeOperationId: null },
      membership: { status: "enabled" },
      phoneGrant: { status: "enabled" },
      policy: { policyRevision: 1, appliedRevision: 1, unconfirmed: false },
      lease: { issuedAt: act.value.lease.issuedAt, expiresAt: act.value.lease.expiresAt },
      hasActionCapability: true,
    });
    assert.equal(expired.kind, "lease-expired");

    const pending = client.describeStatus({
      hasNetwork: true,
      registration: { approval: "pending" },
      instance: null,
      membership: null,
      phoneGrant: null,
      policy: null,
      lease: null,
      hasActionCapability: false,
    });
    assert.equal(pending.kind, "pending-approval");
  });
});

test("trust: bootstrapTrustKeys adopts a signed keyset with no Cookie/Bearer and persists durable anchors", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();

    const res = await client.bootstrapTrustKeys();
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.value.keyset.issuer, gateway.issuer);
    assert.equal(res.value.keyset.version, 1);
    assert.ok(res.value.seenKeys.length >= 1);
    assert.deepEqual(res.value.genesisRoot, res.value.root, "the genesis root is pinned on first contact");
    assert.equal(client.getTrust()?.keyset.issuer, gateway.issuer);

    // Trust endpoints must never carry credentials.
    const keysReq = gateway.requestLog.find((r) => r.path === "/api/v1/trust/keys");
    assert.ok(keysReq);
    assert.equal(keysReq.headers["authorization"], undefined);
    assert.equal(keysReq.headers["cookie"], undefined);

    // A fresh client loads the persisted anchors at init().
    const { client: restored } = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    await restored.init();
    assert.equal(restored.getTrust()?.keyset.issuer, gateway.issuer);
  });
});

test("trust: anchors from a replaced platform authority are discarded and re-bootstrapped", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();

    // The platform instance BEFORE the rebuild: pinned authority, persisted anchors, verified time.
    const oldPin = gateway.issuer;
    const { client: oldClient } = await makeClient({ gateway, clock, store, seed, bootId: "boot-old", platformId: oldPin });
    assert.equal((await oldClient.init()).ok, true);
    assert.equal((await oldClient.bootstrapTrustKeys()).ok, true);
    await primeTime(oldClient);
    assert.equal(oldClient.getTrust()?.keyset.issuer, oldPin);
    assert.ok(store.map.has(TRUST_STORE_KEY), "the old authority's anchors are persisted");
    assert.ok(Number(JSON.parse(store.map.get(TIME_STORE_KEY)).lastTrustedNow) > 0, "a verified time high-water is persisted");

    // Rebuild: same App data, NEW issuer, and a clock behind the previous high-water.
    clock.value -= 120_000;
    gateway.issuer = "gw-rebuilt";
    gateway.issuerNotBefore = undefined; // a rebuilt authority publishes fresh key windows

    const { client: nextClient } = await makeClient({ gateway, clock, store, seed, bootId: "boot-new", platformId: gateway.issuer });
    assert.equal((await nextClient.init()).ok, true);
    assert.equal(nextClient.getTrust(), null, "anchors of the replaced authority are never adopted");
    assert.equal(store.map.get(TRUST_STORE_KEY), undefined, "anchors of the replaced authority are deleted");
    assert.equal(store.map.get(TIME_STORE_KEY), undefined, "the replaced authority's time high-water is deleted");

    // Without the discard this would send the OLD platform id (rejected) or inherit a high-water the
    // rebuilt authority's clock cannot reach; both used to strand login with a generic failure.
    const synced = await nextClient.syncTime();
    assert.equal(synced.ok, true, JSON.stringify(synced));
    assert.equal(nextClient.getTrust()?.keyset.issuer, gateway.issuer, "fresh anchors come from the new authority");
    assert.equal(nextClient.getTrust()?.keyset.version, 1, "a fresh bootstrap starts from the served version");

    const lastTime = gateway.requestLog.filter((r) => r.path === "/api/v1/trust/time").at(-1);
    assert.equal(JSON.parse(lastTime.body).audience.platformId, gateway.issuer, "the time request names the new authority");
    assert.ok(
      gateway.requestLog.filter((r) => r.path === "/api/v1/trust/keys").length >= 2,
      "the new authority's keyset is bootstrapped instead of reusing persisted anchors",
    );
  });
});

test("trust: a secure-store write failure never adopts unpersisted in-memory anchors", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    store.failNextSet();
    const res = await client.bootstrapTrustKeys();
    assert.equal(res.ok, false);
    assert.equal(res.error, "storage");
    assert.equal(res.recoverable, true);
    assert.equal(client.getTrust(), null, "anchors must not be adopted before a durable write");
  });
});

test("trust: syncTime bootstraps anchors first and fails closed when the time reply cannot be trusted", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed, loopbackOrigin: true });
    await client.init();
    // The transport origin here is a loopback http URL, which cannot satisfy the *.ts.net wire-origin
    // contract the parser enforces on a PlatformTimeRequest. syncTime must bootstrap trust first, then
    // fail closed instead of adopting an unverifiable anchor.
    const res = await client.syncTime();
    assert.equal(res.ok, false);
    assert.ok(["server", "invalid-response"].includes(res.error), "unexpected error " + res.error);
    assert.ok(gateway.requestLog.some((r) => r.path === "/api/v1/trust/keys"), "trust anchors are bootstrapped first");
    assert.equal(client.getTrust()?.keyset.issuer, gateway.issuer, "trust anchors were adopted before the time step");
  });
});

test("business time syncs once, reuses a same-boot anchor, refreshes an expired document and fails closed only if it cannot", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    const timeRequests = () => gateway.requestLog.filter(r => r.path === "/api/v1/trust/time").length;
    const first = await Promise.all([client.ensureBusinessTime(), client.ensureBusinessTime()]);
    assert.deepEqual(first.map(result => result.value), ["synced", "reused"]);
    assert.equal(timeRequests(), 1);
    clock.value += 120_000;
    assert.equal((await client.ensureBusinessTime()).value, "reused");
    assert.equal(timeRequests(), 1);

    const { client: rebooted } = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    await rebooted.init();
    assert.equal(rebooted.sampleTrustedTime().trusted, false);
    assert.equal((await rebooted.ensureBusinessTime()).value, "synced");
    assert.equal(timeRequests(), 2);
    const expired = rebooted.getTrust().keyset;
    clock.value = expired.expiresAt;
    assert.equal(rebooted.sampleTrustedTime().trusted, true);
    gateway.failTrustKeys = true;
    assert.equal((await rebooted.ensureBusinessTime()).ok, false, "an anchor alone cannot authorize an expired document");
    gateway.failTrustKeys = false;
    gateway.keysetVersion = 2; // the gateway re-signs hourly
    const recovered = await rebooted.ensureBusinessTime();
    assert.equal(recovered.ok, true, "the next reachable refresh recovers without operator action " + JSON.stringify(recovered));
    assert.ok(rebooted.getTrust().keyset.issuedAt > expired.issuedAt);
  });
});

test("business time refreshes an aged trust document before reusing the anchor", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.ensureBusinessTime()).value, "synced");
    clock.value = client.getTrust().keyset.issuedAt + 6 * 3_600_000;
    gateway.keysetVersion = 2;
    const before = gateway.requestLog.length;
    assert.equal((await client.ensureBusinessTime()).value, "reused");
    assert.equal(client.getTrust().keyset.version, 2);
    assert.deepEqual(gateway.requestLog.slice(before).map(r => r.path), ["/api/v1/trust/keys"]);
  });
});

test("business time cannot reuse an anchor after a clock rollback and fails closed if signed sync is rejected", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const { client } = await makeClient({ gateway, clock, store: makeStore(), seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.ensureBusinessTime()).value, "synced");
    clock.value -= 60_000;
    assert.equal(client.sampleTrustedTime().trusted, false);
    assert.equal((await client.ensureBusinessTime()).ok, false);
    assert.equal(gateway.requestLog.filter(r => r.path === "/api/v1/trust/time").length, 2);
    assert.equal(client.sampleTrustedTime().trusted, false);
  });
});

test("a warm lease signed by a new key refreshes the keyset and verifies the same lease", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const { client } = await makeClient({ gateway, clock, store, seed: await makeSeedIdentity() });
    await client.init();
    assert.equal((await client.ensureBusinessTime()).value, "synced");
    const rotated = generateKeyPairSync("ed25519");
    const publicKey = rawOf(rotated.publicKey);
    const kid = fingerprintOfRaw(publicKey);
    // Emergency rotation: the new leaf is active immediately and this install has not seen it yet.
    gateway.extraKeys = [dshLeaf(publicKey, clock.value)];
    gateway.keysetVersion = 2;
    clock.value += 60_000;
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const phone = await client.registerPhone();
    assert.equal(phone.ok, true);
    const issue = gateway.handleLease.bind(gateway);
    gateway.handleLease = (...args) => {
      const { signature, ...unsigned } = issue(...args);
      return signEnvelopeWith({ ...unsigned, kid }, rotated.privateKey);
    };

    const before = gateway.requestLog.length;
    assert.equal((await client.ensureBusinessTime()).value, "reused");
    const activation = await client.activate({ hostId: gateway.hostId, registrationId: phone.value.registrationId });
    assert.equal(activation.ok, true, JSON.stringify(activation));
    assert.equal(activation.value.signedLease.kid, kid);
    assert.equal(client.getTrust().keyset.version, 2);
    assert.equal(JSON.parse(store.map.get(TRUST_STORE_KEY)).trust.keyset.version, 2);
    assert.deepEqual(gateway.requestLog.slice(before).map(r => r.path), [
      "/api/v1/auth/challenges", "/api/v1/business-leases", "/api/v1/trust/keys",
    ]);
  });
});

test("platformEd25519Verify: real signatures verify; tampering and malformed slices fail", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = rawOf(publicKey);
  const message = utf8("canonical-signing-bytes");
  const signature = nodeSign(null, Buffer.from(message), privateKey);
  assert.equal(platformEd25519Verify(raw, message, signature), true);
  assert.equal(platformEd25519Verify(raw, utf8("canonical-signing-bytez"), signature), false, "tampered message rejected");
  assert.equal(platformEd25519Verify(raw.subarray(0, 31), message, signature), false, "short public key rejected");
  assert.equal(platformEd25519Verify(raw, message, signature.subarray(0, 63)), false, "short signature rejected");
  const otherRaw = rawOf(generateKeyPairSync("ed25519").publicKey);
  assert.equal(platformEd25519Verify(otherRaw, message, signature), false, "wrong key rejected");
});

test("trust: a forged keyset signature is rejected and no anchors are adopted", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    gateway.forgeKeyset = true; // correct kid, but signed by a key the gateway does not own
    const res = await client.bootstrapTrustKeys();
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error, "invalid-response");
    assert.equal(client.getTrust(), null, "an unverified keyset must never be adopted");
  });
});

test("trust: a newer root-signed document version is adopted (applyTrustBundle)", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    const first = await client.bootstrapTrustKeys();
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(client.getTrust()?.keyset.version, 1);

    // Rotation requires a VERIFIED served time (no issuance-derived synthesis); establish one.
    await primeTime(client);
    gateway.keysetVersion = 2; // same issuer key, later version, signed by the trusted key
    const second = await client.bootstrapTrustKeys();
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(client.getTrust()?.keyset.version, 2, "rotation advanced the trusted keyset version");
  });
});

test("lease: a forged lease signature is rejected as lease-invalid (real Ed25519 verification)", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    assert.equal((await client.bootstrapTrustKeys()).ok, true);
    await client.login({ username: "alice", password: "pw" });
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    gateway.forgeLease = true; // correct kid, but signature not produced by the issuer key
    await primeTime(client);
    const act = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(act.ok, false, JSON.stringify(act));
    assert.equal(act.error, "lease-invalid");
    assert.equal(client.getScope(), null, "no scope committed for an unverifiable lease");
  });
});

test("time: shared verifyPlatformTimeResponse accepts an honestly signed envelope and rejects tampering", () => {
  const clock = { value: 1_700_000_000_000 };
  const gateway = new FakeGateway({ clock });
  const keyset = parseTrustKeyset(gateway.keysetEnvelope().keyset.payload);
  assert.ok(keyset);
  const request = {
    schemaVersion: 1,
    challengeId: "ch_" + b64urlEncode(randomBytes(16)),
    nonce: b64urlEncode(randomBytes(32)),
    origin: "https://gw.tailnet.example.com",
    audience: { kind: "platform", platformId: gateway.issuer },
  };
  const signed = gateway.timeEnvelope(request);
  const context = {
    keyset,
    issuer: gateway.issuer,
    expected: request,
    consumedChallengeIds: [],
    transport: { authenticatedHttps: true, origin: "https://gw.tailnet.example.com", redirected: false },
    started: { bootId: "b", monotonicMs: 1_000, wallClockMs: clock.value },
    received: { bootId: "b", monotonicMs: 1_500, wallClockMs: clock.value },
    lastTrustedNow: 0,
    verify: platformEd25519Verify,
  };
  const good = verifyPlatformTimeResponse(signed, context);
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.value.time.trusted, true);

  const tampered = structuredClone(signed);
  tampered.payload.serverTime += 1; // change signed content without re-signing
  const bad = verifyPlatformTimeResponse(tampered, context);
  assert.equal(bad.ok, false, "tampered signed time must fail verification");
});

test("time: sampleTrustedTime is never trusted before a verified sync", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    assert.equal((await client.bootstrapTrustKeys()).ok, true);
    const sample = client.sampleTrustedTime();
    assert.equal(sample.trusted, false, "structural trust anchors alone must not claim trusted time");
  });
});

test("time: repeated samples stay trusted as the clock advances (immutable anchor + rolling floor)", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await primeTime(client);

    const first = client.sampleTrustedTime();
    assert.equal(first.trusted, true, "a verified sync makes the first sample trustworthy");

    clock.value += 30_000; // any >0 advance between samples must not drop trust
    const second = client.sampleTrustedTime();
    assert.equal(second.trusted, true, "second sample after a monotonic advance must stay trusted");
    assert.ok(second.now >= first.now, "samples never move backwards");

    clock.value += 5_000;
    const third = client.sampleTrustedTime();
    assert.equal(third.trusted, true, "third sample stays trusted");
    assert.ok(third.now >= second.now);
  });
});

test("boot: an expired persisted session is never hydrated as live credentials", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await primeTime(client);
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    const activated = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(activated.ok, true);
    await seedBoundScope(store, activated.value.lease);
    assert.notEqual(client.getSession(), null);

    // 30 days + 1ms later the absolute login has expired.
    clock.value += 2_592_000_001;
    const { client: restored } = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    assert.equal((await restored.init()).ok, true);
    assert.equal(restored.getSession(), null, "expired session must not be hydrated into memory");
    assert.equal(restored.getScope(), null, "no active business scope without a live session");
  });
});

test("logout: an interrupted retirement never re-hydrates live credentials on the next boot", async () => {
  const clock = { value: 1_700_000_100_000 };
  await withGateway({ clock }, async (gateway) => {
    gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed });
    await client.init();
    await primeTime(client);
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    const activated = await client.activate({ hostId: gateway.hostId, registrationId: reg.value.registrationId });
    assert.equal(activated.ok, true);
    await seedBoundScope(store, activated.value.lease);

    // Interrupt logout after the durable session record delete (1st delete) succeeds but before the
    // scope-category retirement finishes (2nd delete fails). This models a process death mid-retire.
    store.failDeleteAfter(1);
    const out = await client.logout({ offline: true });
    assert.equal(out.ok, false, "a failed local retirement is a recoverable error, never a fake safe logout");
    assert.equal(client.getSession(), null, "in-memory credentials are fenced immediately");

    // Clear the injected failure and boot again: the session record is already gone, so credentials
    // are never hydrated; with no live session there is no active business scope.
    store.clearDeleteFailures();
    const { client: restored } = await makeClient({ gateway, clock, store, seed, bootId: "boot-2" });
    assert.equal((await restored.init()).ok, true);
    assert.equal(restored.getSession(), null, "interrupted logout must not hydrate live credentials");
    assert.equal(restored.getScope(), null, "no active business scope without a live session");
  });
});

test("binding: the center-derived enrollment uses the injected digest without crypto.subtle", async () => {
  const clock = { value: 1_700_000_000_000 };
  await withGateway({ clock }, async (gateway) => {
    const accountId = gateway.addAccount("alice", "pw");
    const store = makeStore();
    const seed = await makeSeedIdentity();
    const { client } = await makeClient({ gateway, clock, store, seed, sha256: platformSha256, nativeSign: true });
    await client.init();
    await primeTime(client);
    assert.equal((await client.login({ username: "alice", password: "pw" })).ok, true);
    const reg = await client.registerPhone();
    assert.equal(reg.ok, true);
    const registrationId = reg.value.registrationId;

    const cryptoProperty = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues } });
    let binding;
    try {
      binding = await client.getBusinessBinding({ hostId: gateway.hostId, registrationId });
    } finally {
      if (cryptoProperty) Object.defineProperty(globalThis, "crypto", cryptoProperty);
      else delete globalThis.crypto;
    }
    assert.equal(binding.ok, true, JSON.stringify(binding));
    assert.equal(binding.value.platformId, gateway.issuer);
    assert.equal(binding.value.platformOrigin, gateway.origin);
    assert.equal(binding.value.accountId, accountId);
    assert.equal(binding.value.hostId, gateway.hostId);
    assert.equal(binding.value.registrationId, registrationId);
    assert.equal(binding.value.deviceId, client.getDeviceId());
    assert.equal(binding.value.deviceKeyFingerprint, client.getSession().deviceKeyFingerprint);
    assert.equal(binding.value.socketUrl, "wss://bridge.fixture.ts.net/mobile/v3");
    assert.equal(binding.value.hostPublicKey, hostPublicKeyB64);
    assert.equal(binding.value.hostKeyFingerprint, hostKeyFingerprint);
    assert.equal(binding.value.tlsSpkiSha256B64, hostPinB64);
    assert.equal(binding.value.bindingId, platformBindingIdFromDigest(createHash("sha256").update(platformBindingIdInput({
      platformId: gateway.issuer, platformOrigin: gateway.origin, accountId, hostId: gateway.hostId,
      registrationId, deviceId: client.getDeviceId(), deviceKeyFingerprint: client.getSession().deviceKeyFingerprint,
    }), "utf8").digest("hex")));

    // The client derives the id itself: a re-labelled enrollment is refused even though it is
    // structurally valid and delivered over the gateway's authenticated response.
    gateway.bindingTamper = "id";
    const relabelled = await client.getBusinessBinding({ hostId: gateway.hostId, registrationId });
    assert.deepEqual(relabelled, { ok: false, error: "invalid-response", recoverable: false });
    gateway.bindingTamper = null;
  });
});



test("request timeline retains five safe results and preserves tailnet codes", async () => {
  const clock = { value: 1_700_000_000_000 };
  const { client, transport } = await makeClient({ gateway: { origin: "https://platform.test.example.com", port: 1 }, clock,
    store: makeStore(), seed: await makeSeedIdentity() });
  let requests = 0;
  transport.request = async (request) => {
    requests++;
    clock.value += requests;
    if (requests === 6) throw new PlatformTransportError("network", "secret hostname", true, "ERR_TAILNET_PAUSED");
    return { status: 403, body: JSON.stringify({ error: "secret-account", detail: "private-device" }),
      origin: transport.origin, generation: request.generation };
  };
  let updates = 0;
  const unsubscribe = client.subscribeRequestTimeline(() => updates++);
  for (let i = 1; i <= 6; i++) {
    const result = await client.syncTime();
    assert.equal(result.ok, false);
    assert.equal(result.code, i === 6 ? "ERR_TAILNET_PAUSED" : undefined);
  }
  unsubscribe();
  const rows = client.getRequestTimeline();
  assert.equal(updates, 6);
  assert.deepEqual(rows.map(row => row.durationMs), [2, 3, 4, 5, 6]);
  assert.deepEqual(rows.map(row => row.status), [403, 403, 403, 403, undefined]);
  assert.equal(rows[4].code, "ERR_TAILNET_PAUSED");
  assert.ok(rows.every(row => row.path.startsWith("/") && Number.isInteger(row.at)));
  assert.doesNotMatch(JSON.stringify(rows), /secret|private|https:/);
  await client.syncTime();
  assert.equal(updates, 6);
});
