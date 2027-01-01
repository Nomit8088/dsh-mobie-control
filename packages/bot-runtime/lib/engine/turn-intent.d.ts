export type TurnIntent = "chat" | "hosts" | "workspaces" | "sessions" | "progress" | "dispatch" | "continue" | "create" | "stop" | "environment" | "connector" | "external" | "ambiguous" | "clarify" | "deferred";
export declare function connectorOf(text: string): "obsidian" | "cteam" | "gitlab" | "google" | "mail" | "github" | "feishu" | "wecom" | undefined;
export declare function connectorDomains(text: string): ("obsidian" | "cteam" | "gitlab" | "google" | "mail" | "github" | "feishu" | "wecom")[];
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
export declare function withheld(text: string): boolean;
export declare function ordinaryCardRequest(text: string, pending: boolean): boolean;
export declare function requestedRoute(text: string): "personal" | "default" | "ordinary" | "manual";
export declare const explicitDispatchNegated: RegExp;
export declare function ordinaryPlan(text: string): readonly [string, string] | undefined;
/** A work context can accompany an ordinary download. Never infer its URL from a page, model or earlier turn. */
export declare function workDownload(original: string): ((args: unknown) => boolean) | undefined;
export declare function privateWritePolicy(original: string, pending?: boolean): ((id: string, args?: unknown) => boolean) & {
    requestedWrite: boolean;
};
export declare function withdrawsProposal(original: string): boolean;
export declare function declinesWorkAction(original: string): boolean;
export declare function unsupportedReceipt(original: string, draft: string): boolean;
export declare function requestsOriginalReceipt(original: string): boolean;
/** Only a current follow-up can ask about a previously lost receipt. */
export declare function deliveryCheck(original: string, allowsDispatch: boolean): "retry" | "dispatch" | undefined;
/** Only direct user clauses can supply a durable fact or a mutation request. */
export declare function memoryDirectives(original: string): {
    tool: string;
    clause: string;
}[];
/** Only the user's current instruction can select a side effect. */
export declare function turnIntent(text: string, discovery?: boolean): TurnIntent;
