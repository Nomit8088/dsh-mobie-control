// Reconstruct historical databases from the initialized current schema.
export function removeBotGroupsSchema(db) {
  db.exec(`DROP TABLE IF EXISTS platform_bot_group_invites; DROP TABLE IF EXISTS platform_bot_group_bots;
    DROP TABLE IF EXISTS platform_bot_group_members; DROP TABLE IF EXISTS platform_bot_groups;
    DROP TABLE IF EXISTS platform_bot_group_policy_renewals;`);
}

export function removeBotDshSchema(db) {
  removeBotGroupsSchema(db);
  db.exec('DROP TABLE IF EXISTS platform_bot_host_grants; DROP TABLE IF EXISTS platform_bot_dsh_endpoints;');
}

export function removePersonalBotSchema(db) {
  removeBotDshSchema(db);
  db.exec(`DROP TABLE IF EXISTS platform_bot_account_usage; DROP TABLE IF EXISTS platform_bot_account_policies;
    DROP TABLE IF EXISTS platform_bot_node_catalogs; DROP TABLE IF EXISTS platform_bot_personal_operations;
    DROP TABLE IF EXISTS platform_bot_personal_items; DROP TABLE IF EXISTS platform_bot_personal_nodes;
    DROP TABLE IF EXISTS platform_bot_personal_accounts;`);
  if (db.prepare('PRAGMA table_info(platform_challenges)').all().some(row => row.name === 'registration_id')) {
    db.exec('ALTER TABLE platform_challenges DROP COLUMN registration_id;');
  }
}

export function removeBotSchema(db) {
  removePersonalBotSchema(db);
  db.exec(`
    DROP TABLE IF EXISTS platform_bot_group_webhook_deliveries;
    DROP TABLE IF EXISTS platform_bot_group_push_deliveries;
    DROP TABLE IF EXISTS platform_bot_group_push_events;
    DROP TABLE IF EXISTS platform_bot_group_push_subscriptions;
    DROP TABLE IF EXISTS platform_bot_group_push_preferences;
    DROP TABLE IF EXISTS platform_bot_webhook_deliveries;
    DROP TABLE IF EXISTS platform_bot_push_deliveries;
    DROP TABLE IF EXISTS platform_bot_push_events;
    DROP TABLE IF EXISTS platform_bot_push_subscriptions;
    DROP TABLE IF EXISTS platform_bot_push_preferences;
    DROP TABLE IF EXISTS platform_bot_push_requests;
    DROP TABLE IF EXISTS platform_bot_revocations;
    DROP TABLE IF EXISTS platform_bot_lease_max;
    DROP TABLE IF EXISTS platform_bot_node_outbox;
    DROP TABLE IF EXISTS platform_bot_node_operations;
    DROP TABLE IF EXISTS platform_bot_node_policies;
    DROP TABLE IF EXISTS platform_bot_grants;
    DROP TABLE IF EXISTS platform_bot_registrations;
    DROP TABLE IF EXISTS platform_bot_nodes;
    DROP TABLE IF EXISTS platform_bot_challenges;
    DROP TABLE IF EXISTS platform_bot_signed_delivery;
    DROP TABLE IF EXISTS platform_bot_keysets;
    DROP TABLE IF EXISTS platform_bot_trust;
  `);
}

export function removeWebhookSchema(db) {
  removeBotSchema(db);
  db.exec(`DROP TABLE IF EXISTS platform_webhook_deliveries; DROP TABLE IF EXISTS platform_push_webhooks;`);
}

export function removePushSchema(db) {
  removeWebhookSchema(db);
  db.exec(`DROP TABLE platform_push_requests; DROP TABLE platform_push_deliveries; DROP TABLE platform_push_acl;
    DROP TABLE platform_push_events; DROP TABLE platform_push_subscriptions; DROP TABLE platform_push_preferences;
    DROP TABLE platform_push_channels; DROP TABLE platform_push_hosts; DROP INDEX platform_login_devices_push_device;`);
}
