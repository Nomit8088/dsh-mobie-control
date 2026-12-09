import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BotSchedule, BotScheduleCreateArgs } from "@dsh-mobile/protocol";
import {
  buildPresetCron,
  describeBotSchedule,
  parseClockText,
  type RoutinePresetKind,
} from "./bot-ui-helpers.ts";
import { RotatingChevron } from "./Motion.tsx";
import { scheduleThreadLabel, shouldLabelScheduleThreads } from "./personal-settings-view.ts";
import { ActionButton, Badge, Card, Hint, Pill, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const NO_THREAD_NAMES: ReadonlyMap<string, string> = new Map();
/** Matches the unattended run sandbox in bot-runtime (read-only tools, no DSH/computer/write connectors). */
export const BOT_SCHEDULE_UNATTENDED_HINT = "定时例程在后台运行，只能读取信息，不会发送邮件、写入外部服务或操作电脑。";

const PRESETS: readonly { id: RoutinePresetKind; label: string }[] = [
  { id: "daily", label: "每天" },
  { id: "weekday", label: "工作日" },
  { id: "weekly", label: "每周一" },
  { id: "once", label: "仅一次" },
];

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

export interface BotSchedulesSheetProps {
  visible: boolean;
  bottomInset: number;
  schedules: readonly BotSchedule[];
  /** Node negotiated multi-thread conversations; the list then spans every thread. */
  supportsThreads?: boolean;
  /** threadId → thread title from the Bot store; unknown IDs show「其他话题」. */
  threadNames?: ReadonlyMap<string, string>;
  /** Thread new routines are bound to (the conversation's active thread). */
  currentThreadId?: string | null;
  loading: boolean;
  error: string | null;
  canMutate: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onCreate: (args: BotScheduleCreateArgs) => Promise<void>;
  onPause: (scheduleId: string) => Promise<void>;
  onResume: (scheduleId: string) => Promise<void>;
  onDelete: (scheduleId: string) => Promise<void>;
  onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

/**
 * Personal assistant routine sheet (D5):
 *  - Natural-language cadence translation ("每天 09:00", "工作日 08:30")
 *  - Displays `nextFireAt` & `lastFireAt` from protocol `BotSchedule`
 *  - Inline two-step delete confirmation
 *  - Visual preset creator (daily / weekday / weekly / once) + collapsible advanced Cron
 */
export function BotSchedulesSheet({
  visible,
  bottomInset,
  schedules,
  supportsThreads = false,
  threadNames = NO_THREAD_NAMES,
  currentThreadId = null,
  loading,
  error,
  canMutate,
  onClose,
  onRefresh,
  onCreate,
  onPause,
  onResume,
  onDelete,
  onToast,
}: BotSchedulesSheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [preset, setPreset] = useState<RoutinePresetKind>("daily");
  const [clockText, setClockText] = useState("09:00");
  const [delayMinutes, setDelayMinutes] = useState("30");
  const [showAdvancedCron, setShowAdvancedCron] = useState(false);
  const [customCron, setCustomCron] = useState("0 9 * * *");
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeCount = schedules.filter(item => item.status === "active").length;
  const labelThreads = shouldLabelScheduleThreads(supportsThreads, schedules, threadNames, currentThreadId);

  const handleClose = () => {
    setCreating(false);
    setConfirmDeleteId(null);
    onClose();
  };

  const handleSelectPreset = (next: RoutinePresetKind) => {
    setPreset(next);
    if (next !== "once") {
      const parsed = parseClockText(clockText) ?? { hour: 9, minute: 0 };
      setCustomCron(buildPresetCron(next, parsed.hour, parsed.minute));
    }
  };

  const handleSave = async () => {
    if (submitting) return;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      onToast("请输入例程到点时的指令内容", "warn");
      return;
    }
    const trimmedName = name.trim() || undefined;
    const tz = defaultTimeZone();

    let payload: BotScheduleCreateArgs;
    if (showAdvancedCron) {
      const cron = customCron.trim();
      if (!cron) {
        onToast("请输入 Cron 表达式", "warn");
        return;
      }
      payload = { ...(trimmedName ? { name: trimmedName } : {}), prompt: trimmedPrompt, cron, timezone: tz };
    } else if (preset === "once") {
      const minutes = Number(delayMinutes.trim());
      if (!Number.isFinite(minutes) || minutes < 1) {
        onToast("请输入有效的延后分钟数（至少 1 分钟）", "warn");
        return;
      }
      payload = {
        ...(trimmedName ? { name: trimmedName } : {}),
        prompt: trimmedPrompt,
        runAt: Date.now() + Math.round(minutes * 60_000),
        timezone: tz,
      };
    } else {
      const parsed = parseClockText(clockText);
      if (!parsed) {
        onToast("请按 HH:MM 格式输入执行时间（例如 09:00）", "warn");
        return;
      }
      payload = {
        ...(trimmedName ? { name: trimmedName } : {}),
        prompt: trimmedPrompt,
        cron: buildPresetCron(preset, parsed.hour, parsed.minute),
        timezone: tz,
      };
    }

    setSubmitting(true);
    try {
      await onCreate(payload);
      setName("");
      setPrompt("");
      setCreating(false);
      setShowAdvancedCron(false);
      onToast("已创建定时例程", "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "创建定时例程失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <CodexSheet
      visible={visible}
      title={creating ? "新建定时例程" : "定时例程"}
      subtitle={!creating ? `已启用 ${activeCount} 条 · 也可直接在对话中让 Bot 创建` : undefined}
      onBack={creating ? () => setCreating(false) : undefined}
      bottomInset={bottomInset}
      avoidKeyboard
      onClose={handleClose}
    >
      <View style={styles.container}>
        {error ? <Text style={text(fonts.small, { color: colors.danger })}>{error}</Text> : null}
        {loading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
            <Hint>正在读取定时例程…</Hint>
          </View>
        ) : null}

        {!creating ? (
          <>
            <Hint>{BOT_SCHEDULE_UNATTENDED_HINT}</Hint>
            <View style={styles.topActions}>
              <ActionButton
                label="新建例程"
                variant="primary"
                size="sm"
                disabled={!canMutate}
                onPress={() => {
                  setConfirmDeleteId(null);
                  setCreating(true);
                }}
              />
              <ActionButton label="刷新" size="sm" disabled={!canMutate || loading} onPress={onRefresh} />
            </View>

            {schedules.length === 0 ? (
              <Card style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>还没有个人定时例程</Text>
                <Hint>点击上方「新建例程」，或直接在对话中说“每天早上 9 点帮我整理新闻”。</Hint>
              </Card>
            ) : (
              <ScrollView nestedScrollEnabled style={{ maxHeight: 340 }} contentContainerStyle={{ gap: metrics.space.sm }}>
                {schedules.map(item => {
                  const info = describeBotSchedule(item);
                  const confirmingDelete = confirmDeleteId === item.scheduleId;
                  const thread = labelThreads ? scheduleThreadLabel(item.threadId, threadNames, currentThreadId) : null;
                  return (
                    <Card key={item.scheduleId} style={{ gap: metrics.space.xs + 2 }}>
                      <View style={styles.cardHeader}>
                        <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                          {item.name || "未命名例程"}
                        </Text>
                        <Badge
                          label={item.status === "active" ? "启用中" : item.status === "paused" ? "已暂停" : item.status}
                          tone={item.status === "active" ? "online" : "muted"}
                        />
                      </View>
                      {thread ? (
                        <Text
                          numberOfLines={1}
                          style={text(fonts.micro, { color: thread.current ? colors.text : colors.textSecondary, weight: "600" })}
                        >
                          {thread.label}
                        </Text>
                      ) : null}
                      <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>
                        {item.prompt}
                      </Text>
                      <View style={styles.metaWrap}>
                        <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>{info.cadence}</Text>
                        {info.nextLabel ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>· {info.nextLabel}</Text> : null}
                        {info.lastLabel ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>· {info.lastLabel}</Text> : null}
                      </View>

                      {canMutate ? (
                        confirmingDelete ? (
                          <View style={[styles.confirmDeleteRow, { borderTopColor: colors.hairline }]}>
                            <Text style={text(fonts.tiny, { color: colors.danger, weight: "600", flex: 1 })}>
                              确认删除此例程？
                            </Text>
                            <ActionButton label="取消" size="sm" onPress={() => setConfirmDeleteId(null)} />
                            <ActionButton
                              label="确认删除"
                              size="sm"
                              variant="danger"
                              onPress={() => {
                                setConfirmDeleteId(null);
                                void onDelete(item.scheduleId).catch(err =>
                                  onToast(err instanceof Error ? err.message : "删除失败", "error"),
                                );
                              }}
                            />
                          </View>
                        ) : (
                          <View style={styles.cardActions}>
                            {item.status === "active" ? (
                              <ActionButton
                                label="暂停"
                                size="sm"
                                onPress={() =>
                                  void onPause(item.scheduleId).catch(err =>
                                    onToast(err instanceof Error ? err.message : "暂停失败", "error"),
                                  )
                                }
                              />
                            ) : item.status === "paused" ? (
                              <ActionButton
                                label="恢复"
                                size="sm"
                                onPress={() =>
                                  void onResume(item.scheduleId).catch(err =>
                                    onToast(err instanceof Error ? err.message : "恢复失败", "error"),
                                  )
                                }
                              />
                            ) : null}
                            <ActionButton
                              label="删除"
                              size="sm"
                              variant="danger"
                              onPress={() => setConfirmDeleteId(item.scheduleId)}
                            />
                          </View>
                        )
                      ) : null}
                    </Card>
                  );
                })}
              </ScrollView>
            )}
          </>
        ) : (
          <View style={{ gap: metrics.space.sm + 2 }}>
            <Hint>
              {supportsThreads
                ? `结果会发到当前话题。${BOT_SCHEDULE_UNATTENDED_HINT}`
                : BOT_SCHEDULE_UNATTENDED_HINT}
            </Hint>
            <TextInput
              accessibilityLabel="例程名称"
              placeholder="例程名称（可选，如：早报汇总）"
              placeholderTextColor={colors.textTertiary}
              value={name}
              onChangeText={setName}
              style={[
                styles.input,
                { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.body },
              ]}
            />
            <TextInput
              accessibilityLabel="例程指令内容"
              placeholder="到点时让 Bot 为你做什么…"
              placeholderTextColor={colors.textTertiary}
              value={prompt}
              onChangeText={setPrompt}
              multiline
              style={[
                styles.input,
                {
                  color: colors.text,
                  borderColor: colors.border,
                  backgroundColor: colors.bgRow,
                  fontSize: fonts.body,
                  minHeight: 78,
                  textAlignVertical: "top",
                },
              ]}
            />

            {!showAdvancedCron ? (
              <>
                <View style={styles.presetRow}>
                  {PRESETS.map(option => (
                    <Pill
                      key={option.id}
                      tone={preset === option.id ? "active" : "idle"}
                      onPress={() => handleSelectPreset(option.id)}
                    >
                      <Text style={text(fonts.tiny, { color: colors.text, weight: preset === option.id ? "600" : "400" })}>
                        {option.label}
                      </Text>
                    </Pill>
                  ))}
                </View>

                {preset === "once" ? (
                  <View style={styles.timeRow}>
                    <Text style={text(fonts.small, { color: colors.textSecondary })}>延后分钟</Text>
                    <TextInput
                      accessibilityLabel="延后分钟数"
                      placeholder="30"
                      placeholderTextColor={colors.textTertiary}
                      keyboardType="number-pad"
                      value={delayMinutes}
                      onChangeText={setDelayMinutes}
                      style={[
                        styles.timeInput,
                        { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.body },
                      ]}
                    />
                    <Text style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>分钟后执行一次</Text>
                  </View>
                ) : (
                  <View style={styles.timeRow}>
                    <Text style={text(fonts.small, { color: colors.textSecondary })}>执行时间</Text>
                    <TextInput
                      accessibilityLabel="执行时间"
                      placeholder="09:00"
                      placeholderTextColor={colors.textTertiary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={clockText}
                      onChangeText={next => {
                        setClockText(next);
                        const parsed = parseClockText(next);
                        if (parsed) setCustomCron(buildPresetCron(preset, parsed.hour, parsed.minute));
                      }}
                      style={[
                        styles.timeInput,
                        { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.body },
                      ]}
                    />
                    <Text style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>按本机时区</Text>
                  </View>
                )}
              </>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showAdvancedCron }}
              onPress={() => setShowAdvancedCron(value => !value)}
              style={({ pressed }) => [styles.advancedToggle, { opacity: pressed ? 0.7 : 1 }]}
            >
              <RotatingChevron expanded={showAdvancedCron} collapsedDeg={-90} expandedDeg={0} size={10} color={colors.textTertiary} />
              <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>
                {showAdvancedCron ? "返回可视化频率预设" : "高级：自定义 Cron 表达式"}
              </Text>
            </Pressable>

            {showAdvancedCron ? (
              <TextInput
                accessibilityLabel="Cron 表达式"
                placeholder="例如：0 9 * * *（每天上午 9 点）"
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                value={customCron}
                onChangeText={setCustomCron}
                style={[
                  styles.input,
                  { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.small, fontFamily: "monospace" },
                ]}
              />
            ) : null}

            <View style={styles.formFooter}>
              <ActionButton label="取消" size="sm" disabled={submitting} onPress={() => setCreating(false)} />
              <ActionButton
                label={submitting ? "正在保存…" : "保存例程"}
                variant="primary"
                size="sm"
                disabled={submitting}
                onPress={() => void handleSave()}
              />
            </View>
          </View>
        )}
      </View>
    </CodexSheet>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: metrics.space.xl,
    gap: metrics.space.md,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  topActions: {
    flexDirection: "row",
    gap: metrics.space.sm,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.sm,
  },
  metaWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: metrics.space.xs,
  },
  cardActions: {
    flexDirection: "row",
    gap: metrics.space.sm,
    paddingTop: metrics.space.xs,
  },
  confirmDeleteRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingTop: metrics.space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  presetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.xs,
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  timeInput: {
    minHeight: 44,
    width: 96,
    paddingHorizontal: metrics.space.md,
    borderRadius: 12,
    borderWidth: 1,
  },
  advancedToggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
  },
  input: {
    minHeight: 44,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: 12,
    borderWidth: 1,
  },
  formFooter: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: metrics.space.sm,
  },
});
