export const PUSH_SCHEMA = `
  CREATE INDEX platform_login_devices_push_device ON platform_login_devices(device_id,key_fingerprint);
  CREATE TABLE platform_push_hosts (
    host_id TEXT PRIMARY KEY REFERENCES platform_control_hosts(host_id),
    policy_revision INTEGER NOT NULL, observed_until INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX platform_push_host_retention ON platform_push_hosts(observed_until);
  CREATE TABLE platform_push_channels (
    registration_id TEXT PRIMARY KEY REFERENCES platform_control_phones(registration_id),
    login_id TEXT NOT NULL REFERENCES platform_login_sessions(login_session_id),
    account_id TEXT NOT NULL, device_id TEXT NOT NULL, key_fingerprint TEXT NOT NULL,
    registration_epoch INTEGER NOT NULL, generation INTEGER NOT NULL, provider TEXT NOT NULL,
    token TEXT, bound_at INTEGER NOT NULL, invalid_token_digest TEXT
  ) STRICT;
  CREATE UNIQUE INDEX platform_push_channel_token ON platform_push_channels(provider,token) WHERE token IS NOT NULL;
  CREATE INDEX platform_push_channel_login ON platform_push_channels(login_id);
  CREATE TABLE platform_push_preferences (
    registration_id TEXT NOT NULL REFERENCES platform_push_channels(registration_id) ON DELETE CASCADE,
    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
    revision INTEGER NOT NULL, kinds TEXT NOT NULL,
    PRIMARY KEY(registration_id,host_id)
  ) STRICT;
  CREATE TABLE platform_push_subscriptions (
    subscription_id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL, host_id TEXT NOT NULL, kind TEXT NOT NULL, enabled_at INTEGER NOT NULL,
    UNIQUE(registration_id,host_id,kind),
    FOREIGN KEY(registration_id,host_id) REFERENCES platform_push_preferences(registration_id,host_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_push_subscription_candidates ON platform_push_subscriptions(host_id,kind,registration_id);
  CREATE TABLE platform_push_events (
    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id), event_id TEXT NOT NULL,
    kind TEXT, session_id TEXT, pending_id TEXT, target_digest TEXT,
    expires_at INTEGER NOT NULL, retain_until INTEGER NOT NULL, revoked INTEGER NOT NULL,
    revision INTEGER, policy_revision INTEGER, acl_revision INTEGER, authorized_until INTEGER, authorization_digest TEXT,
    PRIMARY KEY(host_id,event_id)
  ) STRICT;
  CREATE INDEX platform_push_event_retention ON platform_push_events(retain_until);
  CREATE TABLE platform_push_acl (
    host_id TEXT NOT NULL, session_id TEXT NOT NULL, revision INTEGER NOT NULL, retain_until INTEGER NOT NULL,
    PRIMARY KEY(host_id,session_id)
  ) STRICT;
  CREATE INDEX platform_push_acl_retention ON platform_push_acl(retain_until);
  CREATE TABLE platform_push_deliveries (
    delivery_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL, event_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL, registration_id TEXT NOT NULL, login_id TEXT NOT NULL, generation INTEGER NOT NULL, epochs TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','sending','accepted','invalidated')),
    next_at INTEGER NOT NULL, claim_until INTEGER, attempt_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER, accepted_at INTEGER,
    UNIQUE(host_id,event_id,registration_id,login_id),
    FOREIGN KEY(host_id,event_id) REFERENCES platform_push_events(host_id,event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_push_due ON platform_push_deliveries(state,next_at);
  CREATE INDEX platform_push_claims ON platform_push_deliveries(state,claim_until);
  CREATE INDEX platform_push_delivery_channel ON platform_push_deliveries(registration_id,login_id,generation);
  CREATE INDEX platform_push_delivery_subscription ON platform_push_deliveries(subscription_id);
  CREATE TABLE platform_push_requests (
    actor TEXT NOT NULL, scope TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, response TEXT NOT NULL,
    retain_until INTEGER NOT NULL,
    PRIMARY KEY(actor,scope,request_id)
  ) STRICT;
  CREATE INDEX platform_push_request_retention ON platform_push_requests(retain_until);
`;

export const WEBHOOK_SCHEMA = `
  CREATE TABLE platform_push_webhooks (
    webhook_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('feishu','wecom','dingtalk','bark','gotify','generic')),
    url TEXT NOT NULL,
    url_mask TEXT NOT NULL,
    secret TEXT,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    host_ids TEXT NOT NULL,
    kinds TEXT NOT NULL,
    when_offline_only INTEGER NOT NULL CHECK(when_offline_only IN (0,1)),
    cooldown_seconds INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    enabled_at INTEGER NOT NULL,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    circuit_open_until INTEGER,
    last_delivered_at INTEGER,
    last_failed_at INTEGER,
    last_error_code TEXT,
    include_bots INTEGER CHECK(include_bots IS NULL OR include_bots IN (0,1)),
    bot_kinds TEXT,
    include_groups INTEGER CHECK(include_groups IS NULL OR include_groups IN (0,1)),
    group_kinds TEXT
  ) STRICT;
  CREATE INDEX platform_push_webhooks_account ON platform_push_webhooks(account_id);
  CREATE INDEX platform_push_webhooks_enabled ON platform_push_webhooks(enabled,account_id);
  CREATE TABLE platform_webhook_deliveries (
    delivery_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    webhook_id TEXT NOT NULL REFERENCES platform_push_webhooks(webhook_id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    account_epoch INTEGER NOT NULL,
    host_epoch INTEGER NOT NULL,
    membership_epoch INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','sending','accepted','failed','invalidated')),
    next_at INTEGER NOT NULL,
    claim_until INTEGER,
    attempt_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    dispatched_at INTEGER,
    accepted_at INTEGER,
    error_code TEXT,
    UNIQUE(host_id,event_id,webhook_id),
    FOREIGN KEY(host_id,event_id) REFERENCES platform_push_events(host_id,event_id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX platform_webhook_due ON platform_webhook_deliveries(state,next_at);
  CREATE INDEX platform_webhook_claims ON platform_webhook_deliveries(state,claim_until);
  CREATE INDEX platform_webhook_by_hook ON platform_webhook_deliveries(webhook_id);
`;

/** Additive columns on platform_push_webhooks for Bot & group filtering (CET-20 Stage 4). */
export const WEBHOOK_BOT_GROUP_COLUMNS = [
  ['include_bots', 'INTEGER CHECK(include_bots IS NULL OR include_bots IN (0,1))'],
  ['bot_kinds', 'TEXT'],
  ['include_groups', 'INTEGER CHECK(include_groups IS NULL OR include_groups IN (0,1))'],
  ['group_kinds', 'TEXT'],
] as const;

/** Additive per-account lightweight event stream ledger (CET-20 D5/D6, zero content). */
export const APP_EVENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_app_event_seq (
    account_id TEXT PRIMARY KEY,
    last_seq INTEGER NOT NULL CHECK(last_seq >= 0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_app_events (
    account_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    domain TEXT NOT NULL CHECK(domain IN ('dsh','bot','bot-group')),
    kind TEXT NOT NULL,
    urgent INTEGER NOT NULL CHECK(urgent IN (0,1)),
    target_json TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
    revoked_at INTEGER,
    retain_until INTEGER NOT NULL,
    PRIMARY KEY(account_id, seq),
    UNIQUE(account_id, event_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_app_events_retain ON platform_app_events(account_id, retain_until);
  CREATE INDEX IF NOT EXISTS platform_app_events_event_id ON platform_app_events(event_id, domain);
`;
