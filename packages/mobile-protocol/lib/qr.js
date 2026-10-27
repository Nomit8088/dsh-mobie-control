/**
 * P1 LAN pairing payload and its dshmobile:// URI form.
 *
 * docs/shared/protocol.md §3.2.1 fixes the fields but leaves the exact URI encoding
 * open; the P1 implementation uses explicit query parameters (v,u,h,hn,hk,fp,c,exp)
 * and this module is the single encoder/decoder for it. Any change here must be
 * reflected in protocol.md §3.2.1 and the changelog.
 */
import { PROTOCOL_VERSION } from "./constants.js";
import { b64urlDecode, parsePositiveInteger } from "./util.js";
export const PAIRING_URI_PREFIX = "dshmobile://pair/v1?";
export function encodePairingUri(payload) {
    const params = new URLSearchParams();
    params.set("v", payload.v);
    params.set("u", payload.u);
    params.set("h", payload.h);
    params.set("hn", payload.hn);
    params.set("hk", payload.hk);
    params.set("fp", payload.fp);
    params.set("c", payload.c);
    params.set("exp", String(payload.exp));
    if (payload.gu)
        params.set("gu", payload.gu);
    if (payload.gp)
        params.set("gp", payload.gp);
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
    if (url.protocol !== "dshmobile:")
        throw new TypeError("pairing URI must use the dshmobile:// scheme");
    if (url.host !== "pair" || url.pathname !== "/v1")
        throw new TypeError("pairing URI must be dshmobile://pair/v1");
    const get = (key) => {
        const value = url.searchParams.get(key);
        if (value === null || value.length === 0)
            throw new TypeError("pairing URI missing field " + key);
        return value;
    };
    const version = get("v");
    if (version !== PROTOCOL_VERSION)
        throw new TypeError("pairing URI protocol version unsupported");
    const hk = b64urlDecode(get("hk"));
    if (hk.length !== 32)
        throw new TypeError("pairing URI host key must be 32 bytes");
    const fp = b64urlDecode(get("fp"));
    if (fp.length !== 32)
        throw new TypeError("pairing URI fingerprint must be 32 bytes");
    return {
        v: PROTOCOL_VERSION,
        u: get("u"),
        h: get("h"),
        hn: get("hn"),
        hk: get("hk"),
        fp: get("fp"),
        c: get("c").toUpperCase(),
        exp: parsePositiveInteger(Number(get("exp")), "exp"),
        ...(url.searchParams.get("gu") ? { gu: url.searchParams.get("gu") } : {}),
        ...(url.searchParams.get("gp") ? { gp: url.searchParams.get("gp") } : {}),
    };
}
