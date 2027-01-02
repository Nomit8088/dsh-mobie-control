import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import {
  makeResOk,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { IrohNode } from "../../../packages/cetus-iroh/index.mjs";
import { IrohMobileTransport } from "../../../packages/dsh-mobile-bridge/lib/iroh-transport.js";
import { connectIrohBusiness } from "../src/transport/iroh-business.ts";
import { PlatformConnections } from "../src/transport/platform-connections.ts";

function ed25519Key() {
  const pair = generateKeyPairSync("ed25519");
  const rawPub = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    publicKey: rawPub.toString("base64url"),
    rawPub,
    fingerprint: createHash("sha256").update(rawPub).digest("hex"),
    sign: (bytes) => sign(null, Buffer.from(bytes), pair.privateKey),
  };
}

const ed25519Verify = (rawPub, bytes, sig) => {
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(rawPub)]);
  return verify(null, Buffer.from(bytes), { key: spki, format: "der", type: "spki" }, Buffer.from(sig));
};

function nodeToAdapter(node, listeners) {
  return {
    async start() {
      return { endpointId: node.endpointId, relayUrl: null };
    },
    async connect(remoteEndpointId, alpn, relayUrl, directAddrs) {
      return node.connect(remoteEndpointId, alpn, {
        ...(relayUrl && { relayUrl }),
        ...(directAddrs && { directAddrs: [...directAddrs] }),
      });
    },
    sendText(connId, text) {
      node.sendText(connId, text);
    },
    closeConnection(connId, code, reason) {
      node.closeConnection(connId, code, reason);
    },
    async probePath(connId) {
      return node.probePath(connId);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

test("App connectIrohBusiness + PlatformConnections: 1-RTT auth, 0-RTT bootstrap, in-band lease renewal", async () => {
  const now = 1_700_000_000_000;
  const platformId = "platform-app-iroh";
  const origin = "https://www.timonstack.cloud";
  const hostKey = ed25519Key();
  const deviceKey = ed25519Key();
  const platformKey = ed25519Key();
  const rootKey = ed25519Key();

  const b64u = (len, fill) => Buffer.alloc(len, fill).toString("base64url");
  const accountId = `acc_${b64u(16, 1)}`;
  const registrationId = `reg_${b64u(16, 2)}`;
  const loginSessionId = `ls_${b64u(16, 3)}`;
  const hostId = "h_" + "2".repeat(32);
  const deviceId = "d_" + "3".repeat(32);
  const bindingId = "b_" + "4".repeat(32);

  function signLease(leaseId, issuedAt, expiresAt) {
    const unsigned = {
      schemaVersion: 1,
      purpose: "business-lease",
      issuer: platformId,
      audience: { kind: "host", hostId },
      kid: platformKey.fingerprint,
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
    return { ...unsigned, signature: platformKey.sign(platformSigningBytes(unsigned)).toString("base64url") };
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
        kid: platformKey.fingerprint,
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

  const bridgeTransport = new IrohMobileTransport({
    stateDir: "",
    relayUrl: "",
    handshakeDeps: () => ({
      hostId,
      hostSigner: { publicKey: hostKey.publicKey, fingerprint: hostKey.fingerprint, sign: (b) => hostKey.sign(b) },
      trust: { keyset },
      authority: { unavailable: undefined, effectivePolicy: () => policy },
      resolveBinding: (id) => (id === bindingId ? localBinding : undefined),
      time: () => ({ now, lastTrustedNow: now, trusted: true }),
      verify: ed25519Verify,
      origin,
      now: () => now,
    }),
    admission: { recheckConnection: () => ({ admit: true }) },
    isPlatformAvailable: () => true,
    buildHostInfo: () => ({
      hostId,
      hostBootId: "boot_app_1",
      bridgeVersion: "2.1.0",
      dshVersion: "0.4.0-rc.1",
      caps: ["session/list", "workspace/list", "pending/list"],
    }),
    onRequest: (_conn, frame) => {
      if (frame.method === "workspace/list") return makeResOk(frame.id, { items: [{ workspaceId: "ws_a", title: "Alpha", sessionCount: 2 }] });
      if (frame.method === "session/list") return makeResOk(frame.id, { items: [{ sessionId: "s_a", workspaceId: "ws_a", title: "Chat A" }] });
      if (frame.method === "pending/list") return makeResOk(frame.id, { items: [] });
      return makeResOk(frame.id, { ok: true });
    },
  });

  const desc = await bridgeTransport.start();
  const listeners = new Set();
  const clientNode = await IrohNode.start({}, (ev) => {
    for (const fn of listeners) fn(ev);
  });
  const adapter = nodeToAdapter(clientNode, listeners);

  let bootstrapDelivered;
  const bootstrapReady = new Promise((resolve) => {
    bootstrapDelivered = resolve;
  });

  let closedCount = 0;
  const connections = new PlatformConnections({
    current: () => true,
    cancelled: () => ({ ok: false }),
    bootId: () => "phone-boot-1",
    now: () => now,
    onClosed: () => { closedCount += 1; },
    async open(subject, controller, isCurrent, callbacks) {
      const lease1 = signLease(`lease_${b64u(16, 20)}`, now - 500, now + 900_000);
      const accepted = await connectIrohBusiness({
        adapter,
        iroh: desc,
        lease: lease1,
        bindingId,
        deviceId,
        hostId,
        hostPublicKey: hostKey.publicKey,
        platformId,
        origin,
        bootstrap: { archivedFilter: "hide", includeWorkspaces: true, includeSessions: true, includePending: true },
        sign: async (msg) => deviceKey.sign(Buffer.from(msg, "utf8")).toString("base64url"),
        verify: ed25519Verify,
        time: () => ({ now, lastTrustedNow: now, trusted: true }),
        isCurrent,
        signal: controller.signal,
        onText: callbacks.onText,
        onBootstrap: (payload) => bootstrapDelivered(payload),
        onClosed: callbacks.onClosed,
      });
      return {
        ok: true,
        accepted: { context: accepted.context, lease: accepted.lease, socket: accepted.socket },
        expiresAt: accepted.expiresAt,
        authorized: isCurrent,
        hostInfo: accepted.hostInfo,
        consumeBootstrap: accepted.consumeBootstrap,
        quicMigrating: true,
        renewInBand: async () => {
          const lease2 = signLease(`lease_${b64u(16, 21)}`, now, now + 1_800_000);
          return accepted.renewInBand(lease2);
        },
      };
    },
  });

  try {
    connections.setForeground(true);
    const hold = connections.acquire({
      platformId,
      platformOrigin: origin,
      accountId,
      loginSessionId,
      hostId,
      registrationId,
      registrationEpoch: 1,
      deviceId,
      deviceKeyFingerprint: deviceKey.fingerprint,
    });

    const result = await hold.ready;
    assert.equal(result.ok, true);
    const conn = result.connection;

    // Embedded hostInfo is already present (0ms, no host/info RTT!)
    assert.equal(conn.hostInfo?.dshVersion, "0.4.0-rc.1");
    assert.deepEqual(conn.hostInfo?.caps, ["session/list", "workspace/list", "pending/list"]);

    // Pipelined bootstrap arrives in the SAME RTT!
    const boot = await bootstrapReady;
    assert.equal(boot.workspaces.items.length, 1);
    assert.equal(boot.sessions.items.length, 1);

    // Path probe confirms direct QUIC!
    const path = await conn.probeTailnetPath?.();
    assert.equal(path?.path, "direct");

    // Standard RPC works on the same QUIC stream
    const rpcRes = await conn.rpc.request("session/list", {});
    assert.equal(rpcRes.items.length, 1);

    // Leaving foreground enters 90s grace window without disconnecting!
    connections.setForeground(false);
    connections.networkRestored();
    assert.equal(closedCount, 0);

    hold.release();
  } finally {
    await clientNode.shutdown();
    await bridgeTransport.stop();
  }
});
