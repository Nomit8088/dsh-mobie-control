import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { isBotVaultPath } from "@dsh-mobile/protocol";
import { cteamToolInputSchema } from "../cteam-api.js";
import { gitlabReadActionSchema, gitlabWriteToolInputSchema } from "../gitlab-api.js";
const path = z.string().refine(isBotVaultPath, "Use a vault-relative logical path.");
const prefix = path.optional();
const limit = z.number().int().min(1).max(100).optional();
const vaultReadSchema = z.strictObject({ request: z.discriminatedUnion("action", [
        z.strictObject({ action: z.literal("list_tree"), prefix, limit }),
        z.strictObject({ action: z.literal("recent"), prefix, limit }),
        z.strictObject({ action: z.literal("search"), query: z.string().trim().min(1).max(256), prefix, limit }),
        z.strictObject({ action: z.literal("read"), paths: z.array(path).min(1).max(8) }),
    ]) });
const vaultWriteSchema = z.strictObject({
    action: z.enum(["create_note", "append_note", "update_note"]), path,
    content: z.string().max(2 * 1024 * 1024),
});
const gitlabReadSchema = z.strictObject({
    request: z.union([gitlabReadActionSchema, z.strictObject({ action: z.literal("list_instances") })]),
});
export function createAppConnectorTools(options) {
    const { connectors, actor, unattended, signal } = options;
    const result = {};
    if (connectors.status(actor, "gitlab")?.status === "connected") {
        const snapshot = connectors.listGitlabForTools(actor);
        result.bot_gitlab_read = createTool({
            id: "bot_gitlab_read",
            description: "Read the connected GitLab projects, repository files and commits, issues, merge requests, pipelines and jobs. Use list_instances to discover selectable GitLab instance IDs.",
            inputSchema: gitlabReadSchema,
            requireApproval: false,
            execute: async ({ request }) => (request.action === "list_instances"
                ? { instances: connectors.listGitlabForTools(actor).instances }
                : connectors.useGitlab(actor, request, signal)),
        });
        if (!unattended && options.consumeApproval) {
            result.bot_gitlab_write = createTool({
                id: "bot_gitlab_write",
                description: "Create, comment on, or update labels and status for GitLab issues and merge requests. Requires explicit confirmation. Provide instanceId if multiple instances are connected.",
                inputSchema: gitlabWriteToolInputSchema,
                requireApproval: true,
                beforeApproval: async ({ request }) => {
                    try {
                        const current = connectors.listGitlabForTools(actor);
                        const target = request.instanceId ? current.instances.find(item => item.instanceId === request.instanceId)
                            : current.instances.length === 1 ? current.instances[0] : undefined;
                        if (target && current.revision === snapshot.revision)
                            return;
                    }
                    catch { /* The connector is no longer available. */ }
                    return { proceed: false, output: { error: "Select a currently enabled GitLab instance and retry." } };
                },
                execute: async (args, context) => {
                    options.consumeApproval("bot_gitlab_write", context?.agent?.toolCallId, args);
                    return connectors.useGitlab(actor, args.request, signal, { revision: snapshot.revision });
                },
            });
        }
    }
    if (connectors.status(actor, "cteam")?.status === "connected") {
        result.bot_cteam_read = createTool({
            id: "bot_cteam_read",
            description: "Search and read work items. Use lookup_by_code for a work item number, or get_work_item_detail for its exact 32-character UUID.",
            inputSchema: cteamToolInputSchema,
            requireApproval: false,
            execute: async ({ request }) => connectors.useCteam(actor, request, signal),
        });
    }
    if (connectors.status(actor, "obsidian")?.status === "connected") {
        const current = connectors.obsidianForTools(actor);
        if (!current)
            return result;
        const approvalRequired = current.value.writePolicy === "always_ask";
        result.bot_obsidian_read = createTool({
            id: "bot_obsidian_read",
            description: "List, search, or read Markdown notes in the connected Obsidian vault. Search matches note content, tags, and YAML frontmatter. Paths are relative to the vault root.",
            inputSchema: vaultReadSchema,
            requireApproval: false,
            execute: async ({ request }) => connectors.readVault(actor, request, signal, current.revision),
        });
        if (!unattended && (!approvalRequired || options.consumeApproval)) {
            result.bot_obsidian_write = createTool({
                id: "bot_obsidian_write",
                description: "Create, append to or replace a Markdown note within the allowed notes directory using a vault-relative path. This commits and pushes after enforcing the account writing policy.",
                requireApproval: approvalRequired,
                inputSchema: vaultWriteSchema,
                beforeApproval: async () => {
                    try {
                        if (connectors.obsidianForTools(actor)?.revision === current.revision)
                            return;
                    }
                    catch { /* The vault is no longer available. */ }
                    return { proceed: false, output: { error: "The Obsidian connection changed. Start a new turn and retry." } };
                },
                execute: async (args, context) => {
                    if (approvalRequired)
                        options.consumeApproval("bot_obsidian_write", context?.agent?.toolCallId, args);
                    return connectors.writeVault(actor, args, current.revision, approvalRequired, signal);
                },
            });
        }
    }
    return result;
}
