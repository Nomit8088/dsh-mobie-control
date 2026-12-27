import type { IncomingMessage, ServerResponse } from 'node:http';
import { PlatformBots } from './platform-bots.ts';
import type { PlatformAuth } from './platform-auth.ts';
import { type PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import { PlatformVersionInventory } from './platform-version.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import type { PlatformUpgradeLedger } from './platform-upgrade-ledger.ts';
import { PlatformWebhook } from './platform-webhook.ts';
export declare function platformWebSession(req: IncomingMessage): {
    token: string;
    csrf: string;
} | null;
import type { PlatformOverlay } from './platform-overlay.ts';
import { type TrustAuthority } from './trust-authority.ts';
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
    private readonly trust?;
    private readonly releases?;
    private readonly upgrades?;
    /** Personal library mode shows the simplified skill console. Set by the API from the Gateway switch. */
    skillLibrary: boolean;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, versions?: PlatformVersionInventory, overlay?: PlatformOverlay, webhooks?: PlatformWebhook, bots?: PlatformBots, trust?: TrustAuthority, releases?: PlatformReleaseCatalog, upgrades?: PlatformUpgradeLedger);
    private readonly webhookFormKey;
    private webhookOptions;
    private renderWebhooksPage;
    private versionItems;
    private appVersions;
    private origin;
    private anonymousCsrf;
    private redirect;
    private renderAccountPage;
    private browserPage;
    private saveNas;
    private parseAccountBotPolicyForm;
    private parseAccountBotPolicyJson;
    private submitBotAdminOperation;
    private controlIntent;
    /**
     * Trust operator actions. Each calls the same TrustAuthority method as the planner
     * timer; emergency revocation additionally re-verifies the admin password.
     */
    private trustAction;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
}
