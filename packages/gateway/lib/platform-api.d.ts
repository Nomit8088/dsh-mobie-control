import type { IncomingMessage, ServerResponse } from 'node:http';
import { PlatformOverlay } from './platform-overlay.ts';
import { PlatformAuth } from './platform-auth.ts';
import { PlatformControl } from './platform-control.ts';
import { PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
export declare class PlatformApi {
    private readonly overlay;
    private readonly resources;
    private readonly proofs;
    private readonly web;
    private readonly versions;
    private readonly releaseWeb;
    private readonly polling;
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly signing;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, signing: PlatformSigning, releases?: PlatformReleaseCatalog, overlay?: PlatformOverlay);
    private identity;
    private signPolicy;
    private controlResult;
    private delivery;
    private poll;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void>;
    private proven;
}
