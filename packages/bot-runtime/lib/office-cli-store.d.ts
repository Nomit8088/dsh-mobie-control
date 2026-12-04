import type { DatabaseSync } from "node:sqlite";
export interface OfficeCliConnectionRow {
    readonly revision: number;
    readonly label: string;
    readonly accountEpoch: number;
    readonly botGrantEpoch: number;
    readonly available: readonly string[];
    readonly granted: readonly string[];
    readonly connected: boolean;
}
export declare class BotOfficeCliStore {
    private readonly db;
    constructor(db: DatabaseSync);
    get(scopeKey: string): OfficeCliConnectionRow;
    write(scopeKey: string, expected: OfficeCliConnectionRow, next: OfficeCliConnectionRow): void;
}
