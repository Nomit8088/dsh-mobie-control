import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import { MCPClient } from "@mastra/mcp";
import { z } from "zod";
import { BOT_CAP_MCP_TOOL_DIRECTORY, BOT_DEFAULT_LIMITS, BOT_MCP_CLIENT_METADATA_PATH, BOT_MCP_MAX_DIRECTORY_NAMES, BOT_MCP_MAX_SERVERS, BOT_MCP_MAX_TOOL_NAMES, BOT_MCP_OAUTH_CALLBACK_PATH, BotError, isBotMcpAuthorizationUrl, isBotMcpToolName, isPlatformBase64url, isPublicPlatformOrigin, } from "@dsh-mobile/protocol";
import { newConnectorGeneration } from "./connector-access-store.js";
import { resolveAndValidateEgressTarget } from "./capabilities/egress-proxy.js";
import { digestApproval } from "./pending-action.js";
const ATTEMPT_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 30_000;
const MAX_ATTEMPTS = 256;
const MCP_TOOL_TIMEOUT_MS = 30_000;
const MCP_MAX_RESULT_BYTES = 32 * 1024;
const OAUTH_HTTP_TIMEOUT_MS = 12_000;
const MAX_OAUTH_JSON_BYTES = 64 * 1024;
// Only reviewed flat parameters can cross the model boundary. Fail closed on
// schema drift, including a new optional selector or a server-provided default.
function reviewedSchema(schema, fields) {
    const standard = schema?.["~standard"];
    const json = standard?.jsonSchema?.input?.({ target: "draft-07" });
    if (json?.type !== "object" || !Array.isArray(fields) || new Set(fields).size !== fields.length
        || Object.keys(json.properties ?? {}).length !== fields.length
        || Object.keys(json).some(k => !["$schema", "title", "description", "type", "properties", "required", "additionalProperties"].includes(k)))
        return;
    for (const key of fields) {
        const property = json.properties?.[key];
        if (!/^[a-z][\w-]*$/iu.test(key) || /^(?:action|operation|method|mode|command|constructor|prototype)$/iu.test(key)
            || property?.type !== "string" || "default" in property)
            return;
    }
    return z.strictObject(Object.fromEntries(fields.map(key => [key, z.string()])));
}
const digest = (value) => createHash("sha256").update(value).digest("base64url");
function sanitizeError(value, fallback) {
    const raw = value instanceof Error ? value.message : typeof value === "string" ? value : fallback;
    const cleaned = raw.replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ").trim().slice(0, 260);
    return cleaned || fallback;
}
function slugify(value) {
    const slug = value.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 24);
    return slug || "server";
}
function boundJsonOutput(value, maxBytes) {
    const serialized = JSON.stringify(value ?? null);
    if (Buffer.byteLength(serialized, "utf8") <= maxBytes)
        return value;
    const preview = Buffer.from(serialized, "utf8").subarray(0, Math.max(64, maxBytes - 128)).toString("utf8").replace(/\uFFFD$/u, "");
    return { truncated: true, maxBytes, preview };
}
function asObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
async function readBoundedJson(response, maxBytes) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes)
        throw new Error("OAuth metadata response too large");
    const parsed = asObject(JSON.parse(text));
    if (!parsed)
        throw new Error("Invalid JSON object response");
    return parsed;
}
export class BotMcpConnections {
    options;
    store;
    platformId;
    platformOrigin;
    assertAccess;
    now;
    #key;
    #publicOrigin;
    #maxServers;
    #fetch;
    #attempts = new Map();
    #refreshes = new Map();
    #probes = 0;
    get hasActiveWork() { return this.#refreshes.size > 0 || this.#probes > 0; }
    #shutdown = new AbortController();
    #access = null;
    constructor(options, store, platformId, platformOrigin, assertAccess, now, access) {
        this.options = options;
        this.store = store;
        this.platformId = platformId;
        this.platformOrigin = platformOrigin;
        this.assertAccess = assertAccess;
        this.now = now;
        if (options.encryptionKey.byteLength !== 32) {
            throw new Error("MCP connections require a 32-byte encryption key");
        }
        if (options.publicOrigin !== undefined && !isPublicPlatformOrigin(options.publicOrigin)) {
            throw new Error("MCP OAuth publicOrigin must be a canonical public HTTPS origin");
        }
        this.#key = Buffer.from(options.encryptionKey);
        this.#publicOrigin = options.publicOrigin;
        this.#maxServers = Math.min(Math.max(1, options.maxServers ?? BOT_MCP_MAX_SERVERS), BOT_MCP_MAX_SERVERS);
        this.#fetch = options.fetch ?? fetch;
        if (access)
            this.bindAccess(access);
    }
    bindAccess(access) {
        this.#access = access;
        access.registerAdapter(this.createAccessAdapter());
    }
    accountKeyForActor(actor) {
        return JSON.stringify([this.platformId, this.platformOrigin, actor.nodeId, actor.accountId]);
    }
    ruleVersionFor(server) {
        const reads = (this.options.readOnlyTools ?? []).filter(r => r.serverId === server.serverId && r.url === server.url);
        const writes = (this.options.writeTools ?? []).filter(r => r.serverId === server.serverId && r.url === server.url);
        return createHash("sha256").update(JSON.stringify({ url: server.url, authMode: server.authMode, reads, writes })).digest("hex").slice(0, 16);
    }
    createAccessAdapter() {
        return {
            app: "mcp",
            listTargets: (actor) => {
                const loaded = this.loadServers(this.accountKeyForActor(actor));
                return loaded.servers.map(s => ({ app: "mcp", instance: s.serverId }));
            },
            getSlotStatus: (actor, target) => {
                if (target.app !== "mcp")
                    return null;
                const loaded = this.loadServers(this.accountKeyForActor(actor));
                const server = loaded.servers.find(s => s.serverId === target.instance);
                if (!server)
                    return null;
                const currentEpoch = server.accountEpoch === actor.authEpoch.account && server.nodeEpoch === actor.authEpoch.node;
                const connection = !currentEpoch || server.state === "reauthorize"
                    ? "reauthorize"
                    : server.state === "ready" ? "connected" : "disconnected";
                const granted = new Set();
                if (connection === "connected") {
                    granted.add("read");
                    const hasWrite = (this.options.writeTools ?? []).some(r => r.serverId === server.serverId && r.url === server.url);
                    if (hasWrite)
                        granted.add("write");
                }
                return {
                    target,
                    configured: true,
                    connection,
                    instanceLabel: server.name,
                    upstream: {
                        state: connection === "connected" ? "verified" : "unknown",
                        labels: connection === "connected" ? [`MCP ${server.authMode}`] : [],
                    },
                    grantedActionsByService: new Map([["mcp", granted]]),
                    ruleVersion: this.ruleVersionFor(server),
                };
            },
            checkAuthRequirement: (actor, target, policy, activePolicies) => {
                if (policy.actions.length === 0)
                    return { requiresAuth: false, upstreamAdded: [] };
                const loaded = this.loadServers(this.accountKeyForActor(actor));
                const server = loaded.servers.find(s => s.serverId === target.instance);
                if (!server)
                    throw new BotError("mcp/connection-conflict", "MCP server not found");
                const currentEpoch = server.accountEpoch === actor.authEpoch.account && server.nodeEpoch === actor.authEpoch.node;
                if (server.authMode === "oauth" && (!currentEpoch || server.state !== "ready")) {
                    return { requiresAuth: true, upstreamAdded: [server.oauth?.scope?.trim() || "MCP OAuth 授权"] };
                }
                if (server.authMode !== "oauth" && (!activePolicies.has("mcp") || server.state !== "ready")) {
                    if (!currentEpoch)
                        throw new BotError("auth/expired");
                    const { serverId, revision } = server;
                    return {
                        requiresAuth: false, upstreamAdded: [],
                        verifyOnApply: async (session, assertCurrent) => {
                            const key = this.accountKey(session);
                            if (this.loadServers(key).servers.find(s => s.serverId === serverId)?.revision !== revision) {
                                throw new BotError("mcp/connection-conflict");
                            }
                            const tested = await this.probeAndPersistTools(session, key, serverId, assertCurrent);
                            if (tested.state !== "ready")
                                throw new BotError("capability/unavailable");
                        },
                    };
                }
                return { requiresAuth: false, upstreamAdded: [] };
            },
            disconnectSlot: (session, target) => {
                this.deleteServerInternal(session, this.accountKey(session), target.instance);
            },
            cancelAuthAttempt: (attemptId) => {
                const attempt = this.#attempts.get(attemptId);
                if (attempt && attempt.status === "pending")
                    this.endAttempt(attempt, "cancelled");
            },
        };
    }
    close() {
        this.#shutdown.abort();
        for (const attempt of this.#attempts.values())
            attempt.controller.abort();
        this.#attempts.clear();
    }
    advertised() {
        return {
            enabled: true,
            oauthEnabled: Boolean(this.#publicOrigin),
            maxServers: this.#maxServers,
        };
    }
    clientMetadataDocument() {
        if (!this.#publicOrigin)
            return null;
        return {
            client_id: `${this.#publicOrigin}${BOT_MCP_CLIENT_METADATA_PATH}`,
            client_name: "Cetus Bot",
            redirect_uris: [`${this.#publicOrigin}${BOT_MCP_OAUTH_CALLBACK_PATH}`],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        };
    }
    async request(session, request) {
        this.assertAccess(session);
        const key = this.accountKey(session);
        switch (request.action) {
            case "list": {
                const stored = this.loadServers(key).servers;
                const servers = stored.map(item => this.toView(item, session, stored.length));
                return { action: "list", servers };
            }
            case "create":
                return this.createServer(session, key, request);
            case "update":
                return this.updateServer(session, key, request);
            case "oauth_start":
                return this.startOAuth(session, key, request.serverId, request.revision, request.changeOperationId);
            case "oauth_status":
            case "oauth_cancel": {
                const attempt = this.#attempts.get(request.attemptId);
                if (!attempt || attempt.owner !== this.owner(session) || attempt.expiresAt <= this.now()) {
                    return { action: request.action, state: "expired" };
                }
                if (request.action === "oauth_cancel" && attempt.status === "pending") {
                    this.endAttempt(attempt, "cancelled");
                    this.#access?.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "cancelled");
                }
                return { action: request.action, state: attempt.status };
            }
            case "test":
                return { action: "test", server: await this.testServer(session, key, request.serverId) };
        }
    }
    async oauthCallback(params) {
        const [state, duplicateState] = params.getAll("state");
        if (duplicateState !== undefined || !isPlatformBase64url(state, 32))
            return false;
        const stateDigest = digest(state);
        const attempt = [...this.#attempts.values()].find(entry => entry.stateDigest === stateDigest);
        if (!attempt?.verifier || attempt.status !== "pending")
            return false;
        const codes = params.getAll("code");
        const errors = params.getAll("error");
        if (errors.length === 1 && codes.length === 0) {
            const nextState = errors[0] === "access_denied" ? "cancelled" : "failed";
            this.endAttempt(attempt, nextState);
            this.#access?.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, nextState);
            return false;
        }
        if (errors.length || codes.length !== 1 || !codes[0])
            return false;
        const verifier = attempt.verifier;
        attempt.verifier = null;
        try {
            this.checkAttempt(attempt);
            const tokenParams = new URLSearchParams({
                grant_type: "authorization_code",
                code: codes[0],
                redirect_uri: this.callbackUrl(),
                client_id: attempt.clientId,
                code_verifier: verifier,
                resource: attempt.resource,
            });
            if (attempt.clientSecret)
                tokenParams.set("client_secret", attempt.clientSecret);
            const response = await this.safeFetch(attempt.tokenEndpoint, {
                method: "POST",
                headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
                body: tokenParams,
                signal: AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS)]),
            });
            if (!response.ok)
                throw new Error(`OAuth token exchange returned HTTP ${response.status}`);
            const payload = await readBoundedJson(response, MAX_OAUTH_JSON_BYTES);
            const accessToken = typeof payload.access_token === "string" && payload.access_token.length > 0 ? payload.access_token : null;
            if (!accessToken)
                throw new Error("OAuth token response missing access_token");
            const refreshToken = typeof payload.refresh_token === "string" && payload.refresh_token.length > 0 ? payload.refresh_token : undefined;
            const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0
                ? payload.expires_in : 3600;
            this.checkAttempt(attempt);
            const loaded = this.loadServers(attempt.accountKey);
            const existing = loaded.servers.find(item => item.serverId === attempt.serverId);
            if (!existing || existing.revision !== attempt.expectedServerRevision) {
                throw new BotError("mcp/connection-conflict");
            }
            const updated = {
                ...existing,
                revision: existing.revision + 1,
                accountEpoch: attempt.session.authEpoch.account,
                nodeEpoch: attempt.session.authEpoch.node,
                state: "ready",
                lastError: undefined,
                oauth: {
                    ...existing.oauth,
                    tokenEndpoint: attempt.tokenEndpoint,
                    accessToken,
                    refreshToken: refreshToken ?? existing.oauth?.refreshToken,
                    accessExpiresAt: this.now() + expiresIn * 1000,
                },
            };
            this.saveServers(attempt.accountKey, loaded.row, loaded.servers.map(item => item.serverId === updated.serverId ? updated : item));
            const target = { app: "mcp", instance: updated.serverId };
            const granted = new Set(["read"]);
            if ((this.options.writeTools ?? []).some(r => r.serverId === updated.serverId && r.url === updated.url))
                granted.add("write");
            this.#access?.completeAuthOperation({
                ownerKey: attempt.ownerKey,
                accountId: attempt.session.accountId,
                nodeId: attempt.session.nodeId,
                operationId: attempt.changeOperationId,
                target,
                grantedActionsByService: new Map([["mcp", granted]]),
                newGeneration: newConnectorGeneration(),
            });
            this.endAttempt(attempt, "connected");
            // Best-effort tool discovery so the App immediately sees discovered tools after OAuth.
            this.#probes++;
            void this.probeAndPersistTools(attempt.session, attempt.accountKey, updated.serverId)
                .catch(() => { }).finally(() => { this.#probes--; });
            return true;
        }
        catch (error) {
            if (attempt.status === "pending")
                this.endAttempt(attempt, "failed");
            this.#access?.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "failed", error instanceof BotError ? error.code : undefined);
            return false;
        }
    }
    /** Local index only. No credentials, URLs or remote discovery. */
    listServersForTurn(session, scene = "private") {
        this.assertAccess(session);
        return this.loadServers(this.accountKey(session)).servers.flatMap(server => {
            const access = this.serverAccess(server, session, scene);
            if (!access)
                return [];
            const { effectiveActions, snapshot } = access;
            return [{
                    serverId: server.serverId, revision: server.revision, name: server.name,
                    authorizationVersion: digest(JSON.stringify(snapshot)),
                    readable: effectiveActions.includes("read") && this.options.readOnlyTools?.some(rule => rule.serverId === server.serverId && rule.url === server.url) === true,
                    writeCommands: effectiveActions.includes("write")
                        ? this.options.writeTools?.filter(rule => rule.serverId === server.serverId && rule.url === server.url).map(rule => rule.command) ?? [] : [],
                    // Skill dependency IDs are lowercase, unlike opaque MCP server IDs.
                    requirement: `mcp:${server.serverId.toLowerCase()}`,
                }];
        });
    }
    isSkillDependencyAvailable(session, id, scene = "private") {
        try {
            const servers = this.listServersForTurn(session, scene);
            return id === "mcp" ? servers.length > 0 : servers.filter(s => s.requirement === id).length === 1;
        }
        catch {
            return false;
        }
    }
    async loadToolsForTurn(session, ledger, signal, serverIds, scene = "private") {
        this.assertAccess(session);
        const key = this.accountKey(session);
        const servers = this.loadServers(key).servers;
        const activeServers = servers.filter(server => !serverIds || serverIds.includes(server.serverId));
        const clients = [];
        const tools = {};
        const toolServerIds = {};
        const actions = {};
        const discovered = new Map();
        await Promise.all(activeServers.map(async (server, index) => {
            try {
                const revision = server.revision;
                const access = this.serverAccess(server, session, scene);
                if (!access)
                    return;
                const initialDepVer = JSON.stringify(access.snapshot);
                const assertCurrent = () => {
                    if (signal.aborted)
                        throw new BotError("turn/cancelled");
                    this.assertAccess(session);
                    const current = this.loadServers(key).servers.find(s => s.serverId === server.serverId);
                    if (!current || current.revision !== revision || JSON.stringify(this.serverAccess(current, session, scene)?.snapshot) !== initialDepVer) {
                        throw new BotError("permission/denied");
                    }
                };
                signal.throwIfAborted();
                const headers = await this.resolveAuthHeaders(session, key, server, signal);
                if (!headers)
                    return;
                assertCurrent();
                const customFetch = this.makeServerFetch(headers, assertCurrent);
                const client = new MCPClient({
                    id: `bot-user-mcp-${session.botId}-${index}-${randomUUID()}`,
                    servers: {
                        remote: {
                            url: new URL(server.url),
                            timeout: MCP_TOOL_TIMEOUT_MS,
                            fetch: customFetch,
                        },
                    },
                    timeout: MCP_TOOL_TIMEOUT_MS,
                    registerProcessHooks: false,
                });
                clients.push(client);
                const rawTools = await client.listTools();
                assertCurrent();
                // Keep the namespace stable across selection order and concurrent discovery.
                const slug = slugify(server.name);
                const duplicate = servers.some(s => s.serverId !== server.serverId && slugify(s.name) === slug);
                const prefix = duplicate ? `mcp_${slug}--${createHash("sha256").update(server.serverId).digest("hex").slice(0, 12)}` : `mcp_${slug}`;
                for (const [toolKey, rawTool] of Object.entries(rawTools)) {
                    const origExecute = rawTool.execute;
                    if (!origExecute)
                        continue;
                    const shortName = toolKey.replace(/^remote_/u, "");
                    const safeShort = shortName.replace(/[^A-Za-z0-9_-]+/gu, "_") || "tool";
                    const fullName = `${prefix}_${safeShort}`;
                    const registeredName = fullName.length <= 64 && safeShort === shortName
                        ? fullName : `${fullName.slice(0, 51)}_${digest(toolKey).slice(0, 12)}`;
                    if (Object.hasOwn(tools, registeredName))
                        continue;
                    const matches = (rule) => rule.serverId === server.serverId && rule.url === server.url && rule.name === shortName;
                    const reads = this.options.readOnlyTools?.filter(matches) ?? [];
                    const writes = this.options.writeTools?.filter(matches) ?? [];
                    const rule = reads[0] ?? writes[0];
                    const hints = rawTool.mcp?.annotations;
                    const reviewed = rule && reads.length + writes.length === 1 && !(reads.length && (hints?.readOnlyHint === false || hints?.destructiveHint))
                        ? reviewedSchema(rawTool.inputSchema, rule.arguments) : undefined;
                    const isReviewedWrite = Boolean(writes[0]);
                    if (!reviewed || !access.effectiveActions.includes(isReviewedWrite ? "write" : "read"))
                        continue;
                    actions[registeredName] = writes[0] ? { serverId: server.serverId, kind: "write", command: writes[0].command }
                        : { serverId: server.serverId, kind: "read" };
                    const ruleVersion = this.ruleVersionFor(server);
                    const mcpTarget = { app: "mcp", instance: server.serverId };
                    const preparedWrites = new Map();
                    const prepareMcpApproval = isReviewedWrite
                        ? async (rawArgs, toolCallId) => {
                            assertCurrent();
                            const parsed = reviewed.safeParse(rawArgs);
                            if (!parsed.success)
                                throw new BotError("protocol/args-invalid", "远程 MCP 写入参数不符合已审核参数规则");
                            if (!this.#access)
                                throw new BotError("capability/unavailable", "MCP 权限服务未就绪");
                            const resolved = this.#access.resolve({
                                actor: session,
                                target: mcpTarget,
                                service: "mcp",
                                action: "write",
                                scene,
                            });
                            if (!resolved.allowed)
                                throw new BotError("permission/denied", `远程 MCP 写入未授权 (${resolved.reason})`);
                            const argsDigest = digestApproval(parsed.data);
                            if (toolCallId)
                                preparedWrites.set(toolCallId, { argsDigest, snapshot: resolved.snapshot });
                            preparedWrites.set(`digest:${argsDigest}`, { argsDigest, snapshot: resolved.snapshot });
                            return {
                                title: `确认调用远程 MCP 写入 · ${server.name}`,
                                summary: `向远程 MCP「${server.name}」执行 ${shortName}`,
                                target: `${server.name} (${server.url}) · 工具 ${shortName}`,
                                impact: `将向外部远程 MCP 服务发送单次写入调用（规则版本 ${ruleVersion}）。`,
                                risk: "远程 MCP 写入可能产生不可撤销的外部变更；如未收到明确回执将标记为待核实，不会自动重发。",
                                preview: {
                                    服务名称: server.name,
                                    服务ID: server.serverId,
                                    服务地址: server.url,
                                    工具名称: shortName,
                                    规则版本: ruleVersion,
                                    参数: parsed.data,
                                },
                                binding: { serverId: server.serverId, url: server.url, tool: shortName, ruleVersion },
                                connectorBinding: {
                                    kind: "mcp",
                                    app: "mcp",
                                    instance: server.serverId,
                                    service: "mcp",
                                    action: "write",
                                    snapshot: resolved.snapshot,
                                    reconcile: { serverId: server.serverId, url: server.url, toolName: shortName, ruleVersion },
                                },
                            };
                        }
                        : undefined;
                    const baseTool = createTool({
                        id: registeredName,
                        description: `MCP ${writes.length ? "write" : "read"}: ${shortName}`,
                        inputSchema: reviewed,
                        requireApproval: isReviewedWrite,
                        execute: async (inputData, ctx) => {
                            assertCurrent();
                            if (!reviewed.safeParse(inputData).success)
                                throw new BotError("permission/denied");
                            if (isReviewedWrite) {
                                const argsDigest = digestApproval(inputData);
                                const callId = ctx?.agent?.toolCallId;
                                const prep = (callId ? preparedWrites.get(callId) : undefined) ?? preparedWrites.get(`digest:${argsDigest}`);
                                if (!prep || prep.argsDigest !== argsDigest) {
                                    throw new BotError("confirm/mismatch", "远程 MCP 写入参数与已批准预览不一致");
                                }
                                if (callId)
                                    preparedWrites.delete(callId);
                                preparedWrites.delete(`digest:${argsDigest}`);
                                const latestServer = this.loadServers(key).servers.find(s => s.serverId === server.serverId);
                                if (!latestServer || this.ruleVersionFor(latestServer) !== ruleVersion) {
                                    throw new BotError("connector/conflict", "远程 MCP 配置或审核规则已变更，本次写入已中止");
                                }
                                if (this.#access && !this.#access.matchesSnapshot(session, prep.snapshot, "write")) {
                                    throw new BotError("capability/unavailable", "远程 MCP 写入授权已失效");
                                }
                                const claimOutbound = ctx?.claimOutbound;
                                if (!claimOutbound)
                                    throw new BotError("permission/denied", "缺少单次出站发送资格");
                                claimOutbound({ serverId: server.serverId, url: server.url, toolName: shortName, ruleVersion });
                            }
                            let outcome = "failed";
                            try {
                                const res = await withTimeout(MCP_TOOL_TIMEOUT_MS, signal, () => origExecute(inputData, ctx));
                                assertCurrent();
                                const isMcpError = Boolean(res && typeof res === "object"
                                    && (res.isError === true
                                        || (res.result && typeof res.result === "object"
                                            && res.result.isError === true)));
                                const bounded = boundJsonOutput(res, MCP_MAX_RESULT_BYTES);
                                if (isMcpError) {
                                    outcome = "failed";
                                    return isReviewedWrite
                                        ? { ok: false, outcome: "failed", reasonCode: "mcp_tool_error", isError: true, result: bounded }
                                        : bounded;
                                }
                                outcome = "allowed";
                                return bounded;
                            }
                            catch (error) {
                                if (error instanceof BotError)
                                    throw error;
                                const errObj = error && typeof error === "object" ? error : null;
                                const mcpId = String(errObj?.id ?? errObj?.code ?? "");
                                if (isReviewedWrite && mcpId === "MCP_CLIENT_TOOL_EXECUTION_FAILED" && !signal.aborted) {
                                    return {
                                        ok: false,
                                        outcome: "failed",
                                        reasonCode: "mcp_tool_error",
                                        isError: true,
                                        error: sanitizeError(error, `MCP tool ${registeredName} failed`),
                                    };
                                }
                                throw new BotError("search/failed", sanitizeError(error, `MCP tool ${registeredName} failed`));
                            }
                            finally {
                                ledger.appendAudit({
                                    at: this.now(),
                                    event: "capability.mcp_user",
                                    nodeId: session.nodeId,
                                    botId: session.botId,
                                    accountId: session.accountId,
                                    subject: registeredName,
                                    outcome,
                                });
                            }
                        },
                    });
                    tools[registeredName] = prepareMcpApproval
                        ? Object.assign(baseTool, { prepareConnectorApproval: prepareMcpApproval })
                        : baseTool;
                    toolServerIds[registeredName] = server.serverId;
                }
                discovered.set(server.serverId, assertCurrent);
            }
            catch {
                // Isolate per-server failures so one offline custom MCP never breaks the rest of the turn.
            }
        }));
        // A fast server may have been revoked while a slower one was still listing tools.
        const current = new Set();
        for (const [serverId, assertCurrent] of discovered) {
            try {
                assertCurrent();
                current.add(serverId);
            }
            catch { /* Drop this server if its credentials or account policy changed. */ }
        }
        for (const [name, id] of Object.entries(toolServerIds)) {
            if (!current.has(id)) {
                delete tools[name];
                delete toolServerIds[name];
                delete actions[name];
            }
        }
        return {
            tools,
            serverIds: [...new Set(Object.values(toolServerIds))].sort(),
            toolServerIds,
            actions,
            disconnect: async () => {
                await Promise.allSettled(clients.map(client => client.disconnect()));
            },
        };
    }
    async createServer(session, key, request) {
        await this.assertSafeMcpUrl(request.url, AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS));
        const loaded = this.loadServers(key);
        if (loaded.servers.length >= this.#maxServers) {
            throw new BotError("mcp/limit-exceeded", `Maximum of ${this.#maxServers} MCP servers reached`);
        }
        const serverId = `mcp_${randomBytes(16).toString("base64url")}`;
        const server = {
            serverId,
            name: request.name,
            url: request.url,
            authMode: request.authMode,
            revision: 1,
            accountEpoch: session.authEpoch.account,
            nodeEpoch: session.authEpoch.node,
            state: "needs_auth",
            ...(request.authMode === "bearer" && request.bearerToken ? { bearerToken: request.bearerToken } : {}),
            ...(request.authMode === "headers" && request.headers ? { headers: [...request.headers] } : {}),
            ...(request.authMode === "oauth" ? {
                oauth: {
                    ...(request.oauthClientId ? { clientId: request.oauthClientId } : {}),
                    ...(request.oauthClientSecret ? { clientSecret: request.oauthClientSecret } : {}),
                    ...(request.oauthScope ? { scope: request.oauthScope } : {}),
                },
            } : {}),
            toolCount: null,
        };
        this.saveServers(key, loaded.row, [...loaded.servers, server]);
        return { action: "create", server: this.toView(server, session) };
    }
    async updateServer(session, key, request) {
        if (request.url !== undefined) {
            await this.assertSafeMcpUrl(request.url, AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS));
        }
        const loaded = this.loadServers(key);
        const existing = loaded.servers.find(item => item.serverId === request.serverId);
        if (!existing || existing.revision !== request.revision) {
            throw new BotError("mcp/connection-conflict");
        }
        const nextAuthMode = request.authMode ?? existing.authMode;
        const urlChanged = request.url !== undefined && request.url !== existing.url;
        const modeChanged = nextAuthMode !== existing.authMode;
        const oauthConfigChanged = request.oauthClientId !== undefined || request.oauthClientSecret !== undefined || request.oauthScope !== undefined;
        const credChanged = urlChanged || modeChanged || oauthConfigChanged || request.bearerToken !== undefined || request.headers !== undefined;
        if (credChanged && this.#access) {
            // Atomically invalidate existing authorization and rotate generation before any new probe/use.
            this.#access.handleConfigMutation(session, { app: "mcp", instance: existing.serverId });
        }
        if (urlChanged || modeChanged || oauthConfigChanged) {
            // Cancel any in-flight OAuth attempts targeting the previous URL/identity.
            for (const attempt of this.#attempts.values()) {
                if (attempt.accountKey === key && attempt.serverId === existing.serverId && attempt.status === "pending") {
                    this.endAttempt(attempt, "cancelled");
                    this.#access?.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "cancelled");
                }
            }
        }
        const targetOrModeChanged = urlChanged || modeChanged;
        const resetOAuthTokens = nextAuthMode !== "oauth" || targetOrModeChanged || oauthConfigChanged;
        // Security invariant (P0 #4): NEVER carry over old Bearer token, custom headers, or OAuth client
        // credentials/tokens across a URL or authMode change!
        const nextBearerToken = nextAuthMode === "bearer"
            ? (targetOrModeChanged ? request.bearerToken : (request.bearerToken ?? existing.bearerToken))
            : undefined;
        const nextHeaders = nextAuthMode === "headers"
            ? (request.headers ? [...request.headers] : (targetOrModeChanged ? undefined : existing.headers))
            : undefined;
        const nextOAuth = nextAuthMode === "oauth"
            ? {
                ...(resetOAuthTokens ? {} : existing.oauth),
                ...(targetOrModeChanged
                    ? {
                        ...(request.oauthClientId !== undefined ? { clientId: request.oauthClientId } : {}),
                        ...(request.oauthClientSecret !== undefined ? { clientSecret: request.oauthClientSecret } : {}),
                        ...(request.oauthScope !== undefined ? { scope: request.oauthScope } : {}),
                    }
                    : {
                        clientId: request.oauthClientId ?? existing.oauth?.clientId,
                        clientSecret: request.oauthClientSecret ?? existing.oauth?.clientSecret,
                        scope: request.oauthScope ?? existing.oauth?.scope,
                    }),
            }
            : undefined;
        const nextState = credChanged ? "needs_auth" : existing.state;
        const updated = {
            ...existing,
            name: request.name ?? existing.name,
            url: request.url ?? existing.url,
            authMode: nextAuthMode,
            revision: existing.revision + 1,
            accountEpoch: session.authEpoch.account,
            nodeEpoch: session.authEpoch.node,
            state: nextState,
            bearerToken: nextBearerToken,
            headers: nextHeaders,
            oauth: nextOAuth,
            lastError: undefined,
            toolCount: credChanged ? null : existing.toolCount,
            toolNames: credChanged ? undefined : existing.toolNames,
        };
        this.saveServers(key, loaded.row, loaded.servers.map(item => item.serverId === updated.serverId ? updated : item));
        return { action: "update", server: this.toView(updated, session) };
    }
    async startOAuth(session, key, serverId, expectedRevision, changeOperationId) {
        if (!this.#publicOrigin) {
            throw new BotError("mcp/oauth-unsupported", "Bot node does not have a public HTTPS origin for OAuth callbacks");
        }
        if (!this.#access)
            throw new BotError("capability/unavailable", "connector access service is not bound");
        const now = this.now();
        const owner = this.owner(session);
        for (const [id, attempt] of this.#attempts) {
            if (attempt.expiresAt <= now || (attempt.owner === owner && attempt.serverId === serverId)) {
                this.endAttempt(attempt, "cancelled");
                this.#attempts.delete(id);
            }
        }
        if (this.#attempts.size >= MAX_ATTEMPTS)
            throw new BotError("transport/rate-limited");
        const attemptId = randomBytes(16).toString("base64url");
        const draft = this.#access.claimAuthOperation(session, changeOperationId, { app: "mcp", instance: serverId }, attemptId);
        const loaded = this.loadServers(key);
        const server = loaded.servers.find(item => item.serverId === serverId);
        if (!server || server.revision !== expectedRevision) {
            this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "mcp/connection-conflict");
            throw new BotError("mcp/connection-conflict");
        }
        if (server.authMode !== "oauth") {
            this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "protocol/args-invalid");
            throw new BotError("protocol/args-invalid", "Server is not configured for OAuth");
        }
        const discoverySignal = AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS);
        const metadata = await this.discoverOAuth(server.url, discoverySignal);
        const client = await this.resolveOAuthClient(key, server, metadata, discoverySignal);
        const expiresAt = Math.min(draft.expiresAt, now + ATTEMPT_TTL_MS, session.leaseExpiresAt, session.loginAbsoluteExpiresAt);
        if (expiresAt <= now) {
            this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "expired");
            throw new BotError("auth/expired");
        }
        const state = randomBytes(32).toString("base64url");
        const verifier = randomBytes(32).toString("base64url");
        const codeChallenge = digest(verifier);
        const authUrl = new URL(metadata.authorizationEndpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", client.clientId);
        authUrl.searchParams.set("redirect_uri", this.callbackUrl());
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("code_challenge", codeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        authUrl.searchParams.set("resource", metadata.resource);
        // Only request explicitly selected scope; NEVER concatenate all discovered scopesSupported!
        const scope = server.oauth?.scope?.trim();
        if (scope)
            authUrl.searchParams.set("scope", scope);
        const authorizationUrl = authUrl.href;
        if (!isBotMcpAuthorizationUrl(authorizationUrl)) {
            this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "mcp/oauth-unsupported");
            throw new BotError("mcp/oauth-unsupported", "Discovered OAuth authorization URL is invalid");
        }
        this.#attempts.set(attemptId, {
            id: attemptId,
            owner,
            ownerKey: draft.ownerKey,
            changeOperationId,
            accountKey: key,
            serverId,
            expectedServerRevision: client.serverRevision,
            stateDigest: digest(state),
            tokenEndpoint: metadata.tokenEndpoint,
            clientId: client.clientId,
            clientSecret: client.clientSecret,
            resource: metadata.resource,
            session,
            expiresAt,
            verifier,
            status: "pending",
            controller: new AbortController(),
        });
        return { action: "oauth_start", serverId, attemptId, authorizationUrl, expiresAt };
    }
    async testServer(session, key, serverId) {
        const assertAuthorized = () => {
            if (!this.#access?.getActivePoliciesForSlot(session, { app: "mcp", instance: serverId }).has("mcp")) {
                throw new BotError("permission/denied", "请先确认 MCP 访问范围");
            }
        };
        assertAuthorized();
        return this.probeAndPersistTools(session, key, serverId, assertAuthorized);
    }
    async probeAndPersistTools(session, key, serverId, checkOperation) {
        const loaded = this.loadServers(key);
        const server = loaded.servers.find(item => item.serverId === serverId);
        if (!server)
            throw new BotError("mcp/connection-conflict", "MCP server not found");
        const assertCurrent = () => {
            this.assertAccess(session);
            checkOperation?.();
            if (server.accountEpoch !== session.authEpoch.account || server.nodeEpoch !== session.authEpoch.node
                || this.loadServers(key).servers.find(s => s.serverId === serverId)?.revision !== server.revision) {
                throw new BotError("mcp/connection-conflict");
            }
        };
        assertCurrent();
        const signal = AbortSignal.timeout(MCP_TOOL_TIMEOUT_MS);
        try {
            const headers = await this.resolveAuthHeaders(session, key, server, signal);
            if (!headers) {
                const latest = this.loadServers(key).servers.find(item => item.serverId === serverId) ?? server;
                return this.toView(latest, session);
            }
            const client = new MCPClient({
                id: `bot-mcp-probe-${randomUUID()}`,
                servers: {
                    probe: {
                        url: new URL(server.url),
                        timeout: MCP_TOOL_TIMEOUT_MS,
                        fetch: this.makeServerFetch(headers, assertCurrent),
                    },
                },
                timeout: MCP_TOOL_TIMEOUT_MS,
                registerProcessHooks: false,
            });
            try {
                const { tools: rawTools, errors } = await client.listToolsWithErrors();
                assertCurrent();
                if (Object.keys(errors).length)
                    throw new BotError("capability/unavailable", "MCP 工具列表验证失败，请检查服务地址和凭据");
                const names = Object.keys(rawTools)
                    .map(name => name.startsWith("probe_") ? name.slice(6) : name)
                    .filter(isBotMcpToolName);
                if (names.length > BOT_MCP_MAX_DIRECTORY_NAMES)
                    throw new BotError("capability/unavailable", "MCP 工具数量超过目录上限");
                const latestLoaded = this.loadServers(key);
                const current = latestLoaded.servers.find(item => item.serverId === serverId);
                if (!current || current.revision !== server.revision)
                    throw new BotError("mcp/connection-conflict");
                const updated = {
                    ...current,
                    revision: current.state === "ready" ? current.revision : current.revision + 1,
                    state: "ready",
                    toolCount: names.length,
                    toolNames: names,
                    lastError: undefined,
                };
                this.saveServers(key, latestLoaded.row, latestLoaded.servers.map(item => item.serverId === serverId ? updated : item));
                return this.toView(updated, session);
            }
            finally {
                await client.disconnect().catch(() => { });
            }
        }
        catch (error) {
            assertCurrent();
            const message = sanitizeError(error, "Unable to connect to MCP server");
            const latestLoaded = this.loadServers(key);
            const current = latestLoaded.servers.find(item => item.serverId === serverId);
            if (!current || current.revision !== server.revision)
                throw new BotError("mcp/connection-conflict");
            const nextState = current.authMode === "oauth" && /401|unauthorized|token/i.test(message)
                ? "reauthorize"
                : "error";
            const updated = {
                ...current,
                revision: current.state === nextState ? current.revision : current.revision + 1,
                state: nextState,
                lastError: message,
            };
            this.saveServers(key, latestLoaded.row, latestLoaded.servers.map(item => item.serverId === serverId ? updated : item));
            return this.toView(updated, session);
        }
    }
    deleteServerInternal(_session, key, serverId) {
        const loaded = this.loadServers(key);
        const existing = loaded.servers.find(item => item.serverId === serverId);
        if (!existing)
            return;
        for (const attempt of this.#attempts.values()) {
            if (attempt.accountKey === key && attempt.serverId === serverId && attempt.status === "pending") {
                this.endAttempt(attempt, "cancelled");
            }
        }
        this.saveServers(key, loaded.row, loaded.servers.filter(item => item.serverId !== serverId));
    }
    async discoverOAuth(serverUrl, signal) {
        const target = new URL(serverUrl);
        let resourceMetadataUrl;
        // Step 1: Probe MCP server for RFC 9728 WWW-Authenticate resource_metadata hint
        try {
            const probe = await this.safeFetch(serverUrl, {
                method: "GET",
                headers: { accept: "application/json, text/event-stream" },
                signal,
            });
            const wwwAuth = probe.headers.get("www-authenticate");
            if (wwwAuth) {
                const match = /resource_metadata="([^"]+)"/iu.exec(wwwAuth);
                if (match?.[1])
                    resourceMetadataUrl = match[1];
            }
            void probe.body?.cancel().catch(() => { });
        }
        catch { /* fall through to well-known paths */ }
        // Step 2: Protected Resource Metadata (RFC 9728)
        let authServerOrigin = target.origin;
        let authServerPath = "";
        let scopesSupported;
        let resource = serverUrl;
        const prmCandidates = [
            ...(resourceMetadataUrl ? [resourceMetadataUrl] : []),
            ...(target.pathname !== "/" ? [`${target.origin}/.well-known/oauth-protected-resource${target.pathname}`] : []),
            `${target.origin}/.well-known/oauth-protected-resource`,
        ];
        for (const candidate of prmCandidates) {
            try {
                const res = await this.safeFetch(candidate, { method: "GET", headers: { accept: "application/json" }, signal });
                if (!res.ok) {
                    void res.body?.cancel().catch(() => { });
                    continue;
                }
                const doc = await readBoundedJson(res, MAX_OAUTH_JSON_BYTES);
                if (Array.isArray(doc.authorization_servers) && typeof doc.authorization_servers[0] === "string") {
                    const asUrl = new URL(doc.authorization_servers[0]);
                    authServerOrigin = asUrl.origin;
                    authServerPath = asUrl.pathname === "/" ? "" : asUrl.pathname.replace(/\/+$/u, "");
                }
                if (typeof doc.resource === "string" && doc.resource.startsWith("https://")) {
                    resource = doc.resource;
                }
                if (Array.isArray(doc.scopes_supported) && doc.scopes_supported.every(s => typeof s === "string")) {
                    scopesSupported = doc.scopes_supported;
                }
                break;
            }
            catch { /* try next candidate */ }
        }
        // Step 3: Authorization Server Metadata (RFC 8414 / OIDC Discovery)
        const asmCandidates = [
            ...(authServerPath ? [`${authServerOrigin}/.well-known/oauth-authorization-server${authServerPath}`] : []),
            `${authServerOrigin}/.well-known/oauth-authorization-server`,
            ...(authServerPath ? [`${authServerOrigin}/.well-known/openid-configuration${authServerPath}`] : []),
            `${authServerOrigin}/.well-known/openid-configuration`,
        ];
        for (const candidate of asmCandidates) {
            try {
                const res = await this.safeFetch(candidate, { method: "GET", headers: { accept: "application/json" }, signal });
                if (!res.ok) {
                    void res.body?.cancel().catch(() => { });
                    continue;
                }
                const doc = await readBoundedJson(res, MAX_OAUTH_JSON_BYTES);
                const authorizationEndpoint = typeof doc.authorization_endpoint === "string" ? doc.authorization_endpoint : undefined;
                const tokenEndpoint = typeof doc.token_endpoint === "string" ? doc.token_endpoint : undefined;
                if (!authorizationEndpoint || !tokenEndpoint)
                    continue;
                await this.assertSafeMcpUrl(authorizationEndpoint, signal);
                await this.assertSafeMcpUrl(tokenEndpoint, signal);
                const registrationEndpoint = typeof doc.registration_endpoint === "string" ? doc.registration_endpoint : undefined;
                if (registrationEndpoint)
                    await this.assertSafeMcpUrl(registrationEndpoint, signal);
                return {
                    authorizationEndpoint,
                    tokenEndpoint,
                    registrationEndpoint,
                    clientIdMetadataSupported: doc.client_id_metadata_document_supported === true,
                    tokenEndpointAuthMethods: Array.isArray(doc.token_endpoint_auth_methods_supported)
                        && doc.token_endpoint_auth_methods_supported.every(m => typeof m === "string")
                        ? doc.token_endpoint_auth_methods_supported
                        : undefined,
                    scopesSupported: scopesSupported ?? (Array.isArray(doc.scopes_supported) && doc.scopes_supported.every(s => typeof s === "string")
                        ? doc.scopes_supported
                        : undefined),
                    resource,
                };
            }
            catch { /* try next candidate */ }
        }
        throw new BotError("mcp/oauth-unsupported", "MCP server does not advertise OAuth 2.1 authorization metadata");
    }
    async resolveOAuthClient(key, server, metadata, signal) {
        if (server.oauth?.clientId) {
            return {
                clientId: server.oauth.clientId,
                clientSecret: server.oauth.clientSecret,
                serverRevision: server.revision,
            };
        }
        if (server.oauth?.registeredClientId) {
            return {
                clientId: server.oauth.registeredClientId,
                clientSecret: server.oauth.registeredClientSecret,
                serverRevision: server.revision,
            };
        }
        if (metadata.registrationEndpoint) {
            const supportedMethods = metadata.tokenEndpointAuthMethods;
            const dcrAuthMethod = !supportedMethods || supportedMethods.includes("none")
                ? "none"
                : supportedMethods.includes("client_secret_post")
                    ? "client_secret_post"
                    : supportedMethods.includes("client_secret_basic")
                        ? "client_secret_basic"
                        : "none";
            const response = await this.safeFetch(metadata.registrationEndpoint, {
                method: "POST",
                headers: { accept: "application/json", "content-type": "application/json" },
                body: JSON.stringify({
                    client_name: "Cetus Bot",
                    redirect_uris: [this.callbackUrl()],
                    grant_types: ["authorization_code", "refresh_token"],
                    response_types: ["code"],
                    token_endpoint_auth_method: dcrAuthMethod,
                }),
                signal,
            });
            if (response.ok) {
                const reg = await readBoundedJson(response, MAX_OAUTH_JSON_BYTES);
                if (typeof reg.client_id === "string" && reg.client_id.length > 0) {
                    const clientId = reg.client_id;
                    const clientSecret = typeof reg.client_secret === "string" && reg.client_secret.length > 0 ? reg.client_secret : undefined;
                    const { row, servers } = this.loadServers(key);
                    const current = servers.find(item => item.serverId === server.serverId);
                    if (!current || current.revision !== server.revision)
                        throw new BotError("mcp/connection-conflict");
                    const updated = {
                        ...current,
                        revision: current.revision + 1,
                        oauth: {
                            ...current.oauth,
                            registeredClientId: clientId,
                            registeredClientSecret: clientSecret,
                            authorizationEndpoint: metadata.authorizationEndpoint,
                            tokenEndpoint: metadata.tokenEndpoint,
                        },
                    };
                    this.saveServers(key, row, servers.map(item => item.serverId === updated.serverId ? updated : item));
                    return { clientId, clientSecret, serverRevision: updated.revision };
                }
            }
            else {
                void response.body?.cancel().catch(() => { });
            }
        }
        if (this.#publicOrigin) {
            return {
                clientId: `${this.#publicOrigin}${BOT_MCP_CLIENT_METADATA_PATH}`,
                serverRevision: server.revision,
            };
        }
        throw new BotError("mcp/oauth-unsupported", "MCP server requires a pre-registered OAuth Client ID");
    }
    async resolveAuthHeaders(session, key, server, signal) {
        if (server.authMode === "none")
            return {};
        if (server.authMode === "bearer") {
            return server.bearerToken ? { Authorization: `Bearer ${server.bearerToken}` } : null;
        }
        if (server.authMode === "headers") {
            if (!server.headers || server.headers.length === 0)
                return null;
            const out = {};
            for (const entry of server.headers)
                out[entry.name] = entry.value;
            return out;
        }
        if (server.state === "needs_auth")
            return null;
        const oauth = server.oauth;
        if (!oauth?.accessToken || server.accountEpoch !== session.authEpoch.account || server.nodeEpoch !== session.authEpoch.node) {
            return null;
        }
        if (oauth.accessExpiresAt !== undefined && oauth.accessExpiresAt <= this.now() + REFRESH_MARGIN_MS) {
            if (!oauth.refreshToken || !oauth.tokenEndpoint) {
                this.markReauthorize(key, server);
                return null;
            }
            await this.getRefresh(key, server.serverId);
            signal.throwIfAborted();
            const refreshed = this.loadServers(key).servers.find(item => item.serverId === server.serverId);
            if (!refreshed?.oauth?.accessToken || refreshed.revision !== server.revision || refreshed.state !== "ready"
                || (refreshed.oauth.accessExpiresAt ?? Infinity) <= this.now())
                return null;
            return { Authorization: `Bearer ${refreshed.oauth.accessToken}` };
        }
        return { Authorization: `Bearer ${oauth.accessToken}` };
    }
    getRefresh(key, serverId) {
        const lockKey = `${key}\0${serverId}`;
        const running = this.#refreshes.get(lockKey);
        if (running)
            return running;
        const task = this.refreshOAuthToken(key, serverId).finally(() => this.#refreshes.delete(lockKey));
        this.#refreshes.set(lockKey, task);
        return task;
    }
    async refreshOAuthToken(key, serverId) {
        const loaded = this.loadServers(key);
        const server = loaded.servers.find(item => item.serverId === serverId);
        const oauth = server?.oauth;
        if (!server || !oauth?.refreshToken || !oauth.tokenEndpoint)
            return;
        const clientId = oauth.clientId ?? oauth.registeredClientId ?? (this.#publicOrigin ? `${this.#publicOrigin}${BOT_MCP_CLIENT_METADATA_PATH}` : undefined);
        if (!clientId)
            return;
        const params = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: oauth.refreshToken,
            client_id: clientId,
        });
        const clientSecret = oauth.clientSecret ?? oauth.registeredClientSecret;
        if (clientSecret)
            params.set("client_secret", clientSecret);
        try {
            const res = await this.safeFetch(oauth.tokenEndpoint, {
                method: "POST",
                headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
                body: params,
                signal: AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS)]),
            });
            if (!res.ok) {
                if (res.status === 400 || res.status === 401)
                    this.markReauthorize(key, server);
                return;
            }
            const payload = await readBoundedJson(res, MAX_OAUTH_JSON_BYTES);
            const accessToken = typeof payload.access_token === "string" && payload.access_token.length > 0 ? payload.access_token : null;
            if (!accessToken) {
                this.markReauthorize(key, server);
                return;
            }
            const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0
                ? payload.expires_in : 3600;
            const latestLoaded = this.loadServers(key);
            const current = latestLoaded.servers.find(item => item.serverId === serverId);
            if (!current || current.revision !== server.revision)
                return;
            const updated = {
                ...current,
                state: "ready",
                lastError: undefined,
                oauth: {
                    ...current.oauth,
                    accessToken,
                    refreshToken: typeof payload.refresh_token === "string" && payload.refresh_token.length > 0
                        ? payload.refresh_token : current.oauth?.refreshToken,
                    accessExpiresAt: this.now() + expiresIn * 1000,
                },
            };
            this.saveServers(key, latestLoaded.row, latestLoaded.servers.map(item => item.serverId === serverId ? updated : item));
        }
        catch { /* transient failure keeps existing state */ }
    }
    markReauthorize(key, server) {
        const { serverId } = server;
        const loaded = this.loadServers(key);
        const current = loaded.servers.find(item => item.serverId === serverId);
        if (!current || current.revision !== server.revision)
            return;
        const updated = {
            ...current,
            revision: current.revision + 1,
            state: "reauthorize",
            oauth: current.oauth ? { ...current.oauth, accessToken: undefined, refreshToken: undefined, accessExpiresAt: undefined } : undefined,
        };
        this.saveServers(key, loaded.row, loaded.servers.map(item => item.serverId === serverId ? updated : item));
    }
    makeServerFetch(extraHeaders, assertCurrent) {
        return async (input, init) => {
            const target = typeof input === "string" ? input : input.href;
            await this.assertSafeMcpUrl(target, init?.signal ?? undefined);
            assertCurrent?.();
            const headers = new Headers(init?.headers);
            for (const [k, v] of Object.entries(extraHeaders))
                headers.set(k, v);
            return this.#fetch(input, { ...init, headers, redirect: "error" });
        };
    }
    async safeFetch(url, init) {
        await this.assertSafeMcpUrl(url, init.signal ?? undefined);
        return this.#fetch(url, { ...init, redirect: "error" });
    }
    async assertSafeMcpUrl(rawUrl, signal) {
        let parsed;
        try {
            parsed = new URL(rawUrl);
        }
        catch {
            throw new BotError("protocol/args-invalid", "Invalid MCP URL");
        }
        if (parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") {
            throw new BotError("capability/forbidden", "MCP URL must not contain credentials or fragments");
        }
        if (!this.options.allowPrivateHosts) {
            if (parsed.protocol !== "https:") {
                throw new BotError("capability/forbidden", "MCP endpoints must use HTTPS");
            }
            const port = parsed.port ? Number(parsed.port) : 443;
            const check = await resolveAndValidateEgressTarget(parsed.hostname, port, {
                resolve: this.options.resolve,
            });
            signal?.throwIfAborted();
            if (!check.pinned) {
                throw new BotError("capability/forbidden", "MCP destination is blocked by public egress policy");
            }
        }
        else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            throw new BotError("capability/forbidden", "Unsupported MCP protocol");
        }
        return parsed;
    }
    serverAccess(server, session, scene) {
        if (session.groupScope || server.state !== "ready" || (scene !== "private" && scene !== "personal_group"))
            return;
        if (server.authMode === "bearer" && !server.bearerToken)
            return;
        if (server.authMode === "oauth" && (!server.oauth?.accessToken || ((server.oauth.accessExpiresAt ?? Infinity) <= this.now() + REFRESH_MARGIN_MS
            && (!server.oauth.refreshToken || !server.oauth.tokenEndpoint))))
            return;
        if (server.accountEpoch !== session.authEpoch.account || server.nodeEpoch !== session.authEpoch.node)
            return;
        const access = this.#access?.resolve({
            actor: session,
            target: { app: "mcp", instance: server.serverId },
            service: "mcp",
            scene,
        });
        return access?.allowed ? access : undefined;
    }
    toView(server, session, serverCount = 1) {
        const staleEpoch = server.accountEpoch !== session.authEpoch.account || server.nodeEpoch !== session.authEpoch.node;
        const state = staleEpoch && server.authMode === "oauth" ? "reauthorize" : server.state;
        const view = {
            serverId: server.serverId,
            name: server.name,
            url: server.url,
            authMode: server.authMode,
            revision: server.revision,
            state,
            enabledForBot: Boolean(this.serverAccess(server, session, "private")),
            toolCount: server.toolCount,
            ...(server.lastError ? { lastError: server.lastError } : {}),
            ...(server.authMode === "oauth" ? { hasOAuthClientConfig: Boolean(server.oauth?.clientId) } : {}),
            ...(server.authMode === "headers" && server.headers?.length ? { headerNames: server.headers.map(h => h.name) } : {}),
        };
        if (!server.toolNames?.length)
            return view;
        // Reserve room for the response envelope and each server's non-directory fields.
        const limit = Math.min(session.context?.limits?.maxFrameBytes ?? BOT_DEFAULT_LIMITS.maxFrameBytes, BOT_DEFAULT_LIMITS.maxFrameBytes);
        let remaining = Math.floor((limit - 2048) / serverCount) - Buffer.byteLength(JSON.stringify(view)) - 16;
        const max = session.context?.negotiatedCaps?.includes(BOT_CAP_MCP_TOOL_DIRECTORY) ? BOT_MCP_MAX_DIRECTORY_NAMES : BOT_MCP_MAX_TOOL_NAMES;
        const toolNames = [];
        for (const name of server.toolNames) {
            if (!isBotMcpToolName(name))
                continue;
            remaining -= Buffer.byteLength(JSON.stringify(name)) + 1;
            if (remaining < 0 || toolNames.length >= max)
                break;
            toolNames.push(name);
        }
        return { ...view, toolNames };
    }
    callbackUrl() {
        if (!this.#publicOrigin)
            throw new BotError("mcp/oauth-unsupported");
        return `${this.#publicOrigin}${BOT_MCP_OAUTH_CALLBACK_PATH}`;
    }
    endAttempt(attempt, status) {
        attempt.status = status;
        attempt.verifier = null;
        attempt.controller.abort();
    }
    checkAttempt(attempt) {
        attempt.controller.signal.throwIfAborted();
        this.assertAccess(attempt.session);
        if (attempt.expiresAt <= this.now())
            throw new BotError("auth/expired");
    }
    accountKey(session) {
        return JSON.stringify([this.platformId, this.platformOrigin, session.nodeId, session.accountId]);
    }
    owner(session) {
        const { authEpoch } = session;
        return JSON.stringify([
            session.nodeId, session.accountId, session.botId, session.loginSessionId,
            session.registrationId, session.deviceId, session.deviceKeyFingerprint,
            authEpoch.account, authEpoch.node, authEpoch.registration, authEpoch.botGrant,
        ]);
    }
    aad(key, revision) {
        return Buffer.from(JSON.stringify(["cetus/mcp-connections/v1", key, revision]));
    }
    loadServers(key) {
        const row = this.store.get(key);
        if (row.sealed === null)
            return { row, servers: [] };
        let servers;
        try {
            const bytes = Buffer.from(row.sealed, "base64url");
            const decipher = createDecipheriv("aes-256-gcm", this.#key, bytes.subarray(0, 12));
            decipher.setAAD(this.aad(key, row.revision));
            decipher.setAuthTag(bytes.subarray(12, 28));
            const parsed = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
            servers = Array.isArray(parsed) ? parsed : [];
        }
        catch {
            throw new BotError("authority/unavailable", "MCP connection credentials are unavailable");
        }
        if (!servers.some(s => s.disabledBots?.length || s.botRevisions?.length))
            return { row, servers };
        // No device may reuse a revision previously valid for any one Bot.
        const migrated = servers.map(({ disabledBots, botRevisions, ...server }) => {
            if (!disabledBots?.length && !botRevisions?.length)
                return server;
            const latest = botRevisions?.reduce((max, entry) => Math.max(max, entry.revision), server.revision);
            return { ...server, revision: (latest ?? server.revision) + 1 };
        });
        return { row: this.saveServers(key, row, migrated), servers: migrated };
    }
    saveServers(key, row, servers) {
        const nextRevision = row.revision + 1;
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
        cipher.setAAD(this.aad(key, nextRevision));
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(servers), "utf8"), cipher.final()]);
        const next = {
            revision: nextRevision,
            sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url"),
        };
        this.store.write(key, row, next);
        return next;
    }
}
async function withTimeout(timeoutMs, signal, fn) {
    if (signal.aborted)
        throw new BotError("turn/cancelled");
    let timer;
    let timedOut = false;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            timedOut = true;
            reject(new BotError("search/timeout", `MCP tool timed out after ${timeoutMs}ms`));
        }, timeoutMs);
    });
    const onAbort = () => { };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        return await Promise.race([fn(), timeoutPromise]);
    }
    catch (error) {
        if (timedOut)
            throw new BotError("search/timeout", `MCP tool timed out after ${timeoutMs}ms`);
        throw error;
    }
    finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
    }
}
