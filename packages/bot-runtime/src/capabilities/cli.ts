import { createTool } from "@mastra/core/tools";
import { BotError, type BotCliConnector } from "@dsh-mobile/protocol";
import { z } from "zod";
import type { ConnectorExecutionSnapshot } from "../connector-access.ts";
import type { CliExecResult } from "../cli-connections.ts";
import type { BotActorScope } from "../types.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotSendTurnInput } from "../engine/types.ts";
import { digestApproval } from "../pending-action.ts";
import type { ConnectorOutboundClaimContext, ConnectorPreparedApproval } from "./google-writes.ts";
import type { BotToolMap } from "./registry.ts";

export interface GitHubWriteAdapter {
  readonly allowedActions: readonly ("create_issue" | "comment_issue" | "create_pr" | "comment_pr")[];
  readonly resolveSnapshot: (action: "create_issue" | "comment_issue" | "create_pr" | "comment_pr", repo: string) => ConnectorExecutionSnapshot;
  readonly executeWrite: (
    args: readonly string[],
    options: {
      readonly signal: AbortSignal;
      readonly approvedSnapshot: ConnectorExecutionSnapshot;
      readonly beforeOutbound: () => void;
    },
  ) => Promise<CliExecResult>;
}

export interface FeishuWriteAdapter {
  readonly allowedCalendarActions: readonly ("create_event")[];
  readonly allowedImActions: readonly ("send")[];
  readonly resolveSnapshot: (service: "calendar" | "im", action: string) => ConnectorExecutionSnapshot;
  readonly executeWrite: (
    args: readonly string[],
    options: {
      readonly signal: AbortSignal;
      readonly approvedSnapshot: ConnectorExecutionSnapshot;
      readonly beforeOutbound: () => void;
    },
  ) => Promise<CliExecResult>;
}

const DESCRIPTIONS: Record<BotCliConnector, { id: string; description: string }> = {
  github: {
    id: "bot_github_cli",
    description: [
      "Read-only GitHub CLI (`gh`) templates for the user's connected GitHub account.",
      'Allowed templates: ["repo","list"|"view",...], ["issue","list"|"view","--repo","owner/repo",...], ["pr","list"|"view"|"diff"|"checks","--repo","owner/repo",...], ["search","issues"|"prs"|"repos"|"code",...].',
      "Raw `api`, workflows, auth/config, and writes are blocked here; use `bot_github_write` for confirmed writes.",
    ].join(" "),
  },
  feishu: {
    id: "bot_feishu_cli",
    description: [
      "Read-only Feishu / Lark CLI (`lark-cli`) templates for verified user services.",
      'Allowed templates: ["calendar","+agenda",...], ["drive","+search","--query","...",...], ["im","+messages-search","--query","...",...].',
      "Identity switching (`--as` other than `user`) and writes are blocked here; use `bot_feishu_write` for confirmed writes.",
    ].join(" "),
  },
  wecom: {
    id: "bot_wecom_cli",
    description: [
      "Read-only controlled WeCom CLI (`wecom-cli`) document search.",
      'Allowed template: ["doc", "search", "--json", "{\\"keywords\\":[\\"keyword\\"],\\"limit\\":10}"].',
      "WeCom write commands remain disabled until scope and impact can be accurately verified.",
    ].join(" "),
  },
};

export function createCliConnectorTools(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly cli: NonNullable<BotSendTurnInput["cli"]>;
  readonly signal: AbortSignal;
  readonly now: () => number;
}): BotToolMap {
  const tools: BotToolMap = {};
  for (const connector of params.cli.connectors) {
    if (!params.cli.isAvailable?.(connector)) continue;
    const meta = DESCRIPTIONS[connector];
    tools[meta.id] = createTool({
      id: meta.id,
      description: meta.description,
      inputSchema: z.strictObject({
        args: z.array(z.string().min(1).max(8192)).min(1).max(48).describe("CLI argument array (excluding the binary name)."),
      }),
      outputSchema: z.object({
        status: z.enum(["ok", "unavailable", "error"]),
        exitCode: z.number().optional(),
        stdout: z.string(),
        stderr: z.string(),
        truncated: z.boolean(),
        urls: z.array(z.string()).optional(),
      }),
      requireApproval: false,
      execute: async ({ args }) => {
        if (params.signal.aborted) throw new BotError("turn/cancelled");
        let outcome = "failed";
        try {
          if (!params.cli.isAvailable?.(connector)) {
            outcome = "unavailable";
            return { status: "unavailable" as const, stdout: "", stderr: "", truncated: false };
          }
          const result = await params.cli.execute(connector, args, params.signal);
          if (params.signal.aborted) throw new BotError("turn/cancelled");
          if (!params.cli.isAvailable?.(connector)) throw new BotError("capability/unavailable");
          outcome = result.exitCode === 0 ? "allowed" : "cli_error";
          return {
            status: result.exitCode === 0 ? ("ok" as const) : ("error" as const),
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            truncated: result.truncated,
            ...(result.urls.length ? { urls: [...result.urls] } : {}),
          };
        } catch (error) {
          if (error instanceof BotError && error.code === "capability/unavailable") {
            outcome = "unavailable";
            return { status: "unavailable" as const, stdout: "", stderr: "", truncated: false };
          }
          if (error instanceof BotError && (error.code === "capability/forbidden" || error.code === "protocol/args-invalid")) {
            outcome = "blocked";
            return { status: "error" as const, stdout: "", stderr: error.message, truncated: false };
          }
          if (error instanceof BotError) throw error;
          throw new BotError("search/failed", `${connector} CLI execution failed`);
        } finally {
          const { scope, ledger } = params;
          ledger.appendAudit({
            at: params.now(),
            event: "capability.cli",
            nodeId: scope.nodeId,
            botId: scope.botId,
            accountId: scope.accountId,
            subject: meta.id,
            outcome,
          });
        }
      },
    });
  }
  return tools;
}

const CLI_UNCERTAIN_NETWORK_RE = /ETIMEDOUT|ECONNRESET|ECONNABORTED|EPIPE|ENETUNREACH|timed\s*out|timeout|connection\s+reset|unexpected\s+eof|socket\s+hang\s+up|broken\s+pipe/iu;

type GitHubWriteArgs = z.infer<typeof ghCreateIssueSchema> | z.infer<typeof ghCommentIssueSchema>
  | z.infer<typeof ghCreatePrSchema> | z.infer<typeof ghCommentPrSchema>;
type FeishuWriteArgs = z.infer<typeof feishuCalendarCreateSchema> | z.infer<typeof feishuImSendSchema>;

function hasGitHubWriteReceipt(args: GitHubWriteArgs, stdout: string): boolean {
  // gh writes a single URL on stdout. The extracted display URLs lose comment fragments.
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d*)(?:#issuecomment-([1-9]\d*))?$/u.exec(stdout.trim());
  if (!match || match[1]!.toLowerCase() !== args.repo.toLowerCase()) return false;
  const isPr = args.action === "create_pr" || args.action === "comment_pr";
  if (match[2] !== (isPr ? "pull" : "issues")) return false;
  return "number" in args ? match[3] === String(args.number) && !!match[4] : !match[4];
}

function classifyFeishuStdoutReceipt(args: FeishuWriteArgs, stdout: string): "succeeded" | "failed" | "unknown" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return "unknown";
  }
  const record = (v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  const obj = record(parsed);
  if (!obj) return "unknown";
  if (obj.ok === false || (typeof obj.code === "number" && obj.code !== 0)) return "failed";
  if ((obj.code !== undefined && obj.code !== 0 && obj.code !== "0") || (obj.ok !== undefined && obj.ok !== true)) return "unknown";
  const data = obj.data === undefined ? obj : record(obj.data);
  if (!data) return "unknown";
  if (args.action === "im_send") {
    if (data.receive_id !== undefined && data.receive_id !== args.receiveId) return "unknown";
    if (args.receiveId.startsWith("oc_") && data.chat_id !== undefined && data.chat_id !== args.receiveId) return "unknown";
    return typeof data.message_id === "string" && /^om_[A-Za-z0-9][\w-]*$/u.test(data.message_id) ? "succeeded" : "unknown";
  }
  const eventId = data.event === undefined ? data.event_id : record(data.event)?.event_id;
  return typeof eventId === "string" && /^(?!o[mcu]_)[A-Za-z0-9][A-Za-z0-9-]*_[A-Za-z0-9][\w-]*$/u.test(eventId) ? "succeeded" : "unknown";
}

function classifyCliWriteOutcome(args: GitHubWriteArgs | FeishuWriteArgs, input: CliExecResult): {
  readonly ok: boolean;
  readonly outcome: "succeeded" | "failed" | "unknown";
  readonly reasonCode?: string;
} {
  if (input.exitCode === 0) {
    if (input.truncated) return { ok: false, outcome: "unknown", reasonCode: "cli_truncated_receipt" };
    const receipt = "repo" in args
      ? (hasGitHubWriteReceipt(args, input.stdout) ? "succeeded" : "unknown")
      : classifyFeishuStdoutReceipt(args, input.stdout);
    if (receipt === "succeeded") return { ok: true, outcome: "succeeded" };
    if (receipt === "failed") return { ok: false, outcome: "failed", reasonCode: "cli_api_error" };
    return { ok: false, outcome: "unknown", reasonCode: "cli_missing_receipt" };
  }
  if (input.exitCode === null || input.exitCode === undefined || CLI_UNCERTAIN_NETWORK_RE.test(input.stderr)) {
    return { ok: false, outcome: "unknown", reasonCode: "cli_result_unknown" };
  }
  return { ok: false, outcome: "failed", reasonCode: `cli_exit_${input.exitCode}` };
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ghCreateIssueSchema = z.strictObject({
  action: z.literal("create_issue"),
  repo: z.string().trim().regex(REPO_RE),
  title: z.string().trim().min(1).max(256),
  body: z.string().max(16_000),
});
const ghCommentIssueSchema = z.strictObject({
  action: z.literal("comment_issue"),
  repo: z.string().trim().regex(REPO_RE),
  number: z.number().int().positive(),
  body: z.string().trim().min(1).max(16_000),
});
const ghCreatePrSchema = z.strictObject({
  action: z.literal("create_pr"),
  repo: z.string().trim().regex(REPO_RE),
  title: z.string().trim().min(1).max(256),
  body: z.string().max(16_000),
  head: z.string().trim().min(1).max(128),
  base: z.string().trim().min(1).max(128),
});
const ghCommentPrSchema = z.strictObject({
  action: z.literal("comment_pr"),
  repo: z.string().trim().regex(REPO_RE),
  number: z.number().int().positive(),
  body: z.string().trim().min(1).max(16_000),
});

export function createGitHubWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly githubWrite: GitHubWriteAdapter;
}) {
  const { scope, ledger, signal, now, githubWrite } = params;
  const branches: z.ZodObject<any>[] = [];
  if (githubWrite.allowedActions.includes("create_issue")) branches.push(ghCreateIssueSchema);
  if (githubWrite.allowedActions.includes("comment_issue")) branches.push(ghCommentIssueSchema);
  if (githubWrite.allowedActions.includes("create_pr")) branches.push(ghCreatePrSchema);
  if (githubWrite.allowedActions.includes("comment_pr")) branches.push(ghCommentPrSchema);
  if (branches.length === 0) return null;

  const inputSchema = branches.length === 1
    ? branches[0]!
    : z.discriminatedUnion("action", branches as [z.ZodObject<any>, z.ZodObject<any>, ...z.ZodObject<any>[]]);

  const preparedByCallId = new Map<string, { argsDigest: string; cliArgs: string[]; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();
  const preparedByDigest = new Map<string, { argsDigest: string; cliArgs: string[]; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) throw new BotError("protocol/args-invalid", "GitHub 写入参数不完整或超出允许模板");
    const args = parsed.data as GitHubWriteArgs;
    if (!githubWrite.allowedActions.includes(args.action)) {
      throw new BotError("permission/denied", `当前 GitHub 策略不允许 ${args.action}`);
    }
    const snapshot = githubWrite.resolveSnapshot(args.action, args.repo);
    const argsDigest = digestApproval(args);
    let cliArgs: string[];
    let title: string;
    let summary: string;
    let preview: Record<string, unknown>;
    if (args.action === "create_issue") {
      cliArgs = ["issue", "create", "--repo", args.repo, "--title", args.title, "--body", args.body];
      title = "确认创建 GitHub Issue";
      summary = `在 ${args.repo} 创建 Issue「${args.title}」`;
      preview = { 动作: "创建 Issue", 仓库: args.repo, 标题: args.title, 正文: args.body };
    } else if (args.action === "comment_issue") {
      cliArgs = ["issue", "comment", String(args.number), "--repo", args.repo, "--body", args.body];
      title = "确认评论 GitHub Issue";
      summary = `在 ${args.repo} #${args.number} 添加评论`;
      preview = { 动作: "评论 Issue", 仓库: args.repo, 编号: `#${args.number}`, 评论正文: args.body };
    } else if (args.action === "create_pr") {
      cliArgs = ["pr", "create", "--repo", args.repo, "--head", args.head, "--base", args.base, "--title", args.title, "--body", args.body];
      title = "确认创建 GitHub Pull Request";
      summary = `在 ${args.repo} 创建 PR「${args.title}」（${args.head} -> ${args.base}）`;
      preview = { 动作: "创建 PR", 仓库: args.repo, 分支: `${args.head} -> ${args.base}`, 标题: args.title, 正文: args.body };
    } else {
      cliArgs = ["pr", "comment", String(args.number), "--repo", args.repo, "--body", args.body];
      title = "确认评论 GitHub Pull Request";
      summary = `在 ${args.repo} PR #${args.number} 添加评论`;
      preview = { 动作: "评论 PR", 仓库: args.repo, 编号: `#${args.number}`, 评论正文: args.body };
    }
    const approval: ConnectorPreparedApproval = {
      title,
      summary,
      target: `GitHub · ${args.repo}`,
      impact: "将通过受控 gh 模板向目标仓库提交外部写入。",
      risk: "仓库成员或公开访客可能立即看到此变更并触发通知。",
      preview,
      binding: { app: "github", action: args.action, repo: args.repo },
      connectorBinding: {
        kind: "github",
        app: "github",
        instance: "default",
        service: "github",
        action: args.action,
        resourceId: args.repo,
        snapshot,
        reconcile: { action: args.action, repo: args.repo },
      },
    };
    const entry = { argsDigest, cliArgs, snapshot, approval };
    if (toolCallId) preparedByCallId.set(toolCallId, entry);
    preparedByDigest.set(argsDigest, entry);
    return approval;
  }

  const tool = createTool({
    id: "bot_github_write",
    requireApproval: true,
    description: `Approval-gated GitHub write templates (${githubWrite.allowedActions.join(", ")}). Every call requires single-use human confirmation.`,
    inputSchema,
    execute: async (rawArgs, ctx) => {
      signal.throwIfAborted();
      const parsed = inputSchema.safeParse(rawArgs);
      if (!parsed.success) throw new BotError("protocol/args-invalid", "GitHub 写入参数无效");
      const argsDigest = digestApproval(parsed.data);
      const callId = (ctx as { agent?: { toolCallId?: string } } | undefined)?.agent?.toolCallId;
      const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByDigest.get(argsDigest);
      if (!prepared || prepared.argsDigest !== argsDigest) throw new BotError("confirm/mismatch");
      if (callId) preparedByCallId.delete(callId);
      preparedByDigest.delete(argsDigest);
      const claimOutbound = (ctx as ConnectorOutboundClaimContext | undefined)?.claimOutbound;
      if (!claimOutbound) throw new BotError("permission/denied");
      const res = await githubWrite.executeWrite(prepared.cliArgs, {
        signal,
        approvedSnapshot: prepared.snapshot,
        beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
      });
      const classified = classifyCliWriteOutcome(parsed.data as GitHubWriteArgs, res);
      ledger.appendAudit({
        at: now(), event: "capability.github.write",
        nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId,
        subject: prepared.approval.connectorBinding.action, outcome: classified.ok ? "ok" : "error",
      });
      return {
        ...classified,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        urls: [...res.urls],
      };
    },
  });
  return Object.assign(tool, { prepareConnectorApproval: prepareApproval });
}

const feishuCalendarCreateSchema = z.strictObject({
  action: z.literal("calendar_create"),
  summary: z.string().trim().min(1).max(256),
  start: z.string().trim().min(1).max(64),
  end: z.string().trim().min(1).max(64),
});
const feishuImSendSchema = z.strictObject({
  action: z.literal("im_send"),
  receiveId: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(8_000),
});

export function createFeishuWriteTool(params: {
  readonly scope: BotActorScope;
  readonly ledger: BotLedger;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly feishuWrite: FeishuWriteAdapter;
}) {
  const { scope, ledger, signal, now, feishuWrite } = params;
  const branches: z.ZodObject<any>[] = [];
  if (feishuWrite.allowedCalendarActions.includes("create_event")) branches.push(feishuCalendarCreateSchema);
  if (feishuWrite.allowedImActions.includes("send")) branches.push(feishuImSendSchema);
  if (branches.length === 0) return null;

  const inputSchema = branches.length === 1
    ? branches[0]!
    : z.discriminatedUnion("action", branches as [z.ZodObject<any>, z.ZodObject<any>]);

  const preparedByCallId = new Map<string, { argsDigest: string; cliArgs: string[]; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();
  const preparedByDigest = new Map<string, { argsDigest: string; cliArgs: string[]; snapshot: ConnectorExecutionSnapshot; approval: ConnectorPreparedApproval }>();

  async function prepareApproval(rawArgs: unknown, toolCallId?: string): Promise<ConnectorPreparedApproval> {
    signal.throwIfAborted();
    const parsed = inputSchema.safeParse(rawArgs);
    if (!parsed.success) throw new BotError("protocol/args-invalid", "飞书写入参数不完整或超出已核实范围");
    const args = parsed.data as FeishuWriteArgs;
    const argsDigest = digestApproval(args);
    const service = args.action === "calendar_create" ? "calendar" : "im";
    const mappedAction = args.action === "calendar_create" ? "create_event" : "send";
    const snapshot = feishuWrite.resolveSnapshot(service, mappedAction);
    const cliArgs = args.action === "calendar_create"
      ? ["calendar", "+create", "--as", "user", "--summary", args.summary, "--start", args.start, "--end", args.end]
      : ["im", "+send", "--as", "user", "--receive-id", args.receiveId, "--text", args.text];
    const approval: ConnectorPreparedApproval = {
      title: args.action === "calendar_create" ? "确认创建飞书日程" : "确认发送飞书消息",
      summary: args.action === "calendar_create"
        ? `在飞书日历创建「${args.summary}」（${args.start} ~ ${args.end}）`
        : `向飞书会话 ${args.receiveId} 发送消息`,
      target: args.action === "calendar_create" ? `飞书日历 · ${args.summary}` : `飞书消息 · ${args.receiveId}`,
      impact: args.action === "calendar_create" ? "以本人身份（--as user）写入飞书日历。" : "以本人身份（--as user）向目标对象发送飞书消息。",
      risk: args.action === "calendar_create" ? "写入后将同步至飞书日程。" : "飞书消息发出后可能无法撤回，请核对接收者与正文。",
      preview: args.action === "calendar_create"
        ? { 动作: "创建飞书日程", 身份: "本人 (--as user)", 标题: args.summary, 开始时间: args.start, 结束时间: args.end }
        : { 动作: "发送飞书消息", 身份: "本人 (--as user)", 接收对象: args.receiveId, 消息正文: args.text },
      binding: { app: "feishu", service, action: mappedAction },
      connectorBinding: {
        kind: "feishu",
        app: "feishu",
        instance: "default",
        service,
        action: mappedAction,
        snapshot,
        reconcile: { service, action: mappedAction },
      },
    };
    const entry = { argsDigest, cliArgs, snapshot, approval };
    if (toolCallId) preparedByCallId.set(toolCallId, entry);
    preparedByDigest.set(argsDigest, entry);
    return approval;
  }

  const tool = createTool({
    id: "bot_feishu_write",
    requireApproval: true,
    description: "Approval-gated Feishu write templates (strictly `--as user`). Every call requires single-use human confirmation.",
    inputSchema,
    execute: async (rawArgs, ctx) => {
      signal.throwIfAborted();
      const parsed = inputSchema.safeParse(rawArgs);
      if (!parsed.success) throw new BotError("protocol/args-invalid", "飞书写入参数无效");
      const argsDigest = digestApproval(parsed.data);
      const callId = (ctx as { agent?: { toolCallId?: string } } | undefined)?.agent?.toolCallId;
      const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByDigest.get(argsDigest);
      if (!prepared || prepared.argsDigest !== argsDigest) throw new BotError("confirm/mismatch");
      if (callId) preparedByCallId.delete(callId);
      preparedByDigest.delete(argsDigest);
      const claimOutbound = (ctx as ConnectorOutboundClaimContext | undefined)?.claimOutbound;
      if (!claimOutbound) throw new BotError("permission/denied");
      const res = await feishuWrite.executeWrite(prepared.cliArgs, {
        signal,
        approvedSnapshot: prepared.snapshot,
        beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
      });
      const classified = classifyCliWriteOutcome(parsed.data as FeishuWriteArgs, res);
      ledger.appendAudit({
        at: now(), event: "capability.feishu.write",
        nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId,
        subject: prepared.approval.connectorBinding.action, outcome: classified.ok ? "ok" : "error",
      });
      return {
        ...classified,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        urls: [...res.urls],
      };
    },
  });
  return Object.assign(tool, { prepareConnectorApproval: prepareApproval });
}
