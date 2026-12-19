import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, isBotVaultPath } from "@dsh-mobile/protocol";
import { cteamToolInputSchema } from "../cteam-api.js";
import { gitlabReadActionSchema, gitlabWriteActionSchema } from "../gitlab-api.js";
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
export function createAppConnectorTools(options) {
    const { connectors, actor, unattended, signal, gate } = options;
    const result = {};
    const snapshot = (!gate || gate.read("gitlab")) && connectors.status(actor, "gitlab")?.status === "connected"
        ? connectors.listGitlabForTools(actor) : undefined;
    if (snapshot?.instances.length) {
        const version = connectors.turnVersion?.(actor, ["gitlab"]) ?? snapshot.revision;
        const ids = snapshot.instances.map(item => item.instanceId);
        const instanceId = ids.length === 1 ? z.enum(ids).optional() : z.enum(ids);
        const gitlabReadSchema = z.strictObject({ request: z.union([
                ...gitlabReadActionSchema.options.map(action => action.safeExtend({ instanceId })),
                z.strictObject({ action: z.literal("list_instances") }),
            ]) });
        const currentGitlab = () => {
            const current = connectors.listGitlabForTools(actor);
            if ((connectors.turnVersion?.(actor, ["gitlab"]) ?? current.revision) !== version || current.instances.length !== ids.length ||
                current.instances.some(item => !ids.includes(item.instanceId)))
                throw new BotError("connector/conflict");
            return current;
        };
        result.bot_gitlab_read = createTool({
            id: "bot_gitlab_read",
            description: "Read the connected GitLab projects, repository files and commits, issues, merge requests, pipelines and jobs. Use list_instances to discover selectable GitLab instance IDs.",
            inputSchema: gitlabReadSchema,
            requireApproval: false,
            execute: async ({ request }) => {
                const current = currentGitlab();
                if (request.action === "list_instances")
                    return { instances: current.instances };
                const result = await connectors.useGitlab(actor, request, signal);
                currentGitlab();
                return result;
            },
        });
        if (!unattended && (!gate || gate.write("gitlab")) && options.consumeApproval) {
            result.bot_gitlab_write = createTool({
                id: "bot_gitlab_write",
                description: "Create, comment on, or update labels and status for GitLab issues and merge requests. Requires explicit confirmation. Provide instanceId if multiple instances are connected.",
                inputSchema: z.strictObject({ request: z.union(gitlabWriteActionSchema.options.map(action => action.safeExtend({ instanceId }))) }),
                requireApproval: true,
                beforeApproval: async ({ request }) => {
                    try {
                        const current = currentGitlab();
                        const target = request.instanceId ? current.instances.find(item => item.instanceId === request.instanceId)
                            : current.instances.length === 1 ? current.instances[0] : undefined;
                        if (target)
                            return;
                    }
                    catch { /* The connector is no longer available. */ }
                    return { proceed: false, output: { error: "Select a currently enabled GitLab instance and retry." } };
                },
                execute: async (args, context) => {
                    const current = currentGitlab();
                    options.consumeApproval("bot_gitlab_write", context?.agent?.toolCallId, args);
                    const result = await connectors.useGitlab(actor, args.request, signal, { revision: current.revision });
                    currentGitlab();
                    return result;
                },
            });
        }
    }
    if ((!gate || gate.read("cteam")) && connectors.status(actor, "cteam")?.status === "connected") {
        const version = connectors.turnVersion(actor, ["cteam"]);
        const check = () => {
            if (connectors.turnVersion(actor, ["cteam"]) !== version)
                throw new BotError("connector/conflict");
        };
        result.bot_cteam_read = createTool({
            id: "bot_cteam_read",
            description: "Search and read work items. Use lookup_by_code for a work item number, or get_work_item_detail for its exact 32-character UUID.",
            inputSchema: cteamToolInputSchema,
            requireApproval: false,
            execute: async ({ request }) => {
                check();
                const result = await connectors.useCteam(actor, request, signal);
                check();
                return result;
            },
        });
    }
    if (!gate && connectors.status(actor, "obsidian")?.status === "connected") {
        const current = connectors.obsidianForTools(actor);
        if (!current)
            return result;
        const version = connectors.turnVersion?.(actor, ["obsidian"]) ?? current.revision;
        const vaultRevision = () => {
            const live = connectors.obsidianForTools(actor);
            if (!live || (connectors.turnVersion?.(actor, ["obsidian"]) ?? live.revision) !== version) {
                throw new BotError("connector/not-connected");
            }
            return live.revision;
        };
        const approvalRequired = current.value.writePolicy === "always_ask";
        result.bot_obsidian_read = createTool({
            id: "bot_obsidian_read",
            description: "List, search, or read Markdown notes in the connected Obsidian vault. Search matches note content, tags, and YAML frontmatter. Paths are relative to the vault root.",
            inputSchema: vaultReadSchema,
            requireApproval: false,
            execute: async ({ request }) => {
                const result = await connectors.readVault(actor, request, signal, vaultRevision());
                vaultRevision();
                return result;
            },
        });
        if (!unattended && (!approvalRequired || options.consumeApproval)) {
            result.bot_obsidian_write = createTool({
                id: "bot_obsidian_write",
                description: "Create, append to or replace a Markdown note within the allowed notes directory using a vault-relative path. This commits and pushes after enforcing the account writing policy.",
                requireApproval: approvalRequired,
                inputSchema: vaultWriteSchema,
                beforeApproval: async () => {
                    try {
                        vaultRevision();
                        return;
                    }
                    catch { /* The vault is no longer available. */ }
                    return { proceed: false, output: { error: "The Obsidian connection changed. Start a new turn and retry." } };
                },
                execute: async (args, context) => {
                    const revision = vaultRevision();
                    if (approvalRequired)
                        options.consumeApproval("bot_obsidian_write", context?.agent?.toolCallId, args);
                    const result = await connectors.writeVault(actor, args, revision, approvalRequired, signal);
                    vaultRevision();
                    return result;
                },
            });
        }
    }
    return result;
}
