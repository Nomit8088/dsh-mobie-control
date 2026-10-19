/**
 * Top chrome of the ChatGPT-style control surface: the app bar
 * (menu / "Codex" + chevron / search), the expandable search field and the
 * horizontal device-chip rail.
 */
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { ChevronDownIcon, CloseIcon, DotIcon, LaptopIcon, MenuIcon, PlusIcon, SearchIcon } from "./icons.tsx";
import { Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function CodexAppBar({
  title,
  onMenu,
  onTitlePress,
  onSearch,
  rightSlot,
}: {
  title: string;
  onMenu: () => void;
  onTitlePress: () => void;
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
        backgroundColor: colors.bg,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="打开菜单"
        onPress={onMenu}
        hitSlop={10}
        style={({ pressed }) => [
          { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 20 },
          pressed ? { backgroundColor: colors.bgRow } : null,
        ]}
      >
        <MenuIcon />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`当前控制对象：${title}，点击切换`}
        onPress={onTitlePress}
        hitSlop={8}
        style={({ pressed }) => [
          { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: metrics.space.md, paddingVertical: 6, borderRadius: 12 },
          pressed ? { backgroundColor: colors.bgRow } : null,
        ]}
      >
        <Text style={text(metrics.font.header, { weight: "600", letterSpacing: 0.2, color: colors.text })} numberOfLines={1}>
          {title}
        </Text>
        <ChevronDownIcon size={11} color={colors.textSecondary} />
      </Pressable>

      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {rightSlot}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="搜索会话"
          onPress={onSearch}
          hitSlop={10}
          style={({ pressed }) => [
            { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 20 },
            pressed ? { backgroundColor: colors.bgRow } : null,
          ]}
        >
          <SearchIcon />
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
          { flex: 1, height: 40, backgroundColor: colors.bgRow, borderRadius: 20, paddingHorizontal: metrics.space.lg },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭搜索"
        onPress={onClose}
        hitSlop={8}
        style={{ padding: metrics.space.sm }}
      >
        <CloseIcon />
      </Pressable>
    </View>
  );
}

export interface DeviceChip {
  id: string;
  label: string;
  scope: "all" | "host";
  selected: boolean;
  state: "online" | "reconnecting" | "offline" | "revoked";
}

export function CodexChipRail({
  chips,
  onSelect,
  onAdd,
}: {
  chips: DeviceChip[];
  onSelect: (chip: DeviceChip) => void;
  onAdd: () => void;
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
            {chip.scope === "host" ? <DotIcon size={7} color={dotColor[chip.state]} /> : null}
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
        <Pill accessibilityLabel="添加电脑" onPress={onAdd}>
          <PlusIcon size={13} color={colors.textSecondary} />
          <Text style={text(13, { color: colors.textSecondary })}>添加电脑</Text>
        </Pill>
      </ScrollView>
    </View>
  );
}
