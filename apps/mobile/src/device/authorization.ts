/** Phone-local tool grants, shared by remote calls and the on-device assistant. */
import type { AppClient } from "../contracts/client.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { DeviceToolsApi, DeviceAuthorizationState } from "../store/deps.ts";
import { DeviceExecutorError, type DeviceKernel, type DeviceToolState } from "./executor.ts";

const GRANTS_KEY = "device-tool-grants/v1";

/** Keep the complete target (SAF URIs themselves contain colons). */
export function deviceScopeCovers(granted: string, required: string): boolean {
  const cut = granted.indexOf(":");
  const requiredCut = required.indexOf(":");
  if (cut < 1 || requiredCut < 1 || granted.slice(0, cut) !== required.slice(0, requiredCut)) return false;
  const base = granted.slice(cut + 1);
  const target = required.slice(requiredCut + 1);
  return base === "*" || base === target || target.startsWith(base.endsWith("/") ? base : base + "/");
}

export class DeviceAuthorization {
  private readonly store: KeyValueStore;
  private writing: Promise<void> = Promise.resolve();

  constructor(store: KeyValueStore) { this.store = store; }

  private async load(): Promise<Record<string, string[]>> {
    const raw = await this.store.get(GRANTS_KEY);
    if (raw === null) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string[]] =>
        Array.isArray(entry[1]) && entry[1].every((scope: unknown) => typeof scope === "string")));
    } catch { return {}; }
  }

  private change(edit: (grants: Record<string, string[]>) => void): Promise<void> {
    const next = this.writing.then(async () => {
      const grants = await this.load();
      edit(grants);
      await this.store.set(GRANTS_KEY, JSON.stringify(grants));
    });
    this.writing = next.catch(() => undefined);
    return next;
  }

  grant(toolId: string, scope: string): Promise<void> {
    if (!scope.startsWith(toolId + ":")) return Promise.reject(new Error("工具与授权范围不匹配"));
    return this.change((grants) => { grants[toolId] = [...new Set([...(grants[toolId] ?? []), scope])]; });
  }

  revoke(toolId?: string): Promise<void> {
    return this.change((grants) => {
      for (const id of Object.keys(grants)) if (toolId === undefined || id === toolId) delete grants[id];
    });
  }

  async assertAllowed(toolId: string, target = "*"): Promise<void> {
    await this.writing;
    const grants = await this.load();
    if (!(grants[toolId] ?? []).some((scope) => deviceScopeCovers(scope, toolId + ":" + target))) {
      throw new DeviceExecutorError("device/scope-not-granted", "本机尚未授权此工具：" + toolId);
    }
  }

  async states(platform: DeviceToolState[]): Promise<DeviceAuthorizationState[]> {
    await this.writing;
    const grants = await this.load();
    return platform.map((row) => {
      const localGranted = (grants[row.id]?.length ?? 0) > 0;
      const granted = row.id.startsWith("fs.") && row.granted !== undefined
        ? row.granted.filter((root) => (grants[row.id] ?? []).some((scope) => deviceScopeCovers(scope, row.id + ":" + root)))
        : row.granted;
      return { ...row, ...(granted === undefined ? {} : { granted }), platformState: row.state, localGranted,
        state: (!localGranted || (row.id.startsWith("fs.") && granted?.length === 0)) && (row.state === "granted" || row.state === "partial") ? "denied" : row.state };
    });
  }
}

function capabilityRows(rows: DeviceToolState[]): DeviceToolState[] {
  return rows.map(({ id, v, state, granted }) => ({ id, v, state, ...(granted === undefined ? {} : { granted }) }));
}

/** Enforce the switch at execution time, including stale calls from the bridge. */
export function authorizeDeviceKernel(kernel: DeviceKernel, authorization: DeviceAuthorization): DeviceKernel {
  return {
    ...kernel,
    toolStates: async () => capabilityRows(await authorization.states(await kernel.toolStates())),
    fsList: async (root, max) => { await authorization.assertAllowed("fs.list", root); return kernel.fsList(root, max); },
    fsRead: async (path, offset, maxBytes) => { await authorization.assertAllowed("fs.read", path); return kernel.fsRead(path, offset, maxBytes); },
    ...(kernel.fsWrite === undefined ? {} : {
      fsWrite: async (path: string, data: string, append: boolean) => {
        await authorization.assertAllowed("fs.write", path);
        return kernel.fsWrite!(path, data, append);
      },
    }),
    mediaRecent: async (limit, days) => { await authorization.assertAllowed("media.search"); return kernel.mediaRecent(limit, days); },
    calendarUpcoming: async (days, max) => { await authorization.assertAllowed("calendar.read"); return kernel.calendarUpcoming(days, max); },
  };
}

/** Settings reads both authorities; a platform permission alone never enables a row. */
export function createDeviceToolsApi(options: {
  client: AppClient;
  platform: DeviceKernel;
  kernel: DeviceKernel;
  authorization: DeviceAuthorization;
  ensurePermission(permission: string): Promise<boolean>;
  onGrant?(toolId: string, scope: string): Promise<void>;
}): DeviceToolsApi {
  const { client, platform, kernel, authorization } = options;
  const connected = () => client.phase.kind === "ready" && client.capabilities?.includes("device") === true;
  return {
    async states() {
      const rows = await authorization.states(await platform.toolStates());
      if (!connected() || client.deviceCapabilities === undefined) return rows.map((row) => ({ ...row, bridgeState: "offline" as const }));
      try {
        const report = await client.deviceCapabilities({ tools: capabilityRows(rows) });
        return rows.map((row) => ({ ...row, bridgeState: report.effectiveTools.find((tool) => tool.id === row.id)?.state ?? "unavailable" }));
      } catch {
        return rows.map((row) => ({ ...row, bridgeState: "unavailable" as const }));
      }
    },
    ensurePermission: options.ensurePermission,
    async grant(toolId, scope) {
      const state = (await platform.toolStates()).find((row) => row.id === toolId)?.state;
      if (state !== "granted" && state !== "partial") throw new Error("系统权限未授予");
      await options.onGrant?.(toolId, scope);
      await authorization.grant(toolId, scope);
      if (connected()) {
        if (client.deviceGrant === undefined) throw new Error("电脑端不支持设备授权");
        try { await client.deviceGrant({ toolId, scope }); }
        catch { throw new Error("本机授权已保存，电脑端同步失败，请重试同步"); }
      }
    },
    async revoke(toolId) {
      // Local denial takes effect even when the computer cannot be reached.
      await authorization.revoke(toolId);
      if (connected()) {
        if (client.deviceRevoke === undefined) throw new Error("本机已撤销，电脑端不支持撤销授权");
        try { await client.deviceRevoke(toolId === undefined ? {} : { toolId }); }
        catch { throw new Error("本机已撤销，电脑端同步失败，请重试"); }
      }
    },
    async refresh() {
      if (connected()) await client.deviceCapabilities?.({ tools: await kernel.toolStates() });
    },
  };
}
