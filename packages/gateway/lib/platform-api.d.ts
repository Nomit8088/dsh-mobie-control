import { type ControlStreamRead } from '@dsh-mobile/protocol';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type BotTailnetRoute } from '@dsh-mobile/protocol';
/** Unauthenticated trust health for external monitors. */
export declare const PLATFORM_TRUST_HEALTH_PATH: "/healthz/trust";
import { PlatformOverlay } from './platform-overlay.ts';
import { PlatformIrohRegistry } from './platform-iroh.ts';
import { PlatformAuth } from './platform-auth.ts';
import { PlatformBots } from './platform-bots.ts';
import { PlatformBotPush } from './platform-bot-push.ts';
import { PlatformControl } from './platform-control.ts';
import { PlatformSigning } from './platform-signing.ts';
import { type ProofIdentity } from './platform-proof.ts';
import { PlatformUpgradeLedger } from './platform-upgrade-ledger.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import type { PlatformAppEvents } from './platform-app-events.ts';
import { PlatformPush } from './platform-push.ts';
export declare class PlatformApi {
    private readonly overlay;
    readonly iroh: PlatformIrohRegistry;
    private readonly resources;
    private readonly skillUploads;
    private readonly nas;
    private readonly proofs;
    readonly upgrades: PlatformUpgradeLedger;
    private readonly botProofs;
    private readonly web;
    private readonly versions;
    private readonly releaseWeb;
    private readonly polling;
    private readonly streams;
    private readonly controlStats;
    private readonly botPolling;
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly signing;
    private readonly push;
    private readonly bots;
    private readonly botPush;
    private readonly botTailnetRoutes?;
    private readonly appEvents?;
    private readonly environments;
    private auditSetupDenial;
    private readonly setup;
    /** Gateway switch `skillLibrary`, personal library mode. Off by default; off keeps every route and response unchanged. */
    private readonly library;
    private readonly routeCheck;
    private readonly botRouteCheck;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, signing: PlatformSigning, releases?: PlatformReleaseCatalog, overlay?: PlatformOverlay, push?: PlatformPush, bots?: PlatformBots, botPush?: PlatformBotPush, options?: {
        skillLibrary?: boolean;
        appEvents?: PlatformAppEvents;
        botTailnetRoutes?: ReadonlyMap<string, BotTailnetRoute>;
    });
    private identity;
    /** The version header negotiates the response shape only. Access has already been checked. */
    private botRoutes;
    /** Library mode echo: always on the library channel, on other skill channels when the client asked for it. */
    private libraryHeader;
    /** Native Android transport cannot read response headers, so a requested list also says so in its body. */
    private libraryList;
    private signPolicy;
    private controlResult;
    private delivery;
    authorizeStream(req: IncomingMessage): ProofIdentity;
    attachStream(actor: ProofIdentity, close: () => void): {
        detach: () => void;
        read: (input: ControlStreamRead) => Promise<unknown>;
    };
    private poll;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void>;
    private proven;
    private botNodeIdentity;
    private pollBotNode;
    private provenBotNode;
    /** Loopback-only check queried by `cetus-iroh-relay` AccessControl. */
    isIrohEndpointAllowed(endpointId: string): boolean;
}
