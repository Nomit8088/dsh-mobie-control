/**
 * Ed25519 identities and the frozen mobile/v2 signing contexts.
 * Signing contexts are defined in docs/shared/protocol.md §3.3.4; every context is a
 * newline-separated UTF-8 string with a fixed version prefix.
 */
import { b64urlDecode, b64urlEncode, concatBytes, toBufferSource, utf8 } from "./util.ts";

export interface Ed25519Identity {
  /** Raw 32-byte public key. */
  publicKey: Uint8Array;
  /** PKCS#8 DER private key (never leaves the host / device secure storage). */
  privateKey: Uint8Array;
}

const ALGORITHM = { name: "Ed25519" } as const;

export async function generateEd25519Identity(): Promise<Ed25519Identity> {
  const pair = await globalThis.crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
  const privateKey = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { publicKey, privateKey };
}

export async function signBytes(privateKeyPkcs8: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey("pkcs8", toBufferSource(privateKeyPkcs8), ALGORITHM, false, ["sign"]);
  return new Uint8Array(await globalThis.crypto.subtle.sign(ALGORITHM, key, toBufferSource(message)));
}

export async function verifyBytes(publicKeyRaw: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await globalThis.crypto.subtle.importKey("raw", toBufferSource(publicKeyRaw), ALGORITHM, false, ["verify"]);
    return await globalThis.crypto.subtle.verify(ALGORITHM, key, toBufferSource(signature), toBufferSource(message));
  } catch {
    return false;
  }
}

export async function signText(privateKeyPkcs8: Uint8Array, context: string): Promise<string> {
  return b64urlEncode(await signBytes(privateKeyPkcs8, utf8(context)));
}

export async function verifyText(publicKeyRaw: Uint8Array, context: string, signature: string): Promise<boolean> {
  try {
    return await verifyBytes(publicKeyRaw, utf8(context), b64urlDecode(signature));
  } catch {
    return false;
  }
}

/** §3.3.4 pairing claim: DSHMOBILE-PAIR-CLAIM-V2\n{code}\n{hostId}\n{deviceId} */
export function pairClaimContext(code: string, hostId: string, deviceId: string): string {
  return ["DSHMOBILE-PAIR-CLAIM-V2", code, hostId, deviceId].join("\n");
}

/** §3.3.1 host proof: DSHMOBILE-HOST-PROOF-V2\n{nonce}\n{hostId}\n{transportKind} */
export function hostProofContext(nonce: string, hostId: string, transportKind: string): string {
  return ["DSHMOBILE-HOST-PROOF-V2", nonce, hostId, transportKind].join("\n");
}

/** §3.3.2 device hello proof: DSHMOBILE-AUTH-V2\n{nonce}\n{hostId}\n{deviceId}\n{bindingId}\n{authEpoch} */
export function authProofContext(nonce: string, hostId: string, deviceId: string, bindingId: string, authEpoch: number): string {
  return ["DSHMOBILE-AUTH-V2", nonce, hostId, deviceId, bindingId, String(authEpoch)].join("\n");
}

/** §3.2.1 certificate signature context: DSHMOBILE-CERT-V2\n{canonical body json} */
export function certificateContext(bodyJson: string): Uint8Array {
  return concatBytes(utf8("DSHMOBILE-CERT-V2\n"), utf8(bodyJson));
}

