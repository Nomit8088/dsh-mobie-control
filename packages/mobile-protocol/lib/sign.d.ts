export interface Ed25519Identity {
    /** Raw 32-byte public key. */
    publicKey: Uint8Array;
    /** PKCS#8 DER private key (never leaves the host / device secure storage). */
    privateKey: Uint8Array;
}
export declare function generateEd25519Identity(): Promise<Ed25519Identity>;
export declare function signBytes(privateKeyPkcs8: Uint8Array, message: Uint8Array): Promise<Uint8Array>;
export declare function verifyBytes(publicKeyRaw: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean>;
export declare function signText(privateKeyPkcs8: Uint8Array, context: string): Promise<string>;
export declare function verifyText(publicKeyRaw: Uint8Array, context: string, signature: string): Promise<boolean>;
/** §3.3.4 pairing claim: DSHMOBILE-PAIR-CLAIM-V1\n{code}\n{hostId}\n{deviceId} */
export declare function pairClaimContext(code: string, hostId: string, deviceId: string): string;
/** §3.3.1 host proof: DSHMOBILE-HOST-PROOF-V1\n{nonce}\n{hostId}\n{transportKind} */
export declare function hostProofContext(nonce: string, hostId: string, transportKind: string): string;
/** §3.3.2 device hello proof: DSHMOBILE-AUTH-V1\n{nonce}\n{hostId}\n{deviceId}\n{bindingId}\n{authEpoch} */
export declare function authProofContext(nonce: string, hostId: string, deviceId: string, bindingId: string, authEpoch: number): string;
/** §3.2.1 certificate signature context: DSHMOBILE-CERT-V1\n{canonical body json} */
export declare function certificateContext(bodyJson: string): Uint8Array;
/** §5.1 / §3.3.4 gateway session auth: DSHMOBILE-GW-AUTH-V1\n{nonce}\n{deviceId}\n{gatewayId} */
export declare function gatewayAuthContext(nonce: string, deviceId: string, gatewayId: string): string;
/** §5.3 / §3.3.4 relay proof: DSHMOBILE-RELAY-AUTH-V1\n{nonce}\n{gatewayId}\n{hostId}\n{deviceId}\n{bindingId} */
export declare function relayProofContext(nonce: string, gatewayId: string, hostId: string, deviceId: string, bindingId: string): string;
