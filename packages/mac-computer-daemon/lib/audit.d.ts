export declare function redactSecrets(input: string, extraSecrets?: readonly string[]): string;
export interface AuditEntryInput {
    readonly event: string;
    readonly outcome: "ok" | "denied" | "error" | "info";
    readonly actor?: string;
    readonly durationMs?: number;
    readonly summary?: string;
    readonly details?: Record<string, unknown>;
}
export interface AuditRecord {
    readonly ts: string;
    readonly event: string;
    readonly outcome: "ok" | "denied" | "error" | "info";
    readonly actor: string;
    readonly durationMs?: number;
    readonly summary?: string;
    readonly details?: Record<string, unknown>;
}
export declare class AuditLogger {
    private readonly filePath;
    private readonly extraSecrets;
    private readonly recent;
    private readonly maxRecent;
    private initPromise;
    private writeChain;
    constructor(options?: {
        filePath?: string | null;
        maxRecent?: number;
        secrets?: readonly string[];
    });
    registerSecret(secret: string): void;
    getRecent(): readonly AuditRecord[];
    log(entry: AuditEntryInput): AuditRecord;
    flush(): Promise<void>;
    private ensureFile;
}
