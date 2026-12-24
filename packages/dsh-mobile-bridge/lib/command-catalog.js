/**
 * Session-scoped host command and user-invocable skill catalogs.
 *
 * The phone never sends a raw slash line. Commands are reconstructed here from
 * a name that `commands.find` still advertises. Skills are listed without
 * paths or bodies; the phone inserts a `/name` gesture into an ordinary prompt.
 */
import { BridgeError } from "@dsh-mobile/protocol";
const COMMAND_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
const HIDDEN_DEFINITION = "@deepseek-ai/dsh-permission-presets";
const SETTLED_MS = 60_000;
const COMMAND_TIMEOUT_MS = 15_000;
const COMPACTION_TIMEOUT_MS = 120_000;
const MAX_ROWS = 256;
const MAX_ARG_CHARS = 2_000;
const DOMAIN_BYTES = 64 * 1024;
const row = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
const text = (value) => typeof value === "string" && value.length > 0;
const display = (value, max) => (text(value) ? value : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
function bounded(value, field, max = 256) {
    if (!text(value) || value.length > max || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new BridgeError("command/invalid-params", `invalid ${field}`);
    }
    return value;
}
function fitRows(items) {
    const result = [];
    let bytes = 2;
    let truncated = items.length > MAX_ROWS;
    for (const item of items.slice(0, MAX_ROWS)) {
        const size = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
        if (bytes + size > DOMAIN_BYTES) {
            truncated = true;
            break;
        }
        result.push(item);
        bytes += size;
    }
    return { items: result, truncated };
}
export class CommandCatalogService {
    settled = new Map();
    flights = new Map();
    ctx;
    controller;
    constructor(ctx, controller) {
        this.ctx = ctx;
        this.controller = controller;
    }
    get commandsAvailable() {
        const commands = this.commands();
        return typeof commands?.list === "function" && typeof commands.find === "function" && typeof commands.execute === "function";
    }
    get skillsAvailable() {
        const skills = this.skills();
        return typeof skills?.list === "function";
    }
    async listCommands(request) {
        if (!this.commandsAvailable)
            throw new BridgeError("command/unavailable");
        const agent = await this.resolve(bounded(request.sessionId, "sessionId"));
        let listed;
        try {
            listed = this.commands().list(agent);
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            throw new BridgeError("command/unavailable");
        }
        const commands = (Array.isArray(listed) ? listed : []).flatMap((item) => {
            const summary = this.commandSummary(item);
            return summary === undefined ? [] : [summary];
        });
        const fitted = fitRows(commands);
        return { commands: fitted.items, ...(fitted.truncated ? { truncated: true } : {}) };
    }
    async listSkills(request) {
        if (!this.skillsAvailable)
            throw new BridgeError("skill/unavailable");
        const sessionId = request.sessionId;
        const agent = sessionId === undefined ? undefined : await this.resolve(bounded(sessionId, "sessionId"));
        const signal = AbortSignal.timeout(15_000);
        const cwd = agent === undefined ? request.cwd : await this.cwd(agent, signal);
        let presetLease;
        if (agent === undefined) {
            const presets = this.optional("agentPresets");
            if (typeof presets?.acquireScope === "function") {
                try {
                    presetLease = await presets.acquireScope(request.preset);
                }
                catch {
                    if (request.preset !== undefined)
                        throw new BridgeError("agent-preset/not-found");
                    presetLease = undefined;
                }
            }
        }
        const scope = agent ?? presetLease?.key;
        let listed;
        try {
            listed = await this.skills().list({
                ...(cwd === undefined || cwd.length === 0 ? {} : { cwd }),
                ...(scope === undefined ? {} : { scope }),
                signal,
            });
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            throw new BridgeError("skill/unavailable");
        }
        finally {
            try {
                await presetLease?.[Symbol.asyncDispose]?.();
            }
            catch { /* ignore dispose failure */ }
        }
        const commands = this.commands();
        const skills = (Array.isArray(listed) ? listed : []).flatMap((item) => {
            const summary = this.skillSummary(row(item), agent, commands);
            return summary === undefined ? [] : [summary];
        });
        const fitted = fitRows(skills);
        return { skills: fitted.items, ...(fitted.truncated ? { truncated: true } : {}) };
    }
    async execute(args, options = {}) {
        options.authorize?.();
        if (!this.commandsAvailable)
            throw new BridgeError("command/unavailable");
        const input = row(args);
        const sessionId = bounded(input.sessionId, "sessionId");
        const requestId = bounded(input.requestId, "requestId", 128);
        if (!REQUEST_ID.test(requestId))
            throw new BridgeError("command/invalid-params", "invalid requestId");
        const name = bounded(input.name, "name", 64);
        if (!COMMAND_NAME.test(name) || name === "permission")
            throw new BridgeError("command/unknown");
        const rawArgs = input.args;
        if (rawArgs !== undefined && (typeof rawArgs !== "string" || rawArgs.length > MAX_ARG_CHARS || rawArgs.trim() !== rawArgs || /[\u0000-\u001f\u007f]/.test(rawArgs))) {
            throw new BridgeError("command/invalid-params", "invalid args");
        }
        const agent = await this.resolve(sessionId);
        options.authorize?.();
        const commands = this.commands();
        const found = commands.find(agent, name);
        if (found === undefined || this.commandSummary(found) === undefined)
            throw new BridgeError("command/unknown");
        const descriptor = found;
        if (descriptor.input?.attachments === true)
            throw new BridgeError("command/attachments-unsupported");
        const argText = typeof rawArgs === "string" && rawArgs.length > 0 ? rawArgs : undefined;
        if (argText !== undefined && descriptor.input === undefined)
            throw new BridgeError("command/unexpected-input");
        const line = argText === undefined ? `/${name}` : `/${name} ${argText}`;
        return this.once(JSON.stringify([options.requestScope ?? null, sessionId, requestId]), line, () => {
            options.onDispatch?.();
            const timeoutMs = name === "compact" ? COMPACTION_TIMEOUT_MS : COMMAND_TIMEOUT_MS;
            return this.run(commands, agent, line, timeoutMs).catch((error) => {
                if (options.unknownOnError)
                    throw new BridgeError("operation/unknown");
                throw error;
            });
        });
    }
    async run(commands, agent, line, timeoutMs) {
        let execution;
        try {
            execution = await commands.execute(agent, line, [], AbortSignal.timeout(timeoutMs));
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            throw new BridgeError("command/failed");
        }
        if (execution === undefined)
            throw new BridgeError("command/unknown");
        const value = row(execution);
        const result = row(value.result);
        const kind = result.kind === "error" ? "error" : result.kind === "success" ? "success" : undefined;
        if (kind === undefined)
            throw new BridgeError("command/failed");
        const message = display(result.text, 2_000);
        return {
            ...(text(value.commandId) ? { commandId: value.commandId.slice(0, 128) } : {}),
            kind,
            ...(message.length > 0 ? { text: message } : {}),
        };
    }
    once(key, line, run) {
        const now = Date.now();
        for (const [id, execution] of this.settled) {
            if (now - execution.at < SETTLED_MS)
                break;
            this.settled.delete(id);
        }
        const previous = this.settled.get(key);
        if (previous !== undefined) {
            if (previous.line !== line)
                throw new BridgeError("command/request-id-conflict");
            return previous.result.then((value) => ({ ...value, duplicate: true }));
        }
        const flight = this.flights.get(key);
        if (flight !== undefined) {
            if (flight.line !== line)
                throw new BridgeError("command/request-id-conflict");
            return flight.promise;
        }
        const promise = run();
        this.flights.set(key, { line, promise });
        return promise.finally(() => {
            // A rejected host invocation can still have produced side effects.
            this.settled.set(key, { line, result: promise, at: Date.now() });
            if (this.flights.get(key)?.promise === promise)
                this.flights.delete(key);
        });
    }
    commandSummary(item) {
        const name = item.name;
        if (typeof name !== "string" || !COMMAND_NAME.test(name) || name === "permission")
            return undefined;
        if (item.definitionId === HIDDEN_DEFINITION)
            return undefined;
        const description = display(item.description, 240);
        const hint = display(item.input?.hint, 160);
        const attachments = item.input?.attachments === true;
        return {
            name,
            description,
            ...(hint.length > 0 ? { hint } : {}),
            ...(attachments ? { attachments: true } : {}),
        };
    }
    skillSummary(item, agent, commands) {
        const name = item.name;
        if (typeof name !== "string" || !SKILL_NAME.test(name) || name.length > 64)
            return undefined;
        const invocation = row(item.invocation);
        if (invocation.userInvocable !== true)
            return undefined;
        const description = display(item.description, 240);
        let commandConflict = false;
        if (agent !== undefined && typeof commands?.find === "function") {
            try {
                commandConflict = commands.find(agent, name) !== undefined;
            }
            catch {
                commandConflict = false;
            }
        }
        return {
            name,
            description,
            modelInvocable: invocation.modelInvocable === true,
            ...(commandConflict ? { commandConflict: true } : {}),
        };
    }
    async resolve(sessionId) {
        if (typeof this.controller.resolveAgent !== "function")
            throw new BridgeError("command/unavailable");
        let resolved;
        try {
            resolved = await this.controller.resolveAgent(sessionId);
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            throw new BridgeError("command/unavailable");
        }
        const value = row(resolved);
        if (value.error !== undefined) {
            const failure = row(value.error);
            if (failure.code === "session/not-found")
                throw new BridgeError("session/not-found");
            throw new BridgeError("command/unavailable");
        }
        const agent = row(value.agent);
        if (agent.session === undefined || (agent.status !== "idle" && agent.status !== "running")) {
            throw new BridgeError("command/unavailable");
        }
        return agent;
    }
    async cwd(agent, signal) {
        const directory = this.optional("workingDirectory");
        if (typeof directory?.ensure !== "function")
            return undefined;
        try {
            const value = await directory.ensure(agent, signal);
            return typeof value === "string" && value.length > 0 ? value : undefined;
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            throw new BridgeError("skill/unavailable");
        }
    }
    commands() {
        return this.optional("commands");
    }
    skills() {
        return this.optional("skills");
    }
    optional(name) {
        try {
            return this.ctx.get(name);
        }
        catch {
            return undefined;
        }
    }
}
