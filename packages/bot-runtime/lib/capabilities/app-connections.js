import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, isBotVaultPath } from "@dsh-mobile/protocol";
import { cteamToolInputSchema } from "../cteam-api.js";
import { createGitLabReadModelInputSchema, createGitLabWriteModelInputSchema, formatGitLabValidationError, gitlabReadActionSchema, gitlabWriteActionSchema, } from "../gitlab-api.js";
const listInstancesSchema = z.strictObject({ action: z.literal("list_instances") });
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
        const gitlabReadSchema = createGitLabReadModelInputSchema(ids);
        const gitlabWriteSchema = createGitLabWriteModelInputSchema(ids);
        const hasAllowedInstance = (candidate) => candidate === undefined ? ids.length === 1 : typeof candidate === "string" && ids.includes(candidate);
        const currentGitlab = () => {
            const current = connectors.listGitlabForTools(actor);
            if ((connectors.turnVersion?.(actor, ["gitlab"]) ?? current.revision) !== version || current.instances.length !== ids.length ||
                current.instances.some(item => !ids.includes(item.instanceId)))
                throw new BotError("connector/conflict");
            return current;
        };
        const instanceError = () => ({
            error: true,
            code: "protocol/args-invalid",
            message: ids.length > 1
                ? "Invalid GitLab parameters: instanceId is required and must match a connected GitLab instance."
                : "Invalid GitLab parameters: instanceId does not match the connected GitLab instance.",
        });
        result.bot_gitlab_read = createTool({
            id: "bot_gitlab_read",
            description: "Read GitLab instances, projects, files, branches, commits, issues, MRs, pipelines, jobs. " +
                "Params by action: list_instances(); search(scope,query,projectId?); list_projects(query?); get_project(projectId); " +
                "get_file(projectId,path,ref?); list_tree(projectId,path?,ref?); list_branches(projectId,query?); get_branch(projectId,branch); " +
                "list_commits(projectId,ref?,path?); get_commit(projectId,ref); list_issues(projectId,query?,state?); get_issue(projectId,iid); " +
                "list_merge_requests(projectId,query?,state?); get_merge_request(projectId,iid); list_pipelines(projectId,ref?); " +
                "get_pipeline(projectId,pipelineId); list_jobs(projectId,pipelineId?); get_job(projectId,jobId). Pass instanceId when multiple instances exist.",
            inputSchema: gitlabReadSchema,
            requireApproval: false,
            execute: async (args) => {
                const current = currentGitlab();
                const request = args?.request;
                if (!request || typeof request !== "object") {
                    return { error: true, code: "protocol/args-invalid", message: "Invalid GitLab parameters: request object is required." };
                }
                if (request.action === "list_instances") {
                    const parsedList = listInstancesSchema.safeParse(request);
                    if (!parsedList.success) {
                        return { error: true, code: "protocol/args-invalid", message: formatGitLabValidationError(parsedList.error, "list_instances") };
                    }
                    return { instances: current.instances };
                }
                if (!hasAllowedInstance(request.instanceId))
                    return instanceError();
                const parsed = gitlabReadActionSchema.safeParse(request);
                if (!parsed.success) {
                    return { error: true, code: "protocol/args-invalid", message: formatGitLabValidationError(parsed.error, request.action) };
                }
                const result = await connectors.useGitlab(actor, parsed.data, signal);
                currentGitlab();
                return result;
            },
        });
        if (!unattended && (!gate || gate.write("gitlab")) && options.consumeApproval) {
            result.bot_gitlab_write = createTool({
                id: "bot_gitlab_write",
                description: "Write to GitLab (requires user confirmation; slash quick actions forbidden). " +
                    "All actions require projectId (numeric ID or namespace/project) and instanceId if multiple instances exist: " +
                    "create_issue(title,description?); comment_issue(iid,body); update_issue(iid,labels?/state?); " +
                    "create_merge_request(title,sourceBranch,targetBranch,description?); comment_merge_request(iid,body); update_merge_request(iid,labels?/state?).",
                inputSchema: gitlabWriteSchema,
                requireApproval: true,
                beforeApproval: async (args) => {
                    try {
                        const request = args?.request;
                        if (!request || typeof request !== "object") {
                            return { proceed: false, output: { error: true, code: "protocol/args-invalid", message: "Invalid GitLab parameters: request object is required." } };
                        }
                        if (!hasAllowedInstance(request.instanceId))
                            return { proceed: false, output: instanceError() };
                        const parsed = gitlabWriteActionSchema.safeParse(request);
                        if (!parsed.success) {
                            return {
                                proceed: false,
                                output: { error: true, code: "protocol/args-invalid", message: formatGitLabValidationError(parsed.error, request.action) },
                            };
                        }
                        const current = currentGitlab();
                        const target = parsed.data.instanceId ? current.instances.find(item => item.instanceId === parsed.data.instanceId)
                            : current.instances.length === 1 ? current.instances[0] : undefined;
                        if (target)
                            return;
                    }
                    catch { /* The connector is no longer available. */ }
                    return { proceed: false, output: { error: "Select a currently enabled GitLab instance and retry." } };
                },
                execute: async (args, context) => {
                    const current = currentGitlab();
                    const request = args?.request;
                    if (!request || typeof request !== "object") {
                        return { error: true, code: "protocol/args-invalid", message: "Invalid GitLab parameters: request object is required." };
                    }
                    if (!hasAllowedInstance(request.instanceId))
                        return instanceError();
                    const parsed = gitlabWriteActionSchema.safeParse(request);
                    if (!parsed.success) {
                        return { error: true, code: "protocol/args-invalid", message: formatGitLabValidationError(parsed.error, request.action) };
                    }
                    options.consumeApproval("bot_gitlab_write", context?.agent?.toolCallId, args);
                    const result = await connectors.useGitlab(actor, parsed.data, signal, { revision: current.revision });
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
