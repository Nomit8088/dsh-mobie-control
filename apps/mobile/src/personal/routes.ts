import {
  isPersonalId, isPersonalVpnHost, parsePersonalEndpoint, parsePersonalInvite, parsePersonalRoutes,
  personalRoutesText, platformExact, type PersonalIdentity, type PersonalRoute,
} from "@dsh-mobile/protocol";
import type { PersonalBinding, PersonalClient } from "./access.ts";
import type { PersonalNative } from "./socket.ts";

type Vpn = PersonalRoute & { kind: "systemVpn"; routeRev: number; keyRef: string };
type Change = Omit<PersonalIdentity, "kind"> & {
  kind: "addressChange"; targetKind: PersonalIdentity["kind"]; keyRef: string; bindingId: string; original: string; endpoint: string; expiresAt: number;
};
export type RouteSelection = { kind: "lan"; keyRef: string } | Vpn | Change;

const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const same = (a: PersonalRoute, b: PersonalRoute) => a.kind === b.kind && a.routeId === b.routeId && a.host === b.host && a.port === b.port;
const unavailable = () => new Error("capability/unavailable");

export async function readSavedVpn(native: PersonalNative, keyRef: string): Promise<Vpn | null> {
  if (!native.getPersonalRoute || !native.preparePersonalVpnRoute) return null;
  const json = await native.getPersonalRoute(keyRef);
  if (json === null) return null;
  const row = JSON.parse(json);
  if (JSON.stringify(row) !== json || !platformExact(row, {
    kind: v => v === "systemVpn", routeId: isPersonalId, routeRev: positive,
    host: h => typeof h === "string" && isPersonalVpnHost(h), port: p => positive(p) && Number(p) <= 65535,
  })) throw new Error("storage/unavailable");
  return Object.freeze({ ...row, keyRef });
}

async function loadChoices(client: PersonalClient, check: () => void, minRevision = 0) {
  const { binding, native, connectionId } = client;
  if (!client.supports("personal/routes/get") || !native.savePersonalRoute || !native.getPersonalRoute || !native.preparePersonalVpnRoute) {
    throw unavailable();
  }
  check();
  const result = parsePersonalRoutes(await client.read("personal/routes/get", {}), binding.targetId, minRevision);
  check();
  if (!result) throw new Error("protocol/bad-frame");
  const text = personalRoutesText({ ...binding, connectionId }, result);
  if (!await native.verifyText(binding.signKey, text, result.proof)) throw new Error("auth/invalid");
  check();
  // Local selection may change while the target replies or its signature is being verified.
  const stored = await readSavedVpn(native, binding.keyRef);
  check();
  if (stored && stored.routeRev > result.routeRev) throw new Error("ERR_PERSONAL_STALE");
  const routes = result.routes.filter(r => r.kind === "systemVpn").map(r => Object.freeze(r));
  if (stored?.routeRev === result.routeRev && !routes.some(r => same(r, stored))) throw new Error("auth/invalid");
  return { routes, stored, result, text };
}

/** Recheck on the original connection, before writing a choice or giving up a working route. */
export async function signedVpnChoices(client: PersonalClient, checkPage?: () => void) {
  const { binding, native, connectionId } = client;
  const check = () => {
    client.check();
    checkPage?.();
    if (client.binding !== binding || client.connectionId !== connectionId) throw new Error("ERR_PERSONAL_STALE");
  };
  const { routes, stored, result, text } = await loadChoices(client, check);
  let expected = stored;
  async function refresh() {
    const latest = await loadChoices(client, check, result.routeRev);
    check();
    if (latest.text !== text || (expected ? !latest.stored || !same(expected, latest.stored)
      || expected.routeRev !== latest.stored.routeRev : latest.stored !== null)) throw new Error("ERR_PERSONAL_STALE");
    return latest.result.proof;
  }
  return {
    routes: Object.freeze(routes), saved: stored?.routeRev === result.routeRev ? stored : null,
    async save(routeId: string): Promise<Vpn> {
      const chosen = routes.find(route => route.routeId === routeId);
      if (!chosen || !native.savePersonalRoute) throw unavailable();
      const proof = await refresh();
      check();
      await native.savePersonalRoute(binding.keyRef, text, proof, routeId);
      check();
      const saved = await readSavedVpn(native, binding.keyRef);
      check();
      if (!saved || saved.routeRev !== result.routeRev || !same(saved, chosen)) throw new Error("storage/unavailable");
      expected = saved;
      return saved;
    },
    async confirm(selection: Vpn) {
      if (selection !== expected || selection.routeRev !== result.routeRev) throw new Error("ERR_PERSONAL_STALE");
      await refresh();
      check();
    },
  };
}

/** Discard the invitation secret. This is a challenge with the existing key, never a second pairing. */
export function addressChange(binding: PersonalBinding, qr: string): Change {
  const invite = parsePersonalInvite(qr, binding.kind);
  if (!invite) throw new Error("pair/invalid");
  const { kind, targetId, signKey, pin, keyRef, bindingId, endpoint: original } = binding;
  if (invite.kind !== kind || invite.targetId !== targetId || invite.signKey !== signKey || invite.pin !== pin) {
    throw new Error("auth/invalid");
  }
  if (invite.endpoint === original) throw new Error("route/unchanged");
  return Object.freeze({ kind: "addressChange", targetKind: kind, keyRef, bindingId, targetId, signKey, pin, original,
    endpoint: invite.endpoint, expiresAt: invite.expiresAt });
}

export async function prepareSelectedRoute(native: PersonalNative, binding: PersonalBinding, selection: RouteSelection, check: () => void) {
  const { keyRef, kind, targetId, signKey, pin } = binding;
  if (selection.keyRef !== keyRef) throw new Error("auth/invalid");
  if (selection.kind === "lan") return native.preparePersonalRoute(keyRef, null);
  if (selection.kind === "systemVpn") {
    if (!native.preparePersonalVpnRoute) throw unavailable();
    const saved = await readSavedVpn(native, keyRef);
    check();
    if (!saved || !same(selection, saved) || saved.routeRev !== selection.routeRev) throw new Error("ERR_PERSONAL_STALE");
    return native.preparePersonalVpnRoute(keyRef, saved.routeId, saved.routeRev);
  }
  if (selection.kind !== "addressChange" || !native.preparePersonalAddressChange) throw unavailable();
  if (selection.targetKind !== kind || selection.targetId !== targetId || selection.signKey !== signKey || selection.pin !== pin
    || selection.bindingId !== binding.bindingId || selection.original !== binding.endpoint
    || !parsePersonalEndpoint(selection.endpoint)) throw new Error("auth/invalid");
  if (!positive(selection.expiresAt) || selection.expiresAt <= Date.now()) throw new Error("pair/expired");
  return native.preparePersonalAddressChange(keyRef, kind, targetId, signKey, pin, selection.endpoint);
}
