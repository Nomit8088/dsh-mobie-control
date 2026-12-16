import { chatTurnActive } from "../../chat/index.ts";
import { latestTurnRunning } from "../../chat/transcript.ts";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import type { PlatformBusinessState } from "../../store/platform-business.ts";
import type { FileFailure } from "./types.ts";

export function isTurnRunning(state: PlatformBusinessState, sessionId: string): boolean {
  const boundary = state.chat?.turnBoundary;
  if (boundary?.running) return true;
  if (boundary === undefined && chatTurnActive(state.chat)) return true;
  if (boundary && state.chat?.streaming && state.chat.streaming.startedAfterSeq >= boundary.seq) return true;
  return boundary?.running ?? latestTurnRunning(state.history) ??
    state.sessions?.some((row) => row.sessionId === sessionId && row.running === true) ?? false;
}

export function failureLabel(error: unknown, fallback: string): string {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "resource/not-found": return "此会话已不可用，可能已失去访问权限";
    case "permission/denied": return "当前账号不再有权执行此操作";
    case "revision/conflict": return "设置已变更，请刷新后重新编辑";
    case "goal/stale-revision": return "计划已变更，请重新打开计划后再编辑";
    case "goal/not-found": return "计划已被移除，请刷新后核对";
    case "authority/unavailable": return "平台中心或授权服务暂不可用，未能确认操作";
    case "operation/conflict": return "操作发生冲突，请刷新并核对当前状态";
    case "interaction/conflict": return "该请求已被处理或发生冲突，请刷新核对原会话";
    case "interaction/expired": return "该请求已过期，请刷新原会话";
    case "interaction/revoked": return "该请求授权已撤销";
    case "interaction/unavailable": return "该请求当前不可用或已失效，请刷新原会话";
    case "interaction/unknown-pending": return "未找到该待处理请求，可能已结束，请刷新核对";
    case "interaction/answer-path-mismatch": return "回答路径已变更，请刷新后在原会话重新提交";
    case "session/steer-unavailable": return "当前回合暂时无法介入，草稿已保留";
    case "session/queue-item-not-found": return "这条消息已发送或已移出队列";
    case "session/agent-busy": return "本轮结束后可修改";
    case "control/model-unavailable": return "此电脑暂时无法切换模型";
    case "control/permission-unavailable": return "此电脑暂未开放权限预设切换";
    case "control/invalid-permission": return "所选权限预设无效，请刷新后重试";
    case "control/preset-unavailable": return "此电脑暂未开放 Agent 预设切换";
    case "agent-preset/locked": return "会话已开始，Agent 预设不可修改";
    case "agent-preset/not-found": return "所选 Agent 预设已不可用，请刷新后重试";
    case "attachment/not-found":
    case "attachment/expired": return "附件已过期或不可用，请移除并重新添加";
    case "dev-preview/unavailable": return "此电脑未开放本地网页预览";
    case "dev-preview/port-forbidden": return "该端口不在允许预览的开发服务范围内";
    case "dev-preview/port-unreachable": return "宿主机该端口未检测到运行中的本地服务";
    case "dev-preview/session-not-found": return "预览会话已过期或关闭，请重新打开";
    case "dev-preview/limit-reached": return "活跃预览会话已达上限，请关闭后重试";
    case "operation/unknown":
    case "transport/request-timeout": return "未能确认操作结果。请先刷新并核对，避免重复提交";
    default: return fallback;
  }
}

export function fileFailure(error: unknown, fallback: string): FileFailure {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "file/not-found":
    case "file/absent":
    case "file/not-regular-file": return { message: "源文件或交付声明不可用", retry: true };
    case "file/workspace-unverified": return { message: "无法确认源文件位于此会话的工作区内" };
    case "resource/not-found":
    case "session/not-found":
    case "permission/denied":
    case "auth/role-forbidden": return { message: "此会话的访问权限已失效" };
    case "authority/unavailable": return { message: "电脑连接或授权服务暂不可用", retry: true };
    case "transport/request-timeout": return { message: "读取超时，请检查电脑连接后重试", retry: true };
    case "file/conflict": return { message: "文件版本已变化，请重新读取", retry: true };
    case "file/preview-too-large": return { message: "文件超出预览大小上限", download: true };
    case "file/too-large": return { message: "文件超出读取上限" };
    case "file/preview-unsupported":
    case "file/binary-unsupported": return { message: "此文件无法预览", download: true };
    case "file/preview-failed": return { message: "电脑未能生成 PDF 预览", retry: true, download: true };
    case "file/preview-busy": return { message: "电脑的文件预览服务繁忙", retry: true, download: true };
    case "file/unavailable": return { message: "暂时无法读取源文件", retry: true };
    case "protocol/unsupported-capability": return { message: "此电脑未提供交付文件读取" };
    default: return { message: fallback, retry: true };
  }
}

export function attachmentFailure(error: unknown): { message: string; retry?: boolean } {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "protocol/args-invalid":
    case "session/attachment-invalid": return { message: "此图片引用无效或完整性校验失败" };
    case "session/attachment-too-large": return { message: "历史图片超出大小或像素上限" };
    case "session/attachment-busy": return { message: "历史图片读取繁忙，请稍后重试", retry: true };
    case "session/attachment-unavailable":
    case "protocol/unsupported-capability": return { message: "此电脑暂不支持读取历史图片" };
    case "session/attachment-read-failed": return { message: "未能从电脑读取此图片", retry: true };
    case "resource/not-found":
    case "session/not-found":
    case "permission/denied": return { message: "此会话已不可用，可能已失去访问权限" };
    case "authority/unavailable":
    case "transport/request-timeout": return { message: "读取历史图片超时或连接不可用", retry: true };
    default: return { message: "无法读取历史图片", retry: true };
  }
}
