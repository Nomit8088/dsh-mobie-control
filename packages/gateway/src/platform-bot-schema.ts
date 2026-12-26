// Schema v16: standalone Bot control plane with account-level Bot policies,
// node model/capability catalog reports, UTC daily usage display, and
// 100% user-created Bots (zero official/template Bots).
// Zero foreign keys reference platform_control_hosts.

export const BOT_TABLES = [
  'platform_bot_signed_delivery',
  'platform_bot_challenges',
  'platform_bot_nodes',
  'platform_bot_registrations',
  'platform_bot_grants',
  'platform_bot_node_policies',
  'platform_bot_node_operations',
  'platform_bot_node_outbox',
  'platform_bot_lease_max',
  'platform_bot_revocations',
  'platform_bot_push_preferences',
  'platform_bot_push_subscriptions',
  'platform_bot_push_events',
  'platform_bot_push_deliveries',
  'platform_bot_webhook_deliveries',
] as const;

// A null endpoint disables v2 without ever restoring unrestricted v1 issuance.
export const BOT_TASK_VERSION = 25;
export const BOT_TASK_SCHEMA = `
  CREATE TABLE platform_bot_task_hosts (
    host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id),
    endpoint TEXT, capabilities TEXT,
    CHECK ((endpoint IS NULL) = (capabilities IS NULL))
  ) STRICT;
  PRAGMA user_version=${BOT_TASK_VERSION};
`;

export const BOT_DSH_SCHEMA = `
  CREATE TABLE platform_bot_dsh_endpoints (
    host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id),
    endpoint TEXT NOT NULL,
    tls_spki_sha256_b64 TEXT NOT NULL
  ) STRICT;
  CREATE TABLE platform_bot_host_grants (
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
    status TEXT NOT NULL CHECK (status IN ('enabled', 'revoked')),
    grant_epoch INTEGER NOT NULL CHECK (grant_epoch > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    account_epoch INTEGER NOT NULL,
    host_epoch INTEGER NOT NULL,
    membership_epoch INTEGER NOT NULL,
    node_epoch INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, node_id, host_id)
  ) STRICT;
  CREATE INDEX platform_bot_host_grants_host ON platform_bot_host_grants(host_id, status);
  CREATE INDEX platform_bot_host_grants_node ON platform_bot_host_grants(node_id, status);
`;
export const BOT_DSH_TABLES = ['platform_bot_dsh_endpoints', 'platform_bot_host_grants'] as const;

export const BOT_SHARED_GROUP_TABLES = [
  'platform_bot_groups',
  'platform_bot_group_members',
  'platform_bot_group_bots',
  'platform_bot_group_invites',
  'platform_bot_group_policy_renewals',
] as const;

export const BOT_SHARED_GROUP_SCHEMA = `
  CREATE TABLE platform_bot_groups (
    group_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    owner_account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    title TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active','dissolved')),
    group_epoch INTEGER NOT NULL CHECK (group_epoch > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    membership_revision INTEGER NOT NULL CHECK (membership_revision > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX platform_bot_groups_node ON platform_bot_groups(node_id, status, group_id);

  CREATE TABLE platform_bot_group_members (
    group_id TEXT NOT NULL REFERENCES platform_bot_groups(group_id),
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    role TEXT NOT NULL CHECK (role IN ('owner','member')),
    status TEXT NOT NULL CHECK (status IN ('active','left','removed')),
    member_epoch INTEGER NOT NULL CHECK (member_epoch > 0),
    removed_revision INTEGER CHECK (removed_revision > 0),
    joined_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, account_id)
  ) STRICT;
  CREATE INDEX platform_bot_group_members_account ON platform_bot_group_members(account_id, status, group_id);

  CREATE TABLE platform_bot_group_bots (
    group_id TEXT NOT NULL REFERENCES platform_bot_groups(group_id),
    bot_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
    status TEXT NOT NULL CHECK (status IN ('active','removed')),
    PRIMARY KEY (group_id, bot_id)
  ) STRICT;
  CREATE INDEX platform_bot_group_bots_bot ON platform_bot_group_bots(bot_id, status, group_id);

  CREATE TABLE platform_bot_group_invites (
    invite_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES platform_bot_groups(group_id),
    token_hash TEXT NOT NULL UNIQUE,
    created_by_account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    max_uses INTEGER NOT NULL CHECK (max_uses > 0),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active','revoked','expired')),
    issued_revision INTEGER NOT NULL CHECK (issued_revision > 0),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX platform_bot_group_invites_group ON platform_bot_group_invites(group_id, invite_id);

  CREATE TABLE platform_bot_group_policy_renewals (
    node_id TEXT NOT NULL,
    cursor INTEGER NOT NULL,
    PRIMARY KEY (node_id, cursor),
    FOREIGN KEY (node_id, cursor) REFERENCES platform_bot_node_outbox(node_id, cursor) ON DELETE CASCADE
  ) STRICT;
`;

export const BOT_MANAGEMENT_TABLES = [
  'platform_bot_node_catalogs',
  'platform_bot_account_policies',
  'platform_bot_account_usage',
  'platform_bot_personal_items',
  'platform_bot_personal_operations',
] as const;

/** Kept as alias for historical v13 migration check compatibility. */
export const PERSONAL_BOT_TABLES = [
  'platform_bot_personal_items',
  'platform_bot_personal_operations',
] as const;

export const CHALLENGE_REGISTRATION_COLUMN_MIGRATION = `
  ALTER TABLE platform_challenges ADD COLUMN registration_id TEXT;
`;

export const BOT_MANAGEMENT_SCHEMA = `
  CREATE TABLE platform_bot_node_catalogs (
    node_id TEXT PRIMARY KEY REFERENCES platform_bot_nodes(node_id),
    capabilities_json TEXT NOT NULL,
    models_json TEXT NOT NULL,
    report_revision INTEGER NOT NULL CHECK (report_revision > 0),
    reported_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE platform_bot_account_policies (
    account_id TEXT PRIMARY KEY REFERENCES platform_users(account_id),
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled')),
    can_create INTEGER NOT NULL CHECK (can_create IN (0, 1)),
    bot_limit INTEGER NOT NULL CHECK (bot_limit > 0),
    permissions_json TEXT NOT NULL,
    allowed_models_json TEXT NOT NULL,
    default_model TEXT,
    quotas_json TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX platform_bot_account_policies_node ON platform_bot_account_policies(node_id);

  CREATE TABLE platform_bot_account_usage (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    day_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    turns_count INTEGER NOT NULL CHECK (turns_count >= 0),
    tokens_used INTEGER NOT NULL CHECK (tokens_used >= 0),
    search_calls INTEGER NOT NULL CHECK (search_calls >= 0),
    browser_pages INTEGER NOT NULL CHECK (browser_pages >= 0),
    active_schedules INTEGER NOT NULL CHECK (active_schedules >= 0),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, day_key, account_id)
  ) STRICT;
  CREATE INDEX platform_bot_account_usage_day ON platform_bot_account_usage(day_key, account_id);

  CREATE TABLE platform_bot_personal_items (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    bot_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    display_name TEXT NOT NULL,
    avatar TEXT NOT NULL,
    current_operation_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('preparing','ready','failed','disabled','deleting','deleted')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    policy_revision INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, bot_id)
  ) STRICT;
  CREATE INDEX platform_bot_personal_items_owner ON platform_bot_personal_items(owner_account_id, created_at DESC);

  CREATE TABLE platform_bot_personal_operations (
    operation_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    actor_id TEXT NOT NULL REFERENCES platform_users(account_id),
    revision INTEGER NOT NULL CHECK (revision > 0),
    type TEXT NOT NULL CHECK (type IN ('create','update','delete','disable','enable')),
    status TEXT NOT NULL CHECK (status IN ('queued','awaiting_policy','applied','failed')),
    payload_hash TEXT NOT NULL,
    ack_hash TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (node_id, bot_id) REFERENCES platform_bot_personal_items(node_id, bot_id)
  ) STRICT;
  CREATE INDEX platform_bot_personal_operations_pending ON platform_bot_personal_operations(node_id, status, created_at);
`;

export const BOT_V16_MIGRATION = `
  DROP TABLE IF EXISTS platform_bot_personal_operations;
  DROP TABLE IF EXISTS platform_bot_personal_items;
  DROP TABLE IF EXISTS platform_bot_personal_accounts;
  DROP TABLE IF EXISTS platform_bot_personal_nodes;
  DROP TABLE IF EXISTS platform_bot_node_catalogs;
  DROP TABLE IF EXISTS platform_bot_account_policies;
  DROP TABLE IF EXISTS platform_bot_account_usage;
  DELETE FROM platform_bot_push_subscriptions;
  DELETE FROM platform_bot_push_preferences;
  DELETE FROM platform_bot_grants;
  DELETE FROM platform_bot_registrations;
  DELETE FROM platform_bot_node_policies;
  DELETE FROM platform_bot_node_outbox;
  DELETE FROM platform_bot_signed_delivery;
  UPDATE platform_bot_nodes SET desired_revision=0, applied_revision=0, policy_issued_at=NULL, policy_expires_at=NULL, delivered_cursor=0, consumed_cursor=0, next_cursor=0;
` + BOT_MANAGEMENT_SCHEMA;

export const PERSONAL_BOT_SCHEMA = CHALLENGE_REGISTRATION_COLUMN_MIGRATION + BOT_MANAGEMENT_SCHEMA;

export const BOT_SCHEMA = `
  CREATE TABLE platform_bot_signed_delivery (
    purpose TEXT NOT NULL,
    object_id TEXT NOT NULL,
    envelope TEXT NOT NULL,
    PRIMARY KEY (purpose, object_id)
  ) STRICT;

  CREATE TABLE platform_bot_challenges (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    retain_until INTEGER NOT NULL,
    consumed_at INTEGER
  ) STRICT;
  CREATE INDEX platform_bot_challenge_retention ON platform_bot_challenges(retain_until);

  CREATE TABLE platform_bot_nodes (
    node_id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    transport TEXT NOT NULL CHECK (transport IN ('public-wss', 'tailnet-wss')),
    endpoint TEXT NOT NULL,
    tls_spki_sha256_b64 TEXT,
    display_name TEXT NOT NULL,
    display_alias TEXT,
    approval TEXT NOT NULL CHECK (approval IN ('pending', 'approved', 'rejected')),
    status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'revoked')),
    node_epoch INTEGER NOT NULL CHECK (node_epoch > 0),
    desired_revision INTEGER NOT NULL DEFAULT 0 CHECK (desired_revision >= 0),
    applied_revision INTEGER NOT NULL DEFAULT 0 CHECK (applied_revision >= 0),
    policy_issued_at INTEGER,
    policy_expires_at INTEGER,
    delivered_cursor INTEGER NOT NULL DEFAULT 0,
    consumed_cursor INTEGER NOT NULL DEFAULT 0,
    next_cursor INTEGER NOT NULL DEFAULT 0,
    last_contact_at INTEGER,
    runtime_version TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (0 <= consumed_cursor AND consumed_cursor <= delivered_cursor AND delivered_cursor <= next_cursor)
  ) STRICT;

  CREATE TABLE platform_bot_registrations (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    bot_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT NOT NULL,
    avatar TEXT,
    capabilities_json TEXT NOT NULL,
    allowed_models_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled')),
    definition_revision INTEGER NOT NULL CHECK (definition_revision > 0),
    report_revision INTEGER NOT NULL CHECK (report_revision > 0),
    reported_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, bot_id)
  ) STRICT;

  CREATE TABLE platform_bot_grants (
    node_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    role TEXT NOT NULL CHECK (role IN ('manager', 'user')),
    status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'revoked')),
    grant_epoch INTEGER NOT NULL CHECK (grant_epoch > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    actor_id TEXT NOT NULL REFERENCES platform_users(account_id),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, bot_id, account_id),
    FOREIGN KEY (node_id, bot_id) REFERENCES platform_bot_registrations(node_id, bot_id)
  ) STRICT;
  CREATE INDEX platform_bot_grants_account ON platform_bot_grants(account_id, node_id, bot_id);

  CREATE TABLE platform_bot_node_policies (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    revision INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (node_id, revision)
  ) STRICT;

  CREATE TABLE platform_bot_node_operations (
    operation_id TEXT PRIMARY KEY,
    node_id TEXT REFERENCES platform_bot_nodes(node_id),
    type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    requested_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX platform_bot_node_operations_node ON platform_bot_node_operations(node_id, requested_at DESC);

  CREATE TABLE platform_bot_node_outbox (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    cursor INTEGER NOT NULL,
    operation_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    restrictive INTEGER NOT NULL CHECK (restrictive IN (0, 1)),
    body TEXT NOT NULL,
    ack TEXT,
    parent_operation_id TEXT,
    queued_at INTEGER NOT NULL,
    ack_at INTEGER,
    PRIMARY KEY (node_id, cursor),
    UNIQUE (node_id, operation_id)
  ) STRICT;
  CREATE INDEX platform_bot_outbox_parent ON platform_bot_node_outbox(parent_operation_id, node_id, cursor)
    WHERE parent_operation_id IS NOT NULL;

  CREATE TABLE platform_bot_lease_max (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    login_session_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (node_id, login_session_id)
  ) STRICT;
  CREATE INDEX platform_bot_lease_login ON platform_bot_lease_max(login_session_id, node_id);

  CREATE TABLE platform_bot_revocations (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    login_session_id TEXT NOT NULL,
    retain_until INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (node_id, login_session_id)
  ) STRICT;
  CREATE INDEX platform_bot_revocation_expiry ON platform_bot_revocations(node_id, retain_until);

  CREATE TABLE platform_bot_push_preferences (
    registration_id TEXT NOT NULL REFERENCES platform_push_channels(registration_id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    kinds TEXT NOT NULL,
    PRIMARY KEY (registration_id, node_id, bot_id),
    FOREIGN KEY (node_id, bot_id) REFERENCES platform_bot_registrations(node_id, bot_id)
  ) STRICT;

  CREATE TABLE platform_bot_push_subscriptions (
    subscription_id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    enabled_at INTEGER NOT NULL,
    UNIQUE (registration_id, node_id, bot_id, kind),
    FOREIGN KEY (registration_id, node_id, bot_id)
      REFERENCES platform_bot_push_preferences(registration_id, node_id, bot_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_bot_push_sub_candidates
    ON platform_bot_push_subscriptions(node_id, bot_id, kind, registration_id);

  CREATE TABLE platform_bot_push_events (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    event_id TEXT NOT NULL,
    bot_id TEXT,
    account_id TEXT,
    thread_id TEXT,
    kind TEXT,
    confirm_id TEXT,
    target_digest TEXT,
    policy_revision INTEGER,
    occurred_at INTEGER,
    expires_at INTEGER NOT NULL,
    retain_until INTEGER NOT NULL,
    revoked INTEGER NOT NULL CHECK (revoked IN (0, 1)),
    PRIMARY KEY (node_id, event_id)
  ) STRICT;
  CREATE INDEX platform_bot_push_event_retention ON platform_bot_push_events(retain_until);

  CREATE TABLE platform_bot_push_deliveries (
    delivery_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    registration_id TEXT NOT NULL,
    login_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    epochs TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'accepted', 'invalidated')),
    next_at INTEGER NOT NULL,
    claim_until INTEGER,
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER,
    accepted_at INTEGER,
    UNIQUE (node_id, event_id, registration_id, login_id),
    FOREIGN KEY (node_id, event_id) REFERENCES platform_bot_push_events(node_id, event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_bot_push_due ON platform_bot_push_deliveries(state, next_at);
  CREATE INDEX platform_bot_push_claims ON platform_bot_push_deliveries(state, claim_until);
  CREATE INDEX platform_bot_push_delivery_channel
    ON platform_bot_push_deliveries(registration_id, login_id, generation);
  CREATE INDEX platform_bot_push_delivery_subscription ON platform_bot_push_deliveries(subscription_id);

  CREATE TABLE platform_bot_webhook_deliveries (
    delivery_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL REFERENCES platform_push_webhooks(webhook_id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    account_epoch INTEGER NOT NULL,
    node_epoch INTEGER NOT NULL,
    grant_epoch INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'accepted', 'failed', 'invalidated')),
    next_at INTEGER NOT NULL,
    claim_until INTEGER,
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER,
    accepted_at INTEGER,
    error_code TEXT,
    UNIQUE (node_id, event_id, webhook_id),
    FOREIGN KEY (node_id, event_id) REFERENCES platform_bot_push_events(node_id, event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_bot_webhook_due ON platform_bot_webhook_deliveries(state, next_at);
  CREATE INDEX platform_bot_webhook_claims ON platform_bot_webhook_deliveries(state, claim_until);
`;

export const BOT_GROUP_PUSH_TABLES = [
  'platform_bot_group_push_preferences',
  'platform_bot_group_push_subscriptions',
  'platform_bot_group_push_events',
  'platform_bot_group_push_deliveries',
] as const;

/** Additive on v24 and v25 alike; keeps existing databases seamlessly upgradeable. */
export const BOT_GROUP_PUSH_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_bot_group_push_preferences (
    registration_id TEXT NOT NULL REFERENCES platform_push_channels(registration_id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    group_id TEXT NOT NULL,
    shared INTEGER NOT NULL CHECK (shared IN (0, 1)),
    revision INTEGER NOT NULL,
    kinds TEXT NOT NULL,
    PRIMARY KEY (registration_id, node_id, group_id, shared)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS platform_bot_group_push_subscriptions (
    subscription_id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    shared INTEGER NOT NULL CHECK (shared IN (0, 1)),
    kind TEXT NOT NULL,
    enabled_at INTEGER NOT NULL,
    UNIQUE (registration_id, node_id, group_id, shared, kind),
    FOREIGN KEY (registration_id, node_id, group_id, shared)
      REFERENCES platform_bot_group_push_preferences(registration_id, node_id, group_id, shared) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_sub_candidates
    ON platform_bot_group_push_subscriptions(node_id, group_id, shared, kind, registration_id);

  CREATE TABLE IF NOT EXISTS platform_bot_group_push_events (
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    event_id TEXT NOT NULL,
    group_id TEXT,
    group_kind TEXT CHECK (group_kind IN ('personal', 'shared')),
    kind TEXT,
    sender_account_id TEXT,
    mentioned_json TEXT,
    confirm_id TEXT,
    target_digest TEXT,
    policy_revision INTEGER,
    occurred_at INTEGER,
    expires_at INTEGER NOT NULL,
    retain_until INTEGER NOT NULL,
    revoked INTEGER NOT NULL CHECK (revoked IN (0, 1)),
    PRIMARY KEY (node_id, event_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_event_retention
    ON platform_bot_group_push_events(retain_until);

  CREATE TABLE IF NOT EXISTS platform_bot_group_push_deliveries (
    delivery_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    shared INTEGER NOT NULL CHECK (shared IN (0, 1)),
    account_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    registration_id TEXT NOT NULL,
    login_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    epochs TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'accepted', 'invalidated')),
    next_at INTEGER NOT NULL,
    claim_until INTEGER,
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER,
    accepted_at INTEGER,
    UNIQUE (node_id, event_id, registration_id, login_id),
    FOREIGN KEY (node_id, event_id) REFERENCES platform_bot_group_push_events(node_id, event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_due
    ON platform_bot_group_push_deliveries(state, next_at);
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_claims
    ON platform_bot_group_push_deliveries(state, claim_until);
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_delivery_group_account
    ON platform_bot_group_push_deliveries(group_id, account_id, state);
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_delivery_channel
    ON platform_bot_group_push_deliveries(registration_id, login_id, generation);
  CREATE INDEX IF NOT EXISTS platform_bot_group_push_delivery_subscription
    ON platform_bot_group_push_deliveries(subscription_id);
`;

/** Additive webhook delivery ledger for personal and shared Bot groups (CET-20 Stage 4). */
export const BOT_GROUP_WEBHOOK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_bot_group_webhook_deliveries (
    delivery_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    shared INTEGER NOT NULL CHECK (shared IN (0, 1)),
    webhook_id TEXT NOT NULL REFERENCES platform_push_webhooks(webhook_id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    account_epoch INTEGER NOT NULL,
    node_epoch INTEGER NOT NULL,
    member_epoch INTEGER,
    state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'accepted', 'failed', 'invalidated')),
    next_at INTEGER NOT NULL,
    claim_until INTEGER,
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER,
    accepted_at INTEGER,
    error_code TEXT,
    UNIQUE (node_id, event_id, webhook_id),
    FOREIGN KEY (node_id, event_id) REFERENCES platform_bot_group_push_events(node_id, event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_bot_group_webhook_due
    ON platform_bot_group_webhook_deliveries(state, next_at);
  CREATE INDEX IF NOT EXISTS platform_bot_group_webhook_claims
    ON platform_bot_group_webhook_deliveries(state, claim_until);
  CREATE INDEX IF NOT EXISTS platform_bot_group_webhook_group_account
    ON platform_bot_group_webhook_deliveries(group_id, account_id, state);
`;

/** Additive per-(account, node, host) mandatory dispatch-config enforcement ledger (CET-055). */
export const BOT_DSH_CONFIG_POLICY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_bot_dsh_config_policies (
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
    mandatory INTEGER NOT NULL CHECK (mandatory IN (0, 1)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    actor_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, node_id, host_id)
  ) STRICT;
`;

export const BOT_REVIEW_TABLES = [
  'platform_bot_review_settings', 'platform_bot_review_observations',
  'platform_bot_review_keys', 'platform_bot_review_sessions',
] as const;

export const BOT_REVIEW_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_bot_review_settings (
    node_id TEXT PRIMARY KEY REFERENCES platform_bot_nodes(node_id),
    revision INTEGER NOT NULL CHECK (revision > 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    reviewer_key TEXT REFERENCES platform_bot_review_keys(reviewer_key),
    account_ids_json TEXT NOT NULL CHECK (json_type(account_ids_json)='array'),
    updated_at INTEGER NOT NULL,
    CHECK (enabled=0 OR (reviewer_key IS NOT NULL AND json_array_length(account_ids_json)>0))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_bot_review_observations (
    node_id TEXT PRIMARY KEY REFERENCES platform_bot_nodes(node_id),
    node_epoch INTEGER NOT NULL CHECK (node_epoch>0),
    sampled_at INTEGER NOT NULL CHECK (sampled_at>0),
    received_at INTEGER NOT NULL CHECK (received_at>0),
    body_json TEXT NOT NULL CHECK (json_valid(body_json))
  ) STRICT;
  -- Keep key identity even across uninstall, without retaining historical samples.
  CREATE TABLE IF NOT EXISTS platform_bot_review_keys (
    reviewer_key TEXT PRIMARY KEY, node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
    engine TEXT NOT NULL, version TEXT NOT NULL
  ) STRICT;
  -- Registration alone never proves support. A health report never renews control.
  CREATE TABLE IF NOT EXISTS platform_bot_review_sessions (
    node_id TEXT PRIMARY KEY REFERENCES platform_bot_nodes(node_id),
    registered_at INTEGER NOT NULL, minimum_revision INTEGER NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('unconfirmed','supported','sampled')),
    last_control_at INTEGER
  ) STRICT;
`;
