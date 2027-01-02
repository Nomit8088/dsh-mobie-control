import assert from "node:assert/strict";
import test from "node:test";
import {
  IROH_ALPN_MOBILE_V4,
  IROH_IDLE_TIMEOUT_MS,
  PLATFORM_REQUIRED_CAPABILITIES,
  computeLeaseRenewalDelayMs,
  deriveDefaultIrohRelayUrl,
  irohV4ClientProofInput,
  irohV4HostProofInput,
  irohV4RenewProofInput,
  isIrohEndpointId,
  isIrohRelayUrl,
  parseIrohEndpointDescriptor,
  parseIrohV4ControlFrame,
  parsePlatformBusinessBinding,
} from "../lib/index.js";

const b64u = (len, fill = 1) => Buffer.alloc(len, fill).toString("base64url");
const VALID_ENDPOINT_ID = "a".repeat(64);
const VALID_SIG_64 = b64u(64, 7);
const VALID_KEY_32 = b64u(32, 3);
const VALID_FP = "0".repeat(64);
const VALID_ACCOUNT = `acc_${b64u(16, 1)}`;
const VALID_REG = `reg_${b64u(16, 2)}`;
const VALID_LOGIN = `ls_${b64u(16, 3)}`;
const VALID_LEASE = `lease_${b64u(16, 4)}`;
const VALID_HOST = "h_" + "2".repeat(32);
const VALID_DEVICE = "d_" + "3".repeat(32);
const VALID_BINDING_ID = "b_" + "1".repeat(32);

function makeSampleSignedLease() {
  return {
    schemaVersion: 1,
    purpose: "business-lease",
    issuer: "platform-test",
    audience: { kind: "host", hostId: VALID_HOST },
    kid: "kid_1",
    payload: {
      schemaVersion: 1,
      leaseId: VALID_LEASE,
      accountId: VALID_ACCOUNT,
      hostId: VALID_HOST,
      registrationId: VALID_REG,
      deviceId: VALID_DEVICE,
      loginSessionId: VALID_LOGIN,
      deviceKeyFingerprint: VALID_FP,
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: 3,
      issuedAt: 1_700_000_000_000,
      expiresAt: 1_700_000_900_000,
      loginAbsoluteExpiresAt: 1_700_086_400_000,
    },
    signature: VALID_SIG_64,
  };
}

function makeSampleContext() {
  return {
    schemaVersion: 1,
    version: 2,
    capability: "account/context/v2",
    principal: {
      schemaVersion: 1,
      accountId: VALID_ACCOUNT,
      hostId: VALID_HOST,
      registrationId: VALID_REG,
      deviceId: VALID_DEVICE,
      loginSessionId: VALID_LOGIN,
      leaseId: VALID_LEASE,
      bindingId: VALID_BINDING_ID,
      deviceKeyFingerprint: VALID_FP,
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: 3,
    },
    mode: "exclusive",
    account: { accountId: VALID_ACCOUNT, displayName: "Tester" },
    scope: { accountId: VALID_ACCOUNT, hostId: VALID_HOST, registrationId: VALID_REG, bindingId: VALID_BINDING_ID },
    actions: ["session.read", "session.create"],
    leaseExpiresAt: 1_700_000_900_000,
    policyExpiresAt: 1_700_003_600_000,
  };
}

test("iroh endpoint id, relay url, and descriptor validators", () => {
  assert.equal(IROH_ALPN_MOBILE_V4, "cetus/mobile/v4");
  assert.equal(isIrohEndpointId(VALID_ENDPOINT_ID), true);
  assert.equal(isIrohEndpointId("A".repeat(64)), false);
  assert.equal(isIrohEndpointId("a".repeat(63)), false);

  assert.equal(isIrohRelayUrl("https://www.timonstack.cloud/iroh-relay"), true);
  assert.equal(isIrohRelayUrl("http://127.0.0.1:3340/iroh-relay"), true);
  assert.equal(isIrohRelayUrl("http://evil.example/iroh-relay"), false);
  assert.equal(isIrohRelayUrl("https://www.timonstack.cloud/iroh-relay?x=1"), false);
  assert.equal(deriveDefaultIrohRelayUrl("https://www.timonstack.cloud/"), "https://www.timonstack.cloud/iroh-relay");

  const desc = parseIrohEndpointDescriptor({
    endpointId: VALID_ENDPOINT_ID,
    relayUrl: "https://www.timonstack.cloud/iroh-relay",
    directAddrs: ["192.168.1.5:51234"],
  });
  assert.deepEqual(desc, {
    endpointId: VALID_ENDPOINT_ID,
    relayUrl: "https://www.timonstack.cloud/iroh-relay",
    directAddrs: ["192.168.1.5:51234"],
  });
  assert.equal(parseIrohEndpointDescriptor({ endpointId: VALID_ENDPOINT_ID, extra: 1 }), null);
});

test("iroh v4 control frames parse strictly and sign deterministically", () => {
  const lease = makeSampleSignedLease();
  const context = makeSampleContext();

  const hello = parseIrohV4ControlFrame({
    t: "v4/hello",
    authorizationSchemaVersion: 1,
    bindingId: VALID_BINDING_ID,
    capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
    lease,
    clientProof: VALID_SIG_64,
    bootstrap: {
      archivedFilter: "hide",
      includeWorkspaces: true,
      includeSessions: true,
      includePending: true,
    },
  });
  assert.ok(hello && hello.t === "v4/hello");
  assert.equal(hello.bootstrap?.includeSessions, true);

  // Unknown field rejected
  assert.equal(
    parseIrohV4ControlFrame({ ...hello, unexpected: true }),
    null
  );

  const accepted = parseIrohV4ControlFrame({
    t: "v4/accepted",
    context,
    hostProof: VALID_SIG_64,
    hostInfo: {
      hostId: "host_1",
      hostBootId: "boot_1",
      bridgeVersion: "2.1.0",
      dshVersion: "0.4.0-rc.1",
      caps: ["session/list", "workspace/list"],
    },
    expiresAt: 1_700_000_900_000,
    idleTimeoutMs: IROH_IDLE_TIMEOUT_MS,
  });
  assert.ok(accepted && accepted.t === "v4/accepted");

  const bootstrap = parseIrohV4ControlFrame({
    t: "v4/bootstrap",
    payload: { workspaces: { items: [] }, sessions: { items: [] }, pending: { items: [] } },
  });
  assert.ok(bootstrap && bootstrap.t === "v4/bootstrap");

  const renew = parseIrohV4ControlFrame({ t: "v4/renew", lease, clientProof: VALID_SIG_64 });
  assert.ok(renew && renew.t === "v4/renew");

  const renewed = parseIrohV4ControlFrame({ t: "v4/renewed", context, expiresAt: 1_700_001_800_000 });
  assert.ok(renewed && renewed.t === "v4/renewed");

  const rejected = parseIrohV4ControlFrame({ t: "v4/rejected", code: "auth/expired" });
  assert.ok(rejected && rejected.t === "v4/rejected");

  const c1 = irohV4ClientProofInput({
    platformId: "p1",
    origin: "https://www.timonstack.cloud",
    hostId: "host_1",
    deviceId: "dev_1",
    bindingId: VALID_BINDING_ID,
    leaseId: "lease_1",
    tlsBinding: VALID_KEY_32,
    capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
  });
  assert.ok(c1.startsWith("cetus/mobile/v4/client\n"));
  assert.ok(
    irohV4HostProofInput({
      platformId: "p1",
      origin: "https://www.timonstack.cloud",
      hostId: "host_1",
      deviceId: "dev_1",
      bindingId: VALID_BINDING_ID,
      leaseId: "lease_1",
      tlsBinding: VALID_KEY_32,
      policyRevision: 3,
    }).startsWith("cetus/mobile/v4/host\n")
  );
  assert.ok(
    irohV4RenewProofInput({
      platformId: "p1",
      origin: "https://www.timonstack.cloud",
      hostId: "host_1",
      deviceId: "dev_1",
      bindingId: VALID_BINDING_ID,
      leaseId: "lease_2",
      tlsBinding: VALID_KEY_32,
    }).startsWith("cetus/mobile/v4/renew\n")
  );
});

test("PlatformBusinessBinding supports iroh-only bindings and lease renewal timing", () => {
  const binding = parsePlatformBusinessBinding({
    platformId: "platform-1",
    platformOrigin: "https://www.timonstack.cloud",
    accountId: VALID_ACCOUNT,
    hostId: VALID_HOST,
    registrationId: VALID_REG,
    deviceId: VALID_DEVICE,
    deviceKeyFingerprint: VALID_FP,
    bindingId: VALID_BINDING_ID,
    socketUrl: "",
    tlsSpkiSha256B64: "",
    hostPublicKey: VALID_KEY_32,
    hostKeyFingerprint: VALID_FP,
    expiresAt: 1_700_003_600_000,
    iroh: {
      endpointId: VALID_ENDPOINT_ID,
      relayUrl: "https://www.timonstack.cloud/iroh-relay",
    },
  });
  assert.ok(binding);
  assert.equal(binding.iroh?.endpointId, VALID_ENDPOINT_ID);

  // 15 minute lease -> renew at 75% (675s) or 60s before expiry (840s) -> picks earlier (675s)
  const delay = computeLeaseRenewalDelayMs(1_000_000, 1_000_000, 1_900_000);
  assert.equal(delay, 675_000);
});
