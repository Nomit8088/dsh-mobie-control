import { useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { PlatformEntryPage } from "../ui/PlatformEntryPage.tsx";
import { EyeIcon, EyeOffIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { failureLabel } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { ChatDemoScreen } from "./ChatDemoScreen.tsx";

const passwordChangeMessages = {
  changed: "密码已修改，请使用新密码登录。",
  rejected: "平台拒绝了此次密码修改，本机已退出。请使用原密码登录。",
  "outcome-unknown": "未能确认密码修改结果，本机已退出。请先尝试使用新密码登录。",
  "local-retirement-pending": "本机安全清理尚未完成，请重新启动 App 后登录。",
};

export function PlatformLoginScreen({ client, openConnections }: { client: PlatformAccountClient; openConnections?: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [focused, setFocused] = useState<"username" | "password" | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const { busy, notice, run } = usePlatformAction(client);
  const passwordChange = useSyncExternalStore(client.subscribeSession, client.getPasswordChangeNotice);
  const disabled = busy || !username.trim() || !password || passwordChange === "local-retirement-pending";

  function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    run(async signal => {
      const result = await client.login({ username: username.trim(), password, signal });
      if (!result.ok) return failureLabel(result, "登录");
    });
  }

  if (demoOpen) return <ChatDemoScreen onBack={() => setDemoOpen(false)} />;

  const label = text(fonts.small, { color: colors.text, weight: "600" });
  const field = text(fonts.body, {
    color: colors.text,
    minHeight: 52,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.md,
  });
  const focusBorder = { borderColor: colors.textSecondary };

  return (
    <PlatformEntryPage title="登录平台账号">
      <View style={{ gap: metrics.space.lg }}>
        {passwordChange && <Text accessibilityLiveRegion="polite"
          style={text(fonts.small, { color: colors.textSecondary })}>{passwordChangeMessages[passwordChange]}</Text>}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={label}>账号</Text>
          <TextInput
            accessibilityLabel="平台账号"
            accessibilityState={{ disabled: busy }}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            value={username}
            onChangeText={setUsername}
            onFocus={() => setFocused("username")}
            onBlur={() => setFocused(null)}
            onSubmitEditing={() => passwordInput.current?.focus()}
            returnKeyType="next"
            submitBehavior="submit"
            underlineColorAndroid="transparent"
            style={[field, focused === "username" && focusBorder]}
          />
        </View>
        <View style={{ gap: metrics.space.sm }}>
          <Text style={label}>密码</Text>
          <View style={[{
            minHeight: 52,
            flexDirection: "row",
            alignItems: "center",
            borderRadius: metrics.radius.card,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.bgElevated,
            paddingLeft: metrics.space.lg,
            paddingRight: metrics.space.xs,
          }, focused === "password" && focusBorder]}>
            <TextInput
              ref={passwordInput}
              accessibilityLabel="平台密码"
              accessibilityState={{ disabled: busy }}
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!showPassword}
              editable={!busy}
              value={password}
              onChangeText={setPassword}
              onFocus={() => setFocused("password")}
              onBlur={() => setFocused(null)}
              onSubmitEditing={submit}
              returnKeyType="go"
              submitBehavior="submit"
              underlineColorAndroid="transparent"
              style={text(fonts.body, { color: colors.text, flex: 1, minHeight: 48, paddingVertical: metrics.space.md })}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showPassword ? "隐藏密码" : "显示密码"}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => setShowPassword((visible) => !visible)}
              style={({ pressed }) => ({
                minWidth: 44,
                minHeight: 44,
                flexDirection: "row",
                gap: metrics.space.xs,
                paddingHorizontal: metrics.space.sm,
                borderRadius: 10,
                alignItems: "center",
                justifyContent: "center",
                opacity: busy ? 0.45 : pressed ? 0.7 : 1,
              })}
            >
              {showPassword ? <EyeOffIcon size={18} /> : <EyeIcon size={18} />}
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {showPassword ? "隐藏" : "显示"}
              </Text>
            </Pressable>
          </View>
        </View>
        {notice ? (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={text(fonts.small, { color: colors.danger, backgroundColor: colors.dangerSoft, borderRadius: 10, padding: metrics.space.md })}>
            {notice}
          </Text>
        ) : null}
        <ActionButton label={busy ? "正在登录…" : "登录"} variant="primary" disabled={disabled} onPress={submit} />
        {openConnections && <ActionButton label="连接与设备" disabled={busy || passwordChange === "local-retirement-pending"}
          onPress={() => { Keyboard.dismiss(); openConnections(); }} />}
        <ActionButton label="体验离线演示" disabled={busy} onPress={() => {
          if (busy) return;
          Keyboard.dismiss();
          setFocused(null);
          setDemoOpen(true);
        }} />
      </View>
    </PlatformEntryPage>
  );
}
