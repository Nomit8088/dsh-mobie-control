/**
 * Session-scoped host command and user-invocable skill catalogs.
 *
 * The phone never sends a raw slash line. Commands are reconstructed here from
 * a name that `commands.find` still advertises. Skills are listed without
 * paths or bodies; the phone inserts a `/name` gesture into an ordinary prompt.
 */
import { BridgeError } from "@dsh-mobile/protocol";
import type { CommandExecuteValue, HostCommandSummary, HostSkillSummary } from "@dsh-mobile/protocol";

export interface CommandCatalogContext {
  get(name: string): unknown;
}

export interface CommandCatalogController {
  resolveAgent?(sessionId: string): Promise<unknown>;
}

interface AgentLike {
  session: unknown;
  status: string;
}

interface CommandDescriptorLike {
  name?: unknown;
  description?: unknown;
  definitionId?: unknown;
  input?: { hint?: unknown; attachments?: unknown };
}

interface CommandsLike {
  list?(agent: AgentLike): readonly CommandDescriptorLike[];
  find?(agent: AgentLike, name: string): unknown;
  execute?(agent: AgentLike, line: string, attachments: readonly never[], signal: AbortSignal): Promise<unknown>;
}

interface SkillsLike {
  list?(options: { cwd?: string; scope?: unknown; signal?: AbortSignal }): Promise<unknown>;
}

interface PresetScopeLeaseLike extends AsyncDisposable {
  readonly key: unknown;
}

interface AgentPresetsLike {
  acquireScope?(id?: string): Promise<PresetScopeLeaseLike>;
}

interface WorkingDirectoryLike {
  ensure?(agent: AgentLike, signal: AbortSignal): Promise<unknown>;
}

type Row = Record<string, unknown>;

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

const row = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const display = (value: unknown, max: number): string => (text(value) ? value : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

function bounded(value: unknown, field: string, max = 256): string {
  if (!text(value) || value.length > max || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new BridgeError("command/invalid-params", `invalid ${field}`);
  }
  return value;
}

function fitRows<T>(items: T[]): { items: T[]; truncated: boolean } {
  const result: T[] = [];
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

interface SettledExecution {
  line: string;
  result: Promise<CommandExecuteValue>;
  at: number;
}

interface CommandExecutionOptions {
  authorize?: (() => void) | undefined;
  onDispatch?: (() => void) | undefined;
  requestScope?: string;
  unknownOnError?: boolean;
}

interface Flight {
  line: string;
  promise: Promise<CommandExecuteValue>;
}

export class CommandCatalogService {
  private readonly settled = new Map<string, SettledExecution>();
  private readonly flights = new Map<string, Flight>();
  private readonly ctx: CommandCatalogContext;
  private readonly controller: CommandCatalogController;

  constructor(ctx: CommandCatalogContext, controller: CommandCatalogController) {
    this.ctx = ctx;
    this.controller = controller;
  }

  get commandsAvailable(): boolean {
    const commands = this.commands();
    return typeof commands?.list === "function" && typeof commands.find === "function" && typeof commands.execute === "function";
  }

  get skillsAvailable(): boolean {
    const skills = this.skills();
    return typeof skills?.list === "function";
  }

  async listCommands(request: { sessionId: string }): Promise<{ commands: HostCommandSummary[]; truncated?: boolean }> {
    if (!this.commandsAvailable) throw new BridgeError("command/unavailable");
    const agent = await this.resolve(bounded(request.sessionId, "sessionId"));
    let listed: readonly CommandDescriptorLike[];
    try {
      listed = this.commands()!.list!(agent);
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("command/unavailable");
    }
    const commands = (Array.isArray(listed) ? listed : []).flatMap((item) => {
      const summary = this.commandSummary(item);
      return summary === undefined ? [] : [summary];
    });
    const fitted = fitRows(commands);
    return { commands: fitted.items, ...(fitted.truncated ? { truncated: true } : {}) };
  }

  async listSkills(request: { sessionId?: string; cwd?: string; preset?: string }): Promise<{ skills: HostSkillSummary[]; truncated?: boolean }> {
    if (!this.skillsAvailable) throw new BridgeError("skill/unavailable");
    const sessionId = request.sessionId;
    const agent = sessionId === undefined ? undefined : await this.resolve(bounded(sessionId, "sessionId"));
    const signal = AbortSignal.timeout(15_000);
    const cwd = agent === undefined ? request.cwd : await this.cwd(agent, signal);
    let presetLease: PresetScopeLeaseLike | undefined;
    if (agent === undefined) {
      const presets = this.optional("agentPresets") as AgentPresetsLike | undefined;
      if (typeof presets?.acquireScope === "function") {
        try {
          presetLease = await presets.acquireScope(request.preset);
        } catch {
          if (request.preset !== undefined) throw new BridgeError("agent-preset/not-found");
          presetLease = undefined;
        }
      }
    }
    const scope = agent ?? presetLease?.key;
    let listed: unknown;
    try {
      listed = await this.skills()!.list!({
        ...(cwd === undefined || cwd.length === 0 ? {} : { cwd }),
        ...(scope === undefined ? {} : { scope }),
        signal,
      });
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("skill/unavailable");
    } finally {
      try { await presetLease?.[Symbol.asyncDispose]?.(); } catch { /* ignore dispose failure */ }
    }
    const commands = this.commands();
    const skills = (Array.isArray(listed) ? listed : []).flatMap((item) => {
      const summary = this.skillSummary(row(item), agent, commands);
      return summary === undefined ? [] : [summary];
    });
    const fitted = fitRows(skills);
    return { skills: fitted.items, ...(fitted.truncated ? { truncated: true } : {}) };
  }

  async execute(args: unknown, options: CommandExecutionOptions = {}): Promise<CommandExecuteValue> {
    options.authorize?.();
    if (!this.commandsAvailable) throw new BridgeError("command/unavailable");
    const input = row(args);
    const sessionId = bounded(input.sessionId, "sessionId");
    const requestId = bounded(input.requestId, "requestId", 128);
    if (!REQUEST_ID.test(requestId)) throw new BridgeError("command/invalid-params", "invalid requestId");
    const name = bounded(input.name, "name", 64);
    if (!COMMAND_NAME.test(name) || name === "permission") throw new BridgeError("command/unknown");
    const rawArgs = input.args;
    if (rawArgs !== undefined && (typeof rawArgs !== "string" || rawArgs.length > MAX_ARG_CHARS || rawArgs.trim() !== rawArgs || /[\u0000-\u001f\u007f]/.test(rawArgs))) {
      throw new BridgeError("command/invalid-params", "invalid args");
    }
    const agent = await this.resolve(sessionId);
    options.authorize?.();
    const commands = this.commands()!;
    const found = commands.find!(agent, name);
    if (found === undefined || this.commandSummary(found as CommandDescriptorLike) === undefined) throw new BridgeError("command/unknown");
    const descriptor = found as CommandDescriptorLike;
    if (descriptor.input?.attachments === true) throw new BridgeError("command/attachments-unsupported");
    const argText = typeof rawArgs === "string" && rawArgs.length > 0 ? rawArgs : undefined;
    if (argText !== undefined && descriptor.input === undefined) throw new BridgeError("command/unexpected-input");
    const line = argText === undefined ? `/${name}` : `/${name} ${argText}`;
    return this.once(JSON.stringify([options.requestScope ?? null, sessionId, requestId]), line, () => {
      options.onDispatch?.();
      const timeoutMs = name === "compact" ? COMPACTION_TIMEOUT_MS : COMMAND_TIMEOUT_MS;
      return this.run(commands, agent, line, timeoutMs).catch((error: unknown) => {
        if (options.unknownOnError) throw new BridgeError("operation/unknown");
        throw error;
      });
    });
  }

  private async run(commands: CommandsLike, agent: AgentLike, line: string, timeoutMs: number): Promise<CommandExecuteValue> {
    let execution: unknown;
    try {
      execution = await commands.execute!(agent, line, [], AbortSignal.timeout(timeoutMs));
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("command/failed");
    }
    if (execution === undefined) throw new BridgeError("command/unknown");
    const value = row(execution);
    const result = row(value.result);
    const kind = result.kind === "error" ? "error" : result.kind === "success" ? "success" : undefined;
    if (kind === undefined) throw new BridgeError("command/failed");
    const message = display(result.text, 2_000);
    return {
      ...(text(value.commandId) ? { commandId: value.commandId.slice(0, 128) } : {}),
      kind,
      ...(message.length > 0 ? { text: message } : {}),
    };
  }

  private once(key: string, line: string, run: () => Promise<CommandExecuteValue>): Promise<CommandExecuteValue> {
    const now = Date.now();
    for (const [id, execution] of this.settled) {
      if (now - execution.at < SETTLED_MS) break;
      this.settled.delete(id);
    }
    const previous = this.settled.get(key);
    if (previous !== undefined) {
      if (previous.line !== line) throw new BridgeError("command/request-id-conflict");
      return previous.result.then((value) => ({ ...value, duplicate: true }));
    }
    const flight = this.flights.get(key);
    if (flight !== undefined) {
      if (flight.line !== line) throw new BridgeError("command/request-id-conflict");
      return flight.promise;
    }
    const promise = run();
    this.flights.set(key, { line, promise });
    return promise.finally(() => {
      // A rejected host invocation can still have produced side effects.
      this.settled.set(key, { line, result: promise, at: Date.now() });
      if (this.flights.get(key)?.promise === promise) this.flights.delete(key);
    });
  }

  private commandSummary(item: CommandDescriptorLike): HostCommandSummary | undefined {
    const name = item.name;
    if (typeof name !== "string" || !COMMAND_NAME.test(name) || name === "permission") return undefined;
    if (item.definitionId === HIDDEN_DEFINITION) return undefined;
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

  private skillSummary(item: Row, agent: AgentLike | undefined, commands: CommandsLike | undefined): HostSkillSummary | undefined {
    const name = item.name;
    if (typeof name !== "string" || !SKILL_NAME.test(name) || name.length > 64) return undefined;
    const invocation = row(item.invocation);
    if (invocation.userInvocable !== true) return undefined;
    const description = display(item.description, 240);
    let commandConflict = false;
    if (agent !== undefined && typeof commands?.find === "function") {
      try { commandConflict = commands.find(agent, name) !== undefined; } catch { commandConflict = false; }
    }
    return {
      name,
      description,
      modelInvocable: invocation.modelInvocable === true,
      ...(commandConflict ? { commandConflict: true } : {}),
    };
  }

  private async resolve(sessionId: string): Promise<AgentLike> {
    if (typeof this.controller.resolveAgent !== "function") throw new BridgeError("command/unavailable");
    let resolved: unknown;
    try {
      resolved = await this.controller.resolveAgent(sessionId);
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("command/unavailable");
    }
    const value = row(resolved);
    if (value.error !== undefined) {
      const failure = row(value.error);
      if (failure.code === "session/not-found") throw new BridgeError("session/not-found");
      throw new BridgeError("command/unavailable");
    }
    const agent = row(value.agent);
    if (agent.session === undefined || (agent.status !== "idle" && agent.status !== "running")) {
      throw new BridgeError("command/unavailable");
    }
    return agent as unknown as AgentLike;
  }

  private async cwd(agent: AgentLike, signal: AbortSignal): Promise<string | undefined> {
    const directory = this.optional("workingDirectory") as WorkingDirectoryLike | undefined;
    if (typeof directory?.ensure !== "function") return undefined;
    try {
      const value = await directory.ensure(agent, signal);
      return typeof value === "string" && value.length > 0 ? value : undefined;
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("skill/unavailable");
    }
  }

  private commands(): CommandsLike | undefined {
    return this.optional("commands") as CommandsLike | undefined;
  }

  private skills(): SkillsLike | undefined {
    return this.optional("skills") as SkillsLike | undefined;
  }

  private optional(name: string): unknown {
    try { return this.ctx.get(name); } catch { return undefined; }
  }
}
