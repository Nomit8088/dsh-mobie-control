import type { AuthSyncBindingItem } from "@dsh-mobile/protocol";
import type { StoreData } from "./store.ts";
/**
 * Project the durable store onto the binding snapshot the gateway syncs.
 *
 * A binding whose device record is missing can never authenticate — without the
 * device public key no relay proof can verify — so it is left out of the
 * snapshot rather than advertised as dialable. That is a corrupted-store
 * condition and must never be silent: `onMissingDevice` reports every one so an
 * operator can see why a phone cannot reach the relay.
 *
 * Kept pure and exported so the projection is unit-testable; the gateway uplink
 * receives it through the `getSyncBindings` callback.
 */
export declare function buildSyncBindings(data: StoreData | undefined, onMissingDevice?: (bindingId: string, deviceId: string) => void): AuthSyncBindingItem[];
