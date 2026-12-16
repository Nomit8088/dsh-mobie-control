/**
 * P7 space policy (design 09). Additive and idempotent: created on every open of a v24+ database, without a
 * version barrier yet; the final schema number is assigned at integration. An older program ignores the tables.
 *
 * Gateway keeps ownership, logical links, limits and state only. It never stores note titles, bodies, indexes,
 * tokens or repository locations: a knowledge library is an opaque ID resolved on the node.
 *
 * `projected_*` columns record what the last signed node policy carried, so a change of the effective
 * projection (account disabled, permission withdrawn, Bot removed, DSH host gone) also bumps the revisions.
 * Revoked resources stay as tombstones so a re-grant gets a strictly larger revision.
 */
export const BOT_SPACE_TABLES = ['platform_bot_space_accounts', 'platform_bot_spaces', 'platform_bot_space_resources'] as const;
export const BOT_SPACE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_bot_space_accounts (
    node_id TEXT NOT NULL, account_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    projected_revision INTEGER NOT NULL DEFAULT 0 CHECK (projected_revision >= 0),
    projected_digest TEXT, updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, account_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_bot_spaces (
    node_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL, account_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('personal','technical','business')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), egress INTEGER NOT NULL CHECK (egress IN (0,1)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    projected_revision INTEGER NOT NULL DEFAULT 0 CHECK (projected_revision >= 0),
    projected_digest TEXT, actor_id TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, bot_id, space_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_bot_spaces_account ON platform_bot_spaces(node_id, account_id);
  CREATE TABLE IF NOT EXISTS platform_bot_space_resources (
    node_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('knowledge-library','dsh-host','connector')),
    resource_id TEXT NOT NULL, provider TEXT CHECK (provider IS NULL OR provider IN ('notion','obsidian')),
    actions_json TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
    status TEXT NOT NULL CHECK (status IN ('granted','revoked')),
    projected INTEGER NOT NULL DEFAULT 0 CHECK (projected IN (0,1)), updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, bot_id, space_id, resource_type, resource_id),
    FOREIGN KEY (node_id, bot_id, space_id) REFERENCES platform_bot_spaces(node_id, bot_id, space_id)
  ) STRICT;
`;
