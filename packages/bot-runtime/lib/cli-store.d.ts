import type { DatabaseSync } from "node:sqlite";
export interface CliDisabledBot {
    readonly botId: string;
    readonly epoch: number;
}
export interface CliConnectionRow {
    readonly revision: number;
    readonly label: string;
    readonly accountEpoch: number;
    readonly connected: boolean;
    readonly disabledBots: readonly CliDisabledBot[];
}
export declare class BotCliStore {
    private readonly db;
    constructor(db: DatabaseSync);
    get(accountKey: string): CliConnectionRow;
    write(accountKey: string, expected: CliConnectionRow, next: CliConnectionRow): void;
}
