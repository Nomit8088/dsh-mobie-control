import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_KNOWLEDGE_MAX_LIBRARIES, BotError, isBotSpaceId, parseBotKnowledgeRpcArgs,
  type BotKnowledgeCatalogItem, type BotKnowledgeRpcArgsMap,
} from "@dsh-mobile/protocol";
import { repositoryKey } from "./app-connections.ts";
import type { KnowledgeBinding } from "./knowledge-scope.ts";
import type { BotKnowledgeServiceOptions, KnowledgeNodeConfig, KnowledgeObsidianLibraryConfig } from "./knowledge-service.ts";
import { validateObsidianRemote } from "./obsidian-git.ts";
import { pathKey, vaultPathParts } from "./obsidian-vault-fs.ts";

export type KnowledgeCatalogScope = Pick<KnowledgeBinding, "platformId" | "nodeId" | "accountId" | "botId">;
type Account = Omit<KnowledgeCatalogScope, "botId">;
type GitConfig = KnowledgeObsidianLibraryConfig & { readonly token?: string };
interface Entry {
  item: BotKnowledgeCatalogItem;
  remoteUrl?: string;
  token?: string;
  intranet?: boolean;
}
interface Row {
  library_id: string;
  kind: "library" | "managed" | "default";
  revision: number;
  repository: string | null;
  sealed: Uint8Array;
}

const owner = "platform_id = ? AND node_id = ? AND account_id = ? AND bot_id = ?";
const denied = () => new BotError("permission/denied", "scope/denied");
const conflict = () => new BotError("permission/denied", "knowledge/conflict");
const initial = { mode: "read", autoSync: false, suggest: false, revision: 1 } as const;

function coordinates(scope: KnowledgeCatalogScope) {
  const ids = [scope.platformId, scope.nodeId, scope.accountId, scope.botId];
  if (ids.some(id => typeof id !== "string" || !id || id.length > 256 || id.trim() !== id || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(id))) throw denied();
  return ids;
}

function aad(scope: KnowledgeCatalogScope, row: Omit<Row, "sealed">) {
  return Buffer.from(JSON.stringify(["cetus-knowledge-catalog-v1", ...coordinates(scope), row.library_id,
    row.kind, row.revision, row.repository]));
}

/** Owner metadata only. Registration grants no space access and never starts a clone or OAuth flow. */
export class KnowledgeCatalog {
  readonly #db: DatabaseSync;
  readonly #key: Buffer;
  readonly #config: KnowledgeNodeConfig;
  readonly #legacy: BotKnowledgeServiceOptions["legacy"];
  readonly #statics = new Map<string, KnowledgeObsidianLibraryConfig>();
  readonly #protected = new Set<string>();

  constructor(options: Pick<BotKnowledgeServiceOptions, "db" | "key" | "legacy"> & { config: KnowledgeNodeConfig }) {
    if (options.key.byteLength !== 32) throw new Error("knowledge catalog requires a 32-byte encryption key");
    this.#key = Buffer.from(options.key);
    this.#db = options.db;
    this.#config = options.config;
    this.#legacy = options.legacy;
    for (const library of options.config.obsidian?.libraries ?? []) {
      this.#statics.set(library.libraryId, library);
      this.#protected.add(repositoryKey(library.remoteUrl));
    }
    this.#db.exec(`CREATE TABLE IF NOT EXISTS knowledge_catalog (
      platform_id TEXT NOT NULL, node_id TEXT NOT NULL, account_id TEXT NOT NULL, bot_id TEXT NOT NULL,
      library_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('library', 'managed', 'default')),
      revision INTEGER NOT NULL CHECK (revision > 0), repository TEXT UNIQUE, sealed BLOB NOT NULL,
      PRIMARY KEY (platform_id, node_id, account_id, bot_id, library_id)
    ) STRICT`);
  }

  // The legacy connector is account-wide. A second Bot of the same account must not bypass its guard.
  #repository(scope: Account, url: string) {
    return createHmac("sha256", this.#key).update(JSON.stringify(["cetus-knowledge-repository-v1",
      scope.platformId, scope.nodeId, scope.accountId, repositoryKey(url)])).digest("hex");
  }

  hasGitTarget(scope: Account, remoteUrl: string): boolean {
    return Boolean(this.#db.prepare("SELECT 1 FROM knowledge_catalog WHERE repository = ?").get(this.#repository(scope, remoteUrl)));
  }

  #row(scope: KnowledgeCatalogScope, libraryId: string) {
    return this.#db.prepare(`SELECT * FROM knowledge_catalog WHERE ${owner} AND library_id = ?`)
      .get(...coordinates(scope), libraryId) as Row | undefined;
  }

  #open<T>(scope: KnowledgeCatalogScope, row: Row): T {
    try {
      const bytes = row.sealed;
      const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
      decipher.setAAD(aad(scope, row));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try { return JSON.parse(plaintext.toString("utf8")) as T; }
      finally { plaintext.fill(0); }
    } catch { throw denied(); }
  }

  #save(scope: KnowledgeCatalogScope, value: Entry | string, previous?: Row) {
    // The empty ID is reserved for the owner's default, never a valid library ID.
    const row: Omit<Row, "sealed"> = typeof value === "string"
      ? { library_id: "", kind: "default", revision: (previous?.revision ?? 0) + 1, repository: null }
      : { library_id: value.item.libraryId, kind: value.item.managed ? "managed" : "library", revision: value.item.revision,
          repository: !value.item.managed && value.remoteUrl ? this.#repository(scope, value.remoteUrl) : null };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(aad(scope, row));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    const ids = coordinates(scope);
    const result = previous
      ? this.#db.prepare(`UPDATE knowledge_catalog SET revision = ?, sealed = ? WHERE ${owner}
          AND library_id = ? AND kind = ? AND revision = ?`).run(row.revision, sealed, ...ids, row.library_id, row.kind, previous.revision)
      : this.#db.prepare(`INSERT OR IGNORE INTO knowledge_catalog
          (platform_id, node_id, account_id, bot_id, library_id, kind, revision, repository, sealed)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? != 'library' OR
          (SELECT count(*) FROM knowledge_catalog WHERE ${owner} AND kind = 'library') < ?`)
        .run(...ids, row.library_id, row.kind, row.revision, row.repository, sealed, row.kind, ...ids, BOT_KNOWLEDGE_MAX_LIBRARIES);
    if (result.changes !== 1) throw conflict();
  }

  #entry(scope: KnowledgeCatalogScope, libraryId: string, row?: Row): Entry | undefined {
    if (!this.#config.enabled || !isBotSpaceId(libraryId)) return;
    const managed = this.#statics.get(libraryId);
    if (managed) {
      if (!managed.accountIds.includes(scope.accountId) || (managed.botIds && !managed.botIds.includes(scope.botId))) return;
      const { remoteUrl, branch, notesSubdir } = managed;
      const saved = row?.kind === "managed" && this.#open<Entry>(scope, row);
      // A replacement repository under an old operator ID must not inherit a previous write preference.
      if (saved && saved.remoteUrl === remoteUrl && saved.item.branch === branch && saved.item.notesSubdir === notesSubdir) return saved;
      return { remoteUrl, item: { ...initial, libraryId, label: libraryId, provider: "obsidian", managed: true,
        revision: (row?.revision ?? 0) + 1, branch, ...(notesSubdir ? { notesSubdir } : {}) } };
    }
    if (row?.kind !== "library") return;
    const entry = this.#open<Entry>(scope, row);
    if (entry.remoteUrl && this.#protected.has(repositoryKey(entry.remoteUrl))) return;
    return entry;
  }

  list(scope: KnowledgeCatalogScope): BotKnowledgeCatalogItem[] {
    const rows = this.#db.prepare(`SELECT * FROM knowledge_catalog WHERE ${owner} AND kind != 'default' ORDER BY rowid`)
      .all(...coordinates(scope)) as unknown as Row[];
    const byId = new Map(rows.map(row => [row.library_id, row]));
    const items: BotKnowledgeCatalogItem[] = [];
    for (const id of new Set([...this.#statics.keys(), ...byId.keys()])) {
      const entry = this.#entry(scope, id, byId.get(id));
      if (entry) items.push(entry.item);
    }
    return items;
  }

  get(scope: KnowledgeCatalogScope, libraryId: string): BotKnowledgeCatalogItem | undefined {
    return this.#entry(scope, libraryId, this.#row(scope, libraryId))?.item;
  }

  git(scope: KnowledgeCatalogScope, libraryId: string): GitConfig | undefined {
    const entry = this.#entry(scope, libraryId, this.#row(scope, libraryId));
    if (!entry?.remoteUrl || !entry.item.branch) return;
    if (entry.item.managed) return this.#statics.get(libraryId);
    return { libraryId, accountIds: [scope.accountId], botIds: [scope.botId], remoteUrl: entry.remoteUrl, branch: entry.item.branch,
      ...(entry.item.notesSubdir ? { notesSubdir: entry.item.notesSubdir } : {}), ...(entry.token ? { token: entry.token } : {}),
      ...(entry.intranet ? { intranet: true } : {}) };
  }

  async register(scope: KnowledgeCatalogScope, input: BotKnowledgeRpcArgsMap["bot/knowledge/register"]): Promise<BotKnowledgeCatalogItem> {
    const args = parseBotKnowledgeRpcArgs("bot/knowledge/register", input);
    if (!args) throw new BotError("protocol/args-invalid");
    if (!this.#config.enabled || (args.provider === "notion" && !this.#config.notion)) throw new BotError("capability/unavailable");
    const libraryId = `lib_${randomUUID()}`;
    const base = { ...initial, libraryId, provider: args.provider, label: args.label, managed: false };
    if (args.provider === "notion") {
      this.#save(scope, { item: base });
      return base;
    }
    const { remoteUrl, branch, notesSubdir, token, intranet } = args;
    try {
      // Syntax only. Resolution and IP pinning run again on every attachment.
      validateObsidianRemote({ url: remoteUrl, branch, pinnedIp: "192.0.2.1" });
      if (notesSubdir && pathKey(vaultPathParts(notesSubdir)[0]!) === ".cetus-conflicts") throw new Error();
    } catch { throw new BotError("protocol/args-invalid"); }
    if (this.#protected.has(repositoryKey(remoteUrl))) throw conflict();
    this.#legacy.assertKnowledgeGitAvailable?.(remoteUrl, scope.accountId);
    const item = { ...base, branch, ...(notesSubdir ? { notesSubdir } : {}) };
    this.#save(scope, { item, remoteUrl, token, intranet });
    return item;
  }

  settings(scope: KnowledgeCatalogScope, input: BotKnowledgeRpcArgsMap["bot/knowledge/settings"]): BotKnowledgeCatalogItem {
    const args = parseBotKnowledgeRpcArgs("bot/knowledge/settings", input);
    if (!args) throw new BotError("protocol/args-invalid");
    const { libraryId, expectedRevision, mode, autoSync, suggest } = args;
    const row = this.#row(scope, libraryId);
    const entry = this.#entry(scope, libraryId, row);
    if (!entry) throw denied();
    if (entry.item.revision !== expectedRevision) throw conflict();
    if ((entry.item.managed && mode === "bot") || (entry.item.provider === "notion" && (mode === "dsh" || autoSync))) throw denied();
    const item = { ...entry.item, mode, autoSync, suggest, revision: expectedRevision + 1 };
    this.#save(scope, { ...entry, item }, row);
    return item;
  }

  disconnect(scope: KnowledgeCatalogScope, libraryId: string): void {
    if (!this.#config.enabled || this.#statics.has(libraryId)) throw denied();
    const result = this.#db.prepare(`DELETE FROM knowledge_catalog WHERE ${owner} AND library_id = ? AND kind = 'library'`)
      .run(...coordinates(scope), libraryId);
    if (result.changes !== 1) throw denied();
  }

  defaultSpace(scope: KnowledgeCatalogScope): string | undefined {
    const row = this.#config.enabled && this.#row(scope, "");
    return row ? this.#open<string>(scope, row) : undefined;
  }

  setDefault(scope: KnowledgeCatalogScope, id: string | null): void {
    if (!this.#config.enabled) throw denied();
    if (id === null) {
      this.#db.prepare(`DELETE FROM knowledge_catalog WHERE ${owner} AND kind = 'default'`).run(...coordinates(scope));
      return;
    }
    if (!isBotSpaceId(id)) throw new BotError("protocol/args-invalid");
    this.#save(scope, id, this.#row(scope, ""));
  }

  purge(botId: string | null, accountId: string): void {
    this.#db.prepare("DELETE FROM knowledge_catalog WHERE account_id = ? AND (? IS NULL OR bot_id = ?)").run(accountId, botId, botId);
  }
}
