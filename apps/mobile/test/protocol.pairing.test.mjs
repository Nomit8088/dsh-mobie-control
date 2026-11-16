/**
 * Pairing tests: QR parse -> pinned HTTPS claim -> binding-certificate
 * verification -> HostBinding (docs/shared/protocol.md §3.2/§3.3.4/§14.1).
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  claimUrlFor,
  createPairingApi,
  manualPairingTarget,
  pairOverTransport,
  pairWithQr,
  validatePairingWsUrl,
} from "../src/protocol/pairing.ts";
import { PairingError } from "../src/protocol/errors.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { TlsPinMismatchError } from "../src/contracts/transport.ts";
import {
  FakeTransport,
  attachClaimResponder,
  makeClaimResponder,
  makePairingQr,
  makePairingState,
} from "./protocol.fake-peer.mjs";

function isPairingError(code) {
  return (error) => {
    assert.equal(error.name, "PairingError", "expected PairingError, got " + String(error));
    assert.equal(error.code, code);
    return true;
  };
}

test("pairing: QR claim succeeds over pinned HTTPS and returns a verified HostBinding", async () => {
  const { qr, responder } = await makePairingState({});
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();

  const outcome = await pairWithQr({
    uri: qr.uri,
    transport,
    crypto,
    platform: "test",
    appVersion: "0.0.1",
  });

  assert.equal(outcome.host.hostId, qr.hostId);
  assert.equal(outcome.host.hostName, "书房 PC");
  assert.equal(outcome.host.wsUrl, qr.wsUrl);
  assert.equal(outcome.host.tlsFp, qr.tlsFp);
  assert.equal(outcome.host.hostPubKey, qr.hostPubKey);
  assert.equal(outcome.host.bindingId, outcome.host.certificate.bindingId);
  assert.equal(outcome.host.role, "operator");
  assert.equal(outcome.host.authEpoch, 1);
  assert.equal(outcome.host.certificate.hostId, qr.hostId);
  assert.equal(outcome.host.certificate.deviceId, (await crypto.getIdentity()).deviceId);
  assert.match(outcome.hostFingerprint, /^[A-Z0-9_-]{4}(-[A-Z0-9_-]{4}){3}$/);
  assert.equal(outcome.duplicate, undefined);

  // Claim URL derivation: wss -> https, /mobile/v2 -> /mobile/v2/pair/claim.
  assert.equal(transport.httpRequests.length, 1);
  assert.equal(transport.httpRequests[0].url, "https://100.64.0.8:3780/mobile/v2/pair/claim");
  assert.equal(transport.httpRequests[0].expectedSpkiB64, qr.tlsFp);
  const body = responder.calls[0].body;
  assert.equal(body.v, "mobile/v2");
  assert.equal(body.code, qr.code);
  assert.equal(body.device.platform, "test");
  assert.equal(body.device.appVersion, "0.0.1");
  assert.equal(body.claimProof.alg, "Ed25519");

  // The claim proof must verify against the frozen §3.3.4 context (the fake
  // responder validated it; this is a second, explicit assertion).
  assert.equal(responder.calls.length, 1);
});

test("pairing: duplicate claim retry propagates duplicate=true", async () => {
  const { qr } = await makePairingState({});
  const responder = makeClaimResponder({
    hostIdentity: qr.hostIdentity,
    hostId: qr.hostId,
    tlsFp: qr.tlsFp,
    wsUrl: qr.wsUrl,
    duplicate: true,
  });
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();
  const outcome = await pairOverTransport({ pairingUri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" });
  assert.equal(outcome.duplicate, true);
});

test("pairing: manual target (full info) is equivalent to scanning the QR", async () => {
  const { qr, responder } = await makePairingState({});
  const target = manualPairingTarget({
    wsUrl: qr.wsUrl,
    pairCode: "K7Q2M4XZ",
    hostId: qr.hostId,
    hostPubKey: qr.hostPubKey,
    tlsFp: qr.tlsFp,
  });
  assert.ok(target.uri.startsWith("dshmobile://pair/v2?"));
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();
  const outcome = await pairWithQr({ uri: target.uri, transport, crypto, platform: "test", appVersion: "0.0.1" });
  assert.equal(outcome.host.hostId, qr.hostId);
  assert.equal(outcome.host.tlsFp, qr.tlsFp);
});

test("pairing: manual URI rejects obsolete, duplicate and fragment fields before network", async () => {
  const { qr } = await makePairingState({});
  const target = manualPairingTarget({ wsUrl: qr.wsUrl, pairCode: qr.code, hostId: qr.hostId, tlsFp: qr.tlsFp });
  for (const suffix of ["&gu=wss%3A%2F%2Fpublic.example", "&u=wss%3A%2F%2F100.64.0.9%2Fmobile%2Fv2", "#unexpected"]) {
    const transport = new FakeTransport();
    await assert.rejects(pairWithQr({ uri: target.uri + suffix, transport, crypto: createNodeCrypto(), platform: "test", appVersion: "0.0.1" }), isPairingError("pairing/uri-invalid"));
    assert.equal(transport.httpRequests.length, 0);
  }
});

test("pairing: manual target without hostPubKey trusts the pinned TLS certificate (TOFU)", async () => {
  const { qr, responder } = await makePairingState({});
  const target = manualPairingTarget({
    wsUrl: qr.wsUrl,
    pairCode: "K7Q2-M4XZ",
    hostId: qr.hostId,
    tlsFp: qr.tlsFp,
  });
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();
  const outcome = await pairWithQr({ uri: target.uri, transport, crypto, platform: "test", appVersion: "0.0.1" });
  // TOFU anchor comes from the certificate; it must equal what the QR would pin.
  assert.equal(outcome.host.hostPubKey, qr.hostPubKey);
});

test("pairing: TLS pin mismatch aborts before any claim body is sent", async () => {
  const { qr } = await makePairingState({});
  const transport = new FakeTransport();
  let handlerCalls = 0;
  transport.httpHandler = async () => {
    handlerCalls += 1;
    throw new TlsPinMismatchError(qr.tlsFp, "attacker-pin");
  };
  const crypto = createNodeCrypto();
  await assert.rejects(
    pairWithQr({ uri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
    isPairingError("auth/tls-pin-mismatch"),
  );
  // The transport refused the certificate; the fake handler saw the call but the
  // device identity bytes never left the pinned layer in a real transport.
  assert.equal(handlerCalls, 1);
});

test("pairing: HTTP/JSON error mapping for invalid/used/rate-limited codes", async () => {
  const cases = [
    ["auth/pairing-code-invalid", false],
    ["auth/pairing-code-used", false],
    ["auth/pairing-rate-limited", true],
  ];
  for (const [code, retryable] of cases) {
    const { qr } = await makePairingState({});
    const responder = makeClaimResponder({
      hostIdentity: qr.hostIdentity,
      hostId: qr.hostId,
      tlsFp: qr.tlsFp,
      wsUrl: qr.wsUrl,
      failWith: { status: 400, body: { error: { code, message: "boom", retryable } } },
    });
    const transport = new FakeTransport();
    attachClaimResponder(transport, responder);
    const crypto = createNodeCrypto();
    await assert.rejects(
      pairWithQr({ uri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
      (error) => {
        assert.equal(error.name, "PairingError");
        assert.equal(error.code, code);
        assert.equal(error.retryable, retryable);
        return true;
      },
    );
  }
});

test("pairing: HTTP 5xx maps to retryable pairing/unavailable", async () => {
  const { qr } = await makePairingState({});
  const responder = makeClaimResponder({
    hostIdentity: qr.hostIdentity,
    hostId: qr.hostId,
    tlsFp: qr.tlsFp,
    wsUrl: qr.wsUrl,
    failWith: { status: 503, body: { error: { code: "internal/bridge-error", message: "down", retryable: true } } },
  });
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();
  await assert.rejects(
    pairWithQr({ uri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
    isPairingError("internal/bridge-error"),
  );
});

test("pairing: certificate signed by a different host key is rejected", async () => {
  const { qr } = await makePairingState({});
  const { generateEd25519Identity } = await import("@dsh-mobile/protocol");
  const wrongKey = await generateEd25519Identity();
  const tampered = makeClaimResponder({
    hostIdentity: qr.hostIdentity,
    hostId: qr.hostId,
    tlsFp: qr.tlsFp,
    wsUrl: qr.wsUrl,
    certificateSigner: wrongKey,
  });
  const transport = new FakeTransport();
  attachClaimResponder(transport, tampered);
  const crypto = createNodeCrypto();
  await assert.rejects(
    pairWithQr({ uri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
    isPairingError("pairing/certificate-invalid"),
  );
});

test("pairing: expired QR is rejected locally before any network I/O", async () => {
  const { qr } = await makePairingState({ expiresAt: Date.now() - 1_000 });
  const transport = new FakeTransport();
  const crypto = createNodeCrypto();
  await assert.rejects(
    pairWithQr({ uri: qr.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
    isPairingError("pairing/code-expired"),
  );
  assert.equal(transport.httpRequests.length, 0);
});

test("pairing: manual target rejects missing TLS fingerprint / unsupported transports", () => {
  assert.throws(
    () => manualPairingTarget({ wsUrl: "wss://100.64.0.8:3780/mobile/v2", pairCode: "K7Q2-M4XZ" }),
    isPairingError("pairing/tls-fingerprint-required"),
  );
  assert.throws(() => validatePairingWsUrl("ws://127.0.0.1:3780/mobile/v2"), isPairingError("pairing/insecure-transport"));
  assert.throws(() => validatePairingWsUrl("wss://100.64.0.8:3780/other"), isPairingError("pairing/ws-url-invalid"));
});

test("pairing: manual target without hostId cannot claim (claim context needs hostId)", async () => {
  const { qr } = await makePairingState({});
  const target = manualPairingTarget({
    wsUrl: qr.wsUrl,
    pairCode: qr.code,
    tlsFp: qr.tlsFp,
  });
  const transport = new FakeTransport();
  const crypto = createNodeCrypto();
  await assert.rejects(
    pairWithQr({ uri: target.uri, transport, crypto, platform: "test", appVersion: "0.0.1" }),
    isPairingError("pairing/host-id-required"),
  );
  assert.equal(transport.httpRequests.length, 0);
});

test("pairing: PairingApi binds transport/crypto once; unbound claim rejects clearly", async () => {
  const { qr, responder } = await makePairingState({});
  const transport = new FakeTransport();
  attachClaimResponder(transport, responder);
  const crypto = createNodeCrypto();

  const unbound = createPairingApi();
  await assert.rejects(unbound.claim({ uri: qr.uri }), isPairingError("pairing/not-configured"));

  const api = createPairingApi({ transport, crypto, platform: "test", appVersion: "0.0.1" });
  const payload = api.parse(qr.uri);
  assert.equal(payload.h, qr.hostId);
  const target = api.manualTarget({ wsUrl: qr.wsUrl, pairCode: qr.code, hostId: qr.hostId, hostPubKey: qr.hostPubKey, tlsFp: qr.tlsFp });
  assert.ok(target.uri.startsWith("dshmobile://pair/v2?"));
  const outcome = await api.claim({ uri: qr.uri });
  assert.equal(outcome.host.hostId, qr.hostId);
});

test("pairing: legacy QR and non-tailnet endpoints fail before network access", async () => {
  const { qr } = await makePairingState({});
  const transport = new FakeTransport(); const crypto = createNodeCrypto();
  await assert.rejects(pairWithQr({ uri: qr.uri.replace("pair/v2?", "pair/v1?"), transport, crypto, platform: "test", appVersion: "0.0.1" }), isPairingError("pairing/uri-invalid"));
  for (const url of ["wss://host.example/mobile/v2", "wss://192.168.1.8/mobile/v2", "wss://127.0.0.1/mobile/v2", "wss://100.64.0.8/mobile/v1"]) assert.throws(() => validatePairingWsUrl(url));
  assert.equal(transport.httpRequests.length, 0);
});

test("pairing: claimUrlFor derives https claim endpoint from wss URL", () => {
  assert.equal(claimUrlFor("wss://100.64.0.8:3780/mobile/v2"), "https://100.64.0.8:3780/mobile/v2/pair/claim");
  assert.equal(claimUrlFor("wss://host.tail.ts.net/mobile/v2"), "https://host.tail.ts.net/mobile/v2/pair/claim");
});
