import type { DeviceCapabilityStatus, DeviceControlApi, DeviceControlCapability, DeviceControlRequest, DeviceControlResource, DeviceControlSnapshot, DeviceControlSource, DeviceGrantAction } from "../contracts/device-control.ts";

export const CAPABILITY_LABELS: Record<DeviceCapabilityStatus, string> = {
  unconfigured: "未配置", system_permission_required: "缺系统权限", partial: "部分授权",
  available: "可用", temporarily_unavailable: "临时不可用", unsupported: "当前不支持", unknown: "状态未知",
};
export const ACTION_LABELS: Record<DeviceGrantAction, string> = {
  observe: "查看界面", act: "操作界面", read: "读取", create: "创建", modify: "修改", rename: "重命名", move: "移动", delete: "永久删除",
};
export type ResourceCategory = "apps" | "files" | "media" | "calendar";
export const CATEGORY_LABELS: Record<ResourceCategory, string> = { apps: "应用权限", files: "文件与目录", media: "相册权限", calendar: "日历权限" };
export const CATEGORY_CAPABILITIES: Record<ResourceCategory, string> = { apps: "screen", files: "files", media: "media", calendar: "calendar" };
const ACTION_ORDER = Object.keys(ACTION_LABELS) as DeviceGrantAction[];
export function taskStateLabel(state: string): string {
  return ({ created: "已创建", ready: "就绪", running: "执行中", waiting_authorization: "等待手机授权", waiting_system_permission: "等待系统权限", waiting_unlock: "等待解锁", waiting_confirmation: "等待提交确认", waiting_continuation: "等待原任务续接", paused_user: "用户已暂停", succeeded: "已完成", failed: "失败", cancelled: "已取消", expired: "已到期" } as Record<string, string>)[state] ?? "状态未知";
}
export function pendingRequests(requests: readonly DeviceControlRequest[], activeTaskIds: ReadonlySet<string>): DeviceControlRequest[] {
  const replaced = new Set(requests.flatMap((request) => request.replacesRequestId ? [request.replacesRequestId] : []));
  return requests.filter((request) => activeTaskIds.has(request.taskId) && !replaced.has(request.requestId) && (request.state === "pending" || request.state === "superseded" && request.selectionChanged));
}
export function actionSummary(actions: readonly DeviceGrantAction[]): string {
  return actions.map((action) => ACTION_LABELS[action]).join("、") || "无授权";
}
/** Selection never implies delete or a new permission the provider did not give. */
export function defaultGrantActions(resource: DeviceControlResource, writable: boolean): DeviceGrantAction[] {
  const desired: DeviceGrantAction[] = resource.kind === "app" ? ["observe"]
    : writable ? ["read", "create", "modify", "rename", "move"] : ["read"];
  return desired.filter((action) => resource.systemActions.includes(action));
}
/** Task grants must never be promoted by merely opening a persistent editor. */
export function persistentActions(snapshot: DeviceControlSnapshot, sourceId: string, resource: DeviceControlResource): DeviceGrantAction[] {
  const actions = new Set(snapshot.grants.filter((grant) => grant.sourceId === sourceId && grant.resourceId === resource.resourceId && grant.lifetime === "persistent").flatMap((grant) => grant.actions));
  return ACTION_ORDER.filter((action) => actions.has(action) && resource.systemActions.includes(action));
}
export function hasPersistentGrant(snapshot: DeviceControlSnapshot, sourceId: string, resourceId: string): boolean {
  return snapshot.grants.some((grant) => grant.sourceId === sourceId && grant.resourceId === resourceId && grant.lifetime === "persistent");
}
export function grantDraft(snapshot: DeviceControlSnapshot, sourceId: string, resource: DeviceControlResource): DeviceGrantAction[] {
  return hasPersistentGrant(snapshot, sourceId, resource.resourceId) ? persistentActions(snapshot, sourceId, resource) : defaultGrantActions(resource, false);
}
/** A stored grant survives pauses, offline sources and changes to Android permissions. */
export function grantAccessNotice(snapshot: DeviceControlSnapshot, source: DeviceControlSource, category: ResourceCategory): string | undefined {
  if (snapshot.settings.paused) return "全部模型访问已暂停";
  if (!source.enabled) return "来源已停用";
  if (!source.online) return "来源离线";
  const capability = snapshot.capabilities.find(row => row.id === CATEGORY_CAPABILITIES[category]);
  if (capability?.status === "unsupported" || capability?.status === "temporarily_unavailable") return CAPABILITY_LABELS[capability.status];
  switch (capability?.systemPermission?.status) {
    case "not_required": case "granted": return undefined;
    case "denied": return "缺少系统权限";
    case "partial": return "系统只允许部分访问";
    default: return "系统权限待核实";
  }
}
export function changeGrantAction(actions: readonly DeviceGrantAction[], action: DeviceGrantAction, checked: boolean): DeviceGrantAction[] {
  const next = new Set(actions);
  if (checked) next.add(action); else next.delete(action);
  if (action === "act" && checked) next.add("observe");
  if (action === "observe" && !checked) next.delete("act");
  return ACTION_ORDER.filter((item) => next.has(item));
}
export function resourceAuthorization(snapshot: DeviceControlSnapshot, sourceId: string, resource: DeviceControlResource): string {
  const persistent = persistentActions(snapshot, sourceId, resource);
  if (persistent.length) return actionSummary(persistent);
  const temporary = snapshot.grants.filter((grant) => grant.sourceId === sourceId && grant.resourceId === resource.resourceId && grant.lifetime === "task").flatMap((grant) => grant.actions);
  return temporary.length ? "仅当前任务：" + actionSummary([...new Set(temporary)]) : "未授权";
}
export function categoryResources(snapshot: DeviceControlSnapshot, category: ResourceCategory, apps?: readonly DeviceControlResource[], query = ""): DeviceControlResource[] {
  const kinds = category === "apps" ? ["app"] : category === "files" ? ["directory", "file"] : [category];
  const candidates = category === "apps" && apps !== undefined ? apps : snapshot.resources;
  const normalized = query.trim().toLocaleLowerCase();
  const unique = new Map(candidates.filter((resource) => kinds.includes(resource.kind)).map((resource) => [resource.resourceId, resource]));
  return [...unique.values()].filter((resource) => !normalized || [resource.displayName, resource.identitySummary, resource.userId].some((value) => value?.toLocaleLowerCase().includes(normalized)))
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.resourceId.localeCompare(b.resourceId));
}
export function categoryAuthorizationCount(snapshot: DeviceControlSnapshot, sourceId: string, category: ResourceCategory): number {
  return categoryResources(snapshot, category).filter((resource) => hasPersistentGrant(snapshot, sourceId, resource.resourceId)).length;
}
export function selectionConfirmationKey(request: DeviceControlRequest): string {
  return JSON.stringify([request.requestId, request.selectionRevision, request.resolvedResource?.resourceId, request.actions]);
}
export function requestApprovalProblem(request: DeviceControlRequest, now = Date.now()): string | null {
  if (request.state !== "pending" && !(request.state === "superseded" && request.selectionChanged)) return "请求已经结算，请刷新";
  const deadline = Date.parse(request.deadlineAt);
  if (!Number.isFinite(deadline) || deadline <= now) return "请求已经到期";
  if (request.needsSelection || !request.resolvedResource) return "请先选择并核对真实资源";
  if (request.actions.some((action) => !request.resolvedResource!.systemActions.includes(action))) return "系统未授予所需操作权限";
  return null;
}
export function activeRequest(snapshot: DeviceControlSnapshot, requestId: string, now = Date.now()): DeviceControlRequest | undefined {
  return pendingRequests(snapshot.requests, new Set(snapshot.tasks.map((task) => task.taskId)))
    .find((request) => request.requestId === requestId && Date.parse(request.deadlineAt) > now);
}
export type SystemPermissionView = { label: string; action: "request" | "settings" | "none"; actionLabel: string };
/** Missing optional permission metadata must not turn a cached aggregate status into consent. */
export function systemPermissionView(capability: DeviceControlCapability, canOpenSettings: boolean): SystemPermissionView {
  const permission = capability.systemPermission;
  if (!permission) return { label: "系统权限状态待核对", action: capability.canRequestSystemPermission ? "request" : "none", actionLabel: "检查系统权限" };
  if (permission.status === "not_required") return { label: "无需额外系统权限", action: "none", actionLabel: "" };
  const label = ({ granted: "已允许", partial: "已允许部分访问", denied: "未允许", unknown: "状态未知" })[permission.status];
  const settings = permission.status === "granted" || permission.status === "partial" || !permission.canAskAgain;
  if (settings) return { label, action: canOpenSettings ? "settings" : "none", actionLabel: "前往系统权限设置" };
  return { label, action: capability.canRequestSystemPermission ? "request" : "none", actionLabel: "申请系统权限" };
}
/** Isolated from React so cancellation, late callbacks and actual decisions are testable. */
export async function selectGrantResource(api: DeviceControlApi, sourceId: string, kind: "app" | "directory" | "file", writable: boolean): Promise<{ resource: DeviceControlResource; actions: DeviceGrantAction[] } | null> {
  const resource = await api.pickResource({ sourceId, kind, writable });
  if (!resource) return null;
  return { resource, actions: defaultGrantActions(resource, writable) };
}
export async function approveRequest(api: DeviceControlApi, request: DeviceControlRequest, acceptSelectionChange: boolean): Promise<void> {
  const problem = requestApprovalProblem(request);
  if (problem) throw new Error(problem);
  if (request.selectionChanged && !acceptSelectionChange) throw new Error("请选择确认实际资源的差异");
  const result = await api.decideRequest({ requestId: request.requestId, selectionRevision: request.selectionRevision, decision: "approved", acceptSelectionChange });
  if (result.state !== "approved") throw new Error("请求未获批准，请刷新查看实际状态");
}
