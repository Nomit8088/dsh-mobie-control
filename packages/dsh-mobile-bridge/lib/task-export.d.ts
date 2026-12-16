import { type BotTaskExportChunkResponseWire, type BotTaskExportListResponseWire, type BotTaskExportSource } from "@dsh-mobile/protocol";
import { type FileScope, type FileService } from "./files.ts";
export interface TaskExportChunkArgs {
    sessionId: string;
    source: BotTaskExportSource;
    sourceVersion: string;
    offset: number;
    length: number;
}
export interface TaskExportServiceOptions {
    /** Entries in the eof digest cache (default 64). */
    digestCacheSize?: number;
}
export declare class TaskExportService {
    readonly files: FileService;
    private readonly digestCacheSize;
    private readonly digests;
    constructor(files: FileService, options?: TaskExportServiceOptions);
    list(scope: FileScope, args: {
        taskId: string;
        sessionId: string;
    }): Promise<BotTaskExportListResponseWire>;
    chunk(scope: FileScope, connectionKey: string, args: TaskExportChunkArgs): Promise<BotTaskExportChunkResponseWire>;
    private realRoot;
    /** Classify one resolved declaration in the contract order. Never throws for host conditions. */
    private classify;
    /**
     * Map chunk-time ineligibility to codes the node does not read as a revocation: anything no longer
     * exportable is `file/not-found`, an oversized file is `file/too-large`, a version change is `file/conflict`.
     */
    private requireEligible;
    private confirmVersion;
    /** Full-content SHA-256 streamed from one resolved target under one version pin; cached per version. */
    private digest;
}
