export const ENVIRONMENT_TABLES = ['platform_environment_templates', 'platform_environment_hosts',
  'platform_environment_instances', 'platform_environment_probes', 'platform_environment_operations'] as const;
export const ENVIRONMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_environment_templates (
    account_id TEXT NOT NULL, id TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS platform_environment_hosts (
    account_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, binding TEXT NOT NULL, PRIMARY KEY(account_id,id));
  CREATE TABLE IF NOT EXISTS platform_environment_instances (
    account_id TEXT NOT NULL, id TEXT PRIMARY KEY, host_id TEXT NOT NULL, template_id TEXT NOT NULL,
    project_id TEXT NOT NULL, workspace_id TEXT NOT NULL, preferred INTEGER NOT NULL, body TEXT NOT NULL,
    revision INTEGER NOT NULL, seq INTEGER NOT NULL DEFAULT 0, plan TEXT,
    UNIQUE(account_id,host_id,project_id,workspace_id));
  CREATE UNIQUE INDEX IF NOT EXISTS environment_preferred ON platform_environment_instances(account_id,host_id,project_id) WHERE preferred=1;
  CREATE TABLE IF NOT EXISTS platform_environment_probes (
    instance_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, seq INTEGER NOT NULL, binding TEXT NOT NULL,
    received_at INTEGER NOT NULL, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS platform_environment_operations (
    subject TEXT NOT NULL, method TEXT NOT NULL, operation_id TEXT NOT NULL, digest TEXT NOT NULL, receipt TEXT NOT NULL,
    PRIMARY KEY(subject,method,operation_id));
`;
