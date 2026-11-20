// Version 8 keeps console aliases outside phone registration entities and overlay state.
export const PHONE_ALIAS_SCHEMA = 'ALTER TABLE platform_control_phones ADD COLUMN display_alias TEXT;';

// Version 6 keeps the console alias outside the Bridge registration entity.
export const HOST_ALIAS_SCHEMA = 'ALTER TABLE platform_control_hosts ADD COLUMN display_alias TEXT;';

// Version 5 keeps concrete resource registrations independent of instance membership.
export const RESOURCE_SCHEMA = `
CREATE TABLE platform_resource_empty_reports (
  host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id), reported_at INTEGER NOT NULL
) STRICT;
CREATE TABLE platform_resource_registrations (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id), resource_id TEXT NOT NULL,
  display_name TEXT NOT NULL, resource_type TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('online','offline','removed')),
  report_revision INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, reported_at INTEGER NOT NULL,
  PRIMARY KEY(host_id,resource_id)
) STRICT;
CREATE TABLE platform_resource_grants (
  host_id TEXT NOT NULL, resource_id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES platform_users(account_id),
  desired INTEGER NOT NULL, applied INTEGER NOT NULL, pending_id TEXT,
  PRIMARY KEY(host_id,resource_id,account_id),
  FOREIGN KEY(host_id,resource_id) REFERENCES platform_resource_registrations(host_id,resource_id)
) STRICT;
CREATE INDEX platform_resource_accounts ON platform_resource_grants(account_id,host_id,resource_id);
CREATE TABLE platform_resource_operations (
  operation_id TEXT PRIMARY KEY, host_id TEXT NOT NULL, resource_id TEXT NOT NULL, account_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES platform_users(account_id), intent TEXT NOT NULL, requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','applied','failed','unknown','removed')), delivered INTEGER NOT NULL DEFAULT 0,
  ack TEXT, ack_at INTEGER,
  FOREIGN KEY(host_id,resource_id,account_id) REFERENCES platform_resource_grants(host_id,resource_id,account_id)
) STRICT;
CREATE INDEX platform_resource_delivery ON platform_resource_operations(host_id,state,requested_at);
`;

// Version 2 adds the immutable first-use reservation and host proof metadata.
export const FIXED_DOMAIN_SCHEMA = `
CREATE TABLE platform_fixed_hosts (
  host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id),
  domain_id TEXT NOT NULL, endpoint TEXT
) STRICT;
CREATE TABLE platform_fixed_claims (
  domain_id TEXT PRIMARY KEY, host_id TEXT NOT NULL UNIQUE REFERENCES platform_control_hosts(host_id),
  owner_id TEXT NOT NULL REFERENCES platform_users(account_id), operation_id TEXT NOT NULL UNIQUE,
  administrator TEXT NOT NULL REFERENCES platform_users(account_id), authorized_at INTEGER NOT NULL
) STRICT;
`;

export const CONTROL_SCHEMA = `
CREATE TABLE platform_control_hosts (
  host_id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  delivered_cursor INTEGER NOT NULL DEFAULT 0,
  consumed_cursor INTEGER NOT NULL DEFAULT 0,
  next_cursor INTEGER NOT NULL DEFAULT 0,
  CHECK (0 <= consumed_cursor AND consumed_cursor <= delivered_cursor AND delivered_cursor <= next_cursor)
) STRICT;
CREATE TABLE platform_control_phones (
  registration_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES platform_users(account_id),
  device_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('enabled','disabled','revoked')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  entity TEXT NOT NULL,
  UNIQUE(registration_id, account_id, device_id)
) STRICT;
CREATE UNIQUE INDEX platform_control_live_phone ON platform_control_phones(account_id, device_id) WHERE status <> 'revoked';
CREATE TABLE platform_control_members (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
  account_id TEXT NOT NULL REFERENCES platform_users(account_id),
  entity TEXT NOT NULL,
  PRIMARY KEY(host_id, account_id)
) STRICT;
CREATE INDEX platform_control_member_hosts ON platform_control_members(account_id, host_id);
CREATE TABLE platform_control_grants (
  host_id TEXT NOT NULL,
  registration_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  PRIMARY KEY(host_id, registration_id),
  FOREIGN KEY(host_id, account_id) REFERENCES platform_control_members(host_id, account_id),
  FOREIGN KEY(registration_id, account_id, device_id) REFERENCES platform_control_phones(registration_id, account_id, device_id)
) STRICT;
CREATE INDEX platform_control_grant_hosts ON platform_control_grants(registration_id, host_id);
CREATE TABLE platform_control_operations (
  operation_id TEXT PRIMARY KEY,
  host_id TEXT REFERENCES platform_control_hosts(host_id),
  body TEXT NOT NULL
) STRICT;
CREATE TABLE platform_control_policies (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(host_id, revision)
) STRICT;
CREATE TABLE platform_control_outbox (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
  cursor INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  restrictive INTEGER NOT NULL,
  projection TEXT,
  body TEXT NOT NULL,
  ack TEXT,
  PRIMARY KEY(host_id, cursor),
  UNIQUE(host_id, operation_id)
) STRICT;
CREATE TABLE platform_control_lease_max (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
  login_session_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES platform_users(account_id),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(host_id, login_session_id)
) STRICT;
CREATE INDEX platform_control_lease_login ON platform_control_lease_max(login_session_id, host_id);
CREATE TABLE platform_control_revocations (
  host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
  login_session_id TEXT NOT NULL,
  retain_until INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(host_id, login_session_id)
) STRICT;
CREATE INDEX platform_control_revocation_expiry ON platform_control_revocations(host_id, retain_until);
`;

// Version 4 records console attribution and observation times outside signed bodies.
export const CONTROL_DELIVERY_SCHEMA = `
ALTER TABLE platform_control_operations ADD COLUMN delivery_tracking INTEGER NOT NULL DEFAULT 0 CHECK (delivery_tracking IN (0, 1));
ALTER TABLE platform_control_outbox ADD COLUMN parent_operation_id TEXT REFERENCES platform_control_operations(operation_id);
ALTER TABLE platform_control_outbox ADD COLUMN queued_at INTEGER;
ALTER TABLE platform_control_outbox ADD COLUMN ack_at INTEGER;
CREATE INDEX platform_control_parent_deliveries ON platform_control_outbox(parent_operation_id, host_id, cursor)
  WHERE parent_operation_id IS NOT NULL;
`;
