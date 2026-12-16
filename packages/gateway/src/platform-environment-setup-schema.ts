import { SETUP_TERMINAL_STATES } from '@dsh-mobile/protocol';

/**
 * P8 setup runs. Additive and idempotent: created on every open of a v24+ database, without a version barrier yet.
 * An older program ignores the table. A run left behind by a downgrade expires with its preview or approval.
 */
/** Columns added after the table first existed in development databases. */
export const ENVIRONMENT_SETUP_COLUMNS = [['resume', 'INTEGER NOT NULL DEFAULT 0'], ['evidence', 'TEXT']] as const;
export const ENVIRONMENT_SETUP_TABLES = ['platform_environment_setup_runs'] as const;
const terminal = SETUP_TERMINAL_STATES.map(s => `'${s}'`).join(',');
export const ENVIRONMENT_SETUP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_environment_setup_runs (
    account_id TEXT NOT NULL, id TEXT PRIMARY KEY, host_id TEXT NOT NULL, instance_id TEXT NOT NULL, state TEXT NOT NULL,
    body TEXT NOT NULL, delivery_seq INTEGER NOT NULL DEFAULT 0, delivery TEXT, preview TEXT, preview_digest TEXT, previewed_at INTEGER,
    preview_generation TEXT, approval TEXT, journal TEXT, journal_seq INTEGER NOT NULL DEFAULT 0, resume INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, evidence TEXT);
  -- Existing partial indexes predate the abandoned terminal state. Rebuild inside the open transaction.
  DROP INDEX IF EXISTS environment_setup_active;
  CREATE UNIQUE INDEX environment_setup_active ON platform_environment_setup_runs(instance_id) WHERE state NOT IN (${terminal});
  CREATE INDEX IF NOT EXISTS environment_setup_host ON platform_environment_setup_runs(account_id,host_id);
`;
