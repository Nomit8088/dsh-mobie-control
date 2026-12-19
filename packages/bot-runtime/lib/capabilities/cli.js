import { createTool } from "@mastra/core/tools";
import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
const DESCRIPTIONS = {
    github: {
        id: "bot_github_cli",
        description: [
            "Run the authenticated GitHub CLI (`gh`) for the user's connected GitHub account.",
            "Pass arguments as an array (without the leading `gh`). Supports both read and write operations:",
            'e.g. ["repo", "list", "--json", "nameWithOwner,description,url"],',
            '["issue", "list", "--repo", "owner/repo", "--json", "number,title,state,url"],',
            '["pr", "view", "123", "--repo", "owner/repo", "--json", "title,body,state,url,reviews"],',
            '["pr", "diff", "123", "--repo", "owner/repo"],',
            '["search", "code", "query", "--repo", "owner/repo", "--json", "path,repository,url"],',
            '["issue", "create", "--repo", "owner/repo", "--title", "...", "--body", "..."],',
            '["pr", "comment", "123", "--repo", "owner/repo", "--body", "..."],',
            '["api", "repos/owner/repo/contents/README.md"].',
            "Auth/config/extension commands and local file flags are blocked. Status `unavailable` means GitHub is not connected or disabled for this Bot.",
        ].join(" "),
    },
    feishu: {
        id: "bot_feishu_cli",
        description: [
            "Run the authenticated Feishu / Lark CLI (`lark-cli`) for the user's connected Feishu account.",
            "Pass arguments as an array (without the leading `lark-cli`). Supports read and write business commands",
            '(e.g. calendar, drive, docx, doc, wiki, im, message, bitable, task, search).',
            'Example: ["calendar", "+agenda", "--as", "user", "--format", "json"] or ["drive", "+search", "--query", "keyword", "--as", "user", "--format", "json"].',
            "Auth/config commands are blocked. Status `unavailable` means Feishu is not connected or disabled for this Bot.",
        ].join(" "),
    },
    wecom: {
        id: "bot_wecom_cli",
        description: [
            "Run the authenticated WeCom CLI (`wecom-cli`) for the user's connected WeCom account.",
            "Pass arguments as an array (without the leading `wecom-cli`). Supports read and write business commands",
            '(e.g. doc, message, calendar, contact, wedrive, meeting).',
            'Example: ["doc", "search", "--json", "{\\"keywords\\":[\\"keyword\\"],\\"limit\\":10}"].',
            "Auth/config commands are blocked. Status `unavailable` means WeCom is not connected or disabled for this Bot.",
        ].join(" "),
    },
};
export function createCliConnectorTools(params) {
    const tools = {};
    for (const connector of params.cli.connectors) {
        if (!params.cli.isAvailable?.(connector))
            continue;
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
                if (params.signal.aborted)
                    throw new BotError("turn/cancelled");
                let outcome = "failed";
                try {
                    if (!params.cli.isAvailable?.(connector)) {
                        outcome = "unavailable";
                        return { status: "unavailable", stdout: "", stderr: "", truncated: false };
                    }
                    const result = await params.cli.execute(connector, args, params.signal);
                    if (params.signal.aborted)
                        throw new BotError("turn/cancelled");
                    if (!params.cli.isAvailable?.(connector))
                        throw new BotError("capability/unavailable");
                    outcome = result.exitCode === 0 ? "allowed" : "cli_error";
                    return {
                        status: result.exitCode === 0 ? "ok" : "error",
                        exitCode: result.exitCode,
                        stdout: result.stdout,
                        stderr: result.stderr,
                        truncated: result.truncated,
                        ...(result.urls.length ? { urls: [...result.urls] } : {}),
                    };
                }
                catch (error) {
                    if (error instanceof BotError && error.code === "capability/unavailable") {
                        outcome = "unavailable";
                        return { status: "unavailable", stdout: "", stderr: "", truncated: false };
                    }
                    if (error instanceof BotError && (error.code === "capability/forbidden" || error.code === "protocol/args-invalid")) {
                        outcome = "blocked";
                        return { status: "error", stdout: "", stderr: error.message, truncated: false };
                    }
                    if (error instanceof BotError)
                        throw error;
                    throw new BotError("search/failed", `${connector} CLI execution failed`);
                }
                finally {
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
