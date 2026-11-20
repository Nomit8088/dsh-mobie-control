/**
 * Minimal Codex mobile chrome, search and horizontal device selector.
 */
import { useEffect, useRef } from "react";
import { Animated, Easing, Pressable, ScrollView, Text, TextInput, View } from "react-native";

import type { AvatarState } from "../brand/avatar-state.ts";
import { WhaleAvatar } from "../brand/WhaleAvatar.tsx";
import { CloseIcon, DotIcon, LaptopIcon, MenuIcon, PlusIcon, SearchIcon } from "./icons.tsx";import { Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function CodexAppBar({
  title,
  avatar,
  onMenu,
  onSearch,
  rightSlot,
}: {
  title: string;
  /**
   * Live agent state. When supplied, the title centre shows the whale-maid
   * character alone — the app's product mark — instead of a text title, and the
   * avatar carries the agent's state through its motion.
   */
  avatar?: AvatarState;
  onMenu: () => void;
  onSearch: () => void;
  rightSlot?: React.ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: metrics.space.lg,
        paddingTop: metrics.space.sm,
        paddingBottom: metrics.space.sm,
        gap: metrics.space.sm,
        backgroundColor: colors.bg,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="打开菜单"
        onPress={onMenu}
        hitSlop={10}
        style={({ pressed }) => [
          { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 22 },
          pressed ? { backgroundColor: colors.bgRow } : null,
        ]}
      >
        <MenuIcon color={colors.text} />
      </Pressable>

      {/*
        The avatar is the app's mark, not a control: it is not tappable and has
        no chevron. Switching computers lives in the device chip rail directly
        below, so a second entry point here would only be a duplicate — and an
        invisible one, since there is nothing left to indicate it is pressable.
      */}
      <View
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          paddingHorizontal: metrics.space.sm,
        }}
      >
        {avatar === undefined ? (
          <Text style={[text(metrics.font.header, { weight: "600", color: colors.text }), { flexShrink: 1 }]} numberOfLines={1}>
            {title}
          </Text>
        ) : (
          <WhaleAvatar state={avatar} size={40} />
        )}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        {rightSlot}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="搜索会话"
          onPress={onSearch}
          hitSlop={10}
          style={({ pressed }) => [
            { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 22 },
            pressed ? { backgroundColor: colors.bgRow } : null,
          ]}
        >
          <SearchIcon color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
}

export function CodexSearchBar({
  value,
  onChange,
  onClose,
}: {
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: metrics.space.sm,
        paddingHorizontal: metrics.space.lg,
        paddingBottom: metrics.space.sm,
      }}
    >
      <TextInput
        accessibilityLabel="搜索会话"
        placeholder="搜索会话或工作目录"
        placeholderTextColor={colors.textTertiary}
        value={value}
        onChangeText={onChange}
        autoFocus
        autoCorrect={false}
        style={[
          text(metrics.font.body, { color: colors.text }),
          { flex: 1, minHeight: 44, backgroundColor: colors.bgRow, borderRadius: 22, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭搜索"
        onPress={onClose}
        hitSlop={8}
        style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 22, backgroundColor: pressed ? colors.bgRow : "transparent" })}
      >
        <CloseIcon color={colors.textSecondary} />
      </Pressable>
    </View>
  );
}

export interface DeviceChip {
  id: string;
  label: string;
  scope: "host";
  selected: boolean;
  state: "online" | "reconnecting" | "offline" | "revoked";
}

function PulsingDot({ size = 7, color }: { size?: number; color: string }) {
  const pulse = useRef(new Animated.Value(0.35)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.35,
          duration: 750,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <Animated.View style={{ opacity: pulse }}>
      <DotIcon size={size} color={color} />
    </Animated.View>
  );
}

export function CodexChipRail({
  chips,
  onSelect,
  onAdd,
}: {
  chips: DeviceChip[];
  onSelect: (chip: DeviceChip) => void;
  onAdd: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const dotColor: Record<DeviceChip["state"], string> = {
    online: colors.online,
    reconnecting: colors.warn,
    offline: colors.textTertiary,
    revoked: colors.danger,
  };
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.hairline, paddingVertical: metrics.space.sm + 2 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, gap: metrics.space.sm, alignItems: "center" }}
      >
        {chips.map((chip) => (
          <Pill
            key={chip.id}
            tone={chip.selected ? "active" : "idle"}
            accessibilityLabel={`筛选：${chip.label}`}
            onPress={() => onSelect(chip)}
          >
            {chip.scope === "host" ? (
              chip.state === "reconnecting" ? (
                <PulsingDot size={7} color={dotColor[chip.state]} />
              ) : (
                <DotIcon size={7} color={dotColor[chip.state]} />
              )
            ) : null}
            {chip.scope === "host" ? (
              <LaptopIcon size={15} color={chip.selected ? colors.text : colors.textSecondary} />
            ) : null}
            <Text
              style={text(14, {
                color: chip.selected ? colors.text : colors.textSecondary,
                weight: chip.selected ? "600" : "400",
              })}
            >
              {chip.label}
            </Text>
          </Pill>
        ))}
        {onAdd && <Pill accessibilityLabel="添加电脑" onPress={onAdd}>
          <PlusIcon size={13} color={colors.textSecondary} />
          <Text style={text(13, { color: colors.textSecondary })}>添加电脑</Text>
        </Pill>}
      </ScrollView>
    </View>
  );
}
