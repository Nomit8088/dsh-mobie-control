import { DatabaseSync } from 'node:sqlite';
type Meta = {
    issuer: string;
    generation: number;
    trusted_now: number;
    origin: string;
};
export interface PlatformStoreOptions {
    dbPath: string;
    witnessPath: string;
    origin: string;
    initialize?: boolean;
    /** Process-local fault injection and clock samples for isolated tests only. */
    clock?: {
        wall: () => number;
        monotonic: () => number;
    };
    fault?: (point: 'before-commit' | 'after-commit' | 'after-witness') => void;
}
export declare function canonicalPath(path: string): string;
export declare function witnessOutsideDirectory(dataDir: string, witnessPath: string): boolean;
/** History is disposable. Never migrate, repair a generation gap or publish an authority write here. */
export declare function withControlMaintenance<T>(options: PlatformStoreOptions, execute: boolean, run: (db: DatabaseSync, now: number, issuer: string) => T, compact?: (db: DatabaseSync) => void): T;
/** The witness sits outside the authority DB restore domain. The writer lock order is always witness → DB. */
export declare class PlatformStore {
    readonly db: DatabaseSync;
    readonly issuer: string;
    readonly origin: string;
    private readonly witness;
    private readonly clock;
    private current;
    private anchor;
    private readonly options;
    constructor(options: PlatformStoreOptions);
    private checkWitness;
    private sample;
    transaction<T>(fn: (now: number) => T): T;
    trustedNow(): number;
    audit(now: number, event: string, actor: string, subject: string | null, detail?: string): void;
    /** Bucket consumption is separate from rejected HTTP actions so failed attempts count. */
    rate(bucket: string, limit: number, windowMs: number): void;
    close(): void;
    static inspect(path: string, auditLimit?: number): {
        schema: number;
        meta: Meta | null;
        audit: unknown[];
    };
}
export {};
