import { DatabaseSync } from 'node:sqlite';
export declare function immutableSqlitePath(path: string): URL;
/** Read schema without SQLite creating or updating WAL shared-memory files. */
export declare function inspectSqlite<T>(path: string, unsupported: string, inspect: (db: DatabaseSync) => T): T;
