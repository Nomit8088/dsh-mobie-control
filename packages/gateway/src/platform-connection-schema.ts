export const CONNECTION_TABLES = ['platform_connections', 'platform_connection_grants', 'platform_connection_attempts'] as const;

export const CONNECTION_SCHEMA = `
  CREATE TABLE platform_connections (
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    connection_id TEXT NOT NULL,
    connector_id TEXT NOT NULL CHECK (connector_id = 'github'),
    external_id TEXT NOT NULL,
    label TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    credential TEXT NOT NULL,
    access_expires_at INTEGER NOT NULL,
    refresh_expires_at INTEGER NOT NULL,
    reauthorize INTEGER NOT NULL DEFAULT 0 CHECK (reauthorize IN (0, 1)),
    refresh_claim TEXT,
    refresh_claim_until INTEGER,
    PRIMARY KEY (account_id, connection_id),
    UNIQUE (account_id, connector_id)
  ) STRICT;
  CREATE TABLE platform_connection_grants (
    account_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    bot_grant_epoch INTEGER NOT NULL CHECK (bot_grant_epoch > 0),
    resource_ids TEXT NOT NULL,
    PRIMARY KEY (account_id, connection_id, node_id, bot_id),
    FOREIGN KEY (account_id, connection_id) REFERENCES platform_connections(account_id, connection_id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE platform_connection_attempts (
    attempt_id TEXT PRIMARY KEY NOT NULL,
    state_digest TEXT NOT NULL UNIQUE,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    account_epoch INTEGER NOT NULL,
    login_id TEXT NOT NULL REFERENCES platform_login_sessions(login_session_id),
    device_id TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    registration_id TEXT NOT NULL,
    registration_epoch INTEGER NOT NULL,
    expected_connection_id TEXT,
    expected_revision INTEGER,
    verifier TEXT,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'exchanging', 'connected', 'failed')),
    result_connection_id TEXT
  ) STRICT;
  CREATE INDEX platform_connection_attempts_expiry ON platform_connection_attempts(expires_at);
  CREATE INDEX platform_connection_attempts_account ON platform_connection_attempts(account_id);
`;
