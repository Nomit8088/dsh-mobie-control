import { useState } from "react";
import { ScrollView, StatusBar, Text, TextInput } from "react-native";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { failureLabel } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

export function PlatformLoginScreen({ client }: { client: PlatformAccountClient }) {
  const colors = useCodexColors();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const { busy, notice, run } = usePlatformAction(client);
  const disabled = busy || !username.trim() || !password;
  function submit() {
    if (disabled) return;
    run(async signal => {
      const result = await client.login({ username: username.trim(), password, signal });
      if (!result.ok) return failureLabel(result, "登录");
    });
  }
  const field = { minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: metrics.space.md, color: colors.text };
  return <ScrollView style={{ backgroundColor: colors.bg }} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: metrics.space.xl, paddingTop: (StatusBar.currentHeight ?? 24) + metrics.space.xl }}>
    <Card style={{ gap: metrics.space.md }}>
      <Text accessibilityRole="header" style={text(metrics.font.title, { color: colors.text, weight: "600" })}>登录平台账号</Text>
      <TextInput accessibilityLabel="平台账号" placeholder="账号" placeholderTextColor={colors.textTertiary} autoComplete="username"
        autoCapitalize="none" autoCorrect={false} editable={!busy} value={username} onChangeText={setUsername} style={field} />
      <TextInput accessibilityLabel="平台密码" placeholder="密码" placeholderTextColor={colors.textTertiary} autoComplete="current-password"
        secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} value={password} onChangeText={setPassword}
        onSubmitEditing={submit} returnKeyType="go" style={field} />
      {notice && <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.danger })}>{notice}</Text>}
      <ActionButton label={busy ? "正在登录…" : "登录"} variant="primary" disabled={disabled} onPress={submit} />
    </Card>
  </ScrollView>;
}
