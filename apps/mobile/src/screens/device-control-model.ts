import type { DeviceCapabilityStatus, DeviceControlApi, DeviceControlRequest, DeviceControlResource, DeviceGrantAction } from "../contracts/device-control.ts";

export const CAPABILITY_LABELS: Record<DeviceCapabilityStatus, string> = {
  unconfigured: "未配置", system_permission_required: "缺系统权限", partial: "部分授权",
  available: "可用", temporarily_unavailable: "临时不可用", unsupported: "版本不支持", unknown: "状态未知",
};
export const ACTION_LABELS: Record<DeviceGrantAction, string> = {
  observe: "查看", act: "操作", read: "读取", create: "创建", modify: "修改", rename: "重命名", move: "移动", delete: "永久删除",
};
export function taskStateLabel(state: string): string {
  return ({ created: "已创建", ready: "就绪", running: "执行中", waiting_authorization: "等待手机授权", waiting_system_permission: "等待系统权限", waiting_unlock: "等待解锁", waiting_confirmation: "等待提交确认", waiting_continuation: "等待原任务续接", paused_user: "用户已暂停", succeeded: "已完成", failed: "失败", cancelled: "已取消", expired: "已到期" } as Record<string, string>)[state] ?? "状态未知";
}
export function pendingRequests(requests: readonly DeviceControlRequest[], activeTaskIds: ReadonlySet<string>): DeviceControlRequest[] {
  const replaced = new Set(requests.flatMap((request) => request.replacesRequestId ? [request.replacesRequestId] : []));
  return requests.filter((request) => activeTaskIds.has(request.taskId) && (request.state === "pending" || request.state === "superseded" && request.selectionChanged && !replaced.has(request.requestId)));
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
