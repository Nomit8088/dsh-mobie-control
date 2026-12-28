import { createPublicKey, randomBytes, verify } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  botMainThreadId, isBotId, isPersonalKey, isPersonalLanHost, personalHash, platformCanonicalJson, platformExact,
} from "@dsh-mobile/protocol";
import type { PersonalKeys } from "@dsh-mobile/protocol/personal-network";
import {
  failPersonal, inspectPersonalModels, parsePersonalModel, type PersonalBotConfig, type PersonalBotInput,
} from "./personal-model.ts";

export type { PersonalBotConfig, PersonalBotInput } from "./personal-model.ts";
export type PersonalListenerSelection = Readonly<{ host: string; port: number; fingerprint: string }>;
export interface PersonalNode {
  readonly dataDir: string;
  readonly keys: PersonalKeys;
  readonly nodeId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly mainThreadId: string;
  readonly ready: boolean;
  readonly config: PersonalBotConfig;
  readonly listener?: PersonalListenerSelection;
  rememberListener(value: PersonalListenerSelection | undefined): void;
  recheck(policyRev?: number): void;
  configure(input: PersonalBotInput, expectedRev?: number): Promise<PersonalBotConfig>;
  models(policyRev: number): Promise<string[]>;
  resolveModel(model: string, policyRev: number): Promise<{ id: `${string}/${string}`; url: string; apiKey: string; api: "chat" }>;
  close(): void;
}

interface Options {
  dataDir: string;
  generateTls(): Promise<{ certPem: string; keyPem: string }>;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

const restoreLock = ".restore-lock.sqlite";
const settings = "personal-node.sqlite";
const databases = ["ledger.sqlite", "mastra.sqlite"];
const entries = [restoreLock, "personal", settings, ...databases];
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const unavailable = (): never => failPersonal("storage/unavailable");

function checkParents(dir: string, personal: boolean) {
  for (let p = dirname(resolve(dir)); dirname(p) !== p; p = dirname(p)) {
    if (present(join(p, settings)) || present(join(p, "personal", "identity.json"))
      || (personal && [restoreLock, ...databases].some(name => present(join(p, name))))) unavailable();
  }
}

/** Check before the managed process creates a signing key or opens a business database. */
export function assertManagedDataDir(dataDir: string): void {
  checkParents(dataDir, false);
  if ([settings, "personal", "personal.sqlite", "personal-checkpoint.sqlite"].some(name => present(join(dataDir, name)))) {
    unavailable();
  }
}

/** Called with the restore lock held. Catch a detached personal history even when its key directory is absent. */
export function assertManagedDatabases(dataDir: string, ledgerDbPath?: string): void {
  assertManagedDataDir(dataDir);
  const paths = databases.map(name => join(dataDir, name));
  if (ledgerDbPath && ledgerDbPath !== ":memory:") paths.push(ledgerDbPath);
  for (const path of new Set(paths)) {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) continue;
    if (!file.isFile() || file.nlink !== 1) unavailable();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='cetus_personal_owner'").get()) unavailable();
    } finally { db.close(); }
  }
}

// Use the same empty SQLite lock inode as deploy/bot-runtime/restore-point.mjs. Never unlink or truncate it.
function acquire(dir: string, personal: boolean) {
  const path = join(dir, restoreLock);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.size !== 0 || info.nlink !== 1)) unavailable();
  if (!info) closeSync(openSync(path, "wx", 0o600));
  const lock = new DatabaseSync(path);
  try {
    lock.exec("PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY");
    lock.exec(personal ? "BEGIN EXCLUSIVE" : "BEGIN; SELECT COUNT(*) FROM sqlite_schema");
    return lock;
  } catch {
    lock.close();
    return unavailable();
  }
}

/** Direct managed startup can race personal initialization before there is a ledger. */
export function openManagedLedger<T>(dataDir: string, open: () => T, ledgerDbPath?: string): T {
  assertManagedDataDir(dataDir);
  const lock = acquire(dataDir, false);
  try {
    assertManagedDatabases(dataDir, ledgerDbPath);
    return open();
  } finally { lock.close(); }
}

function stamp(path: string, directory = false) {
  const file = lstatSync(path, { bigint: true });
  if (directory ? !file.isDirectory() : !file.isFile() || file.nlink !== 1n) unavailable();
  // The managed restore tool can leave an empty, owner-writable 0644 lock in an otherwise private directory.
  const denied = basename(path) === restoreLock ? 0o022n : 0o077n;
  if (process.platform !== "win32" && ((file.mode & denied) !== 0n || file.uid !== BigInt(process.geteuid!()))) unavailable();
  return `${file.dev}:${file.ino}:${file.birthtimeNs}`;
}

function layout(dir: string) {
  const names = readdirSync(dir);
  if (names.every(name => name === restoreLock)) return "empty";
  const files = new Set(entries);
  for (const name of [settings, ...databases]) {
    for (const suffix of ["-journal", "-wal", "-shm"]) files.add(name + suffix);
  }
  if (entries.some(name => !names.includes(name)) || names.some(name => !files.has(name))) unavailable();
  for (const name of names) stamp(join(dir, name), name === "personal");
  return "existing";
}

function listenerSelection(value: unknown): PersonalListenerSelection {
  try {
    const selection = JSON.parse(platformCanonicalJson(value));
    if (platformExact(selection, {
      host: v => typeof v === "string" && isPersonalLanHost(v),
      port: v => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535,
      fingerprint: isPersonalKey,
    })) return Object.freeze(selection);
  } catch { /* Only expose a fixed error. */ }
  failPersonal("protocol/args-invalid");
}

type RecordData = {
  schema: 1; mode: "personal"; nodeId: string; ownerId: string; botId: string;
  config: PersonalBotConfig | null; listener: PersonalListenerSelection | null;
};
const proof = (text: string) => `cetus/personal/bot-node/v1\n${text}`;

function readRecord(db: DatabaseSync, keys: PersonalKeys): RecordData {
  const row = db.prepare("SELECT payload, signature FROM node WHERE id=1").get();
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: keys.identity.signKey } });
  if (!row || typeof row.payload !== "string" || typeof row.signature !== "string"
    || !verify(null, Buffer.from(proof(row.payload)), publicKey, Buffer.from(row.signature, "base64url"))) return unavailable();
  const value: RecordData = JSON.parse(row.payload);
  if (platformCanonicalJson(value) !== row.payload || !platformExact(value, {
    schema: v => v === 1, mode: v => v === "personal", nodeId: v => v === keys.identity.targetId,
    ownerId: v => v === keys.ownerRef, botId: isBotId, config: () => true, listener: () => true,
  })) unavailable();
  if (value.listener !== null) value.listener = listenerSelection(value.listener);
  if (value.config !== null) {
    const { policyRev, definitionRev, ...input } = value.config;
    if (!Number.isSafeInteger(policyRev) || !Number.isSafeInteger(definitionRev) || definitionRev < 1 || policyRev < definitionRev) unavailable();
    value.config = Object.freeze({ ...parsePersonalModel(input), definitionRev, policyRev });
  }
  return value;
}

function save(db: DatabaseSync, keys: PersonalKeys, record: RecordData) {
  const payload = platformCanonicalJson(record);
  db.prepare("INSERT OR REPLACE INTO node VALUES(1,?,?)").run(payload, keys.sign(proof(payload)));
}

function initialize(db: DatabaseSync, dataDir: string, keys: PersonalKeys, create: boolean) {
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL");
  if (create) {
    db.exec("CREATE TABLE node(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL, signature TEXT NOT NULL) STRICT");
    save(db, keys, { schema: 1, mode: "personal", nodeId: keys.identity.targetId, ownerId: keys.ownerRef,
      botId: `bp_${randomBytes(16).toString("hex")}`, config: null, listener: null });
  }
  const record = readRecord(db, keys);
  for (const role of databases) {
    const path = join(dataDir, role);
    const digest = personalHash({ role, identity: keys.identity, ownerId: record.ownerId, botId: record.botId });
    const history = new DatabaseSync(path, { readOnly: !create });
    try {
      history.exec("PRAGMA trusted_schema=OFF");
      if (create) {
        history.exec("CREATE TABLE cetus_personal_owner(id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL) STRICT");
        history.prepare("INSERT INTO cetus_personal_owner VALUES(1,?)").run(digest);
      }
      if (history.prepare("SELECT digest FROM cetus_personal_owner WHERE id=1").get()?.digest !== digest) unavailable();
    } finally { history.close(); }
  }
  return record;
}

/** A separate local authority. Opening an existing node never contacts the provider. */
export async function openPersonalNode(options: Options): Promise<PersonalNode> {
  let lock: DatabaseSync | undefined;
  let db: DatabaseSync | undefined;
  let keys: PersonalKeys | undefined;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    try { keys?.store.close(); } finally {
      try { db?.close(); } finally { lock?.close(); }
    }
  }
  try {
    if (!options.dataDir.trim()) unavailable();
    const dataDir = resolve(options.dataDir);
    if (dirname(dataDir) === dataDir) unavailable();
    checkParents(dataDir, true);
    let ancestor = dataDir;
    while (!present(ancestor) && ancestor !== dirname(ancestor)) ancestor = dirname(ancestor);
    if (realpathSync.native(ancestor) !== ancestor) unavailable();
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (realpathSync.native(dataDir) !== dataDir) unavailable();
    const root = stamp(dataDir, true);
    const initial = layout(dataDir);
    lock = acquire(dataDir, true);
    const lockId = stamp(join(dataDir, restoreLock));
    const checkLock = () => {
      if (closed || root !== stamp(dataDir, true) || lockId !== stamp(join(dataDir, restoreLock))
        || present(join(dataDir, ".restore-lock")) || present(join(dataDir, ".restore-journal.json"))) unavailable();
    };
    checkLock();
    if (layout(dataDir) !== initial) unavailable();
    const create = initial === "empty";
    const { personalKeys } = await import("@dsh-mobile/protocol/personal-network");
    const keyDir = join(dataDir, "personal");
    checkLock();
    if (layout(dataDir) !== initial) unavailable();
    keys = await personalKeys(keyDir, "bot", async () => {
      if (!create) return unavailable();
      const tls = await options.generateTls();
      checkLock();
      if (layout(dataDir) !== "empty") unavailable();
      return tls;
    });
    checkLock();
    if (create) for (const name of [settings, ...databases]) closeSync(openSync(join(dataDir, name), "wx", 0o600));
    db = new DatabaseSync(join(dataDir, settings));
    let record = initialize(db, dataDir, keys, create);
    const files = [settings, ...databases, "personal/identity.json"].map(name => join(dataDir, name));
    const ids = files.map(path => stamp(path));
    const identity = stamp(keyDir, true);
    const keyStamp = lstatSync(files[3], { bigint: true }).ctimeNs;
    const { nodeId, ownerId, botId } = record;
    const activeKeys = keys;
    const database = db;
    const request = options.fetch ?? fetch;
    const env = options.env ?? process.env;
    let blocked = false;
    function recheck(policyRev?: number) {
      if (blocked) unavailable();
      try {
        checkLock();
        if (stamp(keyDir, true) !== identity || files.some((path, i) => ids[i] !== stamp(path))
          || lstatSync(files[3], { bigint: true }).ctimeNs !== keyStamp) unavailable();
      } catch {
        // Keep the lease until the caller has drained the chat engine and closed both databases.
        blocked = true;
        unavailable();
      }
      if (policyRev !== undefined && policyRev !== record.config?.policyRev) failPersonal("permission/denied");
    }
    function commit(next: RecordData) {
      recheck();
      try { save(database, activeKeys, next); } catch { blocked = true; unavailable(); }
      record = next;
    }
    function configuration() {
      recheck();
      return record.config ?? failPersonal("authority/unavailable");
    }
    async function inspect(policyRev: number) {
      if (!Number.isSafeInteger(policyRev) || policyRev < 1) failPersonal("permission/denied");
      recheck(policyRev);
      const result = await inspectPersonalModels(configuration(), request, env);
      recheck(policyRev);
      return result;
    }
    recheck();
    const node: PersonalNode = {
      dataDir, nodeId, ownerId, botId, mainThreadId: botMainThreadId(botId, ownerId),
      get keys() { recheck(); return activeKeys; },
      get config() { return configuration(); },
      get ready() { recheck(); return record.config !== null; },
      get listener() { recheck(); return record.listener ?? undefined; },
      rememberListener(value) { commit({ ...record, listener: value === undefined ? null : listenerSelection(value) }); },
      recheck, close,
      async configure(input, expectedRev = 0) {
        const current = () => {
          recheck();
          if ((record.config?.policyRev ?? 0) !== expectedRev || !Number.isSafeInteger(expectedRev + 1)) failPersonal("operation/conflict");
        };
        current();
        const policy = parsePersonalModel(input);
        await inspectPersonalModels(policy, request, env);
        current();
        const definitionRev = (record.config?.definitionRev ?? 0) + Number(record.config?.name !== policy.name);
        const config = Object.freeze({ ...policy, definitionRev, policyRev: expectedRev + 1 });
        commit({ ...record, config });
        return config;
      },
      async models(policyRev) {
        const { models } = await inspect(policyRev);
        recheck(policyRev);
        return models;
      },
      async resolveModel(model, policyRev) {
        const config = configuration();
        if (!config.allowedModels.includes(model)) failPersonal("turn/model-not-allowed");
        const { models, apiKey } = await inspect(policyRev);
        recheck(policyRev);
        if (!models.includes(model)) failPersonal("turn/model-not-allowed");
        return { id: model as `${string}/${string}`, url: config.baseUrl, apiKey, api: "chat" };
      },
    };
    Object.defineProperty(node, "keys", { enumerable: false });
    return Object.freeze(node);
  } catch {
    close();
    return unavailable();
  }
}
