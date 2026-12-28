import { bootstrapTrust, isPublicPlatformOrigin, platformCanonicalJson, platformExact, type TrustState } from "@dsh-mobile/protocol";
import {
  ACCESS_KEY, inspectInstall, isIssuer, readAccountSnapshot, type AccessIndex, type InstallReader, type PlatformSource,
} from "../agent/install-inspection.ts";
import { PLATFORM_TRUST_STORAGE_KEY, safeJson } from "../agent/platform-account-wire.ts";
import { platformEd25519Verify } from "../agent/platform-verify.ts";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { personalTarget, type ActiveRecord, type SwitchNative } from "./active.ts";

export interface AccessNative extends InstallReader, SwitchNative {
  readPlatformPreset(): Promise<string | null>;
  probePlatformTrust(origin: string): Promise<string>;
}

export type ManagedSelection = { kind: "preset" } | ({ kind: "manual" } & PlatformSource);
export class PlatformSetupError extends Error {}
export interface AccessChoice { kind: "choose"; hasPreset: boolean; hasManaged?: boolean; active?: ActiveRecord }
interface PersonalPlan { kind: "personal"; personalKind: "workbench" | "bot"; keyRef: string; active: ActiveRecord; hasManaged: boolean }
interface RecoveryPlan { kind: "recover"; active: ActiveRecord }
interface ManagedPlan {
  kind: "managed";
  source: PlatformSource;
  identity?: DeviceIdentity;
  index: AccessIndex | null;
  stageLegacySource?: true;
  active?: ActiveRecord;
}
const invalid = "平台配置异常，已保留原数据。请核对原平台来源或安装可信修复包。";
export const DEVICE_UNAVAILABLE = "暂时无法读取此设备身份，请解锁设备后重试。";

async function readPreset(native: AccessNative): Promise<PlatformSource | null> {
  try {
    const raw = await native.readPlatformPreset();
    const value = safeJson(raw ?? "");
    // The build writes compact JSON. A second field with the same name must not silently win.
    if (raw !== JSON.stringify(value)) throw new Error(invalid);
    if (platformExact(value, { schema: v => v === 1, kind: v => v === "none" })) return null;
    if (platformExact(value, { schema: v => v === 1, kind: v => v === "managed", origin: isPublicPlatformOrigin, issuer: isIssuer })) {
      const { origin, issuer } = value as PlatformSource;
      return { origin, issuer };
    }
  } catch { /* Do not forward native or parser errors. */ }
  throw new Error(invalid);
}

async function checkedInstall(native: AccessNative) {
  const install = await inspectInstall(native);
  if (install.state === "unavailable") throw new Error(DEVICE_UNAVAILABLE);
  if (install.state === "ambiguous") throw new Error(invalid);
  return install;
}

function newIndex(source: PlatformSource, initialTrust: TrustState | null): AccessIndex {
  return { schema: 1, activeId: null, revision: 0, deviceId: null, initialTrust,
    profile: { kind: "managed", profileId: "managed", displayName: "已有平台", createdAt: Date.now(), sourceRef: source } };
}

export async function readAccess(native: AccessNative, selection?: ManagedSelection): Promise<AccessChoice | ManagedPlan | PersonalPlan | RecoveryPlan> {
  const install = await checkedInstall(native);
  const preset = await readPreset(native);
  const { active } = install;
  if (active) {
    if (selection && (active.intent || active.activeId !== null)) throw new Error(invalid);
    if (install.state === "retiring" && (active.intent || active.activeId !== "managed")) throw new Error(invalid);
    const hasManaged = install.state !== "absent";
    if (!hasManaged && [active.activeId, active.intent?.fromId, active.intent?.toId].includes("managed")) throw new Error(invalid);
    if (active.intent) return { kind: "recover", active };
    const target = personalTarget(active.activeId);
    if (target) return { kind: "personal", ...target, active, hasManaged };
    if (active.activeId === null && !selection) return { kind: "choose", hasPreset: !!preset, hasManaged, active };
  }
  if (install.state !== "absent") {
    if (selection) throw new Error(invalid);
    // The authenticated local authority always wins over a different replacement package.
    if (install.loginOnly && install.identity) {
      // Retirement can remove the only surviving copy of the origin before the first successful boot.
      const index = { ...newIndex(install.source, null), deviceId: install.identity.deviceId };
      return { kind: "managed", source: install.source, identity: install.identity, index, active, stageLegacySource: true };
    }
    return { kind: "managed", source: install.source, identity: install.identity, index: install.index, active };
  }
  if (!selection) return { kind: "choose", hasPreset: !!preset };
  if (selection.kind === "preset" && preset) return { kind: "managed", source: preset, index: newIndex(preset, null), active };
  if (selection.kind !== "manual" || preset) throw new Error(invalid);
  const { origin, issuer } = selection;
  if (!isPublicPlatformOrigin(origin) || !isIssuer(issuer)) throw new PlatformSetupError("请填写完整的公网 HTTPS 平台地址和平台标识。");
  let body: string;
  try {
    body = await native.probePlatformTrust(origin);
  } catch {
    throw new PlatformSetupError("平台暂不可用，请检查网络和平台地址后重试。");
  }
  const trust = bootstrapTrust(safeJson(body), { issuer, verify: platformEd25519Verify });
  if (!trust.ok) throw new PlatformSetupError("无法验证平台，请向部署方核对地址和平台标识。");
  const latest = await checkedInstall(native);
  if (latest.state !== "absent" || JSON.stringify(latest.active) !== JSON.stringify(active)) throw new Error(invalid);
  return { kind: "managed", source: { origin, issuer }, index: newIndex({ origin, issuer }, trust.value), active };
}

async function saveIndex(store: KeyValueStore, index: AccessIndex) {
  const raw = platformCanonicalJson(index);
  await store.set(ACCESS_KEY, raw);
  if (await store.get(ACCESS_KEY) !== raw) throw new Error(DEVICE_UNAVAILABLE);
}

export async function stageProfile(plan: ManagedPlan, store: KeyValueStore) {
  const { index, identity } = plan;
  const existing = await store.get(ACCESS_KEY);
  if (existing === null && index?.activeId === null && !identity) await saveIndex(store, index);
  else if (existing !== (index && platformCanonicalJson(index))) throw new Error(invalid);
}

/** Only an explicit, verified first choice may stage a profile and create a device key. */
export async function prepareAccess(plan: ManagedPlan, crypto: DeviceCrypto, store: KeyValueStore): Promise<DeviceIdentity> {
  const { index, source, identity } = plan;
  if (!identity && (plan.stageLegacySource || index?.deviceId)) throw new Error(DEVICE_UNAVAILABLE);
  if (!plan.stageLegacySource) await stageProfile(plan, store);
  const device = identity ? await crypto.getIdentity() : await crypto.ensureIdentity();
  if (!device || (identity && (identity.deviceId !== device.deviceId || identity.publicKeyB64url !== device.publicKeyB64url))) {
    throw new Error(DEVICE_UNAVAILABLE);
  }
  if (plan.stageLegacySource) {
    if (!index || index.deviceId !== device.deviceId || index.activeId !== null || index.revision !== 0 || index.initialTrust !== null
      || index.profile.sourceRef.origin !== source.origin || index.profile.sourceRef.issuer !== source.issuer) throw new Error(invalid);
    const records = await readAccountSnapshot(device, store, source.origin, source.issuer);
    if (records[ACCESS_KEY] !== undefined || records[PLATFORM_TRUST_STORAGE_KEY] !== undefined) throw new Error(invalid);
    await saveIndex(store, index);
  }
  if (index?.initialTrust) {
    const trust = platformCanonicalJson({ platformOrigin: source.origin, platformId: source.issuer, trust: index.initialTrust });
    const stored = await store.get(PLATFORM_TRUST_STORAGE_KEY);
    if (stored === null) await store.set(PLATFORM_TRUST_STORAGE_KEY, trust);
    else if (stored !== trust) throw new Error(invalid);
  }
  return device;
}

/** Only successful managed initialization can activate the index, including a staged legacy source. */
export async function commitAccess(plan: ManagedPlan, device: DeviceIdentity, store: KeyValueStore) {
  const prior = plan.index;
  if (await store.get(ACCESS_KEY) !== (prior && platformCanonicalJson(prior))) throw new Error(invalid);
  if (prior?.activeId) return;
  const index = prior ?? newIndex(plan.source, null);
  await saveIndex(store, { ...index, activeId: index.profile.profileId, revision: index.revision + 1, deviceId: device.deviceId, initialTrust: null });
}
