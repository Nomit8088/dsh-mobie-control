/** Settings entry for phone capability management (managed build). */
import { Text } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function DeviceToolsCard() {
  const colors = useCodexColors();
  const control = useAppStore((state) => state.deps.deviceControl);
  const navigate = useAppStore((state) => state.navigate);
  // Managed shells always receive the device-control service; nothing to show if a
  // reduced build omits it.
  if (!control) return null;
  return <Card style={{ gap: metrics.space.sm }}>
    <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>按来源管理手机权限</Text>
    <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
      在权限中心选择来源与实际资源，可分别管理文件目录、相册与日历；随时撤销。
    </Text>
    <ActionButton label="打开手机能力与授权" onPress={() => navigate({ name: "device_control" })} />
  </Card>;
}
