import { BOT_REPLY_ACTION_MAX_ITEMS, type BotActionKind, type BotWireAction } from "@dsh-mobile/protocol";
import { memo, useLayoutEffect, useState } from "react";
import { Animated, Pressable, Text, useWindowDimensions, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ChatBubbleIcon, ChecklistIcon, CloseIcon, FileIcon, LaptopIcon, PermissionReadOnlyIcon, RefreshIcon,
  SaveIcon, SearchIcon } from "./icons.tsx";
import { motion, ScalePressable } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

type Presentation = { label: string; icon: typeof SearchIcon; hint: string };
const choices: Partial<Record<BotActionKind, Presentation>> = {
  query: { label: "查询需求", icon: SearchIcon, hint: "在本话题查询相关需求" },
  brief: { label: "查看简报", icon: FileIcon, hint: "查看本次结果的简报" },
  plan: { label: "制定计划", icon: ChecklistIcon, hint: "根据本次结果制定计划" },
  save: { label: "保存到目标", icon: SaveIcon, hint: "先预览写入内容和目标，确认后才会保存" },
  locateApproval: { label: "定位审批", icon: PermissionReadOnlyIcon, hint: "查看对应的待确认请求" },
  locateTask: { label: "定位任务", icon: LaptopIcon, hint: "查看对应的任务记录" },
  refreshTask: { label: "重新核实", icon: RefreshIcon, hint: "只核实原任务的状态" },
  retryRead: { label: "重新查询", icon: RefreshIcon, hint: "重新执行这次只读查询" },
};

interface Props {
  items: readonly BotWireAction[];
  onInvoke: (item: BotWireAction) => void;
  thread?: { label: string; onPress: () => void; onDismiss: () => void } | undefined;
}

export const ReplyActionStrip = memo(function ReplyActionStrip({ items, onInvoke, thread }: Props) {
  const colors = useCodexColors();
  const narrow = useWindowDimensions().width <= 370;
  const { reduceMotion } = useTheme();
  const visible = new Map<Presentation, BotWireAction>();
  for (const item of items) {
    const choice = Object.hasOwn(choices, item.kind) && choices[item.kind];
    if (!choice || item.labelKey !== item.kind || item.iconKey !== item.kind || visible.has(choice)) continue;
    visible.set(choice, item);
    if (visible.size === BOT_REPLY_ACTION_MAX_ITEMS) break;
  }
  // Keep only local artwork during the exit. No expired id, target or handler survives.
  const current = [...visible.keys()];
  const [previous, setPrevious] = useState(current);
  if (current.length && (current.length !== previous.length || current.some((item, i) => previous[i] !== item))) {
    setPrevious(current);
  }
  const exiting = !current.length && previous.length > 0;
  useLayoutEffect(() => {
    if (!exiting) return;
    if (reduceMotion) { setPrevious([]); return; }
    const timeout = setTimeout(() => setPrevious([]), motion.release);
    return () => clearTimeout(timeout);
  }, [exiting, reduceMotion]);
  const shown = exiting && !reduceMotion ? previous : current;
  if (!shown.length && !thread) return null;
  return <View style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: narrow ? 5 : 8 }}>
    {shown.map((choice, index) => {
      const item = visible.get(choice);
      return <Chip key={choice.label} choice={choice} narrow={narrow} index={index}
        onPress={item && (() => onInvoke(item))} />;
    })}
    {thread && shown.length < BOT_REPLY_ACTION_MAX_ITEMS && <View style={{ flexDirection: "row", maxWidth: "100%", alignItems: "center" }}>
      <Chip narrow={narrow} index={shown.length} onPress={thread.onPress} choice={{ label: thread.label,
        icon: ChatBubbleIcon, hint: "新建这个话题并把原问题填入输入框，不会自动发送" }} />
      <Pressable accessibilityRole="button" accessibilityLabel="不用另开话题" onPress={thread.onDismiss}
        style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
        <CloseIcon size={14} color={colors.textSecondary} />
      </Pressable>
    </View>}
  </View>;
});

function Chip({ choice: { icon: Icon, label, hint }, narrow, onPress, index }: {
  choice: Presentation; narrow: boolean; onPress: (() => void) | undefined; index: number;
}) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = !!onPress;
  const [opacity] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));
  useLayoutEffect(() => {
    if (reduceMotion) { opacity.setValue(1); return; }
    const animation = Animated.timing(opacity, { toValue: active ? 1 : 0, delay: active ? index * 40 : 0,
      duration: active ? motion.normal : motion.release, useNativeDriver: true, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [active, index, opacity, reduceMotion]);
  const pill = <View style={{ flexDirection: "row", maxWidth: "100%", alignItems: "center", gap: narrow ? 4 : 6,
    minHeight: 34, borderRadius: 30, paddingHorizontal: narrow ? 9 : 12, paddingVertical: 5, backgroundColor: colors.replyActionTint }}>
    <Icon size={16} color={colors.replyActionInk} />
    <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600", flexShrink: 1 })}>{label}</Text>
  </View>;
  return <Animated.View importantForAccessibility={active ? "auto" : "no-hide-descendants"} pointerEvents={active ? "auto" : "none"}
    style={{ opacity, flexShrink: 1, maxWidth: "100%", minHeight: 44, justifyContent: "center" }}>
    {onPress ? <ScalePressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} onPress={onPress}
      style={{ minWidth: 44, minHeight: 44, justifyContent: "center" }}>{pill}</ScalePressable> : pill}
  </Animated.View>;
}
