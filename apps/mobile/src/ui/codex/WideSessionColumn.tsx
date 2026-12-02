import { Pressable, ScrollView, Text, View } from "react-native";

import { visiblePlatformSessions, type PlatformBusinessState } from "../../store/platform-business.ts";
import { LAYOUT } from "../hooks/layout-frame.ts";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function WideSessionColumn({ state, busy, onOpen }: {
  state: PlatformBusinessState;
  busy: boolean;
  onOpen: (sessionId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const sessions = visiblePlatformSessions(state) ?? [];
  const workspaceTitle = (workspaceId: string | undefined) =>
    workspaceId ? state.workspaces?.find((workspace) => workspace.workspaceId === workspaceId)?.title : undefined;
  return (
    <View style={{ width: LAYOUT.sessionListWidth, borderRightWidth: 1, borderRightColor: colors.hairline }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: metrics.space.sm, gap: metrics.space.xs }}>
        {sessions.map((row) => {
          const selected = row.sessionId === state.sessionId;
          const workspace = workspaceTitle(row.workspaceId);
          return (
            <Pressable key={row.sessionId} accessibilityRole="button" accessibilityState={{ selected, disabled: busy }}
              accessibilityLabel={workspace ? `${row.title || "未命名会话"}，${workspace}` : (row.title || "未命名会话")}
              disabled={busy} onPress={() => onOpen(row.sessionId)}
              style={({ pressed }) => ({
                minHeight: 44,
                borderRadius: 12,
                paddingHorizontal: metrics.space.sm,
                paddingVertical: metrics.space.xs,
                justifyContent: "center",
                backgroundColor: selected || pressed ? colors.bgRow : "transparent",
              })}>
              <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: selected ? "600" : "500" })}>
                {row.title || "未命名会话"}
              </Text>
              {workspace ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary })}>{workspace}</Text> : null}
            </Pressable>
          );
        })}
        {sessions.length === 0 ? <Hint>暂无会话</Hint> : null}
      </ScrollView>
    </View>
  );
}
