import { type NasDirectoryResponse, type NasReadRequest, type NasReadResponse, type NasReport, type NasTarget } from "@dsh-mobile/protocol";
export declare function parsePlatformNasRoots(value: unknown): Map<string, string>;
export declare class PlatformNasFiles {
    private readonly roots;
    private readonly pinnedRoots;
    private readonly probing;
    private activeRequests;
    constructor(config: unknown);
    get configured(): boolean;
    run<T>(work: () => Promise<T>): Promise<T>;
    private probeRoot;
    report(): Promise<NasReport>;
    private openRoot;
    readable(resourceId: string): Promise<boolean>;
    private openFolder;
    directory(target: NasTarget, assertCurrent: () => void, reauthorize: () => Promise<void>, entryBudget: number): Promise<NasDirectoryResponse>;
    read(request: NasReadRequest, assertCurrent: () => void, reauthorize: () => Promise<void>, base64Budget: number): Promise<NasReadResponse>;
}
