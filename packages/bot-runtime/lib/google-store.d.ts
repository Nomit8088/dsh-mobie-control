import type { DatabaseSync } from "node:sqlite";
export interface GoogleConnectionRow {
    readonly revision: number;
    readonly sealed: string | null;
}
/** A disconnected row keeps its revision so stale requests cannot affect a replacement account. */
export declare class BotGoogleStore {
    private readonly db;
    constructor(db: DatabaseSync);
    get(accountKey: string): GoogleConnectionRow;
    write(accountKey: string, expected: GoogleConnectionRow, next: GoogleConnectionRow): void;
}
