/**
 * Fake pairing/crypto implementations for store tests and local UI development.
 * Never used by the shipped bootstrap: the Lead wires the real PairingApi /
 * DeviceCrypto there.
 */
import type { PairingApi, PairingOutcome, PairingTarget } from "../contracts/client.ts";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { PairingPayload } from "@dsh-mobile/protocol";

const B64URL_32 = "A".repeat(43);

function buildUri(payload: PairingPayload): string {
  const params = new URLSearchParams();
  params.set("v", payload.v);
  params.set("u", payload.u);
  params.set("h", payload.h);
  params.set("hn", payload.hn);
  params.set("hk", payload.hk);
  params.set("fp", payload.fp);
  params.set("c", payload.c);
  params.set("exp", String(payload.exp));
  return "dshmobile://pair/v1?" + params.toString();
}

function parseUri(uri: string): PairingPayload {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new TypeError("pairing URI is not a valid URL");
  }
  if (url.protocol !== "dshmobile:") throw new TypeError("pairing URI must use the dshmobile:// scheme");
  if (url.host !== "pair" || url.pathname !== "/v1") throw new TypeError("pairing URI must be dshmobile://pair/v1");
  const get = (key: string): string => {
    const value = url.searchParams.get(key);
    if (value === null || value.length === 0) throw new TypeError("pairing URI missing field " + key);
    return value;
  };
  if (get("v") !== "mobile/v1") throw new TypeError("pairing URI protocol version unsupported");
  return {
    v: "mobile/v1",
    u: get("u"),
    h: get("h"),
    hn: get("hn"),
    hk: get("hk"),
    fp: get("fp"),
    c: get("c").toUpperCase(),
    exp: Number(get("exp")),
  };
}

export interface PairingApiStubOptions {
  claimError?: Error;
  outcomeHostName?: string;
}

export interface PairingApiStub extends PairingApi {
  readonly calls: Array<{ method: string; args: unknown }>;
}

export function pairingApiStub(options: PairingApiStubOptions = {}): PairingApiStub {
  const calls: Array<{ method: string; args: unknown }> = [];
  return {
    calls,
    parse(uri: string) {
      calls.push({ method: "parse", args: uri });
      return parseUri(uri);
    },
    manualTarget(input: { wsUrl: string; pairCode: string; hostId?: string; hostPubKey?: string; tlsFp?: string }) {
      calls.push({ method: "manualTarget", args: input });
      const payload: PairingPayload = {
        v: "mobile/v1",
        u: input.wsUrl,
        h: input.hostId ?? "h_00000000000000000000000000000000",
        hn: "手填电脑",
        hk: input.hostPubKey ?? B64URL_32,
        fp: input.tlsFp ?? B64URL_32,
        c: input.pairCode,
        exp: Date.now() + 60_000,
      };
      return { uri: buildUri(payload) };
    },
    async claim(target: PairingTarget): Promise<PairingOutcome> {
      calls.push({ method: "claim", args: target });
      if (options.claimError !== undefined) throw options.claimError;
      const payload = parseUri(target.uri);
      const hostName = options.outcomeHostName ?? payload.hn;
      const hostId = payload.h;
      const hostPubKey = payload.hk;
      const tlsFp = payload.fp;
      const bindingId = "b_ffeeddccbbaa99887766554433221100";
      const now = Date.now();
      return {
        host: {
          hostId,
          hostName,
          platform: "windows",
          dshVersion: "0.2.1-rc.2",
          bridgeVersion: "0.1.0",
          wsUrl: payload.u,
          tlsFp,
          hostPubKey,
          bindingId,
          role: "operator",
          authEpoch: 1,
          certificate: {
            v: "mobile/v1",
            kind: "binding-certificate",
            hostId,
            hostName,
            hostPubKey,
            deviceId: "d_0123456789abcdef0123456789abcdef",
            devicePubKey: "C".repeat(43),
            bindingId,
            role: "operator",
            authEpoch: 1,
            tlsFp,
            issuedAt: now,
            expiresAt: now + 180 * 86_400_000,
            sig: { alg: "Ed25519", sig: "D".repeat(86) },
          },
          addedAt: now,
        },
        tls: { protocol: "TLSv1.3", cipher: "TLS_AES_128_GCM_SHA256", peerSpkiB64: tlsFp },
        hostFingerprint: tlsFp,
      };
    },
  };
}

export interface DeviceCryptoStub extends DeviceCrypto {
  readonly identity: DeviceIdentity;
}

export function deviceCryptoStub(): DeviceCryptoStub {
  const identity: DeviceIdentity = {
    deviceId: "d_0123456789abcdef0123456789abcdef",
    publicKeyB64url: "C".repeat(43),
  };
  return {
    identity,
    async ensureIdentity() {
      return identity;
    },
    async getIdentity() {
      return identity;
    },
    async deleteIdentity() {
      /* no-op */
    },
    async signText() {
      return "E".repeat(86);
    },
    async verifyText() {
      return true;
    },
    async randomBytes(length: number) {
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index += 1) bytes[index] = index % 256;
      return bytes;
    },
  };
}
