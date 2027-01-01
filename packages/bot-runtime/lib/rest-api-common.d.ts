export interface BotConnectorApiInput {
    onPage?: import('./connector-http.ts').ConnectorHttpInput['onPage'];
    method?: "GET" | "POST" | "PUT";
    segments: readonly string[];
    query?: Record<string, string | number | boolean>;
    headers: Readonly<Record<string, string>>;
    body?: unknown;
}
/** The node owns URL construction, egress policy, deadlines and raw response limits. */
export type BotConnectorApiRequest = (input: BotConnectorApiInput, signal: AbortSignal) => Promise<unknown>;
declare const ERROR_MESSAGES: {
    readonly "invalid-input": "Invalid connector input.";
    readonly "invalid-response": "The connector returned an invalid response.";
    readonly "approval-required": "This action requires approval.";
    readonly unavailable: "The connector is unavailable.";
    readonly cancelled: "The connector request was cancelled.";
    readonly upstream: "The connector request failed.";
};
export declare class BotConnectorApiError extends Error {
    readonly code: keyof typeof ERROR_MESSAGES;
    constructor(code: keyof typeof ERROR_MESSAGES);
}
export declare function requestConnectorJson(request: BotConnectorApiRequest, input: BotConnectorApiInput, signal: AbortSignal): Promise<unknown>;
export declare function connectorApiToken(token: unknown): token is string;
export declare function jsonObject(value: unknown): Record<string, unknown>;
export declare function connectorRedactor(token: string): (value: string) => string;
export declare function connectorText(value: unknown, max: number, redact: (value: string) => string, preserveWhitespace?: boolean): string | undefined;
export {};
