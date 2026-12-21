import type { IncomingMessage } from 'node:http';
import { type ReleaseProduct } from './platform-release-contract.ts';
export type StoredBlob = {
    sha256: string;
    sizeBytes: number;
};
declare const INVALID_LIVE: unique symbol;
export declare function sha256(data: Buffer): string;
export declare class ReleaseFiles {
    readonly root: string;
    private readonly owner;
    private readonly staging;
    private readonly objects;
    private readonly candidates;
    constructor(root: string, authority: string, issuer: string);
    close(): void;
    pinUpdateKey(fingerprint: string | null, verifyLegacy: () => void): void;
    pruneStaging(referenced: ReadonlySet<string>): void;
    removeStaged(digest: string): void;
    objectExists(digest: string): boolean;
    archiveApk(blob: StoredBlob, recordIntent: () => void): void;
    private blobPath;
    stage(req: IncomingMessage, maxBytes: number, pin: (digest: string) => void, expectedSha256?: string): Promise<StoredBlob>;
    readStaged(blob: StoredBlob, limit: number): Buffer;
    verifyStagedApk(blob: StoredBlob, expectedVersion: number, inspectSignature: (path: string) => Promise<void>): Promise<void>;
    materialize(blob: StoredBlob, allowStaging?: boolean): void;
    private copyObject;
    readRetainedManifest(blob: StoredBlob, limit: number): Buffer;
    openVerifiedObject(blob: StoredBlob): number;
    actual(product: ReleaseProduct): string | null | typeof INVALID_LIVE;
    candidate(product: ReleaseProduct, previous: string | null, bytes: Buffer, digest: string): void;
    private readCandidate;
    private candidateInaccessible;
    activate(product: ReleaseProduct, previous: string | null, digest: string, beforeReplace: () => void): void;
    syncLive(product: ReleaseProduct): void;
    private writeNew;
}
export {};
