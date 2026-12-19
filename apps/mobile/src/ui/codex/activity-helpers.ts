import type { SessionActivityHistoryValue, SessionJob, SessionJobChunk, SessionJobOutputValue, SessionRecord } from "@dsh-mobile/protocol";
import { ChatRowsCache, createChatReducer } from "../../chat/index.ts";
import { transcriptRows, type TranscriptRow } from "../../chat/transcript.ts";

export const JOB_OUTPUT_MAX_CHARS = 262_144;

export interface JobOutputSegment {
  readonly channel: "stdout" | "stderr" | "log" | "gap";
  readonly text: string;
}

export interface JobOutputBuffer {
  readonly job: SessionJob;
  readonly next: number;
  readonly lossy: boolean;
  readonly truncated: boolean;
  readonly displayTrimmed: boolean;
  readonly segments: readonly JobOutputSegment[];
  readonly plainText: string;
}

const GAP_MARKER = "…（中间部分输出已略去）…";

function appendSegment(segments: JobOutputSegment[], channel: JobOutputSegment["channel"], text: string): void {
  if (!text) return;
  const last = segments.at(-1);
  if (last && last.channel === channel) {
    segments[segments.length - 1] = { channel, text: last.text + text };
    return;
  }
  segments.push({ channel, text });
}

function appendChunkList(segments: JobOutputSegment[], chunks: readonly SessionJobChunk[], hadContent: boolean): void {
  let hasContent = hadContent;
  for (const chunk of chunks) {
    if (chunk.gapBefore) {
      const needsLeadingNewline = hasContent && !(segments.at(-1)?.text.endsWith("\n") ?? false);
      appendSegment(segments, "gap", `${needsLeadingNewline ? "\n" : ""}${GAP_MARKER}\n`);
      hasContent = true;
    }
    if (chunk.text.length > 0) {
      appendSegment(segments, chunk.channel ?? "stdout", chunk.text);
      hasContent = true;
    }
  }
}

export function appendJobOutput(
  previous: JobOutputBuffer | null,
  response: SessionJobOutputValue,
  maxChars = JOB_OUTPUT_MAX_CHARS,
): JobOutputBuffer {
  const baseSegments: JobOutputSegment[] = previous && response.next >= previous.next
    ? [...previous.segments]
    : [];
  const baseTrimmed = previous && response.next >= previous.next ? previous.displayTrimmed : false;
  const baseLossy = previous && response.next >= previous.next ? previous.lossy : false;

  appendChunkList(baseSegments, response.chunks, baseSegments.length > 0);

  let total = baseSegments.reduce((sum, seg) => sum + seg.text.length, 0);
  let displayTrimmed = baseTrimmed;
  while (total > maxChars && baseSegments.length > 0) {
    displayTrimmed = true;
    const excess = total - maxChars;
    const head = baseSegments[0]!;
    if (head.text.length <= excess) {
      total -= head.text.length;
      baseSegments.shift();
    } else {
      baseSegments[0] = { channel: head.channel, text: head.text.slice(excess) };
      total = maxChars;
      break;
    }
  }

  return {
    job: response.job,
    next: response.next,
    lossy: baseLossy || response.lossy,
    truncated: response.truncated,
    displayTrimmed,
    segments: baseSegments,
    plainText: baseSegments.map((seg) => seg.text).join(""),
  };
}

export function jobSummaryLabel(job: SessionJob): string {
  return job.label.trim().split(/\r\n|[\r\n]/, 1)[0] || job.kind || job.id;
}

export function oldestRecordSeq(records: readonly SessionRecord[]): number | undefined {
  let oldest: number | undefined;
  for (const record of records) {
    const seq = record.event.seq;
    if (oldest === undefined || seq < oldest) oldest = seq;
  }
  return oldest;
}

export function buildSubagentRows(
  childSessionId: string,
  cursor: number,
  records: readonly SessionRecord[],
  hasMore: boolean,
): TranscriptRow[] {
  const reducer = createChatReducer(childSessionId);
  reducer.applySnapshot({ cursor, records: [...records], hasMore, projections: {} }, childSessionId);
  // transcriptRows returns newest-first for inverted FlatList; reverse for chronological display.
  return transcriptRows(new ChatRowsCache().getRows(reducer.getState(), [], null)).reverse();
}

export function mergeAgentHistory(current: SessionActivityHistoryValue | null, page: SessionActivityHistoryValue, older: boolean) {
  if (!current || current.childSessionId !== page.childSessionId || current.sessionId !== page.sessionId) return page;
  const [first, last] = older ? [page, current] : [current, page];
  const seen = new Set(last.records.map(({ event }) => event.seq));
  // A disjoint latest page may have skipped events. Restart paging from that cut instead of hiding a gap.
  if (!older && (!page.hasMore || !current.records.some(({ event }) => seen.has(event.seq)))) return page;
  const records = [...first.records.filter(({ event }) => !seen.has(event.seq)), ...last.records];
  return { ...last, records, hasMore: first.hasMore, truncated: first.truncated || last.truncated };
}

export function recordedUserMessages(records: readonly SessionRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const { event: { type, data } } of records) {
    if (type === "user/message" && data && typeof data === "object" && "id" in data && typeof data.id === "string") ids.add(data.id);
  }
  return ids;
}
