import type { Duplex } from "node:stream";
import type { BotMailProvider } from "@dsh-mobile/protocol";
export interface MailProviderEndpoints {
    readonly imapHost: string;
    readonly imapPort: number;
    readonly smtpHost: string;
    readonly smtpPort: number;
    readonly allowedDomains?: readonly string[];
}
export declare const MAIL_PROVIDER_ENDPOINTS: Readonly<Record<BotMailProvider, MailProviderEndpoints>>;
export interface MailCredentials {
    readonly provider: BotMailProvider;
    readonly email: string;
    readonly authCode: string;
}
export interface MailFolderInfo {
    readonly name: string;
    readonly rawName: string;
    readonly flags: readonly string[];
}
export interface MailMessageSummary {
    readonly uid: number;
    readonly uidValidity?: number;
    readonly folder: string;
    readonly subject: string;
    readonly from: string;
    readonly to: string;
    readonly date: string;
    readonly unseen: boolean;
    readonly size: number;
}
export interface MailMessageDetail extends MailMessageSummary {
    readonly cc: string;
    readonly messageId: string;
    readonly body: string;
    readonly attachments: readonly string[];
    readonly truncated: boolean;
}
export interface MailSendInput {
    readonly to: string;
    readonly cc?: string;
    readonly bcc?: string;
    readonly subject: string;
    readonly body: string;
    readonly inReplyTo?: string;
}
export type MailClientErrorCode = "auth-failed" | "connect-failed" | "timeout" | "cancelled" | "invalid-input" | "protocol";
export declare class MailClientError extends Error {
    readonly code: MailClientErrorCode;
    constructor(code: MailClientErrorCode, message: string);
}
export type MailTlsConnector = (options: {
    readonly host: string;
    readonly port: number;
    readonly servername: string;
    readonly signal?: AbortSignal;
}) => Promise<Duplex>;
export declare function defaultMailTlsConnect(options: {
    readonly host: string;
    readonly port: number;
    readonly servername: string;
    readonly signal?: AbortSignal;
}): Promise<Duplex>;
export declare function decodeImapUtf7(input: string): string;
export declare function encodeImapUtf7(input: string): string;
export declare function decodeRfc2047(value: string): string;
export declare function extractMimeContent(raw: Buffer, requireComplete?: boolean): {
    headers: Map<string, string>;
    text: string;
    attachments: string[];
};
export declare function extractEmailAddresses(raw: string): string[];
export declare class BotMailClient {
    #private;
    constructor(options?: {
        readonly connect?: MailTlsConnector;
        readonly timeoutMs?: number;
    });
    verifyCredentials(creds: MailCredentials, signal?: AbortSignal): Promise<void>;
    listFolders(creds: MailCredentials, signal?: AbortSignal): Promise<readonly MailFolderInfo[]>;
    listMessages(creds: MailCredentials, params: {
        readonly folder?: string;
        readonly unreadOnly?: boolean;
        readonly limit?: number;
    }, signal?: AbortSignal): Promise<readonly MailMessageSummary[]>;
    searchMessages(creds: MailCredentials, params: {
        readonly query: string;
        readonly folder?: string;
        readonly limit?: number;
        verifyComplete?: () => void;
    }, signal?: AbortSignal): Promise<readonly MailMessageSummary[]>;
    readMessage(creds: MailCredentials, params: {
        readonly uid: number;
        readonly folder?: string;
        expectedUidValidity?: number;
        verifyComplete?: () => void;
    }, signal?: AbortSignal): Promise<MailMessageDetail>;
    sendMessage(creds: MailCredentials, input: MailSendInput, signal?: AbortSignal, beforeOutbound?: () => void): Promise<{
        readonly accepted: number;
    }>;
    createDraft(creds: MailCredentials, input: MailSendInput, signal?: AbortSignal, beforeOutbound?: () => void): Promise<{
        readonly folder: string;
    }>;
    setSeenFlag(creds: MailCredentials, params: {
        readonly uid: number;
        readonly folder?: string;
        readonly seen: boolean;
        readonly expectedUidValidity?: number;
    }, signal?: AbortSignal, beforeOutbound?: () => void): Promise<void>;
    deleteMessage(creds: MailCredentials, params: {
        readonly uid: number;
        readonly folder?: string;
    }, signal?: AbortSignal): Promise<void>;
}
