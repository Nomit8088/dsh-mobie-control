/** Tailnet-only pairing payload and its dshmobile:// URI form. */
import { PROTOCOL_VERSION } from "./constants.js";
import { b64urlDecode, parsePositiveInteger } from "./util.js";
import { assertTailnetEndpoint } from "./tailnet.js";
export const PAIRING_URI_PREFIX = "dshmobile://pair/v2?";
export function encodePairingUri(payload) {
    if (payload.v !== PROTOCOL_VERSION)
        throw new TypeError("pairing URI protocol version unsupported");
    assertTailnetEndpoint(payload.u);
    const params = new URLSearchParams();
    for (const key of ["v", "u", "h", "hn", "hk", "fp", "c", "exp"])
        params.set(key, String(payload[key]));
    return PAIRING_URI_PREFIX + params.toString();
}
export function parsePairingUri(uri) {
    let url;
    try {
        url = new URL(uri);
    }
    catch {
        throw new TypeError("pairing URI is not a valid URL");
    }
    if (url.protocol !== "dshmobile:" || url.host !== "pair" || url.pathname !== "/v2" || url.hash !== "") {
        throw new TypeError("pairing URI must be dshmobile://pair/v2");
    }
    const keys = new Set(["v", "u", "h", "hn", "hk", "fp", "c", "exp"]);
    for (const key of url.searchParams.keys()) {
        if (!keys.has(key) || url.searchParams.getAll(key).length !== 1)
            throw new TypeError("pairing URI has unsupported or duplicate fields");
    }
    const get = (key) => {
        const value = url.searchParams.get(key);
        if (value === null || value.length === 0)
            throw new TypeError("pairing URI missing field " + key);
        return value;
    };
    if (get("v") !== PROTOCOL_VERSION)
        throw new TypeError("pairing URI protocol version unsupported");
    const endpoint = get("u");
    assertTailnetEndpoint(endpoint);
    if (b64urlDecode(get("hk")).length !== 32)
        throw new TypeError("pairing URI host key must be 32 bytes");
    if (b64urlDecode(get("fp")).length !== 32)
        throw new TypeError("pairing URI fingerprint must be 32 bytes");
    return { v: PROTOCOL_VERSION, u: endpoint, h: get("h"), hn: get("hn"), hk: get("hk"), fp: get("fp"),
        c: get("c").toUpperCase(), exp: parsePositiveInteger(Number(get("exp")), "exp") };
}
