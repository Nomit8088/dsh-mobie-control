/** Tailnet-only pairing payload and its dshmobile:// URI form. */
import { PROTOCOL_VERSION } from "./constants.ts";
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
export declare const PAIRING_URI_PREFIX = "dshmobile://pair/v2?";
export declare function encodePairingUri(payload: PairingPayload): string;
export declare function parsePairingUri(uri: string): PairingPayload;
