import { useCallback, useSyncExternalStore, type ComponentProps } from "react";
import type { PrivateStepStore } from "../../store/private-steps.ts";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChatAvatar } from "../brand/ChatAvatar.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { ReceiptIcon, ChevronDownIcon, DotIcon, MoreIcon, TimelineIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { TopBarBackButton } from "./TopBar.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

type Props = Pick<ComponentProps<typeof BotAvatar>, "avatar" | "accessory" | "name"> & {
  signals: ComponentProps<typeof ChatAvatar>["signals"];
  online: boolean;
  pending: number;
  status: string;
  busy: boolean;
  steps: PrivateStepStore;
  turnId: string | undefined;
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
  const { name, online, pending, status, busy, uncertain, tasks, onTasks, steps, turnId } = props;
  const operation = useSyncExternalStore(useCallback(notify => turnId ? steps.subscribe(turnId, notify) : () => {}, [steps, turnId]),
    () => turnId ? steps.get(turnId)?.steps.find(step => step.state === "running" || step.state === "preparing")?.label : undefined);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const waiting = online && pending > 0;
  const subtitle = !online ? status : waiting ? `${pending} 项待确认` : busy ? operation ? `正在${operation}…` : status
    : tasks ?? (uncertain ? "结果待核实" : "在线");
  const action = props.onThreads;
  return <View style={{ backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border, minHeight: 59, paddingHorizontal: 4, paddingVertical: 5, flexDirection: "row", alignItems: "center" }}>
    <TopBarBackButton label="返回首页" onPress={props.onBack} />
    <View style={{ width: 46, alignItems: "center" }}>
      <ChatAvatar signals={props.signals} onOpenSettings={props.onOpenSettings}>{motion => <BotAvatar name={name} avatar={props.avatar}
        accessory={props.accessory} size={40} motion={motion} />}</ChatAvatar>
    </View>
    <Pressable accessibilityRole={action ? "button" : "header"} onPress={action}
      accessibilityLabel={[name, online && subtitle !== "在线" && "在线", subtitle, action && "切换话题"].filter(Boolean).join("，")}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", paddingHorizontal: 6,
        borderRadius: 10, backgroundColor: pressed && action ? colors.bgRow : "transparent" })}>
      <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
        <Text numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
        {action && <ChevronDownIcon color={colors.textSecondary} size={12} />}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {online && <DotIcon size={7} color={colors.online} />}
        <Text numberOfLines={1} accessibilityLiveRegion="polite" style={text(fonts.tiny, { flexShrink: 1, weight: "500",
          color: !online ? colors.textSecondary : waiting || uncertain ? colors.warn : subtitle === "在线" ? colors.online : colors.textSecondary })}>{subtitle}</Text>
      </View>
    </Pressable>
    {waiting && <Pressable accessibilityRole="button"
      accessibilityLabel={`${pending} 项待确认，${pending === 1 ? "定位到待确认事项" : "查看待确认事项"}`} onPress={props.onPending}
      style={({ pressed }) => [styles.action, { backgroundColor: colors.v2Sand, opacity: pressed ? 0.65 : 1 }]}>
      <ReceiptIcon size={21} color={colors.v2Amber} />
    </Pressable>}
    {onTasks && <Pressable accessibilityRole="button" accessibilityLabel={tasks ? `电脑任务，${tasks}` : "电脑任务"}
      onPress={onTasks} style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <TimelineIcon size={20} color={colors.text} />
      {!!tasks && <View style={{ position: "absolute", right: 7, top: 8, width: 9, height: 9, borderRadius: 5,
        backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.bg }} />}
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel="Bot 更多操作" onPress={props.onMore}
      style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <MoreIcon size={22} color={colors.text} />
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({ action: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12 } });
