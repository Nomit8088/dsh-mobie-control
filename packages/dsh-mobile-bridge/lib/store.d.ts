import { nowMs, type Ed25519Identity } from "@dsh-mobile/protocol";
import type { TlsMaterial } from "./types.ts";
export declare const STORE_VERSION = 3;
export interface StoredHost {
    hostId: string;
    hostName: string;
    publicKey: string;
    privateKey: string;
    createdAt: number;
}
export type StoredTls = TlsMaterial;
export interface StoreData {
    version: typeof STORE_VERSION;
    host: StoredHost;
    tls: StoredTls;
    hostBootCount: number;
    /**
     * Bridge-owned manual session order per container (docs/shared/protocol.md §5.8.4),
     * keyed by workspaceId or the `__ungrouped__` sentinel.
     */
    manualOrders?: Record<string, string[]>;
    /** Device tool grants (protocol §5.12.4), keyed by grant id. */
    deviceGrants?: Record<string, StoredDeviceGrant>;
    /** Legacy fields tolerated when reading existing host bridge-state.json files. */
    owner?: unknown;
    devices?: Record<string, unknown>;
    bindings?: Record<string, unknown>;
    pairings?: Record<string, unknown>;
}
/** One user-issued device scope authorization (bridge-side truth). */
export interface StoredDeviceGrant {
    grantId: string;
    bindingId: string;
    deviceId: string;
    /** Tool class, e.g. `fs.read`, `media.search`, `calendar.read`. */
    toolId: string;
    /** Scope expression, e.g. `fs.read:/DCIM`. */
    scope: string;
    grantedAt: number;
    /** Absent = until revoked. */
    expiresAt?: number;
    grantedBy: "phone" | "desktop";
    /** Grant is void once the binding's epoch moves past this value. */
    authEpoch: number;
}
export interface StoreOptions {
    dataDir: string;
}
export declare class BridgeStore {
    readonly dataDir: string;
    readonly filePath: string;
    private data;
    private chain;
    constructor(options: StoreOptions);
    load(): Promise<StoreData>;
    /** Create a fresh store file when absent. */
    initialize(data: StoreData): Promise<void>;
    get current(): StoreData;
    /** Serialize one read-modify-write mutation and flush atomically. */
    mutate<T>(mutator: (data: StoreData) => T): Promise<T>;
    flush(): Promise<void>;
    private writeData;
}
export declare function identityFromStored(host: StoredHost): Ed25519Identity;
export declare function storedIdentity(publicKey: Uint8Array, privateKey: Uint8Array): {
    publicKey: string;
    privateKey: string;
};
export declare function newStoreData(input: {
    host: StoredHost;
    tls: StoredTls;
}): StoreData;
export declare function touchHostBoot(data: StoreData): number;
export { nowMs };
