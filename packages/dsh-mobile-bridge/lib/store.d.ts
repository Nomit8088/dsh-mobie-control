import { nowMs, type SignedBindingCertificate, type Ed25519Identity } from "@dsh-mobile/protocol";
import type { TlsMaterial } from "./types.ts";
export declare const STORE_VERSION = 1;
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
    authMode: "lan-local";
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
}
export interface StoreData {
    version: typeof STORE_VERSION;
    host: StoredHost;
    tls: StoredTls;
    devices: Record<string, StoredDevice>;
    bindings: Record<string, StoredBinding>;
    pairings: Record<string, StoredPairing>;
    hostBootCount: number;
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
