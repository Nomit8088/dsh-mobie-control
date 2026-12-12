export const SKILL_TABLES = [
  'platform_skills', 'platform_skill_access', 'platform_skill_uploads', 'platform_skill_candidates',
  'platform_skill_releases', 'platform_skill_confirmations', 'platform_skill_operations',
  'platform_skill_deliveries', 'platform_skill_installs',
] as const;

export const SKILL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_skills (
    skill_id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
    owner_kind TEXT NOT NULL CHECK(owner_kind IN ('builtin','shared','personal')), owner_id TEXT NOT NULL,
    upstream_id TEXT REFERENCES platform_skills(skill_id), base_release_id TEXT,
    targets TEXT NOT NULL DEFAULT '[]', publish_mode TEXT NOT NULL DEFAULT 'confirm' CHECK(publish_mode IN ('confirm','auto')),
    revision INTEGER NOT NULL CHECK(revision > 0), current_release_id TEXT,
    UNIQUE(owner_kind,owner_id,slug), UNIQUE(skill_id,slug),
    CHECK((upstream_id IS NULL) = (base_release_id IS NULL)),
    FOREIGN KEY(upstream_id,base_release_id) REFERENCES platform_skill_releases(skill_id,release_id),
    FOREIGN KEY(skill_id,current_release_id) REFERENCES platform_skill_releases(skill_id,release_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_access (
    skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id), subject_id TEXT NOT NULL REFERENCES platform_users(account_id),
    role TEXT NOT NULL CHECK(role IN ('use','suggest','maintain')), allow_fork INTEGER NOT NULL CHECK(allow_fork IN (0,1)),
    revision INTEGER NOT NULL, PRIMARY KEY(skill_id,subject_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_uploads (
    upload_id TEXT PRIMARY KEY, subject TEXT NOT NULL, skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id),
    bundle_digest TEXT NOT NULL, total_bytes INTEGER NOT NULL CHECK(total_bytes > 0),
    next_offset INTEGER NOT NULL DEFAULT 0 CHECK(next_offset BETWEEN 0 AND total_bytes), expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_candidates (
    candidate_id TEXT PRIMARY KEY, skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id),
    author_id TEXT NOT NULL REFERENCES platform_users(account_id), base_release_id TEXT REFERENCES platform_skill_releases(release_id),
    manifest TEXT NOT NULL, manifest_digest TEXT NOT NULL, bundle_digest TEXT NOT NULL, tree_digest TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes > 0), state TEXT NOT NULL CHECK(state IN ('pending','conflict','published','rejected')),
    UNIQUE(skill_id,candidate_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_releases (
    release_id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, candidate_id TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL, manifest_digest TEXT NOT NULL, bundle_digest TEXT NOT NULL, tree_digest TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes > 0), signature TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(skill_id,version), UNIQUE(skill_id,release_id),
    FOREIGN KEY(skill_id,candidate_id) REFERENCES platform_skill_candidates(skill_id,candidate_id)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS platform_skill_candidate_fixed BEFORE UPDATE ON platform_skill_candidates
    WHEN OLD.state='published' OR NEW.manifest<>OLD.manifest OR NEW.bundle_digest<>OLD.bundle_digest
      OR NEW.tree_digest<>OLD.tree_digest OR NEW.manifest_digest<>OLD.manifest_digest OR NEW.bytes<>OLD.bytes
      OR NEW.author_id<>OLD.author_id OR NEW.base_release_id IS NOT OLD.base_release_id OR NEW.skill_id<>OLD.skill_id
    BEGIN SELECT RAISE(ABORT, 'immutable skill candidate'); END;
  CREATE TRIGGER IF NOT EXISTS platform_skill_release_fixed BEFORE UPDATE ON platform_skill_releases
    BEGIN SELECT RAISE(ABORT, 'immutable skill release'); END;
  CREATE TRIGGER IF NOT EXISTS platform_skill_release_retained BEFORE DELETE ON platform_skill_releases
    BEGIN SELECT RAISE(ABORT, 'immutable skill release'); END;
  CREATE TABLE IF NOT EXISTS platform_skill_confirmations (
    confirmation_id TEXT PRIMARY KEY, subject TEXT NOT NULL, skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id),
    change_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, consumed_at INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_operations (
    subject TEXT NOT NULL, method TEXT NOT NULL, operation_id TEXT NOT NULL, parameter_digest TEXT NOT NULL,
    skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id), receipt TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(subject,method,operation_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_deliveries (
    delivery_id TEXT PRIMARY KEY, target_kind TEXT NOT NULL CHECK(target_kind IN ('host','node')), target_id TEXT NOT NULL,
    scope TEXT NOT NULL, skill_id TEXT NOT NULL REFERENCES platform_skills(skill_id), release_id TEXT, authority_digest TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('install','rollback','remove')),
    revision INTEGER NOT NULL CHECK(revision > 0), CHECK((action='remove')=(release_id IS NULL)), UNIQUE(target_kind,target_id,revision),
    FOREIGN KEY(skill_id,release_id) REFERENCES platform_skill_releases(skill_id,release_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_skill_installs (
    slot TEXT NOT NULL, slug TEXT NOT NULL, skill_id TEXT NOT NULL, delivery_id TEXT NOT NULL UNIQUE REFERENCES platform_skill_deliveries(delivery_id),
    applied_release_id TEXT, observed_digest TEXT, state TEXT NOT NULL CHECK(state IN ('pending','applied','failed','deferred','unknown')), error TEXT,
    PRIMARY KEY(slot,slug), FOREIGN KEY(skill_id,slug) REFERENCES platform_skills(skill_id,slug),
    FOREIGN KEY(skill_id,applied_release_id) REFERENCES platform_skill_releases(skill_id,release_id)
  ) STRICT;
`;

export const SKILL_CHUNK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_skill_chunks (
    upload_id TEXT NOT NULL REFERENCES platform_skill_uploads(upload_id) ON DELETE CASCADE,
    offset INTEGER NOT NULL CHECK(offset >= 0), bytes INTEGER NOT NULL CHECK(bytes > 0),
    digest TEXT NOT NULL, PRIMARY KEY(upload_id,offset)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_skill_expiry ON platform_skill_uploads(expires_at);
`;
