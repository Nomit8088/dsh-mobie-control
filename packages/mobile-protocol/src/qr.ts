/** Tailnet-only pairing payload and its dshmobile:// URI form. */
import { PROTOCOL_VERSION } from "./constants.ts";
import { b64urlDecode, parsePositiveInteger } from "./util.ts";
import { assertTailnetEndpoint } from "./tailnet.ts";

export interface PairingPayload {
  v: typeof PROTOCOL_VERSION;
  /** wss://<tailnet-ip-or-name>:<port>/mobile/v2 */
  u: string;
  h: string;
  hn: string;
  /** base64url host public key (32 bytes) */
  hk: string;
  /** base64url SHA-256 of the TLS certificate SPKI */
  fp: string;
  /** one-time pair code, canonical XXXX-XXXX */
  c: string;
  /** expiry, epoch milliseconds */
  exp: number;
}

export const PAIRING_URI_PREFIX = "dshmobile://pair/v2?";

export function encodePairingUri(payload: PairingPayload): string {
  if (payload.v !== PROTOCOL_VERSION) throw new TypeError("pairing URI protocol version unsupported");
  assertTailnetEndpoint(payload.u);
  const params = new URLSearchParams();
  for (const key of ["v", "u", "h", "hn", "hk", "fp", "c", "exp"] as const) params.set(key, String(payload[key]));
  return PAIRING_URI_PREFIX + params.toString();
}

export function parsePairingUri(uri: string): PairingPayload {
  let url: URL;
  try { url = new URL(uri); } catch { throw new TypeError("pairing URI is not a valid URL"); }
  if (url.protocol !== "dshmobile:" || url.host !== "pair" || url.pathname !== "/v2" || url.hash !== "") {
    throw new TypeError("pairing URI must be dshmobile://pair/v2");
  }
  const keys = new Set(["v", "u", "h", "hn", "hk", "fp", "c", "exp"]);
  for (const key of url.searchParams.keys()) {
    if (!keys.has(key) || url.searchParams.getAll(key).length !== 1) throw new TypeError("pairing URI has unsupported or duplicate fields");
  }
  const get = (key: string): string => {
    const value = url.searchParams.get(key);
    if (value === null || value.length === 0) throw new TypeError("pairing URI missing field " + key);
    return value;
  };
  if (get("v") !== PROTOCOL_VERSION) throw new TypeError("pairing URI protocol version unsupported");
  const endpoint = get("u");
  assertTailnetEndpoint(endpoint);
  if (b64urlDecode(get("hk")).length !== 32) throw new TypeError("pairing URI host key must be 32 bytes");
  if (b64urlDecode(get("fp")).length !== 32) throw new TypeError("pairing URI fingerprint must be 32 bytes");
  return { v: PROTOCOL_VERSION, u: endpoint, h: get("h"), hn: get("hn"), hk: get("hk"), fp: get("fp"),
    c: get("c").toUpperCase(), exp: parsePositiveInteger(Number(get("exp")), "exp") };
}
