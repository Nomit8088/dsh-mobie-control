import type { IncomingMessage, ServerResponse } from 'node:http';
import { type PlatformStore } from './platform-store.ts';
import { type PlatformRelease, type ReleaseAuthorize, type ReleaseFeed, type ReleaseOperation, type ReleaseProduct, type ReleaseUploadKind } from './platform-release-contract.ts';
import { type ApkSignatureConfig, type ApkSignatureVerifier } from './platform-apk-signature.ts';
import { type StoredBlob } from './platform-release-files.ts';
import { type ReleaseDownloadListener } from './platform-release-public.ts';
export { PlatformReleaseError } from './platform-release-contract.ts';
export type { PlatformRelease, ReleaseArtifact, ReleaseDraftInput, ReleaseFeed, ReleaseOperation, ReleaseOperationInput, ReleaseProduct } from './platform-release-contract.ts';
type FaultPoint = 'after-prepared' | 'after-candidate' | 'after-materialized' | 'before-switch' | 'before-replace' | 'after-switch' | 'after-activated' | 'before-reconcile' | 'after-reconciled';
export type PlatformReleaseOptions = {
    apkHistoryLimit?: number;
    releasePublicKey?: string;
    botRepositories?: readonly string[];
    fault?: (point: FaultPoint, operation: ReleaseOperation) => void;
    apkSignature?: ApkSignatureConfig;
    verifyApkSignature?: ApkSignatureVerifier;
};
/** One release authority per filesystem root, recovered before the HTTP listener is opened. */
export declare class PlatformReleaseCatalog {
    private readonly store;
    private readonly options;
    private readonly files;
    private readonly retention;
    private readonly key;
    private readonly releasePublicKey;
    private readonly botRepositories;
    private readonly apkSignature;
    private readonly downloads;
    private closed;
    constructor(store: PlatformStore, root: string, updatePublicKey?: string | null, options?: PlatformReleaseOptions);
    recover(): void;
    close(): void;
    private verifyLegacyUpdateTrust;
    private verifyLegacyCandidate;
    private verifyLegacyManifest;
    list(): {
        releases: PlatformRelease[];
        operations: ReleaseOperation[];
        feeds: ReleaseFeed[];
    };
    getRelease(releaseId: string): PlatformRelease;
    requireConsoleDraftWrite(product: ReleaseProduct): void;
    consoleLiveDigest(product: ReleaseProduct): string | null | 'invalid' | 'unreadable';
    consoleOperationTarget(operationId: string): string | null;
    botUpgradeCandidate(releaseId: string, currentReference: string): {
        manifest: import("@dsh-mobile/protocol").SignedReleaseManifest;
        releaseRevision: number;
        feedRevision: number;
    } | null;
    apkObjectStatus(releaseId: string): 'available' | 'archived' | 'missing' | 'invalid';
    signatureStatus(release: PlatformRelease): 'verified' | 'missing' | 'expired' | 'invalid' | 'unconfigured';
    private checkSignatures;
    private admit;
    getOperation(operationId: string): ReleaseOperation;
    createDraft(input: unknown, actor: string, authorize: ReleaseAuthorize): PlatformRelease;
    stageAppApk(version: string | undefined, versionCode: number, expected: StoredBlob, req: IncomingMessage, actor: string, authorize: ReleaseAuthorize): Promise<StoredBlob & {
        stored: true;
        releaseId: string;
        version: string;
        versionCode: number;
    }>;
    registerArtifact(releaseId: string, input: unknown, actor: string, authorize: ReleaseAuthorize): PlatformRelease;
    upload(releaseId: string, kind: ReleaseUploadKind, req: IncomingMessage, actor: string, authorize: ReleaseAuthorize): Promise<PlatformRelease>;
    private commitUpload;
    discardStagedUpload(releaseId: string, target: string, expectedRevision: number, actor: string, authorize: ReleaseAuthorize): PlatformRelease;
    discardDraft(releaseId: string, expectedRevision: number, actor: string, authorize: ReleaseAuthorize): {
        releaseId: string;
        discarded: true;
    };
    validate(releaseId: string, actor: string, authorize: ReleaseAuthorize): Promise<PlatformRelease>;
    /**
     * Validate and publish an App release through the narrowly scoped automation key.
     * The operation ID is the retry boundary. Repeating the request resumes or returns
     * the same durable operation instead of creating a second publish operation.
     */
    publishApp(releaseId: string, operationId: string, actor: string, authorize: ReleaseAuthorize): Promise<ReleaseOperation>;
    private verifyAppManifest;
    private recordApkAdmission;
    private apkAdmissionMatches;
    operate(input: unknown, actor: string, authorize: ReleaseAuthorize): ReleaseOperation;
    handlePublic(req: IncomingMessage, res: ServerResponse, pathname: string, listener?: ReleaseDownloadListener): boolean;
    private write;
    private ensureOpen;
    private release;
    private draft;
    private insertDraft;
    private appDraftForUpload;
    private artifacts;
    private releaseView;
    private insertArtifact;
    private addArtifact;
    private feed;
    private operation;
    private pending;
    private candidate;
    private prepare;
    private badObject;
    private ensureObjects;
    private advance;
    private fault;
    private step;
    private freeze;
    private fail;
    private finish;
    private finalize;
    private resolvePublicFile;
}
