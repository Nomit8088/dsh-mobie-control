/**
 * Ed25519 identities and the frozen mobile/v1 signing contexts.
 * Signing contexts are defined in docs/shared/protocol.md §3.3.4; every context is a
 * newline-separated UTF-8 string with a fixed version prefix.
 */
import { b64urlDecode, b64urlEncode, concatBytes, toBufferSource, utf8 } from "./util.js";
const ALGORITHM = { name: "Ed25519" };
export async function generateEd25519Identity() {
    const pair = await globalThis.crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
    const privateKey = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));
    return { publicKey, privateKey };
}
export async function signBytes(privateKeyPkcs8, message) {
    const key = await globalThis.crypto.subtle.importKey("pkcs8", toBufferSource(privateKeyPkcs8), ALGORITHM, false, ["sign"]);
    return new Uint8Array(await globalThis.crypto.subtle.sign(ALGORITHM, key, toBufferSource(message)));
}
export async function verifyBytes(publicKeyRaw, message, signature) {
    try {
        const key = await globalThis.crypto.subtle.importKey("raw", toBufferSource(publicKeyRaw), ALGORITHM, false, ["verify"]);
        return await globalThis.crypto.subtle.verify(ALGORITHM, key, toBufferSource(signature), toBufferSource(message));
    }
    catch {
        return false;
    }
}
export async function signText(privateKeyPkcs8, context) {
    return b64urlEncode(await signBytes(privateKeyPkcs8, utf8(context)));
}
export async function verifyText(publicKeyRaw, context, signature) {
    try {
        return await verifyBytes(publicKeyRaw, utf8(context), b64urlDecode(signature));
    }
    catch {
        return false;
    }
}
/** §3.3.4 pairing claim: DSHMOBILE-PAIR-CLAIM-V1\n{code}\n{hostId}\n{deviceId} */
export function pairClaimContext(code, hostId, deviceId) {
    return ["DSHMOBILE-PAIR-CLAIM-V1", code, hostId, deviceId].join("\n");
}
/** §3.3.1 host proof: DSHMOBILE-HOST-PROOF-V1\n{nonce}\n{hostId}\n{transportKind} */
export function hostProofContext(nonce, hostId, transportKind) {
    return ["DSHMOBILE-HOST-PROOF-V1", nonce, hostId, transportKind].join("\n");
}
/** §3.3.2 device hello proof: DSHMOBILE-AUTH-V1\n{nonce}\n{hostId}\n{deviceId}\n{bindingId}\n{authEpoch} */
export function authProofContext(nonce, hostId, deviceId, bindingId, authEpoch) {
    return ["DSHMOBILE-AUTH-V1", nonce, hostId, deviceId, bindingId, String(authEpoch)].join("\n");
}
/** §3.2.1 certificate signature context: DSHMOBILE-CERT-V1\n{canonical body json} */
export function certificateContext(bodyJson) {
    return concatBytes(utf8("DSHMOBILE-CERT-V1\n"), utf8(bodyJson));
}
/** §5.1 / §3.3.4 gateway session auth: DSHMOBILE-GW-AUTH-V1\n{nonce}\n{deviceId}\n{gatewayId} */
export function gatewayAuthContext(nonce, deviceId, gatewayId) {
    return ["DSHMOBILE-GW-AUTH-V1", nonce, deviceId, gatewayId].join("\n");
}
/** §5.3 / §3.3.4 relay proof: DSHMOBILE-RELAY-AUTH-V1\n{nonce}\n{gatewayId}\n{hostId}\n{deviceId}\n{bindingId} */
export function relayProofContext(nonce, gatewayId, hostId, deviceId, bindingId) {
    return ["DSHMOBILE-RELAY-AUTH-V1", nonce, gatewayId, hostId, deviceId, bindingId].join("\n");
}
