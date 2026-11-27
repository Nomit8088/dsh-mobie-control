// Reconstruct historical databases from the initialized current schema.
export function removeWebhookSchema(db) {
  db.exec(`DROP TABLE IF EXISTS platform_webhook_deliveries; DROP TABLE IF EXISTS platform_push_webhooks;`);
}

export function removePushSchema(db) {
  removeWebhookSchema(db);
  db.exec(`DROP TABLE platform_push_requests; DROP TABLE platform_push_deliveries; DROP TABLE platform_push_acl;
    DROP TABLE platform_push_events; DROP TABLE platform_push_subscriptions; DROP TABLE platform_push_preferences;
    DROP TABLE platform_push_channels; DROP TABLE platform_push_hosts; DROP INDEX platform_login_devices_push_device;`);
}
