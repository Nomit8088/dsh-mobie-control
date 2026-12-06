import type { DatabaseSync } from "node:sqlite";
export interface MailConnectionRow {
    readonly revision: number;
    readonly sealed: string | null;
}
/** A disconnected row keeps its revision so stale requests cannot affect a replacement mailbox. */
export declare class BotMailStore {
    private readonly db;
    constructor(db: DatabaseSync);
    get(accountKey: string): MailConnectionRow;
    write(accountKey: string, expected: MailConnectionRow, next: MailConnectionRow): void;
}
