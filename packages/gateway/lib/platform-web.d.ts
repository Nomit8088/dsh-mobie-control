import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import { PlatformVersionInventory } from './platform-version.ts';
export declare function platformWebSession(req: IncomingMessage): {
    token: string;
    csrf: string;
} | null;
export declare class PlatformWeb {
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly resources;
    private readonly versions;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, versions?: PlatformVersionInventory);
    private versionItems;
    private appVersions;
    private origin;
    private anonymousCsrf;
    private redirect;
    private browserPage;
    private controlIntent;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
}
