import { DatabaseSync } from 'node:sqlite';
import { type PlatformStoreOptions } from './platform-store.ts';
type Policy = {
    keep: number;
    days: number;
};
export declare function retention(keep?: string, days?: string): Policy;
/** Held for the listener lifetime. SQLite releases the lock even on an unclean exit. */
export declare function platformServiceLock(path: string): DatabaseSync;
export declare function maintainControl(options: PlatformStoreOptions, mode: {
    execute: boolean;
    vacuum?: boolean;
    offline?: boolean;
    policy?: Policy;
}): {
    after: {
        rows: {
            [k: string]: number;
        };
        pages: number;
        freePages: number;
        bytes: number;
        integrity: string;
        foreignKeyErrors: number;
    };
    target: string;
    dryRun: boolean;
    vacuum: boolean;
    policy: Policy;
    before: {
        rows: {
            [k: string]: number;
        };
        pages: number;
        freePages: number;
        bytes: number;
        integrity: string;
        foreignKeyErrors: number;
    };
    removed: {
        [k: string]: number;
    };
};
export declare function scheduleControlMaintenance(options: PlatformStoreOptions): NodeJS.Timeout;
export {};
