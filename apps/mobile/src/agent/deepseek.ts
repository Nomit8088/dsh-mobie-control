/**
 * DeepSeek API adapter for the T2 loop (ondevice-agent-runtime §3.2).
 *
 * Rules encoded here (verified against the official docs during research):
 *  - `tool_choice` is always `auto`: `required`/named choices 400 while
 *    thinking is on, and the loop never needs forcing;
 *  - thinking disabled by default (`reasoning_effort: "none"`) — tool calls
 *    and latency matter more than deliberation on a phone;
 *  - the API key lives in the injected secure store under one key; it is
 *    NEVER logged and never enters the JS bundle (`EXPO_PUBLIC_*` is banned).
 *  - fetch is injected so tests run without a network.
 */
import type { ModelTurnRequest, ModelTurnResponse, ToolCallRequest } from "./loop.ts";
import { hasImages, textOf, ImageContentError } from "./content.ts";

export const DEEPSEEK_API_KEY_SETTING = "dsh-mobile/agent/deepseek-key";

export const DEEPSEEK_DEFAULTS = {
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-chat",
  timeoutMs: 60_000,
} as const;

export interface DeepSeekOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
  error?: { message?: string };
}

export function createDeepSeekModel(options: DeepSeekOptions) {
  const baseUrl = options.baseUrl ?? DEEPSEEK_DEFAULTS.baseUrl;
  const model = options.model ?? DEEPSEEK_DEFAULTS.model;
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEEPSEEK_DEFAULTS.timeoutMs;
  /** Only used when the API omits `tool_calls[].id` (it normally never does). */
  let fallbackSeq = 0;
  return async function callModel(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    if (request.messages.some((message) => hasImages(message.content))) throw new ImageContentError("device/model-unsupported", "此旧模型适配器未验证图片输入，请使用已配置能力的模型路由");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + options.apiKey },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: request.messages.map((message) => ({
            role: message.role,
            content: textOf(message.content),
            // OpenAI wire shape: {id, type:"function", function:{name,arguments}}.
            // Sending the loop's flat {name,arguments} shape (or dropping `id`)
            // makes every follow-up request that contains a tool result invalid.
            ...(message.tool_calls === undefined ? {} : { tool_calls: message.tool_calls.map(serializeToolCall) }),
            ...(message.tool_call_id === undefined ? {} : { tool_call_id: message.tool_call_id }),
          })),
          ...(request.tools.length === 0 ? {} : { tools: request.tools, tool_choice: "auto" }),
          reasoning_effort: "none",
        }),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error("DeepSeek API " + String(response.status) + ": " + clamp(text, 200));
      }
      const parsed = JSON.parse(text) as ChatCompletionResponse;
      const message = parsed.choices?.[0]?.message;
      return {
        ...(message?.content === undefined || message.content === null ? {} : { text: message.content }),
        ...(message?.tool_calls === undefined
          ? {}
          : {
              tool_calls: message.tool_calls
                .filter((call) => call.function?.name !== undefined)
                .map((call, index) => ({
                  id:
                    typeof call.id === "string" && call.id.length > 0
                      ? call.id
                      : "call_" + String((fallbackSeq += 1)) + "_" + String(index),
                  type: "function" as const,
                  name: call.function!.name!,
                  arguments: call.function?.arguments ?? "{}",
                })),
            }),
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** One assistant tool call in the OpenAI wire shape. */
function serializeToolCall(call: ToolCallRequest): { id: string; type: "function"; function: { name: string; arguments: string } } {
  return {
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  };
}

function clamp(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + "…";
}
