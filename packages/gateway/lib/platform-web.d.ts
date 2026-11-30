import type { IncomingMessage, ServerResponse } from 'node:http';
import { PlatformBots } from './platform-bots.ts';
import type { PlatformAuth } from './platform-auth.ts';
import { type PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import { PlatformVersionInventory } from './platform-version.ts';
import { PlatformWebhook } from './platform-webhook.ts';
export declare function platformWebSession(req: IncomingMessage): {
    token: string;
    csrf: string;
} | null;
import type { PlatformOverlay } from './platform-overlay.ts';
export declare class PlatformWeb {
    private readonly overlay?;
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly resources;
    private readonly nas;
    private readonly versions;
    private readonly webhooks;
    private readonly bots;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, versions?: PlatformVersionInventory, overlay?: PlatformOverlay, webhooks?: PlatformWebhook, bots?: PlatformBots);
    private renderWebhooksPage;
    private parseWebhookForm;
    private versionItems;
    private appVersions;
    private origin;
    private anonymousCsrf;
    private redirect;
    private browserPage;
    private saveNas;
    private submitBotAdminOperation;
    private controlIntent;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
}
