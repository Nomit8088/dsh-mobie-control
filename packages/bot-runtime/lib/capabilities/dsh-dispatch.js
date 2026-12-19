import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, botValueCanonicalJson } from "@dsh-mobile/protocol";
import { redactDshText } from "../dsh-dispatch.js";
import { personalTool } from "./personal.js";
export const isDshWriteTool = (tool) => tool === "bot_dsh_dispatch" || tool === "bot_dsh_stop";
const hostId = z.string().regex(/^h_[0-9a-f]{32}$/u);
const id = z.string().regex(/^[\w.:@+-]{1,256}$/u);
const instruction = z.string().trim().min(1).max(16_000);
const readInput = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("list_hosts") }),
    z.strictObject({ action: z.literal("list_workspaces"), hostId }),
    z.strictObject({ action: z.literal("list_sessions"), hostId, workspaceId: id.optional() }),
    z.strictObject({ action: z.literal("get_session_summary"), hostId, sessionId: id }),
]);
const dispatchInput = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("create_and_send"), hostId, workspaceId: id.optional(), cwd: z.string().min(1).max(1024).optional(),
        instruction, title: z.string().trim().min(1).max(160).optional() }),
    z.strictObject({ action: z.literal("send_to_session"), hostId, sessionId: id, instruction }),
]).refine(args => args.action !== "create_and_send" || Number(args.workspaceId !== undefined) + Number(args.cwd !== undefined) === 1, "Select one registered workspace by its ID or exact path.");
const stopInput = z.strictObject({ action: z.literal("stop"), hostId, sessionId: id });
/** Call only for an authenticated interactive turn, never from the scheduler. */
export function createDshDispatchTools(options) {
    const { service, session, signal } = options;
    const prepared = new Map();
    const key = (tool, args) => botValueCanonicalJson([tool, args]);
    async function before(tool, request) {
        try {
            const target = await service.prepare(session, request, signal);
            const hostName = redactDshText(target.host.displayAlias ?? target.host.displayName, 160) || target.host.hostId;
            const title = request.action === "stop" ? "停止 DSH 回合" : request.action === "create_and_send" ? "新建 DSH 会话并派发" : "续发至 DSH 会话";
            const preview = { action: request.action, hostId: target.host.hostId, hostName, workspaceName: target.workspaceName,
                ...(target.sessionId ? { sessionId: target.sessionId, sessionName: target.sessionName } : {}),
                ...(request.action === "stop" ? {} : { instruction: redactDshText(request.instruction, 360) }),
                ...(request.action === "create_and_send" && request.title ? { sessionName: redactDshText(request.title, 160) } : {}) };
            const binding = { hostId: target.host.hostId, grantEpoch: target.host.grantEpoch, switchRevision: target.switchRevision,
                workspaceId: target.workspaceId, sessionId: target.sessionId };
            prepared.set(key(tool, request), { target, details: { binding, preview, title, summary: `${hostName} · ${target.workspaceName}` } });
            return;
        }
        catch (error) {
            const code = error instanceof BotError ? error.code : "dsh/unavailable";
            return { proceed: false, output: { code, error: "The selected DSH host or session could not be verified. Ask before selecting a different host." } };
        }
    }
    async function execute(tool, request, callId) {
        const preparedKey = key(tool, request);
        const approved = prepared.get(preparedKey);
        if (!approved)
            throw new BotError("permission/denied");
        const result = await service.execute(session, request, approved.target, signal, () => {
            options.consumeApproval(tool, callId, request, approved.details.binding);
            prepared.delete(preparedKey);
        });
        if ("hostId" in result)
            options.onReceipt(result);
        return result;
    }
    return {
        approvalDetails: (tool, args) => prepared.get(key(tool, args))?.details,
        tools: {
            ...(options.original && !session.groupScope && session.context.personal && session.scope.personalDefinitionRevision !== undefined
                ? { bot_dsh_personal: personalTool(service, session, signal, options.original, options.onReceipt) } : {}),
            bot_dsh_read: createTool({ id: "bot_dsh_read", requireApproval: false, inputSchema: readInput,
                description: "Read only the explicitly granted DSH hosts, registered workspaces, active sessions, and bounded recent text. Check list_hosts before selecting a host.",
                execute: args => service.read(session, args, signal, options.hosts) }),
            bot_dsh_dispatch: createTool({ id: "bot_dsh_dispatch", requireApproval: true, inputSchema: dispatchInput,
                description: "Request confirmation to send a development task to the explicitly chosen DSH host, workspace or session. Ask the user before switching to a different host. DSH executes the approved task.",
                beforeApproval: args => before("bot_dsh_dispatch", args),
                execute: (args, context) => execute("bot_dsh_dispatch", args, context?.agent?.toolCallId) }),
            bot_dsh_stop: createTool({ id: "bot_dsh_stop", requireApproval: true, inputSchema: stopInput,
                description: "Request confirmation to stop the current DSH turn in the exact selected session on the selected host.",
                beforeApproval: args => before("bot_dsh_stop", args),
                execute: (args, context) => execute("bot_dsh_stop", args, context?.agent?.toolCallId) }),
        },
    };
}
