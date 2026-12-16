import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_SPACE_TRANSFER_MAX_REFS,
  BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES,
  BOT_SPACE_TRANSFER_TITLE_MAX,
  BotError,
  type BotSpaceSourceRef,
  type BotSpaceTargetRef,
  type BotSpaceTransferDecision,
  type BotSpaceTransferPreview,
  type BotSpaceTransferState,
} from "@dsh-mobile/protocol";
import { scopeDenied, type BotSpaceRouter, type SpaceActor } from "./space-scope.ts";
import type { BotThreadStore } from "./thread-store.ts";

/**
 * P7 confirmed cross-space transfer (design 09 场景二). Only a minimal, redacted candidate built on
 * the node from explicitly selected source messages may leave a space, and only after the owner
 * approves the exact preview. The approved reference is single use and lets a writer send exactly
 * the previewed title and text to the bound target root, never full source text or attachments.
 */

export const SPACE_TRANSFER_DEFAULT_TTL_MS = 10 * 60_000;
export const SPACE_TRANSFER_MIN_TTL_MS = 60_000;
export const SPACE_TRANSFER_MAX_TTL_MS = 30 * 60_000;
const DEFAULT_TITLE = "Transferred note";

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/**
 * `kingeye-db01`, `web-01`, `prod-mysql-3`: a dot-less host-like label whose later segments carry
 * digits. Two-part names with a single digit (`GPT-4`, `utf-8`) stay.
 */
function bareHost(match: string): string {
  const later = match.split("-").slice(1);
  return later.some(part => /\d/.test(part) && (/[A-Za-z]/.test(part) || part.length >= 2 || later.length >= 2))
    ? "[host removed]" : match;
}

/** Long base64, base64url or hex runs that look like keys rather than words. */
function encodedSecret(match: string): string {
  const body = match.replace(/=+$/, "");
  const digit = /\d/.test(body);
  const letter = /[A-Za-z]/.test(body);
  const mixedCase = /[a-z]/.test(body) && /[A-Z]/.test(body);
  return letter && (match.endsWith("=") || digit || (mixedCase && body.length >= 20) || (/[+/]/.test(body) && body.length >= 24))
    ? "[secret removed]" : match;
}

const CJK_SECRET_WORDS = "密码|口令|令牌|密钥|秘钥|私钥|凭据|凭证|访问码";
/** One printable-ASCII value character, stopping at separators, brackets and any non-ASCII text. */
const SECRET_VALUE = String.raw`[^\s;,()[\]<>"'\u0080-\uFFFF]`;

const REDACTIONS: ReadonlyArray<readonly [RegExp, string | ((match: string) => string)]> = [
  // Fenced and indented code, then inline code.
  [/```[\s\S]*?(?:```|$)/g, "[code removed]"],
  [/~~~[\s\S]*?(?:~~~|$)/g, "[code removed]"],
  [/(?:^|\n)(?:(?: {4}|\t)[^\n]*(?:\n|$))+/g, "\n[code removed]\n"],
  [/`[^`\n]*`/g, "[code]"],
  // Single-line SQL statements, up to the end of the line or the first `;` (kept).
  [/\b(?:select\s+(?:distinct\s+|top\s+\d+\s+)?(?:\*|[\w.`"[\]]+(?:\s*,\s*[\w.`"[\]]+)+|\w+\([^)\n]*\)|[\w.`"[\]]+)(?:\s+as\s+\w+)?\s+from\s+[\w.`"[\]]+|insert\s+(?:into|ignore)\b|update\s+[\w."`[\]]+\s+set\b|delete\s+from\b|replace\s+into\b|merge\s+into\b|(?:create|drop|alter|truncate)\s+(?:(?:or\s+replace|temporary|temp|unique|if\s+(?:not\s+)?exists)\s+)*(?:table|database|schema|index|view|user|role|function|procedure|trigger|sequence)\b|grant\s+[\w ,]+\s+on\b)[^\n;]*/gi, "[sql removed]"],
  // Credentials-looking tokens before anything splits them.
  [/\b(?:sk|pk|rk|ghp|gho|ghs|glpat|xox[abprs]|AKIA|ASIA|AIza)[-_A-Za-z0-9]{8,}\b/g, "[secret removed]"],
  [/\b(?:bearer|basic|token|password|passwd|pwd|secret|apikey|api_key)\s*[:=]\s*\S+/gi, "[secret removed]"],
  [/\b(?:token|password|passwd|pwd|secret|api[_-]?key|access[_-]?key)\s+(?:is|was|are)\s+\S+/gi, "[secret removed]"],
  [/\b[\w-]*(?:key|secret|token)\s*=\s*\S+/gi, "[secret removed]"],
  // CJK credential words: the printable-ASCII value after them, with or without 「是/为/:/=」.
  [new RegExp(`(?:${CJK_SECRET_WORDS}|token|api[_-]?key)\\s*(?:(?:改成|改为|设为|设置为|换成|更新为)了?|是|为|[:=])\\s*${SECRET_VALUE}{3,}`, "gi"), "[secret removed]"],
  [new RegExp(`(?:${CJK_SECRET_WORDS}|token|api[_-]?key)\\s*(?=${SECRET_VALUE}*\\d)${SECRET_VALUE}{4,}`, "gi"), "[secret removed]"],
  [new RegExp(`(?:账号|帐号|账户|帐户|用户名)\\s*(?:是|为|[:=])\\s*${SECRET_VALUE}{2,}`, "g"), "[secret removed]"],
  // Links, e-mail addresses, network addresses and host names.
  [/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s<>"'）)]+/gi, "[link removed]"],
  [/\bwww\.[^\s<>"'）)]+/gi, "[link removed]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email removed]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, "[address removed]"],
  // Phone numbers: CN mobile (optionally +86), CN landline, international `+…` and `(area) …` forms.
  [/(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d(?:[\s-]?\d{4}){2}(?!\d)/g, "[phone removed]"],
  [/(?<![\d+])\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){1,4}(?!\d)/g, "[phone removed]"],
  [/(?<!\d)\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{4}(?!\d)/g, "[phone removed]"],
  [/(?<!\d)0\d{2,3}-\d{7,8}(?!\d)/g, "[phone removed]"],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?/gi, "[address removed]"],
  [/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?\b/gi, "[host removed]"],
  [/\b(?:localhost|[a-z0-9-]+\.(?:local|lan|internal|corp|intranet|home))(?::\d{1,5})?\b/gi, "[host removed]"],
  // Paths and obvious internal identifiers.
  [/(?:[A-Za-z]:\\|\\\\)[^\s]+/g, "[path removed]"],
  [/(?:^|(?<=[\s(（"'“]))~?(?:\/[\w.@-]+){2,}\/?/g, "[path removed]"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id removed]"],
  [/\b[0-9a-f]{16,}\b/gi, "[id removed]"],
  [/(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{16,}={0,2}(?![A-Za-z0-9+/=_-])/g, encodedSecret],
  [/\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_-]{3,}\b/g, "[id removed]"],
  [/(?<![\w.@/-])[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+(?![\w-])/g, bareHost],
];

/**
 * Characters that render as nothing or only modify a neighbour: controls (except newline and tab),
 * format characters, default-ignorable code points (U+034F, variation selectors U+FE00–FE0F and
 * U+E0100–E01EF, Hangul fillers U+115F/U+1160/U+3164/U+FFA0, zero-width characters, soft hyphen).
 */
const HIDDEN = /[^\P{Cc}\n\t]|\p{Cf}|\p{Default_Ignorable_Code_Point}/gu;

/**
 * Removes content that should not move between spaces: code, links, e-mail, phone numbers, network
 * addresses, host names, paths, secrets, SQL and internal identifiers. Before any pattern runs the
 * input is NFKC-normalized and stripped of hidden characters (see `HIDDEN`) and of combining marks
 * stacked on ASCII, and ideographic full stops between ASCII letters or digits become `.`, so hidden
 * or look-alike characters cannot split a token. The result is the exact preview text the owner
 * approves. Over-redaction is accepted; this is best effort and the owner's review of the preview
 * is the actual gate.
 */
export function redactTransferText(value: string): string {
  let text = String(value)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")
    .replace(HIDDEN, "")
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(HIDDEN, "")
    .replace(/(?<=[\x21-\x7e])\p{M}+/gu, "")
    .replace(/(?<=[A-Za-z0-9])[\u3002\uFF61](?=[A-Za-z0-9])/g, ".")
    .replace(/(?<=\d)[\u00B7\u2027\u30FB\uFF65](?=\d)/g, ".");
  for (const [pattern, replacement] of REDACTIONS) {
    text = typeof replacement === "string" ? text.replace(pattern, replacement) : text.replace(pattern, replacement);
  }
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/**
 * Wire states plus the node-internal `consuming`: an approved reference was claimed by one writer
 * that has not yet passed its final check. Nothing has been sent upstream in `consuming`.
 */
type StoredState = BotSpaceTransferState | "consuming";

interface TransferRow {
  transfer_id: string;
  platform_id: string;
  node_id: string;
  account_id: string;
  bot_id: string;
  display_thread_id: string;
  from_space_id: string;
  to_space_id: string;
  library_id: string;
  root_ref: string;
  source_refs: string;
  title: string;
  text: string;
  digest: string;
  state: StoredState;
  approved_ref: string | null;
  target_page_id: string | null;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
}

export interface SpaceTransferRecord {
  readonly transferId: string;
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly displayThreadId: string;
  readonly fromSpaceId: string;
  readonly toSpaceId: string;
  readonly targetRef: BotSpaceTargetRef;
  readonly sourceMessageIds: readonly string[];
  /** Empty once the transfer reaches a terminal state. */
  readonly title: string;
  readonly text: string;
  readonly digest: string;
  readonly state: StoredState;
  readonly approvedRef: string | null;
  readonly targetPageId: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly decidedAt: number | null;
}

function record(row: TransferRow): SpaceTransferRecord {
  return {
    transferId: row.transfer_id, platformId: row.platform_id, nodeId: row.node_id, accountId: row.account_id,
    botId: row.bot_id, displayThreadId: row.display_thread_id, fromSpaceId: row.from_space_id,
    toSpaceId: row.to_space_id, targetRef: { libraryId: row.library_id, rootRef: row.root_ref },
    sourceMessageIds: JSON.parse(row.source_refs) as string[], title: row.title, text: row.text, digest: row.digest,
    state: row.state, approvedRef: row.approved_ref, targetPageId: row.target_page_id, createdAt: row.created_at,
    expiresAt: row.expires_at, decidedAt: row.decided_at,
  };
}

const STATES_SQL = "'pending','approved','consuming','rejected','cancelled','expired','invalidated','written','unknown'";
const LIVE_STATES: readonly StoredState[] = ["pending", "approved", "consuming"];

/** `space_transfers` in `ledger.sqlite`. Holds message IDs and the preview only, never full source text. */
export class BotSpaceTransferStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS space_transfers (
        transfer_id TEXT PRIMARY KEY,
        platform_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        display_thread_id TEXT NOT NULL,
        from_space_id TEXT NOT NULL,
        to_space_id TEXT NOT NULL,
        library_id TEXT NOT NULL,
        root_ref TEXT NOT NULL,
        source_refs TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN (${STATES_SQL})),
        approved_ref TEXT UNIQUE,
        target_page_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        decided_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_space_transfers_owner ON space_transfers(account_id, bot_id);
      CREATE INDEX IF NOT EXISTS idx_space_transfers_expiry ON space_transfers(state, expires_at);
    `);
  }

  insert(row: Omit<SpaceTransferRecord, "state" | "approvedRef" | "targetPageId" | "decidedAt">): void {
    this.#db.prepare(`
      INSERT INTO space_transfers (transfer_id, platform_id, node_id, account_id, bot_id, display_thread_id,
        from_space_id, to_space_id, library_id, root_ref, source_refs, title, text, digest, state, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(row.transferId, row.platformId, row.nodeId, row.accountId, row.botId, row.displayThreadId,
      row.fromSpaceId, row.toSpaceId, row.targetRef.libraryId, row.targetRef.rootRef, JSON.stringify(row.sourceMessageIds),
      row.title, row.text, row.digest, row.createdAt, row.expiresAt);
  }

  get(transferId: string): SpaceTransferRecord | null {
    const row = this.#db.prepare("SELECT * FROM space_transfers WHERE transfer_id = ?").get(transferId) as TransferRow | undefined;
    return row ? record(row) : null;
  }

  byApprovedRef(approvedRef: string): SpaceTransferRecord | null {
    const row = this.#db.prepare("SELECT * FROM space_transfers WHERE approved_ref = ?").get(approvedRef) as TransferRow | undefined;
    return row ? record(row) : null;
  }

  /**
   * Atomic compare-and-set. Returns false when another caller already moved the row. Terminal
   * states drop the preview text so nothing transferable stays behind.
   */
  transition(transferId: string, from: StoredState, to: StoredState, now: number, patch: { approvedRef?: string; targetPageId?: string } = {}): boolean {
    const terminal = !LIVE_STATES.includes(to);
    const result = this.#db.prepare(`
      UPDATE space_transfers SET state = ?, decided_at = COALESCE(decided_at, ?),
        approved_ref = COALESCE(?, approved_ref), target_page_id = COALESCE(?, target_page_id),
        title = CASE WHEN ? THEN '' ELSE title END, text = CASE WHEN ? THEN '' ELSE text END
      WHERE transfer_id = ? AND state = ?
    `).run(to, now, patch.approvedRef ?? null, patch.targetPageId ?? null, terminal ? 1 : 0, terminal ? 1 : 0, transferId, from);
    return Number(result.changes) === 1;
  }

  /**
   * Moves every live (`pending`, `approved`, `consuming`) row past its deadline to `expired` and
   * drops its preview text. Returns the number of rows swept.
   */
  sweepExpired(now: number): number {
    const result = this.#db.prepare(`
      UPDATE space_transfers SET state = 'expired', decided_at = COALESCE(decided_at, ?), title = '', text = ''
      WHERE state IN ('pending', 'approved', 'consuming') AND expires_at <= ?
    `).run(now, now);
    return Number(result.changes);
  }

  forgetThread(botId: string, accountId: string, threadId: string): void {
    this.#db.prepare("DELETE FROM space_transfers WHERE bot_id = ? AND account_id = ? AND display_thread_id = ?").run(botId, accountId, threadId);
  }

  purge(botId: string | null, accountId: string): void {
    if (botId === null) this.#db.prepare("DELETE FROM space_transfers WHERE account_id = ?").run(accountId);
    else this.#db.prepare("DELETE FROM space_transfers WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
  }
}

// ---------------------------------------------------------------------------
// Transfer service
// ---------------------------------------------------------------------------

export interface SpaceTransferTarget {
  readonly platformId: string;
  readonly nodeId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly libraryId: string;
}

/** What a writer receives: exactly the approved preview and its bound target. */
export interface SpaceTransferDraft {
  readonly transferId: string;
  readonly toSpaceId: string;
  readonly libraryId: string;
  readonly rootRef: string;
  readonly title: string;
  readonly text: string;
}

/**
 * Writes the draft to the target and returns the created page. `check` re-validates the transfer
 * against live policy and target state and marks the commit point: call it immediately before the
 * upstream write. A writer that fails before `check()` passes leaves the transfer `invalidated`;
 * after it passes, a failure leaves it `unknown` and it is never offered again.
 */
export type SpaceTransferWriter = (draft: SpaceTransferDraft, check: () => void) => Promise<{ readonly pageId: string }>;

export interface BotSpaceTransfersOptions {
  readonly store: BotSpaceTransferStore;
  readonly router: BotSpaceRouter;
  readonly threads: Pick<BotThreadStore, "getIndexedMessage">;
  /**
   * Trusted, live root pages currently selected for a target library (node connection state), or
   * `undefined` when the library is disconnected. Never from tool arguments or the App.
   */
  readonly targetRoots: (target: SpaceTransferTarget) => readonly string[] | undefined;
  readonly now?: () => number;
  readonly ttlMs?: number;
}

export interface SpaceTransferPrepareInput {
  readonly sourceRefs: readonly BotSpaceSourceRef[];
  readonly toSpaceId: string;
  readonly targetRef: BotSpaceTargetRef;
  readonly title?: string;
}

export interface SpaceTransferPrepareResult {
  readonly transferId: string;
  readonly preview: BotSpaceTransferPreview;
  readonly digest: string;
  readonly expiresAt: number;
}

type LiveActor = NonNullable<ReturnType<SpaceActor>>;

interface AuthorizationSnapshot {
  readonly policyRevision: number;
  readonly source: { readonly spaceId: string; readonly revision: number; readonly egress: true };
  readonly target: { readonly spaceId: string; readonly revision: number };
  readonly binding: {
    readonly libraryId: string;
    readonly provider: string;
    readonly connectionId: string;
    readonly connectionRevision: number;
    readonly bindingRevision: number;
    readonly policyRevision: number;
  };
  readonly rootRef: string;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

function digestEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function argsInvalid(detail: string): BotError {
  return new BotError("protocol/args-invalid", detail);
}

function denied(detail: string, state?: StoredState): BotError {
  return new BotError("permission/denied", detail, state && state !== "consuming" ? { state } : undefined);
}

export class BotSpaceTransfers {
  readonly #store: BotSpaceTransferStore;
  readonly #router: BotSpaceRouter;
  readonly #threads: Pick<BotThreadStore, "getIndexedMessage">;
  readonly #targetRoots: BotSpaceTransfersOptions["targetRoots"];
  readonly #now: () => number;
  readonly #ttl: number;

  constructor(options: BotSpaceTransfersOptions) {
    this.#store = options.store;
    this.#router = options.router;
    this.#threads = options.threads;
    this.#targetRoots = options.targetRoots;
    this.#now = options.now ?? Date.now;
    const ttl = options.ttlMs ?? SPACE_TRANSFER_DEFAULT_TTL_MS;
    this.#ttl = Math.min(SPACE_TRANSFER_MAX_TTL_MS, Math.max(SPACE_TRANSFER_MIN_TTL_MS, Number.isSafeInteger(ttl) ? ttl : SPACE_TRANSFER_DEFAULT_TTL_MS));
  }

  get store(): BotSpaceTransferStore {
    return this.#store;
  }

  /**
   * Builds the minimal redacted candidate. Denied with no preview and no stored row unless the live
   * owner may use both spaces, the source allows egress and the target root is currently bound.
   */
  prepare(current: SpaceActor, input: SpaceTransferPrepareInput): SpaceTransferPrepareResult {
    const actor = this.#owner(current);
    this.#store.sweepExpired(this.#now());
    const refs = input.sourceRefs;
    if (!Array.isArray(refs) || refs.length === 0 || refs.length > BOT_SPACE_TRANSFER_MAX_REFS ||
        new Set(refs.map(ref => ref.messageId)).size !== refs.length) throw argsInvalid("transfer/source-refs");
    // Resolve source ownership from the index before reading any content into the candidate.
    const messages = refs.map(ref => {
      const message = this.#threads.getIndexedMessage(actor.botId, actor.accountId, ref.messageId);
      if (!message || message.spaceId === null || (message.role !== "user" && message.role !== "assistant") ||
          !this.#inDisplayThread(actor, message)) throw scopeDenied();
      return { ref, message };
    });
    const fromSpaceId = messages[0]!.message.spaceId!;
    if (messages.some(({ message }) => message.spaceId !== fromSpaceId)) throw scopeDenied("scope/denied: sources span several spaces");
    const snapshot = this.#authorize(actor, fromSpaceId, input.toSpaceId, input.targetRef);

    const parts: string[] = [];
    for (const { ref, message } of messages) {
      if (ref.excerpt !== undefined && (ref.excerpt.length === 0 || !message.content.includes(ref.excerpt))) {
        throw argsInvalid("transfer/excerpt-mismatch");
      }
      const part = redactTransferText(ref.excerpt ?? message.content);
      if (part) parts.push(part);
    }
    const text = parts.join("\n\n");
    const title = redactTransferText(input.title ?? DEFAULT_TITLE).replace(/\s+/g, " ").slice(0, BOT_SPACE_TRANSFER_TITLE_MAX).trim() || DEFAULT_TITLE;
    if (!text) throw argsInvalid("transfer/empty");
    const bytes = Buffer.byteLength(title, "utf8") + Buffer.byteLength(text, "utf8");
    if (bytes > BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES) throw argsInvalid("transfer/too-large");

    const now = this.#now();
    const expiresAt = now + this.#ttl;
    const transferId = `xfr_${randomBytes(16).toString("base64url")}`;
    const sourceMessageIds = refs.map(ref => ref.messageId);
    const targetRef = { libraryId: input.targetRef.libraryId, rootRef: input.targetRef.rootRef };
    const digest = this.#digest({ actor, displayThreadId: actor.threadId, fromSpaceId, toSpaceId: input.toSpaceId, targetRef,
      sourceMessageIds, title, text, expiresAt, snapshot });
    this.#store.insert({
      transferId, platformId: actor.platformId, nodeId: actor.nodeId, accountId: actor.accountId, botId: actor.botId,
      displayThreadId: actor.threadId, fromSpaceId, toSpaceId: input.toSpaceId, targetRef, sourceMessageIds,
      title, text, digest, createdAt: now, expiresAt,
    });
    return {
      transferId,
      preview: { fromSpaceId, toSpaceId: input.toSpaceId, targetRef, title, text, bytes },
      digest,
      expiresAt,
    };
  }

  /**
   * Single-use owner decision. Approve re-validates digest, expiry, target root and every
   * authorizing revision, then moves `pending → approved` atomically and returns `approvedRef`.
   * Reject and cancel never yield a reference.
   */
  confirm(current: SpaceActor, input: { readonly transferId: string; readonly digest: string; readonly decision: BotSpaceTransferDecision }):
    { state: BotSpaceTransferState; approvedRef?: string } {
    const actor = this.#owner(current);
    const now = this.#now();
    this.#store.sweepExpired(now);
    const row = this.#owned(actor, this.#store.get(input.transferId));
    if (row.state === "expired" && row.approvedRef === null) {
      if (input.decision === "approve") throw denied("scope/denied: transfer expired", "expired");
      return { state: "expired" };
    }
    if (row.state !== "pending") throw denied("scope/denied: transfer is no longer pending", row.state);
    if (typeof input.digest !== "string" || !digestEqual(row.digest, input.digest)) {
      this.#store.transition(row.transferId, "pending", "invalidated", now);
      throw denied("scope/denied: transfer digest mismatch", "invalidated");
    }
    if (input.decision === "reject" || input.decision === "cancel") {
      const state = input.decision === "reject" ? "rejected" : "cancelled";
      if (!this.#store.transition(row.transferId, "pending", state, now)) throw denied("scope/denied: transfer is no longer pending");
      return { state };
    }
    if (input.decision !== "approve") throw argsInvalid("transfer/decision");
    this.#revalidate(actor, row, "pending", now);
    const approvedRef = `apr_${randomBytes(16).toString("base64url")}`;
    if (!this.#store.transition(row.transferId, "pending", "approved", now, { approvedRef })) {
      throw denied("scope/denied: transfer is no longer pending");
    }
    return { state: "approved", approvedRef };
  }

  /**
   * Consumes an approved reference exactly once. The reference is claimed (`approved → consuming`)
   * before the writer runs. The writer's `check()` is the commit point: it re-validates and moves
   * the row to `unknown`, after which a crash or lost reply is never retried; a verified result
   * ends in `written`. Any failure before the commit point ends in `invalidated` (or `expired`)
   * because nothing was sent upstream; a writer that returns without a successful `check()` is
   * refused the same way. Only a recorded `unknown → written` transition reports `written`. The
   * writer receives only the previewed title and text.
   */
  async consume(current: SpaceActor, approvedRef: string, write: SpaceTransferWriter): Promise<{ state: "written"; pageId: string }> {
    const actor = this.#owner(current);
    if (typeof approvedRef !== "string" || !approvedRef) throw scopeDenied();
    const now = this.#now();
    this.#store.sweepExpired(now);
    const row = this.#owned(actor, this.#store.byApprovedRef(approvedRef));
    if (row.state === "expired") throw denied("scope/denied: transfer expired", "expired");
    if (row.state !== "approved") throw denied("scope/denied: approved reference already used", row.state);
    this.#revalidate(actor, row, "approved", now);
    if (!this.#store.transition(row.transferId, "approved", "consuming", now)) throw denied("scope/denied: approved reference already used");
    const draft: SpaceTransferDraft = Object.freeze({
      transferId: row.transferId, toSpaceId: row.toSpaceId, libraryId: row.targetRef.libraryId,
      rootRef: row.targetRef.rootRef, title: row.title, text: row.text,
    });
    let committed = false;
    const abandon = (state: "invalidated" | "expired") => {
      if (!committed) this.#store.transition(row.transferId, "consuming", state, this.#now());
    };
    const check = () => {
      const at = this.#now();
      const live = current();
      if (!live || live.platformId !== actor.platformId || live.nodeId !== actor.nodeId || live.accountId !== actor.accountId ||
          live.botId !== actor.botId || live.threadId !== actor.threadId || live.private !== true) {
        abandon("invalidated");
        throw scopeDenied();
      }
      if (at >= row.expiresAt) {
        abandon("expired");
        throw denied("scope/denied: transfer expired", committed ? "unknown" : "expired");
      }
      let digest: string;
      try {
        digest = this.#recompute(live, row, this.#authorize(live, row.fromSpaceId, row.toSpaceId, row.targetRef));
      } catch {
        abandon("invalidated");
        throw denied("scope/denied: transfer target or policy changed", committed ? "unknown" : "invalidated");
      }
      if (digest !== row.digest) {
        abandon("invalidated");
        throw denied("scope/denied: transfer target or policy changed", committed ? "unknown" : "invalidated");
      }
      if (!committed) {
        if (!this.#store.transition(row.transferId, "consuming", "unknown", at)) throw denied("scope/denied: approved reference already used");
        committed = true;
      }
    };
    let result: { readonly pageId: string } | undefined;
    try {
      result = await write(draft, check);
    } catch (error) {
      if (committed) throw error;
      // The final check was never passed, so nothing was sent upstream.
      abandon("invalidated");
      if (error instanceof BotError) throw error;
      throw denied("scope/denied: transfer was not written", "invalidated");
    }
    // Only a writer that passed its commit check (check() persisted `consuming → unknown`) and
    // whose final transition is recorded may be reported as written.
    if (!committed) {
      // The final check was never passed, so nothing was sent upstream.
      abandon("invalidated");
      const after = this.#store.get(row.transferId)?.state;
      throw denied("scope/denied: transfer was not written: the commit check was not passed",
        after === "expired" ? "expired" : "invalidated");
    }
    if (!result || typeof result.pageId !== "string" || !result.pageId) {
      throw denied("scope/denied: transfer result unknown", "unknown");
    }
    if (!this.#store.transition(row.transferId, "unknown", "written", this.#now(), { targetPageId: result.pageId })) {
      throw denied("scope/denied: transfer result unknown", "unknown");
    }
    return { state: "written", pageId: result.pageId };
  }

  #revalidate(actor: LiveActor, row: SpaceTransferRecord, from: StoredState, now: number): void {
    let snapshot: AuthorizationSnapshot;
    try {
      snapshot = this.#authorize(actor, row.fromSpaceId, row.toSpaceId, row.targetRef);
    } catch {
      this.#store.transition(row.transferId, from, "invalidated", now);
      throw denied("scope/denied: transfer target or policy changed", "invalidated");
    }
    if (this.#recompute(actor, row, snapshot) !== row.digest) {
      this.#store.transition(row.transferId, from, "invalidated", now);
      throw denied("scope/denied: transfer target or policy changed", "invalidated");
    }
  }

  #recompute(actor: LiveActor, row: SpaceTransferRecord, snapshot: AuthorizationSnapshot): string {
    return this.#digest({ actor, displayThreadId: row.displayThreadId, fromSpaceId: row.fromSpaceId, toSpaceId: row.toSpaceId,
      targetRef: row.targetRef, sourceMessageIds: row.sourceMessageIds, title: row.title, text: row.text,
      expiresAt: row.expiresAt, snapshot });
  }

  #digest(input: {
    actor: LiveActor; displayThreadId: string; fromSpaceId: string; toSpaceId: string; targetRef: BotSpaceTargetRef;
    sourceMessageIds: readonly string[]; title: string; text: string; expiresAt: number; snapshot: AuthorizationSnapshot;
  }): string {
    const previewBytes = Buffer.from(canonical({ title: input.title, text: input.text }), "utf8").toString("base64");
    return createHash("sha256").update(canonical({
      v: 1,
      platformId: input.actor.platformId,
      nodeId: input.actor.nodeId,
      accountId: input.actor.accountId,
      botId: input.actor.botId,
      displayThreadId: input.displayThreadId,
      previewBytes,
      fromSpaceId: input.fromSpaceId,
      toSpaceId: input.toSpaceId,
      targetRef: { libraryId: input.targetRef.libraryId, rootRef: input.targetRef.rootRef },
      sourceMessageIds: input.sourceMessageIds,
      revisions: input.snapshot,
      expiresAt: input.expiresAt,
    }), "utf8").digest("hex");
  }

  /** Live owner in a private chat; everything else is denied. */
  #owner(current: SpaceActor): LiveActor {
    const actor = typeof current === "function" ? current() : undefined;
    if (!actor || actor.private !== true || actor.threadId.startsWith("group:")) throw scopeDenied();
    return actor;
  }

  #owned(actor: LiveActor, row: SpaceTransferRecord | null): SpaceTransferRecord {
    if (!row || row.platformId !== actor.platformId || row.nodeId !== actor.nodeId || row.accountId !== actor.accountId ||
        row.botId !== actor.botId || row.displayThreadId !== actor.threadId) throw scopeDenied();
    return row;
  }

  #inDisplayThread(actor: LiveActor, message: { threadId: string; contextId: string | null }): boolean {
    if (message.threadId === actor.threadId) return message.contextId === actor.threadId;
    if (!message.contextId || message.contextId !== message.threadId) return false;
    return this.#router.store.context(actor.botId, actor.accountId, message.contextId)?.displayThreadId === actor.threadId;
  }

  #authorize(actor: LiveActor, fromSpaceId: string, toSpaceId: string, targetRef: BotSpaceTargetRef): AuthorizationSnapshot {
    if (fromSpaceId === toSpaceId) throw scopeDenied("scope/denied: transfer needs two spaces");
    const source = this.#router.allowedSpace(actor, fromSpaceId);
    if (!source || source.entry.egress !== true) throw scopeDenied("scope/denied: source space does not allow egress");
    const target = this.#router.allowedSpace(actor, toSpaceId);
    if (!target) throw scopeDenied();
    const { policy } = target;
    if (source.policy !== policy && source.policy.revision !== policy.revision) throw scopeDenied();
    if (actor.accountId !== policy.ownerAccountId) throw scopeDenied("scope/denied: transfers are owner-only");
    const matches = Array.isArray(policy.bindings)
      ? policy.bindings.filter(binding => binding.spaceId === toSpaceId && binding.libraryId === targetRef.libraryId) : [];
    const binding = matches[0];
    if (!binding || matches.length !== 1 || binding.enabled !== true || binding.connected !== true ||
        !Array.isArray(binding.actions) || !binding.actions.includes("write") ||
        binding.platformId !== actor.platformId || binding.nodeId !== actor.nodeId ||
        binding.accountId !== actor.accountId || binding.botId !== actor.botId) throw scopeDenied();
    const roots = this.#targetRoots({ platformId: actor.platformId, nodeId: actor.nodeId, accountId: actor.accountId,
      botId: actor.botId, spaceId: toSpaceId, libraryId: targetRef.libraryId });
    if (!Array.isArray(roots) || !roots.includes(targetRef.rootRef)) throw scopeDenied("scope/denied: target root is not bound");
    return {
      policyRevision: policy.revision,
      source: { spaceId: fromSpaceId, revision: source.entry.revision, egress: true },
      target: { spaceId: toSpaceId, revision: target.entry.revision },
      binding: {
        libraryId: binding.libraryId, provider: binding.provider, connectionId: binding.connectionId,
        connectionRevision: binding.connectionRevision, bindingRevision: binding.bindingRevision,
        policyRevision: binding.policyRevision,
      },
      rootRef: targetRef.rootRef,
    };
  }
}
