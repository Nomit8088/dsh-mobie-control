/**
 * Inline `@Bot` mentions for the group composer. The mention lives in the message text, like a messenger;
 * the Bot IDs sent with the message are derived from the `@name` tokens that remain at send time.
 */

export interface MentionCandidate {
  readonly botId: string;
  readonly displayName: string;
}

export interface MentionQuery {
  /** Index of the `@` that opened the query. */
  readonly start: number;
  readonly query: string;
}

const MAX_QUERY = 24;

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
