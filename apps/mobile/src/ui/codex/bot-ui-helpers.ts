/**
 * Pure-TS presentation helpers for Bot chat tools, 6-tuple confirmations,
 * and personal routine schedules. Zero React Native imports for direct `node --test`.
 */
import {
  BOT_CAP_COMPUTER,
  isCompleteBrowserPreview,
  isBotChatImageMimeType,
  type BotChatFeatures,
  type BotComputerContext,
  type BotComputerExecPolicy,
  type BotComputerStateMode,
  type BotContextV1,
  type BotMemoryCategory,
  type BotPendingConfirmation,
  type BotPersonaPreset,
  type BotSchedule,
} from "@dsh-mobile/protocol";
import { isChromeTool } from "../../computer/browser.ts";
import type { BotToolActivity } from "../../store/bot-store.ts";
import { botDshApprovalTarget, isBotDshWriteTool } from "../../store/bot-dsh-view.ts";
import { DISPATCH_PREVIEW_STEP } from "../../store/private-steps.ts";

export type BotToolPresentationKind = "web" | "search" | "schedule" | "download" | "computer" | "terminal" | "tool";

export interface HumanizedBotTool {
  readonly kind: BotToolPresentationKind;
  readonly label: string;
  readonly detail?: string;
  readonly blocked: boolean;
}

export function botFirstMessageExamples(features?: BotChatFeatures) {
  const examples = [];
  if (features?.webRead === "available") {
    examples.push({ label: "总结网页", text: "请总结这个网页的要点，并附上来源链接：" });
  } else if (features?.webSearch === "available") {
    examples.push({ label: "联网查资料", text: "请查找关于这个主题的最新资料，并列出来源：" });
  }
  if (features?.attachmentMimeTypes.includes("application/pdf")) {
    examples.push({ label: "提取 PDF 待办", text: "请从我附上的 PDF 里提取待办，按事项、负责人和截止时间列出。" });
  } else if (features?.attachmentMimeTypes.some(mime => !isBotChatImageMimeType(mime))) {
    examples.push({ label: "整理文档", text: "请把我附上的文档整理成要点，并指出需要进一步确认的事项。" });
  } else if (features?.imageModels.length && features.attachmentMimeTypes.some(isBotChatImageMimeType)) {
    examples.push({ label: "解读图片", text: "请描述我附上的图片，列出用得上的关键信息。" });
  }
  if (examples.length < 2) examples.push({ label: "整理想法", text: "请帮我把下面的想法整理成清晰的行动计划：" });
  if (examples.length < 2) examples.push({ label: "起草消息", text: "请帮我按下面的背景起草一条简明、自然的消息：" });
  return examples;
}

const BLOCKED_PATTERN = /blocked|blocked-app|exec-denied|protected|ssrf|private|loopback|disallowed|forbidden|拦截|禁止访问|非公网|敏感应用|受保护/i;

export function humanizeBotComputerError(code: string, fallback?: string, ownerBotName?: string): string {
  switch (code) {
    case "computer/unavailable":
      return "Mac 宿主机守护进程未连接或未启用，请检查 Mac mini 运行状态。";
    case "computer/permission-missing":
      return "Mac 缺少「录屏与系统录音」或「辅助功能」系统授权，请在 Mac mini 系统设置中授权后重试。";
    case "computer/screen-locked":
      return "Mac 当前处于锁屏状态，桌面画面与 GUI 操作暂不可用（配置查询与审批命令仍可用）。";
    case "computer/host-busy":
      return "检测到你正在 Mac 本机操作键鼠，Bot 已自动暂停礼让。";
    case "computer/blocked-app":
      return "副屏前台命中受保护的敏感应用（如钥匙串/密码管理器），Bot 已自动拦截，请改由手机人工接管处理。";
    case "computer/takeover-active":
      return "当前处于人工接管模式，已暂停 Bot 键鼠操作；点击「交还 Bot」后继续。";
    case "computer/model-no-vision":
      return "当前所选模型不支持图片输入，无法执行视觉桌面操作，请切换支持图片的模型。";
    case "computer/exec-denied":
      return "该本机命令触及宿主机安全护栏（提权、系统安全配置或密钥路径），已被硬性拒绝。";
    case "computer/exec-timeout":
      return "Mac 本机命令执行超时并已中止，请缩小范围或延长超时后重试。";
    case "computer/busy-by-other-bot":
      return ownerBotName?.trim()
        ? `另一只 Bot（${ownerBotName.trim()}）正在使用 Mac 副屏，请稍后再试。`
        : "另一只 Bot 正在使用 Mac 副屏，请稍后再试。";
    default:
      return fallback || "Mac 电脑控制操作失败，请稍后重试。";
  }
}

export const BOT_PERSONA_PRESET_OPTIONS: readonly {
  readonly value: BotPersonaPreset;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    value: "default",
    label: "默认自然",
    description: "温和、直接、有条理，像可靠的个人助理一样交流。",
  },
  {
    value: "companion",
    label: "随和陪伴",
    description: "轻松亲切、少一点公文味，适合日常聊天、规划与思考整理。",
  },
  {
    value: "assistant",
    label: "高效助理",
    description: "先给结论与下一步行动清单，聚焦推进事项与落地执行。",
  },
  {
    value: "expert",
    label: "严谨专家",
    description: "重视依据、边界条件与风险提示，适合技术或专业分析。",
  },
  {
    value: "concise",
    label: "极简直给",
    description: "能一句话说清绝不展开，默认精炼短句与要点。",
  },
  {
    value: "custom",
    label: "完全自定义",
    description: "不附加预设人格模板，仅遵循你的自定义指令与节点安全边界。",
  },
] as const;

export function formatPersonaPresetLabel(preset?: BotPersonaPreset): string {
  const effective = preset ?? "default";
  return BOT_PERSONA_PRESET_OPTIONS.find(option => option.value === effective)?.label ?? "默认自然";
}

export const BOT_MEMORY_CATEGORY_LABELS: Readonly<Record<BotMemoryCategory, string>> = {
  profile: "个人画像",
  preference: "偏好风格",
  fact: "事实背景",
  project: "项目进展",
  workflow: "工作流程",
  rule: "固定规则",
  other: "其他",
};

export function formatBotMemoryCategory(category: BotMemoryCategory): string {
  return BOT_MEMORY_CATEGORY_LABELS[category] ?? "其他";
}

export const BOT_COMPUTER_EXEC_POLICY_OPTIONS: readonly {
  readonly value: BotComputerExecPolicy;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}[] = [
  {
    value: "smart",
    label: "智能授权（推荐）",
    shortLabel: "智能授权",
    description: "只读命令自动放行；常规变更首次审批可勾选「本回合免再问」；高危命令始终确认。",
  },
  {
    value: "auto_safe",
    label: "本 Bot 自动执行",
    shortLabel: "自动执行",
    description: "只读与常规本地命令自动放行；删除、权限变更、外联等高危命令仍始终弹窗确认。",
  },
  {
    value: "always_ask",
    label: "每次都确认",
    shortLabel: "每次确认",
    description: "除硬禁红线外，每次本机命令均需管理员手动批准，不开启本回合免再问。",
  },
] as const;

export function formatBotComputerExecPolicyLabel(policy?: BotComputerExecPolicy): string {
  const effective = policy ?? "smart";
  const matched = BOT_COMPUTER_EXEC_POLICY_OPTIONS.find(option => option.value === effective);
  return matched?.shortLabel ?? "智能授权";
}

export interface OtherBotComputerOwnerNotice {
  readonly ownerBotId: string;
  readonly ownerName: string;
  readonly message: string;
}

export function describeOtherBotComputerOwner(
  computer: BotComputerContext | null | undefined,
  currentBotId?: string | null,
): OtherBotComputerOwnerNotice | null {
  if (!computer?.activeOwnerBotId || !currentBotId) return null;
  if (computer.activeOwnerBotId === currentBotId) return null;
  const ownerName = computer.activeOwnerBotName?.trim() || computer.activeOwnerBotId;
  return {
    ownerBotId: computer.activeOwnerBotId,
    ownerName,
    message: `另一只 Bot（${ownerName}）正在使用 Mac 副屏`,
  };
}

export function canManageBotComputerSettings(
  context: BotContextV1 | null | undefined,
  computer: BotComputerContext | null | undefined,
  revoked: boolean,
): boolean {
  return Boolean(
    !revoked &&
    context?.negotiatedCaps.includes(BOT_CAP_COMPUTER) &&
    computer?.enabled === true,
  );
}

export function shouldShowBotComputerEntry(
  context: BotContextV1 | null | undefined,
  computer: BotComputerContext | null | undefined,
  revoked: boolean,
): boolean {
  return Boolean(
    canManageBotComputerSettings(context, computer, revoked) &&
    computer?.botEnabled !== false,
  );
}

export interface BotComputerCapsuleState {
  readonly label: string;
  readonly tone: "idle" | "online" | "warn" | "danger" | "muted";
  readonly pulse: boolean;
  readonly accessibilityLabel: string;
}

export function describeBotComputerCapsule(
  computer: BotComputerContext | null | undefined,
  stateMode: BotComputerStateMode | null | undefined,
  currentBotId?: string | null,
): BotComputerCapsuleState | null {
  if (!computer || computer.enabled !== true || computer.botEnabled === false) return null;
  const effectiveMode = stateMode ?? computer.controlMode;
  if (!computer.daemonOnline) {
    return {
      label: "Mac 未连接",
      tone: "muted",
      pulse: false,
      accessibilityLabel: "电脑屏幕，Mac 未连接",
    };
  }
  if (effectiveMode === "human_takeover") {
    return {
      label: "接管中",
      tone: "warn",
      pulse: false,
      accessibilityLabel: "电脑屏幕，人工接管中",
    };
  }
  if (computer.screenLocked) {
    return {
      label: "已锁屏",
      tone: "danger",
      pulse: false,
      accessibilityLabel: "电脑屏幕，Mac 已锁屏，仅命令可用",
    };
  }
  if (!computer.tccReady) {
    return {
      label: "权限缺失",
      tone: "danger",
      pulse: false,
      accessibilityLabel: "电脑屏幕，Mac 缺少录屏或辅助功能权限",
    };
  }
  if (effectiveMode === "yielding") {
    return {
      label: "本机使用中",
      tone: "warn",
      pulse: false,
      accessibilityLabel: "电脑屏幕，本机使用中，Bot 已礼让",
    };
  }
  const otherOwner = describeOtherBotComputerOwner(computer, currentBotId);
  if (otherOwner) {
    return {
      label: "其他 Bot 占用",
      tone: "warn",
      pulse: false,
      accessibilityLabel: `电脑屏幕，${otherOwner.message}`,
    };
  }
  if (effectiveMode === "bot_active") {
    return {
      label: "正在操作 Mac",
      tone: "online",
      pulse: true,
      accessibilityLabel: "电脑屏幕，Bot 正在操作 Mac",
    };
  }
  if (effectiveMode === "estop") {
    return {
      label: "已急停",
      tone: "danger",
      pulse: false,
      accessibilityLabel: "电脑屏幕，已触发急停",
    };
  }
  return {
    label: "电脑屏幕",
    tone: "idle",
    pulse: false,
    accessibilityLabel: "打开 Mac 电脑屏幕",
  };
}

export function describeBotComputerModalStatus(
  computer: BotComputerContext | null | undefined,
  stateMode: BotComputerStateMode | null | undefined,
  currentBotId?: string | null,
): { readonly label: string; readonly tone: "idle" | "online" | "warn" | "danger" | "muted" } {
  if (!computer || !computer.daemonOnline) return { label: "Mac 未连接", tone: "muted" };
  const effectiveMode = stateMode ?? computer.controlMode;
  if (computer.screenLocked) return { label: "已锁屏", tone: "danger" };
  if (!computer.tccReady) return { label: "权限缺失", tone: "danger" };
  if (effectiveMode === "human_takeover") return { label: "接管中", tone: "warn" };
  if (describeOtherBotComputerOwner(computer, currentBotId)) return { label: "其他 Bot 使用中", tone: "warn" };
  if (effectiveMode === "bot_active") return { label: "Bot 操作中", tone: "online" };
  if (effectiveMode === "yielding") return { label: "本机使用中", tone: "warn" };
  if (effectiveMode === "estop") return { label: "已急停", tone: "danger" };
  return { label: "只读观看", tone: "idle" };
}

export function isBotComputerToolName(toolName: string): boolean {
  return toolName.trim().toLowerCase().startsWith("bot_computer_");
}

export interface BotComputerStatusStrip {
  readonly label: string;
  readonly actionLabel: string;
  readonly tone: "warn" | "danger";
  readonly accessibilityLabel: string;
}

/**
 * Slim sub-header attention strip in `BotChatScreen`.
 * Intentionally shown ONLY on high-attention / warning states (human takeover,
 * host-busy yielding, screen locked, missing TCC, other Bot holding display, or E-Stop)
 * so normal idle and own `bot_active` (which already renders the inline 16:10 turn preview card)
 * do not duplicate chrome below the top bar.
 */
export function describeBotComputerStatusStrip(
  computer: BotComputerContext | null | undefined,
  stateMode: BotComputerStateMode | null | undefined,
  stateReason?: string | null,
  currentBotId?: string | null,
): BotComputerStatusStrip | null {
  if (!computer || computer.enabled !== true || computer.botEnabled === false || !computer.daemonOnline) return null;
  const effectiveMode = stateMode ?? computer.controlMode;
  if (effectiveMode === "human_takeover") {
    return {
      label: "正在人工接管 Mac，Bot 已暂停键鼠操作",
      actionLabel: "回到屏幕",
      tone: "warn",
      accessibilityLabel: "正在人工接管 Mac，点击回到电脑屏幕",
    };
  }
  if (computer.screenLocked) {
    return {
      label: "Mac 当前已锁屏，桌面画面与 GUI 暂不可用",
      actionLabel: "查看",
      tone: "danger",
      accessibilityLabel: "Mac 当前已锁屏，点击查看详情",
    };
  }
  if (!computer.tccReady) {
    return {
      label: "Mac 缺少录屏或辅助功能系统授权（TCC）",
      actionLabel: "查看",
      tone: "danger",
      accessibilityLabel: "Mac 缺少系统授权，点击查看详情",
    };
  }
  if (effectiveMode === "yielding") {
    const suffix = stateReason?.trim() ? `（${stateReason.trim()}）` : "";
    return {
      label: `检测到本机正在使用 Mac，Bot 已自动礼让${suffix}`,
      actionLabel: "查看屏幕",
      tone: "warn",
      accessibilityLabel: "本机正在使用 Mac，点击查看电脑屏幕",
    };
  }
  const otherOwner = describeOtherBotComputerOwner(computer, currentBotId);
  if (otherOwner) {
    return {
      label: `${otherOwner.message}，当前 Bot 将自动排队等待`,
      actionLabel: "查看屏幕",
      tone: "warn",
      accessibilityLabel: `${otherOwner.message}，点击查看电脑屏幕`,
    };
  }
  if (effectiveMode === "estop") {
    return {
      label: "已触发 Mac 控制急停，已恢复只读状态",
      actionLabel: "查看状态",
      tone: "danger",
      accessibilityLabel: "已触发急停，点击查看电脑屏幕状态",
    };
  }
  return null;
}

/** Phase 2/3 connector and DSH tools: [running, completed, failed, awaiting confirmation]. */
const CONNECTOR_TOOL_LABELS: Readonly<Record<string, readonly [string, string, string, string?]>> = {
  bot_gitlab_read: ["正在读取 GitLab", "已读取 GitLab", "读取 GitLab 未完成"],
  bot_gitlab_write: ["正在写入 GitLab", "已写入 GitLab", "写入 GitLab 未完成", "等待确认写入 GitLab"],
  bot_cteam_read: ["正在查询 CTeam 工作项", "已查询 CTeam 工作项", "查询 CTeam 未完成"],
  bot_obsidian_read: ["正在读取 Obsidian 笔记", "已读取 Obsidian 笔记", "读取 Obsidian 笔记未完成"],
  bot_obsidian_write: ["正在写入 Obsidian 笔记", "已写入 Obsidian 笔记", "写入 Obsidian 笔记未完成", "等待确认写入 Obsidian 笔记"],
  bot_dsh_read: ["正在查看 DSH 主机", "已查看 DSH 主机", "查看 DSH 主机未完成"],
  bot_resolve_execution_target: ["正在核对委托目标", "已查询委托目标", "委托目标待核实"],
  bot_dsh_personal: ["正在处理个人会话", "已返回个人会话信息", "个人会话操作待核实", "等待确认加入个人队列"],
  bot_dsh_dispatch: ["正在处理 DSH 派发请求", "已处理 DSH 派发请求", "DSH 派发请求处理失败", "等待确认派发任务到 DSH 主机"],
  bot_dsh_stop: ["正在处理 DSH 停止请求", "已处理停止请求，是否停止待核实", "DSH 停止请求处理失败", "等待确认请求停止指定会话的当前回合"],
  bot_thread_suggest_new: ["正在整理话题建议", "已建议另开话题", "话题建议未完成"],
};

export function humanizeBotTool(tool: Pick<BotToolActivity, "toolName" | "phase" | "summary">): HumanizedBotTool {
  const name = tool.toolName.toLowerCase();
  const summary = tool.summary?.trim() || undefined;
  const blocked = Boolean(
    (tool.phase === "failed" || (summary && BLOCKED_PATTERN.test(summary))) &&
    summary &&
    BLOCKED_PATTERN.test(summary),
  );

  if (isChromeTool(name)) {
    return {
      kind: "computer",
      label: tool.phase === "completed" ? "已操作 Mac 专属 Chrome"
        : tool.phase === "failed" ? "专属 Chrome 操作未完成"
          : tool.phase === "awaiting_confirmation" ? "等待确认专属 Chrome 操作" : "正在操作 Mac 专属 Chrome",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_profile") {
    return {
      kind: "computer",
      label:
        tool.phase === "completed"
          ? "已获取 Mac 主机配置"
          : tool.phase === "failed"
            ? "读取 Mac 主机配置未完成"
            : "正在读取 Mac 主机配置",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_observe") {
    return {
      kind: "computer",
      label:
        tool.phase === "completed"
          ? "已捕获 Mac 副屏画面"
          : tool.phase === "failed"
            ? blocked ? "已拦截受保护应用画面" : "查看 Mac 副屏未完成"
            : "正在查看 Mac 副屏画面",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_mouse") {
    return {
      kind: "computer",
      label:
        tool.phase === "completed"
          ? "已完成 Mac 鼠标操作"
          : tool.phase === "failed"
            ? blocked ? "已拦截受保护应用操作" : "Mac 鼠标操作未完成"
            : "正在操控 Mac 鼠标",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_keyboard") {
    return {
      kind: "computer",
      label:
        tool.phase === "completed"
          ? "已完成 Mac 键盘输入"
          : tool.phase === "failed"
            ? blocked ? "已拦截受保护应用输入" : "Mac 键盘输入未完成"
            : "正在向 Mac 输入按键或文本",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_app") {
    return {
      kind: "computer",
      label:
        tool.phase === "completed"
          ? "已切换 Mac 应用窗口"
          : tool.phase === "failed"
            ? blocked ? "已拦截受保护应用切换" : "Mac 应用操作未完成"
            : "正在打开或切换 Mac 应用",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_computer_exec") {
    return {
      kind: "terminal",
      label:
        tool.phase === "awaiting_confirmation"
          ? "等待审批执行 Mac 本机命令"
          : tool.phase === "completed"
            ? "已完成 Mac 本机命令"
            : tool.phase === "failed"
              ? blocked ? "已拦截高风险本机命令" : "Mac 本机命令执行未完成"
              : "正在执行 Mac 本机命令",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }

  if (name === "bot_memory_search") {
    return {
      kind: "tool",
      label: tool.phase === "completed" ? "已检索长期记忆" : tool.phase === "failed" ? "检索记忆未完成" : "正在检索长期记忆",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_memory_save" || name === "bot_memory_update" || name === "bot_memory_delete") {
    const actionLabel =
      name === "bot_memory_delete" ? "删除记忆" : name === "bot_memory_update" ? "更新记忆" : "记录记忆";
    return {
      kind: "tool",
      label:
        tool.phase === "completed"
          ? `已${actionLabel}`
          : tool.phase === "failed"
            ? blocked ? "记忆写入已被安全护栏拦截" : `${actionLabel}未完成`
            : `正在${actionLabel}`,
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_history_search") {
    return {
      kind: "tool",
      label: tool.phase === "completed" ? "已回查早期对话" : tool.phase === "failed" ? "回查早期对话未完成" : "正在回查早期对话",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_skill_read") {
    return {
      kind: "tool",
      label: tool.phase === "completed" ? "已读取 Skill 指南" : tool.phase === "failed" ? "读取 Skill 未完成" : "正在读取 Skill 指南",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  const connectorTool = Object.hasOwn(CONNECTOR_TOOL_LABELS, name) ? CONNECTOR_TOOL_LABELS[name] : undefined;
  if (connectorTool) {
    const [running, completed, failed, awaiting] = connectorTool;
    // A completed tool call may only have opened a preview. Delivery and stop outcomes need their own evidence.
    const requestOnly = tool.phase === "completed" && (name === "bot_dsh_stop" || name === "bot_dsh_dispatch");
    const showSummary = !requestOnly || (name === "bot_dsh_dispatch" && summary === DISPATCH_PREVIEW_STEP);
    return {
      kind: "tool",
      label:
        tool.phase === "awaiting_confirmation" && awaiting
          ? awaiting
          : tool.phase === "completed"
            ? completed
            : tool.phase === "failed"
              ? blocked ? "已被安全策略拦截" : failed
              : running,
      ...(summary && showSummary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("screenshot")) {
    return {
      kind: "web",
      label: tool.phase === "completed" ? "已截取网页截图" : tool.phase === "failed" ? "网页截图未完成" : "正在截取网页截图",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("download")) {
    return {
      kind: "download",
      label:
        tool.phase === "awaiting_confirmation"
          ? "等待确认受控下载"
          : tool.phase === "completed"
            ? "文件已保存至隔离沙箱"
            : tool.phase === "failed"
              ? blocked ? "已拦截受限下载" : "文件下载未完成"
              : "正在下载网页文件",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name === "bot_read_public_url" || name.includes("browser") || name.includes("navigate") || name.includes("extract") || name.includes("fetch")) {
    return {
      kind: "web",
      label:
        tool.phase === "completed"
          ? "已完成只读网页浏览"
          : tool.phase === "failed"
            ? blocked ? "已拦截受限地址（隔离保护）" : "网页访问未完成"
            : "正在只读浏览网页",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("search")) {
    return {
      kind: "search",
      label: tool.phase === "completed" ? "已完成联网检索" : tool.phase === "failed" ? "联网检索未完成" : "正在联网检索",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }
  if (name.includes("schedule")) {
    return {
      kind: "schedule",
      label:
        tool.phase === "awaiting_confirmation"
          ? "等待确认定时例程"
          : tool.phase === "completed"
            ? "定时例程已更新"
            : tool.phase === "failed"
              ? "定时例程操作未完成"
              : "正在处理定时例程",
      ...(summary ? { detail: summary } : {}),
      blocked,
    };
  }

  const phaseText =
    tool.phase === "completed"
      ? "已完成"
      : tool.phase === "failed"
        ? "未完成"
        : tool.phase === "awaiting_confirmation"
          ? "等待确认"
          : "正在处理";
  return {
    kind: "tool",
    label: `${tool.toolName} · ${phaseText}`,
    ...(summary ? { detail: summary } : {}),
    blocked,
  };
}

export interface BotToolGroupSummary {
  readonly total: number;
  readonly completed: number;
  readonly failed: number;
  readonly running: number;
  readonly awaiting: number;
  readonly incomplete: number;
  readonly headline: string;
  readonly activeBrief?: string;
}

export function shouldCollapseBotToolGroup(tools: readonly Pick<BotToolActivity, "toolName" | "phase" | "summary">[]): boolean {
  return tools.length >= 2;
}

export function summarizeBotToolGroup(
  tools: readonly Pick<BotToolActivity, "toolName" | "phase" | "summary">[],
): BotToolGroupSummary {
  let completed = 0;
  let failed = 0;
  let running = 0;
  let awaiting = 0;
  let activeTool: Pick<BotToolActivity, "toolName" | "phase" | "summary"> | null = null;
  for (const tool of tools) {
    if (tool.phase === "completed") completed += 1;
    else if (tool.phase === "failed") failed += 1;
    else if (tool.phase === "awaiting_confirmation") {
      awaiting += 1;
      activeTool = tool;
    } else {
      running += 1;
      activeTool = tool;
    }
  }
  const total = tools.length;
  const incomplete = total - completed;
  const parts: string[] = [`${total} 步工具调用`];
  if (completed === total && total > 0) {
    parts.push("全部完成");
  } else {
    parts.push(`${completed}/${total} 完成`);
    if (failed > 0) parts.push(`${failed} 项未完成`);
    else if (awaiting > 0) parts.push(`${awaiting} 项待审批`);
    else if (running > 0) parts.push(`${running} 项进行中`);
  }
  let activeBrief: string | undefined;
  if (activeTool) {
    const view = humanizeBotTool(activeTool);
    activeBrief = view.detail ? `${view.label} · ${view.detail}` : view.label;
  }
  return {
    total,
    completed,
    failed,
    running,
    awaiting,
    incomplete,
    headline: parts.join(" · "),
    ...(activeBrief ? { activeBrief } : {}),
  };
}

export interface BotConfirmationActionLabels {
  readonly allowTurnGrant: boolean;
  readonly approveOnceLabel: string;
  readonly confirmOnceAgainLabel: string;
  readonly turnGrantLabel?: string;
  readonly confirmTurnAgainLabel?: string;
  readonly rejectLabel: string;
}

export function getBotConfirmationActions(confirmation: BotPendingConfirmation): BotConfirmationActionLabels {
  const view = formatBotConfirmation(confirmation);
  if (confirmation.allowTurnGrant === true && !isBotDshWriteTool(confirmation.toolName)) {
    return {
      allowTurnGrant: true,
      approveOnceLabel: "仅本次允许",
      confirmOnceAgainLabel: "再次点击 · 仅本次允许",
      turnGrantLabel: "本回合免再问",
      confirmTurnAgainLabel: "再次点击 · 本回合免再问",
      rejectLabel: "拒绝",
    };
  }
  return {
    allowTurnGrant: false,
    approveOnceLabel: view.approveLabel,
    confirmOnceAgainLabel: view.confirmAgainLabel,
    rejectLabel: "拒绝",
  };
}

export interface ConfirmationFieldRow {
  readonly label: string;
  readonly value: string;
}

export interface FormattedBotConfirmation {
  readonly title: string;
  readonly summary?: string;
  readonly approveLabel: string;
  readonly confirmAgainLabel: string;
  readonly rows: readonly ConfirmationFieldRow[];
  readonly rawJson?: string;
  readonly approvalDisabled?: true;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  return undefined;
}

function safeHostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl;
  }
}

const GITLAB_WRITE_ACTION_LABELS: Readonly<Record<string, string>> = {
  create_issue: "创建议题",
  comment_issue: "评论议题",
  update_issue: "更新议题",
  create_merge_request: "创建合并请求",
  comment_merge_request: "评论合并请求",
  update_merge_request: "更新合并请求",
};

const OBSIDIAN_WRITE_ACTION_LABELS: Readonly<Record<string, string>> = {
  create_note: "创建笔记",
  append_note: "追加笔记内容",
  update_note: "更新笔记",
};

function connectorWriteRows(tool: string, args: Record<string, unknown>): ConfirmationFieldRow[] {
  const request = args.request && typeof args.request === "object" && !Array.isArray(args.request)
    ? args.request as Record<string, unknown> : args;
  const rows: ConfirmationFieldRow[] = [];
  const add = (label: string, value: unknown) => {
    const rendered = asString(value);
    if (rendered) rows.push({ label, value: rendered.length <= 280 ? rendered : `${rendered.slice(0, 280)}…` });
  };
  const action = asString(request.action) ?? "";
  if (tool === "bot_gitlab_write") {
    add("操作", Object.hasOwn(GITLAB_WRITE_ACTION_LABELS, action) ? GITLAB_WRITE_ACTION_LABELS[action] : "写入 GitLab");
    add("项目", request.projectId ?? request.project);
    add("实例 ID", request.instanceId);
    add("项目内编号", request.iid);
    add("标题", request.title);
    add("来源分支", request.sourceBranch);
    add("目标分支", request.targetBranch);
    add("状态", request.state === "opened" ? "打开" : request.state === "closed" ? "关闭" : undefined);
    if (Array.isArray(request.labels)) add("标签", request.labels.length ? request.labels.join("、") : "清空标签");
    add("正文预览", request.body ?? request.description);
  } else {
    add("操作", Object.hasOwn(OBSIDIAN_WRITE_ACTION_LABELS, action) ? OBSIDIAN_WRITE_ACTION_LABELS[action] : "写入 Obsidian");
    add("笔记路径", request.path);
    add("正文预览", request.content);
  }
  return rows;
}

export function formatBotConfirmation(confirmation: BotPendingConfirmation): FormattedBotConfirmation {
  const args = confirmation.argsPreview ?? {};
  const tool = confirmation.toolName.toLowerCase();
  const rows: ConfirmationFieldRow[] = [];

  let rawJson: string | undefined;
  try {
    if (Object.keys(args).length > 0) rawJson = JSON.stringify(args, null, 2);
  } catch {
    rawJson = undefined;
  }

  if (isBotDshWriteTool(confirmation.toolName)) {
    const target = botDshApprovalTarget(confirmation);
    if (!target) return {
      title: "无法核对 DSH 操作目标",
      summary: "请让 Bot 重新发起请求。",
      approveLabel: "确认操作",
      confirmAgainLabel: "再次点击 · 确认操作",
      rows: [],
      approvalDisabled: true,
    };
    const stop = target.action === "stop";
    const enqueue = target.action === "enqueue";
    const action = stop ? "请求停止指定 DSH 会话的当前回合" : enqueue ? `${target.sessionId ? "接续" : "新建"}会话 · 加入个人队列`
      : target.action === "create_and_send" ? "新建 DSH 会话并派发" : "续发至 DSH 会话";
    const missing = !stop && !target.instruction?.trim();
    const suffix = target.sessionId ? `会话尾号 ${target.sessionId.slice(-8)}。` : "";
    rows.push({ label: "电脑", value: target.hostName }, { label: "电脑 ID", value: target.hostId },
      { label: "工作区", value: target.workspaceName });
    if (target.sessionId) rows.push({ label: "会话 ID", value: target.sessionId });
    if (target.sessionName) rows.push({ label: "会话名称", value: target.sessionName });
    if (target.instruction) rows.push({ label: enqueue ? "本人原文预览" : "指令预览", value: target.instruction });
    return {
      title: action,
      summary: stop ? `${suffix}请求针对执行时该会话的当前回合，可能与预览时不同。是否停止请在工作台核对。` : missing
        ? "无法核对拟发指令，请拒绝并重新提出委托。"
        : `${suffix}${enqueue ? "仅将本人原文加入队列，按顺序投递。" : ""}预览可能已脱敏或截短，请核对后再确认。`,
      ...(missing ? { approvalDisabled: true } : {}),
      approveLabel: stop ? "允许停止" : enqueue ? "允许入队" : "允许派发",
      confirmAgainLabel: stop ? "再次点击 · 确认停止" : enqueue ? "再次点击 · 确认入队" : "再次点击 · 确认派发",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  if (tool === "bot_gitlab_write" || tool === "bot_obsidian_write") {
    const service = tool === "bot_gitlab_write" ? "GitLab" : "Obsidian";
    return {
      title: `确认写入 ${service}`,
      approveLabel: "允许写入",
      confirmAgainLabel: "再次点击 · 确认写入",
      rows: connectorWriteRows(tool, args),
      ...(rawJson ? { rawJson } : {}),
    };
  }

  if (tool === "bot_computer_browser_confirm") {
    const complete = isCompleteBrowserPreview(args);
    for (const [key, label] of Object.entries({
      action: "操作", host: "网站", tabId: "标签页", ref: "页面元素", key: "按键", fileName: "文件名",
      label: "目标", ...(complete && args.action === "select" ? { option: "选项" } : {}),
      textLength: "输入字符数", x: "横坐标", y: "纵坐标",
    })) {
      const value = args[key];
      if (typeof value === "number" || typeof value === "string") rows.push({ label, value: String(value) });
    }
    return {
      title: confirmation.title || "确认 Mac 专属 Chrome 操作",
      ...(complete ? { summary: confirmation.summary } : { approvalDisabled: true, summary: "无法核对操作对象或变更内容。请拒绝并要求重新生成预览。" }),
      approveLabel: "允许本次操作",
      confirmAgainLabel: "再次点击 · 确认操作",
      rows,
    };
  }

  if (tool === "bot_computer_exec" || tool.includes("computer_exec")) {
    const command = asString(args.command);
    const bin = asString(args.bin);
    const rawArgs = Array.isArray(args.args)
      ? args.args.filter((item): item is string => typeof item === "string")
      : [];
    const cwd = asString(args.cwd);
    const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined;
    const commandLine = command ?? (bin ? [bin, ...rawArgs].join(" ") : undefined);

    rows.push({ label: "操作动作", value: "在 Mac 宿主机执行本机命令（管理员审批）" });
    if (commandLine) rows.push({ label: "执行命令", value: commandLine });
    if (cwd) rows.push({ label: "工作目录", value: cwd });
    if (timeoutMs !== undefined) rows.push({ label: "超时限制", value: `${Math.max(1, Math.round(timeoutMs / 1000))} 秒` });
    rows.push({ label: "安全边界", value: "仅限当前管理员授权 Mac，硬禁止提权与密钥路径访问" });

    return {
      title: confirmation.title || "确认执行 Mac 本机命令",
      ...(confirmation.summary ? { summary: confirmation.summary } : {}),
      approveLabel: "批准执行",
      confirmAgainLabel: "再次点击 · 确认执行命令",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  if (tool.includes("schedule")) {
    const name = asString(args.name);
    const cron = asString(args.cron);
    const runAt = typeof args.runAt === "number" ? args.runAt : undefined;
    const timezone = asString(args.timezone);
    const prompt = asString(args.prompt);
    rows.push({ label: "操作动作", value: tool.includes("delete") ? "删除定时例程" : tool.includes("update") ? "修改定时例程" : "创建个人定时例程" });
    if (name) rows.push({ label: "例程名称", value: name });
    if (cron) {
      const human = describeCronExpression(cron);
      rows.push({ label: "触发频率", value: timezone ? `${human}（${timezone}）` : human });
    } else if (runAt !== undefined) {
      rows.push({ label: "执行时间", value: formatLocalDateTime(runAt) });
    }
    if (prompt) rows.push({ label: "执行指令", value: prompt });
    rows.push({ label: "作用范围", value: "仅发送至当前主会话（不触碰手机本机）" });

    return {
      title: confirmation.title || "确认创建定时例程",
      ...(confirmation.summary ? { summary: confirmation.summary } : {}),
      approveLabel: tool.includes("delete") ? "确认删除" : "确认创建",
      confirmAgainLabel: "再次点击 · 确认执行",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  if (tool.includes("download")) {
    const url = asString(args.url);
    const fileName = asString(args.fileName) ?? asString(args.filename);
    const maxBytes = typeof args.maxBytes === "number" ? args.maxBytes : undefined;
    rows.push({ label: "操作动作", value: "受控只读网页文件下载" });
    if (url) rows.push({ label: "来源域名", value: `${safeHostOf(url)}（公网已校验）` });
    if (fileName) rows.push({ label: "目标文件", value: fileName });
    if (maxBytes !== undefined) rows.push({ label: "体积上限", value: `${Math.round(maxBytes / (1024 * 1024) * 10) / 10} MB` });
    rows.push({ label: "保存位置", value: "仅限个人隔离沙箱（禁止自动执行）" });

    return {
      title: confirmation.title || "确认受控文件下载",
      ...(confirmation.summary ? { summary: confirmation.summary } : {}),
      approveLabel: "确认下载",
      confirmAgainLabel: "再次点击 · 确认下载",
      rows,
      ...(rawJson ? { rawJson } : {}),
    };
  }

  // Generic structured fallback: flatten up to 5 readable fields.
  const entries = Object.entries(args).slice(0, 5);
  for (const [k, v] of entries) {
    const rendered = asString(v);
    if (rendered) rows.push({ label: k, value: rendered });
  }
  return {
    title: confirmation.title || confirmation.toolName || "确认执行操作",
    ...(confirmation.summary ? { summary: confirmation.summary } : {}),
    approveLabel: "确认执行",
    confirmAgainLabel: "再次点击 · 确认执行",
    rows,
    ...(rawJson ? { rawJson } : {}),
  };
}

export interface BotRowSubtitleInput {
  readonly personalState?: string;
  readonly status: "online" | "offline" | "unknown" | "cached";
  readonly hasCache: boolean;
  readonly description: string;
  readonly lastMessagePreview?: string;
}

export function botRowPreviewSubtitle(row: BotRowSubtitleInput): string {
  if (row.personalState === "preparing") return "正在准备 Bot 服务，就绪后自动可聊…";
  if (row.personalState === "deleting") return "正在清理 Bot 数据…";
  if (row.personalState === "failed") return "上次准备未能完成，可点击刷新或长按删除";
  if (row.personalState === "disabled") return "此 Bot 已停用";
  if (row.lastMessagePreview?.trim()) return row.lastMessagePreview.trim();
  if (row.status === "offline") return row.hasCache ? "节点暂不可达 · 点击查看离线缓存" : "节点暂不可达";
  if (row.status === "cached") return "离线只读 · 本机加密缓存";
  if (row.description.trim()) return row.description.trim();
  return "暂无对话";
}

export function formatRemainingTtl(expiresAt: number, now = Date.now()): {
  readonly label: string;
  readonly expired: boolean;
  readonly urgent: boolean;
} {
  const remainingMs = expiresAt - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { label: "已过期", expired: true, urgent: true };
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return {
    label: `剩余 ${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`,
    expired: false,
    urgent: totalSec <= 60,
  };
}

const WEEKDAY_NAMES: Readonly<Record<string, string>> = {
  "0": "周日",
  "7": "周日",
  "1": "周一",
  "2": "周二",
  "3": "周三",
  "4": "周四",
  "5": "周五",
  "6": "周六",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Translate common 5-field Cron expressions into gentle Chinese routine labels. */
export function describeCronExpression(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `周期 ${cron}`;
  const [minRaw, hourRaw, dom, mon, dow] = parts as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return `周期 ${cron}`;

  const everyMin = /^\*\/(\d+)$/.exec(minRaw);
  if (everyMin && hourRaw === "*" && dow === "*") {
    return `每隔 ${everyMin[1]} 分钟`;
  }
  const everyHour = /^\*\/(\d+)$/.exec(hourRaw);
  if (everyHour && /^\d+$/.test(minRaw) && dow === "*") {
    const m = Number(minRaw);
    return m === 0 ? `每隔 ${everyHour[1]} 小时` : `每隔 ${everyHour[1]} 小时（第 ${m} 分）`;
  }

  if (!/^\d+$/.test(minRaw) || !/^\d+$/.test(hourRaw)) return `周期 ${cron}`;
  const minute = Number(minRaw);
  const hour = Number(hourRaw);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) return `周期 ${cron}`;
  const clock = `${pad2(hour)}:${pad2(minute)}`;

  if (dow === "*") return `每天 ${clock}`;
  if (dow === "1-5") return `工作日 ${clock}`;
  if (dow === "0,6" || dow === "6,0" || dow === "6,7") return `周末 ${clock}`;
  if (WEEKDAY_NAMES[dow]) return `每${WEEKDAY_NAMES[dow]} ${clock}`;
  return `周期 ${cron}`;
}

export function formatLocalDateTime(epochMs: number): string {
  const date = new Date(epochMs);
  if (!Number.isFinite(date.getTime())) return "";
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${month}/${day} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function describeBotSchedule(schedule: BotSchedule): {
  readonly cadence: string;
  readonly nextLabel?: string;
  readonly lastLabel?: string;
} {
  let cadence = "未配置触发时间";
  if (schedule.cron) {
    cadence = describeCronExpression(schedule.cron);
  } else if (schedule.runAt !== undefined) {
    cadence = `单次 · ${formatLocalDateTime(schedule.runAt)}`;
  }
  return {
    cadence,
    ...(schedule.nextFireAt !== undefined ? { nextLabel: `下次 ${formatLocalDateTime(schedule.nextFireAt)}` } : {}),
    ...(schedule.lastFireAt !== undefined ? { lastLabel: `上次 ${formatLocalDateTime(schedule.lastFireAt)}` } : {}),
  };
}

export type RoutinePresetKind = "daily" | "weekday" | "weekly" | "once";

export function parseClockText(raw: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

export function buildPresetCron(
  preset: Exclude<RoutinePresetKind, "once">,
  hour: number,
  minute: number,
  weekday = 1,
): string {
  const m = Math.max(0, Math.min(59, Math.trunc(minute)));
  const h = Math.max(0, Math.min(23, Math.trunc(hour)));
  if (preset === "daily") return `${m} ${h} * * *`;
  if (preset === "weekday") return `${m} ${h} * * 1-5`;
  const d = Math.max(0, Math.min(6, Math.trunc(weekday)));
  return `${m} ${h} * * ${d}`;
}
