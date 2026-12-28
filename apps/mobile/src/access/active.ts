import { platformExact, platformInteger, type PersonalKind } from "@dsh-mobile/protocol";

/** This record is independent from the original, sealed managed profile and each personal binding. */
export const ACTIVE_KEY = "cetus.active.v1";
export type AccessId = "managed" | `${PersonalKind}:${string}` | null;
type SwitchIntent = { fromId: AccessId; toId: AccessId; expectedRevision: number; phase: "freezing" | "retired" | "activated" };
export type ActiveRecord = { schema: 1; activeId: AccessId; revision: number; intent: SwitchIntent | null };
export interface SwitchNative {
  compareAndSetActive(expectedRaw: string | null, nextRaw: string): Promise<void>;
  retireAccess(raw: string): Promise<void>;
}
export const SWITCH_FAILED = "切换尚未完成，已保留原数据。请重新打开应用核对连接。";
const isId = (v: unknown) => v === null || v === "managed" || typeof v === "string" && /^(workbench|bot):[0-9a-f]{32}$/.test(v);

export function personalTarget(id: AccessId) {
  if (id === null || id === "managed") return null;
  if (!isId(id)) throw new Error(SWITCH_FAILED);
  const personalKind: PersonalKind = id.startsWith("bot:") ? "bot" : "workbench";
  return { personalKind, keyRef: id.slice(personalKind.length + 1) };
}

export function parseActive(raw: string): ActiveRecord {
  const value = JSON.parse(raw) as ActiveRecord;
  if (JSON.stringify(value) !== raw || !platformExact(value, {
    schema: v => v === 1, activeId: isId, revision: platformInteger,
    intent: p => p === null || platformExact(p, { fromId: isId, toId: isId, expectedRevision: platformInteger,
      phase: v => v === "freezing" || v === "retired" || v === "activated" }),
  })) throw new Error(SWITCH_FAILED);
  const { activeId, revision, intent } = value;
  if (revision === 0 && activeId !== null) throw new Error(SWITCH_FAILED);
  if (intent) {
    const activated = intent.phase === "activated";
    if (intent.fromId === intent.toId || intent.expectedRevision === Number.MAX_SAFE_INTEGER
      || activeId !== (activated ? intent.toId : intent.fromId)
      || revision !== intent.expectedRevision + Number(activated)) throw new Error(SWITCH_FAILED);
  }
  return value;
}

async function commit(native: SwitchNative, before: ActiveRecord | null, after: ActiveRecord) {
  await native.compareAndSetActive(before && JSON.stringify(before), JSON.stringify(after));
  return after;
}

export function initializeManaged(native: SwitchNative) {
  return commit(native, null, { schema: 1, activeId: "managed", revision: 1, intent: null });
}

/** On restart even a retired intent needs positive native evidence that no old transport survived. */
export async function recoverActive(native: SwitchNative, record: ActiveRecord) {
  const intent = record.intent;
  if (!intent) throw new Error(SWITCH_FAILED);
  await native.retireAccess(JSON.stringify(record));
  if (intent.phase === "freezing") {
    record = await commit(native, record, { ...record, intent: { ...intent, phase: "retired" } });
  }
  if (intent.phase !== "activated") {
    record = await commit(native, record, { ...record, activeId: intent.toId, revision: intent.expectedRevision + 1,
      intent: { ...intent, phase: "activated" } });
  }
  await commit(native, record, { ...record, intent: null });
}

/** true means this JS instance is permanently frozen. Only a new runtime may open the destination. */
export async function moveActive(native: SwitchNative, current: ActiveRecord | null, toId: AccessId, stop: () => void | Promise<void>) {
  const fromId = current?.activeId ?? null;
  const revision = current?.revision ?? 0;
  if (current?.intent || !isId(toId)) throw new Error(SWITCH_FAILED);
  if (fromId === toId) return false;
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error(SWITCH_FAILED);
  const frozen = await commit(native, current, { schema: 1, activeId: fromId, revision,
    intent: { fromId, toId, expectedRevision: revision, phase: "freezing" } });
  try {
    await stop();
  } catch {
    await native.retireAccess(JSON.stringify(frozen));
    throw new Error(SWITCH_FAILED);
  }
  await recoverActive(native, frozen);
  return true;
}
