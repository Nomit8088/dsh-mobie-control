import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
export declare class PlatformWeb {
    private readonly store;
    private readonly auth;
    private readonly control;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl);
    private origin;
    private anonymousCsrf;
    private redirect;
    private home;
    private panel;
    private controlIntent;
    handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
}
