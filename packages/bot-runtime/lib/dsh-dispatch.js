import { createHash, randomBytes, sign } from "node:crypto";
import { BOT_CAP_DSH_TIMELINE_READ, BOT_DSH_CONFIG, BOT_DSH_CONFIG_METHODS, BOT_DSH_OBSERVE, BOT_DSH_TIMELINE_ERROR_CODES, BOT_DSH_TIMELINE_LOCATE_METHOD, BOT_DSH_TIMELINE_METHOD, botDshConfigScopeDigest, botDshTimelineScopeDigest, isBotDshAccepted, isBotDshConfigMethod, parseDshConfigCatalogArgs, parseDshConfigInspectArgs, parseDshConfigInspectReply, parseDshConfigOpenArgs, parseDshConfigOpenReply, parseDshConfigSendArgs, parseDshConfigSendReply, parseDshDispatchChangedEvent, parseDshDispatchUnwatchReply, parseDshDispatchWatchReply, parseDshObserveRequest, parseDshObserveReply, parseDshTimelineLocateReply, parseDshTimelineSummary, parseDshWorkObserveRequest, parseDshWorkObserveReply, parseDshOriginalFilesArgs, parseDshOriginalFilesReply, BOT_CAP_PERSONAL, parsePersonalHostRequest, parsePersonalHostReply, BOT_CAP_DSH_DISPATCH, BOT_CAP_KNOWLEDGE_HUB, BOT_CAP_KNOWLEDGE, BOT_CAP_SPACES, BOT_DSH_KNOWLEDGE, BOT_DSH_KNOWLEDGE_METHOD, knowledgeHostLeaseMethod, parseKnowledgeHostReply, parseKnowledgeHostRequest, BotError, botDshProofSigningBytes, parseBotDshChallenge, platformCanonicalJson, b64urlDecode, } from "@dsh-mobile/protocol";
import { isPersonalQueueActor } from "./personal-queue.js";
import { nodeSha256Hex, nodeVerifyEd25519 } from "./admission.js";
import { requestDshTask } from "./dsh-task-client.js";
import { ordinaryStopIntent, RUN_STOP_UNAVAILABLE } from "./engine/stop-policy.js";
import { candidateSchema, taskAction } from "./task-context.js";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
const sha256Hex = (value) => createHash("sha256").update(value).digest("hex");
// A host probe includes the two-step Gateway lease request (challenge + lease)
// before dialing the Bridge. Keep the batch deadline bounded while allowing
// container DNS/TLS latency and the Bridge handshake to complete cleanly.
const PROBE_MS = 20_000;
const SETUP_MS = 20_000;
const RPC_MS = 8_000;
const PROBE_CONCURRENCY = 12;
const PROBE_CACHE_MS = 4_000;
const WRITE_METHODS = new Set(["session/create", "session/send", "session/stop", "personal/control", "dispatch/open", "dispatch/send"]);
function sameHost(expected, current) {
    return !!current && current.hostId === expected.hostId && current.grantEpoch === expected.grantEpoch
        && current.tailnetEndpoint === expected.tailnetEndpoint && current.tlsSpkiSha256B64 === expected.tlsSpkiSha256B64
        && current.displayName === expected.displayName && current.displayAlias === expected.displayAlias;
}
function probeFailureKind(error) {
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
    if (code === "dsh/target-changed" || code === "permission/denied" || code === "authority/unavailable")
        return "lease-or-admission";
    if (code === "auth/invalid" || code === "auth/expired")
        return "lease-auth";
    if (code === "dsh/unavailable" || code === "dsh/host-offline")
        return "endpoint-or-handshake";
    const message = error instanceof Error ? error.message : String(error);
    if (/timed out|timeout|aborted/i.test(message))
        return "timeout";
    if (/SPKI|certificate|TLS|secureConnect/i.test(message))
        return "tls";
    if (/lease|permission|denied|approval|authority|auth/i.test(message))
        return "lease-or-admission";
    if (/challenge|handshake|bot-rejected|bad-frame/i.test(message))
        return "handshake";
    if (/DNS|ENOTFOUND|ECONN|socket|connect/i.test(message))
        return "endpoint";
    return "unknown";
}
function probeFailureStatus(error) {
    if (!error || typeof error !== "object" || !("status" in error))
        return undefined;
    const status = error.status;
    return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}
function safeHandshakeReplyType(frame) {
    const t = frame.t;
    return t === "platform/bot-challenge" || t === "platform/bot-accepted" || t === "platform/bot-rejected" ? t : "other";
}
function safeProtocolCode(value) {
    return typeof value === "string" && /^[a-z0-9-]{1,32}\/[a-z0-9-]{1,48}$/u.test(value) ? value : null;
}
const HANDSHAKE_PASSTHROUGH = new Set([
    "permission/denied", "auth/expired", "auth/invalid", "auth/time-untrusted", "authority/unavailable", "capability/unavailable",
]);
function handshakeFailure(frame) {
    const code = frame.t === "platform/bot-rejected" ? safeProtocolCode(frame.code) : null;
    if (code && HANDSHAKE_PASSTHROUGH.has(code))
        return new BotError(code);
    return new BotError("dsh/unavailable");
}
const row = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const rows = (value) => Array.isArray(value) ? value.map(row) : [];
const id = (value) => typeof value === "string" && /^[\w.:@+-]{1,256}$/u.test(value) ? value : undefined;
/** Keep snippets textual and bounded. Remove common secret formats before truncating. */
export function redactDshText(value, max) {
    if (typeof value !== "string")
        return "";
    return value.slice(0, 16_384)
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, "[redacted]")
        .replace(/\b(?:Bearer|Basic)\s+[\w+/=.-]+/giu, "[redacted]")
        .replace(/\b([\w-]*(?:password|passwd|secret|token|api[_-]?key)[\w-]*)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/giu, "$1=[redacted]")
        .replace(/\b(?:gh[pousr]_[\w]+|github_pat_[\w]+|glpat-[\w-]+|sk-[\w-]{12,}|AKIA[A-Z0-9]{16})\b/gu, "[redacted]")
        .replace(/\b(https?:\/\/)[^/\s@]+:[^/\s@]+@/gu, "$1[redacted]@")
        .replace(/[^\S\n]+/gu, " ").replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").trim().slice(0, max);
}
/** Every method a task write needs, including chunked context upload. Discovery alone never confers execution authority. */
export const DSH_TASK_WRITE_METHODS = ["task/bind", "task/submit", "task/status", "task/context/put"];
const DEFAULT_TASK_ACTIONS = ["inspect"];
/** Keep host-reported actions only with the node switch on and a signed directory advertising every write method.
 * The result is the ordered intersection with the node's own allowance. Unknown names are dropped. */
export function enforceableTaskActions(enabled, capabilities, reported, allowed = DEFAULT_TASK_ACTIONS) {
    if (enabled !== true || !capabilities || !DSH_TASK_WRITE_METHODS.every(method => capabilities.includes(method))
        || !Array.isArray(reported))
        return [];
    const result = [];
    for (const value of reported) {
        const action = taskAction.safeParse(value);
        if (action.success && allowed.includes(action.data) && !result.includes(action.data))
            result.push(action.data);
    }
    return result;
}
export class BotDshDispatch {
    options;
    #active = new Set();
    #sessionStops = new WeakMap();
    get hasActiveOperation() { return this.#active.size > 0; }
    #probes = new Map();
    constructor(options) {
        this.options = options;
    }
    async discoverTasks(session, scope, filter, authorize, parentSignal) {
        const sync = this.options.taskSync?.();
        if (!sync || session.groupScope || !session.context.tasks || !this.usable(session)
            || scope.accountId !== session.accountId || scope.botId !== session.botId || scope.nodeId !== session.nodeId
            || scope.spaceId !== session.context.managedSkillSpaceId)
            throw new BotError("permission/denied");
        const baseSignal = parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
        const result = [];
        const checks = [];
        for (const host of this.hosts(session)) {
            const { hostId, grantEpoch } = host;
            if (filter.hostId && hostId !== filter.hostId)
                continue;
            const settings = this.settings(session);
            const check = () => {
                authorize();
                if (this.target(session, hostId, settings.revision).grantEpoch !== grantEpoch)
                    throw new BotError("dsh/target-changed");
            };
            checks.push(check);
            let policyRevision;
            let capabilities;
            const seen = new Set();
            let cursor;
            await this.trackTaskOperation(check, baseSignal, async (signal) => {
                do {
                    check();
                    const page = await requestDshTask({ sync, signal, authorize: check,
                        dial: this.options.dial, nodeKeyPair: this.options.nodeKeyPair, method: "task/discover",
                        onDirectory: (revision, caps) => {
                            if (policyRevision !== undefined && policyRevision !== revision)
                                throw new BotError("dsh/target-changed");
                            if (this.options.taskWrites === true && capabilities !== undefined && platformCanonicalJson([...capabilities].sort()) !== platformCanonicalJson([...caps].sort())) {
                                throw new BotError("dsh/target-changed");
                            }
                            policyRevision = revision;
                            capabilities = [...caps];
                        },
                        request: { accountId: scope.accountId, hostId, grantEpoch, purpose: "discover", scopeDigest: taskHash(scope) },
                        args: { scope, filter, limit: 50, ...(cursor ? { cursor } : {}) },
                    }).then(value => {
                        const page = row(value);
                        if (!Array.isArray(page.items) || page.items.length > 50 || (page.nextCursor !== undefined && !id(page.nextCursor))) {
                            throw new BotError("dsh/target-changed");
                        }
                        return { items: page.items, nextCursor: id(page.nextCursor) };
                    });
                    const writes = this.options.taskWrites === true;
                    for (const raw of page.items) {
                        const item = row(raw);
                        // With writes on, drop unknown or disallowed names before validation instead of failing the page.
                        const actions = writes ? enforceableTaskActions(true, capabilities, item.enforceableActions, this.options.taskActions ?? DEFAULT_TASK_ACTIONS) : [];
                        const parsed = candidateSchema.safeParse(writes ? { ...item, enforceableActions: actions, switchRevision: settings.revision }
                            : { ...item, switchRevision: settings.revision });
                        if (!parsed.success || parsed.data.hostId !== hostId || parsed.data.grantEpoch !== grantEpoch
                            || parsed.data.policyRevision !== policyRevision || !parsed.data.expiresAt
                            || parsed.data.expiresAt <= sync.getTrustedTime().now)
                            throw new BotError("dsh/target-changed");
                        // Inventory alone cannot confer execution authority. Off by default.
                        result.push({ ...parsed.data, enforceableActions: actions });
                    }
                    cursor = page.nextCursor;
                    if (cursor && (seen.has(cursor) || !page.items.length || seen.size >= 200))
                        throw new BotError("dsh/target-changed");
                    if (cursor)
                        seen.add(cursor);
                } while (cursor);
            });
            check();
        }
        for (const check of checks)
            check();
        const time = sync.getTrustedTime();
        if (!time.trusted || result.some(item => item.expiresAt <= time.now))
            throw new BotError("dsh/target-changed");
        return result;
    }
    hosts(session, queue = false) {
        if (session.context.dshDispatch !== true || session.scope.permissions.dshDispatch !== true)
            throw new BotError("permission/denied");
        const access = queue ? this.options.admission.checkPersonalQueueAccess(session) : this.options.admission.checkRuntimeAccess(session);
        if (!access.allowed)
            throw new BotError(access.code);
        const account = this.options.admission.getAccountPolicy(access.policy, session.accountId);
        if (account?.status !== "enabled" || account.permissions.dshDispatch !== true)
            throw new BotError("permission/denied");
        return account.dshHosts ?? [];
    }
    usable(session) {
        try {
            return this.hosts(session).length > 0 && this.settings(session).enabled;
        }
        catch {
            return false;
        }
    }
    /**
     * Resolve the authoritative Timeline space scope for this authenticated Bot session.
     * Requires an approved, enabled DSH dispatch connection (`usable(session)`).
     * Explicit `managedSkillSpaceId` takes precedence; otherwise an exclusive personal Bot
     * derives a deterministic private space strictly for DSH task/attempt/timeline isolation
     * without granting any managed-skills or cross-Bot access.
     */
    resolveTimelineSpaceId(session) {
        if (session.groupScope || session.context.dshDispatch !== true || !this.usable(session))
            return undefined;
        if (session.context.managedSkillSpaceId)
            return session.context.managedSkillSpaceId;
        const ownedPersonal = session.scope.personalDefinitionRevision !== undefined
            || this.options.admission.getBotConfig?.(session.botId)?.ownerAccountId === session.accountId;
        if (!ownedPersonal)
            return undefined;
        return `space_${sha256Hex(`personal-dsh-timeline/v1:${session.accountId}:${session.botId}`).slice(0, 32)}`;
    }
    /** Local policy snapshot only. Never dial a host to decide whether to expose a tool. */
    turnGrant(session) {
        if (!session.context.dshDispatch || !this.usable(session))
            return undefined;
        const { revision } = this.settings(session);
        return { revision, hosts: this.hosts(session).map(({ hostId, grantEpoch }) => ({ hostId, grantEpoch })) };
    }
    canSee(session, hostId) {
        try {
            return this.settings(session).enabled && this.hosts(session).some(host => host.hostId === hostId);
        }
        catch {
            return false;
        }
    }
    /** Return the currently authorized grant epoch for `hostId`, or undefined if revoked/unavailable. */
    grantEpochForHost(session, hostId) {
        try {
            if (session.groupScope || session.context.tasks !== true || !this.settings(session).enabled)
                return undefined;
            return this.hosts(session).find(host => host.hostId === hostId)?.grantEpoch;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Synchronous cached reachability for `hostId` from the last `list_hosts` probe. Never dials.
     * Returns undefined when no unexpired probe exists for the current grant, endpoint and TLS key,
     * so a host is never reported offline without a probe.
     */
    cachedHostOnline(session, hostId) {
        try {
            if (session.groupScope)
                return undefined;
            const host = this.hosts(session).find(item => item.hostId === hostId);
            if (!host)
                return undefined;
            const { enabled, revision } = this.settings(session);
            if (!enabled)
                return undefined;
            const key = JSON.stringify([session.nodeId, session.accountId, session.botId, revision, host.hostId, host.grantEpoch, host.tailnetEndpoint, host.tlsSpkiSha256B64]);
            const cached = this.#probes.get(key);
            return cached && cached.expires > Date.now() ? cached.online : undefined;
        }
        catch {
            return undefined;
        }
    }
    /**
     * Track an in-flight managed task operation (`bot/task/send` or `bot/task/status`) so
     * `enforcePolicy()`, switch toggles, revocation, or shutdown immediately abort its TLS channel.
     */
    async trackTaskOperation(authorize, parent, run) {
        authorize();
        const controller = new AbortController();
        const operation = { authorize, controller };
        const signal = AbortSignal.any([parent, controller.signal]);
        signal.throwIfAborted();
        this.#active.add(operation);
        const fence = setInterval(() => {
            try {
                authorize();
            }
            catch (error) {
                controller.abort(error);
            }
        }, 1_000).unref();
        try {
            return await run(signal);
        }
        finally {
            clearInterval(fence);
            this.#active.delete(operation);
        }
    }
    /** Synchronously verify that the private task scope, host grant epoch, and trusted target window still hold. */
    matchesAuthorizedTarget(session, target) {
        try {
            if (session.groupScope || session.context.tasks !== true)
                return false;
            const sync = this.options.taskSync?.();
            if (!sync)
                return false;
            const time = sync.getTrustedTime();
            if (!time.trusted || typeof target.expiresAt !== "number" || !Number.isFinite(target.expiresAt) || time.now >= target.expiresAt)
                return false;
            const settings = this.settings(session);
            if (!settings.enabled || settings.revision !== target.switchRevision)
                return false;
            return this.hosts(session).some(host => host.hostId === target.hostId && host.grantEpoch === target.grantEpoch);
        }
        catch {
            return false;
        }
    }
    settings(session) {
        return this.options.ledger.getDshDispatchSettings(session.botId, session.accountId);
    }
    target(session, hostId, revision, queue = false) {
        const host = this.hosts(session, queue).find(item => item.hostId === hostId);
        if (!host)
            throw new BotError("permission/denied");
        if (revision !== undefined) {
            const settings = this.settings(session);
            if (!settings.enabled || settings.revision !== revision)
                throw new BotError("dsh/target-changed");
        }
        return host;
    }
    personalEpoch(session, hostId) {
        if (session.groupScope || !session.context.personal || !session.context.negotiatedCaps.includes(BOT_CAP_PERSONAL)) {
            throw new BotError("permission/denied");
        }
        const revision = this.settings(session).revision;
        const host = this.target(session, hostId, revision, isPersonalQueueActor(session, hostId));
        return taskHash([session.accountId, session.botId, session.nodeId, hostId, revision, host.grantEpoch,
            host.tailnetEndpoint, host.tlsSpkiSha256B64]);
    }
    async personal(session, hostId, request, signal, expected) {
        const queue = isPersonalQueueActor(session);
        if (queue && (!isPersonalQueueActor(session, hostId, request, expected)
            || !['observe', 'send'].includes(request.action)))
            throw new BotError('permission/denied');
        const args = parsePersonalHostRequest(request);
        if (!args || args.botId !== session.botId || (args.action === "observe" && args.view && args.view.hostId !== hostId)) {
            throw new BotError("permission/denied");
        }
        const epoch = this.personalEpoch(session, hostId);
        if (expected !== undefined && expected !== epoch)
            throw new BotError("dsh/target-changed");
        const revision = this.settings(session).revision;
        return this.withHost(session, this.target(session, hostId, revision, queue), revision, signal, async (client) => {
            const reply = parsePersonalHostReply(await client.request("personal/control", args));
            if (!reply || this.personalEpoch(session, hostId) !== epoch)
                throw new BotError("dsh/result-unknown");
            switch (args.action) {
                case "discover":
                    if ("personal" in reply)
                        return reply;
                    break;
                case "observe":
                    if ("observation" in reply && (!reply.command || (reply.command.request.hostId === hostId &&
                        reply.command.request.sessionId === args.sessionId)))
                        return reply;
                    break;
                case "open":
                    if ("workspaceId" in reply && reply.workspaceId === args.workspaceId && reply.sessionId)
                        return reply;
                    break;
                case "workspace":
                    if ("workspaceId" in reply && !reply.sessionId)
                        return reply;
                    break;
                default: if ("accepted" in reply)
                    return reply;
            }
            throw new BotError("dsh/result-unknown");
        }, queue, undefined, false, false, session.context.dispatchConfig && (args.action === 'observe' || args.action === 'discover')
            ? { route: 'personal', requestedCaps: ['dispatch/inspect'] } : undefined);
    }
    /** The node binds the preview to its connection. Re-check the signed space and host grants at every socket fence. */
    async knowledgeHost(session, hostId, request, signal = AbortSignal.timeout(35_000), check) {
        const args = parseKnowledgeHostRequest(request);
        if (!args)
            throw new BotError("protocol/args-invalid");
        const { context } = session;
        if (session.groupScope || isPersonalQueueActor(session) || args.accountId !== session.accountId || args.botId !== session.botId
            || !context.spaces || !context.knowledge || !context.knowledgeHub || !session.scope.permissions.connectors
            || ![BOT_CAP_SPACES, BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB, BOT_CAP_DSH_DISPATCH].every(cap => context.negotiatedCaps.includes(cap))) {
            throw new BotError("permission/denied");
        }
        const revision = this.settings(session).revision;
        const host = this.target(session, hostId, revision);
        const binding = () => {
            const access = this.options.admission.checkRuntimeAccess(session);
            if (!access.allowed)
                throw new BotError(access.code);
            const account = this.options.admission.getAccountPolicy(access.policy, session.accountId);
            const space = account?.spaces?.items.find(item => item.botId === session.botId && item.spaceId === args.spaceId);
            const target = space?.resources.find(item => item.resourceType === "dsh-host" && item.resourceId === hostId);
            const library = space?.resources.find(item => item.resourceType === "knowledge-library" && item.resourceId === args.libraryId);
            if (!account?.permissions.connectors || this.options.admission.getBotConfig(session.botId)?.ownerAccountId !== session.accountId
                || !space?.enabled || target?.resourceType !== "dsh-host" || !target.actions.includes("dispatch")
                || library?.resourceType !== "knowledge-library" || library.provider !== "obsidian" || !library.actions.includes("read")
                || (args.action !== "status" && (!library.actions.includes("write") || !library.actions.includes("sync")
                    || !library.actions.includes("manage")))) {
                throw new BotError("permission/denied");
            }
            return JSON.stringify([space.revision, target.revision, library.revision]);
        };
        const original = binding();
        return this.withHost(session, host, revision, signal, async (client) => {
            const result = parseKnowledgeHostReply(await client.request(BOT_DSH_KNOWLEDGE_METHOD, { ...args }));
            if (result && (result.state === "conflict" || result.state === "failed" || result.state === "unknown"
                || (args.action === "status" && (result.state === "clean" || result.state === "dirty"))
                || (args.action === "pull" && result.state === "pulled" && result.commit === args.baseVersion)
                || (args.action === "prepare" && result.state === "ready" && result.commit === args.baseVersion)
                || ((args.action === "confirm" || args.action === "receipt") && result.state === "pushed" && result.commit !== args.baseVersion))) {
                return result;
            }
            throw new BotError("dsh/result-unknown");
        }, false, undefined, false, false, {
            route: "discover", requestedCaps: [knowledgeHostLeaseMethod(args.action)],
            knowledge: { digest: sha256Hex(platformCanonicalJson(args)), check: () => {
                    check?.();
                    if (binding() !== original)
                        throw new BotError("dsh/target-changed");
                } },
        });
    }
    enforcePolicy() {
        for (const { authorize, controller } of this.#active) {
            try {
                authorize();
            }
            catch (error) {
                controller.abort(error);
            }
        }
        try {
            this.options.onEnforcePolicy?.();
        }
        catch { /* storage revocation is retried on the next enforcement */ }
    }
    close() {
        for (const { controller } of this.#active)
            controller.abort();
        this.#probes.clear();
    }
    status(session) {
        const hosts = this.hosts(session);
        return { enabled: this.settings(session).enabled, count: hosts.length };
    }
    async connection(session, request, signal) {
        this.hosts(session);
        if (request.action === "toggle") {
            this.options.ledger.setDshDispatchEnabled(session.botId, session.accountId, request.botEnabled);
            this.enforcePolicy();
        }
        const { enabled, revision } = this.settings(session);
        return { botEnabled: enabled, hosts: enabled ? await this.listHosts(session, signal, revision) : [] };
    }
    async listHosts(session, signal, revision, allowed, preflight) {
        const hosts = this.hosts(session).filter(h => !allowed || allowed.has(h.hostId));
        const single = hosts.length === 1 ? preflight : undefined;
        // A single dial already has SETUP_MS. Keep the workspace RPC's own timeout after admission.
        const deadline = single ? signal : AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]);
        const online = new Map();
        let next = 0;
        const worker = async () => {
            while (!deadline.aborted && next < hosts.length) {
                const host = hosts[next++];
                const key = JSON.stringify([session.nodeId, session.accountId, session.botId, revision, host.hostId, host.grantEpoch, host.tailnetEndpoint, host.tlsSpkiSha256B64]);
                const cached = this.#probes.get(key);
                if (cached && cached.expires > Date.now()) {
                    online.set(host.hostId, cached.online);
                    continue;
                }
                const remember = (ready) => {
                    online.set(host.hostId, ready);
                    if (this.#probes.size > 512)
                        this.#probes.clear();
                    this.#probes.set(key, { expires: Date.now() + PROBE_CACHE_MS, online: ready });
                };
                await this.withHost(session, host, revision, deadline, async (client) => {
                    remember(true);
                    if (single && this.options.canDispatch?.() !== false)
                        await single.onReady(client);
                }, false, single?.allowed ?? allowed).catch(error => {
                    // Keep host reachability fail-closed while exposing only a bounded,
                    // non-secret diagnostic for operators. Never log leases, URLs, pins,
                    // request payloads, or peer-provided content from this path.
                    console.warn(JSON.stringify({ component: "bot-dsh-host-probe", hostId: host.hostId,
                        accountId: session.accountId, botId: session.botId, outcome: "offline", kind: probeFailureKind(error),
                        ...(probeFailureStatus(error) === undefined ? {} : { status: probeFailureStatus(error) }) }));
                    remember(false);
                });
            }
        };
        await Promise.all(Array.from({ length: Math.min(hosts.length, PROBE_CONCURRENCY) }, worker));
        signal.throwIfAborted();
        if (revision !== undefined) {
            const current = this.settings(session);
            if (!current.enabled || current.revision !== revision)
                throw new BotError("dsh/target-changed");
        }
        return this.hosts(session).filter(h => !allowed || allowed.has(h.hostId)).map(({ hostId, displayName, displayAlias, grantEpoch }) => ({ hostId, displayName, displayAlias,
            online: hosts.some(host => host.hostId === hostId && host.grantEpoch === grantEpoch) && online.get(hostId) === true }));
    }
    get supportsDispatchConfig() {
        return typeof this.options.issueConfigLeasePair === "function";
    }
    /** Synchronously return authorized hosts for CET-055 option enumeration (never dials). */
    authorizedHosts(session) {
        return this.hosts(session);
    }
    /** Current switch revision for CET-055 preview binding (never dials). */
    switchRevision(session) {
        return this.settings(session);
    }
    /** Read-only catalog call over `dispatch/config-v1` (never wakes cold sessions). */
    async configCatalog(session, args, signal, expectedGrantEpoch, expectedSwitchRevision) {
        const parsed = parseDshConfigCatalogArgs(args);
        if (!parsed)
            throw new BotError("protocol/args-invalid");
        const rev = expectedSwitchRevision ?? this.settings(session).revision;
        const queue = parsed.target.route === 'personal' && isPersonalQueueActor(session, parsed.target.hostId);
        const host = this.target(session, parsed.target.hostId, rev, queue);
        if (expectedGrantEpoch !== undefined && host.grantEpoch !== expectedGrantEpoch)
            throw new BotError("dsh/target-changed");
        return this.withHost(session, host, rev, signal, async (client) => {
            if (!client.config || client.configPolicyRevision === undefined)
                throw new BotError("capability/unavailable");
            const catalog = await client.request("dispatch/catalog", { ...parsed });
            return { catalog, policyRevision: client.configPolicyRevision, grantEpoch: host.grantEpoch, switchRevision: rev };
        }, queue, undefined, false, false, { route: parsed.target.route, requestedCaps: ["dispatch/catalog"] });
    }
    /** Durable session creation over `dispatch/config-v1` (caller MUST persist reservation before calling). */
    async configOpen(session, args, signal, expectedGrantEpoch, expectedSwitchRevision) {
        const parsed = parseDshConfigOpenArgs(args);
        if (!parsed)
            throw new BotError("protocol/args-invalid");
        const rev = expectedSwitchRevision ?? this.settings(session).revision;
        const host = this.target(session, parsed.bound.target.hostId, rev);
        if (expectedGrantEpoch !== undefined && host.grantEpoch !== expectedGrantEpoch)
            throw new BotError("dsh/target-changed");
        return this.withHost(session, host, rev, signal, async (client) => {
            if (!client.config)
                throw new BotError("capability/unavailable");
            const reply = parseDshConfigOpenReply(await client.request("dispatch/open", { ...parsed }));
            if (!reply || reply.dispatchId !== parsed.bound.dispatchId || reply.workspaceId !== parsed.bound.target.workspaceId) {
                throw new BotError("dsh/result-unknown");
            }
            return reply;
        }, false, undefined, false, false, { route: parsed.bound.target.route, requestedCaps: ["dispatch/open"] });
    }
    /** Configure + single `prompt(mode:'queue')` over `dispatch/config-v1`. */
    async configSend(session, args, signal, expectedGrantEpoch, expectedSwitchRevision, queue = false) {
        const parsed = parseDshConfigSendArgs(args);
        if (!parsed)
            throw new BotError("protocol/args-invalid");
        if (queue && (parsed.bound.target.route !== 'personal' || !isPersonalQueueActor(session, parsed.bound.target.hostId))) {
            throw new BotError('permission/denied');
        }
        const rev = expectedSwitchRevision ?? this.settings(session).revision;
        const host = this.target(session, parsed.bound.target.hostId, rev, queue);
        if (expectedGrantEpoch !== undefined && host.grantEpoch !== expectedGrantEpoch)
            throw new BotError("dsh/target-changed");
        return this.withHost(session, host, rev, signal, async (client) => {
            if (!client.config)
                throw new BotError("capability/unavailable");
            const reply = parseDshConfigSendReply(await client.request("dispatch/send", { ...parsed }));
            if (!reply || reply.dispatchId !== parsed.bound.dispatchId || reply.sessionId !== parsed.sessionId
                || reply.sendRequestId !== parsed.bound.sendRequestId) {
                throw new BotError("dsh/result-unknown");
            }
            return reply;
        }, queue, undefined, false, false, { route: parsed.bound.target.route, requestedCaps: ["dispatch/send"] });
    }
    async originalFiles(session, hostId, args, signal) {
        const files = parseDshOriginalFilesArgs(args);
        if (!files || session.groupScope || !session.context.workLookup)
            throw new BotError('permission/denied');
        const revision = this.settings(session).revision;
        const host = this.target(session, hostId, revision);
        return this.withHost(session, host, revision, signal, async (client) => {
            if (!client.config || !client.workDetail || client.configRoute !== 'ordinary')
                throw new BotError('capability/unavailable');
            const reply = parseDshOriginalFilesReply(await client.request('dispatch/inspect', { files }));
            if (!reply)
                throw new BotError('dsh/result-unknown');
            return reply;
        }, false, undefined, false, false, { route: 'ordinary', requestedCaps: ['dispatch/inspect'] });
    }
    /** Pure read-only inspection & evidence pagination over `dispatch/config-v1`. */
    async configInspect(session, hostId, route, args, signal, queue = false) {
        const parsed = parseDshConfigInspectArgs(args);
        if (!parsed)
            throw new BotError("protocol/args-invalid");
        // A foreground receipt read uses the live phone lease, even for personal tasks.
        queue = queue && route === 'personal' && isPersonalQueueActor(session, hostId);
        const rev = this.settings(session).revision;
        const host = this.target(session, hostId, rev, queue);
        return this.withHost(session, host, rev, signal, async (client) => {
            if (!client.config)
                throw new BotError("capability/unavailable");
            const reply = parseDshConfigInspectReply(await client.request("dispatch/inspect", { ...parsed }));
            if (!reply)
                throw new BotError("dsh/result-unknown");
            return reply;
        }, queue, undefined, false, false, { route, requestedCaps: ["dispatch/inspect"] });
    }
    async withHost(session, host, revision, parent, run, queue = false, allowed, wantObserve = false, wantTimeline = false, wantConfig) {
        if (this.options.canDispatch?.() === false)
            throw new BotError("turn/busy");
        const knowledge = wantConfig?.knowledge;
        const authorize = () => {
            if (allowed && !allowed.has(host.hostId))
                throw new BotError("permission/denied");
            knowledge?.check();
            const current = this.target(session, host.hostId, revision, queue);
            if (!sameHost(host, current))
                throw new BotError("dsh/target-changed");
        };
        authorize();
        const controller = new AbortController();
        const operation = { authorize, controller };
        const signal = AbortSignal.any([parent, controller.signal]);
        signal.throwIfAborted();
        this.#active.add(operation);
        const fence = setInterval(() => {
            try {
                authorize();
            }
            catch (error) {
                controller.abort(error);
            }
        }, 1_000).unref();
        let ws;
        let observe = false;
        let timeline = false;
        let configNegotiated = false;
        let configPolicyRevision;
        try {
            const setup = AbortSignal.any([signal, AbortSignal.timeout(SETUP_MS)]);
            const issuePair = async (route) => {
                if (!wantConfig)
                    throw new BotError('capability/unavailable');
                if (!this.options.issueConfigLeasePair)
                    throw new BotError("capability/unavailable");
                return this.options.issueConfigLeasePair({
                    schemaVersion: 1,
                    accountId: session.accountId,
                    botId: session.botId,
                    hostId: host.hostId,
                    grantEpoch: host.grantEpoch,
                    route,
                    requestedCaps: wantConfig.requestedCaps,
                }, setup);
            };
            // Discovery needs the pinned host's route before requesting its read-only lease.
            let pair = wantConfig && wantConfig.route !== 'discover' ? await issuePair(wantConfig.route) : undefined;
            let lease = wantConfig ? pair?.lease : await this.options.issueLease({ accountId: session.accountId, hostId: host.hostId, grantEpoch: host.grantEpoch }, setup);
            authorize();
            setup.throwIfAborted();
            try {
                const cancelDial = () => controller.abort(setup.reason);
                setup.addEventListener("abort", cancelDial, { once: true });
                try {
                    ws = await this.options.dial(host, signal).catch(error => {
                        console.warn(JSON.stringify({
                            component: "bot-dsh-handshake",
                            stage: "dial",
                            hostId: host.hostId,
                            accountId: session.accountId,
                            kind: probeFailureKind(error),
                        }));
                        throw error;
                    });
                }
                finally {
                    setup.removeEventListener("abort", cancelDial);
                }
                setup.throwIfAborted();
                authorize();
                if (knowledge && !ws.knowledgeAdvertised)
                    throw new BotError("capability/unavailable");
                if (wantConfig?.route === 'discover') {
                    if (!ws.configAdvertised || !ws.configRoute)
                        throw new BotError('capability/unavailable');
                    if (ws.configRoute === 'personal' && !session.context.personal)
                        throw new BotError('permission/denied');
                    pair = await issuePair(ws.configRoute);
                    lease = pair.lease;
                    setup.throwIfAborted();
                    authorize();
                }
                if (!lease)
                    throw new BotError('capability/unavailable');
                const configLease = pair?.configLease;
                if (wantConfig) {
                    if (ws.configAdvertised !== true || !configLease)
                        throw new BotError("capability/unavailable");
                    configNegotiated = true;
                    configPolicyRevision = configLease.payload.policyRevision;
                }
                observe = wantObserve && ws.observeAdvertised === true && !session.groupScope && !!session.scope.threadId;
                const timelineSpaceId = wantTimeline ? this.resolveTimelineSpaceId(session) : undefined;
                timeline = wantTimeline && (!wantObserve || (observe && ws.workObserveAdvertised === true))
                    && ws.timelineAdvertised === true && typeof lease.payload.policyRevision === "number"
                    && !session.groupScope && !!session.scope.threadId && !!timelineSpaceId;
                const configScopeDigest = configNegotiated && configLease ? botDshConfigScopeDigest({
                    leaseId: configLease.payload.leaseId,
                    pairedLeaseDigest: configLease.payload.pairedLeaseDigest,
                    accountId: configLease.payload.accountId,
                    nodeId: configLease.payload.nodeId,
                    botId: configLease.payload.botId,
                    hostId: configLease.payload.hostId,
                    route: configLease.payload.route,
                    grantEpoch: configLease.payload.botHostGrantEpoch,
                    policyRevision: configLease.payload.policyRevision,
                    authEpoch: configLease.payload.authEpoch,
                    allowedMethods: configLease.payload.allowedMethods,
                    enforcementMode: configLease.payload.enforcementMode,
                }, sha256Hex) : undefined;
                const offer = { t: "platform/bot-offer", schemaVersion: 1, lease, connectionNonce: randomBytes(32).toString("base64url"),
                    ...(knowledge ? { knowledge: { capability: BOT_DSH_KNOWLEDGE, scopeDigest: knowledge.digest } } : {}),
                    ...(observe ? { observe: { capability: BOT_DSH_OBSERVE, scopeDigest: taskHash([session.nodeId, session.accountId,
                                session.botId, session.scope.threadId, session.scope.botGrantEpoch, host.hostId, host.grantEpoch, revision]) } } : {}),
                    ...(timeline ? { timeline: { capability: BOT_CAP_DSH_TIMELINE_READ, scopeDigest: botDshTimelineScopeDigest({
                                leaseId: lease.payload.leaseId, accountId: session.accountId, nodeId: session.nodeId, botId: session.botId,
                                spaceId: timelineSpaceId, threadId: session.scope.threadId, hostId: host.hostId,
                                grantEpoch: host.grantEpoch, policyRevision: lease.payload.policyRevision, authEpoch: lease.payload.authEpoch,
                            }, sha256Hex) } } : {}),
                    ...(configNegotiated && configLease && configScopeDigest ? {
                        config: { capability: BOT_DSH_CONFIG, configLease, scopeDigest: configScopeDigest },
                    } : {}) };
                const text = platformCanonicalJson(offer);
                ws.send(text);
                const challengeFrame = row(JSON.parse(await ws.next(setup)));
                const challenge = parseBotDshChallenge(challengeFrame);
                if (!challenge) {
                    console.warn(JSON.stringify({
                        component: "bot-dsh-handshake",
                        stage: "offer-challenge",
                        hostId: host.hostId,
                        accountId: session.accountId,
                        replyType: safeHandshakeReplyType(challengeFrame),
                        rejectCode: challengeFrame.t === "platform/bot-rejected" ? safeProtocolCode(challengeFrame.code) : null,
                    }));
                    throw handshakeFailure(challengeFrame);
                }
                const offerDigest = nodeSha256Hex(Buffer.from(text));
                if (!nodeVerifyEd25519(b64urlDecode(lease.payload.hostPublicKey), botDshProofSigningBytes("host-proof", offerDigest, challenge.nonce), b64urlDecode(challenge.hostProof))) {
                    console.warn(JSON.stringify({
                        component: "bot-dsh-handshake",
                        stage: "host-proof",
                        hostId: host.hostId,
                        accountId: session.accountId,
                        outcome: "auth-invalid",
                    }));
                    throw new BotError("auth/invalid");
                }
                authorize();
                setup.throwIfAborted();
                const proof = sign(null, botDshProofSigningBytes("bot-node-proof", offerDigest, challenge.nonce), this.options.nodeKeyPair.privateKey);
                ws.send(platformCanonicalJson({ t: "platform/bot-hello", schemaVersion: 1, botNodeProof: proof.toString("base64url") }));
                const accepted = row(JSON.parse(await ws.next(setup)));
                if (!isBotDshAccepted(accepted, observe, timeline, configNegotiated, !!knowledge)) {
                    console.warn(JSON.stringify({
                        component: "bot-dsh-handshake",
                        stage: "hello-accepted",
                        hostId: host.hostId,
                        accountId: session.accountId,
                        replyType: safeHandshakeReplyType(accepted),
                        rejectCode: accepted.t === "platform/bot-rejected" ? safeProtocolCode(accepted.code) : null,
                    }));
                    throw handshakeFailure(accepted);
                }
            }
            catch (error) {
                signal.throwIfAborted();
                authorize();
                throw error instanceof BotError ? error : new BotError("dsh/host-offline");
            }
            const socket = ws;
            const timelinePolicyRevision = timeline && typeof lease.payload.policyRevision === "number" ? lease.payload.policyRevision : undefined;
            const workObserve = observe && timeline && socket.workObserveAdvertised === true;
            return await run({ observe, timeline, workObserve, workDetail: socket.workDetailAdvertised === true, config: configNegotiated,
                ...(pair ? { configRoute: pair.configLease.payload.route } : {}),
                ...(timelinePolicyRevision !== undefined ? { timelinePolicyRevision } : {}),
                ...(configPolicyRevision !== undefined ? { configPolicyRevision } : {}),
                request: async (method, args) => {
                    if (method === 'coord/observe' && (!observe || Object.hasOwn(args, 'work') && !workObserve))
                        throw new BotError('capability/unavailable');
                    if ((method === BOT_DSH_KNOWLEDGE_METHOD) !== !!knowledge)
                        throw new BotError("capability/unavailable");
                    if ((method === 'session/timeline/summary' || method === 'session/timeline/locate') && !timeline)
                        throw new BotError('capability/unavailable');
                    if (isBotDshConfigMethod(method) && (!configNegotiated || !BOT_DSH_CONFIG_METHODS.includes(method))) {
                        throw new BotError('capability/unavailable');
                    }
                    authorize();
                    signal.throwIfAborted();
                    const requestId = randomBytes(16).toString("hex");
                    const frame = platformCanonicalJson({ t: "req", id: requestId, method, args });
                    const writes = WRITE_METHODS.has(method) || (knowledge && (args.action === "confirm" || args.action === "pull"));
                    if (writes && this.options.canDispatch?.() === false)
                        throw new BotError("turn/busy");
                    let response;
                    try {
                        socket.send(frame);
                        response = row(JSON.parse(await socket.next(AbortSignal.any([signal, AbortSignal.timeout(knowledge ? 20_000 : RPC_MS)]))));
                        if (response.t !== "res" || response.id !== requestId || typeof response.ok !== "boolean")
                            throw new Error("Invalid DSH response");
                    }
                    catch {
                        if (writes)
                            throw new BotError("dsh/result-unknown");
                        signal.throwIfAborted();
                        throw new BotError("dsh/host-offline");
                    }
                    authorize();
                    signal.throwIfAborted();
                    if (response.ok === true)
                        return response.value;
                    const code = row(response.error).code;
                    if (method === "session/create" && code === "operation/unknown") {
                        const sessionId = id(row(row(response.error).details).sessionId);
                        throw new BotError("dsh/result-unknown", undefined, sessionId ? { sessionId } : undefined);
                    }
                    if (code === "operation/unknown" || code === "session/send-unknown")
                        throw new BotError("dsh/result-unknown");
                    if (code === "permission/denied")
                        throw new BotError("permission/denied");
                    if (code === "capability/unavailable" || code === "protocol/unknown-method")
                        throw new BotError("capability/unavailable");
                    if (code === "timeline/not-found")
                        throw new BotError("timeline/not-found");
                    if (code === "timeline/truncated")
                        throw new BotError("timeline/truncated");
                    if (code === "session/not-found" || code === "workspace/not-found")
                        throw new BotError("dsh/target-changed");
                    throw new BotError("dsh/unavailable");
                } });
        }
        finally {
            clearInterval(fence);
            this.#active.delete(operation);
            ws?.close();
        }
    }
    /**
     * Open a bounded, lease-fenced watch socket for zero-content `dispatch/changed` hints.
     * Returns `null` when the peer Bridge does not advertise `dispatch/watch-v1` (caller falls back to polling).
     */
    async openDispatchWatch(session, hostId, route, parentSignal, onEvent) {
        if (!this.options.issueConfigLeasePair)
            return null;
        const rev = this.settings(session).revision;
        const queue = route === "personal" && isPersonalQueueActor(session, hostId);
        const host = this.target(session, hostId, rev, queue);
        const authorize = () => {
            if (this.options.canDispatch?.() === false)
                throw new BotError("turn/busy");
            const current = this.target(session, host.hostId, rev, queue);
            if (!sameHost(host, current))
                throw new BotError("dsh/target-changed");
        };
        authorize();
        const controller = new AbortController();
        const operation = { authorize, controller };
        const signal = AbortSignal.any([parentSignal, controller.signal]);
        this.#active.add(operation);
        const fence = setInterval(() => {
            try {
                authorize();
            }
            catch (error) {
                controller.abort(error);
            }
        }, 1_000).unref();
        let ws;
        try {
            const setup = AbortSignal.any([signal, AbortSignal.timeout(SETUP_MS)]);
            const pair = await this.options.issueConfigLeasePair({
                schemaVersion: 1,
                accountId: session.accountId,
                botId: session.botId,
                hostId: host.hostId,
                grantEpoch: host.grantEpoch,
                route,
                requestedCaps: ["dispatch/inspect"],
            }, setup);
            authorize();
            const cancelDial = () => controller.abort(setup.reason);
            setup.addEventListener("abort", cancelDial, { once: true });
            try {
                ws = await this.options.dial(host, signal);
            }
            finally {
                setup.removeEventListener("abort", cancelDial);
            }
            setup.throwIfAborted();
            authorize();
            if (ws.configAdvertised !== true || ws.dispatchWatchAdvertised !== true) {
                clearInterval(fence);
                this.#active.delete(operation);
                ws.close();
                return null;
            }
            const configLease = pair.configLease;
            const configScopeDigest = botDshConfigScopeDigest({
                leaseId: configLease.payload.leaseId,
                pairedLeaseDigest: configLease.payload.pairedLeaseDigest,
                accountId: configLease.payload.accountId,
                nodeId: configLease.payload.nodeId,
                botId: configLease.payload.botId,
                hostId: configLease.payload.hostId,
                route: configLease.payload.route,
                grantEpoch: configLease.payload.botHostGrantEpoch,
                policyRevision: configLease.payload.policyRevision,
                authEpoch: configLease.payload.authEpoch,
                allowedMethods: configLease.payload.allowedMethods,
                enforcementMode: configLease.payload.enforcementMode,
            }, sha256Hex);
            const offer = {
                t: "platform/bot-offer",
                schemaVersion: 1,
                lease: pair.lease,
                connectionNonce: randomBytes(32).toString("base64url"),
                config: { capability: BOT_DSH_CONFIG, configLease, scopeDigest: configScopeDigest },
            };
            const text = platformCanonicalJson(offer);
            ws.send(text);
            const challengeFrame = row(JSON.parse(await ws.next(setup)));
            const challenge = parseBotDshChallenge(challengeFrame);
            if (!challenge)
                throw handshakeFailure(challengeFrame);
            const offerDigest = nodeSha256Hex(Buffer.from(text));
            if (!nodeVerifyEd25519(b64urlDecode(pair.lease.payload.hostPublicKey), botDshProofSigningBytes("host-proof", offerDigest, challenge.nonce), b64urlDecode(challenge.hostProof))) {
                throw new BotError("auth/invalid");
            }
            authorize();
            const proof = sign(null, botDshProofSigningBytes("bot-node-proof", offerDigest, challenge.nonce), this.options.nodeKeyPair.privateKey);
            ws.send(platformCanonicalJson({ t: "platform/bot-hello", schemaVersion: 1, botNodeProof: proof.toString("base64url") }));
            const accepted = row(JSON.parse(await ws.next(setup)));
            if (!isBotDshAccepted(accepted, false, false, true))
                throw handshakeFailure(accepted);
            const socket = ws;
            const pending = new Map();
            const failPending = (err) => {
                for (const entry of pending.values())
                    entry.reject(err);
                pending.clear();
            };
            const closed = (async () => {
                try {
                    while (!signal.aborted) {
                        const rawText = await socket.next(signal);
                        const parsed = row(JSON.parse(rawText));
                        if (parsed.t === "res" && typeof parsed.id === "string") {
                            const waiter = pending.get(parsed.id);
                            if (!waiter)
                                continue;
                            pending.delete(parsed.id);
                            if (parsed.ok === true)
                                waiter.resolve(parsed.value);
                            else
                                waiter.reject(new BotError("dsh/unavailable"));
                        }
                        else if (parsed.t === "event" && parsed.event === "dispatch/changed") {
                            const ev = parseDshDispatchChangedEvent(parsed);
                            if (!ev)
                                throw new Error("invalid dispatch/changed event");
                            onEvent(ev);
                        }
                        else {
                            throw new Error("unexpected watch frame");
                        }
                    }
                }
                catch (err) {
                    failPending(err);
                }
                finally {
                    failPending(new BotError("dsh/host-offline"));
                    clearInterval(fence);
                    this.#active.delete(operation);
                    socket.close();
                }
            })();
            const sendRpc = (method, args) => {
                authorize();
                signal.throwIfAborted();
                const requestId = randomBytes(16).toString("hex");
                return new Promise((resolve, reject) => {
                    const timer = setTimeout(() => {
                        pending.delete(requestId);
                        reject(new BotError("dsh/host-offline"));
                    }, RPC_MS);
                    timer.unref?.();
                    pending.set(requestId, {
                        resolve: v => { clearTimeout(timer); resolve(v); },
                        reject: e => { clearTimeout(timer); reject(e); },
                    });
                    try {
                        socket.send(platformCanonicalJson({ t: "req", id: requestId, method, args }));
                    }
                    catch (err) {
                        clearTimeout(timer);
                        pending.delete(requestId);
                        reject(err);
                    }
                });
            };
            return {
                watch: async (args) => {
                    const res = parseDshDispatchWatchReply(await sendRpc("dispatch/watch", { ...args }));
                    if (!res || res.dispatchId !== args.dispatchId || res.attemptId !== args.attemptId || res.sessionId !== args.sessionId) {
                        throw new BotError("dsh/result-unknown");
                    }
                },
                unwatch: async (args) => {
                    const res = parseDshDispatchUnwatchReply(await sendRpc("dispatch/unwatch", { ...args }));
                    if (!res)
                        throw new BotError("dsh/result-unknown");
                },
                close: () => {
                    controller.abort();
                    socket.close();
                },
                closed,
            };
        }
        catch (error) {
            clearInterval(fence);
            this.#active.delete(operation);
            ws?.close();
            if (parentSignal.aborted)
                return null;
            throw error instanceof BotError ? error : new BotError("dsh/host-offline");
        }
    }
    async observe(session, target, signal, allowed) {
        return this.observeRequest(session, target, signal, allowed);
    }
    /** Upgrade only a read of an existing ordinary dispatch. Never retry after a denial. */
    async observeWork(session, target, signal, allowed) {
        return this.observeRequest(session, target, signal, allowed, target.workspaceId);
    }
    async observeRequest(session, target, signal, allowed, workspaceId) {
        const args = parseDshObserveRequest({ sessionId: target.sessionId, requestId: target.requestId });
        if (!args || session.groupScope || !Number.isSafeInteger(target.switchRevision))
            throw new BotError('permission/denied');
        const host = this.target(session, target.hostId, target.switchRevision);
        if (host.grantEpoch !== target.grantEpoch)
            throw new BotError('dsh/target-changed');
        const spaceId = workspaceId && this.resolveTimelineSpaceId(session);
        const extended = spaceId && parseDshWorkObserveRequest({ ...args, work: { workspaceId, spaceId,
                botId: session.botId, threadId: session.scope.threadId, botGrantEpoch: session.scope.botGrantEpoch, switchRevision: target.switchRevision } });
        return this.withHost(session, host, target.switchRevision, signal, async (client) => {
            if (!client.observe)
                return null;
            const record = client.workObserve && extended
                ? parseDshWorkObserveReply(await client.request('coord/observe', client.workDetail
                    ? { ...extended, work: { ...extended.work, detail: true } } : { ...extended }), client.workDetail)?.records[0]
                : parseDshObserveReply(await client.request('coord/observe', { ...args }))?.records[0];
            if (!record || record.requestId !== args.requestId)
                throw new BotError('dsh/result-unknown');
            return record;
        }, false, allowed, true, !!extended);
    }
    async readTimelineSummary(session, request, signal) {
        const timelineSpaceId = this.resolveTimelineSpaceId(session);
        if (session.groupScope || session.context.dshDispatch !== true || session.scope.threadId !== request.binding.threadId
            || session.botId !== request.binding.botId || session.accountId !== request.binding.accountId || session.nodeId !== request.binding.nodeId
            || !timelineSpaceId || timelineSpaceId !== request.binding.spaceId)
            throw new BotError("permission/denied");
        if (!this.options.timelineProjection?.(session, request))
            throw new BotError("permission/denied");
        // Persisted projections identify a tree only. Rebind every read to the original dispatch ledger row.
        const attempt = this.options.ledger.getLatestDshDispatchAttempt(request.binding);
        if (!attempt || !attempt.requestId || attempt.taskId !== request.taskId || attempt.attemptId !== request.attemptId
            || attempt.bindingRevision !== request.binding.bindingRevision || attempt.workspaceId !== request.binding.workspaceId
            || attempt.grantEpoch !== request.grantEpoch || attempt.switchRevision !== request.switchRevision)
            throw new BotError("dsh/target-changed");
        const host = this.target(session, request.hostId, request.switchRevision);
        if (host.grantEpoch !== request.grantEpoch || request.binding.hostId !== request.hostId)
            throw new BotError("dsh/target-changed");
        return this.withHost(session, host, request.switchRevision, signal, async (client) => {
            const result = row(await client.request("session/timeline/summary", {
                schemaVersion: 1, taskId: request.taskId, attemptId: request.attemptId, sourceRef: request.sourceRef,
                binding: { ...request.binding, requestId: attempt.requestId },
            }));
            const parsed = parseDshTimelineSummary(result);
            if (!parsed || parsed.taskId !== request.taskId || parsed.attemptId !== request.attemptId
                || parsed.sessionId !== request.binding.sessionId || parsed.treeId !== request.binding.treeId
                || parsed.evidence?.requestId !== attempt.requestId || parsed.observedAt < attempt.createdAt
                || (parsed.evidence.completed && (parsed.status !== "done" || parsed.weightedProgress !== 10_000))
                || this.options.ledger.getLatestDshDispatchAttempt(request.binding)?.attemptId !== request.attemptId) {
                throw new BotError("dsh/result-unknown");
            }
            return { taskId: request.taskId, attemptId: request.attemptId, sourceRef: request.sourceRef, summary: parsed,
                observedAt: parsed.observedAt, ...(parsed.snapshotDigest ? { snapshotDigest: parsed.snapshotDigest } : {}),
                freshness: parsed.freshness, truncated: parsed.truncated };
        }, false, undefined, false, true);
    }
    /**
     * Persist a real, independent `taskId` + `attemptId` for an accepted Bot DSH dispatch.
     * Never fabricates a space, thread, workspace or session coordinate.
     */
    recordDispatchAttempt(session, target, sessionId, requestId) {
        const spaceId = this.resolveTimelineSpaceId(session);
        if (!spaceId || !session.scope.threadId || !target.workspaceId
            || typeof this.options.ledger.recordDshDispatchAttempt !== "function") {
            return null;
        }
        return this.options.ledger.recordDshDispatchAttempt({
            requestId,
            accountId: session.accountId,
            nodeId: session.nodeId,
            botId: session.botId,
            spaceId,
            threadId: session.scope.threadId,
            hostId: target.host.hostId,
            workspaceId: target.workspaceId,
            sessionId,
            grantEpoch: target.host.grantEpoch,
            switchRevision: target.switchRevision,
        });
    }
    /**
     * Discover the tree updated by this exact dispatch via Bridge `session/timeline/locate`
     * and atomically register the verified projection in BotLedger. Fails closed if the Gateway
     * lease omits `policyRevision`, the Bridge rejects the capability/binding, or the session has
     * no active Timeline tree.
     */
    async locateAndRegisterTimelineProjection(session, attempt, signal, allowed) {
        const timelineSpaceId = this.resolveTimelineSpaceId(session);
        if (session.groupScope || session.context.dshDispatch !== true
            || session.accountId !== attempt.accountId || session.nodeId !== attempt.nodeId
            || session.botId !== attempt.botId || !timelineSpaceId || timelineSpaceId !== attempt.spaceId
            || session.scope.threadId !== attempt.threadId
            || typeof this.options.ledger.registerTimelineProjection !== "function") {
            throw new BotError("permission/denied");
        }
        if (allowed && !allowed.has(attempt.hostId))
            throw new BotError("permission/denied");
        const host = this.target(session, attempt.hostId, attempt.switchRevision);
        if (host.grantEpoch !== attempt.grantEpoch)
            throw new BotError("dsh/target-changed");
        return this.withHost(session, host, attempt.switchRevision, signal, async (client) => {
            if (!client.timeline || typeof client.timelinePolicyRevision !== "number") {
                throw new BotError("capability/unavailable");
            }
            const locateBinding = {
                accountId: attempt.accountId,
                nodeId: attempt.nodeId,
                botId: attempt.botId,
                spaceId: attempt.spaceId,
                threadId: attempt.threadId,
                hostId: attempt.hostId,
                workspaceId: attempt.workspaceId,
                sessionId: attempt.sessionId,
                grantEpoch: attempt.grantEpoch,
                policyRevision: client.timelinePolicyRevision,
                bindingRevision: attempt.bindingRevision,
            };
            const located = parseDshTimelineLocateReply(await client.request(BOT_DSH_TIMELINE_LOCATE_METHOD, {
                schemaVersion: 1,
                binding: { ...locateBinding, requestId: attempt.requestId },
            }));
            if (!located || located.sessionId !== attempt.sessionId)
                throw new BotError("dsh/result-unknown");
            if (!located.activeTreeId || !attempt.requestId || located.evidence?.requestId !== attempt.requestId)
                throw new BotError("timeline/not-found");
            if (this.options.ledger.getLatestDshDispatchAttempt(attempt)?.attemptId !== attempt.attemptId)
                throw new BotError("dsh/target-changed");
            const binding = { ...locateBinding, treeId: located.activeTreeId };
            const projection = {
                taskId: attempt.taskId,
                attemptId: attempt.attemptId,
                sourceRef: BOT_DSH_TIMELINE_METHOD,
                binding,
            };
            this.options.ledger.registerTimelineProjection(projection);
            return projection;
        }, false, allowed, false, true);
    }
    /**
     * Read the real DSH Timeline summary for a session previously bound by a real Bot dispatch in this
     * authenticated scope. Never fabricates taskId, attemptId, treeId, or projection records.
     */
    async observeSessionTimeline(session, hostId, sessionId, signal, allowed) {
        const spaceId = this.resolveTimelineSpaceId(session);
        if (!spaceId || !session.scope.threadId
            || typeof this.options.ledger.getLatestDshDispatchAttempt !== "function"
            || typeof this.options.ledger.findTimelineProjectionForAttempt !== "function"
            || typeof this.options.ledger.createTimelineObserver !== "function") {
            throw new BotError("capability/unavailable");
        }
        if (allowed && !allowed.has(hostId))
            throw new BotError("permission/denied");
        const settings = this.settings(session);
        if (!settings.enabled)
            throw new BotError("permission/denied");
        const host = this.target(session, hostId, settings.revision);
        const attempt = this.options.ledger.getLatestDshDispatchAttempt({
            accountId: session.accountId,
            nodeId: session.nodeId,
            botId: session.botId,
            spaceId,
            threadId: session.scope.threadId,
            hostId,
            sessionId,
        });
        if (!attempt)
            throw new BotError("permission/denied");
        if (attempt.grantEpoch !== host.grantEpoch || attempt.switchRevision !== settings.revision) {
            throw new BotError("dsh/target-changed");
        }
        const persisted = this.options.ledger.findTimelineProjectionForAttempt(attempt);
        const projection = persisted ?? await this.locateAndRegisterTimelineProjection(session, attempt, signal, allowed);
        const observer = this.options.ledger.createTimelineObserver({
            read: (req, readSignal) => this.readTimelineSummary(session, {
                hostId: attempt.hostId,
                grantEpoch: attempt.grantEpoch,
                switchRevision: attempt.switchRevision,
                taskId: req.taskId,
                attemptId: req.attemptId,
                sourceRef: req.sourceRef,
                binding: req.binding,
            }, readSignal),
        });
        try {
            observer.register(projection);
            let observed = await observer.observe(projection.taskId, projection.attemptId, signal);
            // Older ledgers may have bound the previous turn's active tree before this turn wrote one.
            if (persisted && observed.error === "timeline/not-found") {
                const current = await this.locateAndRegisterTimelineProjection(session, attempt, signal, allowed);
                observer.register(current);
                observed = await observer.observe(current.taskId, current.attemptId, signal);
            }
            if (observed.error || !observed.observation) {
                const code = BOT_DSH_TIMELINE_ERROR_CODES.includes(observed.error ?? "")
                    ? observed.error
                    : "dsh/result-unknown";
                throw new BotError(code);
            }
            return observed.observation;
        }
        finally {
            observer.close();
        }
    }
    async preflight(session, request, signal, revision, allowed, onPreflight) {
        const matches = (query, ...labels) => !query || labels.some(label => typeof label === "string" && label.toLowerCase().includes(query.trim().toLowerCase()));
        const candidates = this.hosts(session).filter(h => (!allowed || allowed.has(h.hostId))
            && (!request.hostId || h.hostId === request.hostId));
        if (request.hostId && !candidates.length)
            throw new BotError("permission/denied");
        const matched = candidates.filter(h => matches(request.hostQuery, h.displayName, h.displayAlias)).map(h => ({ ...h }));
        const check = () => {
            signal.throwIfAborted();
            // Check the original candidates, including any that disappeared while the probe was reading.
            const current = new Map(this.hosts(session).map(h => [h.hostId, h]));
            const settings = this.settings(session);
            if (!settings.enabled || settings.revision !== revision || matched.some(h => (allowed && !allowed.has(h.hostId)) || !sameHost(h, current.get(h.hostId))))
                throw new BotError("dsh/target-changed");
        };
        const hostsStart = performance.now();
        let probeRead;
        const hosts = await this.listHosts(session, signal, revision, new Set(matched.map(h => h.hostId)), {
            allowed,
            onReady: async (client) => {
                const start = performance.now();
                const listed = await this.listWorkspaces(client).catch(() => undefined);
                probeRead = { listed, ms: performance.now() - start };
            },
        });
        const hostsMs = performance.now() - hostsStart - (probeRead?.ms ?? 0);
        check();
        const choices = request.hostQuery ? hosts : hosts.filter(h => h.online);
        const result = { hosts, ambiguousHost: choices.length > 1, ambiguousWorkspace: false };
        const warnings = [];
        let workspacesMs, workspaceCandidates, sessionsAndCatalogMs;
        const finish = () => {
            const partial = warnings.length > 0;
            try {
                onPreflight?.(Object.freeze({ hostsMs, hostCandidates: choices.length, partial, warnings: Object.freeze([...warnings]),
                    ...(workspacesMs === undefined ? {} : { workspacesMs }),
                    ...(workspaceCandidates === undefined ? {} : { workspaceCandidates }),
                    ...(sessionsAndCatalogMs === undefined ? {} : { sessionsAndCatalogMs }) }));
            }
            catch { /* Diagnostics must not affect dispatch. */ }
            return { ...result, partial, ...(warnings.length ? { warnings } : {}) };
        };
        if (!hosts.length)
            warnings.push("host_not_found");
        else if (hosts.some(h => !h.online))
            warnings.push("host_offline");
        if (choices.length !== 1 || !choices[0].online)
            return finish();
        const selectedHost = choices[0];
        const { hostId } = selectedHost;
        result.selectedHost = selectedHost;
        // Cached probes and multi-host selection have no open connection. Never retry a failed read.
        const workspacesStart = performance.now();
        const listed = probeRead ? probeRead.listed : await this.read(session, { action: "list_workspaces", hostId }, signal, allowed).then(row, () => undefined);
        workspacesMs = probeRead?.ms ?? performance.now() - workspacesStart;
        if (!probeRead)
            check();
        if (!Array.isArray(listed?.workspaces)) {
            warnings.push("workspaces_unavailable");
            return finish();
        }
        const workspaces = rows(listed.workspaces).filter(w => (!request.workspaceId || w.workspaceId === request.workspaceId)
            && matches(request.workspaceQuery, w.title));
        result.workspaces = workspaces;
        workspaceCandidates = workspaces.length;
        result.ambiguousWorkspace = workspaces.length > 1;
        if (listed.truncated)
            warnings.push("workspaces_incomplete");
        else if (!workspaces.length)
            warnings.push("workspace_not_found");
        const workspaceId = id(workspaces[0]?.workspaceId);
        if (listed.truncated || workspaces.length !== 1 || !workspaceId)
            return finish();
        result.selectedWorkspace = workspaces[0];
        const parallelStart = performance.now();
        const [recent, catalog] = await Promise.all([
            this.read(session, { action: "list_sessions", hostId, workspaceId }, signal, allowed).then(row, () => undefined),
            this.read(session, { action: "get_model_catalog", hostId, workspaceId,
                ...(request.sessionId ? { sessionId: request.sessionId } : {}) }, signal, allowed).then(row, () => undefined),
        ]);
        sessionsAndCatalogMs = performance.now() - parallelStart;
        check();
        if (Array.isArray(recent?.sessions)) {
            result.sessions = recent.sessions.slice(0, 8);
            if (recent.hasMore || recent.truncated || recent.sessions.length > 8)
                warnings.push("sessions_incomplete");
        }
        else
            warnings.push("sessions_unavailable");
        if (Array.isArray(catalog?.models) && catalog.models.length) {
            result.modelCatalog = catalog;
            if (catalog.partial)
                warnings.push("catalog_incomplete");
        }
        else
            warnings.push("catalog_unavailable");
        return finish();
    }
    async read(session, request, signal, allowed, internal = false, dispatchOptions = false, onPreflight) {
        const settings = this.settings(session);
        if (!settings.enabled)
            throw new BotError("permission/denied");
        if (request.action === "list_hosts")
            return { hosts: await this.listHosts(session, signal, settings.revision, allowed) };
        if (request.action === "preflight_dispatch")
            return this.preflight(session, request, signal, settings.revision, allowed, onPreflight);
        if (request.action === "get_timeline_summary") {
            const observed = await this.observeSessionTimeline(session, request.hostId, request.sessionId, signal, allowed);
            // Dispatch request and run coordinates are internal to receipt verification.
            const { evidence: _evidence, ...summary } = observed.summary;
            return { ...observed, summary };
        }
        if (request.action === "get_model_catalog") {
            if (allowed && !allowed.has(request.hostId))
                throw new BotError("permission/denied");
            const target = request.sessionId
                ? { hostId: request.hostId, workspaceId: request.workspaceId, route: "ordinary", mode: "continue", sessionId: request.sessionId }
                : { hostId: request.hostId, workspaceId: request.workspaceId, route: "ordinary", mode: "create" };
            const { catalog } = await this.configCatalog(session, { schemaVersion: 1, target }, signal);
            return {
                hostId: request.hostId,
                workspaceId: request.workspaceId,
                ...(request.sessionId ? { sessionId: request.sessionId } : {}),
                origin: catalog.origin,
                partial: catalog.partial,
                busy: catalog.busy,
                ...(catalog.selected ? { selected: catalog.selected } : {}),
                models: catalog.models,
                authNote: "Model availability reflects host configuration; provider credentials are verified on the host during execution.",
            };
        }
        if (allowed && !allowed.has(request.hostId))
            throw new BotError("permission/denied");
        const host = this.target(session, request.hostId, settings.revision);
        return this.withHost(session, host, settings.revision, signal, async (client) => {
            if (request.action === "list_workspaces") {
                return { hostId: host.hostId, ...await this.listWorkspaces(client, internal) };
            }
            if (request.action === "list_sessions") {
                const { items, hasMore, truncated } = await this.sessions(client, request.workspaceId ? { workspaceId: request.workspaceId } : {});
                const pending = await this.pending(client);
                return { hostId: host.hostId, ...(dispatchOptions ? { configRoute: client.configRoute } : {}), sessions: items.map(item => this.sessionSummary(item, pending)), hasMore,
                    ...(truncated ? { truncated } : {}) };
            }
            const item = await this.session(client, request.sessionId);
            const pending = await this.pending(client);
            const history = row(await client.request("session/history", { sessionId: request.sessionId, maxMessages: 8 }));
            const { records } = history;
            if (!Array.isArray(records))
                throw new BotError("dsh/target-changed");
            let truncated = history.truncated === true || (typeof item.title === "string" && item.title.length > 160);
            const excerpts = rows(records).slice(-16).flatMap(record => {
                const event = row(record.event);
                if (event.type !== "user/message" && event.type !== "assistant/message")
                    return [];
                const data = row(event.data);
                const message = row(data.message);
                const parts = data.content ?? message.content;
                const rawText = typeof parts === "string" ? parts : rows(parts).filter(p => p.type === "text").map(p => p.text).join("\n");
                if (record.truncated === true || rawText.length > 600)
                    truncated = true;
                const text = redactDshText(rawText, 600);
                return text ? [{ role: event.type === "user/message" ? "user" : "assistant", text }] : [];
            }).slice(-8);
            return { hostId: host.hostId, session: this.sessionSummary(item, pending), excerpts, ...(truncated ? { truncated } : {}) };
        }, false, allowed, false, false, dispatchOptions ? { route: 'discover', requestedCaps: ['dispatch/catalog'] } : undefined);
    }
    async listWorkspaces(client, internal = false) {
        const { items, incomplete } = await this.workspaces(client);
        const truncated = incomplete || items.some(item => item.rawTitle.length > 160);
        return { workspaces: items.map(({ workspaceId, title, path, rawTitle }) => ({ workspaceId, title,
                ...(internal ? { directoryDigest: taskHash([path, rawTitle]) } : {}) })),
            ...(truncated ? { truncated } : {}) };
    }
    async workspaces(client) {
        const result = row(await client.request("workspace/list", {}));
        if (!Array.isArray(result.items))
            throw new BotError("dsh/target-changed");
        const seen = new Set();
        let incomplete = result.truncated === true || result.hasMore === true || result.nextCursor !== undefined
            || (result.total !== undefined && result.total !== result.items.length);
        const items = rows(result.items).map(workspace => {
            const workspaceId = id(workspace.workspaceId);
            if (!workspaceId || seen.has(workspaceId) || typeof workspace.path !== "string" || !workspace.path
                || typeof workspace.title !== "string")
                throw new BotError("dsh/target-changed");
            seen.add(workspaceId);
            if (workspace.truncated === true)
                incomplete = true;
            const title = redactDshText(workspace.title, 160) || workspaceId;
            return { workspaceId, title, path: workspace.path, rawTitle: workspace.title };
        });
        return { items, incomplete };
    }
    async pending(client) {
        const result = row(await client.request("pending/snapshot", {}));
        return new Set(rows(result.items).filter(item => item.kind === "approval").map(item => id(item.sessionId)));
    }
    // Both enumeration and exact lookup use the same connection-bound Bridge snapshot.
    async sessions(client, filter) {
        const items = [];
        const seen = new Set();
        const cursors = new Set();
        let cursor;
        let total;
        let truncated = false;
        do {
            const page = row(await client.request("session/list/page", { limit: 50, ...filter, ...(cursor ? { cursor } : {}) }));
            if (!cursor)
                total = page.total;
            if (!Array.isArray(page.items) || page.items.length > 50 || typeof page.hasMore !== "boolean"
                || (page.hasMore ? !page.items.length || !id(page.nextCursor) : page.nextCursor !== undefined)
                || page.total !== total || (total !== undefined && !Number.isSafeInteger(total)))
                throw new BotError("dsh/target-changed");
            if (page.truncated === true || page.titlesPending === true)
                truncated = true;
            for (const item of rows(page.items)) {
                const sessionId = id(item.sessionId);
                if (!sessionId || seen.has(sessionId) || (filter.workspaceId && item.workspaceId !== filter.workspaceId)
                    || (item.workspaceId !== undefined && !id(item.workspaceId)) || (item.title !== undefined && typeof item.title !== "string")) {
                    throw new BotError("dsh/target-changed");
                }
                // Exact lookup compares the full raw title. Only enumeration projects all titles to short labels.
                if (item.truncated === true || (!filter.query && typeof item.title === "string" && item.title.length > 160))
                    truncated = true;
                seen.add(sessionId);
                items.push(item);
            }
            cursor = id(page.nextCursor);
            if (typeof total === "number" && (cursor ? items.length >= total : items.length !== total))
                throw new BotError("dsh/target-changed");
            if (cursor && cursors.has(cursor))
                throw new BotError("dsh/target-changed");
            if (cursor)
                cursors.add(cursor);
        } while (cursor && cursors.size < 20);
        return { items, hasMore: !!cursor, truncated };
    }
    async session(client, sessionId) {
        const list = await this.sessions(client, { query: sessionId, archived: "show" });
        const item = list.items.find(item => item.sessionId === sessionId);
        if (!item || list.hasMore || list.truncated)
            throw new BotError("dsh/target-changed");
        return item;
    }
    sessionSummary(item, pending) {
        const sessionId = id(item.sessionId);
        return { sessionId, title: redactDshText(item.title, 160) || sessionId,
            workspaceId: id(item.workspaceId) ?? null, status: pending.has(sessionId) ? "awaiting_approval" : item.running === true ? "running" : "idle" };
    }
    async resolveTarget(client, request, host, switchRevision) {
        const session = request.action === "create_and_send" ? null : await this.session(client, request.sessionId);
        const { items, incomplete } = await this.workspaces(client);
        const matches = request.action === "create_and_send"
            ? items.filter(item => request.workspaceId ? item.workspaceId === request.workspaceId : item.path === request.cwd)
            : items.filter(item => item.workspaceId === session?.workspaceId);
        if (incomplete || ((request.action === "create_and_send" || session?.workspaceId) && matches.length !== 1))
            throw new BotError("dsh/target-changed");
        const workspace = matches[0];
        if (request.action === "stop" && session?.running !== true)
            throw new BotError("dsh/target-changed", "The DSH session has no active turn");
        // Bridge summaries may omit the run ID. A changed timestamp then invalidates the
        // preview conservatively. An unchanged one still cannot prove atomic run identity.
        const run = request.action === "stop" ? [session?.runId ?? null, session?.runId == null ? session?.updatedAt ?? null : null] : [];
        return { host, switchRevision, workspaceId: workspace?.workspaceId ?? null, workspaceName: workspace?.title ?? "Ungrouped",
            targetDigest: taskHash([request, workspace?.path ?? null, workspace?.rawTitle ?? null, session?.title ?? null, session?.archived ?? false, ...run]),
            sessionId: session ? request.action === "create_and_send" ? null : request.sessionId : null,
            sessionName: session ? redactDshText(session.title, 160) || String(session.sessionId) : null };
    }
    async prepare(session, request, signal, allowed, stopText) {
        const stop = request.action === "stop";
        if (stop && (ordinaryStopIntent(stopText ?? "", request) !== "session"
            || Object.keys(request).some(key => !["action", "hostId", "sessionId"].includes(key)))) {
            throw new BotError("capability/unavailable", RUN_STOP_UNAVAILABLE);
        }
        const { revision } = this.settings(session);
        const host = this.target(session, request.hostId, revision);
        const target = await this.withHost(session, host, revision, signal, client => this.resolveTarget(client, request, host, revision), false, allowed);
        if (stop)
            this.#sessionStops.set(target, { session, signal });
        return target;
    }
    async execute(session, request, target, signal, consumeApproval, allowed, onCreated, sendRequestId) {
        if (sendRequestId !== undefined && !/^bot_[0-9a-f]{32}$/.test(sendRequestId))
            throw new BotError("protocol/args-invalid");
        if (target.host.hostId !== request.hostId)
            throw new BotError("dsh/target-changed");
        // Only the in-turn preview bound to the user's words may reach the session-only Bridge method.
        if (request.action === "stop") {
            const preview = this.#sessionStops.get(target);
            if (!preview || preview.session !== session || preview.signal !== signal)
                throw new BotError("permission/denied");
            this.#sessionStops.delete(target);
        }
        return this.withHost(session, target.host, target.switchRevision, signal, async (client) => {
            const live = await this.resolveTarget(client, request, target.host, target.switchRevision);
            if (live.targetDigest !== target.targetDigest || live.workspaceId !== target.workspaceId || live.workspaceName !== target.workspaceName
                || live.sessionId !== target.sessionId || live.sessionName !== target.sessionName)
                throw new BotError("dsh/target-changed");
            if (this.options.canDispatch?.() === false)
                throw new BotError("turn/busy");
            consumeApproval();
            if (request.action === "stop") {
                const result = row(await client.request("session/stop", { sessionId: request.sessionId }));
                if (result.accepted !== true)
                    throw new BotError("dsh/result-unknown");
                return { accepted: true, sessionId: request.sessionId };
            }
            const association = (sessionId) => ({ hostId: target.host.hostId,
                hostName: redactDshText(target.host.displayAlias ?? target.host.displayName, 160) || target.host.hostId,
                sessionId, workspaceName: target.workspaceName });
            let sessionId;
            if (request.action === "create_and_send") {
                const created = row(await client.request("session/create", { workspaceId: target.workspaceId,
                    ...(request.title ? { title: request.title } : {}) }).catch(error => {
                    // Bridge may confirm creation but lose the title update. Only retain its lookup coordinate.
                    const createdId = error instanceof BotError && error.code === "dsh/result-unknown" ? id(error.details?.sessionId) : undefined;
                    if (!createdId)
                        throw error;
                    onCreated?.(association(createdId));
                    throw new BotError("dsh/result-unknown");
                }));
                const createdId = id(created.sessionId);
                if (!createdId || created.workspaceId !== target.workspaceId)
                    throw new BotError("dsh/result-unknown");
                sessionId = createdId;
            }
            else {
                sessionId = request.sessionId;
            }
            const receipt = association(sessionId);
            try {
                // Record the created session before send so a lost response still leaves the original lookup coordinates.
                if (request.action === "create_and_send")
                    onCreated?.(receipt);
                const result = row(await client.request("session/send", { sessionId, requestId: sendRequestId ?? `bot_${randomBytes(16).toString("hex")}`,
                    mode: "queue", content: [{ type: "text", text: request.instruction }] }));
                if (result.accepted !== true)
                    throw new BotError("dsh/result-unknown");
            }
            catch (error) {
                if (request.action === "create_and_send") {
                    throw new BotError("dsh/result-unknown", "Check the original DSH session. Do not create another session or resend.");
                }
                throw error;
            }
            return receipt;
        }, false, allowed, sendRequestId !== undefined && request.action !== 'stop');
    }
}
