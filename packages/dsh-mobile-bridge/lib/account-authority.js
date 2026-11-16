/** Local exclusive-owner authority. Network and client account claims confer no rights. */
import { ACCOUNT_ACTIONS, BridgeError, b64urlEncode, randomBytes, parseAccountContext, parseAccountOwnerInitializeArgs, } from "@dsh-mobile/protocol";
export function requireInstanceOwner(data) {
    if (data.owner === undefined)
        throw new BridgeError("account/not-initialized", "initialize this instance owner from the local management page before pairing");
    return data.owner;
}
export function accountContextFor(data, binding, device) {
    const owner = requireInstanceOwner(data);
    if (binding.accountId !== owner.accountId)
        throw new BridgeError("account/mismatch", "binding does not belong to this instance owner");
    if (binding.policyRevision !== owner.policyRevision)
        throw new BridgeError("account/policy-changed", "binding policy is no longer current");
    return parseAccountContext({
        version: 1, accountId: owner.accountId, displayName: owner.displayName,
        ownerAccountId: owner.accountId, hostId: data.host.hostId,
        bindingId: binding.bindingId, deviceId: device.deviceId,
        role: binding.role, scope: "instance", policyRevision: owner.policyRevision,
        authEpoch: binding.authEpoch, actions: [...ACCOUNT_ACTIONS],
    });
}
export class AccountAuthority {
    store;
    now;
    constructor(store, now = Date.now) {
        this.store = store;
        this.now = now;
    }
    status() {
        const data = this.store.current;
        return { hostId: data.host.hostId, mode: "exclusive-owner", initialized: data.owner !== undefined,
            ...(data.owner === undefined ? {} : { owner: { ...data.owner } }) };
    }
    /** Authenticated local owner explicitly creates an ID, or confirms an existing one. */
    async initialize(raw) {
        const input = parseAccountOwnerInitializeArgs(raw);
        return this.store.mutate((data) => {
            if (data.host.hostId !== input.hostId)
                throw new BridgeError("account/mismatch", "confirm the exact hostId displayed by this instance");
            if (data.owner !== undefined)
                throw new BridgeError("account/already-initialized", "changing an instance owner requires a separate explicit migration");
            if (Object.keys(data.devices).length > 0 || Object.keys(data.bindings).length > 0 || Object.keys(data.pairings).length > 0 || Object.keys(data.deviceGrants ?? {}).length > 0) {
                throw new BridgeError("account/not-initialized", "owner initialization requires an empty authorization store");
            }
            const owner = {
                accountId: input.accountId ?? "acc_" + b64urlEncode(randomBytes(16)),
                displayName: input.displayName, policyRevision: 1, initializedAt: this.now(),
            };
            data.owner = owner;
            // Do not give a caller a mutable reference into the published store.
            return { ...owner };
        });
    }
}
