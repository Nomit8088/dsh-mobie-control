/** Ed25519 identity generation, signing, and verification primitives. */
import { b64urlDecode, b64urlEncode, toBufferSource, utf8 } from "./util.js";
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
