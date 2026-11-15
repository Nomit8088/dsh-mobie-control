import { useState } from "react";
import { Pressable, View } from "react-native";

import type { ChatTurnMark } from "../../chat/turn-rail.ts";
import { useCodexColors } from "./tokens.ts";

/** Narrow right-edge turn scrubber. Marks stay at the edge so they do not cover message text. */
export function TurnRail({
  marks,
  activeKey,
  unread,
  onJump,
}: {
  marks: readonly ChatTurnMark[];
  activeKey: string | null;
  unread: boolean;
  onJump: (mark: ChatTurnMark) => void;
}) {
  const colors = useCodexColors();
  const [height, setHeight] = useState(0);
  if (marks.length === 0) return null;
  const ordered = [...marks].reverse();
  const jumpFromY = (y: number) => {
    if (ordered.length === 0) return;
    const span = height > 0 ? height : 1;
    const slot = Math.min(ordered.length - 1, Math.max(0, Math.floor((y / span) * ordered.length)));
    const mark = ordered[slot];
    if (mark) onJump(mark);
  };
  return (
    <View
      accessibilityLabel="会话轮次"
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(event) => jumpFromY(event.nativeEvent.locationY)}
      onResponderMove={(event) => jumpFromY(event.nativeEvent.locationY)}
      style={{ width: 28, height: "100%", maxHeight: 420 }}
    >
      {ordered.map((mark, index) => {
        const active = mark.key === activeKey;
        const newest = mark.key === marks[0]?.key;
        const top = ordered.length === 1 ? "50%" : `${(index / (ordered.length - 1)) * 100}%`;
        return (
          <Pressable
            key={mark.key}
            accessibilityRole="button"
            accessibilityLabel={mark.label}
            accessibilityState={{ selected: active }}
            onPress={() => onJump(mark)}
            style={{ position: "absolute", top, left: 0, right: 0, height: 16, marginTop: -8, justifyContent: "center" }}
          >
            <View style={{
              alignSelf: "flex-end",
              marginRight: 6,
              width: active ? 18 : 11,
              height: 2,
              borderRadius: 1,
              backgroundColor: active ? colors.text : unread && newest ? colors.warn : colors.border,
            }} />
          </Pressable>
        );
      })}
    </View>
  );
}
