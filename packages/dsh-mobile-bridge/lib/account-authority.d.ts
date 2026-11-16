/** Local exclusive-owner authority. Network and client account claims confer no rights. */
import { type AccountContext, type AccountOwner } from "@dsh-mobile/protocol";
import type { BridgeStore, StoreData, StoredBinding, StoredDevice } from "./store.ts";
export declare function requireInstanceOwner(data: StoreData): AccountOwner;
export declare function accountContextFor(data: StoreData, binding: StoredBinding, device: StoredDevice): AccountContext;
export declare class AccountAuthority {
    private readonly store;
    private readonly now;
    constructor(store: BridgeStore, now?: () => number);
    status(): {
        hostId: string;
        mode: "exclusive-owner";
        initialized: boolean;
        owner?: AccountOwner;
    };
    /** Authenticated local owner explicitly creates an ID, or confirms an existing one. */
    initialize(raw: unknown): Promise<AccountOwner>;
}
