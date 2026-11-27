import { type WebhookView } from '@dsh-mobile/protocol';
import { type ConsoleContext } from './platform-console.ts';
export declare const WEBHOOK_CONSOLE_ROUTES: {
    readonly list: "/me/webhooks";
    readonly save: "/me/webhooks/save";
    readonly delete: "/me/webhooks/delete";
    readonly test: "/me/webhooks/test";
};
export interface WebhookHostOption {
    hostId: string;
    displayName: string;
}
export declare function consoleWebhooks(context: ConsoleContext, options: {
    enabled: boolean;
    webhooks: readonly WebhookView[];
    hosts: readonly WebhookHostOption[];
    now: number;
    edit?: WebhookView;
    banner?: {
        kind: 'notice' | 'error';
        message: string;
    };
}): string;
