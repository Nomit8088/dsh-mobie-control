import { type SignedApkUpdateManifest, type SignedReleaseManifest } from '@dsh-mobile/protocol';
export declare const RELEASE_PRODUCTS: readonly ["app", "bridge", "bot-runtime", "gateway"];
export declare const APK_PREFIX = "/v1/updates/apk/";
export declare const MAX_MANIFEST_BYTES: number;
export declare class PlatformReleaseError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(code: string, status: number);
}
export declare function requireRelease(test: unknown, code: string, status?: number): asserts test;
export type ReleaseProduct = typeof RELEASE_PRODUCTS[number];
export type ReleaseUploadKind = 'apk' | 'manifest';
export type ReleaseAuthorize = () => void;
export type ReleaseArtifact = {
    target: string;
    kind: ReleaseUploadKind | 'package' | 'image';
    reference: string;
    sha256: string;
    sizeBytes?: number;
    manifest?: SignedReleaseManifest;
};
export type ReleaseCompatibility = {
    protocol: string;
    capabilities?: string[];
    dsh?: string;
    minDatabaseVersion?: number;
};
export type ReleaseDraftInput = {
    product: ReleaseProduct;
    version: string;
    versionCode?: number;
    compatibility: ReleaseCompatibility;
    upgradeInstructions?: string;
    artifacts?: ReleaseArtifact[];
};
export type PlatformRelease = Omit<ReleaseDraftInput, 'artifacts' | 'versionCode' | 'upgradeInstructions'> & {
    releaseId: string;
    versionCode: number | null;
    upgradeInstructions: string | null;
    artifacts: ReleaseArtifact[];
    status: 'draft' | 'published' | 'withdrawn';
    revision: number;
    createdBy: string;
    createdAt: number;
    validatedAt: number | null;
    expiresAt: number | null;
    publishedAt: number | null;
    withdrawnAt: number | null;
    apkArchived?: boolean;
};
export type ReleaseOperationInput = {
    operationId: string;
    releaseId: string;
    action: 'publish' | 'withdraw';
    expectedRevision: number;
    expectedFeedRevision: number;
};
export type ReleaseOperationPhase = 'prepared' | 'materialized' | 'activated' | 'reconciled' | 'failed' | 'unknown';
export type ReleaseOperation = ReleaseOperationInput & {
    product: ReleaseProduct;
    phase: ReleaseOperationPhase;
    previousFeedDigest: string | null;
    targetFeedDigest: string;
    actor: string;
    createdAt: number;
    finishedAt: number | null;
    error: string | null;
};
export type ReleaseFeed = {
    product: ReleaseProduct;
    revision: number;
    releaseId: string | null;
    digest: string | null;
    frozen: boolean;
};
export declare function releaseIdIsValid(id: unknown): id is string;
export declare function compareVersion(installed: string, available: string): number | null;
export declare function parseOperation(input: unknown): ReleaseOperationInput;
export declare function parseRegistration(product: ReleaseProduct, version: string, input: unknown, botRepositories?: readonly string[]): ReleaseArtifact;
export declare function parseDraft(input: unknown, botRepositories?: readonly string[]): Omit<ReleaseDraftInput, 'artifacts'> & {
    artifacts: ReleaseArtifact[];
};
export declare function manifestFromBytes(bytes: Buffer): SignedApkUpdateManifest;
