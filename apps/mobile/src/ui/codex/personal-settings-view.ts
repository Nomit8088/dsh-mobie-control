/**
 * Pure-TS view helpers for personal Bot profile settings (persona preset, instructions,
 * memory toggles), the first-chat persona onboarding row, and routine thread labels.
 * Zero React Native imports so `node --test` can exercise them directly.
 */
import type { BotPersonalSettingsSetArgs, BotPersonaPreset, BotSchedule, BotThreadSummary } from "@dsh-mobile/protocol";
import { BOT_PERSONA_PRESET_OPTIONS, formatPersonaPresetLabel } from "./bot-ui-helpers.ts";

/** Read state of the settings summary shown on the settings menu rows. */
export type PersonalSettingsSummaryStatus = "loading" | "ready" | "failed";

export interface PersonalSettingsSummary {
  readonly status: PersonalSettingsSummaryStatus;
  readonly personaPreset: BotPersonaPreset;
  readonly memoryEnabled: boolean;
  readonly inheritAccountMemory: boolean;
}

export const PERSONAL_SETTINGS_LOADING_NOTE = "读取中…";
const INSTRUCTIONS_LIMIT_NOTE = "自定义说明最多 8,000 字";

/**
 * Subtitle of the「人格预设与使用说明」row. The preset name is shown only after a
 * successful read, so the menu never claims an unread「默认自然」.
 */
export function personaMenuNote(agentProfileAvailable: boolean, summary: PersonalSettingsSummary): string {
  if (!agentProfileAvailable) return "可选 · 指导 Bot 如何回复";
  if (summary.status === "loading") return PERSONAL_SETTINGS_LOADING_NOTE;
  if (summary.status === "failed") return INSTRUCTIONS_LIMIT_NOTE;
  return `${formatPersonaPresetLabel(summary.personaPreset)} · ${INSTRUCTIONS_LIMIT_NOTE}`;
}

/** Subtitle of the「记忆设置」row; switch states only after a successful read. */
export function memoryMenuNote(summary: PersonalSettingsSummary): string {
  if (summary.status === "loading") return PERSONAL_SETTINGS_LOADING_NOTE;
  if (summary.status === "failed") return "自动记忆与账号记忆继承";
  return `自动记忆${summary.memoryEnabled ? "已开启" : "已关闭"} · ${summary.inheritAccountMemory ? "继承" : "不继承"}账号记忆`;
}

/**
 * Payload of the persona/instructions page. Only its own fields are submitted; older nodes
 * without the agent profile capability keep receiving `instructions` alone.
 */
export function instructionsSavePayload(input: {
  readonly expectedRevision: number;
  readonly instructions: string;
  readonly personaPreset: BotPersonaPreset;
  readonly agentProfileAvailable: boolean;
}): BotPersonalSettingsSetArgs {
  return input.agentProfileAvailable
    ? { expectedRevision: input.expectedRevision, instructions: input.instructions, personaPreset: input.personaPreset }
    : { expectedRevision: input.expectedRevision, instructions: input.instructions };
}

/** Payload of the memory settings page: only the two memory switches. */
export function memorySavePayload(input: {
  readonly expectedRevision: number;
  readonly memoryEnabled: boolean;
  readonly inheritAccountMemory: boolean;
}): BotPersonalSettingsSetArgs {
  return {
    expectedRevision: input.expectedRevision,
    memoryEnabled: input.memoryEnabled,
    inheritAccountMemory: input.inheritAccountMemory,
  };
}

/** Quick picks on the empty personal chat. `default` is the current state, `custom` needs instructions. */
export const PERSONA_ONBOARDING_OPTIONS = BOT_PERSONA_PRESET_OPTIONS.filter(
  option => option.value !== "default" && option.value !== "custom",
);

/**
 * The first-chat persona row appears only for the owner of a ready personal Bot on a live
 * connection that negotiated personal settings and agent profile, while the transcript is
 * empty, and only after a read confirmed the preset is still `default`.
 */
export function shouldShowPersonaOnboarding(input: {
  readonly canManagePersonal: boolean;
  readonly personalState: string | undefined;
  readonly connected: boolean;
  readonly offlineReadOnly: boolean;
  readonly personalSettingsCap: boolean;
  readonly agentProfileCap: boolean;
  readonly emptyTranscript: boolean;
  /** `null` until a settings read on the current connection succeeded. */
  readonly loadedPreset: BotPersonaPreset | null;
}): boolean {
  return input.canManagePersonal
    && input.personalState === "ready"
    && input.connected
    && !input.offlineReadOnly
    && input.personalSettingsCap
    && input.agentProfileCap
    && input.emptyTranscript
    && input.loadedPreset === "default";
}

/** Thread title lookup for routine cards; the main thread falls back to「主话题」. */
export function scheduleThreadNames(threads: readonly BotThreadSummary[]): ReadonlyMap<string, string> {
  return new Map(threads.map(thread => [thread.threadId, thread.title.trim() || (thread.isMain ? "主话题" : "未命名话题")]));
}

export interface ScheduleThreadLabel {
  readonly label: string;
  readonly current: boolean;
}

/** Human label for the thread a routine posts to. Never exposes the raw thread ID. */
export function scheduleThreadLabel(
  threadId: string,
  names: ReadonlyMap<string, string>,
  currentThreadId: string | null | undefined,
): ScheduleThreadLabel {
  const title = names.get(threadId);
  if (currentThreadId && threadId === currentThreadId) {
    return { label: title ? `当前话题 · ${title}` : "当前话题", current: true };
  }
  return { label: title ? `话题：${title}` : "其他话题", current: false };
}

/** Label routines only when they can belong to more than one thread. */
export function shouldLabelScheduleThreads(
  supportsThreads: boolean,
  schedules: readonly Pick<BotSchedule, "threadId">[],
  names: ReadonlyMap<string, string>,
  currentThreadId: string | null | undefined,
): boolean {
  if (!supportsThreads) return false;
  return names.size > 1 || schedules.some(item => item.threadId !== currentThreadId);
}
