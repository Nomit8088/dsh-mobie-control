import { type ReleaseArtifact } from './platform-release-contract.ts';
import type { ReleaseFiles } from './platform-release-files.ts';
import type { PlatformStore } from './platform-store.ts';
export declare function apkHistoryLimit(value?: string | number): number;
export declare class ReleaseRetention {
    private readonly store;
    private readonly files;
    private readonly limit;
    private readonly active;
    private closed;
    constructor(store: PlatformStore, files: ReleaseFiles, limit: number);
    close(): void;
    protect<T>(releaseId: string | undefined, artifacts: ReleaseArtifact[], work: (pin: (sha: string) => void) => Promise<T>): Promise<T>;
    checkDiscard(id: string): void;
    archived(sha: string): boolean;
    private safe;
    startup(): void;
    cleanup(digests: Iterable<string>): void;
    settled(releaseId: string, target: string | null): void;
    archive(): void;
}
