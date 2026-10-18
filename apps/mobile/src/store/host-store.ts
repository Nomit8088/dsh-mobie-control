/**
 * HostStore implementation over an injected, already-namespaced KeyValueStore
 * (docs/native-mobile-remote-design.md §4.5: per-host partitions).
 *
 * The bootstrap passes `createSecureStore("dsh-mobile/hosts/v1/")`, so this
 * store uses short logical keys and the namespace is applied by the storage
 * adapter:
 *   index       -> JSON string[] of hostIds
 *   h/<hostId>  -> JSON HostBinding
 *   current     -> hostId
 */
import type { HostBinding, HostStore } from "../contracts/host.ts";
import type { KeyValueStore } from "../contracts/storage.ts";

const INDEX_KEY = "index";
const CURRENT_KEY = "current";

function hostKey(hostId: string): string {
  return `h/${hostId}`;
}

function isHostBinding(value: unknown): value is HostBinding {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.hostId === "string" &&
    typeof record.hostName === "string" &&
    typeof record.wsUrl === "string" &&
    typeof record.tlsFp === "string" &&
    typeof record.hostPubKey === "string" &&
    typeof record.bindingId === "string" &&
    typeof record.certificate === "object" &&
    record.certificate !== null
  );
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function createHostStore(kv: KeyValueStore): HostStore {
  async function readIndex(): Promise<string[]> {
    const parsed = parseJson(await kv.get(INDEX_KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  }

  async function writeIndex(hostIds: string[]): Promise<void> {
    await kv.set(INDEX_KEY, JSON.stringify([...new Set(hostIds)]));
  }

  return {
    async list() {
      const hostIds = await readIndex();
      const hosts: HostBinding[] = [];
      for (const hostId of hostIds) {
        const parsed = parseJson(await kv.get(hostKey(hostId)));
        if (isHostBinding(parsed)) hosts.push(parsed);
      }
      return hosts;
    },

    async get(hostId) {
      const parsed = parseJson(await kv.get(hostKey(hostId)));
      return isHostBinding(parsed) ? parsed : null;
    },

    async upsert(host) {
      await kv.set(hostKey(host.hostId), JSON.stringify(host));
      const hostIds = await readIndex();
      if (!hostIds.includes(host.hostId)) await writeIndex([...hostIds, host.hostId]);
    },

    async remove(hostId) {
      await kv.delete(hostKey(hostId));
      const hostIds = await readIndex();
      await writeIndex(hostIds.filter((item) => item !== hostId));
      const current = await kv.get(CURRENT_KEY);
      if (current === hostId) await kv.delete(CURRENT_KEY);
    },

    async getCurrentHostId() {
      const current = await kv.get(CURRENT_KEY);
      return current !== null && current.length > 0 ? current : null;
    },

    async setCurrentHostId(hostId) {
      if (hostId === null) {
        await kv.delete(CURRENT_KEY);
      } else {
        await kv.set(CURRENT_KEY, hostId);
      }
    },
  };
}
