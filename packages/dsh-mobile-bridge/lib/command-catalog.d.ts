import type { CommandExecuteValue, HostCommandSummary, HostSkillSummary } from "@dsh-mobile/protocol";
export interface CommandCatalogContext {
    get(name: string): unknown;
}
export interface CommandCatalogController {
    resolveAgent?(sessionId: string): Promise<unknown>;
}
interface CommandExecutionOptions {
    authorize?: (() => void) | undefined;
    onDispatch?: (() => void) | undefined;
    requestScope?: string;
    unknownOnError?: boolean;
}
export declare class CommandCatalogService {
    private readonly settled;
    private readonly flights;
    private readonly ctx;
    private readonly controller;
    constructor(ctx: CommandCatalogContext, controller: CommandCatalogController);
    get commandsAvailable(): boolean;
    get skillsAvailable(): boolean;
    listCommands(request: {
        sessionId: string;
    }): Promise<{
        commands: HostCommandSummary[];
        truncated?: boolean;
    }>;
    listSkills(request: {
        sessionId?: string;
        cwd?: string;
        preset?: string;
    }): Promise<{
        skills: HostSkillSummary[];
        truncated?: boolean;
    }>;
    execute(args: unknown, options?: CommandExecutionOptions): Promise<CommandExecuteValue>;
    private run;
    private once;
    private commandSummary;
    private skillSummary;
    private resolve;
    private cwd;
    private commands;
    private skills;
    private optional;
}
export {};
