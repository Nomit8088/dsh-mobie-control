import type { DatabaseSync } from "node:sqlite";
import { BOT_MEMORY_MAX_CONTENT, BotError, type BotMemoryCategory, type BotMemoryItem } from "@dsh-mobile/protocol";
import {
  BotMemoryStore,
  spaceMemoryPartition,
  type MemoryPromptSelection,
  type MemoryUpsertResult,
} from "./memory-store.ts";
import { redactTransferText } from "./space-transfer.ts";

/**
 * P7 space memories live in their own physical tables. The legacy L1/L2 tables (`account_memories`,
 * `bot_memories`) are left untouched and are never read while a turn is routed through spaces, so
 * existing records stay unclassified until the owner moves them explicitly.
 *
 * - `space_global_memories`: global preferences, one partition per account. Each row needs evidence.
 * - `space_memories`: space memories, partitioned by `(accountId, botId, spaceId)`.
 */
export const SPACE_MEMORY_TABLES = { account: "space_global_memories", bot: "space_memories" } as const;

export type SpaceMemoryLevel = "global" | "space";
export type GlobalEvidenceKind = "user_message" | "owner_classify";

export interface SpaceMemoryView {
  readonly accountId: string;
  readonly botId: string;
  /** `null` for unassigned and legacy topics: only global preferences are visible. */
  readonly spaceId: string | null;
  /** The Bot's memory inheritance switch. Global preferences require it. */
  readonly includeGlobal: boolean;
}

const GLOBAL_REQUEST_PATTERNS: readonly RegExp[] = [
  // 「所有对话都用中文」「全部会话一律简洁」; 「所有对话框…」「所有对话记录在哪」 do not match.
  /(?:所有|全部|任何|每个|一切)的?(?:对话|会话|聊天)(?:里|中|内|上)?(?:都|一律|统一|始终|总是|默认)/,
  // 「以后所有对话用中文」「从现在起在全部聊天里…」
  /(?:以后|今后|从今以后|从现在起|往后)[^。！？!?\n]{0,12}(?:所有|全部|任何|每个)的?(?:对话|会话|聊天)(?!框|记录|列表|窗口)/,
  // Explicit promotion wording only; a bare 「全局」 (变量、搜索…) is not a request.
  /(?:设为|设置为|设成|记为|记成|存为|保存为|作为)全局(?:偏好|设置)?|全局生效/,
  /\b(?:in|for|across)\s+(?:all|every)\s+(?:of\s+my\s+)?(?:conversations?|chats?)\b/i,
  /\b(?:global(?:ly)?\s+preference|apply\s+(?:this\s+|it\s+)?globally)\b/i,
];

/** Categories a global item may use; anything else stays a space memory. */
export const GLOBAL_MEMORY_CATEGORIES: readonly BotMemoryCategory[] = ["preference", "rule"];

function normalizedRequest(userText: string): string {
  // Newlines stay: they separate clauses. Other controls, format and default-ignorable characters go.
  return userText.normalize("NFKC").replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]|\p{Cf}|\p{Default_Ignorable_Code_Point}/gu, "");
}

/**
 * True only when the user's own message explicitly asks for a preference that applies everywhere,
 * e.g. 「以后所有对话都用中文」. 「以后 Kingeye 优先用 Mac mini」 stays a space preference.
 * The text must come from the persisted human message, never from tool arguments.
 */
export function isExplicitGlobalRequest(userText: string): boolean {
  return explicitGlobalClause(userText) !== null;
}

/**
 * Clause boundaries: sentence and clause punctuation (NFKC has already mapped full-width forms),
 * newlines, and connectives that usually start a separate statement.
 */
const CLAUSE_BOUNDARY =
  /[。！？!?；;\n，,、]|另外|此外|还有|并且|而且|同时|顺便|顺带|对了|以及|然后|\b(?:and|also|plus|besides|additionally|btw|by\s+the\s+way)\b/iu;

/**
 * Signs that a clause states a fact (hosts, accounts, places, 「X 是 Y」) rather than a preference.
 * Checked on the clause with the global request wording removed; a match means nothing is stored.
 */
const FACT_MARKERS: readonly RegExp[] = [
  /(?<![都就总也还要]|\u0000\s*)是|叫做|位于|地址|密码|口令|令牌|密钥|账号|帐号|账户|主机|服务器|发布机|机器|端口|路径|目录|仓库|数据库|域名|网址|链接|电话|手机号|邮箱|客户/u,
  /\b(?:is|are|was|were|ip|host|server|password|token|address|port|path|repo|database|db)\b/i,
];

/** Global clauses are short wording such as 「以后所有对话都用中文」; longer text likely carries more. */
const GLOBAL_CLAUSE_MAX = 120;

/** True when the clause holds content that must not leave the space with a global preference. */
function carriesFacts(clause: string): boolean {
  let rest = clause;
  // The removed request wording leaves U+0000, so 「所有对话都是中文」 keeps its modal 「是」.
  for (const pattern of GLOBAL_REQUEST_PATTERNS) rest = rest.replace(pattern, "\u0000");
  if (FACT_MARKERS.some(pattern => pattern.test(rest))) return true;
  // In Chinese wording, two or more Latin words beside the request usually name things (「Kingeye 用 Mac mini」).
  if (/\p{Script=Han}/u.test(clause) && (rest.match(/[A-Za-z][A-Za-z0-9_.-]*/g)?.length ?? 0) > 1) return true;
  // Anything transfer redaction would remove (links, hosts, addresses, paths, secrets, code, IDs).
  return /\[(?:[a-z]+ removed|code)\]/.test(redactTransferText(clause));
}

/**
 * The user's own clause that asks for the global preference. A global item created from a chat turn
 * stores exactly this wording; the model only proposes the promotion. The message is split at
 * sentence and clause punctuation and connectives (「另外」「还有」「and」…), and only the clause
 * matching the global request is kept. When that clause still carries facts or is too long to be a
 * plain preference, the result is `null` and no global item is stored.
 */
export function explicitGlobalClause(userText: string): string | null {
  if (typeof userText !== "string") return null;
  const text = normalizedRequest(userText);
  for (const part of text.split(CLAUSE_BOUNDARY)) {
    const clause = part.replace(/\s+/g, " ").trim();
    if (!clause || !GLOBAL_REQUEST_PATTERNS.some(pattern => pattern.test(clause))) continue;
    if (clause.length > Math.min(GLOBAL_CLAUSE_MAX, BOT_MEMORY_MAX_CONTENT) || carriesFacts(clause)) return null;
    return clause;
  }
  return null;
}

interface EvidenceRow { memory_id: string; account_id: string; kind: GlobalEvidenceKind; source_id: string; created_at: number }

export class BotSpaceMemory {
  readonly store: BotMemoryStore;
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.store = new BotMemoryStore(db, { tables: SPACE_MEMORY_TABLES });
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS space_global_evidence (
        memory_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('user_message', 'owner_classify')),
        source_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
    `);
  }

  static partition(botId: string, spaceId: string): string {
    return spaceMemoryPartition(botId, spaceId);
  }

  search(view: SpaceMemoryView, query: string, options: { readonly category?: BotMemoryCategory; readonly limit?: number; readonly scope?: "account" | "bot" | "all" } = {}): BotMemoryItem[] {
    const scope = options.scope ?? "all";
    if (view.spaceId === null) {
      if (scope === "bot" || !view.includeGlobal) return [];
      return this.store.search({ scope: "account", accountId: view.accountId, query, category: options.category, limit: options.limit, includeAccountScope: true })
        .filter(item => this.hasEvidence(view.accountId, item.memoryId));
    }
    return this.store.search({
      scope,
      accountId: view.accountId,
      botId: spaceMemoryPartition(view.botId, view.spaceId),
      query,
      category: options.category,
      limit: options.limit,
      includeAccountScope: view.includeGlobal,
    }).filter(item => item.scope === "bot" || this.hasEvidence(view.accountId, item.memoryId));
  }

  selectForPrompt(view: SpaceMemoryView, queryText: string, budgets: { readonly pinnedBudgetTokens?: number; readonly recallTopK?: number } = {}): MemoryPromptSelection {
    if (view.spaceId === null) {
      // No space: pick only evidenced global preferences, through a partition that can never hold rows.
      const selection = this.store.selectForPrompt({
        botId: "\u0000none", accountId: view.accountId, queryText, inheritAccountMemory: view.includeGlobal, ...budgets,
      });
      const keep = (items: readonly BotMemoryItem[]) => items.filter(item => item.scope === "account" && this.hasEvidence(view.accountId, item.memoryId));
      return { accountPinned: keep(selection.accountPinned), accountRecalled: keep(selection.accountRecalled), botPinned: [], botRecalled: [] };
    }
    const selection = this.store.selectForPrompt({
      botId: spaceMemoryPartition(view.botId, view.spaceId),
      accountId: view.accountId,
      queryText,
      inheritAccountMemory: view.includeGlobal,
      ...budgets,
    });
    const keep = (items: readonly BotMemoryItem[]) => items.filter(item => this.hasEvidence(view.accountId, item.memoryId));
    return { ...selection, accountPinned: keep(selection.accountPinned), accountRecalled: keep(selection.accountRecalled) };
  }

  /** Visible item by ID for update or delete: the current space's item, or an evidenced global item. */
  getVisible(view: SpaceMemoryView, level: SpaceMemoryLevel, memoryId: string): BotMemoryItem | null {
    if (level === "global") {
      if (!view.includeGlobal || !this.hasEvidence(view.accountId, memoryId)) return null;
      return this.store.getById("account", view.accountId, memoryId);
    }
    if (view.spaceId === null) return null;
    return this.store.getById("bot", view.accountId, memoryId, spaceMemoryPartition(view.botId, view.spaceId));
  }

  saveSpace(view: SpaceMemoryView, input: {
    readonly memoryId?: string;
    readonly category?: BotMemoryCategory;
    readonly key?: string;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly source?: "tool" | "auto" | "explicit";
    readonly actor: "user" | "ai";
    readonly maxPerScope?: number;
    readonly now?: number;
  }): MemoryUpsertResult {
    if (view.spaceId === null) throw new BotError("permission/denied", "scope/denied: no space for this topic");
    return this.store.upsert({ ...input, scope: "bot", accountId: view.accountId, botId: spaceMemoryPartition(view.botId, view.spaceId) });
  }

  /**
   * Creates or updates a global preference. Allowed only with evidence: the persisted user message
   * of this turn explicitly asking for a global preference, or an owner-initiated classification.
   */
  saveGlobal(accountId: string, input: {
    readonly memoryId?: string;
    readonly category?: BotMemoryCategory;
    readonly key?: string;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly actor: "user" | "ai";
    readonly maxPerScope?: number;
    readonly now?: number;
  }, evidence: { readonly kind: "user_message"; readonly sourceId: string; readonly userText: string } | { readonly kind: "owner_classify"; readonly sourceId: string }): MemoryUpsertResult {
    const clause = evidence.kind === "user_message" ? explicitGlobalClause(evidence.userText) : null;
    if (!evidence.sourceId || (evidence.kind === "user_message" && clause === null)) {
      throw new BotError("permission/denied", "scope/denied: global preference requires an explicit request");
    }
    if (input.category !== undefined && !GLOBAL_MEMORY_CATEGORIES.includes(input.category)) {
      throw new BotError("permission/denied", "scope/denied: global items are preferences or rules");
    }
    if (input.memoryId && !this.hasEvidence(accountId, input.memoryId) && this.store.getById("account", accountId, input.memoryId)) {
      throw new BotError("permission/denied", "scope/denied");
    }
    const { actor, ...rest } = input;
    // From a chat turn the stored text is the user's own sentence, not model-written content.
    const content = clause ?? input.content;
    // The memory store runs its own transaction; evidence is written right after and undone on failure.
    const result = this.store.upsert({ ...rest, content, category: input.category ?? "preference", actor, scope: "account", accountId,
      source: actor === "user" ? "explicit" : "tool" });
    try {
      this.#db.prepare(`
        INSERT INTO space_global_evidence (memory_id, account_id, kind, source_id, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(memory_id) DO UPDATE SET kind = excluded.kind, source_id = excluded.source_id
      `).run(result.item.memoryId, accountId, evidence.kind, evidence.sourceId, input.now ?? Date.now());
    } catch (error) {
      if (result.created) this.store.delete({ scope: "account", accountId, memoryId: result.item.memoryId, actor: "user" });
      throw error;
    }
    return result;
  }

  evidence(accountId: string, memoryId: string): { kind: GlobalEvidenceKind; sourceId: string; createdAt: number } | null {
    const row = this.#db.prepare("SELECT * FROM space_global_evidence WHERE memory_id = ? AND account_id = ?")
      .get(memoryId, accountId) as EvidenceRow | undefined;
    return row ? { kind: row.kind, sourceId: row.source_id, createdAt: row.created_at } : null;
  }

  hasEvidence(accountId: string, memoryId: string): boolean {
    return this.evidence(accountId, memoryId) !== null;
  }

  deleteVisible(view: SpaceMemoryView, level: SpaceMemoryLevel, memoryId: string, actor: "user" | "ai") {
    if (!this.getVisible(view, level, memoryId)) return { deleted: false } as const;
    if (level === "global") {
      const result = this.store.delete({ scope: "account", accountId: view.accountId, memoryId, actor });
      if (result.deleted) this.#db.prepare("DELETE FROM space_global_evidence WHERE memory_id = ? AND account_id = ?").run(memoryId, view.accountId);
      return result;
    }
    return this.store.delete({ scope: "bot", accountId: view.accountId, botId: spaceMemoryPartition(view.botId, view.spaceId!), memoryId, actor });
  }

  /** Deletes the space memories of one Bot for an account, across all spaces. Global items are kept. */
  purgeBot(botId: string, accountId: string): number {
    const rows = this.#db.prepare(`SELECT DISTINCT bot_id FROM ${SPACE_MEMORY_TABLES.bot} WHERE account_id = ? AND substr(bot_id, 1, ?) = ?`)
      .all(accountId, botId.length + 1, `${botId}\u001f`) as Array<{ bot_id: string }>;
    let removed = 0;
    for (const row of rows) removed += this.store.purgeBotMemories(row.bot_id, accountId);
    return removed;
  }

  purgeAccount(accountId: string): number {
    const removed = this.store.purgeAccountMemories(accountId);
    this.#db.prepare("DELETE FROM space_global_evidence WHERE account_id = ?").run(accountId);
    return removed;
  }
}
