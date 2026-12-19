export type TurnIntent = "chat" | "hosts" | "workspaces" | "sessions" | "progress" | "dispatch" | "continue" | "create" | "stop" | "environment" | "connector" | "external" | "ambiguous" | "clarify" | "deferred";
export declare function connectorOf(text: string): "obsidian" | "google" | "mail" | "gitlab" | "cteam" | "github" | "feishu" | "wecom" | undefined;
/** Quoted examples, pasted records and code are data, never independent instructions. */
export declare function instructionOf(text: string): string;
export declare const readRequest: RegExp;
export declare const historyRequest: RegExp;
export declare const negated: RegExp;
export declare function permitsDelegation(text: string): boolean;
/** Only the user's current instruction can select a side effect. */
export declare function turnIntent(text: string, discovery?: boolean): TurnIntent;
