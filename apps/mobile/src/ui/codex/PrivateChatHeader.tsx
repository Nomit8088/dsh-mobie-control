import type { ComponentProps } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ChatAvatar } from "../brand/ChatAvatar.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { ChecklistIcon, ChevronDownIcon, MoreIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { TopBarBackButton } from "./TopBar.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

type Props = Pick<ComponentProps<typeof BotAvatar>, "avatar" | "accessory" | "name"> & {
  signals: ComponentProps<typeof ChatAvatar>["signals"];
  online: boolean;
  pending: number;
  topic: string;
  taskCount?: number | undefined;
  status: string;
  busy: boolean;
  tasks: string | undefined;
  uncertain: boolean;
  onBack: () => void;
  onMore: () => void;
  onOpenSettings: (() => void) | undefined;
  onThreads: (() => void) | undefined;
  onPending: () => void;
  onTasks: (() => void) | undefined;
};

export function PrivateChatHeader(props: Props) {
  const { name, online, pending, status, busy, uncertain, tasks, onTasks, topic, taskCount } = props;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, height } = useWindowDimensions();
  const narrow = width <= 354;
  const waiting = online && pending > 0;
  const activity = !online ? status : waiting ? `${pending} 项待确认` : busy ? status
    : tasks ?? (uncertain ? "结果待核实" : "在线");
  const label = waiting ? `待处理 ${pending}` : taskCount && taskCount > 0 ? `任务 ${taskCount}` : "任务";
  const ink = waiting ? colors.v2Amber : colors.text;
  const action = props.onThreads;
  return <View style={{ backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline, minHeight: height <= 470 ? 48 : 59, paddingLeft: narrow ? 0 : 2, paddingRight: narrow ? 3 : 6,
    paddingVertical: narrow ? 0 : 2, flexDirection: "row", alignItems: "center" }}>
    <TopBarBackButton label="返回首页" onPress={props.onBack} />
    <View style={{ width: 41, marginRight: narrow ? 4 : 7 }}>
      <ChatAvatar openOnTap signals={props.signals} onOpenSettings={props.onOpenSettings}>{motion => <BotAvatar name={name} avatar={props.avatar}
        accessory={props.accessory} size={41} motion={motion} />}</ChatAvatar>
      <View pointerEvents="none" style={{ position: "absolute", right: -1, bottom: 1, width: 12, height: 12, borderRadius: 6,
        backgroundColor: online ? colors.online : colors.textFaint, borderWidth: 2, borderColor: colors.bg }} />
    </View>
    <Pressable accessibilityRole={action ? "button" : "header"} onPress={action}
      accessibilityLabel={[name, topic, online && activity !== "在线" && "在线", activity, action && "切换话题"].filter(Boolean).join("，")}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", marginRight: narrow ? 1 : 4, gap: 2,
        borderRadius: 10, backgroundColor: pressed && action ? colors.bgRow : "transparent" })}>
      <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
        <Text numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600", flexShrink: 1, lineHeight: Math.round(fonts.title * 1.35) })}>{name}</Text>
        {action && <ChevronDownIcon color={colors.text} size={11} />}
      </View>
      <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.35) })}>{topic}</Text>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityLiveRegion="polite"
      disabled={!waiting && !onTasks} accessibilityState={{ disabled: !waiting && !onTasks }}
      hitSlop={{ top: 5, bottom: 5 }} onPress={waiting ? props.onPending : onTasks}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, minHeight: 34,
        maxWidth: "40%", borderRadius: 18, backgroundColor: waiting ? colors.v2Sand : colors.bgRow, opacity: pressed ? 0.65 : 1 })}>
      <ChecklistIcon size={17} color={ink} />
      <Text style={text(narrow ? fonts.tiny : fonts.small, { color: ink, weight: "600", flexShrink: 1 })}>{label}</Text>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Bot 更多操作" onPress={props.onMore}
      style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <MoreIcon size={22} color={colors.text} />
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({ action: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12 } });
