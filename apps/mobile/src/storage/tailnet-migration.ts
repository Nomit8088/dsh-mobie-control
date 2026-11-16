import type { KeyValueStore } from "../contracts/storage.ts";
import type { ControlSnapshot } from "../device/control-types.ts";
import { normalizeUpdateSource, readUpdateSource, UPDATE_SOURCE_KEY, type UpdateSource } from "../update/source.ts";

export const TAILNET_MIGRATION_KEY = "migration/tailnet/v2";
const CONTROL_KEY = "dsh-mobile/control/v2/snapshot";

/** Only public APK origin/pin may survive the old pairing namespace. */
async function preserveUpdateSource(hosts: KeyValueStore, settings: KeyValueStore): Promise<void> {
  if (await readUpdateSource(settings)) return;
  const candidates = new Map<string, UpdateSource>();
  const current = await hosts.get("current");
  let selected: UpdateSource | undefined;
  for (const key of await hosts.keys("h/")) {
    const raw = await hosts.get(key);
    if (!raw) continue;
    try {
      const old = JSON.parse(raw) as { hostId?: string; gatewayUrl?: string; gatewayPin?: string };
      if (typeof old.gatewayUrl !== "string") continue;
      const url = new URL(old.gatewayUrl);
      if (url.protocol !== "wss:") continue;
      url.protocol = "https:";
      const source = normalizeUpdateSource({ origin: url.toString(), spki: old.gatewayPin });
      candidates.set(source.origin + "|" + source.spki, source);
      if (old.hostId === current && key === "h/" + current) selected = source;
    } catch { /* Corrupt or incomplete legacy values cannot configure updates. */ }
  }
  selected ??= candidates.size === 1 ? candidates.values().next().value : undefined;
  if (selected) await settings.set(UPDATE_SOURCE_KEY, JSON.stringify(selected));
}

/** Runs before clients, notification observers or control authority can initialize.
 * Every failure aborts startup. The marker is written last so interrupted purges retry.
 */
export async function migrateToTailnet(options: {
  settings: KeyValueStore;
  legacyHosts: KeyValueStore;
  legacyPartitions: KeyValueStore[];
  control: KeyValueStore;
  revokeTask(taskId: string): Promise<unknown>;
  clearCache(): Promise<void>;
}): Promise<void> {
  const { settings, legacyHosts, control } = options;
  if (await settings.get(TAILNET_MIGRATION_KEY) === "complete") return;
  await preserveUpdateSource(legacyHosts, settings);
  const raw = await control.get(CONTROL_KEY);
  if (raw !== null) {
    const snapshot = JSON.parse(raw) as ControlSnapshot;
    if (snapshot.schemaVersion !== 2 || !Array.isArray(snapshot.sources) || !Array.isArray(snapshot.tasks)
      || !Array.isArray(snapshot.grants) || !Array.isArray(snapshot.operations) || !Array.isArray(snapshot.requests)
      || !Array.isArray(snapshot.continuations) || !Array.isArray(snapshot.audit)) throw new Error("控制授权存储损坏，无法完成网络升级");
    const localSources = new Set(snapshot.sources.filter((s) => s.kind === "local" && !s.sourceId.startsWith("host:")).map((s) => s.sourceId));
    const remoteTasks = snapshot.tasks.filter((t) => !localSources.has(t.sourceId));
    for (const task of remoteTasks) await options.revokeTask(task.taskId);
    const localTasks = new Set(snapshot.tasks.filter((t) => localSources.has(t.sourceId)).map((t) => t.taskId));
    snapshot.sources = snapshot.sources.filter((s) => localSources.has(s.sourceId));
    snapshot.grants = snapshot.grants.filter((g) => localSources.has(g.sourceId));
    snapshot.tasks = snapshot.tasks.filter((t) => localTasks.has(t.taskId));
    snapshot.requests = snapshot.requests.filter((r) => localSources.has(r.sourceId) && localTasks.has(r.taskId));
    snapshot.continuations = snapshot.continuations.filter((r) => localSources.has(r.sourceId) && localTasks.has(r.taskId));
    // Dispatched remote effects are never retried or imported into a new pairing.
    snapshot.operations = snapshot.operations.filter((op) => localTasks.has(op.taskId));
    snapshot.audit = snapshot.audit.filter((a) => a.sourceId === undefined || localSources.has(a.sourceId));
    if (snapshot.lease && !localTasks.has(snapshot.lease.taskId)) { delete snapshot.lease; snapshot.fence++; }
    snapshot.revision++;
    await control.set(CONTROL_KEY, JSON.stringify(snapshot));
  }
  for (const store of [legacyHosts, ...options.legacyPartitions]) {
    for (const key of await store.keys()) await store.delete(key);
  }
  for (const key of await settings.keys()) {
    if (/^(?:client\/|gateway[/:]|gateway-session[/:]|notifications\/preferences\/v1$|dsh-mobile\.create-preset\.|chat[/:]|host[/:]|hosts[/:])/.test(key)) await settings.delete(key);
  }
  await options.clearCache();
  await settings.set(TAILNET_MIGRATION_KEY, "complete");
}
