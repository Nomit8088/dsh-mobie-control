import { randomUUID } from "node:crypto";
import type { LibSQLStore } from "@mastra/libsql";
import {
  BOT_DEFAULT_LIMITS, BotError, botResourceId, isCompleteBrowserPreview, parseBotPrivateResult, type BotPrivateCard, type BotPrivateCardArgs, type BotPrivateCardResult,
  type BotPrivateDecideArgs, type BotPrivateDecideResult, type BotPrivateSource,
} from "@dsh-mobile/protocol";
import type { BotConfirmationRow, BotLedger } from "../ledger.ts";
import { nodeSha256Hex } from "../admission.ts";
import { isCet079ConnectorWriteTool } from "../capabilities/google-writes.ts";
import { MAC_BROWSER_CONFIRM } from "../capabilities/mac-browser.ts";
import { parseConnectorWriteBinding, reconcileConnectorWrite, type PrivateConnectorReconcileDeps } from "../private-connectors.ts";
import type { PrivateGitlab, GitLabApprovalContext } from "../private-gitlab.ts";
import type { ReplyIssue } from "../reply-action-read.ts";
import { detectMemorySecret } from "../memory-guard.ts";
import { digestApproval } from "../pending-action.ts";
import { sameTopic, type ApprovalTransfer } from "../private-ledger.ts";
import { prepareRetirement, retireApproval } from "./approval-retirement.ts";
import type { PrivateContext } from "./types.ts";

const protectedText = (value: string) => detectMemorySecret(value).rejected || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]|(?:bearer|password|access[_-]?token|api[_-]?key)\s+[\w.-]+/iu.test(value);
function livePresentation(row: BotConfirmationRow) {
  const { toolName, summary } = row;
  const target = summary.length <= 512 && !protectedText(summary) ? summary : "目标信息不完整";
  if (toolName === "bot_google_calendar_write") {
    const action = typeof row.argsPreview?.["动作"] === "string" ? row.argsPreview["动作"] : "修改主日历日程";
    return {
      title: action.includes("删除") ? "确认删除主日历日程" : action.includes("创建") ? "确认创建主日历日程" : "确认修改主日历日程",
      target,
      impact: typeof row.argsPreview?.["通知影响"] === "string"
        ? `仅作用于 Google 主日历 (primary)；${row.argsPreview["通知影响"]}`
        : "向 Google 主日历提交单次写入变更",
      risk: action.includes("删除")
        ? "删除日程属于高风险敏感操作，删除后无法自动恢复。"
        : "确认后仅执行一次外部写入，外部日历变更不可自动回滚。",
    };
  }
  if (toolName === "bot_google_gmail_write") return { title: "确认操作 Gmail", target,
    impact: "在 Gmail 中创建草稿或发送邮件", risk: "发送邮件不可撤回，请仔细核对收件人、主题与正文。" };
  if (toolName === "bot_google_drive_write") return { title: "确认更新 Google Drive", target,
    impact: "在已授权的 Google Drive 范围内创建或更新文件", risk: "可能覆盖目标文件原内容。" };
  if (toolName === "bot_mail_write") return { title: "确认操作 QQ 邮箱", target,
    impact: "在 QQ 邮箱中创建草稿、修改已读状态或发送邮件", risk: "发送邮件不可撤回，请核对收件人与完整内容。" };
  if (toolName === "bot_github_write") return { title: "确认更新 GitHub", target,
    impact: "在目标仓库创建或评论 Issue / PR", risk: "仓库协作者可能立即看到该变更并收到通知。" };
  if (toolName === "bot_feishu_write") return { title: "确认更新飞书", target,
    impact: "在已授权的飞书服务中提交写入", risk: "外部变更可能对团队成员可见并触发通知。" };
  if (toolName.startsWith("mcp_")) return { title: "确认调用远程 MCP 写入", target,
    impact: "向已连接的远程 MCP 服务提交单次写入调用", risk: "外部服务变更可能不可撤销；如回执丢失将保持待核实且不自动重发。" };
  if (toolName === "bot_gitlab_write") return { title: "更新 GitLab", target,
    impact: "向指定项目提交变更", risk: "项目成员可能看到变更，并收到通知。" };
  if (toolName === "bot_obsidian_write") return { title: "修改笔记", target,
    impact: "保存到已连接的笔记库", risk: "可能覆盖原内容，或同步到其他设备。" };
  if (toolName === "bot_computer_exec") return { title: "运行电脑命令", target: "当前授权的 Mac",
    impact: "在电脑上执行详情中的命令", risk: "可能修改或删除本机数据，请核对命令和执行目录。" };
  if (toolName.startsWith("bot_schedule_")) return { title: toolName.endsWith("delete") ? "删除定时任务" : "调整定时任务", target,
    impact: "更改后续自动运行的安排", risk: "会影响后续简报和账户配额，删除后无法撤销。" };
  if (toolName === "bot_browser_download") return { title: "下载文件", target,
    impact: "从站点下载文件到沙箱", risk: "外部文件内容未经信任，请核对来源。" };
  if (toolName === MAC_BROWSER_CONFIRM) return { title: "确认浏览器操作", target,
    impact: "在已登录的浏览器中继续操作", risk: "操作可能对其他用户可见，或产生不可撤销的变更。" };
  return { title: "确认工具操作", target, impact: "影响范围尚未核实", risk: "请拒绝并重新生成可核对的预览。" };
}

export function liveRecord(row: BotConfirmationRow, source: BotPrivateSource, connectorBinding?: string) {
  const { confirmId, turnId, toolCallId, argsDigest, createdAt, expiresAt, toolName } = row;
  const allowTurnGrant = isCet079ConnectorWriteTool(toolName) ? false : !!row.allowTurnGrant;
  const card: BotPrivateCard = { confirmId, turnId, toolCallId, argsDigest, source, mode: "live", revision: 1,
    ...livePresentation(row), needsSecondCheck: !allowTurnGrant, allowTurnGrant,
    expiresAt, updatedAt: createdAt, decision: "pending", execution: "not_started" };
  return { card, toolName, ...(connectorBinding ? { connectorBinding } : {}) };
}

function liveDetails(card: BotPrivateCard, row: BotConfirmationRow | null): BotPrivateCardResult {
  const details = [{ label: "对象", value: card.target }, { label: "影响", value: card.impact }, { label: "风险", value: card.risk }];
  let complete = !!row && row.status === "pending" && card.target !== "目标信息不完整" && card.impact !== "影响范围尚未核实";
  if (row && complete) {
    const args = row.toolName === "bot_gitlab_write" ? row.argsPreview.request : row.argsPreview;
    if (!args || typeof args !== "object" || !Object.keys(args).length) complete = false;
    if (row.toolName === MAC_BROWSER_CONFIRM && !isCompleteBrowserPreview(row.argsPreview)) complete = false;
    for (const [key, raw] of Object.entries(args ?? {})) {
      if (raw == null || raw === "") continue;
      const value = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (details.length >= 32 || key.length > 120 || /token|password|secret|authorization|cookie|api[_-]?key/i.test(key)
        || protectedText(value) || value.length > 64000) { complete = false; continue; }
      if (/…$|\.\.\.$/.test(value) || (key === "instruction" && value.length >= 360)) complete = false;
      details.push({ label: key, value });
    }
  }
  const result = parseBotPrivateResult("bot/private/card", { schemaVersion: 1, card, details, complete });
  return result ?? { schemaVersion: 1, card, details: details.slice(0, 3), complete: false };
}

/** A legacy response must not bypass a new live card's incomplete preview. */
export function verifyLivePreview(card: BotPrivateCard, row: BotConfirmationRow) {
  if (!liveDetails(card, row).complete) throw new BotError("private/stale");
}

type Options = {
  ledger: BotLedger; storage: LibSQLStore; gitlab?: PrivateGitlab; connectors?: PrivateConnectorReconcileDeps; now: () => number;
  original: (botId: string, accountId: string, threadId: string, messageId: string) => string | null;
  originalAssistant: (botId: string, accountId: string, threadId: string, messageId: string) => string | null;
  confirmationTtlMs?: number;
};
type ApprovalBinding = Pick<BotPrivateCard, "turnId" | "source" | "confirmId" | "argsDigest">;
export class PrivateApprovals {
  readonly #options: Options;
  constructor(options: Options) { this.#options = options; }

  private checkOriginal(card: ApprovalBinding, digest: string | undefined) {
    const { ledger, original, originalAssistant } = this.#options;
    const owner = ledger.privateRecords.visibility(card.turnId);
    const assistant = card.source.sourceKind === "assistant";
    if (!owner || owner.space || owner.threadId !== card.source.threadId || card.turnId !== card.source.turnId
      || (assistant ? !ledger.privateRecords.matchesAssistant(card.source) : card.source.sourceMessageId !== `user:${card.turnId}`)
      || ledger.coord.erasing(owner.botId, owner.accountId, owner.threadId)
      || ledger.spaces.threadScope(owner.botId, owner.accountId, owner.threadId)) throw new BotError("confirm/mismatch");
    const grant = ledger.getGrantStatus(owner.botId, owner.accountId);
    if (!grant || grant.status !== "enabled" || grant.grantEpoch !== owner.grantEpoch) throw new BotError("permission/denied");
    const text = (assistant ? originalAssistant : original)(owner.botId, owner.accountId, owner.threadId, card.source.sourceMessageId);
    if (text == null || digestApproval({ text }) !== digest) throw new BotError("confirm/mismatch");
    return owner;
  }

  /** Reads only. The returned synchronous registration runs inside the action consumption transaction. */
  async prepareSave(ctx: PrivateContext, source: BotPrivateSource, issue: ReplyIssue) {
    const { ledger, originalAssistant, gitlab, now, confirmationTtlMs } = this.#options;
    const { scope } = ctx;
    const { threadId, turnId, sourceMessageId } = source;
    ctx.assertAccess("connectors");
    const owner = ledger.privateRecords.visibility(turnId);
    if (!gitlab || !owner || owner.accountId !== scope.accountId || owner.botId !== scope.botId || owner.nodeId !== scope.nodeId
      || owner.grantEpoch !== scope.botGrantEpoch || scope.threadId !== threadId || !ledger.privateRecords.matchesAssistant(source)
      || typeof issue.projectId !== "number" || !issue.issueId || !issue.updatedAt) throw new BotError("private/stale");
    const text = originalAssistant(scope.botId, scope.accountId, threadId, sourceMessageId);
    if (!text || protectedText(text) || issue.messageDigest !== nodeSha256Hex(Buffer.from(text.trim()))) {
      throw new BotError("private/stale");
    }
    const args = { request: { action: "comment_issue", instanceId: issue.instanceId, projectId: issue.projectId, iid: issue.iid, body: text } };
    const textDigest = digestApproval({ text });
    const binding = { source, turnId, confirmId: randomUUID(), argsDigest: digestApproval(args) };
    const access = this.context(ctx, binding, textDigest);
    const frozen = await gitlab.prepare(access, args, issue);
    if (!frozen) throw new BotError("private/stale");
    const { sealed, instanceId, connectorRevision, target, impact, risk } = frozen;
    const at = now();
    const card: BotPrivateCard = { ...binding, toolCallId: `save:${turnId}`, mode: "detached", title: "添加 GitLab 议题评论",
      target, impact, risk, revision: 1, decision: "pending", execution: "not_started", needsSecondCheck: true, allowTurnGrant: false,
      updatedAt: at, expiresAt: at + (confirmationTtlMs ?? BOT_DEFAULT_LIMITS.confirmationTtlMs) };
    const details = gitlab.details(access, sealed);
    if (details.some(item => protectedText(item.value)) || !parseBotPrivateResult("bot/private/card", { schemaVersion: 1, card, details, complete: true })) {
      throw new BotError("private/stale");
    }
    const register = () => {
      gitlab.details(access, sealed);
      if (card.expiresAt <= now()) throw new BotError("confirm/expired");
      ledger.privateRecords.register({ card, toolName: "bot_gitlab_write", textDigest, sealed, instanceId, connectorRevision });
      return ledger.privateRecords.material(scope, card.confirmId).card;
    };
    return { register, targetRevision: frozen.targetRevision };
  }

  async prepare(ctx: GitLabApprovalContext, source: BotPrivateSource, text: string, runId: string, toolCallId: string,
    args: Record<string, unknown>, ttl: number, settlement: ApprovalTransfer["settlement"]) {
    const { ledger, storage, gitlab, now } = this.#options;
    const { actor, threadId, turnId, confirmId, argsDigest } = ctx;
    if (!gitlab) return false;
    try {
      if (this.#options.original(actor.botId, actor.accountId, threadId, source.sourceMessageId) !== text) return false;
    } catch { return false; }
    const frozen = await gitlab.prepare(ctx, args);
    if (!frozen) return false;
    const { sealed, instanceId, connectorRevision, target, impact, risk } = frozen;
    const retirement = await prepareRetirement(storage, { runId, threadId, resourceId: botResourceId(actor.botId, actor.accountId), toolCallId, argsDigest });
    if (!retirement) return false;
    ctx.assertAccess();
    const at = now();
    const card: BotPrivateCard = { source, confirmId, turnId, toolCallId, argsDigest, mode: "detached", title: "添加 GitLab 议题评论",
      target, impact, risk, revision: 1, decision: "pending", execution: "not_started", needsSecondCheck: true, allowTurnGrant: false,
      updatedAt: at, expiresAt: at + ttl };
    const details = gitlab.details(ctx, sealed);
    if (details.some(item => protectedText(item.value)) || !parseBotPrivateResult("bot/private/card", { schemaVersion: 1, card, details, complete: true })) return false;
    const textDigest = digestApproval({ text });
    this.checkOriginal(card, textDigest);
    ledger.privateRecords.register({ card, toolName: "bot_gitlab_write", textDigest, sealed, instanceId, connectorRevision }, { retirement, settlement, textDigest });
    // Never fall back to the live waiter once the transfer intent is committed.
    await retireApproval(storage, retirement, 0, phase => ledger.privateRecords.checkpoint(confirmId, phase));
    return true;
  }

  activate(confirmId: string) {
    const { ledger, now } = this.#options;
    const item = ledger.privateRecords.retiring().find(r => r.record.card.confirmId === confirmId);
    if (!item) throw new BotError("confirm/not-found");
    const { card } = item.record;
    this.checkOriginal(card, item.transfer.textDigest);
    ledger.privateRecords.activate(confirmId, now(), transfer => ledger.settleTurn(card.turnId, "completed", transfer.settlement, now()));
  }

  async recover() {
    const { ledger, storage, gitlab, now } = this.#options;
    for (const { record, transfer, phase } of ledger.privateRecords.retiring()) {
      const { card } = record;
      try {
        const owner = this.checkOriginal(card, transfer.textDigest);
        const b = transfer.retirement;
        if (b.resourceId !== botResourceId(owner.botId, owner.accountId) || b.threadId !== owner.threadId
          || b.toolCallId !== card.toolCallId || b.argsDigest !== card.argsDigest) throw new BotError("confirm/mismatch");
        await retireApproval(storage, b, phase, step => ledger.privateRecords.checkpoint(card.confirmId, step));
        if (gitlab && record.sealed && card.expiresAt > now()) this.activate(card.confirmId);
      } catch {
        // The following ordinary crash reconciliation seals unresolved intents and marks the original turn unknown.
        const owner = ledger.privateRecords.visibility(card.turnId);
        if (owner) ledger.appendAudit({ event: "confirmation.transfer", at: now(), nodeId: owner.nodeId, subject: card.confirmId, outcome: "unknown" });
      }
    }
  }

  private context(ctx: PrivateContext, card: ApprovalBinding, textDigest?: string): GitLabApprovalContext {
    const { actor, scope, signal } = ctx;
    if (!actor || actor.accountId !== scope.accountId || actor.botId !== scope.botId || actor.nodeId !== scope.nodeId
      || actor.authEpoch.botGrant !== scope.botGrantEpoch || !actor.negotiated?.includes("gitlab")) throw new BotError("permission/denied");
    const assertAccess = () => {
      signal.throwIfAborted();
      ctx.assertAccess("connectors");
      this.checkOriginal(card, textDigest);
    };
    const assertReceiptAccess = () => {
      signal.throwIfAborted();
      (ctx.assertSubjectAccess ?? ctx.assertAccess)("connectors");
      const grant = this.#options.ledger.getGrantStatus(scope.botId, scope.accountId);
      if (grant?.status !== "enabled" || grant.grantEpoch !== scope.botGrantEpoch) throw new BotError("permission/denied");
    };
    assertAccess();
    return { actor, signal, assertAccess, assertReceiptAccess, confirmId: card.confirmId, threadId: card.source.threadId, turnId: card.turnId, argsDigest: card.argsDigest };
  }

  async details(ctx: PrivateContext, args: BotPrivateCardArgs): Promise<BotPrivateCardResult> {
    const { ledger, gitlab, now } = this.#options;
    ctx.assertAccess();
    ledger.privateRecords.sweep(now());
    const { card, sealed, receipt, textDigest, connectorBinding, reconcileData } = ledger.privateRecords.material(ctx.scope, args.confirmId);
    if (card.source.threadId !== args.threadId || ((args.spaceId || args.contextId) && !sameTopic(card.source, args))) throw new BotError("confirm/not-found");
    if (card.mode === "live") {
      if (card.execution === "unknown" && connectorBinding && this.#options.connectors && ctx.actor) {
        const parsed = parseConnectorWriteBinding(connectorBinding);
        if (parsed) {
          const reconciledBinding = reconcileData
            ? { ...parsed, reconcile: { ...parsed.reconcile, ...JSON.parse(reconcileData) } }
            : parsed;
          const outcome = await reconcileConnectorWrite(
            this.#options.connectors,
            ctx.actor,
            reconciledBinding,
            () => ctx.assertAccess("connectors"),
            ctx.signal,
          );
          if (outcome === "revoked") {
            return { schemaVersion: 1, card, details: [], complete: false };
          }
          if (outcome === "succeeded") {
            ctx.assertAccess("connectors");
            const current = ledger.privateRecords.material(ctx.scope, card.confirmId).card;
            const checked = current.execution === "unknown"
              ? ledger.privateRecords.execution(card.confirmId, "succeeded", now())
              : current;
            return liveDetails(checked, ledger.getConfirmation(card.confirmId));
          }
        }
      }
      return liveDetails(card, ledger.getConfirmation(card.confirmId));
    }
    if (!gitlab || !(sealed || receipt)) return { schemaVersion: 1, card, details: [], complete: false };
    const access = this.context(ctx, card, textDigest);
    const details = gitlab.details(access, (sealed ?? receipt)!);
    if (card.execution === "unknown" && receipt && await gitlab.inspect(access, receipt) === "succeeded") {
      access.assertAccess();
      const current = ledger.privateRecords.material(ctx.scope, card.confirmId).card;
      const checked = current.execution === "unknown" ? ledger.privateRecords.execution(card.confirmId, "succeeded", now()) : current;
      return { schemaVersion: 1, card: checked, details, complete: true };
    }
    access.assertAccess();
    return { schemaVersion: 1, card, details, complete: true };
  }

  async decide(ctx: PrivateContext, args: BotPrivateDecideArgs, consumeLive: () => void, wakeLive: () => void): Promise<BotPrivateDecideResult> {
    const { ledger, gitlab, now } = this.#options;
    const { operationId, confirmId } = args;
    const records = ledger.privateRecords;
    ctx.assertAccess();
    ctx.signal.throwIfAborted();
    records.sweep(now());
    const material = records.material(ctx.scope, confirmId);
    let access: GitLabApprovalContext | undefined;
    const { card, sealed, textDigest } = material;
    if (card.decision === "pending" && args.decision.approved && card.mode === "detached") {
      if (!sealed || !gitlab) throw new BotError("private/stale");
      access = this.context(ctx, card, textDigest);
      gitlab.details(access, sealed);
    }
    const claimed = records.decide(ctx.scope, args, now(), consumeLive);
    if (card.decision === "pending" && card.mode === "live") wakeLive();
    if (!claimed.execute) return { schemaVersion: 1, operationId, card: claimed.card };
    let started = false;
    const status = await gitlab!.executeOnce(access!, sealed!, () => {
      access!.assertAccess();
      records.execution(confirmId, "running", now());
      started = true;
    }, receipt => records.receipt(confirmId, receipt)).catch(() => started ? "unknown" as const : "not_executed" as const);
    const outcome = !started ? "not_executed" : status === "not_executed" ? "unknown" : status;
    const result = records.execution(confirmId, outcome, now(), outcome === "not_executed" ? "revalidation_failed" : undefined);
    return { schemaVersion: 1, operationId, card: result };
  }
}
