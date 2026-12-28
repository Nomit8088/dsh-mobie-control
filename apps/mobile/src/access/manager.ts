import type { PersonalKind } from "@dsh-mobile/protocol";
import { inspectInstall } from "../agent/install-inspection.ts";
import { listPersonal, loadBinding } from "../personal/access.ts";
import { pendingBotCount } from "../personal/bot/journal.ts";
import { pendingPersonalCount } from "../personal/operations.ts";
import type { PersonalNative } from "../personal/socket.ts";
import type { AppDependencies } from "../store/deps.ts";
import { moveActive, personalTarget, SWITCH_FAILED, type AccessId, type ActiveRecord } from "./active.ts";
import type { AccessNative } from "./startup.ts";

export interface AccessTarget { id: AccessId; label: string; unavailable?: true }
export class SwitchBlocked extends Error {}
export interface AccessManager {
  current: AccessId;
  list(): Promise<AccessTarget[]>;
  pending(): Promise<number>;
  switchTo(id: AccessId, close?: () => Promise<void>, frozen?: () => void): Promise<boolean>;
}

export type AccessLaunch =
  | { kind: "choose"; hasPreset: boolean; hasManaged: boolean; access: AccessManager }
  | { kind: "personal"; personalKind: PersonalKind; keyRef: string; unavailable: boolean; access: AccessManager }
  | { kind: "reload"; failed?: boolean };

/** Native retireAccess owns the final shutdown check. Do not invoke any account retirement hooks here. */
export function pauseManaged(deps: AppDependencies, stopNetwork: () => void) {
  deps.platformAccount?.bumpConnection();
  deps.platformAccount?.bumpTask();
  stopNetwork();
  deps.platformPush?.setForeground(false);
  deps.platformBackground?.setForeground(false);
  deps.platformOverlay?.setForeground(false);
  deps.platformOverlay?.setBackgroundRetention(false);
  deps.platformComputers?.setForeground(false);
  deps.platformComputers?.setBackgroundRetention(false);
  deps.platformBusiness?.setForeground(false);
  deps.platformBackground?.invalidate();
  deps.platformBusiness?.invalidateConnections();
  deps.botStore?.setForeground(false);
  deps.botStore?.closeBot();
}

export function managedPending(deps: AppDependencies) {
  const business = deps.platformBusiness?.getSnapshot();
  const bot = deps.botStore?.getSnapshot().active;
  const uncertain = Object.values(business?.pendingSettlements ?? {}).filter(row =>
    ["submitting", "submitted", "queued", "closed-unconfirmed"].includes(row.status));
  return (business?.sessions?.filter(row => row.running).length ?? 0) + uncertain.length
    + Number(!!deps.platformBusiness?.getPendingCompaction?.())
    + Number(!!(bot?.inFlightRequest || bot?.streaming || bot?.turnRecovery)) + Number(!!bot?.actionUncertain);
}

export async function checkPersonalTarget(native: PersonalNative, keyRef: string, kind: PersonalKind) {
  if (!/^[a-f0-9]{32}$/.test(keyRef)) throw new Error(SWITCH_FAILED);
  const binding = await loadBinding(native, keyRef);
  const device = await native.getPersonalIdentity(keyRef);
  if (binding.kind !== kind || device.keyRef !== keyRef || device.publicKeyB64url !== binding.deviceKey) {
    throw new Error(SWITCH_FAILED);
  }
}

/** Capabilities are bound to one exact revision. A late callback cannot leave a newer environment. */
export function createAccessManager(native: AccessNative & PersonalNative, record: ActiveRecord | null, hasManaged: boolean,
  managed?: { deps: AppDependencies; close(): Promise<void> }): AccessManager {
  const current = record?.activeId ?? null;
  let switching = false;
  return {
    current,
    async list() {
      const targets: AccessTarget[] = [];
      if (hasManaged) targets.push({ id: "managed", label: "原托管平台" });
      const { bindings, unavailable } = await listPersonal(native);
      for (const b of bindings) {
        const kind = b.kind === "bot" ? "Bot" : "电脑";
        targets.push({ id: `${b.kind}:${b.keyRef}`, label: `${kind} · ${b.name} · ${b.bindingId.slice(-6)}${b.revoked ? "（已撤权，点此移除）" : ""}` });
      }
      if (unavailable) targets.push({ id: null, unavailable: true, label: `有 ${unavailable} 条个人绑定无法核实。请解锁后重试，原记录已保留。` });
      return targets;
    },
    async pending() {
      if (managed) return managedPending(managed.deps);
      const target = personalTarget(current);
      if (!target) return 0;
      return (target.personalKind === "bot" ? pendingBotCount : pendingPersonalCount)(native, target.keyRef);
    },
    async switchTo(id, close, frozen) {
      if (switching) throw new Error(SWITCH_FAILED);
      if (current === id) return false;
      switching = true;
      try {
        const target = personalTarget(id);
        if (target) await checkPersonalTarget(native, target.keyRef, target.personalKind);
        const inspected = await inspectInstall(native);
        if ((inspected.state !== "absent" && inspected.state !== "managed")
          || JSON.stringify(inspected.active ?? null) !== JSON.stringify(record)
          || (id === "managed" && !hasManaged) || hasManaged !== (inspected.state === "managed")) throw new Error(SWITCH_FAILED);
        if (managed && !await managed.deps.platformAccount?.prepareAccessSwitch()) {
          throw new SwitchBlocked("原平台登录状态仍待核实，请在原平台恢复连接后重试。");
        }
      } catch (error) {
        switching = false;
        throw error instanceof SwitchBlocked ? error : new SwitchBlocked("无法核实原连接或目标设备。请解锁手机并重新检查连接列表。");
      }
      return moveActive(native, record, id, async () => {
        frozen?.();
        if (managed) await managed.close();
        else if (close) await close();
      });
    },
  };
}
