import type { DatabaseSync } from "node:sqlite";
import {
  BotError,
  parseBotSpaceConfigureArgs,
  parseBotSpaceListArgs,
  parseBotSpaceMemoryClassifyArgs,
  parseBotSpaceMemoryDeleteArgs,
  parseBotSpaceMemoryListArgs,
  parseBotSpaceMemoryUndoArgs,
  parseBotSpaceResolveArgs,
  parseBotSpaceTransferConfirmArgs,
  parseBotSpaceTransferPrepareArgs,
  type BotSpaceChoice,
  type BotSpaceConfigureResponse,
  type BotSpaceItem,
  type BotSpaceListResponse,
  type BotSpaceMemoryClassifyResponse,
  type BotSpaceMemoryDeleteResponse,
  type BotSpaceMemoryEntry,
  type BotSpaceMemoryListResponse,
  type BotSpaceMemoryUndoResponse,
  type BotSpaceResolveResponse,
  type BotSpaceRpcMethod,
  type BotSpaceTransferConfirmResponse,
  type BotSpaceTransferPrepareResponse,
} from "@dsh-mobile/protocol";
import { scopeDenied, type BotSpaceRouter, type SpaceActor } from "./space-scope.ts";
import type { BotSpaceTransfers, SpaceTransferWriter } from "./space-transfer.ts";
import type { BotMemoryItem } from "@dsh-mobile/protocol";
import { spaceMemoryPartition } from "./memory-store.ts";
import type { BotSpaceMemory, SpaceMemoryView } from "./space-memory.ts";
import type { LegacyMemoryPreviewItem } from "./space-migration.ts";

/**
 * P7 handlers for `bot/space/*` (design 09 interface table), dispatched by the transport through
 * `BotSpaceRuntime`: the caller passes the node-owned live actor of the connection, and every argument object is
 * parsed strictly. Labels are owner aliases only; kind, egress, enablement and bindings stay
 * bounded by the trusted policy.
 */

interface LabelRow { label: string; revision: number }

/** Owner aliases for spaces, `space_labels` in `ledger.sqlite`. */
export class BotSpaceLabels {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS space_labels (
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        label TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, bot_id, space_id)
      ) STRICT;
    `);
  }

  get(accountId: string, botId: string, spaceId: string): { label: string; revision: number } | null {
    const row = this.#db.prepare("SELECT label, revision FROM space_labels WHERE account_id = ? AND bot_id = ? AND space_id = ?")
      .get(accountId, botId, spaceId) as LabelRow | undefined;
    return row ? { label: row.label, revision: row.revision } : null;
  }

  /** Compare-and-set on the label revision (`0` = never set). Returns the new revision or `null` on conflict. */
  set(accountId: string, botId: string, spaceId: string, label: string, expectedRevision: number): number | null {
    const now = this.#now();
    if (expectedRevision === 0) {
      const result = this.#db.prepare(`
        INSERT INTO space_labels (account_id, bot_id, space_id, label, revision, updated_at) VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(account_id, bot_id, space_id) DO NOTHING
      `).run(accountId, botId, spaceId, label, now);
      return Number(result.changes) === 1 ? 1 : null;
    }
    const result = this.#db.prepare(`
      UPDATE space_labels SET label = ?, revision = revision + 1, updated_at = ?
      WHERE account_id = ? AND bot_id = ? AND space_id = ? AND revision = ?
    `).run(label, now, accountId, botId, spaceId, expectedRevision);
    return Number(result.changes) === 1 ? expectedRevision + 1 : null;
  }

  purge(botId: string | null, accountId: string): void {
    if (botId === null) this.#db.prepare("DELETE FROM space_labels WHERE account_id = ?").run(accountId);
    else this.#db.prepare("DELETE FROM space_labels WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
  }
}

/** Structural view of `BotSpaceMigration` so this facade does not depend on its module. */
export interface SpaceMemoryClassifier {
  classify(current: SpaceActor, input: {
    readonly batchId: string;
    readonly memoryIds: readonly string[];
    readonly targetLevel: "global" | "space";
    readonly spaceId?: string;
    readonly explicitSourceId?: string;
  }): { revision: number; changed: number } | Promise<{ revision: number; changed: number }>;
  /** Owner-only display list of unclassified legacy items; never passed to a model. */
  preview?(current: SpaceActor, options: { readonly limit?: number; readonly offset?: number }): {
    readonly items: readonly LegacyMemoryPreviewItem[];
    readonly total: number;
  };
  undo?(current: SpaceActor, input: { readonly batchId: string }): { revision: number; changed: number };
}

export interface BotSpaceServiceOptions {
  readonly router: BotSpaceRouter;
  readonly labels: BotSpaceLabels;
  readonly transfers: BotSpaceTransfers;
  readonly migration?: SpaceMemoryClassifier;
  /** Target writer for approved transfers, e.g. the personal Notion connection of the target space. */
  readonly writer?: SpaceTransferWriter;
  /** Space and global memories for owner management (`bot/space/memory/list|delete`). */
  readonly memory?: BotSpaceMemory;
}

type LiveActor = NonNullable<ReturnType<SpaceActor>>;

function invalid(): BotError {
  return new BotError("protocol/args-invalid");
}

function asBotError(error: unknown): BotError {
  if (error instanceof BotError) return error;
  return scopeDenied();
}

export class BotSpaceService {
  readonly #router: BotSpaceRouter;
  readonly #labels: BotSpaceLabels;
  readonly #transfers: BotSpaceTransfers;
  readonly #migration?: SpaceMemoryClassifier;
  readonly #writer?: SpaceTransferWriter;
  readonly #memory?: BotSpaceMemory;

  constructor(options: BotSpaceServiceOptions) {
    this.#router = options.router;
    this.#labels = options.labels;
    this.#transfers = options.transfers;
    this.#migration = options.migration;
    this.#writer = options.writer;
    this.#memory = options.memory;
  }

  /** Dispatches one `bot/space/*` call. Errors are always `BotError` with existing codes. */
  async handle(method: BotSpaceRpcMethod, current: SpaceActor, args: unknown): Promise<unknown> {
    switch (method) {
      case "bot/space/list": return this.list(current, args);
      case "bot/space/configure": return this.configure(current, args);
      case "bot/space/resolve": return this.resolve(current, args);
      case "bot/space/transfer/prepare": return this.prepareTransfer(current, args);
      case "bot/space/transfer/confirm": return this.confirmTransfer(current, args);
      case "bot/space/memory/classify": return this.classifyMemory(current, args);
      case "bot/space/memory/list": return this.listMemory(current, args);
      case "bot/space/memory/undo": return this.undoMemory(current, args);
      case "bot/space/memory/delete": return this.deleteMemory(current, args);
      default: throw new BotError("protocol/unknown-method");
    }
  }

  list(current: SpaceActor, raw: unknown): BotSpaceListResponse {
    const args = parseBotSpaceListArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    return { items: this.#router.listAllowed(actor).map(entry => this.#item(actor, entry)) };
  }

  configure(current: SpaceActor, raw: unknown): BotSpaceConfigureResponse {
    const args = parseBotSpaceConfigureArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    const allowed = this.#router.allowedSpace(actor, args.spaceId);
    if (!allowed || actor.private !== true || actor.accountId !== allowed.policy.ownerAccountId) throw scopeDenied();
    const revision = this.#labels.set(actor.accountId, actor.botId, args.spaceId, args.label, args.expectedRevision);
    // No dedicated conflict code exists for spaces; a stale revision is an invalid argument.
    if (revision === null) throw new BotError("protocol/args-invalid", "space/label-revision-conflict");
    return { spaceId: args.spaceId, revision };
  }

  resolve(current: SpaceActor, raw: unknown): BotSpaceResolveResponse {
    const args = parseBotSpaceResolveArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    let route;
    try {
      let explicit = args.explicitTarget === undefined ? undefined : { spaceId: args.explicitTarget, messageId: args.messageId };
      // An explicit target on an empty, unbound topic becomes its primary space instead of a temporary context.
      if (explicit && this.#router.bindable(current)) {
        this.#router.bindThread(current, explicit.spaceId);
        explicit = undefined;
      }
      route = this.#router.route(current, explicit);
    } catch (error) {
      throw asBotError(error);
    }
    if (route.mode === "primary" || route.mode === "temporary") {
      return { mode: route.mode, spaceId: route.spaceId!, contextId: route.contextId };
    }
    if (route.mode === "unassigned") {
      const choices: BotSpaceChoice[] = this.#router.listAllowed(actor).map(entry => {
        const label = this.#labels.get(actor.accountId, actor.botId, entry.spaceId);
        return label ? { spaceId: entry.spaceId, kind: entry.kind, label: label.label } : { spaceId: entry.spaceId, kind: entry.kind };
      });
      return choices.length ? { mode: "choose", choices } : { mode: "unassigned" };
    }
    return { mode: "legacy" };
  }

  prepareTransfer(current: SpaceActor, raw: unknown): BotSpaceTransferPrepareResponse {
    const args = parseBotSpaceTransferPrepareArgs(raw);
    if (!args) throw invalid();
    this.#actor(current, args.threadId);
    try {
      return this.#transfers.prepare(current, {
        sourceRefs: args.sourceRefs, toSpaceId: args.toSpaceId, targetRef: args.targetRef,
        ...(args.title === undefined ? {} : { title: args.title }),
      });
    } catch (error) {
      throw asBotError(error);
    }
  }

  confirmTransfer(current: SpaceActor, raw: unknown): BotSpaceTransferConfirmResponse {
    const args = parseBotSpaceTransferConfirmArgs(raw);
    if (!args) throw invalid();
    this.#actor(current, args.threadId);
    try {
      return this.#transfers.confirm(current, { transferId: args.transferId, digest: args.digest, decision: args.decision });
    } catch (error) {
      throw asBotError(error);
    }
  }

  /**
   * Wire form of `bot/space/transfer/confirm`: with a configured writer an approval is written in the
   * same request, exactly once, and reported as `written` (verified) or `unknown` (upstream outcome
   * cannot be known; never offered again). Without a writer the single-use `approvedRef` is returned.
   */
  async confirmAndWrite(current: SpaceActor, raw: unknown): Promise<BotSpaceTransferConfirmResponse> {
    const decided = this.confirmTransfer(current, raw);
    if (decided.state !== "approved" || !decided.approvedRef || !this.#writer) return decided;
    try {
      await this.writeApproved(current, decided.approvedRef);
      return { state: "written" };
    } catch (error) {
      if (error instanceof BotError && (error.details as { state?: unknown } | undefined)?.state === "unknown") return { state: "unknown" };
      throw asBotError(error);
    }
  }

  /** Node-internal follow-up: writes an approved transfer once through the configured target writer. */
  async writeApproved(current: SpaceActor, approvedRef: string): Promise<{ state: "written"; pageId: string }> {
    if (!this.#writer) throw scopeDenied("scope/denied: no transfer target writer");
    try {
      return await this.#transfers.consume(current, approvedRef, this.#writer);
    } catch (error) {
      if (error instanceof BotError) throw error;
      // Upstream outcome is unknown; the reference is already consumed and never offered again.
      throw new BotError("permission/denied", "scope/denied: transfer result unknown", { state: "unknown" });
    }
  }

  async classifyMemory(current: SpaceActor, raw: unknown): Promise<BotSpaceMemoryClassifyResponse> {
    const args = parseBotSpaceMemoryClassifyArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    if (!this.#migration || actor.private !== true) throw scopeDenied();
    if (args.targetLevel === "space") {
      const allowed = this.#router.allowedSpace(actor, args.spaceId!);
      if (!allowed || actor.accountId !== allowed.policy.ownerAccountId) throw scopeDenied();
    }
    try {
      const result = await this.#migration.classify(current, {
        batchId: args.batchId,
        memoryIds: args.memoryIds,
        targetLevel: args.targetLevel,
        ...(args.spaceId === undefined ? {} : { spaceId: args.spaceId }),
        ...(args.explicitSourceId === undefined ? {} : { explicitSourceId: args.explicitSourceId }),
      });
      if (!result || !Number.isSafeInteger(result.revision) || result.revision < 0 ||
          !Number.isSafeInteger(result.changed) || result.changed < 0) throw scopeDenied();
      return { revision: result.revision, changed: result.changed };
    } catch (error) {
      throw asBotError(error);
    }
  }

  listMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryListResponse {
    const args = parseBotSpaceMemoryListArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    if (actor.private !== true) throw scopeDenied();
    const limit = args.limit ?? 50;
    const offset = args.offset ?? 0;
    if (args.level === "unclassified") {
      if (!this.#migration?.preview) throw scopeDenied();
      let page;
      try {
        page = this.#migration.preview(current, { limit, offset });
      } catch (error) {
        throw asBotError(error);
      }
      return {
        total: page.total,
        items: page.items.map(item => ({
          memoryId: item.memoryId, level: "unclassified", legacyLevel: item.level, category: item.category,
          content: item.content, pinned: item.pinned, locked: item.locked, createdAt: item.createdAt, updatedAt: item.updatedAt,
        })),
      };
    }
    const view = this.#view(actor, args.level, args.spaceId);
    const memory = this.#memory!;
    const scope = args.level === "global" ? "account" as const : "bot" as const;
    const botId = view.spaceId === null ? undefined : spaceMemoryPartition(view.botId, view.spaceId);
    const all: BotMemoryItem[] = [];
    for (let page = 0; ; page++) {
      const listed = memory.store.list({ scope, accountId: actor.accountId, ...(botId ? { botId } : {}), limit: 200, offset: page * 200 });
      all.push(...listed.items);
      if (listed.items.length < 200 || all.length >= listed.total) break;
    }
    const visible = args.level === "global" ? all.filter(item => memory.hasEvidence(actor.accountId, item.memoryId)) : all;
    return {
      total: visible.length,
      items: visible.slice(offset, offset + limit).map(item => this.#entry(actor, args.level as "global" | "space", item, view)),
    };
  }

  undoMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryUndoResponse {
    const args = parseBotSpaceMemoryUndoArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    if (!this.#migration?.undo || actor.private !== true) throw scopeDenied();
    try {
      const result = this.#migration.undo(current, { batchId: args.batchId });
      return { revision: result.revision, changed: result.changed };
    } catch (error) {
      throw asBotError(error);
    }
  }

  deleteMemory(current: SpaceActor, raw: unknown): BotSpaceMemoryDeleteResponse {
    const args = parseBotSpaceMemoryDeleteArgs(raw);
    if (!args) throw invalid();
    const actor = this.#actor(current, args.threadId);
    if (actor.private !== true) throw scopeDenied();
    const view = this.#view(actor, args.level, args.spaceId);
    try {
      return { deleted: this.#memory!.deleteVisible(view, args.level, args.memoryId, "user").deleted };
    } catch (error) {
      throw asBotError(error);
    }
  }

  /** Owner memory view: global items of this account, or one space the live policy allows. */
  #view(actor: LiveActor, level: "global" | "space", spaceId: string | undefined): SpaceMemoryView {
    if (!this.#memory) throw scopeDenied();
    if (level === "global") return { accountId: actor.accountId, botId: actor.botId, spaceId: null, includeGlobal: true };
    if (!spaceId || !this.#router.allowedSpace(actor, spaceId)) throw scopeDenied();
    return { accountId: actor.accountId, botId: actor.botId, spaceId, includeGlobal: false };
  }

  #entry(actor: LiveActor, level: "global" | "space", item: BotMemoryItem, view: SpaceMemoryView): BotSpaceMemoryEntry {
    const base = {
      memoryId: item.memoryId, level, category: item.category, content: item.content,
      pinned: item.pinned, locked: item.locked, createdAt: item.createdAt, updatedAt: item.updatedAt,
    };
    if (level === "space") return { ...base, spaceId: view.spaceId! };
    return { ...base, evidence: this.#memory!.evidence(actor.accountId, item.memoryId)!.kind };
  }

  #actor(current: SpaceActor, threadId: string): LiveActor {
    const actor = typeof current === "function" ? current() : undefined;
    if (!actor || actor.threadId !== threadId || actor.threadId.startsWith("group:")) throw scopeDenied();
    return actor;
  }

  #item(actor: LiveActor, entry: { spaceId: string; kind: BotSpaceItem["kind"]; revision: number; egress: boolean }): BotSpaceItem {
    const label = this.#labels.get(actor.accountId, actor.botId, entry.spaceId);
    const base = { spaceId: entry.spaceId, kind: entry.kind, revision: entry.revision, egress: entry.egress === true };
    return label ? { ...base, label: label.label, labelRevision: label.revision } : { ...base, labelRevision: 0 };
  }
}
