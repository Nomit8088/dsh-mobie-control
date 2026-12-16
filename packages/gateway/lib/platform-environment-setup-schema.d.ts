/**
 * P8 setup runs. Additive and idempotent: created on every open of a v24+ database, without a version barrier yet.
 * An older program ignores the table. A run left behind by a downgrade expires with its preview or approval.
 */
/** Columns added after the table first existed in development databases. */
export declare const ENVIRONMENT_SETUP_COLUMNS: readonly [readonly ["resume", "INTEGER NOT NULL DEFAULT 0"], readonly ["evidence", "TEXT"]];
export declare const ENVIRONMENT_SETUP_TABLES: readonly ["platform_environment_setup_runs"];
export declare const ENVIRONMENT_SETUP_SCHEMA: string;
