/**
 * Pending-inbox queue projection → phone view model (protocol §5.13).
 *
 * DSH folds every durable `agent/inbox/spliced` event into an `inbox` session
 * projection whose value is `{"next-turn": UserMessage[], "next-step":
 * UserMessage[]}` (`@deepseek-ai/dsh-agent-loop` `inboxProjectionDefinition`).
 * The phone already receives that whole `values` map through
 * `session/projections` — it was simply never read, which is the direct reason
 * the queue UI "was never implemented".
 *
 * Two hard rules shape this module:
 *
 *  1. **Never fabricate state.** A missing `inbox` key is NOT an empty queue. The
 *     projection has two upstream sources and only one of them carries `inbox`:
 *     the live path (`liveProjections`, an attached Session) returns the full
 *     snapshot including `inbox`, while the cold path reads the persisted
 *     projection cache, where the agent-loop runtime projection is absent. So
 *     "no key" means "the host cannot tell us right now" and must render as
 *     `unknown`, never as "0 条排队". That is why {@link parseSessionQueue}
 *     returns a three-state discriminated union instead of a bare array: it is
 *     impossible to conflate the two.
 *  2. **Never throw.** This parses wire data from a host that may be older, newer
 *     or mid-migration. Every malformed entry is dropped; the page keeps
 *     rendering. A total function is the only acceptable shape for something
 *     that runs on every 5s poll.
 *
 * The parser is deliberately React-free and dependency-free so it can be unit
 * tested directly under `node --test` (RN component trees are not testable).
 */

import { extractUserAttachments } from "./parse.ts";

/** Which inbox list a queued message sits in. */
export type QueueTarget = "next-turn" | "next-step";

/**
 * One queued prompt as the phone renders it.
 *
 * `text` is the display summary. Attached messages include labels and cannot
 * be edited as plain text, which would discard their attachments.
 */
export interface QueuedMessageView {
  /** DSH `MessageId`; unique across both lists and stable across polls. */
  id: string;
  text: string;
  /** True only when every authoritative content block is valid text. */
  textOnly?: true;
  target: QueueTarget;
  /**
   * Client-minted `requestId` of the prompt that created this entry, when the
   * host recorded one (`source = {kind:'user', rpcId}`). This is what lets the
   * phone drop exactly its own optimistic row instead of guessing by text.
   */
  rpcId?: string;
}

/**
 * Three-state queue view. `unknown` and `ready` with zero items are NOT the same
 * claim and the UI must say different things:
 *
 *  - `unsupported`: the host does not advertise `session/projections` at all, so
 *    this phone can never learn the queue on this computer.
 *  - `unknown`: the projection was readable but did not carry a usable `inbox`
 *    (cold/unattached session, migration, older host). The queue exists but is
 *    unknowable right now — copy must say so, and stale rows must be dropped.
 *  - `ready`: the host reported a well-formed inbox. `items: []` is then a real,
 *    authoritative "nothing is queued".
 */
export type SessionQueueView =
  | { status: "unsupported" }
  | { status: "unknown"; reason: "absent" | "malformed" }
  | { status: "ready"; items: QueuedMessageView[] };

/** The two inbox lists in render order: next-step runs soonest, at the next step boundary. */
const TARGET_ORDER: readonly QueueTarget[] = ["next-step", "next-turn"];

/** Upstream `InboxTarget` keys, verbatim. */
const INBOX_KEYS: readonly QueueTarget[] = ["next-turn", "next-step"];

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Join the text blocks of one message.
 *
 * Only `{type:'text', text}` blocks contribute. Reasoning/image/file/tool blocks
 * are skipped: the queue row is a one-glance summary of what the user typed, and
 * rendering a queued image as text would be an invented description.
 */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const raw of content) {
    const block = asRecord(raw);
    if (block === undefined || block.type !== "text" || typeof block.text !== "string") continue;
    const trimmed = block.text.trim();
    if (trimmed.length > 0) parts.push(trimmed);
  }
  return parts.join("\n");
}

/**
 * Read the optional client requestId out of `source`.
 *
 * Upstream records `source = {kind:'user', rpcId}` for prompts submitted through
 * the RPC path, but treats `rpcId` as optional, so its absence is normal and
 * simply means "cannot correlate this row with an optimistic entry".
 */
function rpcIdOf(source: unknown): string | undefined {
  const record = asRecord(source);
  if (record === undefined || record.kind !== "user") return undefined;
  return typeof record.rpcId === "string" && record.rpcId.length > 0 ? record.rpcId : undefined;
}

/**
 * Parse one inbox list into views, dropping anything unusable.
 *
 * `seen` carries ids across BOTH lists: upstream guarantees a `MessageId` is
 * unique across the inbox, and a row appearing twice would render twice and make
 * "remove one" ambiguous, so the duplicate is dropped defensively.
 */
function parseList(value: unknown, target: QueueTarget, seen: Set<string>): QueuedMessageView[] {
  if (!Array.isArray(value)) return [];
  const out: QueuedMessageView[] = [];
  for (const raw of value) {
    const message = asRecord(raw);
    if (message === undefined) continue;
    // `role` is the one cheap discriminator that this really is a user prompt.
    // An assistant/tool message in the inbox would be a host bug; skip it rather
    // than render model output as the user's own queued text.
    if (message.role !== "user") continue;
    const id = typeof message.id === "string" ? message.id.trim() : "";
    if (id.length === 0 || seen.has(id)) continue;
    const labels = extractUserAttachments({ content: message.content }).map(a => `[${a.kind === "image" ? "图片" : "文件"}] ${a.name}`);
    const text = [...labels, textOf(message.content)].filter(Boolean).join("\n");
    if (text.length === 0) continue;
    seen.add(id);
    const rpcId = rpcIdOf(message.source);
    const textOnly = Array.isArray(message.content) && message.content.every((part) => {
      const block = asRecord(part);
      return block?.type === "text" && typeof block.text === "string";
    });
    out.push({ id, text, target, ...(textOnly ? { textOnly: true as const } : {}), ...(rpcId === undefined ? {} : { rpcId }) });
  }
  return out;
}

/**
 * Turn an `inbox` projection value into the phone's queue view.
 *
 * Total: never throws, for any input including `undefined`, arrays, strings and
 * deeply malformed objects.
 *
 * Ordering is `next-step` first, because those messages run at the very next
 * step boundary inside the current turn — they are the closest to being sent.
 * `next-turn` entries are whole queued turns that start later.
 */
export function parseInboxProjection(value: unknown): SessionQueueView {
  const inbox = asRecord(value);
  if (inbox === undefined) return { status: "unknown", reason: "absent" };
  // Presence, not truthiness: the host reports `{next-turn: [], next-step: []}`
  // for an idle-but-known queue, and BOTH arrays must be well-formed before the
  // phone is allowed to claim "nothing is queued".
  for (const key of INBOX_KEYS) {
    if (!Object.hasOwn(inbox, key) || !Array.isArray(inbox[key])) return { status: "unknown", reason: "malformed" };
  }
  const seen = new Set<string>();
  const items: QueuedMessageView[] = [];
  for (const target of TARGET_ORDER) items.push(...parseList(inbox[target], target, seen));
  return { status: "ready", items };
}

/** Raw `inbox` projection state: the two upstream lists, unparsed. */
export interface RawInbox {
  "next-turn": readonly unknown[];
  "next-step": readonly unknown[];
}

/** Accept a well-formed raw `inbox` value; anything else is unknown. */
export function rawInbox(value: unknown): RawInbox | undefined {
  const inbox = asRecord(value);
  if (inbox === undefined) return undefined;
  const nextTurn = inbox["next-turn"];
  const nextStep = inbox["next-step"];
  if (!Array.isArray(nextTurn) || !Array.isArray(nextStep)) return undefined;
  return { "next-turn": nextTurn, "next-step": nextStep };
}

function messageId(value: unknown): string | undefined {
  const id = asRecord(value)?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * Fold one durable `agent/inbox/spliced` payload into the raw inbox, mirroring
 * `@deepseek-ai/dsh-agent-loop` `inboxProjectionDefinition.apply`.
 *
 * The follow stream carries no projection frames, so this fold is how the phone
 * keeps the queue current between snapshots: a queued send, a steer (next-turn
 * → next-step), a claim at the step or turn boundary and a removal each commit
 * exactly one splice. Returns `undefined` when the splice cannot apply to the
 * known state (bad range, duplicate id, malformed payload); the caller must
 * then treat the queue as unknown until the next authoritative projection.
 */
export function applyInboxSplice(inbox: RawInbox, data: unknown): RawInbox | undefined {
  const splice = asRecord(data);
  if (splice === undefined) return undefined;
  const target = splice.target;
  if (target !== "next-turn" && target !== "next-step") return undefined;
  const list = inbox[target];
  const start = splice.start;
  const removedCount = splice.removedCount ?? 0;
  const inserted = splice.inserted ?? [];
  if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 || start > list.length) return undefined;
  if (typeof removedCount !== "number" || !Number.isSafeInteger(removedCount) || removedCount < 0
    || start + removedCount > list.length || !Array.isArray(inserted)) return undefined;
  const next = [...list.slice(0, start), ...inserted, ...list.slice(start + removedCount)];
  const result: RawInbox = target === "next-turn"
    ? { "next-turn": next, "next-step": inbox["next-step"] }
    : { "next-turn": inbox["next-turn"], "next-step": next };
  const ids = new Set<string>();
  for (const message of [...result["next-turn"], ...result["next-step"]]) {
    const id = messageId(message);
    if (id === undefined) continue;
    if (ids.has(id)) return undefined;
    ids.add(id);
  }
  return result;
}

/**
 * Extract the queue view from a raw `session/projections` response.
 *
 * Accepts every envelope the phone already understands for projections
 * (`{kind:'sequenced', values}`, `{kind:'migration-required', values}`, a bare
 * values map, or `null`) without importing the metrics normalizer, so this module
 * stays free of session-stats concerns. `migration-required` still carries a
 * `values` map but it is a *cached hints* payload, not the live inbox, so the
 * queue is reported as unknown rather than parsed from a stale cache.
 */
export function parseSessionQueue(projection: unknown): SessionQueueView {
  const envelope = asRecord(projection);
  if (envelope === undefined) {
    // `null` is the host's answer for "this session has no projection block at
    // all" — as unknowable as an absent key, and never "empty queue".
    return { status: "unknown", reason: "absent" };
  }
  if (envelope.kind === "migration-required") return { status: "unknown", reason: "absent" };
  // Mirrors `unwrapSessionProjections`: a kind other than `sequenced` (or a bare
  // values map) is not live authority — cached listing watermarks and unknown
  // future envelopes must not be read as the current queue.
  if (envelope.kind !== undefined && envelope.kind !== "sequenced") return { status: "unknown", reason: "absent" };
  const values = Object.hasOwn(envelope, "values") ? asRecord(envelope.values) : envelope;
  if (values === undefined) return { status: "unknown", reason: "absent" };
  return parseInboxProjection(values.inbox);
}

/**
 * Reconcile optimistic local rows against the authoritative view.
 *
 * The phone shows a row the instant `session/send` is accepted, then replaces it
 * with the durable entry. The two can disagree for a poll or two (the projection
 * is read every 5s), so the rule is:
 *
 *  - a pending row whose `requestId` now appears in the authoritative `items` is
 *    settled — the durable row supersedes it;
 *  - a pending row whose `requestId` never appears AND whose grace window has
 *    expired is a phantom (the prompt ran as a `steer`, was removed elsewhere, or
 *    failed after acceptance) and is dropped;
 *  - while the view is `unknown`, nothing may be settled: the host cannot
 *    confirm or deny, so pending rows keep their place for the grace window
 *    instead of being silently promoted to "sent".
 *
 * The function is pure so the drop/keep policy is unit-testable without a store.
 */
export function reconcilePendingQueue(
  pending: readonly QueuedMessageView[],
  view: SessionQueueView,
  nowMs: number,
  graceMs: number,
  receivedAt: (requestId: string) => number | undefined,
): QueuedMessageView[] {
  if (pending.length === 0) return [];
  const authoritative = view.status === "ready" ? view.items : [];
  const authoritativeIds = new Set(authoritative.map((item) => item.id));
  const authoritativeRpcIds = new Set(
    authoritative.map((item) => item.rpcId).filter((rpcId): rpcId is string => rpcId !== undefined),
  );
  const kept: QueuedMessageView[] = [];
  for (const row of pending) {
    // Already represented by a durable item: the authoritative row wins.
    if (authoritativeIds.has(row.id)) continue;
    if (row.rpcId !== undefined && authoritativeRpcIds.has(row.rpcId)) continue;
    const since = receivedAt(row.rpcId ?? row.id) ?? nowMs;
    if (nowMs - since >= graceMs) continue;
    kept.push(row);
  }
  return kept;
}

/**
 * Merge durable and pending rows for rendering.
 *
 * Pending rows are appended after their target's durable rows, so a message the
 * user just queued appears at the bottom of its own group (the position it will
 * actually run in) instead of at the top where it would read as "sent first".
 */
export function composeQueueRows(
  view: SessionQueueView,
  pending: readonly QueuedMessageView[],
): QueuedMessageView[] {
  const durable = view.status === "ready" ? view.items : [];
  const pendingIds = new Set(durable.map((item) => item.id));
  const pendingRpcIds = new Set(
    durable.map((item) => item.rpcId).filter((rpcId): rpcId is string => rpcId !== undefined),
  );
  const extra = pending.filter((row) => !pendingIds.has(row.id)
    && (row.rpcId === undefined || !pendingRpcIds.has(row.rpcId)));
  if (extra.length === 0) return [...durable];
  const merged: QueuedMessageView[] = [];
  for (const target of TARGET_ORDER) {
    merged.push(...durable.filter((item) => item.target === target));
    merged.push(...extra.filter((item) => item.target === target));
  }
  return merged;
}

/** Localized labels shared by the strip and the sheet. */
export function queueTargetLabel(target: QueueTarget): string {
  return target === "next-step" ? "下一步执行" : "下一回合";
}

/**
 * One-line strip summary. Pure so the "never claims 0 while unknown" rule is
 * directly testable.
 *
 * `count` is 0 only in the `items: []` case; every other branch uses words that
 * make the absence of knowledge explicit.
 */
export function queueStripSummary(
  view: SessionQueueView,
  pendingCount: number,
  options: { online: boolean; supported: boolean; error?: string },
): string {
  const visibleExtra = pendingCount > 0 ? ` +${String(pendingCount)} 待确认` : "";
  if (!options.online) return "连接后查看";
  if (!options.supported) return "电脑端不支持";
  if (options.error !== undefined) return "刷新失败 · 重试";
  if (view.status === "unsupported") return "电脑端不支持";
  if (view.status === "unknown") return "无法获取队列";
  const total = view.items.length + pendingCount;
  return total === 0 ? "队列为空" : `${String(view.items.length)} 条排队${visibleExtra}`;
}

/**
 * Explanation shown inside the sheet for a non-ready view. Distinguishing
 * `absent` from `malformed` matters to the user: one means "wait until the agent
 * is attached", the other means the host sent something this App cannot read.
 */
export function queueEmptyExplanation(view: SessionQueueView): string {
  if (view.status === "unsupported") return "这台电脑没有提供会话队列投影，升级电脑端桥接插件后可以查看排队消息。";
  if (view.status === "unknown") {
    return view.reason === "malformed"
      ? "电脑返回的队列数据无法识别，已暂时隐藏，不会显示推测内容。"
      : "电脑当前没有提供队列信息（会话未运行时不会上报队列），这里不会显示猜测内容。";
  }
  return "当前没有排队等待发送的消息。在生成过程中发送的指令会先进入队列。";
}
