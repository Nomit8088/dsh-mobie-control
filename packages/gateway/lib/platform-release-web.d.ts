import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformVersionInventory } from './platform-version.ts';
export declare class PlatformReleaseWeb {
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly versions;
    private readonly releases?;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, versions: PlatformVersionInventory, releases?: PlatformReleaseCatalog);
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
}
