import { type WebhookErrorCode, type WebhookSaveRequest, type WebhookView } from '@dsh-mobile/protocol';
import { type ConsoleContext } from './platform-console.ts';
export declare const WEBHOOK_CONSOLE_ROUTES: {
    readonly list: "/me/webhooks";
    readonly save: "/me/webhooks/save";
    readonly delete: "/me/webhooks/delete";
    readonly test: "/me/webhooks/test";
};
type Fields = Record<string, string>;
type Host = {
    hostId: string;
    displayName: string;
    eligible: boolean;
};
type Receipt = {
    id: string;
    at: number;
    event: string;
    detail: {
        ok: boolean;
        errorCode?: WebhookErrorCode;
        httpStatus?: number;
    } | null;
};
export type WebhookPageState = {
    error?: string;
    draft?: Fields;
    receipt?: Receipt;
    preview?: {
        form: Fields;
        payload: WebhookSaveRequest;
        intent: string;
    };
};
type Options = WebhookPageState & {
    enabled: boolean;
    webhooks: readonly WebhookView[];
    hosts: Host[];
    now: number;
    open: boolean;
    edit?: WebhookView;
    revision: number;
    stamp: (at: number) => string;
};
export declare function parseWebhookForm(form: Fields, old?: WebhookView): WebhookSaveRequest;
export declare function webhookFailure(error: unknown, saving: boolean, enabled: boolean): string;
export declare function consoleWebhooks(context: ConsoleContext, options: Options): string;
export {};
