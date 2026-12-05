import { type BotGoogleService } from "@dsh-mobile/protocol";
export interface GoogleOAuthTokens {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number;
    services?: readonly BotGoogleService[];
}
export interface GoogleItem {
    title: string;
    url?: string;
    excerpt: string;
}
export interface GoogleSearchResult extends GoogleItem {
    id: string;
}
declare const ERROR_MESSAGES: {
    readonly unauthorized: "Google authorization is invalid or expired.";
    readonly forbidden: "Google denied access to the requested resource.";
    readonly "rate-limited": "Google is rate limiting requests.";
    readonly timeout: "Google request timed out.";
    readonly cancelled: "Google request was cancelled.";
    readonly "invalid-input": "Invalid Google connector input.";
    readonly "invalid-response": "Google returned an invalid response.";
    readonly "response-too-large": "Google response exceeded the size limit.";
    readonly upstream: "Google request failed.";
};
export declare class GoogleApiError extends Error {
    readonly code: keyof typeof ERROR_MESSAGES;
    constructor(code: keyof typeof ERROR_MESSAGES);
}
type GoogleConfig = {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
};
export declare class GoogleApi {
    #private;
    constructor(config: GoogleConfig, fetcher?: typeof fetch);
    authorizationUrl(state: string, challenge: string, services: readonly BotGoogleService[], loginHint?: string): string;
    exchange(code: string, verifier: string, signal?: AbortSignal): Promise<GoogleOAuthTokens>;
    refresh(refreshToken: string, signal?: AbortSignal): Promise<GoogleOAuthTokens>;
    identity(accessToken: string, signal?: AbortSignal): Promise<{
        subject: string;
        email: string;
    }>;
    search(accessToken: string, service: BotGoogleService, query: string, signal?: AbortSignal): Promise<GoogleSearchResult[]>;
    read(accessToken: string, service: BotGoogleService, id: string, signal?: AbortSignal): Promise<GoogleItem | null>;
    sendMail(accessToken: string, input: {
        readonly to: string;
        readonly subject: string;
        readonly body: string;
        readonly cc?: string;
        readonly bcc?: string;
        readonly threadId?: string;
        readonly inReplyTo?: string;
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
    createDraft(accessToken: string, input: {
        readonly to: string;
        readonly subject: string;
        readonly body: string;
        readonly cc?: string;
        readonly bcc?: string;
        readonly threadId?: string;
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
    createCalendarEvent(accessToken: string, input: {
        readonly summary: string;
        readonly start: string;
        readonly end: string;
        readonly description?: string;
        readonly location?: string;
        readonly attendees?: readonly string[];
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
    updateCalendarEvent(accessToken: string, input: {
        readonly id: string;
        readonly summary?: string;
        readonly start?: string;
        readonly end?: string;
        readonly description?: string;
        readonly location?: string;
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
    deleteCalendarEvent(accessToken: string, id: string, signal?: AbortSignal): Promise<GoogleItem>;
    createDriveFile(accessToken: string, input: {
        readonly name: string;
        readonly content: string;
        readonly mimeType?: string;
        readonly parentId?: string;
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
    updateDriveFile(accessToken: string, input: {
        readonly id: string;
        readonly content: string;
        readonly mimeType?: string;
    }, signal?: AbortSignal): Promise<GoogleSearchResult>;
}
export {};
