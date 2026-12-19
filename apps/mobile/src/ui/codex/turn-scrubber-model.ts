import type { TranscriptRow } from "../../chat/transcript.ts";
import { quotePreview } from "../../chat/quote-cards.ts";

export type ScrubRow = TranscriptRow & { deliveredFiles?: number; awaitingConfirmation?: boolean };

export interface TurnAnchor {
  fileCount?: number;
  hasError?: boolean;
  pending?: boolean;
  turnNumber: number;
  rowKey: string;
  rowIndex: number;
  userText: string;
  assistantPreview: string;
  time: number;
}

const MAX_USER_PREVIEW_CHARS = 80;
const MAX_ASSISTANT_PREVIEW_CHARS = 140;

function clampPreview(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function stripMarkdownForPreview(source: string): string {
  const cleaned = source
    .replace(/```[\s\S]*?```/g, (block) => {
      const inner = block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      return inner.trim() ? ` ${inner} ` : " ";
    })
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

export function extractTurnAnchors(rows: readonly ScrubRow[], pendingAtTail = false): TurnAnchor[] {
  const anchors: TurnAnchor[] = [];
  let current: TurnAnchor | null = null;

  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
    const row = rows[rowIndex];
    if (!row) continue;

    if (row.kind === "item" && row.item.kind === "user") {
      const rawText = quotePreview(row.item.text).replace(/\s+/g, " ").trim();
      const firstAttachment = row.item.attachments?.[0]?.name?.trim();
      const userText = rawText
        ? clampPreview(rawText, MAX_USER_PREVIEW_CHARS)
        : firstAttachment
          ? clampPreview(`[附件] ${firstAttachment}`, MAX_USER_PREVIEW_CHARS)
          : "[附件]";
      current = {
        turnNumber: anchors.length + 1,
        rowKey: row.key,
        rowIndex,
        userText,
        assistantPreview: "",
        time: row.item.time,
      };
      anchors.push(current);
      continue;
    }

    if (!current) continue;
    if (row.kind === "pending" || row.awaitingConfirmation) current.pending = true;
    if ((row.kind === "tool-group" && row.items.some(tool => tool.status === "error")) ||
        (row.kind === "item" && (row.item.kind === "tool" || row.item.kind === "command") && row.item.status === "error")) {
      current.hasError = true;
    }
    const count = row.kind === "item" && row.item.kind === "deliverable" ? row.item.files.length : row.deliveredFiles;
    if (count) current.fileCount = (current.fileCount ?? 0) + count;

    if (row.kind === "item" && row.item.kind === "assistant") {
      const preview = stripMarkdownForPreview(row.item.text);
      if (preview) current.assistantPreview = clampPreview(preview, MAX_ASSISTANT_PREVIEW_CHARS);
    } else if (row.kind === "streaming") {
      const preview = stripMarkdownForPreview(row.text);
      if (preview) current.assistantPreview = clampPreview(preview, MAX_ASSISTANT_PREVIEW_CHARS);
    }
  }

  const latest = anchors.at(-1);
  if (latest && pendingAtTail) latest.pending = true;
  return anchors;
}

export function activeTurnIndexFromVisibleRows(
  anchors: readonly TurnAnchor[],
  visibleRowIndices: readonly number[],
): number {
  if (anchors.length === 0) return -1;
  if (visibleRowIndices.length === 0) return anchors.length - 1;

  const visibleSet = new Set(visibleRowIndices);
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    if (anchor && visibleSet.has(anchor.rowIndex)) {
      return i;
    }
  }

  let maxVisible = -1;
  for (const index of visibleRowIndices) {
    if (index > maxVisible) maxVisible = index;
  }

  let owningIndex = -1;
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    if (anchor && anchor.rowIndex >= maxVisible) {
      owningIndex = i;
    }
  }
  return owningIndex >= 0 ? owningIndex : 0;
}

export function scrubberTickMetrics(
  index: number,
  activeIndex: number,
): { width: number; opacity: number; active: boolean } {
  const distance = Math.abs(index - activeIndex);
  if (distance === 0) return { width: 18, opacity: 1, active: true };
  if (distance === 1) return { width: 12, opacity: 0.65, active: false };
  if (distance === 2) return { width: 8, opacity: 0.42, active: false };
  return { width: 5, opacity: 0.25, active: false };
}

/** Compress the whole timeline, preserving important events between two visible ticks. */
export function timelineMarks(anchors: readonly TurnAnchor[], count: number, saved: ReadonlySet<string>) {
  const marks = Array.from({ length: count }, () => ({ pending: false, error: false, files: false, saved: false }));
  anchors.forEach((anchor, index) => {
    const mark = marks[Math.round(index / Math.max(1, anchors.length - 1) * (count - 1))];
    if (!mark) return;
    mark.pending ||= !!anchor.pending;
    mark.error ||= !!anchor.hasError;
    mark.files ||= !!anchor.fileCount;
    mark.saved ||= saved.has(anchor.rowKey);
  });
  return marks;
}
