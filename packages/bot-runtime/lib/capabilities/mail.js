import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import { BOT_MAIL_READ_ONLY_ACTIONS, isBotMailReadOnlyAction } from "../mail-connections.js";
import { digestApproval } from "../pending-action.js";
const MAX_RESULT_BYTES = 32 * 1024;
function buildMailRequest(provider, input) {
    switch (input.action) {
        case "list_folders":
            return { action: "list_folders", provider };
        case "list":
            return {
                action: "list",
                provider,
                ...(input.folder ? { folder: input.folder } : {}),
                ...(input.unreadOnly !== undefined ? { unreadOnly: input.unreadOnly } : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
            };
        case "search":
            if (!input.query?.trim())
                return null;
            return {
                action: "search",
                provider,
                query: input.query.trim(),
                ...(input.folder ? { folder: input.folder } : {}),
                ...(input.limit !== undefined ? { limit: input.limit } : {}),
            };
        case "read":
            if (!input.uid || !Number.isSafeInteger(input.uid) || input.uid <= 0)
                return null;
            return {
                action: "read",
                provider,
                uid: input.uid,
                ...(input.folder ? { folder: input.folder } : {}),
            };
        case "send":
        case "create_draft":
            if (!input.to?.trim() || !input.subject?.trim() || input.body === undefined)
                return null;
            return {
                action: input.action,
                provider,
                to: input.to.trim(),
                subject: input.subject.trim(),
                body: input.body,
                ...(input.cc?.trim() ? { cc: input.cc.trim() } : {}),
                ...(input.bcc?.trim() ? { bcc: input.bcc.trim() } : {}),
                ...(input.inReplyTo?.trim() ? { inReplyTo: input.inReplyTo.trim() } : {}),
            };
        case "mark_read":
        case "mark_unread":
        case "delete":
            if (!input.uid || !Number.isSafeInteger(input.uid) || input.uid <= 0)
                return null;
            return {
                action: input.action,
                provider,
                uid: input.uid,
                ...(input.folder ? { folder: input.folder } : {}),
            };
    }
}
export function createMailConnectorTools(params) {
    const providers = params.mail.providers.filter(provider => params.mail.isAvailable?.(provider) === true);
    if (!providers.length)
        return {};
    const defaultProvider = providers[0];
    const id = "bot_mail";
    // CET-079: `bot_mail` is strictly read-only (IMAP EXAMINE + BODY.PEEK). Writes use `bot_mail_write` with human confirmation.
    const readFields = {
        provider: z.enum(providers).optional().describe(`Defaults to ${defaultProvider}`),
        folder: z.string().min(1).max(128).optional(),
        unreadOnly: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
        query: z.string().min(1).max(200).optional(),
        uid: z.number().int().positive().optional(),
    };
    const inputSchema = z.strictObject({ ...readFields, action: z.enum(BOT_MAIL_READ_ONLY_ACTIONS) });
    return {
        [id]: createTool({
            id,
            description: [
                "Read-only access to the user's connected QQ Mail (QQ 邮箱) via IMAP EXAMINE (never flips \\Seen).",
                "Actions: list_folders; list (optional folder default INBOX, unreadOnly, limit 1-20); search (query, optional folder, limit); read (uid, optional folder).",
            ].join(" "),
            inputSchema,
            outputSchema: z.object({
                status: z.enum(["ok", "unavailable", "error"]),
                items: z.array(z.object({
                    uid: z.number().optional(),
                    title: z.string(),
                    excerpt: z.string(),
                    folder: z.string().optional(),
                    from: z.string().optional(),
                    date: z.string().optional(),
                    unseen: z.boolean().optional(),
                })),
                detail: z.any().optional(),
                error: z.string().optional(),
                truncated: z.boolean(),
            }),
            requireApproval: false,
            execute: async (input) => {
                if (!isBotMailReadOnlyAction(input.action)) {
                    throw new BotError("capability/forbidden", "bot_mail is strictly read-only; use bot_mail_write for confirmed writes");
                }
                const provider = input.provider ?? defaultProvider;
                const request = buildMailRequest(provider, input);
                if (!request) {
                    throw new BotError("protocol/args-invalid", "Invalid parameters for QQ Mail action");
                }
                if (params.signal.aborted)
                    throw new BotError("turn/cancelled");
                let outcome = "failed";
                try {
                    if (!providers.includes(provider) || !params.mail.isAvailable?.(provider)) {
                        outcome = "unavailable";
                        return { status: "unavailable", items: [], truncated: false };
                    }
                    const result = await params.mail.execute(request, params.signal);
                    if (params.signal.aborted)
                        throw new BotError("turn/cancelled");
                    if (!params.mail.isAvailable?.(provider))
                        throw new BotError("capability/unavailable");
                    outcome = "allowed";
                    switch (result.action) {
                        case "list_folders":
                            return {
                                status: "ok",
                                items: result.folders.map(f => ({
                                    title: f.name,
                                    excerpt: f.flags.join(" ") || "folder",
                                    folder: f.name,
                                })),
                                truncated: false,
                            };
                        case "list":
                        case "search": {
                            const items = result.messages.map(m => ({
                                uid: m.uid,
                                title: m.subject,
                                excerpt: `${m.from}${m.date ? ` · ${m.date}` : ""}${m.unseen ? " [未读]" : ""}`,
                                folder: m.folder,
                                from: m.from,
                                date: m.date,
                                unseen: m.unseen,
                            }));
                            return { status: "ok", items, truncated: false };
                        }
                        case "read": {
                            const msg = result.message;
                            let body = msg.body;
                            let truncated = msg.truncated;
                            while (Buffer.byteLength(body, "utf8") > MAX_RESULT_BYTES - 2048 && body.length > 256) {
                                truncated = true;
                                body = body.slice(0, Math.floor(body.length * 0.75));
                            }
                            return {
                                status: "ok",
                                items: [{
                                        uid: msg.uid,
                                        title: msg.subject,
                                        excerpt: `${msg.from}${msg.date ? ` · ${msg.date}` : ""}`,
                                        folder: msg.folder,
                                        from: msg.from,
                                        date: msg.date,
                                        unseen: msg.unseen,
                                    }],
                                detail: { ...msg, body, truncated },
                                truncated,
                            };
                        }
                        case "send":
                            return {
                                status: "ok",
                                items: [{ title: `已发送：${result.subject}`, excerpt: `收件人：${result.to}（共 ${result.accepted} 位）` }],
                                truncated: false,
                            };
                        case "create_draft":
                            return {
                                status: "ok",
                                items: [{ title: `已保存草稿：${result.subject}`, excerpt: `文件夹：${result.folder}` }],
                                truncated: false,
                            };
                        case "mark_read":
                        case "mark_unread":
                        case "delete":
                            return {
                                status: "ok",
                                items: [{
                                        uid: result.uid,
                                        title: result.action === "delete"
                                            ? `已删除邮件 #${result.uid}`
                                            : result.action === "mark_read"
                                                ? `已标为已读 #${result.uid}`
                                                : `已标为未读 #${result.uid}`,
                                        excerpt: "操作成功",
                                    }],
                                truncated: false,
                            };
                    }
                }
                catch (error) {
                    if (error instanceof BotError && error.code === "capability/unavailable") {
                        outcome = "unavailable";
                        return { status: "unavailable", items: [], truncated: false };
                    }
                    if (error instanceof BotError && (error.code === "mail/connect-failed" || error.code === "mail/auth-failed")) {
                        outcome = "error";
                        return { status: "error", items: [], error: error.message, truncated: false };
                    }
                    if (error instanceof BotError)
                        throw error;
                    throw new BotError("mail/connect-failed", "QQ Mail request failed");
                }
                finally {
                    const { scope, ledger } = params;
                    ledger.appendAudit({
                        at: params.now(),
                        event: "capability.mail",
                        nodeId: scope.nodeId,
                        botId: scope.botId,
                        accountId: scope.accountId,
                        subject: id,
                        outcome,
                    });
                }
            },
        }),
    };
}
const mailSendFields = {
    to: z.string().trim().min(3).max(500),
    cc: z.string().trim().max(500).optional(),
    bcc: z.string().trim().max(500).optional(),
    subject: z.string().trim().min(1).max(240),
    body: z.string().min(1).max(32_768),
    inReplyTo: z.string().trim().max(256).optional(),
};
const mailCreateDraftSchema = z.strictObject({ action: z.literal("create_draft"), ...mailSendFields });
const mailSendSchema = z.strictObject({ action: z.literal("send"), ...mailSendFields });
const mailMarkReadSchema = z.strictObject({
    action: z.literal("mark_read"),
    uid: z.number().int().positive(),
    folder: z.string().trim().min(1).max(128).optional(),
});
const mailMarkUnreadSchema = z.strictObject({
    action: z.literal("mark_unread"),
    uid: z.number().int().positive(),
    folder: z.string().trim().min(1).max(128).optional(),
});
/**
 * M3.3 — Approval-gated QQ Mail write tool (`bot_mail_write`).
 * - Single-message `delete` stays disabled because standard IMAP EXPUNGE removes all `\Deleted` messages in the folder.
 * - `mark_read` / `mark_unread` bind exact folder + UIDVALIDITY + UID before approval.
 * - `send` / `create_draft` freeze full recipients, subject, and body, with atomic pre-outbound claim.
 */
export function createMailWriteTool(params) {
    const { scope, ledger, signal, now, mailWrite } = params;
    const branches = [];
    if (mailWrite.allowedActions.includes("create_draft"))
        branches.push(mailCreateDraftSchema);
    if (mailWrite.allowedActions.includes("send"))
        branches.push(mailSendSchema);
    if (mailWrite.allowedActions.includes("mark_read"))
        branches.push(mailMarkReadSchema);
    if (mailWrite.allowedActions.includes("mark_unread"))
        branches.push(mailMarkUnreadSchema);
    if (branches.length === 0)
        return null;
    const inputSchema = branches.length === 1
        ? branches[0]
        : z.discriminatedUnion("action", branches);
    const preparedByCallId = new Map();
    const preparedByDigest = new Map();
    async function prepareApproval(rawArgs, toolCallId, stage) {
        signal.throwIfAborted();
        const parsed = inputSchema.safeParse(rawArgs);
        if (!parsed.success)
            throw new BotError("protocol/args-invalid", "QQ 邮箱写入参数不完整或不支持此动作（单封删除已禁用）");
        const args = parsed.data;
        if (!mailWrite.allowedActions.includes(args.action)) {
            throw new BotError("permission/denied", `当前 QQ 邮箱策略不允许 ${args.action}`);
        }
        const snapshot = mailWrite.resolveSnapshot(args.action);
        const argsDigest = digestApproval(args);
        if (args.action === "send" || args.action === "create_draft") {
            const isSend = args.action === "send";
            const request = {
                action: args.action,
                provider: mailWrite.provider,
                to: args.to,
                subject: args.subject,
                body: args.body,
                ...(args.cc ? { cc: args.cc } : {}),
                ...(args.bcc ? { bcc: args.bcc } : {}),
                ...(args.inReplyTo ? { inReplyTo: args.inReplyTo } : {}),
            };
            const approval = {
                title: isSend ? "确认发送 QQ 邮箱邮件" : "确认保存 QQ 邮箱草稿",
                summary: isSend ? `经 QQ 邮箱发送邮件给 ${args.to}：${args.subject}` : `在 QQ 邮箱保存草稿：${args.subject}`,
                target: `QQ 邮箱 · ${args.to}`,
                impact: isSend ? "将经 SMTP 向收件人直接发送邮件。" : "将在 QQ 邮箱草稿箱保存草稿（不会自动发出）。",
                risk: isSend ? "邮件发出后无法撤回；若 SMTP 回执丢失将标记为待核实，不会自动重发。" : "草稿将写入你的 QQ 邮箱草稿箱。",
                preview: {
                    动作: isSend ? "发送邮件（不可撤回）" : "保存草稿",
                    收件人: args.to,
                    ...(args.cc ? { 抄送: args.cc } : {}),
                    ...(args.bcc ? { 密送: args.bcc } : {}),
                    主题: args.subject,
                    正文全文: args.body,
                },
                binding: { provider: mailWrite.provider, action: args.action, to: args.to, subject: args.subject },
                connectorBinding: {
                    kind: "qq_mail",
                    app: "qq",
                    instance: "default",
                    service: "mail",
                    action: args.action,
                    snapshot,
                    reconcile: { action: args.action, to: args.to, subject: args.subject },
                },
            };
            const entry = { argsDigest, request, snapshot, approval };
            if (stage && toolCallId)
                stage(() => preparedByCallId.set(toolCallId, entry));
            else {
                if (toolCallId)
                    preparedByCallId.set(toolCallId, entry);
                preparedByDigest.set(argsDigest, entry);
            }
            return approval;
        }
        // mark_read / mark_unread: inspect live folder + UIDVALIDITY + UID via EXAMINE + BODY.PEEK
        const detail = await mailWrite.inspectMessage(args.uid, args.folder, signal);
        const request = {
            action: args.action,
            provider: mailWrite.provider,
            uid: detail.uid,
            folder: detail.folder,
            ...(detail.uidValidity !== undefined ? { expectedUidValidity: detail.uidValidity } : {}),
        };
        const isRead = args.action === "mark_read";
        const approval = {
            title: isRead ? "确认将 QQ 邮件标为已读" : "确认将 QQ 邮件标为未读",
            summary: `${isRead ? "标为已读" : "标为未读"}：${detail.folder} #${detail.uid}「${detail.subject}」`,
            target: `QQ 邮箱 · ${detail.folder} UID ${detail.uid}`,
            impact: `将仅修改此封邮件的 \\Seen 状态（绑定 UIDVALIDITY=${detail.uidValidity ?? "未知"}）。`,
            risk: "若邮箱文件夹 UIDVALIDITY 发生变化，本次修改将自动中止以避免误操作其他邮件。",
            preview: {
                动作: isRead ? "标记已读" : "标记未读",
                文件夹: detail.folder,
                UID: detail.uid,
                ...(detail.uidValidity !== undefined ? { UIDVALIDITY: detail.uidValidity } : {}),
                主题: detail.subject,
                发件人: detail.from,
                原状态: detail.unseen ? "未读" : "已读",
                目标状态: isRead ? "已读" : "未读",
            },
            binding: { provider: mailWrite.provider, action: args.action, folder: detail.folder, uid: detail.uid, uidValidity: detail.uidValidity ?? null },
            connectorBinding: {
                kind: "qq_mail",
                app: "qq",
                instance: "default",
                service: "mail",
                action: args.action,
                snapshot,
                reconcile: {
                    action: args.action,
                    folder: detail.folder,
                    uid: detail.uid,
                    ...(detail.uidValidity !== undefined ? { uidValidity: detail.uidValidity } : {}),
                },
            },
        };
        const entry = { argsDigest, request, snapshot, approval };
        if (toolCallId)
            preparedByCallId.set(toolCallId, entry);
        preparedByDigest.set(argsDigest, entry);
        return approval;
    }
    const tool = createTool({
        id: "bot_mail_write",
        requireApproval: true,
        description: `Approval-gated QQ Mail write actions (${mailWrite.allowedActions.join(", ")}). Single-message delete is disabled. Every call requires single-use human confirmation.`,
        inputSchema,
        execute: async (rawArgs, ctx) => {
            signal.throwIfAborted();
            const parsed = inputSchema.safeParse(rawArgs);
            if (!parsed.success)
                throw new BotError("protocol/args-invalid", "QQ 邮箱写入参数无效");
            const argsDigest = digestApproval(parsed.data);
            const callId = ctx?.agent?.toolCallId;
            const prepared = (callId ? preparedByCallId.get(callId) : undefined) ?? preparedByDigest.get(argsDigest);
            if (!prepared || prepared.argsDigest !== argsDigest) {
                throw new BotError("confirm/mismatch", "QQ 邮箱写入参数与已批准预览不一致");
            }
            if (callId)
                preparedByCallId.delete(callId);
            preparedByDigest.delete(argsDigest);
            const claimOutbound = ctx?.claimOutbound;
            if (!claimOutbound)
                throw new BotError("permission/denied", "缺少单次出站发送资格");
            const result = await mailWrite.executeWrite(prepared.request, {
                signal,
                approvedSnapshot: prepared.snapshot,
                beforeOutbound: () => claimOutbound(prepared.approval.connectorBinding.reconcile),
            });
            ledger.appendAudit({
                at: now(), event: "capability.mail.write",
                nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId,
                subject: prepared.request.action, outcome: "ok",
            });
            return { ok: true, result };
        },
    });
    return Object.assign(tool, { prepareConnectorApproval: prepareApproval });
}
