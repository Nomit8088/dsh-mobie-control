import type { BotStoreSnapshot } from "../store/bot-store.ts";
import type { BotTranscriptRow } from "../ui/codex/bot-transcript.ts";
import { replyNodeStart, type ReplyPlan } from "./bot-reply-plan.ts";

function sameExcept<T extends object>(a: T, b: T, ...except: (keyof T)[]) {
  return Object.keys(a).length === Object.keys(b).length &&
    (Object.keys(a) as (keyof T)[]).every(key => except.includes(key) || a[key] === b[key]);
}

// 只延迟同轮的纯文字推送。任何业务状态变化（包括新增字段）都立即交给页面。
function canBatch(previous: BotStoreSnapshot, next: BotStoreSnapshot) {
  const a = previous.active, b = next.active;
  return a?.streaming?.text.trimStart().length && b?.streaming && b.streaming.lastSeq > a.streaming.lastSeq &&
    sameExcept(previous, next, "active") && sameExcept(a, b, "streaming", "replyBodyRevision") &&
    sameExcept(a.streaming, b.streaming, "lastSeq", "text", "reasoning");
}

/** 私聊屏独享的 React 订阅。底层 store 始终同步接收所有事件。 */
export function replyPaintStore(store: {
  getSnapshot(): BotStoreSnapshot;
  subscribe(callback: () => void): () => void;
}) {
  let drawn = store.getSnapshot();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let notify: (() => void) | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const next = store.getSnapshot();
    if (next === drawn) return;
    drawn = next;
    notify?.();
  }
  return {
    getSnapshot: () => drawn,
    flush,
    subscribe(callback: () => void) {
      notify = callback;
      const unsubscribe = store.subscribe(() => {
        if (!canBatch(drawn, store.getSnapshot())) flush();
        else timer ??= setTimeout(flush, 50);
      });
      flush();
      return () => {
        unsubscribe();
        clearTimeout(timer);
        timer = undefined;
        notify = undefined;
      };
    },
  };
}

// 顶层节点分窗，正文可见子集与语义复制范围独立。标题留在下文所在窗口。
export function replyRows(row: BotTranscriptRow, plan: ReplyPlan): BotTranscriptRow[] {
  const { parts, groupKey } = plan;
  const result: BotTranscriptRow[] = [];
  let start = parts[0]?.start ?? 0;
  let window: ReplyPlan["parts"] = [];
  let count = 0;
  function emit(last: boolean) {
    const first = result.length === 0;
    result.push({ ...row, groupKey, start, key: `${groupKey}:${first ? "head" : start}`,
      section: { first, last, parts: window } });
    window = [];
    count = 0;
  }
  for (const part of parts) {
    let from = 0;
    for (const [i, node] of part.nodes.entries()) {
      const offset = replyNodeStart(node) ?? part.start;
      if ((count >= 12 || offset - start >= 1024) && (i === 0 || part.layout === "wide") &&
          part.nodes[i - 1]?.type !== "heading") {
        if (i > from) window.push({ ...part, nodes: part.nodes.slice(from, i) });
        emit(false);
        start = offset;
        from = i;
      }
      count++;
    }
    window.push(from ? { ...part, nodes: part.nodes.slice(from) } : part);
  }
  emit(true);
  return result.reverse();
}
