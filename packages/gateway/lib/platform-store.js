import { ENVIRONMENT_SCHEMA, ENVIRONMENT_TABLES } from "./platform-environment-schema.js";
import { ENVIRONMENT_SETUP_COLUMNS, ENVIRONMENT_SETUP_SCHEMA } from "./platform-environment-setup-schema.js";
import { BOT_SPACE_SCHEMA } from "./platform-bot-space-schema.js";
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PLATFORM_CLOCK_TOLERANCE_MS, platformInteger } from '@dsh-mobile/protocol';
import { CONTROL_DELIVERY_SCHEMA, FIXED_DOMAIN_SCHEMA, HOST_ALIAS_SCHEMA, PHONE_ALIAS_SCHEMA, RESOURCE_SCHEMA } from "./platform-control-schema.js";
import { ACCOUNT_AVATAR_SCHEMA, ACCOUNT_AVATAR_TABLES, AUTH_SCHEMA } from "./platform-auth.js";
import { CONTROL_SCHEMA } from "./platform-control.js";
import { PlatformHttpError, platformId, requirePlatform } from "./platform-common.js";
import { PLATFORM_VERSION_SCHEMA } from "./platform-version-schema.js";
import { inspectSqlite } from "./sqlite-inspect.js";
import { OVERLAY_SCHEMA } from "./platform-overlay.js";
import { APP_EVENTS_SCHEMA, PUSH_SCHEMA, WEBHOOK_BOT_GROUP_COLUMNS, WEBHOOK_SCHEMA } from "./platform-push-schema.js";
import { NAS_SCHEMA } from "./platform-nas.js";
import { BOT_DSH_SCHEMA, BOT_DSH_CONFIG_POLICY_SCHEMA, BOT_REVIEW_SCHEMA, BOT_REVIEW_TABLES, BOT_DSH_TABLES, BOT_TASK_VERSION, BOT_GROUP_PUSH_SCHEMA, BOT_GROUP_WEBHOOK_SCHEMA, BOT_SHARED_GROUP_SCHEMA, BOT_SHARED_GROUP_TABLES, BOT_MANAGEMENT_TABLES, BOT_SCHEMA, BOT_TABLES, BOT_V16_MIGRATION, CHALLENGE_REGISTRATION_COLUMN_MIGRATION, PERSONAL_BOT_SCHEMA, PERSONAL_BOT_TABLES, } from "./platform-bot-schema.js";
import { TRUST_SCHEMA, TRUST_TABLES } from "./trust-authority.js";
import { SKILL_CHUNK_SCHEMA, SKILL_INSTALL_REBUILD, SKILL_LIBRARY_HEALTH_SCHEMA, SKILL_REMOVAL_COLUMNS, SKILL_REMOVAL_SCHEMA, SKILL_REMOVAL_TABLES, SKILL_SCHEMA, SKILL_TABLES } from "./platform-skill-schema.js";
const VERSION = 24;
const LEGACY_CONNECTION_DROP = `
  DROP TABLE IF EXISTS platform_connection_grants;
  DROP TABLE IF EXISTS platform_connection_attempts;
  DROP TABLE IF EXISTS platform_connections;
`;
const WITNESS_VERSION = 2;
const APPLICATION_ID = 0x43455450; // CETP
const WITNESS_ID = 0x43455457; // CETW
const CORE_SCHEMA = `
  CREATE TABLE platform_meta (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    issuer TEXT NOT NULL, generation INTEGER NOT NULL CHECK (generation >= 0),
    trusted_now INTEGER NOT NULL CHECK (trusted_now >= 0), origin TEXT NOT NULL
  ) STRICT;
  CREATE TABLE platform_audit (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL,
    actor TEXT NOT NULL, subject TEXT, detail TEXT
  ) STRICT;
  CREATE TABLE platform_rate (
    bucket TEXT PRIMARY KEY, window_at INTEGER NOT NULL, count INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE platform_challenges (
    id TEXT PRIMARY KEY, payload TEXT NOT NULL, key_fingerprint TEXT NOT NULL,
    retain_until INTEGER NOT NULL, consumed_at INTEGER
  ) STRICT;
  CREATE INDEX platform_challenge_retention ON platform_challenges(retain_until);
  CREATE TABLE platform_login_devices (
    login_session_id TEXT PRIMARY KEY REFERENCES platform_login_sessions(login_session_id),
    device_id TEXT NOT NULL, public_key TEXT NOT NULL, key_fingerprint TEXT NOT NULL
  ) STRICT;
  CREATE TABLE platform_signed_delivery (
    purpose TEXT NOT NULL, object_id TEXT NOT NULL, envelope TEXT NOT NULL,
    PRIMARY KEY (purpose, object_id)
  ) STRICT;
`;
const LEGACY_TRUST_DROP = `
  DROP TABLE IF EXISTS platform_trust; DROP TABLE IF EXISTS platform_keysets;
  DROP TABLE IF EXISTS platform_bot_trust; DROP TABLE IF EXISTS platform_bot_keysets;
  DELETE FROM platform_signed_delivery; DELETE FROM platform_bot_signed_delivery;
`;
const WITNESS_SCHEMA = `
  CREATE TABLE platform_witness (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), issuer TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation >= 0)
  ) STRICT;
`;
function hasTables(db, names) {
    const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
    return names.every(name => table.get(name) !== undefined);
}
function checkSchema(db, id) {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    const app = Number(db.prepare('PRAGMA application_id').get()?.application_id);
    if (app === id) {
        if (id === APPLICATION_ID && hasTables(db, ['platform_bot_task_hosts']) !== (version === BOT_TASK_VERSION)) {
            throw new Error('unsupported or foreign platform SQLite schema');
        }
        if (version === 1 || (id === WITNESS_ID && version === WITNESS_VERSION))
            return 'ready';
        if (id === APPLICATION_ID && version >= 2 && version <= BOT_TASK_VERSION
            && hasTables(db, ['platform_fixed_hosts', 'platform_fixed_claims'])
            && (version === 2 || hasTables(db, ['platform_host_versions', 'platform_app_versions']))) {
            if (version < 4)
                return 'ready';
            const outbox = new Set(db.prepare('PRAGMA table_info(platform_control_outbox)').all().map(row => row.name));
            const operations = db.prepare('PRAGMA table_info(platform_control_operations)').all();
            if (['parent_operation_id', 'queued_at', 'ack_at'].every(name => outbox.has(name))
                && operations.some(row => row.name === 'delivery_tracking')
                && (version < 5 || hasTables(db, ['platform_resource_empty_reports', 'platform_resource_registrations', 'platform_resource_grants', 'platform_resource_operations']))
                && (version < 6 || db.prepare('PRAGMA table_info(platform_control_hosts)').all().some(row => row.name === 'display_alias'))
                && (version < 7 || hasTables(db, ['platform_overlay_nodes', 'platform_overlay_outbox']))
                && (version < 8 || db.prepare('PRAGMA table_info(platform_control_phones)').all().some(row => row.name === 'display_alias'))
                && (version < 9 || hasTables(db, ['platform_push_hosts', 'platform_push_channels', 'platform_push_preferences', 'platform_push_subscriptions',
                    'platform_push_events', 'platform_push_acl', 'platform_push_deliveries', 'platform_push_requests']))
                && (version < 10 || hasTables(db, ['platform_nas_resources', 'platform_nas_paths', 'platform_nas_grants']))
                && (version < 11 || hasTables(db, ['platform_push_webhooks', 'platform_webhook_deliveries']))
                && (version < 12 || hasTables(db, BOT_TABLES))
                && (version < 13 || (hasTables(db, PERSONAL_BOT_TABLES)
                    && db.prepare('PRAGMA table_info(platform_challenges)').all().some(row => row.name === 'registration_id')))
                && (version < 15 || hasTables(db, TRUST_TABLES))
                && (version < 16 || hasTables(db, BOT_MANAGEMENT_TABLES))
                && (version < 18 || hasTables(db, BOT_DSH_TABLES))
                && (version < 19 || hasTables(db, BOT_SHARED_GROUP_TABLES))
                && (version < 20 || hasTables(db, ACCOUNT_AVATAR_TABLES))
                && (version < 21 || hasTables(db, SKILL_TABLES))
                && (version < 22 || hasTables(db, ['platform_skill_chunks']))
                && (version < 24 || hasTables(db, ENVIRONMENT_TABLES))
                && (version < 23 || (hasTables(db, SKILL_REMOVAL_TABLES)
                    && db.prepare('PRAGMA table_info(platform_skills)').all().some(row => row.name === 'retired_revision'))))
                return 'ready';
        }
    }
    if (version === 0 && app === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
        return 'empty';
    throw new Error('unsupported or foreign platform SQLite schema');
}
function preflight(path, id) {
    if (!existsSync(path))
        return 'missing';
    return inspectSqlite(path, 'unsupported or foreign platform SQLite schema', db => {
        const state = checkSchema(db, id);
        // A pre-review backup has none of these tables. Never silently reset a partial restore.
        if (id === APPLICATION_ID && BOT_REVIEW_TABLES.some(name => hasTables(db, [name]))) {
            if (!hasTables(db, BOT_REVIEW_TABLES))
                throw new Error('incomplete Bot review schema');
            for (const table of BOT_REVIEW_TABLES) {
                if (db.prepare(`PRAGMA foreign_key_check(${table})`).get())
                    throw new Error('invalid Bot review reference');
            }
        }
        return state;
    });
}
export function canonicalPath(path) {
    const absolute = resolve(path);
    let result;
    try {
        result = realpathSync.native(absolute);
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
        const parent = dirname(absolute);
        if (parent === absolute)
            throw error;
        result = resolve(canonicalPath(parent), basename(absolute));
    }
    return process.platform === 'win32' ? result.toLowerCase() : result;
}
export function witnessOutsideDirectory(dataDir, witnessPath) {
    const path = relative(canonicalPath(dataDir), canonicalPath(witnessPath));
    return isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`);
}
function configure(db) {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;');
}
function rollback(db) {
    if (db.isTransaction)
        db.exec('ROLLBACK');
}
function readMeta(db) {
    const row = db.prepare('SELECT issuer, generation, trusted_now, origin FROM platform_meta WHERE singleton=1').get();
    requirePlatform(row && platformInteger(row.generation) && platformInteger(row.trusted_now), 'trust/rollback');
    return row;
}
function readWitness(db) {
    const row = db.prepare('SELECT issuer, generation FROM platform_witness WHERE singleton=1').get();
    requirePlatform(row && platformInteger(row.generation), 'trust/rollback');
    return row;
}
/** History is disposable. Never migrate, repair a generation gap or publish an authority write here. */
export function withControlMaintenance(options, execute, run, compact) {
    const { dbPath, witnessPath, origin } = options;
    if (!witnessOutsideDirectory(dirname(dbPath), witnessPath) || preflight(witnessPath, WITNESS_ID) !== 'ready'
        || preflight(dbPath, APPLICATION_ID) !== 'ready')
        throw new Error('expected an existing platform database and separate witness');
    // A regular SQLite read-only connection can still create WAL sidecars. Immutable mode cannot hold a snapshot lock.
    for (const path of [witnessPath, dbPath]) {
        const fd = openSync(path, 'r');
        try {
            const versions = Buffer.alloc(2);
            if (readSync(fd, versions, 0, 2, 18) !== 2 || versions[0] !== 1 || versions[1] !== 1) {
                throw new Error('control maintenance requires rollback-journal SQLite files');
            }
        }
        finally {
            closeSync(fd);
        }
    }
    const witness = new DatabaseSync(witnessPath, { readOnly: true });
    try {
        witness.exec('BEGIN');
        checkSchema(witness, WITNESS_ID);
        const high = readWitness(witness);
        const db = new DatabaseSync(dbPath, { readOnly: !execute });
        try {
            configure(db);
            db.exec(execute ? 'BEGIN IMMEDIATE' : 'BEGIN');
            checkSchema(db, APPLICATION_ID);
            const meta = readMeta(db);
            requirePlatform(meta.origin === origin && meta.issuer === high.issuer && meta.generation === high.generation, 'trust/rollback');
            const wall = Math.trunc(options.clock?.wall() ?? Date.now());
            requirePlatform(platformInteger(wall) && meta.trusted_now - wall <= PLATFORM_CLOCK_TOLERANCE_MS, 'auth/time-untrusted');
            const result = run(db, Math.max(wall, meta.trusted_now), meta.issuer);
            db.exec('COMMIT');
            if (execute)
                compact?.(db);
            return result;
        }
        finally {
            db.close();
        }
    }
    finally {
        witness.close();
    }
}
/** The witness sits outside the authority DB restore domain. The writer lock order is always witness → DB. */
export class PlatformStore {
    db;
    issuer;
    origin;
    witness;
    clock;
    current = null;
    anchor = null;
    options;
    constructor(options) {
        this.options = options;
        const dbPath = resolve(options.dbPath);
        const witnessPath = resolve(options.witnessPath);
        if (canonicalPath(dbPath) === canonicalPath(witnessPath) || (basename(dbPath) === 'platform.sqlite' && !witnessOutsideDirectory(dirname(dbPath), witnessPath))) {
            throw new Error('platform witness must be outside the authority data directory');
        }
        const dbState = preflight(dbPath, APPLICATION_ID);
        const witnessState = preflight(witnessPath, WITNESS_ID);
        if (!options.initialize && (dbState !== 'ready' || witnessState !== 'ready'))
            throw new Error('platform SQLite files not initialized');
        if (dbState === 'ready' && witnessState !== 'ready')
            throw new Error('platform witness is missing');
        if (options.initialize) {
            mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
            mkdirSync(dirname(witnessPath), { recursive: true, mode: 0o700 });
        }
        this.clock = options.clock ?? { wall: Date.now, monotonic: () => performance.now() };
        this.origin = options.origin;
        this.witness = new DatabaseSync(witnessPath, { timeout: 5000 });
        let db;
        try {
            configure(this.witness);
            this.witness.exec('BEGIN IMMEDIATE');
            let witness;
            if (checkSchema(this.witness, WITNESS_ID) === 'empty') {
                if (!options.initialize || preflight(dbPath, APPLICATION_ID) === 'ready')
                    throw new Error('platform witness is missing');
                witness = { issuer: platformId('platform_'), generation: 0 };
                this.witness.exec(WITNESS_SCHEMA);
                this.witness.prepare('INSERT INTO platform_witness VALUES (1, ?, 0)').run(witness.issuer);
                this.witness.exec(`PRAGMA user_version=${WITNESS_VERSION}; PRAGMA application_id=${WITNESS_ID}; COMMIT; BEGIN IMMEDIATE;`);
                witness = readWitness(this.witness);
            }
            else
                witness = readWitness(this.witness);
            // Verify under the witness lock before a writer can open or initialize either database.
            const state = preflight(dbPath, APPLICATION_ID);
            if (state !== 'ready' && (!options.initialize || witness.generation !== 0))
                throw new PlatformHttpError('trust/rollback');
            db = this.db = new DatabaseSync(dbPath, { timeout: 5000 });
            configure(db);
            db.exec('BEGIN IMMEDIATE');
            if (checkSchema(db, APPLICATION_ID) === 'empty') {
                const now = Math.trunc(this.clock.wall());
                requirePlatform(platformInteger(now), 'auth/time-untrusted');
                db.exec(CORE_SCHEMA + AUTH_SCHEMA + CONTROL_SCHEMA + FIXED_DOMAIN_SCHEMA + PLATFORM_VERSION_SCHEMA
                    + CONTROL_DELIVERY_SCHEMA + RESOURCE_SCHEMA + HOST_ALIAS_SCHEMA + OVERLAY_SCHEMA + PHONE_ALIAS_SCHEMA
                    + PUSH_SCHEMA + NAS_SCHEMA + WEBHOOK_SCHEMA + BOT_SCHEMA + PERSONAL_BOT_SCHEMA + TRUST_SCHEMA + BOT_DSH_SCHEMA + BOT_SHARED_GROUP_SCHEMA + ACCOUNT_AVATAR_SCHEMA + SKILL_SCHEMA + SKILL_CHUNK_SCHEMA + SKILL_REMOVAL_SCHEMA + ENVIRONMENT_SCHEMA);
                db.prepare('INSERT INTO platform_meta VALUES (1, ?, 1, ?, ?)').run(witness.issuer, now, this.origin);
                db.exec(`PRAGMA user_version=${VERSION}; PRAGMA application_id=${APPLICATION_ID};`);
            }
            const meta = readMeta(db);
            this.checkWitness(meta, witness);
            const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
            if (version === 1)
                db.exec(FIXED_DOMAIN_SCHEMA);
            if (version < 3)
                db.exec(PLATFORM_VERSION_SCHEMA);
            if (version < 4)
                db.exec(CONTROL_DELIVERY_SCHEMA);
            if (version < 5)
                db.exec(RESOURCE_SCHEMA);
            if (version < 6)
                db.exec(HOST_ALIAS_SCHEMA);
            if (version < 7)
                db.exec(OVERLAY_SCHEMA);
            if (version < 8)
                db.exec(PHONE_ALIAS_SCHEMA);
            if (version < 9)
                db.exec(PUSH_SCHEMA);
            if (version < 10)
                db.exec(NAS_SCHEMA);
            if (version < 11)
                db.exec(WEBHOOK_SCHEMA);
            if (version < 12)
                db.exec(BOT_SCHEMA);
            if (version < 13)
                db.exec(CHALLENGE_REGISTRATION_COLUMN_MIGRATION);
            // v15: leaf-key trust. Objects signed under the old single-key keysets are not carried over.
            if (version < 15)
                db.exec((hasTables(db, TRUST_TABLES) ? '' : TRUST_SCHEMA) + LEGACY_TRUST_DROP);
            // v16: Gateway account-level Bot policies, node model/capability catalog, UTC daily usage, and 100% user-created Bots.
            if (version < 16)
                db.exec(BOT_V16_MIGRATION);
            // v17: connectors belong exclusively to bot-runtime; drop legacy Gateway GitHub connection tables.
            if (version < 17)
                db.exec(LEGACY_CONNECTION_DROP);
            if (version < 18)
                db.exec(BOT_DSH_SCHEMA);
            if (version < 19)
                db.exec(BOT_SHARED_GROUP_SCHEMA);
            if (version < 20)
                db.exec(ACCOUNT_AVATAR_SCHEMA);
            if (version < 21)
                db.exec(SKILL_SCHEMA);
            if (version < 22)
                db.exec(SKILL_CHUNK_SCHEMA);
            // v23: removal records and the 'removed' install state. v21/v22 tables are rebuilt, older ones were just created new.
            if (version >= 21 && version < 23) {
                const columns = new Set(db.prepare('PRAGMA table_info(platform_skills)').all().map(row => row.name));
                for (const [name, type] of SKILL_REMOVAL_COLUMNS)
                    if (!columns.has(name))
                        db.exec(`ALTER TABLE platform_skills ADD COLUMN ${name} ${type}`);
                const installs = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='platform_skill_installs'").get();
                if (!String(installs?.sql).includes("'removed'"))
                    db.exec(SKILL_INSTALL_REBUILD);
            }
            if (version < 23)
                db.exec(SKILL_REMOVAL_SCHEMA);
            if (version < 24)
                db.exec(ENVIRONMENT_SCHEMA);
            // P8 setup runs are additive on v24 and v25 alike; the final schema number is assigned at integration.
            db.exec(ENVIRONMENT_SETUP_SCHEMA);
            const setupColumns = new Set(db.prepare('PRAGMA table_info(platform_environment_setup_runs)').all().map(row => row.name));
            for (const [name, type] of ENVIRONMENT_SETUP_COLUMNS)
                if (!setupColumns.has(name))
                    db.exec(`ALTER TABLE platform_environment_setup_runs ADD COLUMN ${name} ${type}`);
            // P7 space policy tables are additive on v24 and v25 alike; the final schema number is assigned at integration.
            db.exec(BOT_SPACE_SCHEMA);
            db.exec(`CREATE INDEX IF NOT EXISTS platform_control_revision ON platform_control_outbox(host_id,revision);
        CREATE INDEX IF NOT EXISTS platform_control_recent_ack ON platform_control_outbox(host_id,ack_at DESC,cursor DESC) WHERE ack IS NOT NULL;`);
            // CET-19 Stage 2 group push tables are additive on v24 and v25 alike; old DBs open seamlessly.
            db.exec(BOT_GROUP_PUSH_SCHEMA);
            // CET-20 Stage 3 unified app event stream tables are additive on v24 and v25 alike.
            db.exec(APP_EVENTS_SCHEMA);
            // CET-20 Stage 4 Bot & group webhook extensions are additive on v24 and v25 alike; old DBs open seamlessly.
            const webhookColumns = new Set(db.prepare('PRAGMA table_info(platform_push_webhooks)').all().map(row => row.name));
            for (const [name, type] of WEBHOOK_BOT_GROUP_COLUMNS) {
                if (!webhookColumns.has(name))
                    db.exec(`ALTER TABLE platform_push_webhooks ADD COLUMN ${name} ${type}`);
            }
            db.exec(BOT_GROUP_WEBHOOK_SCHEMA);
            // CET-055 dispatch-config mandatory policy table is additive on v24 and v25 alike.
            db.exec(BOT_DSH_CONFIG_POLICY_SCHEMA);
            db.exec(BOT_REVIEW_SCHEMA);
            // CET-058 personal-library host health heartbeat table is additive on v24 and v25 alike.
            db.exec(SKILL_LIBRARY_HEALTH_SCHEMA);
            if (version < VERSION)
                db.exec(`PRAGMA user_version=${VERSION};`);
            this.issuer = meta.issuer;
            this.sample(meta.trusted_now);
            db.exec('COMMIT');
            this.witness.prepare('UPDATE platform_witness SET generation=? WHERE singleton=1').run(meta.generation);
            this.witness.exec('COMMIT');
        }
        catch (error) {
            try {
                db?.close();
            }
            finally {
                this.witness.close();
            }
            throw error;
        }
    }
    checkWitness(meta, witness) {
        requirePlatform(meta.issuer === witness.issuer && meta.origin === this.origin
            && meta.generation >= witness.generation && meta.generation - witness.generation <= 1, 'trust/rollback');
    }
    sample(highWater) {
        const wall = Math.trunc(this.clock.wall());
        const mono = Math.trunc(this.clock.monotonic());
        const elapsed = this.anchor === null ? 0 : mono - this.anchor.mono;
        const progressed = this.anchor === null ? highWater : this.anchor.applied + elapsed;
        const floor = Math.max(highWater, progressed);
        requirePlatform(platformInteger(wall) && platformInteger(mono) && platformInteger(floor) && elapsed >= 0
            && floor - wall <= PLATFORM_CLOCK_TOLERANCE_MS, 'auth/time-untrusted');
        const applied = Math.max(floor, wall);
        this.anchor = { applied, mono };
        return applied;
    }
    transaction(fn) {
        if (this.current !== null)
            return fn(this.current);
        this.witness.exec('BEGIN IMMEDIATE');
        try {
            checkSchema(this.witness, WITNESS_ID);
            const witness = readWitness(this.witness);
            this.db.exec('BEGIN IMMEDIATE');
            checkSchema(this.db, APPLICATION_ID);
            const meta = readMeta(this.db);
            this.checkWitness(meta, witness);
            const now = this.sample(meta.trusted_now);
            this.current = now;
            const generation = meta.generation + 1;
            requirePlatform(platformInteger(generation), 'authority/unavailable');
            // Recover a commit that died before witness publication, retaining the lock order on retry.
            if (meta.generation !== witness.generation) {
                this.current = null;
                this.db.exec('ROLLBACK');
                this.witness.prepare('UPDATE platform_witness SET generation=? WHERE singleton=1').run(meta.generation);
                this.witness.exec('COMMIT');
                return this.transaction(fn);
            }
            const result = fn(now);
            if (result instanceof Promise)
                throw new Error('platform transaction callback must be synchronous');
            this.db.prepare('UPDATE platform_meta SET generation=?, trusted_now=? WHERE singleton=1').run(generation, now);
            this.options.fault?.('before-commit');
            this.db.exec('COMMIT');
            this.options.fault?.('after-commit');
            this.witness.prepare('UPDATE platform_witness SET generation=? WHERE singleton=1').run(generation);
            this.witness.exec('COMMIT');
            this.options.fault?.('after-witness');
            return result;
        }
        finally {
            this.current = null;
            try {
                rollback(this.db);
            }
            finally {
                rollback(this.witness);
            }
        }
    }
    trustedNow() {
        return this.current ?? this.sample(readMeta(this.db).trusted_now);
    }
    audit(now, event, actor, subject, detail) {
        this.db.prepare('INSERT INTO platform_audit(at,event,actor,subject,detail) VALUES(?,?,?,?,?)')
            .run(now, event, actor, subject, detail ?? null);
    }
    /** Bucket consumption is separate from rejected HTTP actions so failed attempts count. */
    rate(bucket, limit, windowMs) {
        const allowed = this.transaction(now => {
            this.db.prepare('DELETE FROM platform_rate WHERE window_at<=?').run(now - 300_000);
            if (!this.db.prepare('SELECT 1 FROM platform_rate WHERE bucket=?').get(bucket)
                && Number(this.db.prepare('SELECT count(*) AS count FROM platform_rate').get()?.count) >= 4096)
                return false;
            const row = this.db.prepare(`INSERT INTO platform_rate VALUES (?, ?, 1)
        ON CONFLICT(bucket) DO UPDATE SET
          count=CASE WHEN window_at <= excluded.window_at-? THEN 1 ELSE min(count+1, ?) END,
          window_at=CASE WHEN window_at <= excluded.window_at-? THEN excluded.window_at ELSE window_at END
        RETURNING count`).get(bucket, now, windowMs, limit + 1, windowMs);
            return Number(row?.count) <= limit;
        });
        if (!allowed)
            throw new PlatformHttpError('rate/limited');
    }
    close() {
        try {
            this.db.close();
        }
        finally {
            this.witness.close();
        }
    }
    static inspect(path, auditLimit = 0) {
        if (preflight(path, APPLICATION_ID) !== 'ready')
            return { schema: 0, meta: null, audit: [] };
        return inspectSqlite(path, 'unsupported or foreign platform SQLite schema', db => {
            checkSchema(db, APPLICATION_ID);
            return {
                schema: Number(db.prepare('PRAGMA user_version').get()?.user_version), meta: readMeta(db),
                audit: auditLimit > 0 ? db.prepare('SELECT id,at,event,actor,subject,detail FROM platform_audit ORDER BY id DESC LIMIT ?').all(auditLimit) : [],
            };
        });
    }
}
