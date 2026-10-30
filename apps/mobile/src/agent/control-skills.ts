/** Small model-facing surface: source, task, generation and operation IDs stay in the controller. */
import type { ControlAction, ControlOperationName, PermissionTarget } from "../device/control-types.ts";
import type { DeviceSkill, SkillContext, SkillFieldSpec } from "./skills.ts";
export interface LocalControlContext {
  execute(operation: ControlOperationName, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  requestAccess(input: { requestKey: string; target: PermissionTarget; actions: ControlAction[]; purpose?: string }, signal?: AbortSignal): Promise<unknown>;
  status(): Promise<unknown>;
  operationGet(operationId: string): Promise<unknown>;
  bufferText(text: string, mediaType?: string, signal?: AbortSignal): Promise<unknown>;
}
const field = (type: SkillFieldSpec["type"], required = false): SkillFieldSpec => ({ type, required });
const resource = { resourceId: field("string", true) };
function operation(id: string, title: string, name: ControlOperationName, fields: Record<string, SkillFieldSpec>, risk: DeviceSkill["risk"] = "read"): DeviceSkill {
  const verificationHint = name.startsWith("ui.") && name !== "ui.observe"
    ? " 动作后旧观察失效；若结果含observation且observeRequired=false，可用该新观察继续，否则先重新观察。verification只表示回读或目标界面核验，静稳不表示业务完成；已派发或结果未知的操作不得自动重复。"
    : "";
  return { id, title, description: title + "；仅使用已登记资源引用，权限由手机统一服务校验，等待结果不表示操作完成。" + verificationHint, risk, policyManaged: true,
    fields, summarize: (args) => title + (typeof args.resourceId === "string" ? " · " + args.resourceId : ""),
    execute: async (args, context, signal) => {
      if (!context.control) throw new Error("device/identity-invalid");
      return context.control.execute(name, args, signal);
    } };
}
export const CONTROL_SKILLS: readonly DeviceSkill[] = [
  { id: "device_request_access", title: "申请当前任务权限", description: "为当前任务申请资源权限。targetJson为{kind:'resource',resourceId}或{kind:'intent',intent:{kind:'file'|'app',selection:'existing'|'create',displayNameHint?,locationHint?,mimeTypes?,packageHint?}}；提示不是访问路径。actionsJson为操作数组。", risk: "read", policyManaged: true,
    fields: { requestKey: field("string", true), targetJson: field("string", true), actionsJson: field("string", true), purpose: field("string") },
    summarize: () => "在手机申请当前任务所需资源权限",
    async execute(args, context, signal) {
      if (!context.control) throw new Error("device/identity-invalid");
      const target = JSON.parse(String(args.targetJson)) as PermissionTarget;
      const actions = JSON.parse(String(args.actionsJson)) as ControlAction[];
      return context.control.requestAccess({ requestKey: String(args.requestKey), target, actions, ...(typeof args.purpose === "string" ? { purpose: args.purpose } : {}) }, signal);
    } },
  { id: "device_task_status", title: "查询手机任务", description: "查询当前手机逻辑任务状态，不提供续接凭据。", risk: "read", policyManaged: true, fields: {}, summarize: () => "查询当前手机任务", execute: async (_args, context) => { if (!context.control) throw new Error("device/identity-invalid"); return context.control.status(); } },
  { id: "device_file_buffer", title: "准备文件文本", description: "将文本保存为当前任务的受控内容引用；不写目标文件。返回artifactId供创建/修改文件使用。最多16000字符。", risk: "read", policyManaged: true,
    fields: { text: field("string", true), mediaType: field("string") }, summarize: () => "准备当前任务的文件内容缓冲", execute: async (args, context, signal) => { if (!context.control) throw new Error("device/identity-invalid"); return context.control.bufferText(String(args.text), typeof args.mediaType === "string" ? args.mediaType : undefined, signal); } },
  { id: "device_operation_get", title: "核验手机操作结果", description: "查询当前任务已有operationId的结果，不重放操作。", risk: "read", policyManaged: true, fields: { operationId: field("string", true) }, summarize: () => "核验已有手机操作结果", execute: async (args, context) => { if (!context.control) throw new Error("device/identity-invalid"); return context.control.operationGet(String(args.operationId)); } },
  operation("device_ui_observe", "观察允许的应用", "ui.observe", { ...resource, nodes: field("boolean"), image: field("boolean") }),
  operation("device_ui_tap", "点击当前观察的节点", "ui.tap", { observationId: field("string", true), nodeId: field("string", true) }, "external"),
  operation("device_ui_long_press", "长按当前观察的节点", "ui.longPress", { observationId: field("string", true), nodeId: field("string", true) }, "external"),
  operation("device_ui_scroll", "滚动当前观察的节点", "ui.scroll", { observationId: field("string", true), nodeId: field("string", true), direction: field("string", true) }, "external"),
  operation("device_ui_set_text", "输入当前观察的节点", "ui.setText", { observationId: field("string", true), nodeId: field("string", true), text: field("string", true) }, "external"),
  operation("device_ui_open_app", "打开允许的应用", "ui.openApp", resource, "external"),
  operation("device_ui_back", "返回并核验应用窗口", "ui.back", { observationId: field("string", true) }, "external"),
  operation("device_file_list", "列出已登记目录", "file.list", { ...resource, cursor: field("string"), limit: field("integer") }),
  operation("device_file_search", "检索已登记目录", "file.search", { ...resource, query: field("string", true), cursor: field("string"), limit: field("integer") }),
  operation("device_file_read", "读取已登记文件", "file.read", { ...resource, offset: field("integer"), maxBytes: field("integer") }),
  operation("device_file_create", "创建目录内文件", "file.create", { ...resource, name: field("string", true), mediaType: field("string"), artifactId: field("string", true) }, "write-local"),
  operation("device_file_modify", "修改已登记文件", "file.modify", { ...resource, expectedVersion: field("string", true), artifactId: field("string", true) }, "write-local"),
  operation("device_file_rename", "重命名已登记文件", "file.rename", { ...resource, expectedVersion: field("string", true), name: field("string", true) }, "write-local"),
  operation("device_file_move", "移动已登记文件", "file.move", { ...resource, expectedVersion: field("string", true), destinationResourceId: field("string", true), name: field("string"), destinationExpectedVersion: field("string") }, "write-local"),
  operation("device_file_delete", "删除已登记文件", "file.delete", { ...resource, expectedVersion: field("string", true) }, "write-local"),
  operation("device_media_search", "检索授权相册元数据", "media.recent", { ...resource, days: field("integer"), limit: field("integer") }),
  operation("device_calendar_read", "读取授权日历", "calendar.upcoming", { ...resource, days: field("integer"), limit: field("integer") }),
];
export function controlSkills(context: SkillContext): readonly DeviceSkill[] { return context.control ? CONTROL_SKILLS : []; }
