/**
 * Durable reading anchor for one managed session.
 *
 * The phone stores `{ sessionId, seq }` and, on the next open, asks
 * `session/history` for the page ending at that seq. Thumbnail bytes and
 * draft text do not belong here.
 */

export interface ReadingPosition {
  readonly sessionId: string;
  readonly seq: number;
}

export function readingPositionKey(scopeKey: string, sessionId: string): string {
  return `reading/${encodeURIComponent(scopeKey)}/${encodeURIComponent(sessionId)}`;
}

export function encodeReadingPosition(position: ReadingPosition): string {
  return JSON.stringify({ sessionId: position.sessionId, seq: position.seq });
}

/** Reject a stored anchor that does not name this session or has no safe seq. */
export function parseReadingPosition(raw: string | null, sessionId: string): ReadingPosition | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as { sessionId?: unknown; seq?: unknown };
    if (value.sessionId !== sessionId || !Number.isSafeInteger(value.seq) || (value.seq as number) < 0) return null;
    return { sessionId, seq: value.seq as number };
  } catch {
    return null;
  }
}
