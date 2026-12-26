// Additive on both platform schema versions. The release catalog is initialized separately.
export const UPGRADE_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_upgrade_challenges (
  id TEXT PRIMARY KEY, payload TEXT NOT NULL, retain_until INTEGER NOT NULL, consumed_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS platform_upgrade_challenges_expiry ON platform_upgrade_challenges(retain_until);
CREATE TABLE IF NOT EXISTS platform_upgrade_agents (
  agent_id TEXT PRIMARY KEY, node_id TEXT NOT NULL REFERENCES platform_bot_nodes(node_id),
  public_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','revoked')), auth_epoch INTEGER,
  created_at INTEGER NOT NULL, last_seen_at INTEGER, current_version TEXT, current_reference TEXT, build_reference TEXT
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS platform_upgrade_binding ON platform_upgrade_agents(node_id) WHERE status='approved';

-- Repeated identical observations are heartbeats. A restart or a busy→idle cycle invalidates a pending confirmation.
CREATE TABLE IF NOT EXISTS platform_upgrade_revisions (
  target_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, registration INTEGER NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS platform_upgrade_observed AFTER UPDATE ON platform_version_observations
WHEN NEW.target_id LIKE 'bn_%' AND (NEW.report IS NULL OR OLD.report IS NOT NEW.report OR OLD.auth_epoch<>NEW.auth_epoch)
BEGIN
  INSERT INTO platform_upgrade_revisions VALUES(NEW.target_id,1,NEW.report IS NULL)
  ON CONFLICT(target_id) DO UPDATE SET revision=revision+1, registration=registration+excluded.registration;
END;
CREATE TABLE IF NOT EXISTS platform_upgrade_operations (
  operation_id TEXT PRIMARY KEY, target_product TEXT NOT NULL CHECK(target_product='bot-runtime'), target_id TEXT NOT NULL,
  executor_id TEXT NOT NULL REFERENCES platform_upgrade_agents(agent_id), release_id TEXT NOT NULL REFERENCES platform_releases(release_id),
  actor TEXT NOT NULL, expected_target_revision INTEGER NOT NULL, expected_auth_epoch INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('awaiting-confirmation','queued','accepted','draining','running','verifying',
    'cancel-requested','reconciled','failed','rolled-back','cancelled','expired','unknown','resolved')),
  current_version TEXT NOT NULL, current_reference TEXT NOT NULL, build_reference TEXT NOT NULL,
  target_version TEXT NOT NULL, target_reference TEXT NOT NULL, target_sha256 TEXT NOT NULL,
  confirmation_digest TEXT NOT NULL, intent_delivered INTEGER NOT NULL DEFAULT 0 CHECK(intent_delivered IN (0,1)), signed_intent TEXT,
  rollback_reference TEXT, error_code TEXT, resolution_note TEXT, resolved_by TEXT, evidence_digest TEXT,
  observed_version TEXT, observed_reference TEXT, actual_version TEXT, actual_reference TEXT, actual_build_reference TEXT,
  preflight_expires_at INTEGER NOT NULL, intent_expires_at INTEGER, last_report_seq INTEGER NOT NULL DEFAULT 0,
  last_report_at INTEGER, last_report_digest TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  confirmed_at INTEGER, started_at INTEGER, finished_at INTEGER, running_registration INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS platform_upgrade_active_target ON platform_upgrade_operations(target_product,target_id)
  WHERE phase NOT IN ('reconciled','failed','rolled-back','cancelled','expired','resolved');
CREATE TABLE IF NOT EXISTS platform_upgrade_events (
  operation_id TEXT NOT NULL REFERENCES platform_upgrade_operations(operation_id), seq INTEGER NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, phase TEXT NOT NULL, error_code TEXT, detail TEXT,
  PRIMARY KEY(operation_id,seq)
) STRICT;
CREATE TRIGGER IF NOT EXISTS platform_upgrade_events_immutable BEFORE UPDATE ON platform_upgrade_events
BEGIN SELECT RAISE(ABORT,'immutable upgrade event'); END;
CREATE TRIGGER IF NOT EXISTS platform_upgrade_events_retain BEFORE DELETE ON platform_upgrade_events
BEGIN SELECT RAISE(ABORT,'immutable upgrade event'); END;
`;
