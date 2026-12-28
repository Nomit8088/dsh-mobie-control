import { b64urlDecode, isPersonalOperationId, isPlatformBase64url, personalHash, platformExact, toHex } from "@dsh-mobile/protocol";
import { loadBinding, type PersonalClient } from "./access.ts";
import type { PersonalNative } from "./socket.ts";

const removing = new Set<string>();
const checking = new Set<{ keyRef: string }>();
const unavailable = () => new Error("storage/unavailable");

/** A removal invalidates only this binding's in-flight reads and connection attempts. */
export function watchRemoval(native: PersonalNative, keyRef: string) {
  const read = { keyRef };
  if (!removing.has(keyRef)) checking.add(read);
  return {
    pending: async () => !checking.has(read) || await native.personalStorageGet(keyRef, "unbind") !== null || !checking.has(read),
    check() { if (!checking.has(read)) throw new Error("personal/removal-pending"); },
    end() { checking.delete(read); },
  };
}

export async function isRemovalPending(native: PersonalNative, keyRef: string) {
  const watch = watchRemoval(native, keyRef);
  try { return await watch.pending(); }
  finally { watch.end(); }
}

/** Called only on explicit confirmation. A previous reservation means local cleanup only. */
export async function removePersonal(native: PersonalNative, keyRef: string, client?: PersonalClient, freeze?: () => void | Promise<void>) {
  if (removing.has(keyRef)) throw new Error("operation/conflict");
  if (client && (client.native !== native || client.binding.keyRef !== keyRef)) throw new Error("auth/invalid");
  client?.check();
  removing.add(keyRef);
  // A read started before this removal can return an obsolete absence even after cleanup finishes.
  for (const read of checking) if (read.keyRef === keyRef) checking.delete(read);
  let closePending = true;
  try {
    await freeze?.();
    const binding = await loadBinding(native, keyRef);
    const device = await native.getPersonalIdentity(keyRef);
    if (device.keyRef !== keyRef || device.publicKeyB64url !== binding.deviceKey
      || client && personalHash(client.binding) !== personalHash(binding)) throw new Error("auth/invalid");
    const method = "personal/device/unbind";
    const args = { expectedRev: binding.grantRev };
    const requestDigest = personalHash({ v: 1, method, resourceId: binding.bindingId, args });
    const scope = personalHash([keyRef, binding.kind, binding.targetId, binding.deviceKey, binding.bindingId, binding.grantRev]);
    const previous = await native.personalStorageGet(keyRef, "unbind");
    let revoked = device.revoked === true;
    if (previous !== null) {
      const row = JSON.parse(previous);
      if (JSON.stringify(row) !== previous || !platformExact(row, { schema: v => v === 1, operationId: isPersonalOperationId,
        scope: v => v === scope, requestDigest: v => v === requestDigest, createdAt: v => Number.isSafeInteger(v) })) throw unavailable();
    } else {
      const random = await native.randomBytes(16);
      if (!isPlatformBase64url(random, 16)) throw unavailable();
      const operationId = toHex(b64urlDecode(random));
      const raw = JSON.stringify({ schema: 1, operationId, scope, requestDigest, createdAt: Date.now() });
      await native.personalStorageSet(keyRef, "unbind", raw);
      if (await native.personalStorageGet(keyRef, "unbind") !== raw) throw unavailable();
      if (!revoked && client?.supports(method) && binding.grantRev !== null) {
        try {
          client.check();
          const value = await client.dispatch({ t: "req", id: operationId, operationId, method, args: { expectedRev: binding.grantRev } });
          revoked = platformExact(value, { state: v => v === "revoked" });
        } catch { /* Losing the final socket response cannot prove a revocation. */ }
      }
    }
    closePending = false;
    await client?.close();
    if (personalHash(await loadBinding(native, keyRef)) !== personalHash(binding)) throw new Error("auth/invalid");
    await native.deletePersonalIdentity(keyRef);
    if ((await native.listPersonalBindings()).includes(keyRef)) throw unavailable();
    return { revoked };
  } finally {
    try { if (closePending) await client?.close(); }
    finally { removing.delete(keyRef); }
  }
}
