/** Phone UI/transport integration. Only bootstrap receives this administrative surface. */
import { sha256 } from "@noble/hashes/sha2.js";
import { type DeviceControlMethod, type DeviceControlEventFrame } from "@dsh-mobile/protocol";
import type { DshMobileNativeApi, NativeControlDocument, NativeDeviceSystemPermission } from "../../modules/dsh-mobile-native/index.ts";
import type { DeviceControlApi, DeviceControlResource, DeviceControlRequest, DeviceControlSnapshot } from "../contracts/device-control.ts";
import type { DeviceControlRuntime } from "../contracts/control-runtime.ts";
import type { HostStore, HostBinding } from "../contracts/host.ts";
import type { AppClient } from "../contracts/client.ts";
import { ControlError, projectControlEvent, type ControlService, type ControlResource, type ControlPermissionRequest, type ControlSnapshot, type ControlAction } from "../device/control-service.ts";
import type { DeviceKernel } from "../device/executor.ts";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "expired"]);
const iso = (n: number) => new Date(n).toISOString();
export const hostControlSourceId = (host: Pick<HostBinding, "hostId" | "bindingId">) => "host:" + host.hostId + ":" + host.bindingId;
const resourceId = (identity: unknown) => "resource:" + [...sha256(new TextEncoder().encode(JSON.stringify(identity)))].map((n) => n.toString(16).padStart(2, "0")).join("");
function viewResource(r: ControlResource): DeviceControlResource {
  return { resourceId: r.resourceId, kind: r.kind, displayName: r.displayName, systemActions: [...r.systemActions],
    ...(r.userId ? { userId: r.userId } : {}), identitySummary: r.kind === "app" ? r.packageName : r.locator?.provider ?? (r.kind === "media" ? "Android 媒体库" : r.kind === "calendar" ? "Android 日历" : "用户选择的文件资源") };
}
function documentResource(picked: NativeControlDocument): ControlResource {
  return { resourceId: resourceId(["document", picked.provider, picked.documentId, picked.userId]), kind: "file", displayName: picked.displayName,
    userId: picked.userId, selection: picked.selection, ...(picked.mimeType ? { mimeType: picked.mimeType } : {}), locator: { uri: picked.uri, provider: picked.provider, documentId: picked.documentId }, systemActions: picked.systemActions as ControlAction[] };
}
export async function createControlAdministration(options: {
  service: ControlService; native: DshMobileNativeApi; hostStore: HostStore; client: AppClient;
  platform: DeviceKernel; migrationPending(): Promise<boolean>;
  migrationDirectories?(): Promise<Array<{ displayName: string; mode: "ro" | "rw"; available: boolean }>>;
}): Promise<{ api: DeviceControlApi; runtime: DeviceControlRuntime }> {
  const { service, native, client } = options;
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) { try { listener(); } catch { /* UI listeners do not own execution. */ } } };
  service.subscribe(emit);
  const destination = (sourceId: string) => sourceId === "local:assistant" ? "本机所选模型服务；图片与必要文件内容会发送到该服务" : "此已配对电脑及其当前所选模型服务；电脑附件可能随会话保留";
  async function registerSources() {
    await service.registerSource({ sourceId: "local:assistant", kind: "local", displayName: "本机助手" });
    for (const host of await options.hostStore.list()) await service.registerSource({ sourceId: hostControlSourceId(host), kind: "host", displayName: host.hostName });
  }
  await registerSources();
  await service.registerResource({ resourceId: "resource:media", kind: "media", displayName: "相册元数据", systemActions: ["read"] });
  await service.registerResource({ resourceId: "resource:calendar", kind: "calendar", displayName: "日历", systemActions: ["read"] });
  const capabilities = await native.deviceControlCapabilities();
  await service.registerResource({ resourceId: "resource:workspace", kind: "directory", displayName: "手机助手工作目录", locator: { path: capabilities.workspacePath }, systemActions: ["read", "create", "modify", "rename", "move", "delete"] });

  const requestView = (request: ControlPermissionRequest, snapshot: ControlSnapshot): DeviceControlRequest => {
    const resolved = snapshot.resources.find((r) => r.resourceId === request.resolvedResourceId);
    const target = request.target;
    const original = target.kind === "intent" ? [target.intent.displayNameHint, target.intent.locationHint, target.intent.packageHint].filter(Boolean).join(" · ") || (target.intent.kind === "app" ? "选择一个应用" : "选择一个文件") : snapshot.resources.find((r) => r.resourceId === target.resourceId)?.displayName ?? "已登记资源";
    return { requestId: request.requestId, taskId: request.taskId, sourceId: request.sourceId, taskSummary: "手机任务 " + request.taskId,
      targetSummary: original, originalTargetSummary: original, actions: [...request.actions], state: request.state, deadlineAt: iso(request.deadlineAt), selectionRevision: request.selectionRevision,
      ...(resolved ? { resolvedResource: viewResource(resolved) } : {}), needsSelection: !resolved,
      selectionKind: request.target.kind === "intent" ? request.target.intent.kind : resolved?.kind === "app" ? "app" : resolved?.kind === "directory" ? "directory" : "file",
      selectionChanged: request.selectionChanged, ...(request.reason?.startsWith("selection_accepted:") ? { replacesRequestId: request.reason.slice("selection_accepted:".length) } : {}), dataDestination: destination(request.sourceId) };
  };
  const systemPermissions = async (tools: Array<{ id: string; state: string }>): Promise<NativeDeviceSystemPermission[]> => {
    if (typeof native.deviceSystemPermissionStates === "function") return native.deviceSystemPermissionStates();
    // Older installed native modules cannot report Expo's blocked state. Never invent re-askability.
    return (["media", "calendar"] as const).map((id) => {
      const state = tools.find((row) => row.id === (id === "media" ? "media.search" : "calendar.read"))?.state;
      return { id, status: state === "granted" || state === "partial" || state === "denied" ? state : "unknown" as const, canAskAgain: false };
    });
  };
  const permissionFor = (rows: NativeDeviceSystemPermission[], id: string) => {
    const { status, canAskAgain } = rows.find((row) => row.id === id) ?? { status: "unknown" as const, canAskAgain: false };
    return { status, canAskAgain };
  };
  const requestSystemPermission = async (id: "media" | "calendar") => {
    const current = permissionFor(await systemPermissions(await options.platform.toolStates()), id);
    if (current.status === "granted") return true;
    if (!current.canAskAgain || current.status === "unknown") return current.status === "partial";
    return native.ensureDevicePermission(id === "calendar" ? "android.permission.READ_CALENDAR" : "android.permission.READ_MEDIA_IMAGES");
  };
  const api: DeviceControlApi = {
    async snapshot() {
      await registerSources();
      const [s, caps, tools, hosts, migrationPending] = await Promise.all([service.snapshot(), native.deviceControlCapabilities(), options.platform.toolStates(), options.hostStore.list(), options.migrationPending()]);
      const localPolicy = s.sources.find((r) => r.sourceId === "local:assistant");
      const anyGrant = (kind: string) => s.grants.some((g) => s.resources.find((r) => r.resourceId === g.resourceId)?.kind === kind);
      const permissions = await systemPermissions(tools);
      const mediaPermission = permissionFor(permissions, "media");
      const calendarPermission = permissionFor(permissions, "calendar");
      const screenUnsupported = [caps.apiLevel < 30 ? "完整屏幕查看需要 Android 11（API 30）及以上；当前系统版本不支持截图。" : undefined, !caps.profileSupported ? "当前 Android 用户资料无法安全验证（可能存在多用户或工作资料）；暂不支持此设备的界面控制。" : undefined].filter(Boolean).join(" ");
      const available = (kind: string, actual: boolean, supported = true) => !supported ? "unsupported" as const : !actual ? "system_permission_required" as const : !anyGrant(kind) ? "unconfigured" as const : s.settings.paused ? "temporarily_unavailable" as const : "available" as const;
      const value: DeviceControlSnapshot = {
        revision: s.revision, settings: s.settings,
        capabilities: [
          { id: "screen", label: "屏幕查看与界面操作", status: available("app", caps.accessibilityEnabled, caps.apiLevel >= 30 && caps.profileSupported), systemPermission: { status: caps.accessibilityEnabled ? "granted" : "denied", canAskAgain: false }, canRequestSystemPermission: true, detail: screenUnsupported || (caps.accessibilityEnabled ? "无障碍已开启；仍按来源与应用范围检查窗口、锁屏和遮挡。" : "请手动开启无障碍服务；屏幕与节点内容将发送到任务来源的模型服务。") },
          { id: "files", label: "文件目录", status: available("directory", true), systemPermission: { status: "not_required", canAskAgain: false }, detail: "使用用户选定的目录与独立工作目录；文件工具删除权限默认关闭。" },
          { id: "media", label: "相册", status: mediaPermission.status === "unknown" ? "unknown" : mediaPermission.status === "partial" ? "partial" : available("media", mediaPermission.status === "granted"), systemPermission: mediaPermission, canRequestSystemPermission: true },
          { id: "calendar", label: "日历", status: calendarPermission.status === "unknown" ? "unknown" : available("calendar", calendarPermission.status === "granted"), systemPermission: calendarPermission, canRequestSystemPermission: true },
        ],
        sources: s.sources.map((source) => { const host = hosts.find((h) => hostControlSourceId(h) === source.sourceId); return { sourceId: source.sourceId, kind: source.kind, displayName: source.displayName ?? host?.hostName ?? (source.kind === "local" ? "本机助手" : "已配对电脑"), enabled: source.enabled,
          online: source.kind === "local" ? Boolean(localPolicy) : client.phase.kind === "ready" && client.currentHost !== null && hostControlSourceId(client.currentHost) === source.sourceId, dataDestination: destination(source.sourceId) }; }),
        resources: s.resources.map(viewResource), grants: s.grants.map((g) => ({ ...g })),
        tasks: s.tasks.filter((t) => !TERMINAL.has(t.state)).map((t) => ({ taskId: t.taskId, sourceId: t.sourceId, summary: "手机任务 " + t.taskId, state: t.state, generation: t.generation, controlsUi: s.lease?.taskId === t.taskId })),
        requests: s.requests.map((r) => requestView(r, s)),
        audit: s.audit.map((a, i) => ({ auditId: "audit:" + i + ":" + a.at, at: iso(a.at), sourceId: a.sourceId, resourceSummary: s.resources.find((r) => r.resourceId === a.resourceId)?.displayName ?? "任务与策略", actions: a.action.split(",").filter((v): v is ControlAction => ["read", "create", "modify", "rename", "move", "delete", "observe", "act"].includes(v)), decision: a.decision, result: a.decision })),
        migrationPending, migrationDirectories: await options.migrationDirectories?.() ?? [], submissionAdapters: caps.submissionAdapters,
      };
      return value;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async updateSettings(patch) { await service.updateSettings(patch); emit(); },
    async stopTask(taskId) { await service.stopTask(taskId); emit(); },
    async pauseTask(taskId, expectedGeneration) { await service.pauseTask(taskId, expectedGeneration); emit(); },
    async resumeTask(taskId, expectedGeneration) { await service.resumeTask(taskId, expectedGeneration); emit(); },
    async setSourceEnabled(sourceId, enabled) { await service.setSourceEnabled(sourceId, enabled); emit(); },
    async ensureSystemPermission(id) {
      // Accessibility is enabled by a user in Settings; this request method never navigates implicitly.
      if (id === "screen") return (await native.deviceControlCapabilities()).accessibilityEnabled;
      if (id === "media" || id === "calendar") return requestSystemPermission(id);
      return false;
    },
    async openSystemPermissionSettings(id) {
      if (id === "screen") { await native.deviceControlOpenAccessibilitySettings(); return; }
      if (id !== "media" && id !== "calendar") throw new ControlError("protocol/args-invalid", "此能力没有单独的系统权限设置");
      if (typeof native.deviceControlOpenPermissionSettings !== "function") throw new ControlError("device/version-unsupported", "当前安装版本不支持直接打开权限设置，请在系统设置中打开此 App 的权限页");
      await native.deviceControlOpenPermissionSettings(id);
    },
    async listApps() {
      const rows: DeviceControlResource[] = [];
      for (const app of await native.deviceControlListApps()) rows.push(viewResource(await service.registerResource({ resourceId: resourceId(["app", app.packageName, app.userId]), kind: "app", displayName: app.displayName, packageName: app.packageName, userId: app.userId, systemActions: ["observe", "act"] })));
      return rows;
    },
    async pickResource(input) {
      if (input.kind === "app") throw new ControlError("protocol/args-invalid", "请从系统应用列表选择应用");
      if (input.kind === "directory") {
        const tree = await native.safPickTree(); if (!tree) return null;
        const flags = tree.flags & (input.writable ? 3 : 1);
        if (!(flags & 1)) throw new ControlError("device/permission-denied", "系统未授予目录读取权限");
        await native.safPersistTree(tree.uri, flags);
        const writable = Boolean(flags & 2);
        const r = await service.registerResource({ resourceId: resourceId(["tree", tree.uri]), kind: "directory", displayName: decodeURIComponent(tree.uri.split("/").pop() ?? "已选目录"), locator: { uri: tree.uri }, systemActions: writable ? ["read", "create", "modify", "rename", "move", "delete"] : ["read"] });
        emit(); return viewResource(r);
      }
      const picked = await native.deviceControlSelectDocument({ selection: "existing" }); if (!picked) return null;
      const flags = picked.flags & (input.writable ? 3 : 1);
      await native.safPersistDocument(picked.uri, flags);
      const r = documentResource(picked); if (!input.writable) r.systemActions = ["read"];
      const registered = await service.registerResource(r); emit(); return viewResource(registered);
    },
    async saveGrant(input) { await service.grant(input); emit(); },
    async revokeGrant(grantId) {
      const snapshot = await service.snapshot(); const grant = snapshot.grants.find((g) => g.grantId === grantId);
      if (!grant) return;
      await service.revoke({ sourceId: grant.sourceId, resourceId: grant.resourceId }); emit();
    },
    async selectRequestResource(requestId, selectedAppResourceId) {
      let s = await service.snapshot(); const request = s.requests.find((r) => r.requestId === requestId);
      if (!request) throw new ControlError("device/not-found", "授权请求不存在");
      const context = await service.prepareSelectionContext(requestId);
      let resource: ControlResource;
      if (selectedAppResourceId) {
        const found = s.resources.find((r) => r.resourceId === selectedAppResourceId && r.kind === "app");
        if (!found || !(await native.deviceControlListApps()).some((a) => a.packageName === found.packageName && a.userId === found.userId)) throw new ControlError("device/permission-denied", "所选应用已不可用");
        resource = found;
      } else {
        const intent = request.target.kind === "intent" ? request.target.intent : undefined;
        const selected = await native.deviceControlPickDocument(context, { selection: intent?.selection ?? "existing", ...(intent?.mimeTypes ? { mimeTypes: intent.mimeTypes } : {}), ...(intent?.displayNameHint ? { displayNameHint: intent.displayNameHint } : {}) });
        if (!selected) return null;
        resource = documentResource(selected);
      }
      const bound = await service.selectRequest(requestId, resource);
      s = await service.snapshot(); emit(); return requestView(bound, s);
    },
    async decideRequest(input) { const result = await service.decideRequest(input); emit(); return { state: result.state }; },
  };
  const runtime: DeviceControlRuntime = {
    async connect(identity) {
      const hosts = await options.hostStore.list();
      const host = hosts.find((h) => h.hostId === identity.hostId && h.bindingId === identity.bindingId);
      if (!host || identity.sourceId !== hostControlSourceId(host)) throw new ControlError("device/identity-invalid", "配对来源已失效");
      await service.registerSource({ sourceId: identity.sourceId, kind: "host", displayName: host.hostName });
      const caller = await service.connectSource({ sourceId: identity.sourceId, kind: "host", connectionId: identity.connectionId, authLeaseExpiresAt: identity.authLeaseExpiresAt });
      return {
        async rpc(method: DeviceControlMethod, args: Record<string, unknown>) {
          if (method === "device/control/open" && (args.deviceId !== identity.deviceId || (args.owner as { hostBootId?: string } | undefined)?.hostBootId !== identity.hostBootId)) throw new ControlError("device/identity-invalid", "任务设备或宿主代次不符");
          return service.rpc(caller, method, args);
        },
        subscribe(listener: (event: DeviceControlEventFrame) => void) {
          return service.subscribe((event) => { if (event.sourceId !== identity.sourceId || event.connectionId !== identity.connectionId) return; const wire = projectControlEvent(event); if (wire) listener(wire); });
        },
        disconnect: () => service.disconnect(caller),
      };
    },
  };
  return { api, runtime };
}
