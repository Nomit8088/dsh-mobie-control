import type { IncomingMessage, ServerResponse } from 'node:http';
import type { StoredBlob } from './platform-release-files.ts';
type PublicFile = StoredBlob & {
    fd: number;
};
export declare class ReleaseDownloads {
    private readonly limiter;
    private readonly resolveFile;
    private readonly auditLimited;
    private lastSweep;
    private lastRateAudit;
    constructor(resolveFile: (segment: string) => PublicFile | undefined, auditLimited: (peer: string) => void);
    handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean;
    private sendFile;
}
export {};
