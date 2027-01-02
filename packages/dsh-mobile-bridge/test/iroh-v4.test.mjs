import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import {
  IROH_ALPN_MOBILE_V4,
  PLATFORM_REQUIRED_CAPABILITIES,
  irohV4ClientProofInput,
  irohV4HostProofInput,
  irohV4RenewProofInput,
  makeResOk,
  parseIrohV4ControlFrame,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { IrohNode } from "../../cetus-iroh/index.mjs";
import { IrohMobileTransport } from "../lib/iroh-transport.js";

function ed25519Key() {
  const pair = generateKeyPairSync("ed25519");
  const rawPub = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const publicKey = rawPub.toString("base64url");
  const fingerprint = createHash("sha256").update(rawPub).digest("hex");
  return {
    publicKey,
    rawPub,
    fingerprint,
    sign: (bytes) => sign(null, Buffer.from(bytes), pair.privateKey),
  };
}

const ed25519Verify = (rawPub, bytes, sig) => {
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  const spki = Buffer.concat([spkiPrefix, Buffer.from(rawPub)]);
  return verify(null, Buffer.from(bytes), { key: spki, format: "der", type: "spki" }, Buffer.from(sig));
};

test("iroh v4 end-to-end QUIC: 1-RTT auth + pipelined bootstrap + RPC + in-band renew + replay defense", async () => {
  const now = 1_700_000_000_000;
  const platformId = "platform-iroh-test";
  const origin = "https://www.timonstack.cloud";
  const hostKey = ed25519Key();
  const deviceKey = ed25519Key();
  const platformKey = ed25519Key();

  const b64u = (len, fill) => Buffer.alloc(len, fill).toString("base64url");
  const accountId = `acc_${b64u(16, 1)}`;
  const registrationId = `reg_${b64u(16, 2)}`;
  const loginSessionId = `ls_${b64u(16, 3)}`;
  const hostId = "h_" + "2".repeat(32);
  const deviceId = "d_" + "3".repeat(32);
  const bindingId = "b_" + "4".repeat(32);
  const kid = platformKey.fingerprint;
  const rootKey = ed25519Key();

  function signLease(leaseId, issuedAt, expiresAt) {
    const unsigned = {
      schemaVersion: 1,
      purpose: "business-lease",
      issuer: platformId,
      audience: { kind: "host", hostId },
      kid,
      payload: {
        schemaVersion: 1,
        leaseId,
        accountId,
        hostId,
        registrationId,
        deviceId,
        loginSessionId,
        deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
        policyRevision: 1,
        issuedAt,
        expiresAt,
        loginAbsoluteExpiresAt: now + 86_400_000,
      },
    };
    const sig = platformKey.sign(Buffer.from(platformSigningBytes(unsigned))).toString("base64url");
    return { ...unsigned, signature: sig };
  }

  const keyset = {
    schemaVersion: 2,
    issuer: platformId,
    version: 1,
    issuedAt: now - 1000,
    expiresAt: now + 86_400_000,
    root: { kid: rootKey.fingerprint, publicKey: rootKey.publicKey },
    keys: [
      {
        kid,
        algorithm: "Ed25519",
        publicKey: platformKey.publicKey,
        domain: "dsh",
        purposes: ["business-lease"],
        notBefore: now - 1000,
        signUntil: now + 10 * 86_400_000,
        verifyUntil: now + 12 * 86_400_000,
      },
    ],
    revokedKeys: [],
  };

  const policy = {
    schemaVersion: 1,
    hostId,
    policyRevision: 1,
    mode: "exclusive",
    hostEpoch: 1,
    hostStatus: "enabled",
    hostApproval: "approved",
    exclusiveOwnerAccountId: accountId,
    issuedAt: now - 1000,
    expiresAt: now + 3_600_000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId, registrationId, deviceId, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [
      {
        accountId,
        hostId,
        registrationId,
        deviceId,
        authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
        accountStatus: "active",
        registrationStatus: "enabled",
        registrationApproval: "approved",
      },
    ],
    revokedLoginSessions: [],
  };

  const localBinding = {
    bindingId,
    deviceId,
    devicePublicKey: deviceKey.publicKey,
    deviceKeyFingerprint: deviceKey.fingerprint,
    certificateExpiresAt: now + 86_400_000,
    accountId,
    registrationId,
    revoked: false,
  };

  const handshakeDeps = {
    hostId,
    hostSigner: {
      publicKey: hostKey.publicKey,
      fingerprint: hostKey.fingerprint,
      sign: (bytes) => hostKey.sign(bytes),
    },
    trust: { keyset },
    authority: {
      unavailable: undefined,
      effectivePolicy: () => policy,
    },
    resolveBinding: (id) => (id === bindingId ? localBinding : undefined),
    time: () => ({ now, lastTrustedNow: now, trusted: true }),
    verify: ed25519Verify,
    origin,
    now: () => now,
  };

  const bootstrapCalls = [];
  const transport = new IrohMobileTransport({
    stateDir: "",
    relayUrl: "",
    handshakeDeps: () => handshakeDeps,
    admission: { recheckConnection: () => ({ admit: true }) },
    isPlatformAvailable: () => true,
    buildHostInfo: () => ({
      hostId,
      hostBootId: "boot_iroh_1",
      bridgeVersion: "2.1.0",
      dshVersion: "0.4.0-rc.1",
      caps: ["session/list", "workspace/list", "pending/list"],
    }),
    onRequest: (_conn, frame) => {
      bootstrapCalls.push(frame.method);
      if (frame.method === "workspace/list") return makeResOk(frame.id, { items: [{ workspaceId: "ws_1", title: "Demo", sessionCount: 1 }] });
      if (frame.method === "session/list") return makeResOk(frame.id, { items: [{ sessionId: "s_1", workspaceId: "ws_1", title: "Hello" }] });
      if (frame.method === "pending/list") return makeResOk(frame.id, { items: [] });
      return makeResOk(frame.id, { pong: true });
    },
  });

  const desc = await transport.start();
  assert.ok(desc.endpointId.length === 64);

  // Client connects directly over QUIC
  const received = [];
  const waiters = [];
  const pushFrame = (ev) => {
    if (ev.type === "text") {
      const obj = JSON.parse(ev.text);
      if (waiters.length) waiters.shift()(obj);
      else received.push(obj);
    }
  };
  const nextFrame = () =>
    received.length
      ? Promise.resolve(received.shift())
      : new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error("timeout waiting for frame")), 5000);
          waiters.push((v) => {
            clearTimeout(t);
            resolve(v);
          });
        });

  const client = await IrohNode.start({}, pushFrame);
  try {
    const conn = await client.connect(desc.endpointId, IROH_ALPN_MOBILE_V4, {
      directAddrs: [...(desc.directAddrs ?? [])],
    });
    assert.equal(conn.path.path, "direct");

    // 1. Send 1-RTT v4/hello with pipelined bootstrap request!
    const lease1 = signLease(`lease_${b64u(16, 10)}`, now - 500, now + 900_000);
    const clientProofInput = irohV4ClientProofInput({
      platformId,
      origin,
      hostId,
      deviceId,
      bindingId,
      leaseId: lease1.payload.leaseId,
      tlsBinding: conn.tlsBinding,
      capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
    });
    const clientProof = deviceKey.sign(Buffer.from(clientProofInput, "utf8")).toString("base64url");

    client.sendText(
      conn.connId,
      platformCanonicalJson({
        t: "v4/hello",
        authorizationSchemaVersion: 1,
        bindingId,
        capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
        lease: lease1,
        clientProof,
        bootstrap: {
          archivedFilter: "hide",
          includeWorkspaces: true,
          includeSessions: true,
          includePending: true,
        },
      }),
    );

    // Expect v4/accepted immediately (with embedded hostInfo!)
    const raw1 = await nextFrame();
    const f1 = parseIrohV4ControlFrame(raw1);
    assert.equal(f1?.t, "v4/accepted", `unexpected frame: ${JSON.stringify(raw1)}`);
    assert.deepEqual(f1.hostInfo.caps, ["session/list", "workspace/list", "pending/list"]);
    // Verify hostProof against our live QUIC tlsBinding!
    const expectedHostInput = irohV4HostProofInput({
      platformId,
      origin,
      hostId,
      deviceId,
      bindingId,
      leaseId: lease1.payload.leaseId,
      tlsBinding: conn.tlsBinding,
      policyRevision: 1,
    });
    assert.equal(
      ed25519Verify(hostKey.rawPub, Buffer.from(expectedHostInput, "utf8"), Buffer.from(f1.hostProof, "base64url")),
      true,
    );

    // Expect pipelined v4/bootstrap immediately in the SAME RTT!
    const f2 = parseIrohV4ControlFrame(await nextFrame());
    assert.ok(f2 && f2.t === "v4/bootstrap");
    assert.equal(f2.payload.workspaces?.items.length, 1);
    assert.equal(f2.payload.sessions?.items.length, 1);
    assert.equal(f2.payload.pending?.items.length, 0);

    // 2. Normal RPC works on the same QUIC connection
    client.sendText(conn.connId, JSON.stringify({ t: "req", id: "r1", method: "session/list", args: {} }));
    const rpcRes = await nextFrame();
    assert.equal(rpcRes.t, "res");
    assert.equal(rpcRes.id, "r1");
    assert.equal(rpcRes.ok, true);

    // 3. In-band lease renewal (`v4/renew` -> `v4/renewed`) WITHOUT disconnecting!
    const lease2 = signLease(`lease_${b64u(16, 11)}`, now, now + 1_800_000);
    const renewInput = irohV4RenewProofInput({
      platformId,
      origin,
      hostId,
      deviceId,
      bindingId,
      leaseId: lease2.payload.leaseId,
      tlsBinding: conn.tlsBinding,
    });
    const renewProof = deviceKey.sign(Buffer.from(renewInput, "utf8")).toString("base64url");
    client.sendText(conn.connId, platformCanonicalJson({ t: "v4/renew", lease: lease2, clientProof: renewProof }));
    const f3 = parseIrohV4ControlFrame(await nextFrame());
    assert.ok(f3 && f3.t === "v4/renewed");
    assert.equal(f3.expiresAt, now + 1_800_000);

    // 4. Replay defense: a second connection replaying lease1 + old clientProof (wrong tlsBinding) is rejected!
    const conn2 = await client.connect(desc.endpointId, IROH_ALPN_MOBILE_V4, {
      directAddrs: [...(desc.directAddrs ?? [])],
    });
    assert.notEqual(conn2.tlsBinding, conn.tlsBinding);
    client.sendText(
      conn2.connId,
      platformCanonicalJson({
        t: "v4/hello",
        authorizationSchemaVersion: 1,
        bindingId,
        capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
        lease: lease1,
        clientProof, // Replayed from conn1!
      }),
    );
    const f4 = parseIrohV4ControlFrame(await nextFrame());
    assert.ok(f4 && f4.t === "v4/rejected" && f4.code === "auth/invalid");
  } finally {
    await client.shutdown();
    await transport.stop();
  }
});
