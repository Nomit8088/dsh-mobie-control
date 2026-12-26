import { type AccountContextV2, type PlatformSigned } from './platform.ts';
export declare const PLATFORM_BUSINESS_PROTOCOL: "mobile/v3";
export declare const PLATFORM_BUSINESS_PATH: "/mobile/v3";
export declare const PLATFORM_HANDSHAKE_TIMEOUT_MS = 60000;
/** Stage A only: these frames are NOT part of the current v1 Frame union or transport. */
export type PlatformBusinessHandshake = {
    t: 'platform/offer';
    authorizationSchemaVersion: 1;
    capabilities: string[];
    bindingId: string;
    connectionNonce: string;
    lease: PlatformSigned<'business-lease'>;
} | {
    t: 'platform/challenge';
    proof: PlatformSigned<'host-proof'>;
} | {
    t: 'platform/hello';
    proof: PlatformSigned<'app-proof'>;
} | {
    t: 'platform/accepted';
    context: AccountContextV2;
} | {
    t: 'platform/rejected';
    code: 'protocol/incompatible' | 'auth/invalid' | 'auth/expired' | 'permission/denied' | 'authority/unavailable';
};
/** Shape validation only. A valid offer is untrusted until lease, host policy and proof verification. */
export declare function parsePlatformBusinessHandshake(value: unknown): PlatformBusinessHandshake | null;
