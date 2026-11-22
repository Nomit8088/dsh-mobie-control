import { useRef, useState, type ComponentRef } from "react";
import { Keyboard, Text, TextInput, View } from "react-native";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { PlatformEntryPage } from "../ui/PlatformEntryPage.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { failureLabel } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { ChatDemoScreen } from "./ChatDemoScreen.tsx";

export function PlatformLoginScreen({ client }: { client: PlatformAccountClient }) {
  const colors = useCodexColors();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [focused, setFocused] = useState<"username" | "password" | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const { busy, notice, run } = usePlatformAction(client);
  const disabled = busy || !username.trim() || !password;

  function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    run(async signal => {
      const result = await client.login({ username: username.trim(), password, signal });
      if (!result.ok) return failureLabel(result, "登录");
    });
  }

  if (demoOpen) return <ChatDemoScreen onBack={() => setDemoOpen(false)} />;

  const label = text(metrics.font.small, { color: colors.text, weight: "600" });
  const field = text(metrics.font.body, {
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
          <TextInput
            ref={passwordInput}
            accessibilityLabel="平台密码"
            accessibilityState={{ disabled: busy }}
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            editable={!busy}
            value={password}
            onChangeText={setPassword}
            onFocus={() => setFocused("password")}
            onBlur={() => setFocused(null)}
            onSubmitEditing={submit}
            returnKeyType="go"
            submitBehavior="submit"
            underlineColorAndroid="transparent"
            style={[field, focused === "password" && focusBorder]}
          />
        </View>
        {notice ? (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={text(metrics.font.small, { color: colors.danger, backgroundColor: colors.dangerSoft, borderRadius: 10, padding: metrics.space.md })}>
            {notice}
          </Text>
        ) : null}
        <ActionButton label={busy ? "正在登录…" : "登录"} variant="primary" disabled={disabled} onPress={submit} />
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
