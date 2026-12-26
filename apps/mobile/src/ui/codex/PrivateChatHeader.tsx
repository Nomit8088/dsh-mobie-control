import { useCallback, useSyncExternalStore, type ComponentProps } from "react";
import type { PrivateStepStore } from "../../store/private-steps.ts";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChatAvatar } from "../brand/ChatAvatar.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { ChevronDownIcon, LaptopIcon } from "./icons.tsx";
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
    : tasks ?? (uncertain ? "结果待核实" : "");
  const action = waiting ? props.onPending : props.onThreads;
  const hint = waiting ? (pending > 1 ? "查看待确认事项" : "定位到待确认事项") : action ? "切换话题" : "";
  return <View style={{ backgroundColor: colors.bg, borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border, minHeight: 59, paddingHorizontal: 4, paddingVertical: 5, flexDirection: "row", alignItems: "center" }}>
    <TopBarBackButton label="返回首页" onPress={props.onBack} />
    <View style={{ width: 46, alignItems: "center" }}>
      <ChatAvatar signals={props.signals} onOpenSettings={props.onOpenSettings}>{motion => <BotAvatar name={name} avatar={props.avatar}
        accessory={props.accessory} size={40} motion={motion} presence={online ? "online" : undefined} />}</ChatAvatar>
    </View>
    <Pressable accessibilityRole={action ? "button" : "header"} onPress={action}
      accessibilityLabel={[name, online ? "在线" : "", subtitle, hint].filter(Boolean).join("，")}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center", paddingHorizontal: 6,
        borderRadius: 10, backgroundColor: pressed && action ? colors.bgRow : "transparent" })}>
      <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
        <Text numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
        {action && <ChevronDownIcon color={colors.textSecondary} size={12} />}
      </View>
      {!!subtitle && <Text numberOfLines={1} accessibilityLiveRegion="polite"
        style={text(fonts.tiny, { color: waiting || uncertain ? colors.warn : colors.textSecondary, weight: "500" })}>{subtitle}</Text>}
    </Pressable>
    {onTasks && <Pressable accessibilityRole="button" accessibilityLabel={tasks ? `电脑任务，${tasks}` : "电脑任务"}
      onPress={onTasks} style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <LaptopIcon size={20} color={colors.text} />
      {!!tasks && <View style={{ position: "absolute", right: 7, top: 8, width: 9, height: 9, borderRadius: 5,
        backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.bg }} />}
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel="Bot 更多操作" onPress={props.onMore}
      style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <Text allowFontScaling={false} style={text(22, { color: colors.text, weight: "600" })}>⋯</Text>
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({ action: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12 } });
