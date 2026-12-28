import { useEffect, useRef } from "react";
import { Alert, Linking } from "react-native";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { ActionButton } from "../ui/codex/Primitives.tsx";

// Never append a target, platform origin, device identifier or version to this URL.
const releases = "https://github.com/Nomit8088/dsh-mobie-control/releases";

export function PersonalReleaseButton() {
  const pending = useRef<object | null>(null);
  useEffect(() => () => { pending.current = null; }, []);

  async function review() {
    if (pending.current) return;
    const request = {};
    pending.current = request;
    const cancel = () => { if (pending.current === request) pending.current = null; };
    try {
      const { packageName, versionName, versionCode } = await getNativeModule().getAppBuildInfo();
      if (pending.current !== request) return;
      if (typeof packageName !== "string" || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)
        || typeof versionName !== "string" || !/^[0-9A-Za-z.+_-]{1,64}$/.test(versionName)
        || !Number.isSafeInteger(versionCode) || versionCode < 1) throw new Error("invalid build");
      Alert.alert("手动更新 Cetus",
        `本机 ${versionName}（构建号 ${versionCode}）\n${packageName}\n\n` +
        "将在浏览器打开 GitHub 项目发行页。请只查看 app/v 开头的版本，核对包名、签名与本机一致，构建号更高。\n\n" +
        "如果没有支持直连的已签名 APK，或系统未提示覆盖更新，请保留当前版本，切勿卸载。",
        [{ text: "取消", style: "cancel", onPress: cancel }, { text: "前往发行页", onPress: async () => {
          if (pending.current !== request) return;
          const opening = {};
          pending.current = opening;
          try { await Linking.openURL(releases); }
          catch { if (pending.current === opening) Alert.alert("无法打开发行页", "请检查浏览器后重试。当前版本仍可使用。"); }
          finally { if (pending.current === opening) pending.current = null; }
        } }], { cancelable: true, onDismiss: cancel });
    } catch {
      if (pending.current !== request) return;
      cancel();
      Alert.alert("无法核实本机版本", "请稍后重试。请勿卸载或清除应用数据。");
    }
  }
  return <ActionButton label="手动更新 App" onPress={review} />;
}
