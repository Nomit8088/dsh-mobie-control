import { type PersonalIdentity } from './personal-access.ts';
export interface PersonalRoute {
    routeId: string;
    kind: 'lan' | 'systemVpn';
    host: string;
    port: number;
}
export interface PersonalRoutes {
    targetId: string;
    routeRev: number;
    routes: PersonalRoute[];
}
export interface PersonalRoutePeer extends PersonalIdentity {
    bindingId: string;
    grantRev: number;
    connectionId: string;
}
/** Numeric IPv4 only. No DNS, exit nodes, fallback to the managed SOCKS proxy or activation by address. */
export declare const isPersonalVpnHost: (host: string) => boolean;
export declare function parsePersonalRoutes(value: unknown, targetId: string, minRevision: number): (PersonalRoutes & {
    proof: string;
}) | null;
export declare function personalRoutesText(peer: PersonalRoutePeer, result: PersonalRoutes): string;
