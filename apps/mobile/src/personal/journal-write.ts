import { utf8, type PersonalStatus } from "@dsh-mobile/protocol";
import type { PersonalClient } from "./access.ts";

const unavailable = () => new Error("storage/unavailable");

/** Called inside the journal's serial section, after checking the original row and scope. */
export async function writeJournalRow<T extends { status: PersonalStatus; updatedAt: number; grantRev: number }>(
  client: PersonalClient, key: "operations" | "bot-operations", rows: T[], index: number, row: T, check: () => void,
): Promise<T> {
  const { native, binding, connectionId } = client;
  const { keyRef, targetId, bindingId } = binding;
  const current = () => {
    check();
    if (client.connectionId !== connectionId || client.binding !== binding || binding.keyRef !== keyRef
      || binding.targetId !== targetId || binding.bindingId !== bindingId || binding.grantRev !== row.grantRev) {
      throw new Error("permission/denied");
    }
  };
  const fresh = index < 0;
  const at = fresh ? rows.length : index;
  rows[at] = row;
  const raw = JSON.stringify({ schema: 1, rows });
  if (utf8(raw).length > 1024 * 1024 - (fresh ? 4096 : 0)) throw unavailable();
  current();
  let observed: string | null;
  try {
    await native.personalStorageSet(keyRef, key, raw);
    observed = await native.personalStorageGet(keyRef, key);
  } catch {
    // Native storage may have committed before returning an error. Never retry the business write.
    current();
    observed = await native.personalStorageGet(keyRef, key);
    current();
    if (observed !== raw) throw unavailable();
    if (!fresh) return row;

    // Only this live reservation can prove dispatch has not started. A cold reader cannot.
    const unsent = { ...row, status: "not_dispatched" as const, updatedAt: Date.now() };
    rows[at] = unsent;
    const cancelled = JSON.stringify({ schema: 1, rows });
    await native.personalStorageSet(keyRef, key, cancelled);
    if (await native.personalStorageGet(keyRef, key) !== cancelled) throw unavailable();
    current();
    return unsent;
  }
  current();
  if (observed !== raw) throw unavailable();
  return row;
}
