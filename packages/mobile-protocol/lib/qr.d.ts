/**
 * P1 LAN pairing payload and its dshmobile:// URI form.
 *
 * docs/shared/protocol.md §3.2.1 fixes the fields but leaves the exact URI encoding
 * open; the P1 implementation uses explicit query parameters (v,u,h,hn,hk,fp,c,exp)
 * and this module is the single encoder/decoder for it. Any change here must be
 * reflected in protocol.md §3.2.1 and the changelog.
 */
import { PROTOCOL_VERSION } from "./constants.ts";
export interface PairingPayload {
    v: typeof PROTOCOL_VERSION;
    /** wss://<lan-ip>:<port>/mobile/v1 */
    u: string;
    /** hostId */
    h: string;
    /** host display name */
    hn: string;
    /** base64url host public key (32 bytes) */
    hk: string;
    /** base64url SHA-256 of the TLS certificate SPKI */
    fp: string;
    /** one-time pair code, canonical XXXX-XXXX */
    c: string;
    /** expiry, epoch milliseconds */
    exp: number;
    /** Optional P3 Gateway WSS URL (wss://ip:8443). */
    gu?: string;
    /** Optional P3 Gateway SPKI pin (base64url). */
    gp?: string;
}
export declare const PAIRING_URI_PREFIX = "dshmobile://pair/v1?";
export declare function encodePairingUri(payload: PairingPayload): string;
export declare function parsePairingUri(uri: string): PairingPayload;
