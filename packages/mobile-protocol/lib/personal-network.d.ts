import type { WebSocketServer } from 'ws';
import { type PersonalIdentity, type PersonalKind } from './personal-access.ts';
import { PersonalStore } from './personal-store.ts';
import { type PersonalRoute } from './personal-routes.ts';
import type { PersonalTargetServer } from './personal-target.ts';
type Tls = {
    certPem: string;
    keyPem: string;
};
export interface PersonalKeys {
    identity: PersonalIdentity;
    ownerRef: string;
    tls: Tls;
    store: PersonalStore;
    sign(text: string): string;
}
export declare function writePersonalFile(file: string, value: string): void;
/** Verify existing material without minting keys, returning credentials or opening the recovery path. */
export declare function inspectPersonalIdentity(dir: string, kind: PersonalKind): {
    identity: PersonalIdentity;
    ownerRef: string;
};
/** Directory creation is the only enrollment point. A partial or damaged installation never generates replacement keys. */
export declare function personalKeys(dir: string, kind: PersonalKind, generate: () => Promise<Tls>): Promise<PersonalKeys>;
export declare function personalInterfaces(kind?: PersonalRoute['kind']): {
    host: string;
    fingerprint: string;
}[];
type ListenerOptions = {
    keys: PersonalKeys;
    target: PersonalTargetServer;
    host: string;
    port: number;
    WebSocketServer: typeof WebSocketServer;
    kind?: PersonalRoute['kind'];
    lost?: () => void;
};
export interface PersonalListener {
    host: string;
    port: number;
    endpoint: string;
    fingerprint: string;
    close(): Promise<void>;
}
export declare function listenPersonal(options: ListenerOptions): Promise<PersonalListener>;
export {};
