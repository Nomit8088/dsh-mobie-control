import { setTimeout as delay } from "node:timers/promises";
import type { LanguageModel } from "@mastra/core/llm";

const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK = new Set([
  "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET",
]);
const DEFAULT_RETRY_DELAY_MS = 300;
const MAX_RETRY_DELAY_MS = 2_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}

function retryDelay(headers: unknown): number | undefined {
  const record = asRecord(headers);
  const raw = record?.["retry-after"] ?? record?.["Retry-After"];
  if (typeof raw !== "string") return DEFAULT_RETRY_DELAY_MS;
  const value = raw.trim();
  const delayMs = /^\d+$/u.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  if (!Number.isFinite(delayMs) || delayMs > MAX_RETRY_DELAY_MS) return undefined;
  return Math.max(DEFAULT_RETRY_DELAY_MS, delayMs);
}

/** Inspect structured fields only. Provider messages, headers and response bodies may contain private data. */
export function describeGroupModelFailure(error: unknown): { category: string; retryDelayMs?: number } {
  for (let depth = 0; depth < 5; depth++) {
    const entry = asRecord(error);
    if (!entry) break;
    const { statusCode, code, name } = entry;
    if (typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599) {
      const retryDelayMs = RETRYABLE_HTTP.has(statusCode) && entry.isRetryable !== false
        ? retryDelay(entry.responseHeaders) : undefined;
      return { category: `http:${statusCode}`, ...(retryDelayMs === undefined ? {} : { retryDelayMs }) };
    }
    if (typeof code === "string" && RETRYABLE_NETWORK.has(code)) {
      return { category: `network:${code}`, retryDelayMs: DEFAULT_RETRY_DELAY_MS };
    }
    if (name === "TimeoutError") return { category: "timeout", retryDelayMs: DEFAULT_RETRY_DELAY_MS };
    if (name === "AbortError") return { category: "aborted" };
    error = entry.cause;
  }
  return { category: "unclassified" };
}

export interface GroupModelRecovery {
  readonly takeRetry: () => boolean;
  readonly beforeRetry: (category: string) => void;
  readonly onFailure: (category: string) => void;
}

async function openModelStream<T>(
  open: () => PromiseLike<T>, signal: AbortSignal | undefined, recovery: GroupModelRecovery,
): Promise<T> {
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await open();
    } catch (error) {
      signal?.throwIfAborted();
      const failure = describeGroupModelFailure(error);
      if (failure.retryDelayMs === undefined || !recovery.takeRetry()) {
        recovery.onFailure(failure.category);
        throw error;
      }
      await delay(failure.retryDelayMs, undefined, { signal });
      recovery.beforeRetry(failure.category);
    }
  }
}

/** Wrap only stream initiation. Mastra owns and consumes each returned stream exactly as before. */
export function withGroupModelRecovery<T extends LanguageModel>(model: T, recovery: GroupModelRecovery): T {
  return new Proxy(model, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (property === "doStream" && typeof member === "function") {
        return (options: { abortSignal?: AbortSignal }) => openModelStream(
          () => Reflect.apply(member, target, [options]), options.abortSignal, recovery,
        );
      }
      return typeof member === "function" && property !== "constructor" ? member.bind(target) : member;
    },
  });
}
