/** Display-only coalescing. Protocol frames must reach the reducer before this layer. */
import type { ChatViewState } from "../contracts/chat.ts";

export const STREAM_PUBLISH_INTERVAL_MS = 32;

export interface StreamPublishScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

export interface StreamPublisher<T> {
  /** Deferred values share one fixed window; immediate values supersede its tail. */
  push(value: T, deferred?: boolean): void;
  flush(): void;
  clear(): void;
  dispose(): void;
}

const defaultScheduler: StreamPublishScheduler = {
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createStreamPublisher<T>(
  publish: (value: T) => void,
  scheduler: StreamPublishScheduler = defaultScheduler,
): StreamPublisher<T> {
  let pending: { value: T } | undefined;
  let timer: { handle: unknown } | undefined;
  let revision = 0;
  let disposed = false;

  function clear(): void {
    revision += 1;
    pending = undefined;
    if (timer !== undefined) scheduler.cancel(timer.handle);
    timer = undefined;
  }

  function flush(): void {
    const latest = pending;
    clear();
    if (!disposed && latest !== undefined) publish(latest.value);
  }

  return {
    push(value, deferred = false) {
      if (disposed) return;
      if (!deferred) {
        clear();
        publish(value);
        return;
      }
      pending = { value };
      if (timer !== undefined) return;
      const expected = revision;
      timer = { handle: scheduler.schedule(() => {
        // Cancellation alone is insufficient when a callback is already queued.
        if (disposed || expected !== revision) return;
        flush();
      }, STREAM_PUBLISH_INTERVAL_MS) };
    },
    flush,
    clear,
    dispose() {
      disposed = true;
      clear();
    },
  };
}

/** Unknown/new fields are immediate by default; only a normal chunk may be delayed. */
function sameExcept(left: object, right: object, excluded: ReadonlySet<string>): boolean {
  const before = left as Record<string, unknown>;
  const after = right as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (!excluded.has(key) && before[key] !== after[key]) return false;
  }
  return true;
}

const STREAM_FIELD = new Set(["streaming"]);
const CHUNK_FIELDS = new Set(["revision", "nextIndex", "text", "reasoningText"]);

/** Additional guard, used only inside applyAssistant(chunk), never to classify protocol frames. */
export function isCoalescibleChatChunk(before: ChatViewState, after: ChatViewState): boolean {
  const previous = before.streaming;
  const next = after.streaming;
  return previous !== undefined && next !== undefined
    && before.resyncRequired === 0 && after.resyncRequired === 0
    && before.lastError === undefined && after.lastError === undefined
    && previous.pendingSettlement === undefined && next.pendingSettlement === undefined
    && previous.retainedUntilStepEnd !== true && next.retainedUntilStepEnd !== true
    && next.revision === previous.revision + 1
    && next.nextIndex === previous.nextIndex + 1
    && sameExcept(before, after, STREAM_FIELD)
    && sameExcept(previous, next, CHUNK_FIELDS);
}
