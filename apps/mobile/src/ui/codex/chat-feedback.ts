import type { ChatViewState } from "../../contracts/chat.ts";

/** Allow only rounding at the live edge, including overscroll beyond it. */
export function atLiveEdge(distance: number): boolean {
  return distance <= 1;
}

// Inverted lists grow down from index zero in native coordinates. The next
// cell's origin tracks both growth within the newest row and inserted rows.
// At zero let the list stay there without a native scroll-away / scroll-back.
export const historyAnchor = { minIndexForVisible: 1 } as const;

export interface LiveEdge {
  scope: string;
  ready: boolean;
  latest: string | undefined;
  streaming: boolean;
}

/** Only the new tail is eligible. History pagination keeps the tail key, and a
 * committed stream replaces content the reader already saw. */
export function incomingMessage(previous: LiveEdge, next: LiveEdge): string | undefined {
  if (!previous.ready || !next.ready || previous.scope !== next.scope || previous.latest === next.latest || previous.streaming) return;
  return next.latest;
}

/** Offset from the visual bottom of an inverted list to the top of the target card. */
export function cardOffset(containerHeight: number, top: number, viewportHeight: number): number {
  return Math.max(0, containerHeight - top - viewportHeight + 16);
}

export function turnSummary(chat: ChatViewState, start: number | undefined): string | undefined {
  const end = chat.turnBoundary;
  if (!end || end.running || start === undefined || start >= end.seq || chat.streaming && !chat.streaming.retainedUntilStepEnd) return;
  const reason = end.reason;
  const kind = reason && typeof reason === "object" && "kind" in reason ? reason.kind : undefined;
  const label = kind === "completed" ? "本轮已完成" : kind === "aborted" || kind === "interrupted" ? "本轮已停止" :
    kind === "error" ? "本轮失败" : kind === "blocked" ? "本轮受阻" : kind === "max-tokens" ? "本轮未完成" : undefined;
  if (!label) return;
  let done = 0, errors = 0, files = 0, unconfirmed = 0;
  for (let i = chat.items.length - 1; i >= 0; --i) {
    const item = chat.items[i]!;
    if (item.seq <= start) break;
    if (item.seq >= end.seq) return;
    if (item.kind === "tool") {
      if (item.status === "done") ++done;
      else if (item.status === "error") ++errors;
      else ++unconfirmed;
    } else if (item.kind === "deliverable") files += item.files.length;
  }
  if (!done && !errors && !files && !unconfirmed) return;
  return [label, done && `工具完成 ${done} 次`, errors && `工具出错 ${errors} 次`, unconfirmed && `${unconfirmed} 项工具结果待确认`,
    files && `交付 ${files} 个文件`].filter(Boolean).join(" · ");
}
