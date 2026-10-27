/** On-device assistant: explicit actions, cancellable execution and local history. */
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StatusBar, Text, TextInput, View } from "react-native";

import type { AccountLoginPhase } from "../agent/account.ts";
import { DEFAULT_MODEL_CONFIG, type ModelConfig, type ModelSettings, type ModelSource } from "../agent/models.ts";
import { applyAssistantEvent, boundHistory, emptyConversation, summarizeSkillResult, type AssistantConversation, type AssistantEntry } from "../agent/conversation.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { ChevronLeftIcon, GearIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { NeuSegmented, NeuSwitch } from "../ui/neu/controls.tsx";
import { changeModelRoute, needsLegacyConfirmation, stopLocalAssistant } from "./local-assistant-control.ts";

type Settings = ModelSettings & { signedIn: boolean };
function errorText(failure: unknown): string {
  if (failure instanceof Error && failure.name === "AbortError") return "已停止本次任务";
  if (failure instanceof Error && failure.name === "TimeoutError") return "任务已超时，请检查已完成的动作后重试";
  const message = failure instanceof Error ? failure.message : "请求失败，请重试";
  const accountErrors: Record<string, string> = {
    "account: cancelled": "已取消登录", "account: expired": "登录已超时，请重新发起授权",
    "account: timeout": "登录服务响应超时，请重试", "account: network": "无法连接 DeepSeek 登录服务，请检查网络后重试",
    "account: blocked": "DeepSeek 登录服务拒绝了本次连接，请稍后重试或更换网络",
    "account: rate-limited": "DeepSeek 登录请求过于频繁，请稍后重试",
    "account: service": "DeepSeek 登录服务暂不可用，请稍后重试",
    "account: browser": "无法打开系统浏览器，请检查是否已安装并启用浏览器",
    "account: protocol": "DeepSeek 登录未完成；此兼容接入可能暂不可用，可在模型设置中使用 API 密钥",
    "account: storage": "无法保存登录状态，请重试",
  };
  return accountErrors[message] ?? message;
}
const TOP_INSET = StatusBar.currentHeight ?? 24;
const LOGIN_PHASE_LABELS: Record<AccountLoginPhase, string> = {
  preparing: "正在连接 DeepSeek 登录服务…",
  "opening-browser": "正在打开 DeepSeek 官方登录页…",
  "waiting-browser": "请在官方页面完成登录与授权，然后返回 App。",
  exchanging: "已收到授权，正在完成登录…",
  saving: "正在保存登录状态…",
};
const ACTION_LABELS: Record<string, string> = { waiting: "等待确认", running: "执行中", opened: "已打开", succeeded: "已完成", failed: "失败", cancelled: "未执行", unknown: "结果待确认" };

export function LocalAssistantScreen() {
  const colors = useCodexColors();
  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const deviceControl = useAppStore((state) => state.deps.deviceControl);
  const assistant = useAppStore((state) => state.deps.localAssistant);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [logicalPending, setLogicalPending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [loginPhase, setLoginPhase] = useState<AccountLoginPhase>("preparing");
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<ModelConfig>({ ...DEFAULT_MODEL_CONFIG });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState("");
  const [conversation, setConversation] = useState<AssistantConversation>(emptyConversation);
  const conversationRef = useRef<AssistantConversation>(emptyConversation());
  const [confirmation, setConfirmation] = useState<{ summary: string; finish: (allowed: boolean) => void } | null>(null);
  const pendingConfirmation = useRef<((allowed: boolean) => void) | null>(null);
  const active = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const conversationSave = useRef<Promise<void>>(Promise.resolve());
  const conversationReadVersion = useRef(0);
  const mounted = useRef(true);
  const nextId = () => `${Date.now().toString(36)}-${++sequence.current}`;

  const updateConversation = (change: (current: AssistantConversation) => AssistantConversation) => {
    if (!mounted.current) return; // Bootstrap persists background execution/continuation.
    const next = change(conversationRef.current);
    next.entries = next.entries.slice(-80);
    next.history = boundHistory(next.history);
    conversationRef.current = next;
    if (mounted.current) setConversation(next);
    conversationSave.current = conversationSave.current.then(() => assistant?.conversation?.save(next)).catch(() => { if (mounted.current) setError("对话记录保存失败，当前任务仍可继续"); });
  };
  const push = (role: AssistantEntry["role"], content: string) => {
    updateConversation((current) => ({ ...current, entries: [...current.entries, { id: nextId(), role, text: content }] }));
  };
  const refreshConversation = async () => {
    const version = ++conversationReadVersion.current;
    const value = await assistant?.conversation?.load();
    if (value && mounted.current && version === conversationReadVersion.current) { conversationRef.current = value; setConversation(value); }
  };
  const reload = async () => {
    const value = await assistant?.getModelSettings();
    if (value && mounted.current) { setSettings(value); setDraft(value); }
  };
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void reload().catch(() => { if (!disposed) setError("无法读取模型设置，请重试"); });
    void (assistant?.conversation?.load() ?? Promise.resolve(emptyConversation())).then((value) => {
      if (disposed) return;
      conversationRef.current = value; setConversation(value); setLoaded(true);
    }).catch(() => { if (!disposed) { setError("无法恢复对话记录"); setLoaded(true); } });
    void Promise.resolve(assistant?.hasPending?.() ?? false).then((pending) => { if (!disposed) setLogicalPending(pending); });
    let refreshVersion = 0;
    const unsubscribe = assistant?.subscribeResume?.(() => {
      const version = ++refreshVersion;
      void Promise.all([assistant.conversation?.load() ?? emptyConversation(), assistant.hasPending?.() ?? false]).then(([value, pending]) => {
        if (disposed || version !== refreshVersion) return;
        conversationRef.current = value; setConversation(value); setLogicalPending(pending);
      }).catch(() => { if (!disposed) setError("任务状态已更新，对话刷新失败，请稍后重新进入"); });
    });
    return () => {
      disposed = true; mounted.current = false; unsubscribe?.();
      // Navigating to authorization must not destroy a still-valid trusted owner.
      if (!assistant?.cancel) active.current?.abort();
      pendingConfirmation.current?.(false);
      void assistant?.cancelSignIn().catch(() => undefined);
    };
  }, [assistant]);

  const confirmRisk = (summary: string, signal?: AbortSignal): Promise<boolean> => new Promise((resolve) => {
    pendingConfirmation.current?.(false);
    let settled = false;
    const finish = (allowed: boolean) => {
      if (settled) return;
      settled = true; signal?.removeEventListener("abort", cancel);
      pendingConfirmation.current = null;
      if (mounted.current) setConfirmation(null);
      resolve(allowed && !signal?.aborted && mounted.current);
    };
    const cancel = () => finish(false);
    if (signal?.aborted || !mounted.current) { finish(false); return; }
    pendingConfirmation.current = finish;
    signal?.addEventListener("abort", cancel, { once: true });
    setConfirmation({ summary, finish });
  });

  const send = async () => {
    if (!assistant || !input.trim() || active.current || signingIn || saving || !loaded) return;
    const controller = new AbortController(); active.current = controller;
    const message = input.trim();
    const turnId = nextId();
    const priorHistory = conversationRef.current.history;
    setInput(""); push("user", message); setBusy(true); setError("");
    const timer = deviceControl ? undefined : setTimeout(() => { const timeout = new Error("任务已超时"); timeout.name = "TimeoutError"; controller.abort(timeout); }, 120_000);
    try {
      // Context-dependent followups must reach the model with the preceding turn.
      const offline = /刚才|上面|上一条|改成|改为/.test(message) ? null : assistant.matchOffline(message);
      if (offline !== null) {
        const id = turnId + ":offline";
        const action: AssistantEntry = { id, role: "action", name: offline.skillId, text: offline.title, status: needsLegacyConfirmation(offline) ? "waiting" : "running", detail: offline.summary };
        updateConversation((current) => ({ ...current, entries: [...current.entries, action] }));
        if (needsLegacyConfirmation(offline) && !(await confirmRisk(offline.summary, controller.signal))) {
          controller.signal.throwIfAborted();
          updateConversation((current) => ({ ...current, entries: current.entries.map((entry) => entry.id === id ? { ...entry, status: "cancelled", detail: "已拒绝本次操作" } : entry) }));
          return;
        }
        controller.signal.throwIfAborted();
        updateConversation((current) => ({ ...current, entries: current.entries.map((entry) => entry.id === id ? { ...entry, status: "running" } : entry) }));
        const result = await assistant.runSkill(offline.skillId, offline.args, controller.signal);
        const summary = summarizeSkillResult(offline.skillId, result);
        updateConversation((current) => ({ entries: current.entries.map((entry) => entry.id === id ? { ...entry, status: summary.status, detail: summary.text } : entry), history: [...priorHistory, { role: "user", content: message }, { role: "assistant", content: offline.summary + "\n" + summary.text }] }));
        return;
      }
      const current = await assistant.getModelSettings();
      if (mounted.current) setSettings(current);
      controller.signal.throwIfAborted();
      if (current.source === "account" ? !current.signedIn : !current.hasApiKey) {
        push("info", "此请求需要云端理解，请先登录 DeepSeek 或在模型设置中连接服务。");
        if (mounted.current) setSettingsOpen(true);
        return;
      }
      await conversationSave.current;
      const bootstrapOwnsHistory = assistant.subscribeResume !== undefined;
      const result = await assistant.runCloud(message, async (_skillId, summary, signal) => confirmRisk(summary, signal ?? controller.signal), {
        signal: controller.signal, history: priorHistory,
        onEvent: (event) => {
          if (bootstrapOwnsHistory) void refreshConversation().catch(() => { if (mounted.current) setError("任务记录刷新失败"); });
          else updateConversation((value) => ({ ...value, entries: applyAssistantEvent(value.entries, event, turnId) }));
        },
      });
      if (bootstrapOwnsHistory) await refreshConversation();
      else updateConversation((value) => ({ entries: [...value.entries, { id: nextId(), role: "assistant", text: result.text || `本次调用了 ${result.toolCalls} 个工具，请查看上方动作结果。` }], history: result.history ?? [...priorHistory, { role: "user", content: message }, { role: "assistant", content: result.text }] }));
    } catch (failure) {
      const detail = errorText(failure);
      if (assistant.subscribeResume) {
        await refreshConversation().catch(() => undefined);
        if (mounted.current) setError(detail);
      } else {
        updateConversation((current) => ({ ...current, entries: current.entries.map((entry) => entry.id.startsWith(turnId + ":") && (entry.status === "running" || entry.status === "waiting") ? { ...entry, status: entry.status === "running" ? "unknown" : "cancelled", detail: entry.status === "running" ? "任务已结束；请核对目标应用，已开始的操作可能已生效" : "已取消，未执行" } : entry) }));
        push(controller.signal.aborted ? "info" : "error", detail);
      }
      await reload().catch(() => undefined);
    } finally {
      if (timer !== undefined) clearTimeout(timer); pendingConfirmation.current?.(false);
      if (active.current === controller) active.current = null;
      const pending = await Promise.resolve(assistant.hasPending?.() ?? false).catch(() => false);
      if (mounted.current) { setBusy(false); setLogicalPending(pending); }
    }
  };
  const stop = async () => {
    pendingConfirmation.current?.(false);
    try { await stopLocalAssistant(assistant ?? {}, active.current); if (mounted.current) setLogicalPending(false); }
    catch (failure) { if (mounted.current) setError(errorText(failure)); }
  };
  const clearConversation = async () => {
    try { await stopLocalAssistant(assistant ?? {}, active.current, "conversation_cleared"); await conversationSave.current; await assistant?.conversation?.clear(); conversationRef.current = emptyConversation(); setConversation(emptyConversation()); setLogicalPending(false); setError(""); }
    catch { setError("清除对话记录失败，请重试"); }
  };
  const signIn = async () => {
    if (!assistant || signingIn) return;
    setSigningIn(true); setLoginPhase("preparing"); setError("");
    try { await assistant.signIn((phase) => { if (mounted.current) setLoginPhase(phase); }); await assistant.saveModelSettings({ ...DEFAULT_MODEL_CONFIG }); await reload(); push("info", "DeepSeek 账号已连接"); }
    catch (failure) { if (mounted.current) setError(errorText(failure)); }
    finally { if (mounted.current) setSigningIn(false); }
  };
  const cancelSignIn = async () => { try { await assistant?.cancelSignIn(); } catch { setError("取消登录失败，请重试"); } };
  const signOut = async () => { setError(""); try { await assistant?.signOut(); await reload(); push("info", "已退出 DeepSeek"); } catch { setError("退出登录失败，请重试"); } };
  const save = async () => {
    if (!assistant) return;
    setSaving(true); setError("");
    try { await assistant.saveModelSettings(draft, apiKey.trim() || undefined); setApiKey(""); await reload(); setSettingsOpen(false); push("info", "模型设置已保存"); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "保存失败，请重试"); }
    finally { setSaving(false); }
  };
  const selectSource = (source: ModelSource) => {
    setApiKey(""); setError("");
    setDraft(source === settings?.source ? settings : source === "custom" ? { source, protocol: "openai-chat", baseUrl: "", model: "" } : { ...DEFAULT_MODEL_CONFIG, source, ...(source === "deepseek" ? { protocol: "openai-chat", baseUrl: "https://api.deepseek.com" } : {}) });
  };
  const fieldStyle = { color: colors.text, fontSize: metrics.font.small, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: metrics.space.md, minHeight: 44 };
  const cloudReady = settings && (settings.source === "account" ? settings.signedIn : settings.hasApiKey);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.md, borderBottomWidth: 1, borderBottomColor: colors.hairline, gap: metrics.space.md }}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}><ChevronLeftIcon size={18} color={colors.text} /></Pressable>
        <Text style={text(metrics.font.header, { weight: "600", color: colors.text, flex: 1 })}>本机助手</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="模型设置" disabled={busy || signingIn} onPress={() => { setSettingsOpen(!settingsOpen); setError(""); }} hitSlop={10}><GearIcon size={20} color={colors.textSecondary} /></Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}>
        <Card style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.small, { color: colors.text })}>{cloudReady ? "云端已连接 · " + settings.model : "离线技能随时可用"}</Text>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{deviceControl ? "手机操作由手机能力与授权统一管理。范围内全自动；云端理解会发送当前对话与必要工具结果。可在手机权限中心查看待授权、暂停或停止任务。" : "日程和短信草稿、打开链接、最近照片，以及已授权的文件和日程。云端理解会发送当前对话和必要工具结果；外部动作需确认，保存或发送请在目标应用完成。"}</Text>
          {deviceControl ? <ActionButton label="手机能力与授权" onPress={() => navigate({ name: "device_control" })} /> : null}
          {logicalPending ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.tiny, { color: colors.warn })}>手机任务仍在等待授权或操作结算，可离开此页处理。批准后由原任务继续；新的消息会终止原目标。</Text> : null}
          {(!cloudReady || settings?.source === "account") && !settingsOpen ? <View style={{ gap: metrics.space.xs }}>
            <ActionButton label={signingIn ? "取消登录" : settings?.signedIn ? "退出 DeepSeek" : "前往 DeepSeek 官网登录"} variant="secondary" disabled={busy || saving} onPress={() => void (signingIn ? cancelSignIn() : settings?.signedIn ? signOut() : signIn())} />
            <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>在系统浏览器打开官方页面，使用手机号验证码、微信等页面提供的方式登录并授权，完成后返回 App。账号接入为实验性兼容，也可在模型设置中连接自定义服务。</Text>
          </View> : null}
        </Card>
        {settingsOpen ? <Card style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>模型设置</Text>
          <NeuSegmented<ModelSource> value={draft.source} onChange={selectSource} accessibilityLabel="模型来源" options={[{ value: "account", label: "账号登录" }, { value: "deepseek", label: "API 密钥" }, { value: "custom", label: "自定义" }]} />
          {draft.source === "account" ? <>
            <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>在 DeepSeek 官方页面选择手机号验证码或微信等可用方式，授权凭证仅保存在本机，无需 API Key（实验性兼容接入）。</Text>
            <ActionButton label={signingIn ? "取消登录" : settings?.signedIn ? "退出 DeepSeek" : "前往 DeepSeek 官网登录"} variant="secondary" disabled={busy || saving} onPress={() => void (signingIn ? cancelSignIn() : settings?.signedIn ? signOut() : signIn())} />
          </> : <>
            {draft.source === "custom" ? <>
              <NeuSegmented value={draft.protocol} onChange={(protocol) => setDraft(changeModelRoute(draft, { protocol }))} accessibilityLabel="模型协议" options={[{ value: "openai-chat", label: "OpenAI Chat" }, { value: "anthropic", label: "Anthropic" }]} />
              <TextInput accessibilityLabel="模型服务地址" value={draft.baseUrl} onChangeText={(baseUrl) => setDraft(changeModelRoute(draft, { baseUrl }))} placeholder="https://example.com/v1" placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
            </> : <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>使用你自己的 DeepSeek API 密钥，凭证保存在本机安全存储。</Text>}
            <TextInput accessibilityLabel="API Key" value={apiKey} onChangeText={setApiKey} placeholder={settings?.source === draft.source && settings.hasApiKey ? "已保存密钥；留空保留" : "输入此服务的 API Key"} placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} secureTextEntry style={fieldStyle} />
          </>}
          <TextInput accessibilityLabel="模型 ID" value={draft.model} onChangeText={(model) => setDraft(changeModelRoute(draft, { model }))} placeholder="模型 ID，例如 deepseek-flash" placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} style={fieldStyle} />
          {draft.source === "custom" ? <View style={{ gap: metrics.space.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{ flex: 1 }}><Text style={text(metrics.font.small, { color: colors.text })}>当前模型路由支持图片</Text></View>
              <NeuSwitch accessibilityLabel="当前模型路由支持图片" value={draft.inputModalities?.includes("image") === true} disabled={saving || busy || signingIn} onValueChange={(supported) => setDraft({ ...draft, inputModalities: supported ? ["text", "image"] : ["text"] })} />
            </View>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>仅在确认此服务地址、协议和模型 ID 支持图片输入时开启。更换任一项后会关闭；先保存新路由，再重新开启。图片会发往此服务，未开启时拒绝视觉模式，结构化工具仍可用。</Text>
          </View> : null}
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <ActionButton label={saving ? "保存中…" : "保存"} variant="primary" disabled={busy || signingIn || saving} onPress={() => void save()} />
            <ActionButton label="取消" variant="secondary" disabled={saving || signingIn} onPress={() => { if (settings) setDraft(settings); setApiKey(""); setSettingsOpen(false); setError(""); }} />
            {settings?.source === draft.source && settings.hasApiKey ? <ActionButton label="移除密钥" variant="secondary" disabled={busy || saving || signingIn} onPress={() => void assistant?.clearApiKey().then(reload).catch(() => setError("移除密钥失败"))} /> : null}
          </View>
        </Card> : null}
        {signingIn ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>{LOGIN_PHASE_LABELS[loginPhase]}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.warn })}>{error}</Text> : null}
        {conversation.entries.map((entry) => entry.role === "action" ? <Card key={entry.id} style={{ gap: metrics.space.sm }}>
          <View style={{ flexDirection: "row", gap: metrics.space.sm, justifyContent: "space-between" }}>
            <Text style={text(metrics.font.small, { color: colors.text, weight: "600", flex: 1 })}>{entry.text}</Text>
            <Text accessibilityLiveRegion="polite" style={text(metrics.font.tiny, { color: entry.status === "failed" ? colors.warn : colors.textSecondary })}>{ACTION_LABELS[entry.status ?? "running"]}</Text>
          </View>
          {entry.detail ? <Text selectable style={text(metrics.font.small, { color: colors.textSecondary })}>{entry.detail}</Text> : null}
        </Card> : <Text key={entry.id} selectable style={text(metrics.font.small, { color: entry.role === "error" ? colors.warn : entry.role === "user" ? colors.text : colors.textSecondary })}>{entry.role === "user" ? "我：" : entry.role === "assistant" ? "助手：" : "· "}{entry.text}</Text>)}
        {busy ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>正在处理请求，可随时停止…</Text> : conversation.entries.length ? <ActionButton label="清除对话" variant="secondary" onPress={() => void clearConversation()} /> : null}
      </ScrollView>
      <View style={{ padding: metrics.space.lg, borderTopWidth: 1, borderTopColor: colors.hairline, flexDirection: "row", gap: metrics.space.sm, alignItems: "center" }}>
        <TextInput accessibilityLabel="本机助手消息" value={input} onChangeText={setInput} placeholder="例如：明天下午3点提醒我开会" placeholderTextColor={colors.textTertiary} style={[fieldStyle, { flex: 1 }]} editable={!busy && loaded} maxLength={16_000} onSubmitEditing={() => void send()} />
        {busy || logicalPending ? <ActionButton label="停止" variant="secondary" onPress={() => void stop()} /> : <ActionButton label="发送" variant="primary" disabled={!assistant || !loaded || signingIn || saving || !input.trim()} onPress={() => void send()} />}
        {logicalPending && !busy ? <ActionButton label="发送新目标" variant="primary" disabled={!assistant || !loaded || !input.trim()} onPress={() => void send()} /> : null}
      </View>
      <Modal visible={confirmation !== null} transparent animationType="fade" onRequestClose={() => confirmation?.finish(false)}>
        <View style={{ flex: 1, justifyContent: "center", padding: metrics.space.lg, backgroundColor: "rgba(0,0,0,0.5)" }}>
          <Card style={{ backgroundColor: colors.bg, gap: metrics.space.md, maxHeight: "80%" }}>
            <Text style={text(metrics.font.header, { color: colors.text, weight: "600" })}>确认执行</Text>
            <ScrollView><Text selectable style={text(metrics.font.small, { color: colors.text })}>{confirmation?.summary}</Text></ScrollView>
            <View style={{ flexDirection: "row", gap: metrics.space.md }}>
              <ActionButton label="取消" variant="secondary" onPress={() => confirmation?.finish(false)} />
              <ActionButton label="允许" variant="primary" onPress={() => confirmation?.finish(true)} />
            </View>
          </Card>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}
