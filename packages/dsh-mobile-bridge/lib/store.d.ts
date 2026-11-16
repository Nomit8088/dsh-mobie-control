import { nowMs, type SignedBindingCertificate, type Ed25519Identity, type AccountOwner } from "@dsh-mobile/protocol";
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
export interface StoredDevice {
    deviceId: string;
    publicKey: string;
    name?: string;
    platform?: string;
    appVersion?: string;
    createdAt: number;
    revokedAt?: number;
}
export interface StoredBinding {
    bindingId: string;
    deviceId: string;
    hostId: string;
    role: "operator";
    authEpoch: number;
    certificateExpiresAt: number;
    authMode: "host-local";
    /** Assigned by the local instance owner, never by a phone or network identity. */
    accountId: string;
    policyRevision: number;
    createdAt: number;
    revokedAt?: number;
}
export type PairingState = "available" | "claiming" | "claimed" | "expired";
export interface StoredPairing {
    codeHash: string;
    state: PairingState;
    createdAt: number;
    expiresAt: number;
    claimId?: string;
    devicePubKey?: string;
    deviceId?: string;
    bindingId?: string;
    claimedAt?: number;
    certificate?: SignedBindingCertificate;
    /** Owner and policy frozen when this one-time code was issued. */
    accountId: string;
    policyRevision: number;
}
export interface StoreData {
    version: typeof STORE_VERSION;
    host: StoredHost;
    tls: StoredTls;
    /** Absent only in a fresh, closed-to-business instance awaiting local setup. */
    owner?: AccountOwner;
    devices: Record<string, StoredDevice>;
    bindings: Record<string, StoredBinding>;
    pairings: Record<string, StoredPairing>;
    hostBootCount: number;
    /**
     * Bridge-owned manual session order per container (docs/shared/protocol.md §5.8.4),
     * keyed by workspaceId or the `__ungrouped__` sentinel, and holding the
     * complete membership order the user dragged into place.
     *
     * DSH's own list is ordered by `updatedAt` and `WorkspaceView.sessionIds`
     * supplies membership rather than display order, so the phone's drag order has
     * no host-side home and lives here instead. Absent in stores written before
     * this feature; readers treat a missing map as "no manual order anywhere".
     * Authorization generation resets preserve this user-owned data.
     */
    manualOrders?: Record<string, string[]>;
    /**
     * Device tool grants (protocol §5.12.4), keyed by grant id. The bridge is
     * the authorization authority: the phone's `device/capabilities` report is
     * advisory and cross-checked against this table. Absent in stores written
     * before the device channel existed — readers treat it as "no grants".
     */
    deviceGrants?: Record<string, StoredDeviceGrant>;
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
