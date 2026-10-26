/** On-device skills and optional cloud understanding, independent of a paired host. */
import { useEffect, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StatusBar, Text, TextInput, View } from "react-native";

import { DEFAULT_MODEL_CONFIG, type ModelConfig, type ModelSettings, type ModelSource } from "../agent/models.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { ChevronLeftIcon, GearIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { NeuSegmented } from "../ui/neu/controls.tsx";

interface LogLine { id: number; tone: "user" | "skill" | "model" | "error" | "info"; text: string }
type Settings = ModelSettings & { signedIn: boolean };
function errorText(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : "请求失败，请重试";
  const accountErrors: Record<string, string> = {
    "account: cancelled": "已取消登录",
    "account: expired": "登录已超时，请重新发起授权",
    "account: timeout": "登录服务响应超时，请重试",
    "account: network": "无法连接 DeepSeek 登录服务，请检查网络后重试",
    "account: protocol": "DeepSeek 登录未完成；此兼容接入可能暂不可用，可在模型设置中使用 API 密钥",
    "account: storage": "无法保存登录状态，请重试",
  };
  return accountErrors[message] ?? message;
}
const TOP_INSET = StatusBar.currentHeight ?? 24;

export function LocalAssistantScreen() {
  const colors = useCodexColors();
  const back = useAppStore((state) => state.back);
  const assistant = useAppStore((state) => state.deps.localAssistant);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<ModelConfig>({ ...DEFAULT_MODEL_CONFIG });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState("");
  const [log, setLog] = useState<LogLine[]>([]);
  const logCounter = useRef(0);
  const mounted = useRef(true);

  const reload = async () => {
    const value = await assistant?.getModelSettings();
    if (value && mounted.current) { setSettings(value); setDraft(value); }
  };
  useEffect(() => {
    mounted.current = true;
    void reload().catch(() => setError("无法读取模型设置，请重试"));
    return () => { mounted.current = false; void assistant?.cancelSignIn().catch(() => undefined); };
  }, [assistant]);

  const push = (tone: LogLine["tone"], line: string) => {
    if (!mounted.current) return;
    logCounter.current += 1;
    const id = logCounter.current;
    setLog((current) => [...current, { id, tone, text: line }]);
  };
  const confirmRisk = (summary: string): Promise<boolean> => new Promise((resolve) => {
    Alert.alert("确认执行", summary, [
      { text: "取消", style: "cancel", onPress: () => resolve(false) },
      { text: "允许", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });

  const send = async () => {
    if (!assistant || !input.trim() || busy || signingIn || saving) return;
    const message = input.trim();
    setInput(""); push("user", message); setBusy(true); setError("");
    try {
      const offline = assistant.matchOffline(message);
      if (offline !== null) {
        push("info", "离线技能：" + offline.title + " · " + offline.summary);
        if (offline.risk !== "read" && !(await confirmRisk(offline.summary))) { push("info", "已取消"); return; }
        const result = await assistant.runSkill(offline.skillId, offline.args);
        push("skill", typeof result === "object" && result !== null ? JSON.stringify(result) : String(result));
        return;
      }
      const current = await assistant.getModelSettings();
      setSettings(current);
      if (current.source === "account" ? !current.signedIn : !current.hasApiKey) {
        push("info", "此请求需要云端理解，请先登录 DeepSeek 或在模型设置中连接服务。");
        setSettingsOpen(true); return;
      }
      push("info", "云端理解中…");
      const result = await assistant.runCloud(message, async (_skillId, summary) => confirmRisk(summary));
      push("model", result.text || "（工具调用 " + String(result.toolCalls) + " 次）");
    } catch (failure) {
      push("error", errorText(failure));
      await reload().catch(() => undefined);
    } finally { if (mounted.current) setBusy(false); }
  };

  const signIn = async () => {
    if (!assistant || signingIn) return;
    setSigningIn(true); setError("");
    try {
      await assistant.signIn();
      await assistant.saveModelSettings({ ...DEFAULT_MODEL_CONFIG });
      await reload();
      push("info", "DeepSeek 账号已连接");
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally { if (mounted.current) setSigningIn(false); }
  };
  const cancelSignIn = async () => {
    try { await assistant?.cancelSignIn(); } catch { setError("取消登录失败，请重试"); }
  };
  const signOut = async () => {
    setError("");
    try { await assistant?.signOut(); await reload(); push("info", "已退出 DeepSeek"); }
    catch { setError("退出登录失败，请重试"); }
  };
  const save = async () => {
    if (!assistant) return;
    setSaving(true); setError("");
    try {
      await assistant.saveModelSettings(draft, apiKey.trim() || undefined);
      setApiKey(""); await reload(); setSettingsOpen(false); push("info", "模型设置已保存");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "保存失败，请重试"); }
    finally { setSaving(false); }
  };
  const selectSource = (source: ModelSource) => {
    setApiKey(""); setError("");
    setDraft(source === settings?.source ? settings : source === "custom"
      ? { source, protocol: "openai-chat", baseUrl: "", model: "" }
      : { ...DEFAULT_MODEL_CONFIG, source, ...(source === "deepseek" ? { protocol: "openai-chat", baseUrl: "https://api.deepseek.com" } : {}) });
  };
  const fieldStyle = { color: colors.text, fontSize: metrics.font.small, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: metrics.space.md, minHeight: 44 };
  const cloudReady = settings && (settings.source === "account" ? settings.signedIn : settings.hasApiKey);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.md, borderBottomWidth: 1, borderBottomColor: colors.hairline, gap: metrics.space.md }}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <Text style={text(metrics.font.header, { weight: "600", color: colors.text, flex: 1 })}>本机助手</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="模型设置" disabled={busy || signingIn} onPress={() => { setSettingsOpen(!settingsOpen); setError(""); }} hitSlop={10}>
          <GearIcon size={20} color={colors.textSecondary} />
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}>
        <Card style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.small, { color: colors.text })}>{cloudReady ? "云端已连接 · " + settings.model : "离线技能随时可用"}</Text>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>日程草稿、短信草稿、打开链接、找最近照片。需要云端理解时，请求和必要工具结果将发送到所选模型服务；外部操作会先请你确认。</Text>
          {(!cloudReady || settings?.source === "account") && !settingsOpen ? (
            <View style={{ gap: metrics.space.xs }}>
              <ActionButton label={signingIn ? "取消登录" : settings?.signedIn ? "退出 DeepSeek" : "登录 DeepSeek"} variant="secondary" disabled={busy || saving} onPress={() => void (signingIn ? cancelSignIn() : settings?.signedIn ? signOut() : signIn())} />
              <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>账号登录为实验性兼容接入，使用系统浏览器授权。也可在模型设置中连接自定义服务。</Text>
            </View>
          ) : null}
        </Card>
        {settingsOpen ? (
          <Card style={{ gap: metrics.space.sm }}>
            <Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>模型设置</Text>
            <NeuSegmented<ModelSource> value={draft.source} onChange={selectSource} accessibilityLabel="模型来源" options={[
              { value: "account", label: "账号登录" }, { value: "deepseek", label: "API 密钥" }, { value: "custom", label: "自定义" },
            ]} />
            {draft.source === "account" ? (
              <>
                <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>DeepSeek 账号登录（实验性兼容）。授权凭证仅保存在本机，不需要输入 API Key。</Text>
                <ActionButton label={signingIn ? "取消登录" : settings?.signedIn ? "退出 DeepSeek" : "登录 DeepSeek"} variant="secondary" disabled={busy || saving} onPress={() => void (signingIn ? cancelSignIn() : settings?.signedIn ? signOut() : signIn())} />
              </>
            ) : (
              <>
                {draft.source === "custom" ? <>
                  <NeuSegmented value={draft.protocol} onChange={(protocol) => setDraft({ ...draft, protocol })} accessibilityLabel="模型协议" options={[{ value: "openai-chat", label: "OpenAI Chat" }, { value: "anthropic", label: "Anthropic" }]} />
                  <TextInput accessibilityLabel="模型服务地址" value={draft.baseUrl} onChangeText={(baseUrl) => setDraft({ ...draft, baseUrl })} placeholder="https://example.com/v1" placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
                </> : <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>使用你自己的 DeepSeek API 密钥，凭证保存在本机安全存储。</Text>}
                <TextInput accessibilityLabel="API Key" value={apiKey} onChangeText={setApiKey} placeholder={settings?.source === draft.source && settings.hasApiKey ? "已保存密钥；留空保留" : "输入此服务的 API Key"} placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} secureTextEntry style={fieldStyle} />
              </>
            )}
            <TextInput accessibilityLabel="模型 ID" value={draft.model} onChangeText={(model) => setDraft({ ...draft, model })} placeholder="模型 ID，例如 deepseek-flash" placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
            <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
              <ActionButton label={saving ? "保存中…" : "保存"} variant="primary" disabled={busy || signingIn || saving} onPress={() => void save()} />
              <ActionButton label="取消" variant="secondary" disabled={saving || signingIn} onPress={() => { if (settings) setDraft(settings); setApiKey(""); setSettingsOpen(false); setError(""); }} />
              {settings?.source === draft.source && settings.hasApiKey ? <ActionButton label="移除密钥" variant="secondary" disabled={busy || saving || signingIn} onPress={() => void assistant?.clearApiKey().then(reload).catch(() => setError("移除密钥失败"))} /> : null}
            </View>
          </Card>
        ) : null}
        {error ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.warn })}>{error}</Text> : null}
        {log.map((line) => <Text key={line.id} selectable style={text(metrics.font.small, { color: line.tone === "error" ? colors.warn : line.tone === "user" ? colors.text : colors.textSecondary })}>
          {line.tone === "user" ? "我：" : line.tone === "model" ? "助手：" : line.tone === "error" ? "出错：" : "· "}{line.text}
        </Text>)}
      </ScrollView>
      <View style={{ padding: metrics.space.lg, borderTopWidth: 1, borderTopColor: colors.hairline, flexDirection: "row", gap: metrics.space.sm, alignItems: "center" }}>
        <TextInput accessibilityLabel="本机助手消息" value={input} onChangeText={setInput} placeholder="例如：提醒我 18:30 开会" placeholderTextColor={colors.textTertiary} style={[fieldStyle, { flex: 1 }]} editable={!busy} onSubmitEditing={() => void send()} />
        <ActionButton label={busy ? "处理中…" : "发送"} variant="primary" disabled={!assistant || busy || signingIn || saving || !input.trim()} onPress={() => void send()} />
      </View>
    </KeyboardAvoidingView>
  );
}
