import { View } from "react-native";

import { useCodexColors } from "./tokens.ts";

export function SessionActionIcon({ kind, color }: {
  kind: "edit" | "delete" | "pause" | "resume" | "queue" | "goal" | "activity" | "terminal";
  color?: string;
}) {
  const colors = useCodexColors();
  const ink = color ?? colors.textSecondary;
  return <View accessible={false} style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}>
    {kind === "edit" && <View style={{ width: 4, height: 14, borderWidth: 1.5, borderColor: ink,
      borderBottomLeftRadius: 2, borderBottomRightRadius: 2, transform: [{ rotate: "42deg" }] }} />}
    {kind === "delete" && <>
      <View style={{ width: 6, height: 3, borderWidth: 1.4, borderBottomWidth: 0, borderColor: ink, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} />
      <View style={{ width: 14, height: 1.5, backgroundColor: ink }} />
      <View style={{ width: 10, height: 10, borderWidth: 1.5, borderTopWidth: 0, borderColor: ink,
        borderBottomLeftRadius: 2, borderBottomRightRadius: 2 }} />
    </>}
    {kind === "pause" && <View style={{ width: 8, height: 12, borderLeftWidth: 2, borderRightWidth: 2, borderColor: ink }} />}
    {kind === "resume" && <View style={{ width: 0, height: 0, borderTopWidth: 6, borderBottomWidth: 6,
      borderLeftWidth: 9, borderTopColor: "transparent", borderBottomColor: "transparent", borderLeftColor: ink }} />}
    {kind === "queue" && <View style={{ width: 13, gap: 3 }}>
      {[13, 13, 9].map((width, index) => <View key={index} style={{ width, height: 1.5, borderRadius: 1, backgroundColor: ink }} />)}
    </View>}
    {kind === "activity" && <View style={{ width: 16, height: 15, flexDirection: "row", alignItems: "flex-end", gap: 1 }}>
      {[9, 6].map((width) => <View key={width} style={{ width, height: width === 9 ? 14 : 12, alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ width: 5, height: 5, borderRadius: 3, borderWidth: 1.2, borderColor: ink }} />
        <View style={{ width, height: 6, borderRadius: 3, borderWidth: 1.2, borderColor: ink }} />
      </View>)}
    </View>}
    {kind === "terminal" && <View style={{ width: 15, height: 12, borderWidth: 1.3, borderRadius: 3, borderColor: ink,
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 }}>
      <View style={{ width: 4, height: 4, borderTopWidth: 1.3, borderRightWidth: 1.3, borderColor: ink, transform: [{ rotate: "45deg" }] }} />
      <View style={{ width: 3, height: 1.3, backgroundColor: ink, alignSelf: "center" }} />
    </View>}
    {kind === "goal" && <View style={{ width: 15, height: 15, borderRadius: 8, borderWidth: 1.5, borderColor: ink,
      alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1.5, borderColor: ink }} />
    </View>}
  </View>;
}
