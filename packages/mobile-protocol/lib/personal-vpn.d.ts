import type { WebSocketServer } from 'ws';
import { type PersonalIdentity } from './personal-access.ts';
import { type PersonalRoutes } from './personal-routes.ts';
import { type PersonalKeys, type PersonalListener } from './personal-network.ts';
import type { PersonalTargetServer } from './personal-target.ts';
type Endpoint = Pick<PersonalListener, 'host' | 'port' | 'fingerprint'>;
interface Saved {
    targetId: string;
    pin: string;
    domain: string;
    routeRev: number;
    lan: Endpoint;
    vpn: Endpoint | null;
}
/** A second, reconnect-only listener. The LAN owner retains the target, credentials and exclusive store lock. */
export declare class PersonalVpn {
    private readonly file;
    private readonly keys;
    private readonly target;
    private readonly lan;
    private readonly domain;
    private readonly server;
    private listener?;
    private opening?;
    private generation;
    private revision;
    private closed;
    constructor(dir: string, keys: PersonalKeys, target: PersonalTargetServer, lan: PersonalListener, domain: string, server: typeof WebSocketServer);
    /** Read the signed preference without creating a route, listener, store or any replacement material. */
    static inspect(dir: string, identity: PersonalIdentity, revision?: number): Saved | undefined;
    private read;
    private save;
    private interfaces;
    private current;
    private bind;
    restore(): Promise<void>;
    enable(host: string, check: () => void): Promise<void>;
    private retire;
    disable(): Promise<void>;
    close(): Promise<void>;
    routes(): PersonalRoutes;
    status(): {
        vpnAddresses: string[];
        vpnHost?: string;
        vpnPort?: number;
    };
}
export {};
