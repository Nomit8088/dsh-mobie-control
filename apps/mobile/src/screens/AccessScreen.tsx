import { useEffect, useRef, useState, type ComponentType } from "react";
import { BackHandler, Keyboard, Text, TextInput, View } from "react-native";
import { PlatformSetupError, type ManagedSelection } from "../access/startup.ts";
import { PersonalReleaseButton } from "../access/PersonalReleaseButton.tsx";
import { PlatformEntryPage } from "../ui/PlatformEntryPage.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ChatDemoScreen } from "./ChatDemoScreen.tsx";

export interface PersonalLifecycle { close: () => Promise<void>; pending: () => number }
export interface PersonalScreenProps {
  kind: "workbench" | "bot";
  onBack: () => void;
  initialKeyRef?: string;
  onRemoved?: (keyRef: string) => Promise<void>;
  onSelect?: (keyRef: string) => Promise<void>;
  onLifecycle?: (controls: PersonalLifecycle | null) => void;
}

export function AccessScreen({ hasPreset, hasManaged, onManaged, onResume, onSelect, onLifecycle, personalScreen: PersonalScreen }: {
  hasPreset: boolean;
  hasManaged?: boolean;
  onResume?: () => Promise<void>;
  onSelect?: (keyRef: string, kind: PersonalScreenProps["kind"]) => Promise<void>;
  onLifecycle?: PersonalScreenProps["onLifecycle"];
  onManaged: (selection: ManagedSelection) => Promise<void>;
  personalScreen?: ComponentType<PersonalScreenProps>;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [page, setPage] = useState<"choice" | "demo" | "workbench" | "bot" | "setup">("choice");
  const [origin, setOrigin] = useState("");
  const [issuer, setIssuer] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  function back() {
    if (!submitting.current) { setPage("choice"); setNotice(""); }
  }
  useEffect(() => {
    if (page !== "setup") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => listener.remove();
  }, [page]);

  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setNotice("");
    Keyboard.dismiss();
    try {
      await onManaged(hasPreset ? { kind: "preset" } : { kind: "manual", origin: origin.trim(), issuer: issuer.trim() });
    } catch (cause) {
      setNotice(cause instanceof PlatformSetupError ? cause.message : "无法验证平台，请稍后重试。");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (page === "demo") return <ChatDemoScreen onBack={back} />;
  if ((page === "workbench" || page === "bot") && PersonalScreen) return <PersonalScreen kind={page} onBack={back}
    onSelect={onSelect ? keyRef => onSelect(keyRef, page) : undefined} onLifecycle={onLifecycle} />;
  const hint = text(fonts.small, { color: colors.textSecondary });
  if (page === "setup") {
    const field = text(fonts.body, { color: colors.text, backgroundColor: colors.bgElevated,
      minHeight: 52, paddingHorizontal: metrics.space.lg, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card });
    return <PlatformEntryPage title="设置平台">
      <View style={{ gap: metrics.space.md }}>
        <Text style={hint}>请使用部署方提供的 HTTPS 地址和平台标识。个人配对码不能用于登录平台。</Text>
        <Text style={text(fonts.small, { color: colors.text })}>平台地址</Text>
        <TextInput accessibilityLabel="平台地址" keyboardType="url" autoCapitalize="none" autoCorrect={false}
          editable={!busy} value={origin} onChangeText={setOrigin} placeholder="https://gateway.example.com"
          placeholderTextColor={colors.textSecondary} style={field} />
        <Text style={text(fonts.small, { color: colors.text })}>平台标识</Text>
        <TextInput accessibilityLabel="平台标识" autoCapitalize="none" autoCorrect={false}
          editable={!busy} value={issuer} onChangeText={setIssuer} style={field} />
        {notice && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{notice}</Text>}
        <ActionButton label={busy ? "正在验证平台…" : "验证并继续"} variant="primary"
          disabled={busy || !origin.trim() || !issuer.trim()} onPress={submit} />
        <ActionButton label="返回" disabled={busy} onPress={back} />
      </View>
    </PlatformEntryPage>;
  }
  return <PlatformEntryPage title="选择接入方式">
    <View style={{ gap: metrics.space.md }}>
      <ActionButton label="连接我的电脑" variant={PersonalScreen ? "primary" : "secondary"}
        disabled={busy || !PersonalScreen} onPress={() => setPage("workbench")} />
      <ActionButton label="连接我的 Bot" disabled={busy || !PersonalScreen} onPress={() => setPage("bot")} />
      {!PersonalScreen && <Text style={hint}>此版本暂未开放个人电脑和独立 Bot 直连。</Text>}
      {hasManaged && onResume ? <ActionButton label="返回原托管平台" disabled={busy} onPress={async () => {
        if (submitting.current) return;
        submitting.current = true;
        setBusy(true);
        try { await onResume(); }
        catch { setNotice("无法核实原平台，请解锁设备后重试。"); }
        finally { submitting.current = false; setBusy(false); }
      }} />
        : <ActionButton label={busy ? "正在打开平台…" : "登录已有平台"} variant={PersonalScreen ? "secondary" : "primary"}
          disabled={busy} onPress={hasPreset ? submit : () => setPage("setup")} />}
      {!hasManaged && !hasPreset && <Text style={hint}>此安装包未预设平台。登录前请先设置平台。</Text>}
      {!!notice && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.danger })}>{notice}</Text>}
      <ActionButton label="体验离线演示" disabled={busy} onPress={() => setPage("demo")} />
      {!hasManaged && PersonalScreen && !busy && <PersonalReleaseButton />}
    </View>
  </PlatformEntryPage>;
}
