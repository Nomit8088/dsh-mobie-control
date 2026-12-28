import {
  isPersonalId, isPersonalKey, isPersonalKind, isPersonalName, isPersonalWrite, parsePersonalEndpoint, parsePersonalInvite,
  PERSONAL_METHODS, personalConnectTranscript, personalPairTranscript, personalProofText, personalShortCode, platformExact,
  type PersonalConnectOpen, type PersonalDecision, type PersonalIdentity, type PersonalKind, type PersonalMethod,
  type PersonalPairOpen, type PersonalRpc, type PersonalWrite,
} from "@dsh-mobile/protocol";
import { PersonalSocket, type PersonalCallbacks, type PersonalNative } from "./socket.ts";
import { prepareSelectedRoute, type RouteSelection } from "./routes.ts";
import { watchRemoval } from "./removal.ts";

export interface PersonalBinding extends PersonalIdentity {
  keyRef: string; endpoint: string; bindingId: string; deviceKey: string;
  name: string; scopeHash: string; grantRev: number | null;
}

export type PairPrompt = { shortCode: string; bindingId: string; expiresAt: number };

export async function loadBinding(native: PersonalNative, keyRef: string): Promise<PersonalBinding> {
  const json = await native.getPersonalBinding(keyRef);
  if (!json) throw new Error("storage/unavailable");
  const binding: PersonalBinding = JSON.parse(json);
  if (!platformExact(binding, { keyRef: v => v === keyRef, kind: isPersonalKind, targetId: isPersonalId,
    signKey: isPersonalKey, pin: isPersonalKey, endpoint: v => !!parsePersonalEndpoint(v), bindingId: isPersonalId,
    deviceKey: isPersonalKey, name: isPersonalName, scopeHash: isPersonalKey,
    grantRev: v => v === null || (typeof v === "number" && Number.isSafeInteger(v) && v > 0) })) throw new Error("storage/unavailable");
  return binding;
}

/** One unreadable record must neither erase its presence nor hide other, independently verified devices. */
export async function listPersonal(native: PersonalNative, kind?: PersonalKind) {
  const keys = await native.listPersonalBindings();
  if (!Array.isArray(keys)) throw new Error("storage/unavailable");
  const bindings: (PersonalBinding & { revoked: boolean })[] = [];
  let unavailable = 0;
  for (const ref of new Set(keys)) {
    if (typeof ref !== "string" || !/^[a-f0-9]{32}$/.test(ref)) { unavailable++; continue; }
    try {
      const binding = await loadBinding(native, ref);
      const device = await native.getPersonalIdentity(ref);
      if (device.keyRef !== ref || device.publicKeyB64url !== binding.deviceKey) throw new Error("auth/invalid");
      if (kind === undefined || kind === binding.kind) bindings.push({ ...binding, revoked: device.revoked === true });
    } catch { unavailable++; }
  }
  return { bindings, unavailable };
}

async function saveBinding(native: PersonalNative, binding: PersonalBinding) {
  await native.savePersonalBinding(binding.keyRef, JSON.stringify(binding));
  const actual = await loadBinding(native, binding.keyRef);
  if (Object.entries(binding).some(([k, v]) => actual[k as keyof PersonalBinding] !== v)) throw new Error("storage/unavailable");
}

export async function pairPersonal(native: PersonalNative, qr: string, decide: (prompt: PairPrompt) => Promise<PersonalDecision>,
  signal?: AbortSignal, kind: PersonalKind = "workbench"): Promise<PersonalBinding> {
  const invite = parsePersonalInvite(qr, kind);
  if (!invite) throw new Error("pair/invalid");
  const { targetId, signKey, pin, name, endpoint, scopeHash, expiresAt } = invite;
  const socket = new PersonalSocket(native, { signal });
  socket.check();
  const { keyRef, publicKeyB64url: deviceKey } = await native.createPersonalIdentity(kind, targetId, signKey, pin);
  let submitted = false;
  const fresh = () => {
    socket.check();
    if (Date.now() >= expiresAt) throw new Error("pair/expired");
  };
  try {
    fresh();
    const open: PersonalPairOpen = { t: "pair/open", v: 1, kind, targetId, inviteId: invite.inviteId, secret: invite.secret,
      deviceKey, deviceName: "Cetus 手机", phoneNonce: await native.randomBytes(32) };
    await socket.open(keyRef, endpoint);
    fresh();
    const challenge = await socket.exchange(open);
    if (challenge?.t !== "pair/challenge") throw new Error("protocol/bad-frame");
    const transcript = personalPairTranscript(invite, open, challenge);
    if (!await native.verifyText(signKey, personalProofText(transcript), challenge.proof)) throw new Error("auth/invalid");
    fresh();
    const { bindingId } = challenge;
    const binding: PersonalBinding = { keyRef, kind, targetId, signKey, pin, endpoint, bindingId, deviceKey, name, scopeHash, grantRev: null };
    await saveBinding(native, binding);
    fresh();
    const decision = await socket.waitForDecision(expiresAt, () => decide({ shortCode: personalShortCode(transcript), bindingId, expiresAt }));
    fresh();
    if (decision !== "allow" && decision !== "deny") throw new Error("pair/cancelled");
    const consent = { targetProof: challenge.proof, decision };
    const deviceProof = await native.signPersonalText(keyRef, personalProofText(transcript, consent));
    fresh();
    // A failed send can still have committed on the host. Preserve the reserved binding for a fresh challenge.
    submitted = decision === "allow";
    const accepted = await socket.exchange({ t: "pair/confirm", bindingId, decision, proof: deviceProof });
    if (!submitted || accepted?.t !== "pair/accepted" || accepted.bindingId !== bindingId || accepted.scopeHash !== scopeHash) {
      throw new Error("auth/invalid");
    }
    const { proof, ...result } = accepted;
    if (!await native.verifyText(signKey, personalProofText(transcript, consent, { deviceProof, result }), proof)) throw new Error("auth/invalid");
    if (signal?.aborted) throw new Error("pair/cancelled");
    binding.grantRev = result.grantRev;
    await saveBinding(native, binding);
    return binding;
  } finally {
    try { await socket.close(); } finally { if (!submitted) await native.deletePersonalIdentity(keyRef); }
  }
}

export async function connectPersonal(native: PersonalNative, keyRef: string, callbacks: PersonalCallbacks = {}, route?: RouteSelection) {
  const removal = watchRemoval(native, keyRef);
  const socket = new PersonalSocket(native, { ...callbacks, beforeDial() { removal.check(); callbacks.beforeDial?.(); } });
  try {
    const binding = await loadBinding(native, keyRef);
    const { kind, targetId, deviceKey, bindingId, signKey } = binding;
    if (kind !== (callbacks.kind ?? "workbench")) throw new Error("protocol/incompatible");
    if (await removal.pending()) throw new Error("personal/removal-pending");
    const device = await native.getPersonalIdentity(keyRef);
    if (device.keyRef !== keyRef || device.publicKeyB64url !== deviceKey) throw new Error("auth/invalid");
    if (device.revoked === true) throw new Error("auth/binding-revoked");
    const open: PersonalConnectOpen = { t: "connect/open", v: 1, kind, targetId, bindingId,
      phoneNonce: await native.randomBytes(32), caps: [...PERSONAL_METHODS[kind]] };
    await socket.open(keyRef, null, route ? () => prepareSelectedRoute(native, binding, route, () => socket.check()) : undefined);
    removal.check();
    const challenge = await socket.exchange(open);
    if (challenge?.t !== "connect/challenge") throw new Error("protocol/bad-frame");
    const { caps, grantRev, connectionId } = challenge;
    const required = kind === "bot" ? ["bot/thread/list", "bot/turn/status"] : ["session/list/page"];
    if (!caps.includes("personal/operation/get") || !required.every(m => caps.includes(m))) throw new Error("protocol/incompatible");
    const transcript = personalConnectTranscript(binding, deviceKey, open, challenge);
    if (grantRev < (binding.grantRev ?? 1) || !await native.verifyText(signKey, personalProofText(transcript), challenge.proof)) {
      throw new Error("auth/invalid");
    }
    socket.check();
    removal.check();
    const consent = { targetProof: challenge.proof, decision: "allow" as const };
    const deviceProof = await native.signPersonalText(keyRef, personalProofText(transcript, consent));
    removal.check();
    const accepted = await socket.exchange({ t: "connect/prove", connectionId, proof: deviceProof });
    if (accepted?.t !== "connect/accepted" || accepted.connectionId !== connectionId || accepted.grantRev !== grantRev
      || JSON.stringify(accepted.caps) !== JSON.stringify(caps) || accepted.context.kind !== kind || accepted.context.targetId !== targetId
      || (grantRev === (binding.grantRev ?? 1) && accepted.scopeHash !== binding.scopeHash)) throw new Error("auth/invalid");
    const { proof, ...result } = accepted;
    if (!await native.verifyText(signKey, personalProofText(transcript, consent, { deviceProof, result }), proof)) throw new Error("auth/invalid");
    const { context, scopeHash } = accepted;
    socket.check();
    removal.check();
    if (context.kind === "bot" && !context.features.turnStatus) throw new Error("protocol/incompatible");
    if (context.validUntil !== undefined && context.validUntil <= Date.now()) throw new Error("auth/expired");
    const active = { ...binding, grantRev, scopeHash };
    if (binding.grantRev !== grantRev) await saveBinding(native, active);
    removal.check();
    await socket.authorize(context);
    if (route?.kind === "addressChange") {
      const updated = await loadBinding(native, keyRef);
      socket.check();
      if (updated.endpoint !== route.endpoint || Object.entries(active).some(([key, expected]) =>
        key !== "endpoint" && updated[key as keyof PersonalBinding] !== expected)) throw new Error("storage/unavailable");
      active.endpoint = updated.endpoint;
    }
    removal.check();
    const routeKind = route?.kind === "systemVpn" ? "systemVpn" as const : "lan" as const;
    const supports = (method: PersonalMethod) => caps.includes(method) && (context.kind !== "bot" || context.features.modelOptions
      || (method !== "bot/model/options" && method !== "bot/model/set"));
    return {
      native, binding: active, context, caps, connectionId, supports, routeKind,
      check: () => socket.check(), close: () => socket.close(),
      async read<M extends Exclude<PersonalMethod, PersonalWrite>>(method: M, args: PersonalRpc<M>["args"]) {
        if (isPersonalWrite(method) || !supports(method)) throw new Error("capability/unavailable");
        return socket.request(method, args);
      },
      /** @internal Writes require a durable reservation in the appropriate operation journal. */
      async dispatch(req: PersonalRpc<PersonalWrite>) {
        if (!isPersonalWrite(req.method) || !supports(req.method)) throw new Error("capability/unavailable");
        return socket.request(req.method, req.args, req.operationId);
      },
    };
  } catch (error) {
    await socket.close();
    throw error;
  } finally { removal.end(); }
}

export type PersonalClient = Awaited<ReturnType<typeof connectPersonal>>;
