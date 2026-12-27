import { type PlatformVerify } from './platform-sign.ts';
import { type Ed25519Identity } from './sign.ts';
export declare const RELEASE_MANIFEST_VERSION: "dshmobile/release-manifest/v1";
export declare const BRIDGE_RELEASE_DSH = "0.4.0-rc.1";
export interface ReleaseManifestBody {
    v: typeof RELEASE_MANIFEST_VERSION;
    product: 'bridge' | 'bot-runtime';
    version: string;
    target: string;
    reference: string;
    sha256: string;
    sizeBytes?: number;
    compatibility: {
        protocol: string;
        capabilities?: string[];
        dsh?: string;
        minDatabaseVersion?: number;
    };
    issuedAt: number;
    expiresAt: number;
}
export interface SignedReleaseManifest extends ReleaseManifestBody {
    sig: {
        alg: 'Ed25519';
        sig: string;
    };
}
export interface ReleaseManifestTrust {
    publicKey: string;
    verify: PlatformVerify;
    now: number;
    botRepositories?: readonly string[];
    dsh?: string;
}
export declare function isBotReleaseRepository(value: unknown): value is string;
export declare function isReleaseReferenceAllowed(product: string, version: string, reference: string, sha256: string, botRepositories?: readonly string[]): boolean;
export declare function parseReleaseManifest(value: unknown): SignedReleaseManifest | null;
export declare function releaseManifestContext(body: ReleaseManifestBody): Uint8Array;
export declare function signReleaseManifest(identity: Ed25519Identity, input: ReleaseManifestBody): Promise<SignedReleaseManifest>;
export declare function verifyReleaseManifest(value: unknown, trust: ReleaseManifestTrust): SignedReleaseManifest | null;
