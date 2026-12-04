import type { IncomingMessage, ServerResponse } from 'node:http';
import type { StoredBlob } from './platform-release-files.ts';
export type ReleaseDownloadListener = 'platform' | 'distribution';
type RateLimitScope = 'client' | 'aggregate';
type RateLimitAudit = {
    listener: ReleaseDownloadListener;
    scope: RateLimitScope;
    peer: string;
};
type PublicFile = StoredBlob & {
    fd: number;
};
export declare class ReleaseDownloads {
    private readonly budgets;
    private readonly resolveFile;
    private readonly auditLimited;
    private lastSweep;
    constructor(resolveFile: (segment: string) => PublicFile | undefined, auditLimited: (event: RateLimitAudit) => void);
    handle(req: IncomingMessage, res: ServerResponse, pathname: string, listener: ReleaseDownloadListener): boolean;
    private sendFile;
}
export {};
