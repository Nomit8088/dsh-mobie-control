import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
export function immutableSqlitePath(path) {
    const url = pathToFileURL(path);
    url.searchParams.set('immutable', '1');
    return url;
}
/** Read schema without SQLite creating or updating WAL shared-memory files. */
export function inspectSqlite(path, unsupported, inspect) {
    const wal = `${path}-wal`;
    const checkWal = () => {
        if (existsSync(wal) && statSync(wal).size > 0) {
            // Immutable reads do not replay WAL. Refuse an ambiguous schema until an approved
            // SQLite version closes or checkpoints the WAL. Never checkpoint during inspection.
            throw new Error(`${unsupported}: uncheckpointed WAL`);
        }
    };
    checkWal();
    const db = new DatabaseSync(immutableSqlitePath(path), { readOnly: true, timeout: 5000 });
    try {
        const value = inspect(db);
        checkWal();
        return value;
    }
    finally {
        db.close();
    }
}
