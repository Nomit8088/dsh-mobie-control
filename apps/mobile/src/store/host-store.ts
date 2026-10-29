/**
 * Phone-local host bindings over the already-namespaced secure KeyValueStore.
 * Writes are serialized so index edits and exact-binding patches cannot race.
 */
import { hostHasGateway, type HostBinding, type HostStore } from "../contracts/host.ts";
import type { KeyValueStore } from "../contracts/storage.ts";

const INDEX_KEY = "index";
const CURRENT_KEY = "current";

function hostKey(hostId: string): string { return `h/${hostId}`; }
function isHostBinding(value: unknown): value is HostBinding {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.hostId === "string" && typeof record.hostName === "string" &&
    typeof record.wsUrl === "string" && typeof record.tlsFp === "string" &&
    typeof record.hostPubKey === "string" && typeof record.bindingId === "string" &&
    typeof record.certificate === "object" && record.certificate !== null;
}
function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Preserve local choices across a connection repair, never across identities. */
export function preserveHostPreferences(host: HostBinding, previous: HostBinding | null): HostBinding {
  if (previous?.hostId !== host.hostId || previous.hostPubKey !== host.hostPubKey) return { ...host };
  return {
    ...host,
    hostName: previous.hostName,
    ...(previous.hidden === undefined ? {} : { hidden: previous.hidden }),
    ...(previous.preferredTransport === "lan" || (previous.preferredTransport === "relay" && hostHasGateway(host))
      ? { preferredTransport: previous.preferredTransport } : {}),
  };
}

export function createHostStore(kv: KeyValueStore): HostStore {
  let writes: Promise<unknown> = Promise.resolve();
  function write<T>(operation: () => Promise<T>): Promise<T> {
    const pending = writes.then(operation);
    writes = pending.catch(() => undefined);
    return pending;
  }
  async function readIndex(): Promise<string[]> {
    const parsed = parseJson(await kv.get(INDEX_KEY));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  }
  async function writeIndex(hostIds: string[]): Promise<void> {
    await kv.set(INDEX_KEY, JSON.stringify([...new Set(hostIds)]));
  }
  async function readHost(hostId: string): Promise<HostBinding | null> {
    const parsed = parseJson(await kv.get(hostKey(hostId)));
    return isHostBinding(parsed) ? parsed : null;
  }
  async function readHosts(): Promise<HostBinding[]> {
    const hosts: HostBinding[] = [];
    for (const hostId of await readIndex()) {
      const host = await readHost(hostId);
      if (host !== null) hosts.push(host);
    }
    return hosts;
  }
  return {
    async list() { await writes; return readHosts(); },
    async get(hostId) { await writes; return readHost(hostId); },
    upsert(host, preservePreferences = false) {
      return write(async () => {
        const saved = preservePreferences ? preserveHostPreferences(host, await readHost(host.hostId)) : host;
        await kv.set(hostKey(host.hostId), JSON.stringify(saved));
        const hostIds = await readIndex();
        if (!hostIds.includes(host.hostId)) await writeIndex([...hostIds, host.hostId]);
      });
    },
    update(hostId, bindingId, patch) {
      return write(async () => {
        const previous = await readHost(hostId);
        if (previous === null || previous.bindingId !== bindingId) return null;
        const next = { ...previous, ...patch };
        await kv.set(hostKey(hostId), JSON.stringify(next));
        return next;
      });
    },
    remove(hostId, bindingId) {
      return write(async () => {
        if (bindingId !== undefined) {
          const previous = await readHost(hostId);
          if (previous !== null && previous.bindingId !== bindingId) {
            throw Object.assign(new Error("电脑配对已更新，未删除新的凭据"), { code: "host/binding-changed" });
          }
        }
        await kv.delete(hostKey(hostId));
        const hostIds = await readIndex();
        await writeIndex(hostIds.filter((item) => item !== hostId));
        if (await kv.get(CURRENT_KEY) === hostId) await kv.delete(CURRENT_KEY);
      });
    },
    reorder(hostIds) {
      return write(async () => {
        const next = Array.isArray(hostIds) ? [...hostIds] : [];
        // Unreadable indexed bindings are skipped by list(); retain that same set.
        const known = (await readHosts()).map((host) => host.hostId);
        if (next.some((hostId) => typeof hostId !== "string" || hostId.length === 0)) {
          throw Object.assign(new Error("电脑顺序包含无效标识"), { code: "host/reorder-invalid" });
        }
        if (next.length !== known.length || new Set(next).size !== next.length) {
          throw Object.assign(new Error("电脑顺序与已配对电脑数量不一致"), { code: "host/reorder-invalid" });
        }
        const remaining = new Set(known);
        for (const hostId of next) {
          if (!remaining.delete(hostId)) throw Object.assign(new Error("电脑顺序包含未知的电脑"), { code: "host/reorder-invalid" });
        }
        await writeIndex(next);
      });
    },
    async getCurrentHostId() {
      await writes;
      const current = await kv.get(CURRENT_KEY);
      return current !== null && current.length > 0 ? current : null;
    },
    setCurrentHostId(hostId) {
      return write(async () => {
        if (hostId === null) await kv.delete(CURRENT_KEY);
        else await kv.set(CURRENT_KEY, hostId);
      });
    },
  };
}
