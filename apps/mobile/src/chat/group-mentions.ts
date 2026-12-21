/**
 * Inline `@Bot` mentions for the group composer. Selections picked from the candidate list or inserted
 * by long-pressing a Bot avatar carry a stable `botId` binding anchored to the token span inside the draft,
 * so reordering, renaming, or editing surrounding text never switches the recipient.
 */

export interface MentionCandidate {
  readonly botId: string;
  readonly displayName: string;
}

export interface MentionMember extends MentionCandidate {
  readonly status?: "active" | "removed";
  readonly ready?: boolean;
}

export interface MentionQuery {
  /** Index of the `@` that opened the query. */
  readonly start: number;
  readonly query: string;
}

export interface MentionBinding {
  readonly botId: string;
  readonly displayName: string;
  /** Exact `@Name` text inserted into the draft at selection time. */
  readonly tokenText: string;
  readonly start: number;
  readonly end: number;
}

export interface MentionIssue {
  readonly botId: string;
  readonly displayName: string;
  readonly reason: "removed" | "unavailable";
}

export interface MentionResolution {
  readonly botIds: readonly string[];
  readonly missing: readonly MentionIssue[];
  readonly ambiguous: readonly string[];
}

const MAX_QUERY = 24;

/** Returns display names that appear more than once in `candidates`. */
export function duplicateMentionNames(candidates: readonly MentionCandidate[]): Set<string> {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    if (!candidate.displayName) continue;
    counts.set(candidate.displayName, (counts.get(candidate.displayName) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [name, count] of counts) if (count > 1) duplicates.add(name);
  return duplicates;
}

/** The `@query` the cursor is in, if any. A space, line break or a second `@` ends the query. */
export function activeMentionQuery(draft: string, cursor: number): MentionQuery | null {
  if (cursor < 1 || cursor > draft.length) return null;
  const start = draft.lastIndexOf("@", cursor - 1);
  if (start < 0 || cursor - start - 1 > MAX_QUERY) return null;
  const query = draft.slice(start + 1, cursor);
  return /[\s@]/u.test(query) ? null : { start, query };
}

export function filterMentionCandidates<T extends MentionCandidate>(candidates: readonly T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? candidates.filter(candidate => candidate.displayName.toLocaleLowerCase().includes(needle)) : [...candidates];
}

/** Replaces the active `@query` with `@Name ` and returns the new draft and cursor. */
export function insertMention(draft: string, query: MentionQuery, cursor: number, displayName: string): { draft: string; cursor: number } {
  const token = `@${displayName} `;
  const after = draft.slice(cursor).replace(/^ /u, "");
  return { draft: `${draft.slice(0, query.start)}${token}${after}`, cursor: query.start + token.length };
}

/** Inserts `@Name ` at the cursor, e.g. after a long press on a Bot avatar. */
export function insertMentionAt(draft: string, cursor: number, displayName: string): { draft: string; cursor: number } {
  const at = Math.max(0, Math.min(cursor, draft.length));
  return insertMention(draft, { start: at, query: "" }, at, displayName);
}

/** Keeps surviving bindings aligned across a known `[editStart, editEnd)` replacement. */
function relocateBindings(
  nextDraft: string,
  bindings: readonly MentionBinding[],
  editStart: number,
  editEnd: number,
  insertedLength: number,
): MentionBinding[] {
  const delta = insertedLength - (editEnd - editStart);
  const next: MentionBinding[] = [];
  for (const binding of bindings) {
    let start: number;
    let end: number;
    if (binding.end <= editStart) {
      start = binding.start;
      end = binding.end;
    } else if (binding.start >= editEnd) {
      start = binding.start + delta;
      end = binding.end + delta;
    } else {
      continue;
    }
    if (start >= 0 && end <= nextDraft.length && nextDraft.slice(start, end) === binding.tokenText) {
      next.push(start === binding.start && end === binding.end ? binding : { ...binding, start, end });
    }
  }
  return next;
}

/** Shifts existing bindings after a freeform draft edit using a minimal prefix/suffix diff. */
export function shiftMentionBindings(
  prevDraft: string,
  nextDraft: string,
  bindings: readonly MentionBinding[],
): MentionBinding[] {
  if (!bindings.length || prevDraft === nextDraft) return [...bindings];
  let prefix = 0;
  const maxPrefix = Math.min(prevDraft.length, nextDraft.length);
  while (prefix < maxPrefix && prevDraft.charCodeAt(prefix) === nextDraft.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  const maxSuffix = Math.min(prevDraft.length - prefix, nextDraft.length - prefix);
  while (
    suffix < maxSuffix
    && prevDraft.charCodeAt(prevDraft.length - 1 - suffix) === nextDraft.charCodeAt(nextDraft.length - 1 - suffix)
  ) {
    suffix++;
  }
  return relocateBindings(nextDraft, bindings, prefix, prevDraft.length - suffix, nextDraft.length - prefix - suffix);
}

/** Replaces the active `@query` with `@Name ` and binds that span to `bot.botId`. */
export function insertMentionWithBindings(
  draft: string,
  bindings: readonly MentionBinding[],
  query: MentionQuery,
  cursor: number,
  bot: MentionCandidate,
): { draft: string; cursor: number; bindings: MentionBinding[] } {
  const tokenText = `@${bot.displayName}`;
  const inserted = `${tokenText} `;
  const rawAfter = draft.slice(cursor);
  const strippedSpace = rawAfter.startsWith(" ") ? 1 : 0;
  const editEnd = cursor + strippedSpace;
  const nextDraft = `${draft.slice(0, query.start)}${inserted}${rawAfter.slice(strippedSpace)}`;
  const nextBindings = relocateBindings(nextDraft, bindings, query.start, editEnd, inserted.length);
  if (bot.displayName.length > 0) {
    nextBindings.push({
      botId: bot.botId,
      displayName: bot.displayName,
      tokenText,
      start: query.start,
      end: query.start + tokenText.length,
    });
    nextBindings.sort((a, b) => a.start - b.start);
  }
  return { draft: nextDraft, cursor: query.start + inserted.length, bindings: nextBindings };
}

/** Inserts `@Name ` at the cursor and binds that span to `bot.botId` (e.g. avatar long press). */
export function insertMentionAtWithBindings(
  draft: string,
  bindings: readonly MentionBinding[],
  cursor: number,
  bot: MentionCandidate,
): { draft: string; cursor: number; bindings: MentionBinding[] } {
  const at = Math.max(0, Math.min(cursor, draft.length));
  return insertMentionWithBindings(draft, bindings, { start: at, query: "" }, at, bot);
}

/** Finds every `@Name` occurrence. Longer names win where one name is a prefix of another. */
function mentionSpans<T extends MentionCandidate>(text: string, candidates: readonly T[]): { start: number; end: number; candidate: T }[] {
  const named = candidates.filter(candidate => candidate.displayName.length > 0)
    .sort((a, b) => b.displayName.length - a.displayName.length);
  const spans: { start: number; end: number; candidate: T }[] = [];
  for (let index = text.indexOf("@"); index >= 0; index = text.indexOf("@", index + 1)) {
    const candidate = named.find(item => text.startsWith(item.displayName, index + 1));
    if (!candidate) continue;
    const end = index + 1 + candidate.displayName.length;
    spans.push({ start: index, end, candidate });
    index = end - 1;
  }
  return spans;
}

/**
 * Resolves mention recipients in appearance order using explicit `botId` bindings first.
 * Removed or unavailable bound members are reported in `missing` instead of substituting same-name peers.
 * Unbound manually typed `@Name` tokens resolve only when unambiguous among `available`.
 */
export function resolveMentionTargets(
  text: string,
  bindings: readonly MentionBinding[],
  available: readonly MentionCandidate[],
  allMembers: readonly MentionMember[] = available,
): MentionResolution {
  const availableIds = new Set(available.map(candidate => candidate.botId));
  const membersById = new Map(allMembers.map(member => [member.botId, member]));
  const claimed: { start: number; end: number }[] = [];
  const events: Array<{ start: number; botId: string }> = [];
  const missing: MentionIssue[] = [];
  const missingIds = new Set<string>();

  for (const binding of [...bindings].sort((a, b) => a.start - b.start)) {
    if (binding.start < 0 || binding.end > text.length || text.slice(binding.start, binding.end) !== binding.tokenText) continue;
    if (claimed.some(span => binding.start < span.end && binding.end > span.start)) continue;
    claimed.push({ start: binding.start, end: binding.end });
    if (availableIds.has(binding.botId)) {
      events.push({ start: binding.start, botId: binding.botId });
    } else if (!missingIds.has(binding.botId)) {
      missingIds.add(binding.botId);
      const member = membersById.get(binding.botId);
      const reason = !member || member.status === "removed" ? "removed" : "unavailable";
      missing.push({ botId: binding.botId, displayName: member?.displayName ?? binding.displayName, reason });
    }
  }

  const byName = new Map<string, MentionCandidate[]>();
  for (const candidate of available) {
    if (!candidate.displayName) continue;
    const group = byName.get(candidate.displayName);
    if (group) group.push(candidate);
    else byName.set(candidate.displayName, [candidate]);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const ambiguous: string[] = [];
  for (let index = text.indexOf("@"); index >= 0; index = text.indexOf("@", index + 1)) {
    if (claimed.some(span => index >= span.start && index < span.end)) continue;
    const name = names.find(item => text.startsWith(item, index + 1));
    if (!name) continue;
    const end = index + 1 + name.length;
    if (claimed.some(span => index < span.end && end > span.start)) continue;
    const matches = byName.get(name)!;
    if (matches.length === 1) {
      events.push({ start: index, botId: matches[0]!.botId });
    } else if (!ambiguous.includes(name)) {
      ambiguous.push(name);
    }
    index = end - 1;
  }

  events.sort((a, b) => a.start - b.start);
  const botIds: string[] = [];
  for (const event of events) if (!botIds.includes(event.botId)) botIds.push(event.botId);
  return { botIds, missing, ambiguous };
}

/** User-facing error blocking send when a bound mention is gone or a manual `@Name` is ambiguous. */
export function mentionResolutionError(resolution: MentionResolution): string | null {
  if (resolution.missing.length) {
    const names = resolution.missing.map(item => `「${item.displayName}」`).join("、");
    const removed = resolution.missing.some(item => item.reason === "removed");
    return removed
      ? `所选成员 ${names} 已移除，请删掉对应 @ 后重新选择。`
      : `所选成员 ${names} 暂不可用，请删掉对应 @ 或重新选择。`;
  }
  if (resolution.ambiguous.length) {
    const names = resolution.ambiguous.map(name => `「${name}」`).join("、");
    return `群内有多个名为 ${names} 的成员，请从候选列表或长按头像重新选择。`;
  }
  return null;
}

/** Bot IDs in the order they are first mentioned; the group replies in this order. */
export function mentionedBotIds(text: string, candidates: readonly MentionCandidate[]): string[] {
  const ids: string[] = [];
  for (const { candidate } of mentionSpans(text, candidates)) if (!ids.includes(candidate.botId)) ids.push(candidate.botId);
  return ids;
}

/** Splits text into plain and `@Name` segments for highlighting inside a bubble. */
export function splitMentionText(text: string, candidates: readonly MentionCandidate[]): { text: string; mention: boolean }[] {
  const parts: { text: string; mention: boolean }[] = [];
  let cursor = 0;
  for (const span of mentionSpans(text, candidates)) {
    if (span.start > cursor) parts.push({ text: text.slice(cursor, span.start), mention: false });
    parts.push({ text: text.slice(span.start, span.end), mention: true });
    cursor = span.end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), mention: false });
  return parts;
}
