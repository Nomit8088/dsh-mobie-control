export const PLATFORM_OBSERVATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_version_observations (
  target_id TEXT PRIMARY KEY,
  auth_epoch INTEGER NOT NULL CHECK (auth_epoch > 0),
  registered_at INTEGER,
  observed_at INTEGER,
  report TEXT,
  CHECK ((observed_at IS NULL) = (report IS NULL))
) STRICT;
`;

export const PLATFORM_VERSION_SCHEMA = `
CREATE TABLE platform_host_versions (
  host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id),
  bridge_version TEXT, dsh_version TEXT, last_reported_at INTEGER,
  last_seen_at INTEGER NOT NULL CHECK (last_seen_at >= 0),
  CHECK (last_reported_at IS NULL OR (last_reported_at >= 0 AND last_reported_at <= last_seen_at))
) STRICT;
CREATE TABLE platform_app_versions (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES platform_users(account_id),
  device_id TEXT NOT NULL, key_fingerprint TEXT NOT NULL,
  registration_id TEXT UNIQUE,
  version_name TEXT NOT NULL, version_code INTEGER NOT NULL CHECK (version_code > 0),
  last_reported_at INTEGER NOT NULL CHECK (last_reported_at >= 0),
  FOREIGN KEY (registration_id, account_id, device_id)
    REFERENCES platform_control_phones(registration_id, account_id, device_id)
) STRICT;
CREATE UNIQUE INDEX platform_app_versions_unregistered
  ON platform_app_versions(account_id, device_id, key_fingerprint) WHERE registration_id IS NULL;
`;
