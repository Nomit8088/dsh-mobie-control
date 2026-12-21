import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_GROUP_DEFAULT_CHAIN_REPLIES,
  BOT_GROUP_MAX_BOTS,
  BOT_GROUP_MAX_CHAIN_REPLIES,
  BOT_GROUP_MAX_GROUPS_PER_ACCOUNT,
  BOT_GROUP_MAX_HISTORY_LIMIT,
  BOT_GROUP_MAX_TEXT,
  BOT_GROUP_MAX_TITLE,
  BOT_GROUP_MIN_BOTS,
  BOT_MEMORY_DEFAULT_LIMIT,
  BOT_MEMORY_MAX_LIST_LIMIT,
  BOT_MEMORY_MAX_SEARCH_LIMIT,
  BotError,
  botValueCanonicalJson,
  checkBotSharedGroupPolicy,
  isBotId,
  isBotMemoryCategory,
  isBotMemoryContent,
  isBotMemoryId,
  isBotMemoryKey,
  isBotMemorySource,
  isBotMemoryTags,
  type BotGroupChainStatus,
  type BotGroupMember,
  type BotGroupMemoryItem,
  type BotGroupMessage,
  type BotGroupRecord,
  type BotMemoryCategory,
  type BotMemorySource,
  type BotSharedGroupPolicy,
} from "@dsh-mobile/protocol";
import {
  buildFts5OrQuery,
  detectMemoryInjection,
  detectMemorySecret,
  escapeSqlLike,
  extractSearchTerms,
  sanitizeMemoryContent,
} from "./memory-guard.ts";

export interface GroupCreateInput {
  readonly groupId?: string;
  readonly nodeId: string;
  readonly ownerAccountId: string;
  readonly title: string;
  readonly visibilityMode?: BotGroupRecord["visibilityMode"];
  readonly routingMode?: BotGroupRecord["routingMode"];
  readonly maxChainReplies?: number;
  readonly quotaMode?: BotGroupRecord["quotaMode"];
  readonly botIds: readonly string[];
  readonly now?: number;
}

export interface GroupUpdatePatch {
  readonly title?: string;
  readonly routingMode?: BotGroupRecord["routingMode"];
  readonly maxChainReplies?: number;
  readonly quotaMode?: BotGroupRecord["quotaMode"];
  readonly status?: Exclude<BotGroupRecord["status"], "deleted">;
  readonly botIds?: readonly string[];
  readonly now?: number;
}

export type GroupMessageInput = Omit<BotGroupMessage, "seq" | "messageId" | "createdAt"> & {
  /** Local provenance only, never serialized on the wire. */
  readonly toolFree?: boolean;
  readonly messageId?: string;
  readonly createdAt?: number;
};

export interface GroupMessagePage {
  readonly items: BotGroupMessage[];
  readonly nextSeq?: number;
  readonly hasMore: boolean;
}

export interface GroupSummaryRecord {
  readonly groupId: string;
  readonly throughSeq: number;
  readonly text: string;
  readonly updatedAt: number;
}

export interface GroupChainRecord {
  readonly groupId: string;
  readonly chainId: string;
  readonly requestId: string;
  readonly requestFingerprint: string;
  readonly triggerAccountId: string;
  readonly groupRevision: number;
  readonly userMessageId: string;
  readonly userMessageSeq: number;
  readonly status: "active" | BotGroupChainStatus;
  readonly replyCount: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GroupChainBeginInput {
  readonly groupId: string;
  readonly chainId: string;
  readonly requestId: string;
  readonly requestFingerprint: string;
  readonly expectedRevision: number;
  readonly chatOnly?: boolean;
  readonly message: Omit<GroupMessageInput, "groupId" | "chainId" | "senderKind"> & { readonly senderKind: "account" };
  readonly now?: number;
}

export type BeginGroupChainResult =
  | { readonly kind: "created"; readonly record: GroupChainRecord; readonly message: BotGroupMessage }
  | { readonly kind: "in_flight" | "settled"; readonly record: GroupChainRecord; readonly message?: BotGroupMessage }
  | { readonly kind: "conflict"; readonly record: GroupChainRecord }
  | { readonly kind: "busy"; readonly activeChainId: string };

export interface GroupMemoryWriteOptions {
  readonly groupId: string;
  readonly category?: BotMemoryCategory;
  readonly key?: string | null;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
  readonly locked?: boolean;
  readonly source?: BotMemorySource;
  readonly confidence?: number;
  readonly actor: "user" | "member" | "ai";
  readonly maxPerScope?: number;
  readonly now?: number;
}

export interface GroupMemoryUpsertInput extends GroupMemoryWriteOptions {
  readonly memoryId?: string;
  readonly content: string;
}

export interface GroupMemoryEditInput extends GroupMemoryWriteOptions {
  readonly memoryId: string;
  readonly content?: string;
}

export interface GroupMemoryUpsertResult {
  readonly item: BotGroupMemoryItem;
  readonly created: boolean;
  readonly previous?: BotGroupMemoryItem;
}

const GROUP_COLUMNS = `group_id AS groupId, node_id AS nodeId, owner_account_id AS ownerAccountId, title,
  visibility_mode AS visibilityMode, routing_mode AS routingMode, max_chain_replies AS maxChainReplies,
  quota_mode AS quotaMode, status, revision, created_at AS createdAt, updated_at AS updatedAt`;
const MEMBER_COLUMNS = `group_id AS groupId, member_kind AS memberKind, member_id AS memberId, role,
  added_by_account_id AS addedByAccountId, display_alias AS displayAlias, status, joined_at AS joinedAt, removed_at AS removedAt`;
const MESSAGE_COLUMNS = `group_id AS groupId, seq, message_id AS messageId, sender_kind AS senderKind,
  sender_id AS senderId, sender_name AS senderName, sender_avatar AS senderAvatar, chain_id AS chainId,
  turn_id AS turnId, reply_to_message_id AS replyToMessageId, mentions_json, text, metadata_json, created_at AS createdAt`;
const CHAIN_COLUMNS = `group_id AS groupId, chain_id AS chainId, request_id AS requestId,
  request_fingerprint AS requestFingerprint, trigger_account_id AS triggerAccountId, group_revision AS groupRevision,
  user_message_id AS userMessageId, user_message_seq AS userMessageSeq, status, reply_count AS replyCount,
  error_code AS errorCode, error_message AS errorMessage, created_at AS createdAt, updated_at AS updatedAt`;
const SUMMARY_COLUMNS = "group_id AS groupId, through_seq AS throughSeq, text, updated_at AS updatedAt";

type RawMember = Omit<BotGroupMember, "displayAlias" | "removedAt"> & {
  displayAlias: string | null;
  removedAt: number | null;
};
type RawMessage = Omit<BotGroupMessage, "senderAvatar" | "chainId" | "turnId" | "replyToMessageId" | "mentions" | "metadata"> & {
  senderAvatar: string | null;
  chainId: string | null;
  turnId: string | null;
  replyToMessageId: string | null;
  mentions_json: string | null;
  metadata_json: string | null;
};
type RawChain = Omit<GroupChainRecord, "errorCode" | "errorMessage"> & {
  errorCode: string | null;
  errorMessage: string | null;
};
interface RawMemory {
  group_id: string;
  memory_id: string;
  category: BotMemoryCategory;
  slot_key: string | null;
  content: string;
  tags_json: string;
  pinned: number;
  locked: number;
  source: BotMemorySource;
  confidence: number;
  created_at: number;
  updated_at: number;
}

function mapMember({ displayAlias, removedAt, ...row }: RawMember): BotGroupMember {
  return { ...row, ...(displayAlias === null ? {} : { displayAlias }), ...(removedAt === null ? {} : { removedAt }) };
}

function mapMessage({ senderAvatar, chainId, turnId, replyToMessageId, mentions_json, metadata_json, ...row }: RawMessage): BotGroupMessage {
  return {
    ...row,
    ...(senderAvatar === null ? {} : { senderAvatar }),
    ...(chainId === null ? {} : { chainId }),
    ...(turnId === null ? {} : { turnId }),
    ...(replyToMessageId === null ? {} : { replyToMessageId }),
    ...(mentions_json === null ? {} : { mentions: JSON.parse(mentions_json) }),
    ...(metadata_json === null ? {} : { metadata: JSON.parse(metadata_json) }),
  };
}

function mapChain({ errorCode, errorMessage, ...row }: RawChain): GroupChainRecord {
  return { ...row, ...(errorCode === null ? {} : { errorCode }), ...(errorMessage === null ? {} : { errorMessage }) };
}

function mapMemory(row: RawMemory): BotGroupMemoryItem {
  return {
    groupId: row.group_id,
    memoryId: row.memory_id,
    category: row.category,
    ...(row.slot_key === null ? {} : { key: row.slot_key }),
    content: row.content,
    tags: JSON.parse(row.tags_json),
    pinned: row.pinned === 1,
    locked: row.locked === 1,
    source: row.source,
    confidence: row.confidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sharedRequestId(accountId: string, requestId: string): string {
  return `shared/${createHash("sha256").update(JSON.stringify([accountId, requestId])).digest("hex")}`;
}

function boundedInt(value: number | undefined, fallback: number, min: number, max: number): number {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(min, Math.trunc(value)));
}

function validateBotIds(botIds: readonly string[]): void {
  if (botIds.length < BOT_GROUP_MIN_BOTS || botIds.length > BOT_GROUP_MAX_BOTS ||
      new Set(botIds).size !== botIds.length || botIds.some(botId => !isBotId(botId))) {
    throw new BotError("protocol/args-invalid", `group requires ${BOT_GROUP_MIN_BOTS}..${BOT_GROUP_MAX_BOTS} unique bots`);
  }
}

function validateGroupSettings(settings: Pick<BotGroupRecord, "title" | "visibilityMode" | "routingMode" | "maxChainReplies" | "quotaMode" | "status">): void {
  if (!settings.title.trim() || settings.title.length > BOT_GROUP_MAX_TITLE || /[\p{Cc}\p{Cs}]/u.test(settings.title) ||
      !["single_account", "multi_account"].includes(settings.visibilityMode) ||
      !["auto", "mention_only", "all"].includes(settings.routingMode) ||
      !Number.isInteger(settings.maxChainReplies) || settings.maxChainReplies < 1 ||
      settings.maxChainReplies > BOT_GROUP_MAX_CHAIN_REPLIES ||
      !["trigger_account", "owner_account"].includes(settings.quotaMode) ||
      !["active", "archived"].includes(settings.status)) {
    throw new BotError("protocol/args-invalid", "invalid group settings");
  }
}

/** Trusted ledger storage. User-facing callers resolve node and account access before using a group ID. */
export class BotGroupStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS bot_groups (
        group_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        owner_account_id TEXT NOT NULL,
        title TEXT NOT NULL,
        visibility_mode TEXT NOT NULL CHECK (visibility_mode IN ('single_account', 'multi_account')),
        routing_mode TEXT NOT NULL CHECK (routing_mode IN ('auto', 'mention_only', 'all')),
        max_chain_replies INTEGER NOT NULL CHECK (typeof(max_chain_replies) = 'integer' AND max_chain_replies BETWEEN 1 AND ${BOT_GROUP_MAX_CHAIN_REPLIES}),
        quota_mode TEXT NOT NULL CHECK (quota_mode IN ('trigger_account', 'owner_account')),
        status TEXT NOT NULL CHECK (status IN ('active', 'archived', 'deleted')),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_groups_owner
        ON bot_groups (node_id, owner_account_id, status, updated_at DESC, group_id);

      CREATE TABLE IF NOT EXISTS bot_shared_group_projections (
        group_id TEXT PRIMARY KEY REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        group_epoch INTEGER NOT NULL CHECK (group_epoch >= 1),
        membership_revision INTEGER NOT NULL CHECK (membership_revision >= 1),
        members_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_group_members (
        group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        member_kind TEXT NOT NULL CHECK (member_kind IN ('account', 'bot')),
        member_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member') AND (role <> 'owner' OR member_kind = 'account')),
        added_by_account_id TEXT NOT NULL,
        display_alias TEXT,
        status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
        ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        joined_revision INTEGER NOT NULL CHECK (joined_revision >= 1),
        joined_at INTEGER NOT NULL,
        removed_at INTEGER,
        CHECK ((status = 'active' AND removed_at IS NULL) OR (status = 'removed' AND removed_at IS NOT NULL)),
        PRIMARY KEY (group_id, member_kind, member_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_group_members_active_bot
        ON bot_group_members (member_id, group_id) WHERE member_kind = 'bot' AND status = 'active';

      CREATE TABLE IF NOT EXISTS bot_group_message_sequences (
        group_id TEXT PRIMARY KEY REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        last_seq INTEGER NOT NULL CHECK (last_seq >= 1)
      );
      CREATE TABLE IF NOT EXISTS bot_group_chains (
        group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        chain_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        trigger_account_id TEXT NOT NULL,
        group_revision INTEGER NOT NULL,
        max_chain_replies INTEGER NOT NULL CHECK (max_chain_replies BETWEEN 1 AND ${BOT_GROUP_MAX_CHAIN_REPLIES}),
        user_message_id TEXT NOT NULL,
        user_message_seq INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'cancelled', 'partial', 'failed')),
        reply_count INTEGER NOT NULL DEFAULT 0 CHECK (reply_count BETWEEN 0 AND ${BOT_GROUP_MAX_CHAIN_REPLIES}),
        error_code TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, chain_id),
        UNIQUE (group_id, request_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_group_chains_active
        ON bot_group_chains (group_id) WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS bot_group_messages (
        group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL CHECK (seq >= 1),
        message_id TEXT NOT NULL UNIQUE,
        sender_kind TEXT NOT NULL CHECK (sender_kind IN ('account', 'bot', 'system')),
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_avatar TEXT,
        chain_id TEXT,
        turn_id TEXT,
        reply_to_message_id TEXT,
        mentions_json TEXT,
        text TEXT NOT NULL CHECK (length(text) <= ${BOT_GROUP_MAX_TEXT}),
        metadata_json TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, seq),
        FOREIGN KEY (group_id, chain_id) REFERENCES bot_group_chains(group_id, chain_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bot_group_messages_chain
        ON bot_group_messages (group_id, chain_id, seq) WHERE chain_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS bot_group_plain_replies (
        message_id TEXT PRIMARY KEY REFERENCES bot_group_messages(message_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS bot_group_summaries (
        group_id TEXT PRIMARY KEY REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        through_seq INTEGER NOT NULL CHECK (through_seq >= 1),
        text TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_group_memories (
        fts_rowid INTEGER PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES bot_groups(group_id) ON DELETE CASCADE,
        memory_id TEXT NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('profile', 'preference', 'fact', 'project', 'workflow', 'rule', 'other')),
        slot_key TEXT,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
        locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
        source TEXT NOT NULL CHECK (source IN ('explicit', 'tool', 'auto')),
        confidence INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (group_id, memory_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_group_memories_slot
        ON bot_group_memories (group_id, slot_key) WHERE slot_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_bot_group_memories_order
        ON bot_group_memories (group_id, pinned DESC, locked DESC, updated_at DESC, memory_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS bot_group_memories_fts USING fts5(slot_key, content, tags, tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS bot_group_memories_insert AFTER INSERT ON bot_group_memories BEGIN
        INSERT INTO bot_group_memories_fts (rowid, slot_key, content, tags)
          VALUES (new.fts_rowid, new.slot_key, new.content, new.tags_json);
      END;
      CREATE TRIGGER IF NOT EXISTS bot_group_memories_update AFTER UPDATE ON bot_group_memories BEGIN
        DELETE FROM bot_group_memories_fts WHERE rowid = old.fts_rowid;
        INSERT INTO bot_group_memories_fts (rowid, slot_key, content, tags)
          VALUES (new.fts_rowid, new.slot_key, new.content, new.tags_json);
      END;
      CREATE TRIGGER IF NOT EXISTS bot_group_memories_delete AFTER DELETE ON bot_group_memories BEGIN
        DELETE FROM bot_group_memories_fts WHERE rowid = old.fts_rowid;
      END;
    `);
  }

  private runTransaction<T>(run: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  getGroup(groupId: string): BotGroupRecord | null {
    const row = this.#db.prepare(`SELECT ${GROUP_COLUMNS} FROM bot_groups WHERE group_id = ?`)
      .get(groupId) as BotGroupRecord | undefined;
    return row ? { ...row } : null;
  }

  getSharedGroupEpoch(groupId: string): number | null {
    return this.getSharedProjection(groupId)?.group_epoch ?? null;
  }

  getSharedGroupMembershipRevision(groupId: string): number | null {
    return this.getSharedProjection(groupId)?.membership_revision ?? null;
  }

  private getSharedProjection(groupId: string): {
    group_epoch: number; membership_revision: number; members_json: string;
  } | undefined {
    return this.#db.prepare("SELECT group_epoch, membership_revision, members_json FROM bot_shared_group_projections WHERE group_id = ?")
      .get(groupId) as { group_epoch: number; membership_revision: number; members_json: string } | undefined;
  }

  /** Apply a complete Gateway projection. Its savepoint also supports use inside a signed-policy transaction. */
  applySharedGroups(nodeId: string, groups: readonly BotSharedGroupPolicy[], now = Date.now()): string[] {
    const groupIds = new Set(groups.map(group => group.groupId));
    if (groupIds.size !== groups.length || groups.some(group => !checkBotSharedGroupPolicy(group))) {
      throw new BotError("protocol/args-invalid", "invalid shared group projection");
    }
    this.#db.exec("SAVEPOINT shared_group_projection");
    try {
      const local = this.#db.prepare("SELECT group_id FROM bot_groups WHERE node_id = ? AND visibility_mode = 'multi_account'")
        .all(nodeId) as Array<{ group_id: string }>;
      const remove = this.#db.prepare("DELETE FROM bot_groups WHERE group_id = ?");
      const changed: string[] = [];
      for (const { group_id: groupId } of local) {
        if (groupIds.has(groupId)) continue;
        remove.run(groupId);
        changed.push(groupId);
      }
      for (const policy of groups) {
        const { groupId, groupEpoch, membershipRevision, ownerAccountId, title, members, botIds } = policy;
        const current = this.getGroup(groupId);
        if (current && (current.nodeId !== nodeId || current.visibilityMode !== "multi_account")) {
          throw new BotError("group/conflict", "shared group ID collides with an existing group");
        }
        const projection = this.getSharedProjection(groupId);
        const retain = current && projection?.group_epoch === groupEpoch;
        const currentBots = retain ? this.listMembers(groupId).filter(member => member.memberKind === "bot")
          .map(member => member.memberId) : [];
        const membersJson = botValueCanonicalJson(members);
        if (retain && current.ownerAccountId === ownerAccountId && current.title === title &&
            projection.membership_revision === membershipRevision && projection.members_json === membersJson &&
            currentBots.length === botIds.length && currentBots.every((id, i) => id === botIds[i])) continue;

        const revision = (current?.revision ?? 0) + 1;
        if (retain) {
          this.#db.prepare("UPDATE bot_groups SET owner_account_id = ?, title = ?, revision = ?, updated_at = ? WHERE group_id = ?")
            .run(ownerAccountId, title, revision, now, groupId);
        } else {
          if (current) remove.run(groupId);
          this.#db.prepare(`INSERT INTO bot_groups VALUES (?, ?, ?, ?, 'multi_account', 'mention_only', ?, 'trigger_account', 'active', ?, ?, ?)`)
            .run(groupId, nodeId, ownerAccountId, title, BOT_GROUP_DEFAULT_CHAIN_REPLIES, revision, now, now);
        }
        this.#db.prepare(`
          INSERT INTO bot_shared_group_projections VALUES (?, ?, ?, ?)
          ON CONFLICT (group_id) DO UPDATE SET group_epoch = excluded.group_epoch,
            membership_revision = excluded.membership_revision, members_json = excluded.members_json
        `).run(groupId, groupEpoch, membershipRevision, membersJson);
        const activeAccounts = new Set(members.map(member => member.accountId));
        const deleteAccount = this.#db.prepare("DELETE FROM bot_group_members WHERE group_id = ? AND member_kind = 'account' AND member_id = ?");
        for (const member of this.listMembers(groupId)) {
          if (member.memberKind === "account" && !activeAccounts.has(member.memberId)) deleteAccount.run(groupId, member.memberId);
        }
        const upsertAccount = this.#db.prepare(`
          INSERT INTO bot_group_members (group_id, member_kind, member_id, role, added_by_account_id,
            display_alias, status, ordinal, joined_revision, joined_at)
          VALUES (?, 'account', ?, ?, ?, ?, 'active', ?, ?, ?)
          ON CONFLICT (group_id, member_kind, member_id) DO UPDATE SET role = excluded.role,
            display_alias = excluded.display_alias, ordinal = excluded.ordinal
        `);
        for (const [ordinal, member] of members.entries()) {
          upsertAccount.run(groupId, member.accountId, member.role, ownerAccountId, member.displayName, ordinal, revision, now);
        }
        this.setBotMembers({ groupId, ownerAccountId, revision }, currentBots, botIds, now);
        this.#db.prepare("DELETE FROM bot_group_members WHERE group_id = ? AND status = 'removed'").run(groupId);
        changed.push(groupId);
      }
      this.#db.exec("RELEASE shared_group_projection");
      return changed;
    } catch (error) {
      this.#db.exec("ROLLBACK TO shared_group_projection; RELEASE shared_group_projection");
      throw error;
    }
  }

  getOwnedGroup(nodeId: string, ownerAccountId: string, groupId: string): BotGroupRecord | null {
    const row = this.#db.prepare(`
      SELECT ${GROUP_COLUMNS} FROM bot_groups
      WHERE group_id = ? AND node_id = ? AND owner_account_id = ? AND status <> 'deleted'
    `).get(groupId, nodeId, ownerAccountId) as BotGroupRecord | undefined;
    return row ? { ...row } : null;
  }

  listGroups(nodeId: string, ownerAccountId: string, options: { readonly includeArchived?: boolean } = {}): BotGroupRecord[] {
    const rows = this.#db.prepare(`
      SELECT ${GROUP_COLUMNS} FROM bot_groups
      WHERE node_id = ? AND owner_account_id = ? AND status <> 'deleted' AND (? OR status = 'active')
      ORDER BY updated_at DESC, group_id
    `).all(nodeId, ownerAccountId, options.includeArchived === false ? 0 : 1) as unknown as BotGroupRecord[];
    return rows.map(row => ({ ...row }));
  }

  private requireGroup(groupId: string, expectedRevision?: number): BotGroupRecord {
    const group = this.getGroup(groupId);
    if (!group || group.status === "deleted") throw new BotError("group/not-found", "group not found");
    if (expectedRevision !== undefined && group.revision !== expectedRevision) {
      throw new BotError("group/conflict", "group revision changed");
    }
    return group;
  }

  createGroup(input: GroupCreateInput): BotGroupRecord {
    validateBotIds(input.botIds);
    const now = input.now ?? Date.now();
    const group: BotGroupRecord = {
      groupId: input.groupId ?? `grp_${randomBytes(12).toString("base64url")}`,
      nodeId: input.nodeId,
      ownerAccountId: input.ownerAccountId,
      title: input.title,
      visibilityMode: input.visibilityMode ?? "single_account",
      routingMode: input.routingMode ?? "auto",
      maxChainReplies: input.maxChainReplies ?? BOT_GROUP_DEFAULT_CHAIN_REPLIES,
      quotaMode: input.quotaMode ?? "trigger_account",
      status: "active",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };
    validateGroupSettings(group);
    if (group.visibilityMode === "multi_account") throw new BotError("group/forbidden", "shared groups are managed by Gateway");
    return this.runTransaction(() => {
      const { count } = this.#db.prepare(`
        SELECT count(*) AS count FROM bot_groups
        WHERE node_id = ? AND owner_account_id = ? AND visibility_mode = 'single_account' AND status <> 'deleted'
      `).get(group.nodeId, group.ownerAccountId) as { count: number };
      if (count >= BOT_GROUP_MAX_GROUPS_PER_ACCOUNT) {
        throw new BotError("group/limit-exceeded", `group limit (${BOT_GROUP_MAX_GROUPS_PER_ACCOUNT}) reached`);
      }
      this.#db.prepare(`INSERT INTO bot_groups VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(group.groupId, group.nodeId, group.ownerAccountId, group.title, group.visibilityMode, group.routingMode,
          group.maxChainReplies, group.quotaMode, group.status, group.revision, now, now);
      this.#db.prepare(`
        INSERT INTO bot_group_members (group_id, member_kind, member_id, role, added_by_account_id, status, ordinal, joined_revision, joined_at)
        VALUES (?, 'account', ?, 'owner', ?, 'active', 0, ?, ?)
      `).run(group.groupId, group.ownerAccountId, group.ownerAccountId, group.revision, now);
      this.setBotMembers(group, [], input.botIds, now);
      return group;
    });
  }

  listMembers(groupId: string, options: { readonly includeRemoved?: boolean } = {}): BotGroupMember[] {
    const rows = this.#db.prepare(`
      SELECT ${MEMBER_COLUMNS} FROM bot_group_members
      WHERE group_id = ? AND (? OR status = 'active')
      ORDER BY ordinal, joined_revision, member_kind, member_id
    `).all(groupId, options.includeRemoved ? 1 : 0) as unknown as RawMember[];
    return rows.map(mapMember);
  }

  updateGroup(groupId: string, expectedRevision: number, patch: GroupUpdatePatch): BotGroupRecord {
    return this.runTransaction(() => {
      const current = this.requireGroup(groupId, expectedRevision);
      if (current.visibilityMode === "multi_account" &&
          (patch.title !== undefined || patch.botIds !== undefined || patch.quotaMode !== undefined || patch.status !== undefined)) {
        throw new BotError("group/forbidden", "shared group configuration is managed by Gateway");
      }
      const currentBots = this.listMembers(groupId).filter(member => member.memberKind === "bot").map(member => member.memberId);
      if (patch.botIds) validateBotIds(patch.botIds);
      const now = patch.now ?? Date.now();
      const updated: BotGroupRecord = {
        ...current,
        title: patch.title ?? current.title,
        routingMode: patch.routingMode ?? current.routingMode,
        maxChainReplies: patch.maxChainReplies ?? current.maxChainReplies,
        quotaMode: patch.quotaMode ?? current.quotaMode,
        status: patch.status ?? current.status,
        revision: current.revision + 1,
        updatedAt: now,
      };
      validateGroupSettings(updated);
      this.#db.prepare(`
        UPDATE bot_groups SET title = ?, routing_mode = ?, max_chain_replies = ?, quota_mode = ?,
          status = ?, revision = ?, updated_at = ? WHERE group_id = ? AND revision = ?
      `).run(updated.title, updated.routingMode, updated.maxChainReplies, updated.quotaMode,
        updated.status, updated.revision, now, groupId, expectedRevision);
      if (patch.botIds) this.setBotMembers(updated, currentBots, patch.botIds, now);
      return updated;
    });
  }

  private setBotMembers(group: Pick<BotGroupRecord, "groupId" | "ownerAccountId" | "revision">, currentBots: readonly string[], botIds: readonly string[], now: number): void {
    const deactivate = this.#db.prepare(`
      UPDATE bot_group_members SET status = 'removed', removed_at = ?
      WHERE group_id = ? AND member_kind = 'bot' AND member_id = ? AND status = 'active'
    `);
    for (const botId of currentBots) {
      if (!botIds.includes(botId)) deactivate.run(now, group.groupId, botId);
    }
    const reorder = this.#db.prepare(`
      UPDATE bot_group_members SET ordinal = ?
      WHERE group_id = ? AND member_kind = 'bot' AND member_id = ? AND status = 'active'
    `);
    const insert = this.#db.prepare(`
      INSERT INTO bot_group_members (group_id, member_kind, member_id, role, added_by_account_id, display_alias, status, ordinal, joined_revision, joined_at)
      VALUES (?, 'bot', ?, 'member', ?, NULL, 'active', ?, ?, ?)
      ON CONFLICT (group_id, member_kind, member_id) DO UPDATE SET
        status = 'active', display_alias = NULL, ordinal = excluded.ordinal, joined_revision = excluded.joined_revision,
        joined_at = excluded.joined_at, removed_at = NULL, added_by_account_id = excluded.added_by_account_id
    `);
    for (const [index, botId] of botIds.entries()) {
      const ordinal = index + 1;
      if (currentBots.includes(botId)) reorder.run(ordinal, group.groupId, botId);
      else insert.run(group.groupId, botId, group.ownerAccountId, ordinal, group.revision, now);
    }
  }

  /** Latest persisted sender label for a Bot in this group, used to keep deleted members readable. */
  getLatestBotSenderName(groupId: string, botId: string): string | undefined {
    const row = this.#db.prepare(`
      SELECT sender_name FROM bot_group_messages
      WHERE group_id = ? AND sender_kind = 'bot' AND sender_id = ?
      ORDER BY seq DESC LIMIT 1
    `).get(groupId, botId) as { sender_name: string } | undefined;
    const name = row?.sender_name?.trim();
    return name || undefined;
  }

  /** Account-scoped grant removal can run inside the ledger's operation transaction. */
  removeBotMemberships(botId: string, accountId: string, now = Date.now(), nodeId?: string, displayAlias?: string): string[] {
    return this.removeMemberships(now, displayAlias, `member_id = ? AND group_id IN (
      SELECT group_id FROM bot_groups WHERE owner_account_id = ? AND visibility_mode = 'single_account'
        AND (? IS NULL OR node_id = ?)
    )`, botId, accountId, nodeId ?? null, nodeId ?? null);
  }

  removeDeletedBotMemberships(nodeId: string, botId: string, now = Date.now(), displayAlias?: string): string[] {
    return this.removeMemberships(now, displayAlias, `member_id = ? AND group_id IN (
      SELECT group_id FROM bot_groups WHERE node_id = ? AND visibility_mode = 'single_account'
    )`, botId, nodeId);
  }

  /** Call after syncing the complete authoritative grant mirror in the same ledger transaction. */
  removeUnavailableBotMemberships(
    nodeId: string,
    enabledBotIds: readonly string[],
    now: number,
    displayNames?: ReadonlyMap<string, string>,
  ): string[] {
    const groupIds = this.removeMemberships(now, undefined, `group_id IN (
      SELECT g.group_id FROM bot_groups g WHERE g.node_id = ? AND g.visibility_mode = 'single_account'
        AND (member_id NOT IN (SELECT value FROM json_each(?)) OR NOT EXISTS (
          SELECT 1 FROM bot_grants grant_entry WHERE grant_entry.bot_id = bot_group_members.member_id
            AND grant_entry.account_id = g.owner_account_id AND grant_entry.status = 'enabled'
        ))
    )`, nodeId, JSON.stringify(enabledBotIds));
    if (displayNames?.size && groupIds.length) {
      const updateAlias = this.#db.prepare(`
        UPDATE bot_group_members SET display_alias = ?
        WHERE group_id = ? AND member_kind = 'bot' AND member_id = ? AND status = 'removed'
          AND (display_alias IS NULL OR trim(display_alias) = '')
      `);
      for (const groupId of groupIds) {
        for (const [botId, name] of displayNames) {
          const trimmed = name.trim();
          if (trimmed) updateAlias.run(trimmed, groupId, botId);
        }
      }
    }
    return groupIds;
  }

  private removeMemberships(now: number, displayAlias: string | undefined, predicate: string, ...parameters: Array<string | null>): string[] {
    const alias = displayAlias?.trim() || null;
    this.#db.exec("SAVEPOINT group_membership_removal");
    try {
      const rows = this.#db.prepare(`
        UPDATE bot_group_members SET
          status = 'removed',
          removed_at = ?,
          display_alias = COALESCE(
            NULLIF(trim(display_alias), ''),
            ?,
            (SELECT m.sender_name FROM bot_group_messages m
             WHERE m.group_id = bot_group_members.group_id
               AND m.sender_kind = 'bot'
               AND m.sender_id = bot_group_members.member_id
             ORDER BY m.seq DESC LIMIT 1)
          )
        WHERE member_kind = 'bot' AND status = 'active' AND (${predicate}) RETURNING group_id
      `).all(now, alias, ...parameters) as Array<{ group_id: string }>;
      const groupIds = [...new Set(rows.map(row => row.group_id))];
      const bumpRevision = this.#db.prepare("UPDATE bot_groups SET revision = revision + 1, updated_at = ? WHERE group_id = ?");
      for (const groupId of groupIds) bumpRevision.run(now, groupId);
      this.#db.exec("RELEASE group_membership_removal");
      return groupIds;
    } catch (error) {
      this.#db.exec("ROLLBACK TO group_membership_removal");
      this.#db.exec("RELEASE group_membership_removal");
      throw error;
    }
  }

  deleteGroup(groupId: string, expectedRevision?: number): boolean {
    return this.runTransaction(() => {
      const group = this.getGroup(groupId);
      if (!group) return false;
      if (group.visibilityMode === "multi_account") throw new BotError("group/forbidden", "shared groups are managed by Gateway");
      if (expectedRevision !== undefined && group.revision !== expectedRevision) {
        throw new BotError("group/conflict", "group revision changed");
      }
      this.#db.prepare("DELETE FROM bot_groups WHERE group_id = ?").run(groupId);
      return true;
    });
  }

  purgeOwnedSingleAccountGroups(ownerAccountId: string): number {
    return Number(this.#db.prepare(`
      DELETE FROM bot_groups WHERE owner_account_id = ? AND visibility_mode = 'single_account'
    `).run(ownerAccountId).changes);
  }

  getMessage(groupId: string, messageId: string): BotGroupMessage | null {
    const row = this.#db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM bot_group_messages WHERE group_id = ? AND message_id = ?`)
      .get(groupId, messageId) as RawMessage | undefined;
    return row ? mapMessage(row) : null;
  }

  /** Both directions return chronological items. A recent cursor walks to older pages. */
  listMessages(groupId: string, options: {
    readonly order?: "recent" | "forward";
    readonly afterSeq?: number;
    readonly beforeSeq?: number;
    readonly limit?: number;
  } = {}): GroupMessagePage {
    const limit = boundedInt(options.limit, BOT_GROUP_MAX_HISTORY_LIMIT, 1, BOT_GROUP_MAX_HISTORY_LIMIT);
    const recent = options.order === "recent";
    const cursor = recent ? options.beforeSeq ?? null : options.afterSeq ?? 0;
    const boundary = cursor === null ? "" : recent ? "AND seq < ?" : "AND seq > ?";
    const args = cursor === null ? [groupId, limit + 1] : [groupId, cursor, limit + 1];
    const rows = this.#db.prepare(`
      SELECT ${MESSAGE_COLUMNS} FROM bot_group_messages WHERE group_id = ? ${boundary}
      ORDER BY seq ${recent ? "DESC" : "ASC"} LIMIT ?
    `).all(...args) as unknown as RawMessage[];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const nextSeq = hasMore ? rows.at(-1)?.seq : undefined;
    if (recent) rows.reverse();
    return { items: rows.map(mapMessage), hasMore, ...(nextSeq === undefined ? {} : { nextSeq }) };
  }

  listChainMessages(groupId: string, chainId: string): BotGroupMessage[] {
    const rows = this.#db.prepare(`
      SELECT ${MESSAGE_COLUMNS} FROM bot_group_messages WHERE group_id = ? AND chain_id = ? ORDER BY seq
    `).all(groupId, chainId) as unknown as RawMessage[];
    return rows.map(mapMessage);
  }

  private nextMessageSeq(groupId: string): number {
    const row = this.#db.prepare(`
      INSERT INTO bot_group_message_sequences (group_id, last_seq) VALUES (?, 1)
      ON CONFLICT (group_id) DO UPDATE SET last_seq = last_seq + 1 RETURNING last_seq
    `).get(groupId) as { last_seq: number };
    return row.last_seq;
  }

  private insertMessage(input: GroupMessageInput, seq: number, messageId: string, createdAt: number): BotGroupMessage {
    if (input.text.length > BOT_GROUP_MAX_TEXT || !input.senderId || !input.senderName.trim()) {
      throw new BotError("protocol/args-invalid", "invalid group message");
    }
    const row = this.#db.prepare(`
      INSERT INTO bot_group_messages (
        group_id, seq, message_id, sender_kind, sender_id, sender_name, sender_avatar, chain_id, turn_id,
        reply_to_message_id, mentions_json, text, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${MESSAGE_COLUMNS}
    `).get(input.groupId, seq, messageId, input.senderKind, input.senderId, input.senderName, input.senderAvatar ?? null,
      input.chainId ?? null, input.turnId ?? null, input.replyToMessageId ?? null, input.mentions ? JSON.stringify(input.mentions) : null,
      input.text, input.metadata ? JSON.stringify(input.metadata) : null, createdAt) as unknown as RawMessage;
    if (input.senderKind === "bot" && input.toolFree) {
      this.#db.prepare("INSERT INTO bot_group_plain_replies VALUES (?)").run(messageId);
    }
    return mapMessage(row);
  }

  isPlainReply(messageId: string) {
    return !!this.#db.prepare("SELECT 1 FROM bot_group_plain_replies WHERE message_id = ?").get(messageId);
  }

  appendMessage(input: GroupMessageInput): BotGroupMessage {
    return this.runTransaction(() => {
      const group = this.requireGroup(input.groupId);
      if (group.status !== "active") throw new BotError("group/forbidden", "group is archived");
      const now = input.createdAt ?? Date.now();
      if (input.chainId) {
        if (input.senderKind !== "bot" || !this.isActiveMember(input.groupId, "bot", input.senderId)) {
          throw new BotError("group/member-invalid", "chain reply requires an active bot member");
        }
        const updated = this.#db.prepare(`
          UPDATE bot_group_chains SET reply_count = reply_count + 1, updated_at = ?
          WHERE group_id = ? AND chain_id = ? AND status = 'active' AND reply_count < min(max_chain_replies, ?)
        `).run(now, input.groupId, input.chainId, group.maxChainReplies);
        if (updated.changes === 0) throw new BotError("group/conflict", "chain no longer accepts replies");
      }
      return this.insertMessage(input, this.nextMessageSeq(input.groupId),
        input.messageId ?? `msg_${randomBytes(12).toString("base64url")}`, now);
    });
  }

  private isActiveMember(groupId: string, memberKind: BotGroupMember["memberKind"], memberId: string): boolean {
    return !!this.#db.prepare(`
      SELECT 1 FROM bot_group_members WHERE group_id = ? AND member_kind = ? AND member_id = ? AND status = 'active'
    `).get(groupId, memberKind, memberId);
  }

  getChain(groupId: string, chainId: string): GroupChainRecord | null {
    const row = this.#db.prepare(`SELECT ${CHAIN_COLUMNS} FROM bot_group_chains WHERE group_id = ? AND chain_id = ?`)
      .get(groupId, chainId) as RawChain | undefined;
    return row ? mapChain(row) : null;
  }

  getChainByRequest(groupId: string, requestId: string, triggerAccountId?: string): GroupChainRecord | null {
    const storedRequestId = triggerAccountId === undefined ? requestId : sharedRequestId(triggerAccountId, requestId);
    const row = this.#db.prepare(`SELECT ${CHAIN_COLUMNS} FROM bot_group_chains WHERE group_id = ? AND request_id = ?`)
      .get(groupId, storedRequestId) as RawChain | undefined;
    return row ? mapChain(row) : null;
  }

  getActiveChain(groupId: string): GroupChainRecord | null {
    const row = this.#db.prepare(`SELECT ${CHAIN_COLUMNS} FROM bot_group_chains WHERE group_id = ? AND status = 'active'`)
      .get(groupId) as RawChain | undefined;
    return row ? mapChain(row) : null;
  }

  /** Reserve the request and append the original user message atomically. */
  beginChain(input: GroupChainBeginInput): BeginGroupChainResult {
    const { groupId, chainId, requestId, requestFingerprint } = input;
    const accountId = input.message.senderId;
    const now = input.now ?? Date.now();
    return this.runTransaction(() => {
      const group = this.requireGroup(groupId);
      const shared = group.visibilityMode === "multi_account";
      if (shared && (group.status !== "active" || !this.isActiveMember(groupId, "account", accountId))) {
        throw new BotError("group/forbidden", "group does not allow this sender");
      }
      const existing = this.getChainByRequest(groupId, requestId, shared ? accountId : undefined);
      if (existing) {
        if (existing.requestFingerprint !== requestFingerprint || existing.triggerAccountId !== accountId) {
          return { kind: "conflict", record: existing };
        }
        const message = this.getMessage(groupId, existing.userMessageId);
        return {
          kind: existing.status === "active" ? "in_flight" : "settled",
          record: existing,
          ...(message?.seq === existing.userMessageSeq ? { message } : {}),
        };
      }
      if (group.revision !== input.expectedRevision) throw new BotError("group/conflict", "group revision changed");
      if (!shared && (group.status !== "active" || !this.isActiveMember(groupId, "account", accountId))) {
        throw new BotError("group/forbidden", "group does not allow this sender");
      }
      const chatOnly = input.chatOnly === true;
      if (chatOnly && (!shared || group.routingMode !== "mention_only" || input.message.mentions?.length)) {
        throw new BotError("protocol/args-invalid", "invalid human-only group message");
      }
      const active = chatOnly ? null : this.getActiveChain(groupId);
      if (active) return { kind: "busy", activeChainId: active.chainId };
      if (this.getChain(groupId, chainId)) throw new BotError("group/conflict", "chain ID is already in use");

      const seq = this.nextMessageSeq(groupId);
      const messageId = input.message.messageId ?? `msg_${randomBytes(12).toString("base64url")}`;
      const row = this.#db.prepare(`
        INSERT INTO bot_group_chains (group_id, chain_id, request_id, request_fingerprint, trigger_account_id,
          group_revision, max_chain_replies, user_message_id, user_message_seq, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${CHAIN_COLUMNS}
      `).get(groupId, chainId, shared ? sharedRequestId(accountId, requestId) : requestId,
        requestFingerprint, accountId, group.revision, group.maxChainReplies,
        messageId, seq, chatOnly ? "completed" : "active", now, now) as unknown as RawChain;
      const message = this.insertMessage({ ...input.message, groupId, ...(chatOnly ? {} : { chainId }), senderKind: "account" }, seq, messageId, now);
      return { kind: "created", record: mapChain(row), message };
    });
  }

  finishChain(groupId: string, chainId: string, status: BotGroupChainStatus, options: {
    readonly errorCode?: string;
    readonly errorMessage?: string;
    readonly now?: number;
  } = {}): GroupChainRecord | null {
    const row = this.#db.prepare(`
      UPDATE bot_group_chains SET status = ?, error_code = ?, error_message = ?, updated_at = ?
      WHERE group_id = ? AND chain_id = ? AND status = 'active' RETURNING ${CHAIN_COLUMNS}
    `).get(status, options.errorCode ?? null, options.errorMessage?.slice(0, 512) ?? null,
      options.now ?? Date.now(), groupId, chainId) as RawChain | undefined;
    return row ? mapChain(row) : null;
  }

  /** Invoke once during runtime startup, before accepting or replaying group requests. */
  reconcileActiveChains(now = Date.now()): GroupChainRecord[] {
    const rows = this.#db.prepare(`
      UPDATE bot_group_chains SET
        status = CASE WHEN reply_count > 0 THEN 'partial' ELSE 'failed' END,
        error_code = 'turn/result-unknown', error_message = 'group chain interrupted by runtime restart', updated_at = ?
      WHERE status = 'active' RETURNING ${CHAIN_COLUMNS}
    `).all(now) as unknown as RawChain[];
    return rows.map(mapChain);
  }

  clearMessages(groupId: string): number {
    return this.runTransaction(() => {
      this.requireGroup(groupId);
      if (this.getActiveChain(groupId)) throw new BotError("group/busy", "group already has an active chain");
      this.#db.prepare("DELETE FROM bot_group_summaries WHERE group_id = ?").run(groupId);
      return Number(this.#db.prepare("DELETE FROM bot_group_messages WHERE group_id = ?").run(groupId).changes);
    });
  }

  getSummary(groupId: string): GroupSummaryRecord | null {
    const row = this.#db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM bot_group_summaries WHERE group_id = ?`)
      .get(groupId) as GroupSummaryRecord | undefined;
    return row ? { ...row } : null;
  }

  /** Advance coverage while the anchor message still exists in this group. */
  putSummary(input: { readonly groupId: string; readonly throughSeq: number; readonly text: string; readonly now?: number }): GroupSummaryRecord | null {
    return this.runTransaction(() => {
      this.#db.prepare(`
        INSERT INTO bot_group_summaries (group_id, through_seq, text, updated_at)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bot_group_messages WHERE group_id = ? AND seq = ?)
        ON CONFLICT (group_id) DO UPDATE SET through_seq = excluded.through_seq, text = excluded.text, updated_at = excluded.updated_at
        WHERE excluded.through_seq > bot_group_summaries.through_seq
      `).run(input.groupId, input.throughSeq, input.text, input.now ?? Date.now(), input.groupId, input.throughSeq);
      return this.getSummary(input.groupId);
    });
  }

  getMemory(groupId: string, memoryId: string): BotGroupMemoryItem | null {
    const row = this.#db.prepare("SELECT * FROM bot_group_memories WHERE group_id = ? AND memory_id = ?")
      .get(groupId, memoryId) as RawMemory | undefined;
    return row ? mapMemory(row) : null;
  }

  private getMemoryByKey(groupId: string, key: string): BotGroupMemoryItem | null {
    const row = this.#db.prepare("SELECT * FROM bot_group_memories WHERE group_id = ? AND slot_key = ?")
      .get(groupId, key) as RawMemory | undefined;
    return row ? mapMemory(row) : null;
  }

  listMemories(input: {
    readonly groupId: string;
    readonly category?: BotMemoryCategory;
    readonly pinnedOnly?: boolean;
    readonly limit?: number;
    readonly offset?: number;
  }): { readonly items: BotGroupMemoryItem[]; readonly total: number; readonly limit: number } {
    const limit = boundedInt(input.limit, 100, 1, BOT_MEMORY_MAX_LIST_LIMIT);
    const offset = boundedInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const where = `group_id = ? AND (? IS NULL OR category = ?) AND (? = 0 OR pinned = 1)`;
    const args = [input.groupId, input.category ?? null, input.category ?? null, input.pinnedOnly ? 1 : 0];
    const { total } = this.#db.prepare(`SELECT count(*) AS total FROM bot_group_memories WHERE ${where}`)
      .get(...args) as { total: number };
    const rows = this.#db.prepare(`
      SELECT * FROM bot_group_memories WHERE ${where}
      ORDER BY pinned DESC, locked DESC, updated_at DESC, memory_id LIMIT ? OFFSET ?
    `).all(...args, limit, offset) as unknown as RawMemory[];
    return { items: rows.map(mapMemory), total, limit };
  }

  searchMemories(input: {
    readonly groupId: string;
    readonly query: string;
    readonly category?: BotMemoryCategory;
    readonly limit?: number;
  }): BotGroupMemoryItem[] {
    const limit = boundedInt(input.limit, 20, 1, BOT_MEMORY_MAX_SEARCH_LIMIT);
    const { ftsTerms, likeTerms } = extractSearchTerms(input.query);
    const ftsQuery = buildFts5OrQuery(ftsTerms);
    const args = [input.groupId, input.category ?? null, input.category ?? null];
    const where = "m.group_id = ? AND (? IS NULL OR m.category = ?)";
    const rows = ftsQuery ? this.#db.prepare(`
      SELECT m.* FROM bot_group_memories_fts
      JOIN bot_group_memories m ON m.fts_rowid = bot_group_memories_fts.rowid
      WHERE bot_group_memories_fts MATCH ? AND ${where}
      ORDER BY m.pinned DESC, m.updated_at DESC, m.memory_id LIMIT ?
    `).all(ftsQuery, ...args, limit) as unknown as RawMemory[] : [];

    if (rows.length < limit && likeTerms.length > 0) {
      const match = "(m.content LIKE ? ESCAPE '\\' OR m.slot_key LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\')";
      const patterns = likeTerms.flatMap(term => {
        const literal = `%${escapeSqlLike(term)}%`;
        return [literal, literal, literal];
      });
      const fallback = this.#db.prepare(`
        SELECT m.* FROM bot_group_memories m WHERE ${where} AND (${likeTerms.map(() => match).join(" OR ")})
        ORDER BY m.pinned DESC, m.updated_at DESC, m.memory_id LIMIT ?
      `).all(...args, ...patterns, limit) as unknown as RawMemory[];
      const seen = new Set(rows.map(row => row.memory_id));
      rows.push(...fallback.filter(row => !seen.has(row.memory_id)));
    }
    return rows.slice(0, limit).map(mapMemory);
  }

  upsertMemory(input: GroupMemoryUpsertInput): GroupMemoryUpsertResult {
    return this.runTransaction(() => {
      this.requireGroup(input.groupId);
      const byId = input.memoryId ? this.getMemory(input.groupId, input.memoryId) : null;
      if (input.memoryId && !byId) throw new BotError("memory/not-found");
      const byKey = input.key ? this.getMemoryByKey(input.groupId, input.key) : null;
      let existing = byId ?? byKey;
      if (!existing && input.actor === "ai") {
        const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
        const content = normalize(input.content);
        existing = this.listMemories({ groupId: input.groupId, limit: BOT_MEMORY_MAX_LIST_LIMIT }).items
          .find(item => normalize(item.content) === content) ?? null;
      }
      return this.writeMemory(input, existing);
    });
  }

  editMemory(input: GroupMemoryEditInput): GroupMemoryUpsertResult {
    return this.runTransaction(() => {
      this.requireGroup(input.groupId);
      const existing = this.getMemory(input.groupId, input.memoryId);
      if (!existing) throw new BotError("memory/not-found", "group memory not found");
      return this.writeMemory({ ...input, content: input.content ?? existing.content }, existing);
    });
  }

  private writeMemory(input: GroupMemoryUpsertInput, existing: BotGroupMemoryItem | null): GroupMemoryUpsertResult {
    const content = sanitizeMemoryContent(input.content);
    const key = input.key === undefined ? existing?.key ?? null : input.key;
    const category = input.category ?? existing?.category ?? "fact";
    const tags = input.tags ?? existing?.tags ?? [];
    const source = input.source ?? (input.actor === "ai" ? existing?.source ?? "tool" : "explicit");
    if (input.actor !== "user" && (existing?.locked || (input.actor === "member" && input.locked === true))) {
      throw new BotError("memory/locked", "this actor cannot modify or set a group memory lock");
    }
    if (!isBotMemoryContent(content) || !isBotMemoryCategory(category) ||
        (key !== null && !isBotMemoryKey(key)) || !isBotMemoryTags(tags) || !isBotMemorySource(source) ||
        (input.memoryId !== undefined && !isBotMemoryId(input.memoryId))) {
      throw new BotError("protocol/args-invalid", "invalid group memory");
    }
    const memoryText = [content, key, ...tags].filter(Boolean).join("\n");
    const secret = detectMemorySecret(memoryText);
    if (secret.rejected) throw new BotError("memory/secret-rejected", `suspected secret rejected (${secret.reason})`);
    if (detectMemoryInjection(memoryText)) {
      throw new BotError("memory/secret-rejected", "disallowed instruction pattern rejected from memory");
    }
    if (key) {
      const occupant = this.getMemoryByKey(input.groupId, key);
      if (occupant && occupant.memoryId !== existing?.memoryId) {
        if (input.actor !== "user" && occupant.locked) throw new BotError("memory/locked", "target key belongs to a locked memory item");
        throw new BotError("group/conflict", "group memory key is already in use");
      }
    }
    if (!existing) {
      const { count } = this.#db.prepare("SELECT count(*) AS count FROM bot_group_memories WHERE group_id = ?")
        .get(input.groupId) as { count: number };
      const max = input.maxPerScope ?? BOT_MEMORY_DEFAULT_LIMIT;
      if (count >= max) throw new BotError("memory/limit-exceeded", `group memory limit (${max}) reached`);
    }

    const memoryId = existing?.memoryId ?? input.memoryId ?? `mem_${randomBytes(10).toString("base64url")}`;
    const pinned = input.pinned ?? existing?.pinned ?? false;
    const locked = (input.actor === "user" ? input.locked : undefined) ?? existing?.locked ?? false;
    const confidence = boundedInt(input.confidence, existing?.confidence ?? (input.actor === "ai" ? 85 : 100), 0, 100);
    const now = input.now ?? Date.now();
    const row = this.#db.prepare(`
      INSERT INTO bot_group_memories (group_id, memory_id, category, slot_key, content, tags_json, pinned, locked, source,
        confidence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (group_id, memory_id) DO UPDATE SET category = excluded.category, slot_key = excluded.slot_key,
        content = excluded.content, tags_json = excluded.tags_json, pinned = excluded.pinned, locked = excluded.locked,
        source = excluded.source, confidence = excluded.confidence, updated_at = excluded.updated_at
      RETURNING *
    `).get(input.groupId, memoryId, category, key, content, JSON.stringify(tags), pinned ? 1 : 0, locked ? 1 : 0, source,
      confidence, existing?.createdAt ?? now, now) as unknown as RawMemory;
    return { item: mapMemory(row), created: !existing, ...(existing ? { previous: existing } : {}) };
  }

  deleteMemory(input: Pick<GroupMemoryWriteOptions, "groupId" | "actor"> & { readonly memoryId: string }): {
    readonly deleted: boolean;
    readonly previous?: BotGroupMemoryItem;
  } {
    return this.runTransaction(() => {
      const existing = this.getMemory(input.groupId, input.memoryId);
      if (!existing) return { deleted: false };
      if (input.actor !== "user" && existing.locked) {
        throw new BotError("memory/locked", "this actor cannot delete a locked group memory item");
      }
      this.#db.prepare("DELETE FROM bot_group_memories WHERE group_id = ? AND memory_id = ?").run(input.groupId, input.memoryId);
      return { deleted: true, previous: existing };
    });
  }

  clearMemories(groupId: string, options: { readonly includeLocked?: boolean; readonly actor?: GroupMemoryWriteOptions["actor"] } = {}): number {
    return Number(this.#db.prepare("DELETE FROM bot_group_memories WHERE group_id = ? AND (? OR locked = 0)")
      .run(groupId, options.includeLocked && (options.actor ?? "user") === "user" ? 1 : 0).changes);
  }
}
