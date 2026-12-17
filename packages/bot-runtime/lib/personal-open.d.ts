import type { DatabaseSync } from 'node:sqlite';
/** One original user turn can open or join at most one personal conversation.
 * Keep the reservation even if the reply is lost. Never retry a host write. */
export declare class PersonalOpen {
    private readonly db;
    constructor(db: DatabaseSync);
    reserve(account: string, bot: string, turn: string, destination: string): void;
    bind(account: string, bot: string, turn: string, destination: string, session: string): void;
    purge(bot: string | null, account: string): void;
}
