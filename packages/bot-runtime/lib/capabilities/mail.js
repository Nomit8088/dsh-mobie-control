import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import { BOT_MAIL_READ_ONLY_ACTIONS, isBotMailReadOnlyAction } from "../mail-connections.js";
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
    const readOnly = params.readOnlyOnly === true;
    const readFields = {
        provider: z.enum(providers).optional().describe(`Defaults to ${defaultProvider}`),
        folder: z.string().min(1).max(128).optional(),
        unreadOnly: z.boolean().optional(),
        limit: z.number().int().min(1).max(20).optional(),
        query: z.string().min(1).max(200).optional(),
        uid: z.number().int().positive().optional(),
    };
    const inputSchema = readOnly
        ? z.strictObject({ ...readFields, action: z.enum(BOT_MAIL_READ_ONLY_ACTIONS) })
        : z.strictObject({
            ...readFields,
            action: z.enum([...BOT_MAIL_READ_ONLY_ACTIONS, "send", "create_draft", "mark_read", "mark_unread", "delete"]),
            to: z.string().max(500).optional(),
            cc: z.string().max(500).optional(),
            bcc: z.string().max(500).optional(),
            subject: z.string().max(240).optional(),
            body: z.string().max(32_768).optional(),
            inReplyTo: z.string().max(256).optional(),
        });
    return {
        [id]: createTool({
            id,
            description: [
                readOnly ? "Read the user's connected QQ Mail (QQ 邮箱) via IMAP." : "Read and write the user's connected QQ Mail (QQ 邮箱) via IMAP/SMTP.",
                "Actions: list_folders; list (optional folder default INBOX, unreadOnly, limit 1-20); search (query, optional folder, limit); read (uid, optional folder).",
                ...(readOnly ? [] : [
                    "send (to, subject, body, optional cc/bcc/inReplyTo); create_draft (to, subject, body, optional cc);",
                    "mark_read (uid); mark_unread (uid); delete (uid).",
                ]),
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
                if (readOnly && !isBotMailReadOnlyAction(input.action)) {
                    throw new BotError("permission/denied", "Only QQ Mail list, search and read are available in scheduled turns");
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
