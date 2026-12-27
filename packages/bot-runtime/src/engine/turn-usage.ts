import type { BotTurnUsage } from "@dsh-mobile/protocol";

export function estimateTurnTokens(inputText: string, outputText: string, extraInputBudget = 0): number {
  const bytes = Buffer.byteLength(inputText, "utf8") + Buffer.byteLength(outputText, "utf8");
  return Math.max(1, Math.ceil(bytes / 3) + Math.max(0, Math.floor(extraInputBudget)));
}

export interface BotTurnUsageDetails extends BotTurnUsage {
  readonly cachedInputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly noCacheInputTokens?: number;
}

export interface BotTurnUsageObservation {
  readonly turnId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly threadId: string;
  readonly model: string;
  readonly usage: BotTurnUsageDetails;
  readonly steps: readonly BotTurnUsageDetails[];
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function nonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/**
 * Normalizes AI SDK v2/v3, OpenAI Chat/Responses, Anthropic, DeepSeek, and Magpie usage objects
 * into a unified internal breakdown including prompt cache read/write tokens.
 * External `/bot/v1` frames MUST continue stripping this via `normalizeUsage` to preserve strict `BotTurnUsage`.
 */
export function normalizeDetailedUsage(raw: unknown): BotTurnUsageDetails | undefined {
  const r = recordOf(raw);
  if (!r) return undefined;
  const rawInner = recordOf(r.raw);
  const inputObj = recordOf(r.inputTokens);
  const outputObj = recordOf(r.outputTokens);
  const inputDetails = recordOf(r.inputTokenDetails) ?? recordOf(rawInner?.inputTokenDetails);
  const promptDetails = recordOf(r.prompt_tokens_details) ?? recordOf(rawInner?.prompt_tokens_details);
  const inputTokensDetails = recordOf(r.input_tokens_details) ?? recordOf(rawInner?.input_tokens_details);

  const cacheReadTokens =
    nonNegInt(inputDetails?.cacheReadTokens) ??
    nonNegInt(inputObj?.cacheRead) ??
    nonNegInt(r.cacheReadTokens) ??
    nonNegInt(r.cachedInputTokens) ??
    nonNegInt(r.cache_read_input_tokens) ??
    nonNegInt(promptDetails?.cached_tokens) ??
    nonNegInt(inputTokensDetails?.cached_tokens) ??
    nonNegInt(r.prompt_cache_hit_tokens) ??
    nonNegInt(rawInner?.cachedInputTokens) ??
    nonNegInt(rawInner?.cache_read_input_tokens) ??
    nonNegInt(rawInner?.prompt_cache_hit_tokens);

  const cacheWriteTokens =
    nonNegInt(inputDetails?.cacheWriteTokens) ??
    nonNegInt(inputObj?.cacheWrite) ??
    nonNegInt(r.cacheWriteTokens) ??
    nonNegInt(r.cacheCreationInputTokens) ??
    nonNegInt(r.cache_creation_input_tokens) ??
    nonNegInt(rawInner?.cacheCreationInputTokens) ??
    nonNegInt(rawInner?.cache_creation_input_tokens);

  const cachedInputTokens =
    nonNegInt(r.cachedInputTokens) ??
    nonNegInt(rawInner?.cachedInputTokens) ??
    cacheReadTokens;

  const explicitNoCache =
    nonNegInt(inputDetails?.noCacheTokens) ??
    nonNegInt(inputObj?.noCache) ??
    nonNegInt(r.prompt_cache_miss_tokens) ??
    nonNegInt(rawInner?.prompt_cache_miss_tokens);

  const hasCamelInput =
    nonNegInt(r.inputTokens) !== undefined ||
    nonNegInt(r.promptTokens) !== undefined ||
    inputObj !== undefined;
  const rawAnthropicStyle =
    !hasCamelInput &&
    nonNegInt(r.prompt_tokens) === undefined &&
    nonNegInt(r.total_tokens) === undefined &&
    nonNegInt(r.input_tokens) !== undefined &&
    (nonNegInt(r.cache_read_input_tokens) !== undefined || nonNegInt(r.cache_creation_input_tokens) !== undefined);

  const inputTokens =
    nonNegInt(r.inputTokens) ??
    nonNegInt(r.promptTokens) ??
    (inputObj
      ? nonNegInt(inputObj.total) ??
        ((nonNegInt(inputObj.noCache) !== undefined || nonNegInt(inputObj.cacheRead) !== undefined || nonNegInt(inputObj.cacheWrite) !== undefined)
          ? (nonNegInt(inputObj.noCache) ?? 0) + (nonNegInt(inputObj.cacheRead) ?? 0) + (nonNegInt(inputObj.cacheWrite) ?? 0)
          : undefined)
      : undefined) ??
    nonNegInt(r.prompt_tokens) ??
    (rawAnthropicStyle
      ? (nonNegInt(r.input_tokens) ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
      : nonNegInt(r.input_tokens)) ??
    0;

  const outputTokens =
    nonNegInt(r.outputTokens) ??
    nonNegInt(r.completionTokens) ??
    (outputObj
      ? nonNegInt(outputObj.total) ??
        ((nonNegInt(outputObj.text) !== undefined || nonNegInt(outputObj.reasoning) !== undefined)
          ? (nonNegInt(outputObj.text) ?? 0) + (nonNegInt(outputObj.reasoning) ?? 0)
          : undefined)
      : undefined) ??
    nonNegInt(r.completion_tokens) ??
    nonNegInt(r.output_tokens) ??
    0;

  const totalTokens =
    nonNegInt(r.totalTokens) ??
    nonNegInt(r.total_tokens) ??
    inputTokens + outputTokens;

  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return undefined;

  const noCacheInputTokens = explicitNoCache ?? (rawAnthropicStyle ? nonNegInt(r.input_tokens) : undefined);

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(noCacheInputTokens !== undefined ? { noCacheInputTokens } : {}),
  };
}

export function toWireUsage(usage: BotTurnUsageDetails): BotTurnUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
  };
}

export function addUsage(a: BotTurnUsage, b: BotTurnUsage): BotTurnUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens };
}

export function mergeUsageDetails(
  prev: BotTurnUsageDetails | undefined,
  next: BotTurnUsageDetails,
): BotTurnUsageDetails {
  if (!prev) return next;
  return {
    inputTokens: next.inputTokens,
    outputTokens: next.outputTokens,
    totalTokens: next.totalTokens,
    ...(next.cachedInputTokens !== undefined ? { cachedInputTokens: next.cachedInputTokens }
      : prev.cachedInputTokens !== undefined ? { cachedInputTokens: prev.cachedInputTokens } : {}),
    ...(next.cacheReadTokens !== undefined ? { cacheReadTokens: next.cacheReadTokens }
      : prev.cacheReadTokens !== undefined ? { cacheReadTokens: prev.cacheReadTokens } : {}),
    ...(next.cacheWriteTokens !== undefined ? { cacheWriteTokens: next.cacheWriteTokens }
      : prev.cacheWriteTokens !== undefined ? { cacheWriteTokens: prev.cacheWriteTokens } : {}),
    ...(next.noCacheInputTokens !== undefined ? { noCacheInputTokens: next.noCacheInputTokens }
      : prev.noCacheInputTokens !== undefined ? { noCacheInputTokens: prev.noCacheInputTokens } : {}),
  };
}

export function finalizeUsageDetails(
  total: BotTurnUsageDetails | undefined,
  steps: readonly BotTurnUsageDetails[],
): BotTurnUsageDetails | undefined {
  if (!total) return undefined;
  const sumOptional = (key: "cachedInputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "noCacheInputTokens") => {
    if (total[key] !== undefined) return total[key];
    let found = false;
    let sum = 0;
    for (const step of steps) {
      if (step[key] !== undefined) {
        found = true;
        sum += step[key]!;
      }
    }
    return found ? sum : undefined;
  };
  const cachedInputTokens = sumOptional("cachedInputTokens");
  const cacheReadTokens = sumOptional("cacheReadTokens");
  const cacheWriteTokens = sumOptional("cacheWriteTokens");
  const noCacheInputTokens = sumOptional("noCacheInputTokens");
  return {
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    totalTokens: total.totalTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(noCacheInputTokens !== undefined ? { noCacheInputTokens } : {}),
  };
}

export function normalizeUsage(raw: unknown): BotTurnUsage | undefined {
  const detailed = normalizeDetailedUsage(raw);
  return detailed ? toWireUsage(detailed) : undefined;
}
