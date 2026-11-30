// Reconstruct historical databases from the initialized current schema.
export function removeBotSchema(db) {
  db.exec(`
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
