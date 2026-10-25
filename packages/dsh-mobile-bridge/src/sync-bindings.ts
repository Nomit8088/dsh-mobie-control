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
export function buildSyncBindings(
  data: StoreData | undefined,
  onMissingDevice?: (bindingId: string, deviceId: string) => void,
): AuthSyncBindingItem[] {
  if (data === undefined) return [];
  const out: AuthSyncBindingItem[] = [];
  for (const binding of Object.values(data.bindings)) {
    const device = data.devices[binding.deviceId];
    // Falsy, not merely `undefined`: a hand-edited or corrupted store can carry
    // `null`, and the inline projection this replaced treated any falsy record as
    // missing — guarding only `undefined` would throw on `device.publicKey`.
    if (!device) {
      onMissingDevice?.(binding.bindingId, binding.deviceId);
      continue;
    }
    out.push({
      bindingId: binding.bindingId,
      deviceId: binding.deviceId,
      devicePubKey: device.publicKey,
      deviceName: device.name ?? undefined,
      role: "operator",
      authEpoch: binding.authEpoch,
      revokedAt: binding.revokedAt,
    });
  }
  return out;
}
