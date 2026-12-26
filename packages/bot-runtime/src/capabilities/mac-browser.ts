import { randomUUID } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import { BotError, parseMacBrowserAction, parseMacBrowserEvidence, type MacBrowserAction, type MacBrowserEvidence } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { ComputerBridgeServer } from "../computer-bridge.ts";
import { detectMemorySecret } from "../memory-guard.ts";
import type { MountAdminComputerToolsOptions } from "./computer.ts";
import type { BotToolMap } from "./registry.ts";

export const MAC_BROWSER = "bot_computer_browser";
export const MAC_BROWSER_CONFIRM = "bot_computer_browser_confirm";

export function browserOutcome(record: Record<string, unknown>) {
  if (record.actionSkipped === true) return "not_executed";
  if (record.unknown || record.code === "computer/unavailable" || /unknown|timeout|disconnected/.test(String(record.code ?? ""))) return "unknown";
  if (record.error || record.ok === false || record.status === "failed") return "failed";
  return record.ok === true || (typeof record.tabId === "string" && record.tabId.trim()) ? "succeeded" : "unknown";
}

// Closed model schema. Neither scripts, management actions nor approval flags are model inputs.
// Keep strict regex/UUID validation in `browserStrictInput` for runtime checks while keeping
// the model-facing JSON Schema compact (Zod v4 `uuid()` emits a ~200B regex per field).
const uuidSchema = z.string().uuid();
const browserActions = ["open", "snapshot", "click", "fill", "type", "select", "press", "scroll", "wait", "tabs",
  "new_tab", "switch_tab", "close_tab", "back", "forward", "reload", "screenshot", "download", "upload"] as const;
const browserKeys = ["Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "Home", "End", "PageUp", "PageDown",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
const browserModelInput = z.strictObject({
  action: z.enum(browserActions),
  url: z.string().max(4096).optional(),
  tabId: z.string().min(1).max(64).optional(),
  ref: z.string().min(2).max(16).optional(),
  text: z.string().max(16384).optional(),
  key: z.enum(browserKeys).optional(),
  fileName: z.string().min(1).max(255).optional(),
  x: z.number().nonnegative().optional(), y: z.number().nonnegative().optional(),
  deltaX: z.number().optional(), deltaY: z.number().optional(), waitMs: z.number().int().optional(),
});
const browserStrictInput = z.strictObject({
  action: z.enum(browserActions),
  url: z.string().max(4096).optional(),
  tabId: uuidSchema.optional(),
  ref: z.string().regex(/^e\d{1,12}$/).optional(),
  text: z.string().max(16384).optional(),
  key: z.enum(browserKeys).optional(),
  fileName: z.string().min(1).max(255).regex(/^[^.\\/\x00-\x1f][^\\/\x00-\x1f]*$/).optional(),
  x: z.number().nonnegative().optional(), y: z.number().nonnegative().optional(),
  deltaX: z.number().optional(), deltaY: z.number().optional(), waitMs: z.number().int().optional(),
});

function validAction(input: MacBrowserAction, supportsImages: boolean): boolean {
  if (input.url !== undefined) {
    try {
      const url = new URL(input.url);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return false;
    } catch { return false; }
  }
  switch (input.action) {
    case "open": case "download": return Boolean(input.url);
    case "click": return input.ref ? input.x === undefined && input.y === undefined
      : supportsImages && input.x !== undefined && input.y !== undefined;
    case "fill": return Boolean(input.ref) && input.text !== undefined;
    case "select": return Boolean(input.ref && input.text);
    case "type": return input.text !== undefined;
    case "press": return Boolean(input.key);
    case "upload": return Boolean(input.ref && input.fileName);
    case "switch_tab": case "close_tab": return Boolean(input.tabId);
    case "screenshot": return supportsImages;
    default: return true;
  }
}

interface PendingAction {
  readonly requestId: string;
  readonly input: MacBrowserAction;
  readonly reason: string;
  readonly host?: string;
  readonly label?: string;
  readonly evidence?: MacBrowserEvidence;
  readonly generation: number;
  autoCheck?: () => boolean;
  dispatched?: boolean;
}

export type BrowserApprovalDetails = (args: Record<string, unknown>) => {
  title: string; summary: string; preview: Record<string, unknown>; binding: Record<string, unknown>;
  pending: PendingAction;
} | undefined;

export function mountMacBrowser(
  tools: BotToolMap,
  options: MountAdminComputerToolsOptions,
  bridge: ComputerBridgeServer,
  audit: (tool: string, outcome: string) => void,
  sanitize: (text: string, limit: number) => string,
): BrowserApprovalDetails {
  const { scope, signal, supportsImages, consumeApproval } = options;
  let pending: PendingAction | undefined;
  // Labels and reasons may contain page-controlled text. Exclude URL queries, controls and common secrets.
  const display = (value: unknown, limit: number, inputText?: string) => typeof value === "string"
    && !(inputText && value.includes(inputText)) && !detectMemorySecret(value).rejected
    ? sanitize(value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/https?:\/\/\S+/giu, "[URL]"), limit)
    : "";
  const check = () => {
    signal.throwIfAborted();
    options.assertAccess?.("computer");
    if (!bridge.browserReady) throw new BotError("computer/unavailable", "Dedicated Mac Chrome unavailable");
  };
  const run = async (input: MacBrowserAction, approval?: PendingAction) => {
    const approved = !!approval;
    const tool = approved ? MAC_BROWSER_CONFIRM : MAC_BROWSER;
    pending = undefined;
    check();
    const takeover = await options.waitForTakeoverRelease(signal);
    check();
    if (takeover.waited) {
      audit(tool, "skipped:takeover");
      return { actionSkipped: true, summary: "User released control. Take a fresh browser snapshot before acting." };
    }
    const generation = bridge.browserGeneration;
    if (approval && (approval.generation !== generation || (approval.evidence && approval.evidence.expiresAt <= options.now())
      || (approval.autoCheck && !approval.autoCheck()))) {
      audit(tool, "skipped:stale");
      return { actionSkipped: true, summary: "Approval no longer valid. Refresh the browser snapshot." };
    }
    try {
      // The engine marks an interrupted confirmation as unknown only once it reached the bridge.
      if (approval) approval.dispatched = true;
      const { result: raw, observe } = await bridge.browser({
        accountId: scope.accountId, botId: scope.botId, botName: options.botName, threadId: scope.threadId,
        input: approved ? { ...input, approved: true, ...(approval.evidence ? { approvalToken: approval.evidence.token } : {}) } : input,
      }, signal);
      check();
      // Daemon proofs are never part of a model result, even on a malformed response.
      const { evidence, approvalToken: _token, ...result } = raw;
      if (result.approvalRequired === true) {
        audit(tool, "approval-required");
        if (approved || !consumeApproval) return { error: true, actionSkipped: true, message: "Approval expired or unavailable. Refresh the snapshot." };
        pending = {
          requestId: randomUUID(), input, generation, evidence: parseMacBrowserEvidence(evidence) ?? undefined,
          reason: display(result.reason, 140, input.text) || "需要确认网页操作",
          host: typeof result.host === "string" && /^[a-z0-9.-]{1,253}$/i.test(result.host) ? result.host : undefined,
          label: display(result.label, 80, input.text),
        };
        return { approvalRequired: true, reason: pending.reason, requestId: pending.requestId,
          next: `Call ${MAC_BROWSER_CONFIRM} with this requestId to request explicit user approval.` };
      }
      if (observe && supportsImages) options.onFrame(observe, "browser");
      const outcome = approved ? browserOutcome(result) : result.ok === false || result.error ? "failed" : "succeeded";
      audit(tool, outcome === "succeeded" ? `ok:${input.action}` : outcome);
      return result;
    } catch (error) {
      if (approved && error instanceof BotError && error.code === "protocol/args-invalid") {
        audit(tool, "skipped:changed");
        return { actionSkipped: true, summary: "Browser target changed. Refresh the snapshot." };
      }
      if (!(error instanceof BotError) || !error.code.startsWith("computer/")) throw error;
      audit(tool, `error:${error.code}`);
      return { error: true, code: error.code, message: error.message };
    }
  };

  tools[MAC_BROWSER] = createTool({
    id: MAC_BROWSER,
    description: "Control Bot's dedicated Mac Chrome: open/download(url), snapshot, click(ref), fill/select(ref+text), type(text), press(key), scroll(deltaY), wait(waitMs), tabs/new_tab/switch_tab/close_tab(tabId), back/forward/reload, upload(ref+fileName). Never enter credentials." +
      (supportsImages ? " Canvas: screenshot then click x/y." : " Text snapshots/refs only."),
    inputSchema: browserModelInput,
    requireApproval: false,
    execute: async args => {
      const parsed = browserStrictInput.safeParse(args);
      const input = parsed.success && parseMacBrowserAction(parsed.data, "runtime");
      if (!input || !validAction(input, supportsImages)) return { error: true, code: "protocol/args-invalid" };
      options.beforeBrowserAction?.(input);
      return run(input);
    },
  });

  if (consumeApproval) tools[MAC_BROWSER_CONFIRM] = createTool({
    id: MAC_BROWSER_CONFIRM,
    description: "Request user approval for the latest approvalRequired Chrome action via its requestId. Never retry if declined.",
    inputSchema: z.strictObject({ requestId: z.string().min(1).max(64) }),
    requireApproval: true,
    beforeApproval: async args => {
      try {
        check();
        if (uuidSchema.safeParse(args.requestId).success && pending && args.requestId === pending.requestId) return;
      } catch { /* Mastra treats a thrown preflight as proceed. */ }
      return { proceed: false, output: { error: true, message: "No matching pending browser action." } };
    },
    execute: async (args, context) => {
      check();
      if (!uuidSchema.safeParse(args.requestId).success || !pending || args.requestId !== pending.requestId) throw new BotError("permission/denied");
      consumeApproval(MAC_BROWSER_CONFIRM, context?.agent?.toolCallId, args, { ...pending.input });
      return run(pending.input, pending);
    },
  });

  return args => {
    if (!pending || pending.requestId !== args.requestId) return undefined;
    const { text, url, fileName, ...target } = pending.input;
    const { label, reason } = pending;
    const host = pending.host ?? (url ? new URL(url).hostname : undefined);
    // This preview is also persisted and sent to legacy clients. Never copy free-form input.
    const option = target.action === "select" && text && label && label !== "select"
      && /^[\p{L}][\p{L} _-]{0,31}$/u.test(text) && display(text, 32) === text
      && !/password|passwd|secret|token|credential|cookie|api[_ -]?key|验证码|口令|密码|密钥|令牌/i.test(`${label} ${text}`)
      ? text : undefined;
    return {
      title: "确认 Mac 专属浏览器操作",
      summary: [target.action, host, label && `「${label}」`, option && `选择「${option}」`, reason].filter(Boolean).join(" · "),
      preview: {
        ...target, ...(host ? { host } : {}), ...(label ? { label } : {}),
        ...(fileName ? { fileName: display(fileName, 255) } : {}),
        ...(option ? { option } : text !== undefined ? { textLength: text.length } : {}),
      },
      binding: { ...pending.input },
      pending,
    };
  };
}
