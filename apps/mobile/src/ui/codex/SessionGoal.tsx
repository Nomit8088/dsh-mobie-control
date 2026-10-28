/** Independent goal bar and human-owned goal management sheet. */
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, Text, TextInput, View } from "react-native";
import type { GoalProgressView } from "../../contracts/chat.ts";
import { ChevronRightIcon, RefreshIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";
import { goalCanManage, goalDraftProblem, goalPhaseLabel, goalRef, goalRoundsLabel, goalToggleAction,
  type GoalActionInput, type GoalActionKind, type GoalRefView } from "./goal-view-model.ts";

export interface SessionGoalProps {
  goal: GoalProgressView;
  online: boolean;
  canRead: boolean;
  canManage: boolean;
  loading: boolean;
  busy: boolean;
  action: GoalActionKind | null;
  error?: string;
  onRefresh: () => void;
  onAction: (input: GoalActionInput) => Promise<boolean>;
}
interface GoalDraft { ref: GoalRefView; objective: string; capText: string }

export function SessionGoal(props: SessionGoalProps) {
  const colors = useCodexColors();
  const { goal } = props;
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState<GoalDraft | null>(null);
  const [clearRef, setClearRef] = useState<GoalRefView | null>(null);
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState<string | undefined>();
  const flight = useRef<object | null>(null);
  useEffect(() => () => { flight.current = null; }, []);
  const busy = props.busy || working;
  const manageable = goalCanManage(goal, props.online, props.canManage);
  const ref = goalRef(goal);
  const toggle = goalToggleAction(goal);
  const hasBudget = goal.roundsStarted !== undefined && goal.maxGoalRounds !== undefined && goal.roundsStarted < goal.maxGoalRounds;
  const canToggle = manageable && !busy && (toggle === "pause" || hasBudget);
  const staleDraft = draft !== null && (ref?.id !== draft.ref.id || ref.revision !== draft.ref.revision);
  const staleClear = clearRef !== null && (ref?.id !== clearRef.id || ref.revision !== clearRef.revision);
  const problem = draft ? goalDraftProblem(draft.objective, draft.capText) : undefined;
  const error = localError ?? props.error;
  async function act(input: GoalActionInput) {
    if (!manageable || busy || flight.current !== null) return;
    const token = {};
    flight.current = token;
    setWorking(true); setLocalError(undefined);
    try {
      const accepted = await props.onAction(input);
      if (flight.current === token && accepted) { setDraft(null); setClearRef(null); }
    } catch { if (flight.current === token) setLocalError("操作失败，请刷新后重试"); }
    finally { if (flight.current === token) { flight.current = null; setWorking(false); } }
  }
  function close() { setVisible(false); setDraft(null); setClearRef(null); setLocalError(undefined); Keyboard.dismiss(); }
  function open() { Keyboard.dismiss(); setVisible(true); if (props.canRead && props.online) props.onRefresh(); }
  const ink = goal.phase === "blocked" || error ? colors.warn : colors.textSecondary;
  return <>
    <View style={{ flexDirection: "row", alignItems: "center", marginHorizontal: SECTION_CARD_INSET,
      marginTop: SECTION_CARD_GAP, backgroundColor: colors.bgSection, borderWidth: 1,
      borderColor: colors.border, borderRadius: metrics.radius.card - 4, overflow: "hidden" }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`目标，${goalPhaseLabel(goal)}，${goal.objective ?? "内容未知"}，查看详情`}
        onPress={open} style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row",
          alignItems: "center", gap: 8, paddingHorizontal: 12, backgroundColor: pressed ? colors.bgRow : "transparent" })}>
        <GoalGlyph color={ink} />
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Text numberOfLines={1} style={text(metrics.font.tiny, { color: ink, flexShrink: 1 })}>{goalPhaseLabel(goal)}</Text>
          <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.text, flex: 1, minWidth: 0 })}>{goal.objective ?? "目标内容未知"}</Text>
        </View>
        <ChevronRightIcon size={12} color={colors.textTertiary} />
      </Pressable>
      {toggle ? <Pressable accessibilityRole="button" accessibilityLabel={toggle === "pause" ? "暂停目标自动继续" : "恢复目标自动继续"}
        accessibilityState={{ disabled: !canToggle, busy }} disabled={!canToggle}
        onPress={() => { if (ref) void act({ action: toggle, ref }); }}
        style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center",
          opacity: !canToggle ? 0.35 : pressed ? 0.6 : 1 })}>
        {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <GoalToggleGlyph pause={toggle === "pause"} color={colors.textSecondary} />}
      </Pressable> : null}
    </View>
    <CodexSheet visible={visible} onClose={close} title="目标详情" bottomInset={12} avoidKeyboard>
      {visible ? <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={text(metrics.font.small, { color: ink, flex: 1 })}>{goalPhaseLabel(goal)} · {goalRoundsLabel(goal)}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="刷新目标状态"
            accessibilityState={{ disabled: !props.online || !props.canRead || props.loading || busy }}
            disabled={!props.online || !props.canRead || props.loading || busy} onPress={props.onRefresh}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
            {props.loading ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <RefreshIcon size={16} color={colors.textSecondary} />}
          </Pressable>
        </View>
        {error ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.danger, lineHeight: 21 })}>{error}</Text> : null}
        {!props.online ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>电脑已断开连接</Text> : !manageable ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>当前目标仅可查看，请更新电脑端 DSH / bridge 后重新连接。</Text> : null}
        {goal.blockedReason?.message ? <Text style={text(metrics.font.small, { color: colors.warn, lineHeight: 21 })}>{goal.blockedReason.message}</Text> : null}
        {toggle === "resume" && !hasBudget ? <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>自动继续轮数已用完，可编辑轮数上限后恢复。</Text> : null}
        {draft ? <>
          <Text style={text(metrics.font.small, { color: colors.textSecondary })}>目标内容</Text>
          <TextInput accessibilityLabel="编辑目标内容" value={draft.objective} multiline textAlignVertical="top"
            editable={!busy && manageable} onChangeText={(objective) => setDraft((current) => current ? { ...current, objective } : current)}
            style={text(metrics.font.body, { color: colors.text, lineHeight: 23, minHeight: 112, maxHeight: 220,
              padding: 12, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border, borderRadius: 12 })} />
          <Text style={text(metrics.font.small, { color: colors.textSecondary })}>自动继续轮数上限</Text>
          <TextInput accessibilityLabel="自动继续轮数上限" value={draft.capText} keyboardType="number-pad" editable={!busy && manageable}
            onChangeText={(capText) => setDraft((current) => current ? { ...current, capText } : current)}
            style={text(metrics.font.body, { color: colors.text, minHeight: 44, padding: 12,
              backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border, borderRadius: 12 })} />
          {staleDraft ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.warn, lineHeight: 21 })}>目标已在其他端更新。草稿已保留，请取消后重新编辑。</Text> : problem ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{problem}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton label="取消编辑" disabled={busy} style={{ flexGrow: 1, flexBasis: 120 }} onPress={() => { setDraft(null); setLocalError(undefined); Keyboard.dismiss(); }} />
            <ActionButton label={busy && props.action === "edit" ? "正在保存…" : "保存"} variant="primary"
              disabled={busy || !manageable || staleDraft || problem !== undefined} style={{ flexGrow: 1, flexBasis: 120 }}
              onPress={() => { if (draft && !problem && !staleDraft) void act({ action: "edit", ref: draft.ref, objective: draft.objective.trim(), maxGoalRounds: Number(draft.capText) }); }} />
          </View>
        </> : <>
          <Text selectable style={text(metrics.font.body, { color: colors.text, lineHeight: 23 })}>{goal.objective ?? "目标内容未知"}</Text>
          {clearRef ? <View style={{ backgroundColor: colors.bgRow, borderRadius: 12, padding: 14, gap: 12 }}>
            <Text style={text(metrics.font.small, { color: colors.text, lineHeight: 21 })}>清除目标后将停止自动继续，当前回合与会话记录保留。</Text>
            {staleClear ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.warn })}>目标已更新，请取消后重新确认。</Text> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <ActionButton label="取消" disabled={busy} style={{ flexGrow: 1, flexBasis: 120 }} onPress={() => setClearRef(null)} />
              <ActionButton label={busy ? "正在清除…" : "确认清除目标"} variant="danger" disabled={busy || !manageable || staleClear}
                style={{ flexGrow: 1, flexBasis: 120 }} onPress={() => { if (!staleClear) void act({ action: "clear", ref: clearRef }); }} />
            </View>
          </View> : <>
            {toggle ? <ActionButton label={toggle === "pause" ? "暂停自动继续" : "恢复自动继续"} disabled={!canToggle}
              onPress={() => { if (ref) void act({ action: toggle, ref }); }} /> : null}
            <ActionButton label="编辑目标" disabled={busy || !manageable} onPress={() => {
              if (ref) { setDraft({ ref, objective: goal.objective ?? "", capText: goal.maxGoalRounds?.toString() ?? "" }); setLocalError(undefined); }
            }} />
            <ActionButton label="清除目标" variant="danger" disabled={busy || !manageable} onPress={() => { if (ref) setClearRef(ref); }} />
          </>}
        </>}
      </View> : null}
    </CodexSheet>
  </>;
}
function GoalGlyph({ color }: { color: string }) {
  return <View accessible={false} style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 1.3, borderColor: color, alignItems: "center", justifyContent: "center" }}>
    <View style={{ width: 7, height: 7, borderRadius: 4, borderWidth: 1.3, borderColor: color }} />
  </View>;
}
function GoalToggleGlyph({ pause, color }: { pause: boolean; color: string }) {
  return pause ? <View accessible={false} style={{ width: 16, height: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}>
    <View style={{ width: 3, height: 12, borderRadius: 1, backgroundColor: color }} /><View style={{ width: 3, height: 12, borderRadius: 1, backgroundColor: color }} />
  </View> : <View accessible={false} style={{ width: 0, height: 0, marginLeft: 3, borderTopWidth: 7, borderBottomWidth: 7, borderLeftWidth: 11,
    borderTopColor: "transparent", borderBottomColor: "transparent", borderLeftColor: color }} />;
}
