/** Business wire error codes and envelopes (docs/shared/protocol.md §4.3). */

export interface WireError {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  traceId?: string;
}

interface ErrorDefinition {
  retryable: boolean;
  message: string;
}

/** Every code the bridge may emit; keep in sync with protocol.md §4.3. */
export const ERROR_DEFINITIONS: Record<string, ErrorDefinition> = {
  "auth/challenge-expired": { retryable: true, message: "challenge expired" },
  "auth/bad-proof": { retryable: false, message: "signature or identity fields do not verify" },
  "auth/unknown-binding": { retryable: false, message: "unknown binding" },
  "auth/binding-revoked": { retryable: false, message: "binding revoked" },
  "auth/epoch-mismatch": { retryable: false, message: "authorization epoch mismatch" },
  "auth/certificate-expired": { retryable: false, message: "binding certificate expired" },
  "auth/role-forbidden": { retryable: false, message: "role forbids this method" },
  "auth/pairing-code-invalid": { retryable: false, message: "pairing code invalid, expired or already used" },
  "auth/pairing-code-used": { retryable: false, message: "pairing code already claimed by another key" },
  "auth/pairing-rate-limited": { retryable: true, message: "pairing rate limited" },
  "account/not-initialized": { retryable: false, message: "instance account owner is not initialized" },
  "account/already-initialized": { retryable: false, message: "instance account owner is already initialized" },
  "account/context-invalid": { retryable: false, message: "invalid account context" },
  "account/mismatch": { retryable: false, message: "account does not match the instance owner" },
  "account/capability-required": { retryable: false, message: "account context capability is required" },
  "account/policy-changed": { retryable: false, message: "account authorization policy changed" },
  "account/schema-upgrade-required": { retryable: false, message: "account authorization schema requires upgrade" },
  "protocol/version-unsupported": { retryable: false, message: "protocol version unsupported" },
  "protocol/bad-frame": { retryable: false, message: "malformed frame" },
  "protocol/unknown-method": { retryable: false, message: "unknown method" },
  "protocol/args-invalid": { retryable: false, message: "invalid arguments" },
  "protocol/unsupported-capability": { retryable: false, message: "required capability unsupported" },
  "capability/unavailable": { retryable: false, message: "capability unavailable" },
  "protocol/not-authenticated": { retryable: false, message: "not authenticated" },
  "transport/frame-too-large": { retryable: false, message: "frame exceeds limit" },
  "transport/rate-limited": { retryable: true, message: "request rate limited" },
  "transport/backpressure": { retryable: true, message: "outbound buffer overflow" },
  "transport/idle-timeout": { retryable: true, message: "idle timeout" },
  "transport/internal": { retryable: true, message: "transport internal error" },
  "request/invalid": { retryable: false, message: "invalid platform business arguments" },
  "permission/denied": { retryable: false, message: "current authority does not allow this action" },
  "resource/not-found": { retryable: false, message: "resource is unavailable" },
  "revision/conflict": { retryable: false, message: "authority revision changed" },
  "operation/conflict": { retryable: false, message: "operation ID is already bound to another request" },
  "operation/unknown": { retryable: false, message: "operation outcome is unknown; reconcile the original ID" },
  "authority/unavailable": { retryable: true, message: "required authority is unavailable" },
  "instance/mode-blocked": { retryable: false, message: "instance mode is not available for this action" },
  "session/not-found": { retryable: false, message: "session not found" },
  "session/agent-busy": { retryable: false, message: "agent is busy" },
  "session/request-id-conflict": { retryable: false, message: "same requestId used with different content" },
  "session/attachment-invalid": { retryable: false, message: "attachment invalid" },
  "session/attachment-unavailable": { retryable: false, message: "当前电脑未提供历史图片读取" },
  "session/attachment-too-large": { retryable: false, message: "历史图片超过大小或像素上限" },
  "session/attachment-busy": { retryable: true, message: "历史图片读取繁忙，请稍后重试" },
  "session/attachment-read-failed": { retryable: true, message: "历史图片读取失败" },
  "attachment/not-found": { retryable: false, message: "附件上传已失效，请重新选择" },
  "attachment/expired": { retryable: false, message: "附件上传已过期，请重新选择" },
  "attachment/too-large": { retryable: false, message: "附件超过大小上限" },
  "attachment/conflict": { retryable: false, message: "上传标识已被其它上传占用" },
  "attachment/invalid-chunk": { retryable: false, message: "附件分片序号或内容不连续" },
  "attachment/unavailable": { retryable: false, message: "当前电脑不支持附件发送" },
  "session/create-failed": { retryable: false, message: "session creation failed" },
  "session/fork-failed": { retryable: false, message: "session fork failed" },
  "session/rename-failed": { retryable: false, message: "session rename failed" },
  "session/stop-failed": { retryable: false, message: "session stop failed" },
  /**
   * Pending-inbox mutation (protocol §5.13). The item is no longer pending — it
   * already ran, another client removed it, or the phone is looking at a stale
   * `inbox` projection. The phone treats this as "reconcile", not as a scary
   * failure: drop the optimistic row and re-read the projection.
   */
  "session/queue-item-not-found": { retryable: false, message: "这条消息已经不在队列里了" },
  /**
   * Steering is only legal for a `next-turn` item while the agent is still
   * running; the turn ended (or the item sits in `next-step`) before the phone
   * asked. Never retried blindly — the phone re-reads the queue and re-offers.
   */
  "session/steer-unavailable": { retryable: false, message: "当前回合已不接受打断，请刷新队列" },
  "session/archive-failed": { retryable: false, message: "session archive failed" },
  "session/unarchive-failed": { retryable: false, message: "session unarchive failed" },
  "session/pin-failed": { retryable: false, message: "session pin failed" },
  "session/unpin-failed": { retryable: false, message: "session unpin failed" },
  "session/reorder-failed": { retryable: false, message: "session reorder failed" },
  /** The session is running and refuses archival until its work is stopped. */
  "session/active": { retryable: false, message: "会话正在运行，需先停止其中的回合与后台任务" },
  /** The session belongs to no Workspace, so it has no saved order to move in. */
  "session/not-grouped": { retryable: false, message: "该会话不属于任何工作区，无法调整顺序" },
  "session/history-unavailable": { retryable: true, message: "session history unavailable" },
  "session/projection-unsupported": { retryable: false, message: "session projection unsupported" },
  "activity/unavailable": { retryable: false, message: "当前电脑未提供此项活动查看能力" },
  "activity/not-owned": { retryable: false, message: "该活动不属于当前会话或已不可用" },
  "activity/history-unavailable": { retryable: false, message: "该子代理没有可查看的本地消息记录" },
  "activity/operation-failed": { retryable: true, message: "活动操作失败，请刷新后重试" },
  "schedule/unavailable": { retryable: false, message: "电脑未提供定时任务服务" },
  "schedule/unsupported": { retryable: false, message: "当前宿主未提供此调度操作，请安装匹配的宿主扩展" },
  "schedule/not-found": { retryable: false, message: "定时任务已不存在，请刷新" },
  "schedule/conflict": { retryable: false, message: "定时任务已经变化，请刷新后重新操作" },
  "schedule/ended": { retryable: false, message: "定时任务已结束，不能执行此操作" },
  "schedule/cursor-not-found": { retryable: false, message: "投递记录游标已失效，请重新读取" },
  "schedule/forbidden": { retryable: false, message: "此会话不允许管理定时任务" },
  "schedule/invalid-params": { retryable: false, message: "定时任务参数无效，请检查时间、时区和规则" },
  "schedule/request-conflict": { retryable: false, message: "运行请求标识已被其它内容占用，请核对投递记录" },
  "schedule/run-limit-reached": { retryable: false, message: "此任务的手动运行记录已达上限，请在电脑处理" },
  "schedule/limit-exceeded": { retryable: false, message: "调度内容超过手机通道限制，请在电脑处理" },
  "schedule/result-unknown": { retryable: false, message: "调度操作结果未知，可能已经生效。请核对状态，不要重复提交" },
  "schedule/operation-failed": { retryable: false, message: "调度操作失败，请刷新确认结果，不会自动重试" },
  "plugin/unavailable": { retryable: false, message: "当前电脑未提供插件交互" },
  "plugin/invalid-params": { retryable: false, message: "插件表单无效，请核对必填项和选项" },
  "plugin/limit": { retryable: false, message: "插件交互超过数量或大小限制" },
  "plugin/view-expired": { retryable: false, message: "插件卡片已过期或所属连接已变化，请刷新" },
  "plugin/view-consumed": { retryable: false, message: "此插件卡片已提交，请核对结果后刷新" },
  "plugin/request-conflict": { retryable: false, message: "插件请求标识已被其它内容占用" },
  "plugin/handler-failed": { retryable: false, message: "插件处理失败，可能已产生操作，请核对实际状态" },
  "goal/unavailable": { retryable: false, message: "电脑未提供可用的目标服务" },
  "goal/not-found": { retryable: false, message: "目标已不存在，请刷新" },
  "goal/stale-revision": { retryable: false, message: "目标已发生变化，请刷新后重新操作" },
  "goal/invalid-transition": { retryable: false, message: "目标当前状态不允许此操作，请刷新" },
  "goal/invalid-params": { retryable: false, message: "目标参数无效" },
  "goal/operation-failed": { retryable: false, message: "目标操作失败，请刷新确认结果，不要自动重试" },
  "control/unavailable": { retryable: false, message: "电脑尚未提供会话配置服务" },
  "control/unsupported": { retryable: false, message: "当前电脑不支持此项控制" },
  "control/invalid-params": { retryable: false, message: "配置参数无效，请刷新后重新选择" },
  "control/operation-failed": { retryable: false, message: "电脑配置操作失败，请刷新确认当前状态" },
  "control/model-unavailable": { retryable: false, message: "电脑没有可用的模型选择服务" },
  "control/preset-unavailable": { retryable: false, message: "电脑没有可用的 Agent 预设服务" },
  "control/permission-unavailable": { retryable: false, message: "电脑未能应用该权限预设" },
  "control/invalid-permission": { retryable: false, message: "权限预设已不可用，请刷新电脑配置" },
  "command/unavailable": { retryable: false, message: "这台电脑没有可用的命令目录" },
  "command/unknown": { retryable: false, message: "该命令不在当前会话的目录里" },
  "command/invalid-params": { retryable: false, message: "命令参数无效" },
  "command/attachments-unsupported": { retryable: false, message: "手机暂不支持带附件的命令" },
  "command/unexpected-input": { retryable: false, message: "该命令不接受额外参数" },
  "command/request-id-conflict": { retryable: false, message: "同一请求不能改成另一条命令" },
  "command/failed": { retryable: false, message: "命令执行失败，请不要自动重试" },
  "skill/unavailable": { retryable: false, message: "这台电脑没有可用的技能目录" },
  "session/model-unavailable": { retryable: false, message: "所选模型或推理强度不可用" },
  "session/provider-credentials-unavailable": { retryable: false, message: "该模型的电脑端凭据不可用" },
  "session/provider-models-unavailable": { retryable: false, message: "电脑未能取得该服务商的模型清单" },
  "agent-preset/locked": { retryable: false, message: "会话已开始过回合，无法更换 Agent 预设" },
  "agent-preset/not-found": { retryable: false, message: "Agent 预设不存在，请刷新列表" },
  "agent-preset/invalid": { retryable: false, message: "Agent 预设配置无效" },
  "workspace/invalid-path": { retryable: false, message: "请输入电脑上已存在的绝对目录路径" },
  "workspace/invalid-params": { retryable: false, message: "工作区名称或路径无效" },
  "workspace/name-conflict": { retryable: false, message: "工作区名称已存在" },
  "workspace/delete-failed": { retryable: false, message: "电脑未确认移除工作区登记" },
  "workspace/not-found": { retryable: false, message: "workspace not found" },
  "workspace/default-unavailable": { retryable: false, message: "configured default workspace is unavailable" },
  "workspace/attach-failed": { retryable: false, message: "session was created but could not join the workspace" },
  "workspace/unavailable": { retryable: false, message: "this host composes no workspace controller" },
  "stream/unknown-subscription": { retryable: false, message: "unknown subscription" },
  "stream/gap": { retryable: true, message: "stream sequence gap" },
  "stream/rebaseline-required": { retryable: true, message: "stream requires rebaseline" },
  "interaction/unknown-pending": { retryable: false, message: "unknown pending interaction" },
  "interaction/conflict": { retryable: false, message: "interaction already settled with a different answer" },
  "interaction/unavailable": { retryable: false, message: "interaction unavailable" },
  "interaction/expired": { retryable: false, message: "interaction expired" },
  "interaction/turn-ended": { retryable: false, message: "owning turn ended" },
  "interaction/revoked": { retryable: false, message: "authorization revoked" },
  "interaction/answer-path-mismatch": { retryable: false, message: "wrong answer path for this interaction" },
  "file/not-found": { retryable: false, message: "deliverable coordinate or file not found" },
  "file/too-large": { retryable: false, message: "file or window exceeds the configured limit" },
  "file/not-regular-file": { retryable: false, message: "target is not a regular file" },
  "file/binary-unsupported": { retryable: false, message: "binary content requires purpose download" },
  "file/conflict": { retryable: true, message: "file changed since the last read" },
  "file/unavailable": { retryable: false, message: "file service unavailable on this host" },
  "file/resource-forbidden": { retryable: false, message: "resource is not a permitted dependency of this deliverable" },
  "file/preview-failed": { retryable: false, message: "document conversion failed" },
  "file/preview-busy": { retryable: true, message: "document preview capacity is busy" },
  "file/cancelled": { retryable: false, message: "file operation was cancelled" },
  "dsh/target-changed": { retryable: false, message: "task target no longer exists or is no longer bound" },
  "dsh/host-offline": { retryable: true, message: "DSH host is offline" },
  "dsh/result-unknown": { retryable: false, message: "DSH result is unknown; reconcile the original request" },
  "dispatch/config-mismatch": { retryable: false, message: "dispatch model configuration does not match target or binding" },
  "dispatch/config-unavailable": { retryable: false, message: "dispatch model catalog or configuration is unavailable" },
  "timeline/truncated": { retryable: false, message: "Timeline snapshot was truncated" },
  "timeline/not-found": { retryable: false, message: "Timeline tree not found" },
  "dev-preview/unavailable": { retryable: false, message: "当前电脑未开放本地网页预览" },
  "dev-preview/port-forbidden": { retryable: false, message: "该端口不在允许预览的开发服务范围内" },
  "dev-preview/port-unreachable": { retryable: true, message: "宿主机该端口未检测到运行中的本地服务" },
  "dev-preview/session-not-found": { retryable: false, message: "预览会话已关闭或过期，请重新打开" },
  "dev-preview/limit-reached": { retryable: true, message: "当前活跃预览会话已达上限，请关闭后重试" },
  "dev-preview/redirect-blocked": { retryable: false, message: "已拦截跳转到非当前预览端口或外部地址" },
  "dev-preview/upstream-timeout": { retryable: true, message: "宿主机开发服务响应超时" },
  "dev-preview/body-too-large": { retryable: false, message: "请求或响应体积超过预览通道上限" },
  "terminal/unavailable": { retryable: false, message: "终端不存在或已关闭" },
  "terminal/limit-reached": { retryable: false, message: "该会话终端数量已达上限，请先关闭闲置终端" },
  "terminal/control-unavailable": { retryable: false, message: "当前终端为只读或进程已退出" },
  "device/not-ready": { retryable: true, message: "device has not reported capabilities" },
  "device/unknown-tool": { retryable: false, message: "tool id not reported by the device" },
  "device/scope-not-granted": { retryable: false, message: "required scope is not granted" },
  "device/permission-denied": { retryable: false, message: "android permission missing or revoked" },
  "device/special-access-required": { retryable: false, message: "special access must be enabled in system settings" },
  "device/timeout": { retryable: true, message: "device call exceeded its deadline" },
  "device/cancelled": { retryable: false, message: "device call was cancelled" },
  "device/conflict": { retryable: false, message: "same callId with different arguments" },
  "device/offline": { retryable: true, message: "device connection is gone" },
  "device/too-large": { retryable: false, message: "result exceeds the frame budget and cannot be chunked" },
  "device/not-foreground": { retryable: true, message: "tool requires the app in the foreground" },
  "device/user-rejected": { retryable: false, message: "the device user declined this operation" },
  "device/revoked": { retryable: false, message: "device authorization was revoked" },
  "device/permission-expired": { retryable: false, message: "task permission or authorization request expired" },
  "device/permission-revoked": { retryable: false, message: "phone policy revoked access or paused model access" },
  "device/stale-observation": { retryable: false, message: "observe again before using nodes or coordinates" },
  "device/control-busy": { retryable: false, message: "another task holds the UI control lease" },
  "device/locked": { retryable: false, message: "unlock the phone using system authentication" },
  "device/model-unsupported": { retryable: false, message: "the active model route does not support image input" },
  "device/capture-unavailable": { retryable: false, message: "screen capture is protected, unavailable or cannot be attributed safely" },
  "device/submission-checkpoint-required": { retryable: false, message: "a verified submission checkpoint or user handoff is required" },
  "device/intent-not-resolved": { retryable: false, message: "resource intent has no access rights until actual selection is verified" },
  "device/selection-changed": { retryable: false, message: "selected resource differs from the request and needs a new confirmation" },
  "device/continuation-invalid": { retryable: false, message: "continuation owner, generation, connection or lifetime is no longer valid" },
  "device/result-unknown": { retryable: false, message: "operation was dispatched but its outcome is unknown; verify before acting again" },
  "device/task-not-found": { retryable: false, message: "task is not available to this source" },
  "device/task-ended": { retryable: false, message: "task has ended; execution cannot be resumed" },
  "device/artifact-unavailable": { retryable: false, message: "artifact is expired, incomplete or unavailable to this task" },
  "device/unavailable": { retryable: false, message: "device tool channel unavailable" },
  "forge/unavailable": { retryable: true, message: "当前电脑未开启代码评审服务或暂不可用" },
  "forge/unrecognized-url": { retryable: false, message: "未能识别该 PR / MR 链接" },
  "forge/unauthenticated": { retryable: false, message: "代码平台未登录，请先在电脑端完成认证" },
  "forge/not-found": { retryable: false, message: "未找到对应的 PR / MR 或无权查看" },
  "forge/stale": { retryable: true, message: "提交已更新，请刷新后重试" },
  "forge/rate-limited": { retryable: true, message: "代码平台请求受限，请稍后重试" },
  "internal/bridge-error": { retryable: false, message: "bridge internal error" },
  "internal/upstream-error": { retryable: true, message: "upstream DSH call failed" },
  "internal/upstream-timeout": { retryable: true, message: "upstream DSH call timed out" },
  "internal/unsupported-dsh-version": { retryable: false, message: "unsupported DSH version" },
  "internal/not-implemented": { retryable: false, message: "not implemented" },
};

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

export class BridgeError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly traceId?: string;

  constructor(code: string, message?: string, details?: Record<string, unknown>, traceId?: string) {
    const definition = ERROR_DEFINITIONS[code];
    super(message ?? definition?.message ?? code);
    this.name = "BridgeError";
    this.code = code;
    this.retryable = definition?.retryable ?? false;
    this.details = details;
    this.traceId = traceId;
  }

  toWire(): WireError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.traceId === undefined ? {} : { traceId: this.traceId }),
    };
  }
}

/** Normalize any thrown value into a wire error; unknown failures become internal/bridge-error. */
export function toWireError(error: unknown, code = "internal/bridge-error"): WireError {
  if (error instanceof BridgeError) return error.toWire();
  if (error instanceof Error) return new BridgeError(code, error.message).toWire();
  return new BridgeError(code, String(error)).toWire();
}

/** Errors that end the connection with an error frame followed by bye (protocol.md §4.1). */
export const FATAL_CODES = new Set<string>([
  "protocol/version-unsupported",
  "protocol/bad-frame",
  "protocol/unsupported-capability",
  "protocol/not-authenticated",
  "auth/challenge-expired",
  "auth/bad-proof",
  "auth/unknown-binding",
  "auth/binding-revoked",
  "auth/epoch-mismatch",
  "auth/certificate-expired",
  "auth/role-forbidden",
  "transport/frame-too-large",
  "transport/rate-limited",
  "transport/backpressure",
  "transport/idle-timeout",
]);
