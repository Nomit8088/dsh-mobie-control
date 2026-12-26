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
