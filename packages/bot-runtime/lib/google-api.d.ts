import { type BotConnectorPolicy, type BotGoogleService } from "@dsh-mobile/protocol";
export declare const GOOGLE_SCOPE_CALENDAR_READONLY: "https://www.googleapis.com/auth/calendar.events.owned.readonly";
export declare const GOOGLE_SCOPE_CALENDAR_WRITE: "https://www.googleapis.com/auth/calendar.events.owned";
export declare const GOOGLE_SCOPE_GMAIL_READONLY: "https://www.googleapis.com/auth/gmail.readonly";
export declare const GOOGLE_SCOPE_GMAIL_COMPOSE: "https://www.googleapis.com/auth/gmail.compose";
export declare const GOOGLE_SCOPE_GMAIL_SEND: "https://www.googleapis.com/auth/gmail.send";
export declare const GOOGLE_SCOPE_DRIVE_READONLY: "https://www.googleapis.com/auth/drive.readonly";
export declare const GOOGLE_SCOPE_DRIVE_FILE: "https://www.googleapis.com/auth/drive.file";
export declare function googleScopesForPolicy(policy: BotConnectorPolicy): string[];
export declare function googleGrantedActionsFromScopes(scopes: readonly string[]): Map<BotGoogleService, Set<string>>;
export declare function googleScopeShortLabel(scope: string): string;
export declare function googleScopeLabels(scopes: readonly string[]): string[];
export declare const GOOGLE_CALENDAR_MAX_SUMMARY = 240;
export declare const GOOGLE_CALENDAR_MAX_LOCATION = 400;
export declare const GOOGLE_CALENDAR_MAX_DESCRIPTION = 4000;
export declare const GOOGLE_CALENDAR_MAX_ATTENDEES = 20;
export declare const GOOGLE_GMAIL_MAX_SUBJECT = 240;
export declare const GOOGLE_GMAIL_MAX_HEADER = 500;
export declare const GOOGLE_GMAIL_MAX_IN_REPLY_TO = 256;
export declare const GOOGLE_GMAIL_MAX_BODY_CHARS = 32768;
export declare const GOOGLE_DRIVE_MAX_NAME = 200;
export declare const GOOGLE_DRIVE_MAX_CONTENT_CHARS = 32768;
export declare const GOOGLE_DRIVE_CREATE_MIME_TYPES: readonly ["text/plain", "text/markdown", "text/csv", "application/vnd.google-apps.document"];
export interface GoogleOAuthTokens {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number;
    scopes?: readonly string[];
    services?: readonly BotGoogleService[];
}
export interface GoogleCalendarEventMeta {
    readonly id: string;
    readonly etag: string;
    readonly summary: string;
    readonly description?: string;
    readonly location?: string;
    readonly start: string;
    readonly end: string;
    readonly startTimeZone?: string;
    readonly endTimeZone?: string;
    readonly allDay: boolean;
    readonly organizerEmail?: string;
    readonly attendees: readonly string[];
    readonly recurringEventId?: string;
    readonly hasRecurrence: boolean;
    readonly status?: string;
    readonly updated?: string;
    readonly cetusWriteId?: string;
    readonly url?: string;
}
export interface GoogleDriveFileMeta {
    readonly id: string;
    readonly name: string;
    readonly mimeType?: string;
    readonly parents: readonly string[];
    readonly version?: string;
    readonly modifiedTime?: string;
    readonly trashed: boolean;
    readonly shared: boolean;
}
export interface GoogleItem {
    title: string;
    url?: string;
    excerpt: string;
}
export interface GoogleSearchResult extends GoogleItem {
    id: string;
}
export type GoogleCalendarRange = {
    timeMin: string;
    timeMax: string;
    timeZone: string;
};
declare const ERROR_MESSAGES: {
    readonly unauthorized: "Google authorization is invalid or expired.";
    readonly forbidden: "Google denied access to the requested resource.";
    readonly "not-found": "Google resource was not found.";
    readonly "precondition-failed": "Google resource changed before update; re-read and confirm again.";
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
/** Calendar stores a zone on each supplied dateTime, never on the event or an all-day date. */
export declare function canApplyCalendarTimeZone(input: {
    timeZone?: string;
    start?: string;
    end?: string;
}): boolean;
export declare class GoogleApi {
    #private;
    constructor(config: GoogleConfig, fetcher?: typeof fetch);
    authorizationUrl(state: string, challenge: string, scopes: readonly string[], loginHint?: string): string;
    exchange(code: string, verifier: string, signal?: AbortSignal): Promise<GoogleOAuthTokens>;
    refresh(refreshToken: string, signal?: AbortSignal): Promise<GoogleOAuthTokens>;
    identity(accessToken: string, signal?: AbortSignal): Promise<{
        subject: string;
        email: string;
    }>;
    search(accessToken: string, service: BotGoogleService, query: string, signal?: AbortSignal, options?: {
        readonly driveAllowedIds?: readonly string[];
        range?: GoogleCalendarRange;
        requireComplete?: boolean;
        checkAccess?: () => void;
    }): Promise<GoogleSearchResult[]>;
    read(accessToken: string, service: BotGoogleService, id: string, signal?: AbortSignal, options?: {
        readonly driveAllowedIds?: readonly string[];
        requireBody?: boolean;
    }): Promise<GoogleItem | null>;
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
    readCalendarEventMeta(accessToken: string, id: string, signal?: AbortSignal): Promise<GoogleCalendarEventMeta | null>;
    readDriveFileMeta(accessToken: string, id: string, signal?: AbortSignal): Promise<GoogleDriveFileMeta | null>;
    createCalendarEvent(accessToken: string, input: {
        readonly id?: string;
        readonly summary: string;
        readonly start: string;
        readonly end: string;
        readonly timeZone?: string;
        readonly description?: string;
        readonly location?: string;
        readonly attendees?: readonly string[];
        readonly sendUpdates?: "all" | "externalOnly" | "none";
    }, signal?: AbortSignal): Promise<GoogleSearchResult & {
        readonly etag?: string;
        readonly updated?: string;
    }>;
    updateCalendarEvent(accessToken: string, input: {
        readonly id: string;
        readonly ifMatch?: string;
        readonly writeToken?: string;
        readonly summary?: string;
        readonly start?: string;
        readonly end?: string;
        readonly timeZone?: string;
        readonly description?: string;
        readonly location?: string;
        readonly attendees?: readonly string[];
        readonly sendUpdates?: "all" | "externalOnly" | "none";
    }, signal?: AbortSignal): Promise<GoogleSearchResult & {
        readonly etag?: string;
        readonly updated?: string;
    }>;
    deleteCalendarEvent(accessToken: string, id: string, signal?: AbortSignal, options?: {
        readonly ifMatch?: string;
        readonly sendUpdates?: "all" | "externalOnly" | "none";
    }): Promise<GoogleSearchResult>;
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
