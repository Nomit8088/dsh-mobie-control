import { useTheme } from "../theme/ThemeProvider.tsx";
import { CardFocus, ChatReveal, useLiveEdge } from "../ui/codex/ChatEffects.tsx";
import { useHaptics } from "../ui/codex/Motion.tsx";
/** On-device assistant: explicit actions, cancellable execution and local history. */
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { AccountLoginPhase } from "../agent/account.ts";
import { DEFAULT_MODEL_CONFIG, type ModelConfig, type ModelSettings, type ModelSource } from "../agent/models.ts";
import {
  applyAssistantEvent,
  boundHistory,
  emptyConversation,
  summarizeSkillResult,
  type AssistantConversation,
  type AssistantEntry,
} from "../agent/conversation.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { DEFAULT_AVATAR_PRESET } from "../theme/appearance-identity.ts";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import type { SessionAvatarStatus } from "../ui/brand/session-avatar-status.ts";
import { messageRunEdges, type MessageRunRole } from "../chat/message-runs.ts";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { DictationBar, dictationErrorMessage } from "../ui/codex/DictationBar.tsx";
import { CodexSegmented, CodexSwitch } from "../ui/codex/Controls.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { CardIconTile } from "../ui/codex/FileTypeBadge.tsx";
import { AlertCircleIcon, CheckIcon, ClockIcon, CloseIcon, GearIcon, PhoneIcon, QuestionCircleIcon, ShieldIcon, SparkIcon, SuccessIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, Hint, text, type BadgeTone } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { changeModelRoute, needsLegacyConfirmation, stopLocalAssistant } from "./local-assistant-control.ts";
import { TopBarBackButton } from "../ui/codex/TopBar.tsx";

type Settings = ModelSettings & { signedIn: boolean };
function errorText(failure: unknown): string {
  if (failure instanceof Error && failure.name === "AbortError") return "已停止本次任务";
  if (failure instanceof Error && failure.name === "TimeoutError") return "任务已超时，请检查已完成的动作后重试";
  const message = failure instanceof Error ? failure.message : "请求失败，请重试";
  const accountErrors: Record<string, string> = {
    "account: cancelled": "已取消登录",
    "account: expired": "登录已超时，请重新发起授权",
    "account: timeout": "登录服务响应超时，请重试",
    "account: network": "无法连接 DeepSeek 登录服务，请检查网络后重试",
    "account: blocked": "DeepSeek 登录服务拒绝了本次连接，请稍后重试或更换网络",
    "account: rate-limited": "DeepSeek 登录请求过于频繁，请稍后重试",
    "account: service": "DeepSeek 登录服务暂不可用，请稍后重试",
    "account: browser": "无法打开系统浏览器，请检查是否已安装并启用浏览器",
    "account: protocol": "DeepSeek 登录未完成；此兼容接入可能暂不可用，可在模型设置中使用 API 密钥",
    "account: storage": "无法保存登录状态，请重试",
  };
  return accountErrors[message] ?? message;
}
const LOGIN_PHASE_LABELS: Record<AccountLoginPhase, string> = {
  preparing: "正在连接 DeepSeek 登录服务…",
  "opening-browser": "正在打开 DeepSeek 官方登录页…",
  "waiting-browser": "请在官方页面完成登录与授权，然后返回 App。",
  exchanging: "已收到授权，正在完成登录…",
  saving: "正在保存登录状态…",
};
const ACTION_LABELS: Record<string, string> = {
  waiting: "等待确认",
  running: "执行中",
  opened: "已打开",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "未执行",
  unknown: "结果待确认",
};
const ACTION_TONES: Record<string, BadgeTone> = {
  waiting: "warn",
  running: "running",
  opened: "muted",
  succeeded: "success",
  failed: "alert",
  cancelled: "muted",
  unknown: "warn",
};

export function LocalAssistantScreen() {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const back = useAppStore(state => state.back);
  const navigate = useAppStore(state => state.navigate);
  const showToast = useAppStore(state => state.showToast);
  const deviceControl = useAppStore(state => state.deps.deviceControl);
  const assistant = useAppStore(state => state.deps.localAssistant);
  const pluginClipboard = useAppStore(state => state.deps.pluginClipboard);

  const [composing, setComposing] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef("");
  const inputRevision = useRef(0);
  inputRef.current = input;

  const [busy, setBusy] = useState(false);
  const [completedTurnId, setCompletedTurnId] = useState<string | null>(null);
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
  const { reduceMotion } = useTheme();
  const haptic = useHaptics();
  const followsLatest = useRef(true);
  const [away, setAway] = useState(false);
  const [focusPulse, setFocusPulse] = useState(0);
  const latest = conversation.entries.at(-1)?.id;
  const edge = useLiveEdge({ scope: "local", ready: loaded, latest, streaming: false }, away, latest ?? "");
  const cardTop = useRef(0);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [confirmation, setConfirmation] = useState<{ summary: string; finish: (allowed: boolean) => void } | null>(null);
  const pendingConfirmation = useRef<((allowed: boolean) => void) | null>(null);
  const active = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const conversationSave = useRef<Promise<void>>(Promise.resolve());
  const conversationReadVersion = useRef(0);
  const mounted = useRef(true);
  const nextId = () => `${Date.now().toString(36)}-${++sequence.current}`;

  const updateInput = useCallback((next: string) => {
    inputRevision.current += 1;
    setInput(next);
  }, []);

  const speechSession = useMemo(() => {
    const speech = createNativeSpeechInput(getNativeModule());
    return speech.createSession({
      readDraft: () => ({
        scope: "local:assistant",
        revision: inputRevision.current,
        text: inputRef.current,
      }),
      applyDraft: (nextText: string) => {
        inputRevision.current += 1;
        setInput(nextText);
      },
      foreground: AppState.currentState === "active",
    });
  }, []);
  const speechState = useSyncExternalStore(speechSession.subscribe, speechSession.getSnapshot);

  useEffect(() => {
    void speechSession.refresh();
    const sub = AppState.addEventListener("change", next => {
      speechSession.setForeground(next === "active");
    });
    return () => {
      sub.remove();
      speechSession.dispose();
    };
  }, [speechSession]);

  useEffect(() => {
    if (!speechState.error) return;
    showToast(dictationErrorMessage(speechState.error), "warn");
  }, [speechState.error, showToast]);

  useEffect(() => () => pluginClipboard?.retire(), [pluginClipboard]);
  const followIfNear = () => {
    if (loaded && followsLatest.current) scrollRef.current?.scrollToEnd({ animated: false });
  };
  const locateLatest = () => {
    haptic("selection");
    if (confirmation) {
      Keyboard.dismiss();
      scrollRef.current?.scrollTo({ y: Math.max(0, cardTop.current - 12), animated: !reduceMotion });
      setFocusPulse(value => value + 1);
    } else scrollRef.current?.scrollToEnd({ animated: !reduceMotion });
  };

  const updateConversation = (change: (current: AssistantConversation) => AssistantConversation) => {
    if (!mounted.current) return;
    const next = change(conversationRef.current);
    next.entries = next.entries.slice(-80);
    next.history = boundHistory(next.history);
    conversationRef.current = next;
    if (mounted.current) setConversation(next);
    conversationSave.current = conversationSave.current
      .then(() => assistant?.conversation?.save(next))
      .catch(() => {
        if (mounted.current) setError("对话记录保存失败，当前任务仍可继续");
      });
  };
  const push = (role: AssistantEntry["role"], content: string) => {
    updateConversation(current => ({ ...current, entries: [...current.entries, { id: nextId(), role, text: content }] }));
  };
  const refreshConversation = async () => {
    const version = ++conversationReadVersion.current;
    const value = await assistant?.conversation?.load();
    if (value && mounted.current && version === conversationReadVersion.current) {
      conversationRef.current = value;
      setConversation(value);
    }
  };
  const reload = async () => {
    const value = await assistant?.getModelSettings();
    if (value && mounted.current) {
      setSettings(value);
      setDraft(value);
    }
  };
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    void reload().catch(() => {
      if (!disposed) setError("无法读取模型设置，请重试");
    });
    void (assistant?.conversation?.load() ?? Promise.resolve(emptyConversation()))
      .then(value => {
        if (disposed) return;
        conversationRef.current = value;
        setConversation(value);
        setLoaded(true);
      })
      .catch(() => {
        if (!disposed) {
          setError("无法恢复对话记录");
          setLoaded(true);
        }
      });
    void Promise.resolve(assistant?.hasPending?.() ?? false).then(pending => {
      if (!disposed) setLogicalPending(pending);
    });
    let refreshVersion = 0;
    const unsubscribe = assistant?.subscribeResume?.(() => {
      const version = ++refreshVersion;
      void Promise.all([assistant.conversation?.load() ?? emptyConversation(), assistant.hasPending?.() ?? false])
        .then(([value, pending]) => {
          if (disposed || version !== refreshVersion) return;
          conversationRef.current = value;
          setConversation(value);
          setLogicalPending(pending);
        })
        .catch(() => {
          if (!disposed) setError("任务状态已更新，对话刷新失败，请稍后重新进入");
        });
    });
    return () => {
      disposed = true;
      mounted.current = false;
      unsubscribe?.();
      if (!assistant?.cancel) active.current?.abort();
      pendingConfirmation.current?.(false);
      void assistant?.cancelSignIn().catch(() => undefined);
    };
  }, [assistant]);

  const confirmRisk = (summary: string, signal?: AbortSignal): Promise<boolean> =>
    new Promise(resolve => {
      pendingConfirmation.current?.(false);
      let settled = false;
      const finish = (allowed: boolean) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", cancel);
        pendingConfirmation.current = null;
        if (mounted.current) setConfirmation(null);
        resolve(allowed && !signal?.aborted && mounted.current);
      };
      const cancel = () => finish(false);
      if (signal?.aborted || !mounted.current) {
        finish(false);
        return;
      }
      setFocusPulse(0);
      pendingConfirmation.current = finish;
      signal?.addEventListener("abort", cancel, { once: true });
      setConfirmation({ summary, finish });
    });

  const send = async () => {
    if (!assistant || !input.trim() || active.current || signingIn || saving || !loaded) return;
    speechSession.cancel();
    Keyboard.dismiss();
    const controller = new AbortController();
    active.current = controller;
    const message = input.trim();
    const turnId = nextId();
    const priorHistory = conversationRef.current.history;
    updateInput("");
    followsLatest.current = true;
    push("user", message);
    setCompletedTurnId(null);
    setBusy(true);
    setError("");
    const timer = deviceControl
      ? undefined
      : setTimeout(() => {
          const timeout = new Error("任务已超时");
          timeout.name = "TimeoutError";
          controller.abort(timeout);
        }, 120_000);
    try {
      const completeTurn = () => {
        if (mounted.current && !controller.signal.aborted) setCompletedTurnId(turnId);
      };
      const bootstrapOwnsHistory = assistant.subscribeResume !== undefined;
      const offline = /刚才|上面|上一条|改成|改为/.test(message) ? null : assistant.matchOffline(message);
      if (offline !== null) {
        const id = turnId + ":offline";
        const action: AssistantEntry = {
          id,
          role: "action",
          name: offline.skillId,
          text: offline.title,
          status: needsLegacyConfirmation(offline) ? "waiting" : "running",
          detail: offline.summary,
        };
        updateConversation(current => ({ ...current, entries: [...current.entries, action] }));
        if (needsLegacyConfirmation(offline) && !(await confirmRisk(offline.summary, controller.signal))) {
          controller.signal.throwIfAborted();
          updateConversation(current => ({
            ...current,
            entries: current.entries.map(entry =>
              entry.id === id ? { ...entry, status: "cancelled", detail: "已拒绝本次操作" } : entry,
            ),
          }));
          return;
        }
        controller.signal.throwIfAborted();
        updateConversation(current => ({
          ...current,
          entries: current.entries.map(entry => (entry.id === id ? { ...entry, status: "running" } : entry)),
        }));
        if (bootstrapOwnsHistory) await conversationSave.current;
        const result = await assistant.runSkill(offline.skillId, offline.args, controller.signal,
          bootstrapOwnsHistory ? { entryId: id, input: message, summary: offline.summary, history: priorHistory } : undefined);
        const summary = summarizeSkillResult(offline.skillId, result);
        if (bootstrapOwnsHistory) await refreshConversation();
        else updateConversation(current => ({
          entries: current.entries.map(entry =>
            entry.id === id ? { ...entry, status: summary.status, detail: summary.text } : entry,
          ),
          history: [
            ...priorHistory,
            { role: "user", content: message },
            { role: "assistant", content: offline.summary + "\n" + summary.text },
          ],
        }));
        if (summary.status === "succeeded") completeTurn();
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
      let toolFailed = false;
      const result = await assistant.runCloud(
        message,
        async (_skillId, summary, signal) => confirmRisk(summary, signal ?? controller.signal),
        {
          signal: controller.signal,
          history: priorHistory,
          onEvent: event => {
            if (event.kind === "tool-rejected" || (event.kind === "tool-result" && !event.ok)) toolFailed = true;
            if (bootstrapOwnsHistory) {
              void refreshConversation().catch(() => {
                if (mounted.current) setError("任务记录刷新失败");
              });
            } else {
              updateConversation(value => ({ ...value, entries: applyAssistantEvent(value.entries, event, turnId) }));
            }
          },
        },
      );
      if (bootstrapOwnsHistory) await refreshConversation();
      else {
        updateConversation(value => ({
          entries: [
            ...value.entries,
            {
              id: nextId(),
              role: "assistant",
              text: result.text || `本次调用了 ${result.toolCalls} 个工具，请查看上方动作结果。`,
            },
          ],
          history: result.history ?? [
            ...priorHistory,
            { role: "user", content: message },
            { role: "assistant", content: result.text },
          ],
        }));
      }
      if (!result.pending && !toolFailed) completeTurn();
    } catch (failure) {
      const detail = errorText(failure);
      if (assistant.subscribeResume) {
        await refreshConversation().catch(() => undefined);
        if (mounted.current) setError(detail);
      } else {
        updateConversation(current => ({
          ...current,
          entries: current.entries.map(entry =>
            entry.id.startsWith(turnId + ":") && (entry.status === "running" || entry.status === "waiting")
              ? {
                  ...entry,
                  status: entry.status === "running" ? "unknown" : "cancelled",
                  detail:
                    entry.status === "running"
                      ? "任务已结束；请核对目标应用，已开始的操作可能已生效"
                      : "已取消，未执行",
                }
              : entry,
          ),
        }));
        push(controller.signal.aborted ? "info" : "error", detail);
      }
      await reload().catch(() => undefined);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      pendingConfirmation.current?.(false);
      if (active.current === controller) active.current = null;
      const pending = await Promise.resolve(assistant.hasPending?.() ?? false).catch(() => false);
      if (mounted.current) {
        setBusy(false);
        setLogicalPending(pending);
      }
    }
  };
  const stop = async () => {
    pendingConfirmation.current?.(false);
    try {
      await stopLocalAssistant(assistant ?? {}, active.current);
      if (mounted.current) setLogicalPending(false);
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    }
  };
  const clearConversation = async () => {
    try {
      await stopLocalAssistant(assistant ?? {}, active.current, "conversation_cleared");
      await conversationSave.current;
      await assistant?.conversation?.clear();
      conversationRef.current = emptyConversation();
      setConversation(emptyConversation());
      setCompletedTurnId(null);
      setLogicalPending(false);
      setError("");
      setSettingsOpen(false);
      showToast("已清除本机对话记录", "info");
    } catch {
      setError("清除对话记录失败，请重试");
    }
  };
  const signIn = async () => {
    if (!assistant || signingIn) return;
    setSigningIn(true);
    setLoginPhase("preparing");
    setError("");
    try {
      await assistant.signIn(phase => {
        if (mounted.current) setLoginPhase(phase);
      });
      await assistant.saveModelSettings({ ...DEFAULT_MODEL_CONFIG });
      await reload();
      push("info", "DeepSeek 账号已连接");
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      if (mounted.current) setSigningIn(false);
    }
  };
  const cancelSignIn = async () => {
    try {
      await assistant?.cancelSignIn();
    } catch {
      setError("取消登录失败，请重试");
    }
  };
  const signOut = async () => {
    setError("");
    try {
      await assistant?.signOut();
      await reload();
      push("info", "已退出 DeepSeek");
    } catch {
      setError("退出登录失败，请重试");
    }
  };
  const save = async () => {
    if (!assistant) return;
    setSaving(true);
    setError("");
    try {
      await assistant.saveModelSettings(draft, apiKey.trim() || undefined);
      setApiKey("");
      await reload();
      setSettingsOpen(false);
      push("info", "模型设置已保存");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };
  const selectSource = (source: ModelSource) => {
    setApiKey("");
    setError("");
    setDraft(
      source === settings?.source
        ? settings
        : source === "custom"
          ? { source, protocol: "openai-chat", baseUrl: "", model: "" }
          : {
              ...DEFAULT_MODEL_CONFIG,
              source,
              ...(source === "deepseek" ? { protocol: "openai-chat", baseUrl: "https://api.deepseek.com" } : {}),
            },
    );
  };
  const copyText = useCallback(
    async (value: string) => {
      const outcome = await copyOrShareText(value, { clipboard: pluginClipboard });
      if (!mounted.current) return false;
      if (outcome === "copied") showToast("已复制到剪贴板", "success");
      else if (outcome === "failed") showToast("复制失败，请选择较短的文字重试", "error");
      return outcome === "copied";
    },
    [pluginClipboard, showToast],
  );

  const fieldStyle = {
    color: colors.text,
    fontSize: fonts.small,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: metrics.space.md,
    minHeight: 44,
  };
  const cloudReady = Boolean(settings && (settings.source === "account" ? settings.signedIn : settings.hasApiKey));
  const speaking = speechState.phase !== "idle";
  const canSend = Boolean(assistant && loaded && !signingIn && !saving && !busy && !speaking && input.trim());
  const runRoles = useMemo(() => runRolesFor(conversation.entries), [conversation.entries]);
  const avatarStatus: SessionAvatarStatus =
    confirmation !== null || logicalPending
      ? "approval"
      : busy
        ? "processing"
        : completedTurnId !== null
          ? "completed"
          : "idle";
  const localIdentity = useMemo(
    () => ({
      name: "本机助手",
      avatar: <SessionAvatar status="history" variant="reply" presetOverride={DEFAULT_AVATAR_PRESET} />,
    }),
    [],
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
      {/* Unified Header with SessionAvatar Status Ring + Device Control Shield + Settings */}
      <View
        style={{
          minHeight: 56,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.sm,
          backgroundColor: colors.bg,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
          gap: metrics.space.sm,
        }}
      >
        <TopBarBackButton label="返回" onPress={() => { speechSession.cancel(); Keyboard.dismiss(); back(); }} />
        <SessionAvatar status={avatarStatus} presetOverride={DEFAULT_AVATAR_PRESET} motion={{
          composing, idle: !busy && !logicalPending && !confirmation,
          completedTurnId,
        }} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { weight: "600", color: colors.text })}>
            本机助手
          </Text>
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
            {confirmation ? "等待你确认本机操作" : busy ? "正在执行本机任务…" : logicalPending ? "等待授权或确认结果"
              : completedTurnId ? "本轮已完成" : cloudReady ? `手机本地 · ${settings?.model}` : "离线技能随时可用"}
          </Text>
        </View>
        {deviceControl ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="手机能力与授权"
            onPress={() => {
              Keyboard.dismiss();
              navigate({ name: "device_control" });
            }}
            style={({ pressed }) => ({
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? colors.bgRow : "transparent",
            })}
          >
            <ShieldIcon size={20} color={colors.text} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="模型与对话设置"
          disabled={busy || signingIn}
          onPress={() => {
            Keyboard.dismiss();
            setError("");
            setSettingsOpen(true);
          }}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent",
            opacity: busy || signingIn ? 0.45 : 1,
          })}
        >
          <GearIcon size={19} color={colors.textSecondary} />
        </Pressable>
      </View>

      {/* Slim 1-line Permission & Status Strip (replaces old half-screen info card) */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: metrics.space.sm,
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.xs + 2,
          backgroundColor: colors.bgElevated,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
        }}
      >
        <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary, flex: 1 })}>
          {deviceControl
            ? "仅操作手机本机已授权资源（日程 · 照片 · 短信草稿）"
            : "离线日程、短信草稿与已授权本机技能"}
        </Text>
        {deviceControl ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="管理手机能力与授权"
            onPress={() => navigate({ name: "device_control" })}
            hitSlop={8}
          >
            <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>权限管理 ›</Text>
          </Pressable>
        ) : null}
      </View>

      {logicalPending ? (
        <View
          style={{
            paddingHorizontal: metrics.space.lg,
            paddingVertical: metrics.space.sm,
            backgroundColor: colors.bgRow,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.warn })}>
            手机任务正在等待授权或结算，批准后由原任务继续；发送新消息将终止原目标。
          </Text>
        </View>
      ) : null}

      <KeyboardViewport>
        <MessageColumn>
        <ScrollView
          ref={scrollRef}
          onContentSizeChange={followIfNear} onLayout={followIfNear} scrollEventThrottle={64}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            followsLatest.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 95;
            setAway(!followsLatest.current);
          }}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}
        >
          {signingIn ? (
            <Card style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>
                {LOGIN_PHASE_LABELS[loginPhase]}
              </Text>
              <ActionButton label="取消" size="sm" onPress={() => void cancelSignIn()} />
            </Card>
          ) : null}

          {error ? (
            <Text
              accessibilityRole="alert"
              style={text(fonts.small, {
                color: colors.danger,
                backgroundColor: colors.dangerSoft,
                borderRadius: 10,
                padding: metrics.space.md,
              })}
            >
              {error}
            </Text>
          ) : null}

          {loaded && conversation.entries.length === 0 && !confirmation ? (
            <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center", gap: metrics.space.sm }}>
              <CardIconTile size={54} tone="accent">
                <SparkIcon size={24} color={colors.accent} />
              </CardIconTile>
              <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>本机助手</Text>
              <Hint style={{ textAlign: "center" }}>
                {cloudReady
                  ? "可直接安排本机日程、查询照片或发起多步云端理解。"
                  : "离线日程和快捷技能随时可用；如需多步云端理解，可在右上角设置连接模型。"}
              </Hint>
              {!cloudReady ? (
                <ActionButton
                  label="连接云端模型"
                  size="sm"
                  onPress={() => setSettingsOpen(true)}
                  style={{ marginTop: metrics.space.xs }}
                />
              ) : null}
            </View>
          ) : null}

          {conversation.entries.map((entry, index) => {
            if (entry.role === "action") {
              const statusKey = entry.status ?? "unknown";
              const Icon = statusKey === "failed" ? AlertCircleIcon : statusKey === "cancelled" ? CloseIcon
                : statusKey === "succeeded" ? SuccessIcon : statusKey === "opened" ? PhoneIcon
                  : statusKey === "unknown" ? QuestionCircleIcon : ClockIcon;
              return (
                <Card key={entry.id} style={{ gap: metrics.space.sm }}>
                  <View style={{ flexDirection: "row", gap: metrics.space.sm, alignItems: "center", justifyContent: "space-between" }}>
                    <Icon size={18} color={statusKey === "failed" ? colors.danger : statusKey === "succeeded" ? colors.online : colors.textSecondary} />
                    <Text style={text(fonts.small, { color: colors.text, weight: "600", flex: 1 })}>{entry.text}</Text>
                    <Badge label={ACTION_LABELS[statusKey] ?? statusKey} tone={ACTION_TONES[statusKey] ?? "idle"} />
                  </View>
                  {entry.detail ? (
                    <Text selectable style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>
                      {entry.detail}
                    </Text>
                  ) : null}
                </Card>
              );
            }
            if (entry.role === "user" || entry.role === "assistant") {
              return (
                <ChatReveal key={entry.id} enter={edge.fresh === entry.id}>
                <ChatMessageRow
                  item={{ id: entry.id, seq: index + 1, kind: entry.role, text: entry.text, time: 0 }}
                  assistantIdentity={localIdentity}
                  onCopyText={copyText}
                  runEdges={messageRunEdges(runRoles, index, false)}
                />
                </ChatReveal>
              );
            }
            const isError = entry.role === "error";
            return (
              <View
                key={entry.id}
                style={{
                  alignSelf: "stretch",
                  paddingHorizontal: metrics.space.md,
                  paddingVertical: metrics.space.sm,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: isError ? colors.danger : colors.border,
                  backgroundColor: isError ? colors.dangerSoft : colors.bgElevated,
                }}
              >
                <Text
                  selectable
                  style={text(fonts.small, { color: isError ? colors.danger : colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}
                >
                  {entry.text}
                </Text>
              </View>
            );
          })}

          {/* In-stream Local Action Confirmation Card (replaces abrupt center Modal) */}
          {confirmation !== null ? (
            <View onLayout={({ nativeEvent }) => { cardTop.current = nativeEvent.layout.y; }}>
            <Card accent style={{ gap: metrics.space.md }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                <CardIconTile size={34} tone="amber">
                  <AlertCircleIcon size={16} color={colors.warn} />
                </CardIconTile>
                <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>确认执行本机操作</Text>
                <Badge label="本机动作" tone="muted" />
              </View>
              <Text selectable style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.5) })}>
                {confirmation.summary}
              </Text>
              <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
                <ActionButton label="取消" icon={<CloseIcon color={colors.text} />} variant="secondary" onPress={() => confirmation.finish(false)} />
                <ActionButton label="允许" icon={<CheckIcon color={colors.invert} />} variant="primary" onPress={() => confirmation.finish(true)} />
              </View>
            </Card>
            <CardFocus pulse={focusPulse} />
            </View>
          ) : null}

          {busy ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>
              正在处理请求，点击右下角红色按钮可随时停止…
            </Text>
          ) : null}
        </ScrollView>
        {away && <ChatReveal enter style={{ alignSelf: "center" }}><ActionButton onPress={locateLatest}
          label={confirmation ? "待确认 ↓" : edge.unread ? "有新内容 ↓" : "回到最新"} /></ChatReveal>}

        <CodexComposer onFocusChange={setComposing}
          value={input}
          onChange={updateInput}
          onSend={() => void send()}
          onStop={busy || logicalPending ? () => void stop() : undefined}
          stopLabel="停止本机任务"
          onVoice={!busy && loaded && !speaking && speechState.availability !== "unavailable" ? () => void speechSession.start() : undefined}
          voiceBusy={speaking} voicePhase={speechState.phase} voiceLabel="语音听写"
          dock={speaking && <DictationBar phase={speechState.phase} session={speechSession} />}
          inputLabel="本机助手消息"
          sendLabel="发送"
          placeholder="例如：明天下午 3 点提醒我开会"
          disabled={busy || !loaded || speaking}
          canSend={canSend}
          sending={false}
          maxLength={16_000}
          bottomInset={Math.max(insets.bottom, metrics.space.sm)}
          accessory={
            logicalPending && !busy ? (
              <ActionButton
                label="发送新目标（将终止当前待定任务）"
                variant="secondary"
                size="sm"
                disabled={!canSend}
                onPress={() => void send()}
              />
            ) : undefined
          }
        />
        </MessageColumn>
      </KeyboardViewport>

      {/* Model & Conversation Settings Sheet */}
      <CodexSheet
        visible={settingsOpen}
        title="本机助手设置"
        bottomInset={insets.bottom}
        avoidKeyboard
        onClose={() => {
          if (settings) setDraft(settings);
          setApiKey("");
          setSettingsOpen(false);
          setError("");
        }}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>云端模型设置</Text>
          <CodexSegmented<ModelSource>
            value={draft.source}
            onChange={selectSource}
            accessibilityLabel="模型来源"
            options={[
              { value: "account", label: "账号登录" },
              { value: "deepseek", label: "API 密钥" },
              { value: "custom", label: "自定义" },
            ]}
          />
          {draft.source === "account" ? (
            <>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                在 DeepSeek 官方页面完成登录授权，凭证仅保存在本机，无需 API Key（实验性兼容接入）。
              </Text>
              <ActionButton
                label={signingIn ? "取消登录" : settings?.signedIn ? "退出 DeepSeek" : "前往 DeepSeek 官网登录"}
                variant="secondary"
                disabled={busy || saving}
                onPress={() => void (signingIn ? cancelSignIn() : settings?.signedIn ? signOut() : signIn())}
              />
            </>
          ) : (
            <>
              {draft.source === "custom" ? (
                <>
                  <CodexSegmented
                    value={draft.protocol}
                    onChange={protocol => setDraft(changeModelRoute(draft, { protocol }))}
                    accessibilityLabel="模型协议"
                    options={[
                      { value: "openai-chat", label: "OpenAI Chat" },
                      { value: "anthropic", label: "Anthropic" },
                    ]}
                  />
                  <TextInput
                    accessibilityLabel="模型服务地址"
                    value={draft.baseUrl}
                    onChangeText={baseUrl => setDraft(changeModelRoute(draft, { baseUrl }))}
                    placeholder="https://example.com/v1"
                    placeholderTextColor={colors.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={fieldStyle}
                  />
                </>
              ) : (
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                  使用你自己的 DeepSeek API 密钥，凭证保存在本机安全存储。
                </Text>
              )}
              <TextInput
                accessibilityLabel="API Key"
                value={apiKey}
                onChangeText={setApiKey}
                placeholder={settings?.source === draft.source && settings.hasApiKey ? "已保存密钥；留空保留" : "输入此服务的 API Key"}
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                style={fieldStyle}
              />
            </>
          )}
          <TextInput
            accessibilityLabel="模型 ID"
            value={draft.model}
            onChangeText={model => setDraft(changeModelRoute(draft, { model }))}
            placeholder="模型 ID，例如 deepseek-flash"
            placeholderTextColor={colors.textTertiary}
            autoCapitalize="none"
            autoCorrect={false}
            style={fieldStyle}
          />
          {draft.source === "custom" ? (
            <View style={{ gap: metrics.space.sm }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                <View style={{ flex: 1 }}>
                  <Text style={text(fonts.small, { color: colors.text })}>当前模型路由支持图片</Text>
                </View>
                <CodexSwitch
                  accessibilityLabel="当前模型路由支持图片"
                  value={draft.inputModalities?.includes("image") === true}
                  disabled={saving || busy || signingIn}
                  onValueChange={supported =>
                    setDraft({ ...draft, inputModalities: supported ? ["text", "image"] : ["text"] })
                  }
                />
              </View>
              <Text style={text(fonts.tiny, { color: colors.textTertiary })}>
                仅在确认此服务地址、协议和模型 ID 支持图片输入时开启。更换任一项后会关闭；先保存新路由，再重新开启。
              </Text>
            </View>
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            <ActionButton
              label={saving ? "保存中…" : "保存"}
              variant="primary"
              disabled={busy || signingIn || saving}
              onPress={() => void save()}
            />
            {settings?.source === draft.source && settings.hasApiKey ? (
              <ActionButton
                label="移除密钥"
                variant="secondary"
                disabled={busy || saving || signingIn}
                onPress={() => void assistant?.clearApiKey().then(reload).catch(() => setError("移除密钥失败"))}
              />
            ) : null}
            {conversation.entries.length > 0 && !busy ? (
              <ActionButton label="清除对话" variant="danger" onPress={() => void clearConversation()} />
            ) : null}
          </View>
        </View>
      </CodexSheet>

      <ToastHost bottomOffset={insets.bottom + 84} />
    </View>
  );
}

/** Local actions sit inside an assistant run; error notices break it. */
function runRolesFor(entries: readonly { role: string }[]): MessageRunRole[] {
  return entries.map((entry) => entry.role === "assistant" || entry.role === "user" ? entry.role
    : entry.role === "action" ? "inside" : "break");
}
