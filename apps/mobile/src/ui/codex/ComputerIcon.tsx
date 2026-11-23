import { View } from "react-native";
import type { ComputerIconKey } from "../../store/platform-computers.ts";
import { LaptopIcon, type IconProps } from "./icons.tsx";
import { useCodexColors } from "./tokens.ts";

export function ComputerIcon({ iconKey = "monitor", size = 18, color }: IconProps & { iconKey?: ComputerIconKey }) {
  const colors = useCodexColors();
  const ink = color ?? colors.textSecondary;
  const stroke = Math.max(1.5, size * 0.09);
  const border = { borderWidth: stroke, borderColor: ink, borderRadius: size * 0.12 };
  if (iconKey === "laptop") return <LaptopIcon size={size} color={ink} />;
  if (iconKey === "grid") return <View style={{ width: size, height: size, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignContent: "space-between" }}>
    {[0, 1, 2, 3].map(cell => <View key={cell} style={{ ...border, width: size * 0.42, height: size * 0.42 }} />)}
  </View>;
  if (iconKey === "server") return <View style={{ width: size, height: size, justifyContent: "space-between" }}>
    {[0, 1].map(unit => <View key={unit} style={{ ...border, height: size * 0.44, justifyContent: "center", paddingLeft: stroke }}>
      <View style={{ width: stroke, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
    </View>)}
  </View>;
  return <View style={{ width: size, height: size, alignItems: "center" }}>
    <View style={{ ...border, width: size, height: size * 0.73 }} />
    <View style={{ width: stroke, height: size * 0.16, backgroundColor: ink }} />
    <View style={{ width: size * 0.5, height: stroke, borderRadius: stroke, backgroundColor: ink }} />
  </View>;
}
