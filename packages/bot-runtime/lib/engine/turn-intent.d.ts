export type TurnIntent = "chat" | "hosts" | "workspaces" | "sessions" | "progress" | "dispatch" | "continue" | "create" | "stop" | "environment" | "connector" | "external" | "ambiguous" | "clarify" | "deferred";
export declare function connectorOf(text: string): "obsidian" | "cteam" | "gitlab" | "github" | "feishu" | "wecom" | "google" | "mail" | undefined;
export declare function connectorDomains(text: string): ("obsidian" | "cteam" | "gitlab" | "github" | "feishu" | "wecom" | "google" | "mail")[];
/** Quoted examples, pasted records and code are data, never independent instructions. */
export declare function instructionOf(text: string): string;
export declare const readRequest: RegExp;
export declare const historyRequest: RegExp;
/** Match the entire message so a quoted example, named target or second instruction still takes the normal path. */
export declare function asksTaskStatus(text: string): boolean;
export declare const negated: RegExp;
export declare const advice: RegExp;
export declare const desktopSurface: RegExp;
export declare function pendingConsent(text: string): boolean;
export declare const progressQuestion: RegExp;
export declare function permitsDelegation(text: string): boolean;
export declare function ordinaryCardRequest(text: string, pending: boolean): boolean;
export declare function requestedRoute(text: string): "personal" | "default" | "ordinary" | "manual";
export declare const explicitDispatchNegated: RegExp;
/** Only the user's current instruction can select a side effect. */
export declare function turnIntent(text: string, discovery?: boolean): TurnIntent;
