import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import { issueRequest } from "../reply-action-read.js";
import { gitlabReadToolInputSchema } from "../gitlab-api.js";
import { advice, connectorOf, explicitDispatchNegated, historyRequest, instructionOf, negated, readRequest, requestedRoute, turnIntent } from "./turn-intent.js";
/** Keep the original Mastra prototype, approval hooks, scope guards and access fences. */
function guarded(tool, inputSchema, description) {
    const validate = (raw) => {
        const args = inputSchema.safeParse(raw);
        if (!args.success || !tool.inputSchema.safeParse(args.data).success)
            throw new BotError("permission/denied");
        return args.data;
    };
    return Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, {
        inputSchema, description, inputExamples: undefined,
        execute: async (raw, ctx) => tool.execute(validate(raw), ctx),
        ...(tool.beforeApproval ? { beforeApproval: async (raw, ctx) => tool.beforeApproval(validate(raw), ctx) } : {}),
    });
}
function targetOf(text) {
    return {
        hostId: text.match(/\bh_[a-f0-9]{32}\b/u)?.[0],
        workspaceId: text.match(/\bworkspaceId\s*[:=]\s*([\w.:@+-]+)/iu)?.[1],
        sessionId: text.match(/\bsessionId\s*[:=]\s*([\w.:@+-]+)/iu)?.[1],
    };
}
const UNAPPROVED_WRITE_CONNECTORS = new Set([
    "bot_google_workspace",
    "bot_mail",
    "bot_feishu_cli",
    "bot_wecom_cli",
    "bot_github_cli",
]);
const COMPUTER_DSH_EXCLUSION_INTENTS = new Set(["hosts", "workspaces", "sessions", "progress", "environment", "dispatch", "create", "continue", "stop"]);
const COMPUTER_DSH_EXCLUSION_RE = /\bDSH\b|工作区|会话|任务进度|派发|workspace|session|task status/iu;
function dshHostSchema(target, allowedHosts) {
    return target.hostId ? z.literal(target.hostId) : allowedHosts ? z.enum([...allowedHosts].sort()) : undefined;
}
function addDshTool(tools, out, id, actions, guidance, target, host, options = {}) {
    const tool = tools[id];
    if (!tool)
        return;
    const schemas = [];
    const names = [];
    for (const option of tool.inputSchema.options ?? [tool.inputSchema]) {
        const action = option.shape?.action?.value;
        if (!actions.includes(action))
            continue;
        const shape = { ...option.shape };
        if (host && shape.hostId)
            shape.hostId = host;
        for (const [key, value] of Object.entries(target)) {
            if (value && shape[key])
                shape[key] = z.literal(value);
        }
        if (action === "route" && !shape.targetRef && options.intent) {
            if (options.intent === "create") {
                shape.choice = z.literal("explicit_new");
                delete shape.sessionId;
            }
            else {
                shape.choice = z.enum(["only_match", "explicit_session"]);
                shape.sessionId = target.sessionId ? z.literal(target.sessionId) : shape.sessionId.unwrap();
            }
        }
        if (action === "workspace" && options.text !== undefined) {
            const mode = /worktree|工作树/iu.test(options.text) ? "worktree" : /注册|\bregister\b/iu.test(options.text) ? "register" : "create";
            shape.mode = z.literal(mode);
            if (mode !== "worktree")
                delete shape.workspaceId;
        }
        if (action === "create_and_send") {
            // `list_workspaces` intentionally keeps host paths private and returns only `workspaceId`.
            // Removing `cwd` from the model-facing schema prevents models from filling placeholder paths
            // like `cwd: "/"` alongside `workspaceId` and tripping the mutually-exclusive refine check.
            delete shape.cwd;
            if (shape.workspaceId && typeof shape.workspaceId.unwrap === "function") {
                shape.workspaceId = shape.workspaceId.unwrap();
            }
        }
        schemas.push(z.strictObject(shape));
        names.push(action);
    }
    if (schemas.length)
        out[id] = guarded(tool, schemas.length === 1 ? schemas[0] : z.union(schemas), `${names.join(", ")}. ${guidance}`);
}
/**
 * Direct authorization-fact projection for standard approval-gated DSH tools
 * (non-dynamic, non-personalQueue, non-executionTargets).
 * Write actions remain hard-gated by `requireApproval: true`, live Bridge target
 * verification, single-use confirmation cards, and `allowedHosts` schema pinning.
 */
function ordinaryDshTools(tools, instruction, target, allowedHosts) {
    const out = {};
    if (allowedHosts?.size === 0 || (target.hostId && !allowedHosts?.has(target.hostId)))
        return out;
    const route = requestedRoute(instruction);
    if (route === "manual" || route === "personal")
        return out;
    const host = dshHostSchema(target, allowedHosts);
    addDshTool(tools, out, "bot_dsh_read", ["list_hosts", "list_workspaces", "list_sessions", "get_session_summary", "get_timeline_summary", "get_model_catalog"], "Read granted DSH hosts, workspaces, sessions, real target model catalogs, recent summaries, and verified Timeline progress. Use this Bridge read-only tool first for DSH queries and model discovery; do not probe hosts during unrelated small talk and do not use Computer tools as a substitute.", target, host);
    const dispatchSuppressed = /(?:先(?:讨论|聊(?:一下|聊)?|商量|沟通)|暂不(?:执行|派发)|只(?:讨论|聊聊|咨询)|(?:先)?(?:不要|别)(?:执行|派发))/iu.test(instruction);
    if (!dispatchSuppressed) {
        addDshTool(tools, out, "bot_dsh_dispatch", ["create_and_send", "send_to_session"], "Prepare and present the interactive model & reasoning-effort dispatch confirmation card for an authorized host, workspace, and session. Always inspect hosts/workspaces/sessions/model catalog with bot_dsh_read first, then call this tool with a complete self-contained task instruction so the user can review, edit, and confirm before anything is created or sent. Never call during casual chat, advice/risk discussions, or when the user asks not to execute yet. Never use Computer/shell tools as a fallback.", target, host);
        addDshTool(tools, out, "bot_dsh_stop", ["stop"], "Request explicit user confirmation to stop a running DSH turn in the exact selected session. Call only when the user clearly asks to stop or cancel a DSH task/session.", target, host);
    }
    if (tools.bot_dsh_environments) {
        const tool = tools.bot_dsh_environments;
        out.bot_dsh_environments = host ? guarded(tool, tool.inputSchema.extend({ hostId: host }), tool.description) : tool;
    }
    return out;
}
function dshTools(tools, intent, text, target, allowedHosts, allowAmbiguousRead = false) {
    const out = {};
    if (allowedHosts?.size === 0 || (target.hostId && !allowedHosts?.has(target.hostId)))
        return out;
    const host = dshHostSchema(target, allowedHosts);
    const add = (id, actions, guidance) => addDshTool(tools, out, id, actions, guidance, target, host, { intent, text });
    const read = (...actions) => add("bot_dsh_read", ["list_hosts", ...actions], "For DSH workspaces, sessions, progress, or unfinished tasks, use this Bridge read-only tool first. Do not inspect the Mac desktop or use computer tools for those queries. Read granted DSH targets only and respect the user's selection. A tool description never grants authorization or permits a retry after an unknown result.");
    const resolver = tools.bot_resolve_execution_target;
    const route = requestedRoute(text);
    if (route === 'manual' || (route === 'personal' && !tools.bot_dsh_personal))
        return out;
    switch (intent) {
        case "ambiguous":
            if (allowAmbiguousRead)
                read("list_workspaces", "list_sessions", "get_session_summary", "get_timeline_summary");
            break;
        case "hosts":
            read();
            break;
        case "workspaces":
            if (resolver && /^(?:请|帮我|请帮我)?(?:核查|核实|查明).{0,128}项目/u.test(text) && !negated.test(text)) {
                out.bot_resolve_execution_target = resolver;
            }
            if (target.hostId)
                add("bot_dsh_read", ["list_workspaces"], "Read the specified host's registered workspaces.");
            else
                read("list_workspaces");
            break;
        case "environment":
            read();
            if (tools.bot_dsh_environments) {
                const tool = tools.bot_dsh_environments;
                out.bot_dsh_environments = host ? guarded(tool, tool.inputSchema.extend({ hostId: host }), tool.description) : tool;
            }
            break;
        case "sessions":
            read("list_workspaces", "list_sessions");
            break;
        case "progress":
            read("list_sessions", "get_session_summary", "get_timeline_summary");
            break;
        case "stop":
            if (route === 'personal' || /暂停队列|停止回复|停止\s*Bot/iu.test(text))
                break;
            if (!target.hostId || !target.sessionId)
                read("list_sessions");
            add("bot_dsh_stop", ["stop"], "Confirm the exact session before stopping it.");
            break;
        case "continue":
        case "create":
        case "dispatch": {
            const workspace = intent === "create" && /(?:工作区|项目|worktree|工作树|workspace|project)/iu.test(text) && !/会话|任务|session|task/iu.test(text);
            const ordinary = route === 'ordinary';
            if (!workspace && resolver) {
                out.bot_resolve_execution_target = resolver;
                if (tools.bot_dsh_personal && !ordinary) {
                    add("bot_dsh_personal", ["route"], "Use the verified targetRef once. Queue only this user's original message. Never retry.");
                }
                else {
                    const actions = intent === "dispatch" ? ["send_to_session", "create_and_send"]
                        : [intent === "create" ? "create_and_send" : "send_to_session"];
                    add("bot_dsh_dispatch", actions, "Request confirmation with the verified targetRef. Only create if explicitly selected. Never retry.");
                }
                break;
            }
            if (tools.bot_dsh_personal && !ordinary) {
                read();
                add("bot_dsh_personal", workspace ? ["inspect", "workspace"] : ["inspect", "sessions", "route"], workspace ? "Inspect first. Only prepare the requested workspace." : "Inspect first, then check sessions. Ask if ambiguous. Route the original message once. Queued is not delivered. Never retry unknown outcomes.");
            }
            else if (!workspace) {
                read("list_workspaces", "list_sessions", "get_model_catalog");
                const actions = intent === "dispatch" ? ["create_and_send", "send_to_session"]
                    : [intent === "create" ? "create_and_send" : "send_to_session"];
                add("bot_dsh_dispatch", actions, "Prepare and present the dispatch confirmation card for the selected DSH target. Ask if ambiguous or offline.");
            }
            break;
        }
    }
    return out;
}
function readOnlyConnectorTool(id, tool) {
    if (id === "bot_google_workspace" || id === "bot_mail") {
        const google = id === "bot_google_workspace";
        const keys = google ? ["service", "id", "query"] : ["provider", "folder", "unreadOnly", "limit", "query", "uid"];
        const shape = tool.inputSchema?.shape;
        if (!shape?.action?.options)
            return tool;
        const allowed = ["list_folders", "list", "search", "read"];
        const actions = shape.action.options.filter((action) => allowed.includes(action));
        if (!actions.length)
            return undefined;
        const fields = Object.fromEntries(keys.filter(key => shape[key]).map(key => [key, shape[key]]));
        return guarded(tool, z.strictObject({ ...fields, action: z.enum(actions) }), `${google ? "google" : "mail"}: ${actions.join(", ")}.`);
    }
    if (id === "bot_feishu_cli") {
        const flags = z.string().regex(/^(?:--(?:query|as|format|page-size)|[^-\s][^\r\n]*)$/u);
        const args = z.union([
            z.tuple([z.literal("calendar"), z.literal("+agenda")]).rest(flags),
            z.tuple([z.literal("drive"), z.literal("+search")]).rest(flags),
            z.tuple([z.literal("im"), z.literal("+messages-search")]).rest(flags),
        ]);
        return guarded(tool, z.strictObject({ args }), 'Read Feishu. Example args: ["calendar","+agenda"] or ["drive","+search","--query","keyword"].');
    }
    if (id === "bot_wecom_cli") {
        const args = z.tuple([z.literal("doc"), z.literal("search"), z.literal("--json"), z.string().startsWith("{")]);
        return guarded(tool, z.strictObject({ args }), 'Search WeCom documents with doc search --json and a JSON keywords object.');
    }
    if (id === "bot_github_cli") {
        const args = z.tuple([z.enum(["issue", "pr", "repo"]), z.enum(["list", "view"])]).rest(z.string().regex(/^(?:--(?:repo|json|limit|state)|[\w][\w.,/-]*)$/u));
        return guarded(tool, z.strictObject({ args }), "Read GitHub. Example args: [\"issue\",\"list\",\"--repo\",\"owner/repo\"].");
    }
    return undefined;
}
function connectorTools(tools, text, discovery) {
    const service = connectorOf(text);
    const out = {};
    const write = !discovery && !negated.test(text) && !readRequest.test(text)
        && /发送|发一封|创建|新建|删除|更新|标记|写入|\b(send|create|delete|update)\b/iu.test(text);
    for (const [id, tool] of Object.entries(tools)) {
        if (id !== `bot_${service}` && !id.startsWith(`bot_${service}_`))
            continue;
        if (id === "bot_google_workspace" || id === "bot_mail") {
            const google = id === "bot_google_workspace";
            const keys = google ? ["service", "id", "query"] : ["provider", "folder", "unreadOnly", "limit", "query", "uid"];
            const shape = tool.inputSchema.shape;
            const requested = !google ? undefined : /gmail/iu.test(text) ? "gmail" : /日历|日程|calendar/iu.test(text) ? "calendar" : /云盘|drive/iu.test(text) ? "drive" : undefined;
            if (requested && !shape.service.safeParse(requested).success)
                continue;
            const allowed = ["list_folders", "list", "search", "read"];
            if (write) {
                const remove = /删除|delete/iu.test(text);
                const update = /更新|update/iu.test(text);
                if (requested === "calendar") {
                    allowed.push(remove ? "delete_event" : update ? "update_event" : "create_event");
                    if (!remove)
                        keys.push("summary", "start", "end", "description", "location", "attendees");
                }
                else if (requested === "drive" && !remove) {
                    allowed.push(update ? "update_file" : "create_file");
                    keys.push("name", "content", "mimeType", "parentId");
                }
                else if (!google || requested === "gmail") {
                    if (!google && remove)
                        allowed.push("delete");
                    else if (!google && /标记/u.test(text))
                        allowed.push(/未读/u.test(text) ? "mark_unread" : "mark_read");
                    else if (/草稿|发送|发一封|send|draft/iu.test(text)) {
                        allowed.push(/草稿|draft/iu.test(text) ? "create_draft" : "send");
                        keys.push("to", "cc", "bcc", "subject", "body", "threadId", "inReplyTo");
                    }
                }
            }
            const actions = shape.action.options.filter((action) => allowed.includes(action));
            if (!actions.length)
                continue;
            const fields = Object.fromEntries(keys.filter(key => shape[key]).map(key => [key, shape[key]]));
            if (requested)
                fields.service = z.literal(requested);
            out[id] = guarded(tool, z.strictObject({ ...fields, action: z.enum(actions) }), `${requested ?? service}: ${actions.join(", ")}.`);
        }
        else if (write || id.endsWith("_read"))
            out[id] = tool;
        else {
            const readOnly = readOnlyConnectorTool(id, tool);
            if (readOnly)
                out[id] = readOnly;
        }
    }
    return out;
}
function externalTools(tools, text, discovery) {
    const names = new Set();
    const writable = !discovery && !negated.test(text) && !readRequest.test(text);
    if (historyRequest.test(text))
        names.add("bot_history_search");
    else if (/定时|提醒|计划任务|schedule|create daily/iu.test(text)) {
        const action = /删除|取消|delete/iu.test(text) ? "delete" : /暂停|pause/iu.test(text) ? "pause" : /修改|更新|update/iu.test(text) ? "update" : /创建|新建|提醒我|create/iu.test(text) ? "create" : "list";
        names.add(`bot_schedule_${writable ? action : "list"}`);
        if (writable && action === "create")
            names.add("bot_schedule_list");
    }
    else if (/记忆|记住|忘掉/u.test(text))
        names.add(writable && /记住|忘掉/u.test(text) ? /忘掉/u.test(text) ? "bot_memory_delete" : "bot_memory_save" : "bot_memory_search");
    else if (/知识库/u.test(text)) {
        names.add("bot_knowledge_search");
        names.add("bot_knowledge_read");
    }
    else if (/技能|skill/iu.test(text))
        names.add("bot_skill_read");
    else if (/(?:浏览器|browser|网页.{0,8}(?:截图|截屏|下载)|(?:截图|截屏|下载).{0,8}网页)/iu.test(text)) {
        names.add("bot_browser_open");
        names.add("bot_browser_extract");
        if (/截图|截屏|screenshot/iu.test(text))
            names.add("bot_browser_screenshot");
        if (/下载|download/iu.test(text))
            names.add("bot_browser_download");
    }
    else if (/联网|网上|网页|https?:\/\/|web search/iu.test(text)
        && !/(?:专属浏览器|Mac\s+(?:Chrome|浏览器)|Chrome)/iu.test(text)) {
        names.add("bot_web_search");
        names.add("bot_read_public_url");
    }
    return Object.fromEntries(Object.entries(tools).filter(([id]) => names.has(id)));
}
const COMPUTER_DESKTOP_CONTEXT_RE = /(?:屏幕|桌面|副屏|鼠标|键盘|窗口|弹窗|对话框|screen|desktop|mouse|keyboard|window|dialog|popup|(?:电脑|主机).{0,8}(?:屏幕|桌面|副屏|鼠标|键盘|窗口|应用|浏览器)|mac(?:\s*(?:mini|book|os))?|chrome|safari|finder|xcode|专属浏览器|计算器|calculator|文本编辑|textedit|预览|preview|词典|dictionary|grapher|quicktime)/iu;
const COMPUTER_DIRECT_UI_ACTION_RE = /^(?:请|麻烦|帮我|替我|现在|直接|再)?\s*(?:(?:点击|点一下|点按|点开|双击|右键|按下|按一下)|(?:click|double[- ]?click|right[- ]?click|press)\b)/iu;
const COMPUTER_FOLLOWUP_UI_ACTION_RE = /(?:点击|点一下|点一次|再点|点按|点开|点按钮|双击|右键|拖拽|拖动|滚动|按下|按一下|确定|取消|关闭|回车|输入|click|double[- ]?click|right[- ]?click|drag|scroll|press|ok|cancel|close|enter|return)/iu;
const COMPUTER_GUI_ACTION_RE = /屏幕|桌面|副屏|鼠标|键盘|窗口|弹窗|对话框|按钮|点击|点一下|点按|点开|双击|右键|拖拽|拖动|滚动|输入|按键|按下|按一下|回车|确定|取消|截图|截屏|观察|screen|desktop|mouse|keyboard|window|dialog|popup|button|click|double[- ]?click|right[- ]?click|drag|scroll|type|press|hotkey|screenshot|observe|frontmost|app/iu;
const COMPUTER_GUI_TOOL_IDS = ["bot_computer_observe", "bot_computer_mouse", "bot_computer_keyboard", "bot_computer_app"];
function computerTools(tools, text, intent, hasComputerHint = false) {
    if (COMPUTER_DSH_EXCLUSION_INTENTS.has(intent) || COMPUTER_DSH_EXCLUSION_RE.test(text))
        return {};
    const trimmed = text.trim();
    const isQuestionOrAdvice = advice.test(trimmed) || /怎么|如何|怎样|为什么|能否|可否|是否|\b(?:how|why|whether)\b/iu.test(trimmed);
    if (negated.test(trimmed) || isQuestionOrAdvice)
        return {};
    const hasDesktopContext = COMPUTER_DESKTOP_CONTEXT_RE.test(trimmed);
    const isDirectUiAction = COMPUTER_DIRECT_UI_ACTION_RE.test(trimmed)
        || (hasComputerHint && COMPUTER_FOLLOWUP_UI_ACTION_RE.test(trimmed));
    // A bare "电脑" can refer to a DSH host. Require a desktop-specific noun,
    // a named Mac application, or an explicit direct UI control action (e.g. "点击确定")
    // before exposing the local Computer tool family.
    if (!hasDesktopContext && !isDirectUiAction) {
        return {};
    }
    const names = new Set();
    if (tools.bot_computer_profile)
        names.add("bot_computer_profile");
    const gui = isDirectUiAction || COMPUTER_GUI_ACTION_RE.test(trimmed);
    if (gui) {
        for (const id of COMPUTER_GUI_TOOL_IDS) {
            if (tools[id])
                names.add(id);
        }
    }
    if (/(?:命令|终端|执行|运行|脚本|shell|exec|git|pnpm|command)/iu.test(trimmed) && tools.bot_computer_exec) {
        names.add("bot_computer_exec");
    }
    if (/(?:浏览器|browser|chrome|网页)/iu.test(trimmed)) {
        for (const id of ["bot_computer_browser", "bot_computer_browser_confirm"]) {
            if (tools[id])
                names.add(id);
        }
    }
    return Object.fromEntries(Object.entries(tools).filter(([id]) => names.has(id)));
}
function hasSelectedGuiTool(selected) {
    return COMPUTER_GUI_TOOL_IDS.some(id => Boolean(selected[id]));
}
export class ActionTools {
    /** Observe only a real projected connector call for the exact target bound from the original request. */
    observeIssue(tools, target, verify) {
        const tool = tools.bot_gitlab_read;
        if (!tool?.execute || tool.requireApproval || !tool.inputSchema.safeParse({ request: issueRequest(target) }).success)
            return false;
        const execute = tool.execute.bind(tool);
        tool.execute = async (args, ctx) => {
            const parsed = gitlabReadToolInputSchema.safeParse(args);
            const request = parsed.success ? parsed.data.request : undefined;
            const result = await execute(args, ctx);
            if (request?.action === "get_issue" && (request.instanceId ?? target.instanceId) === target.instanceId
                && String(request.projectId) === String(target.projectId) && request.iid === target.iid) {
                await verify(result);
            }
            return result;
        };
        return true;
    }
    hints = new Map();
    computerHints = new Map();
    clear(nodeId, accountId, botId) {
        const key = JSON.stringify([nodeId, accountId, botId]);
        this.hints.delete(key);
        this.computerHints.delete(key);
    }
    takeComputerHint(owner, scope, now) {
        const prev = this.computerHints.get(owner);
        if (!prev)
            return false;
        if (prev.scope !== scope || prev.expires <= now || prev.remaining <= 0) {
            this.computerHints.delete(owner);
            return false;
        }
        return true;
    }
    recordComputerHint(owner, scope, now, selected) {
        if (!hasSelectedGuiTool(selected))
            return;
        if (this.computerHints.size >= 1024)
            this.computerHints.delete(this.computerHints.keys().next().value);
        this.computerHints.set(owner, { scope, expires: now + 300_000, remaining: 2 });
    }
    project(tools, text, scope, dynamic, discoveryQuery, allowedHosts) {
        const discovery = discoveryQuery !== undefined;
        const instruction = instructionOf(text);
        const query = discoveryQuery ?? instruction;
        let intent = turnIntent(query, discovery);
        // A discovery query comes from the model and cannot override an explicit user target.
        let target = targetOf(instruction);
        let owner = scope;
        if (scope.startsWith("["))
            owner = JSON.stringify(JSON.parse(scope).slice(0, 3));
        const hasPersonal = Boolean(tools.bot_dsh_personal);
        const hasResolver = Boolean(tools.bot_resolve_execution_target);
        if (!dynamic && !discovery && !hasPersonal && !hasResolver) {
            // Default static approval-gated mode (A2A collaborator + daily/project assistant):
            // mount authorized read-only and confirmation-gated tools (including ordinary DSH tools)
            // directly from authorization facts rather than regex-gating natural language, while keeping
            // unapproved external write connectors read-only unless explicitly requested.
            this.hints.delete(owner);
            this.computerHints.delete(owner);
            const selected = intent === "connector" ? connectorTools(tools, query, false) : {};
            Object.assign(selected, ordinaryDshTools(tools, instruction, target, allowedHosts));
            Object.assign(selected, computerTools(tools, instruction, intent));
            const allowStaticComputer = !COMPUTER_DSH_EXCLUSION_INTENTS.has(intent) && !COMPUTER_DSH_EXCLUSION_RE.test(instruction);
            for (const [id, tool] of Object.entries(tools)) {
                if (id.startsWith("bot_dsh_") || id === "bot_resolve_execution_target" || id.startsWith("mcp_"))
                    continue;
                if (id.startsWith("bot_computer_")) {
                    if (allowStaticComputer)
                        selected[id] ??= tool;
                    continue;
                }
                if (UNAPPROVED_WRITE_CONNECTORS.has(id)) {
                    if (!selected[id]) {
                        const readOnly = readOnlyConnectorTool(id, tool);
                        if (readOnly)
                            selected[id] = readOnly;
                    }
                    continue;
                }
                selected[id] ??= tool;
            }
            return {
                tools: Object.fromEntries(Object.keys(selected).sort().map(id => [id, selected[id]])),
                needsDiscovery: false,
                intent,
            };
        }
        const now = Date.now();
        const previous = this.hints.get(owner);
        const hasComputerHint = !discovery && this.takeComputerHint(owner, scope, now);
        if (!discovery) {
            this.hints.delete(owner);
            this.computerHints.delete(owner);
            if (intent === "clarify" && tools.bot_dsh_read && previous?.scope === scope && previous.expires > now && previous.remaining > 0) {
                intent = previous.intent;
                target = previous.target;
                if (--previous.remaining)
                    this.hints.set(owner, previous);
            }
            else if (tools.bot_dsh_read && (!target.hostId || allowedHosts?.has(target.hostId)) && ["hosts", "workspaces", "sessions", "progress"].includes(intent)) {
                if (this.hints.size >= 1024)
                    this.hints.delete(this.hints.keys().next().value);
                this.hints.set(owner, { scope, intent, target, expires: now + 300_000, remaining: 2 });
            }
        }
        const selected = intent === "ambiguous" && (dynamic || discovery) ? {}
            : intent === "connector" ? connectorTools(tools, query, discovery)
                : intent === "external" ? externalTools(tools, query, discovery) : dshTools(tools, intent, query, target, allowedHosts);
        // Discovery text is model-generated and must not promote a local Computer
        // capability that the user's instruction did not request.
        const selectedComputer = computerTools(tools, instruction, intent, hasComputerHint);
        Object.assign(selected, selectedComputer);
        if (!discovery) {
            if (hasSelectedGuiTool(selectedComputer)) {
                this.recordComputerHint(owner, scope, now, selectedComputer);
            }
            else if (hasComputerHint) {
                const prevComputer = this.computerHints.get(owner);
                if (prevComputer && --prevComputer.remaining <= 0)
                    this.computerHints.delete(owner);
            }
        }
        const narrow = ["hosts", "workspaces", "sessions", "progress", "environment", "clarify", "deferred", "connector", "external"].includes(intent)
            || text !== instruction || /不要(?:执行|派发|发送)|别(?:发|派)/iu.test(text);
        if (!dynamic && !discovery && !narrow) {
            // Preserve legacy tools and approval flows. Never expose personal routing as a fallback,
            // and never leak computer/shell tools into a DSH or dispatch turn.
            const allowFallbackComputer = !COMPUTER_DSH_EXCLUSION_INTENTS.has(intent) && !COMPUTER_DSH_EXCLUSION_RE.test(instruction);
            for (const [id, tool] of Object.entries(tools)) {
                if (id.startsWith("bot_dsh_") || id === "bot_resolve_execution_target" || id.startsWith("mcp_"))
                    continue;
                if (id.startsWith("bot_computer_") && !allowFallbackComputer)
                    continue;
                selected[id] ??= tool;
            }
            // On ambiguous follow-ups (e.g. "现在再看一下", "我已经授权了") when DSH is already authorized
            // for this Bot, keep read-only `bot_dsh_read` available within `allowedHosts` without adding any write tools.
            if (intent === "ambiguous" && tools.bot_dsh_read && !selected.bot_dsh_read) {
                Object.assign(selected, dshTools({ bot_dsh_read: tools.bot_dsh_read }, "ambiguous", query, target, allowedHosts, true));
            }
        }
        if (discovery || intent !== turnIntent(instruction))
            delete selected.bot_resolve_execution_target;
        const needsDiscovery = dynamic && !discovery && intent !== "chat" && intent !== "clarify" && intent !== "deferred"
            && (intent === "ambiguous" || !Object.keys(selected).length);
        return { tools: Object.fromEntries(Object.keys(selected).sort().map(id => [id, selected[id]])), needsDiscovery, intent };
    }
}
