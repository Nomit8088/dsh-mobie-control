import type { DatabaseSync } from "node:sqlite";
export interface McpAccountRow {
    readonly revision: number;
    readonly sealed: string | null;
}
export declare class BotMcpStore {
    private readonly db;
    constructor(db: DatabaseSync);
    get(accountKey: string): McpAccountRow;
    write(accountKey: string, expected: McpAccountRow, next: McpAccountRow): void;
}
