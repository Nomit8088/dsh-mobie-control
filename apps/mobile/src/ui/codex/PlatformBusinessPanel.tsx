import { CAP_PLATFORM_SESSION_ACCESS, CAP_WORKSPACE_LIST, type QuestionItem } from "@dsh-mobile/protocol";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { Directory } from "expo-file-system";
import { WebView } from "react-native-webview";
import { createChatReducer } from "../../chat/index.ts";
import { messageText } from "../../chat/message-quote.ts";
import { encodeBase64, previewMode, shouldStartPreviewNavigation } from "../../preview/model.ts";
import { buildViewerDocument } from "../../preview/viewer/document.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import { visiblePlatformSessions, type PlatformBusinessState, type PlatformBusinessStore } from "../../store/platform-business.ts";
import { pendingCardFromQuestion } from "../../store/logic.ts";
import { PendingCardView } from "../components/PendingCardView.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function PlatformBusinessPanel({ business }: { business: PlatformBusinessStore }) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  if (state.active === null) return null;
  return <ConnectedPanel key={JSON.stringify(state.active)} business={business} state={state} />;
}

function failureLabel(error: unknown, fallback: string): string {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "resource/not-found": return "此会话已不可用，可能已失去访问权限";
    case "permission/denied": return "当前账号不再有权执行此操作";
    case "revision/conflict": return "共享设置已变更。请重新读取后再编辑";
    case "authority/unavailable": return "平台中心或授权服务暂不可用，未能确认操作";
    case "operation/conflict": return "操作发生冲突，请刷新并核对当前状态";
    case "operation/unknown":
    case "transport/request-timeout": return "未能确认操作结果。请先刷新并核对，避免重复提交";
    case "request/invalid": return "请检查账号 ID，移除重复项或会话所有者";
    default: return fallback;
  }
}

function useAction(current: () => boolean) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  function run(action: () => Promise<string | void>, fallback = "暂时无法读取平台业务数据") {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    void action().then((result) => {
      if (result && current()) setNotice(result);
    }).catch((error: unknown) => {
      if (current()) setNotice(failureLabel(error, fallback));
    }).finally(() => {
      pending.current = false;
      if (current()) setBusy(false);
    });
  }
  return { busy, notice, run };
}

function Button({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
    style={{ minHeight: 44, justifyContent: "center", opacity: disabled ? 0.5 : 1 }}>
    <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{label}</Text>
  </Pressable>;
}

function ConnectedPanel({ business, state }: { business: PlatformBusinessStore; state: PlatformBusinessState }) {
  const colors = useCodexColors();
  const current = () => business.getSnapshot().active === state.active;
  const { busy, notice, run } = useAction(current);
  const [draft, setDraft] = useState<{ workspaceId: string | null; text: string; submitted: boolean } | null>(null);
  const visible = visiblePlatformSessions(state);
  const canOpen = state.caps.includes("session/history") || state.caps.includes("session/subscribe");
  const canDraft = canOpen && state.caps.includes("session/list") && state.caps.includes("session/send");
  const refresh = async () => {
    await business.loadCapabilities();
    if (current()) await business.listSessions();
    if (current()) await Promise.all([business.refreshPending(), business.subscribeNotifications()]);
  };
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    run(refresh);
  }, [business]);

  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <View style={{ gap: metrics.space.sm }}>
    <Text accessibilityLiveRegion="polite" style={muted}>{state.mode === "shared" ? "共享实例已连接" : "独享实例已连接"}</Text>
    <Button label="刷新平台会话" disabled={busy} onPress={() => run(refresh)} />
    {state.workspaces && <>
      <Text style={muted}>工作区（只读） · {state.workspaces.length} 个</Text>
      <Button label="全部会话" disabled={busy || state.workspaceId === null} onPress={() => { setDraft(null); business.selectWorkspace(null); }} />
      {state.workspaces.map(({ workspaceId, title, sessionCount }) => <Button key={workspaceId}
        label={`${title || workspaceId} · ${sessionCount} 个可见会话`} disabled={busy || state.workspaceId === workspaceId}
        onPress={() => { setDraft(null); business.selectWorkspace(workspaceId); }} />)}
    </>}
    {state.canCreate && (!state.caps.includes(CAP_WORKSPACE_LIST) || state.workspaces !== null) && (draft && draft.workspaceId === state.workspaceId && canDraft ? <>
      <TextInput accessibilityLabel="平台新会话首条消息" placeholder="输入首条消息" placeholderTextColor={colors.textTertiary}
        multiline maxLength={4000} editable={!busy && !draft.submitted} value={draft.text}
        onChangeText={(value) => setDraft({ ...draft, text: value })} style={{ color: colors.text }} />
      <Button label="创建并发送" disabled={busy || draft.submitted || !draft.text.trim()} onPress={() => run(async () => {
        setDraft({ ...draft, submitted: true });
        await business.sendFirstMessage(draft.text);
        if (current()) setDraft(null);
        return "首条消息已加入发送队列";
      }, "首条消息未确认。请刷新并核对会话与消息，再决定是否重试。")} />
      <Button label="关闭草稿" disabled={busy} onPress={() => setDraft(null)} />
    </> : <Button label={state.workspaceId === null && state.workspaces ? "新建未分组会话" : "新建平台会话"} disabled={busy} onPress={() => {
      if (canDraft) {
        business.closeSelection();
        setDraft({ workspaceId: state.workspaceId, text: "", submitted: false });
        return;
      }
      run(async () => {
        const sessionId = await business.createSession();
        if (current()) await business.listSessions();
        if (current() && canOpen && visiblePlatformSessions(business.getSnapshot())?.some((row) => row.sessionId === sessionId)) await business.openHistory(sessionId);
        return "会话已创建";
      }, "未能确认创建结果。请先刷新会话，避免重复创建。");
    }} />)}
    {visible?.length === 0 && <Text style={muted}>没有可用会话</Text>}
    {visible?.map(({ sessionId, title }) => <Button key={sessionId} label={title || sessionId} disabled={busy || !canOpen || state.sessionId === sessionId}
      onPress={() => {
        setDraft(null);
        void business.openHistory(sessionId).catch(() => { /* Selection panel can refresh a failed load. */ });
      }} />)}
    {state.sessionId !== null && <SelectedSession key={state.sessionId} business={business} state={state} sessionId={state.sessionId} />}
    {state.accessLost && <Text accessibilityLiveRegion="polite" style={muted}>此会话的访问权限已失效</Text>}
    {(busy || notice !== "") && <Text accessibilityLiveRegion="polite" accessibilityState={{ busy }} style={muted}>{busy ? "操作提交中…" : notice}</Text>}
    <Button label="断开平台实例" onPress={() => business.disconnect()} />
  </View>;
}

function PlatformPdf({ file }: { file: NonNullable<PlatformBusinessState["fileBytes"]> }) {
  const colors = useCodexColors();
  const { tokens } = useTheme();
  const html = useMemo(() => buildViewerDocument({ mode: "pdf", name: file.name,
    base64: encodeBase64(file.bytes), nonce: randomUUID(), dark: tokens.scheme === "dark" }), [file, tokens.scheme]);
  return <View style={{ height: 480 }}>
    {Boolean(file.missingFonts?.length) && <Text style={text(metrics.font.small, { color: colors.warn })}>
      缺少字体，排版可能不同 · {file.missingFonts?.join("、")}
    </Text>}
    <WebView source={{ html, baseUrl: "https://preview.invalid/" }} style={{ flex: 1, backgroundColor: colors.bg }}
      originWhitelist={["*"]} javaScriptEnabled domStorageEnabled={false} allowFileAccess={false}
      allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={shouldStartPreviewNavigation} />
  </View>;
}

function SelectedSession({ business, state, sessionId }: { business: PlatformBusinessStore; state: PlatformBusinessState; sessionId: string }) {
  const colors = useCodexColors();
  const current = () => {
    const snapshot = business.getSnapshot();
    return snapshot.active === state.active && snapshot.sessionId === sessionId;
  };
  const { busy, notice, run } = useAction(current);
  const [draft, setDraft] = useState("");
  const [shareDraft, setShareDraft] = useState<{ value: string; revision: number } | null>(null);
  const [confirmFork, setConfirmFork] = useState(false);
  const [forkNotice, setForkNotice] = useState("");
  const [pendingApproval, setPendingApproval] = useState<PlatformBusinessState["pending"][number] | null>(null);
  const accessAvailable = state.caps.includes(CAP_PLATFORM_SESSION_ACCESS);
  const messages = useMemo(() => {
    if (state.history === null) return [];
    const reducer = createChatReducer(sessionId);
    const cursor = state.history.records.reduce((max, { event }) => Math.max(max, event.seq), 0);
    reducer.applySnapshot({ ...state.history, cursor, projections: {} }, sessionId);
    return reducer.getState().items.flatMap((item) => {
      const message = messageText(item);
      return message ? [{ ...message, seq: item.seq }] : [];
    });
  }, [state.history, sessionId]);
  useEffect(() => {
    if (!accessAvailable) return;
    run(async () => { await business.getSessionAccess(); });
  }, [accessAvailable, business, sessionId]);

  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const input = { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10 };
  return <View style={{ gap: metrics.space.sm }}>
    <Button label="关闭会话" onPress={() => business.closeSelection()} />
    {state.caps.includes("session/subscribe") ? <>
      <Text accessibilityLiveRegion="polite" style={muted}>{state.following ? "正在接收会话更新" : "会话更新未连接"}</Text>
      <Button label={state.following ? "重新同步会话" : "接收会话更新"} disabled={busy} onPress={() => run(() => business.followSession())} />
    </> : <Button label="刷新会话历史" disabled={busy} onPress={() => run(() => business.refreshHistory())} />}
    {state.history !== null && <>
      <Text style={muted}>最近的会话消息</Text>
      {messages.length === 0 && <Text style={muted}>这段历史没有可显示的文字消息</Text>}
      {messages.map(({ kind, text: value, truncated, seq }) => <Text selectable key={`${seq}:${kind}`} style={muted}>
        {kind === "user" ? "你" : "助手"} · {value}{truncated ? "（已截断）" : ""}
      </Text>)}
      {state.caps.includes("session/send") && <><TextInput accessibilityLabel="平台会话消息" placeholder="输入消息" placeholderTextColor={colors.textTertiary}
        editable={!busy} multiline maxLength={4000} value={draft} onChangeText={setDraft} style={input} />
      <Button label="发送到平台会话" disabled={busy || draft.trim().length === 0} onPress={() => run(async () => {
        await business.sendMessage(draft);
        setDraft("");
        return "消息已加入发送队列";
      }, "未收到发送确认。请先刷新会话，确认后再发送。")} /></>}
    </>}
    {state.caps.includes("session/stop") && <Button label="停止当前会话运行" disabled={busy} onPress={() => run(async () => {
      await business.stopSession();
      return "已请求停止";
    })} />}
    {accessAvailable && <>
      <Button label="刷新会话访问设置" disabled={busy} onPress={() => run(async () => {
        await business.getSessionAccess();
        setShareDraft(null);
      })} />
      {state.access && <>
        <Text style={muted}>所有者 · {state.access.ownerAccountId}</Text>
        {state.access.canManageSharing ? <>
          <Text style={muted}>当前共享账号 · {state.access.sharedWith.join("、") || "无"}</Text>
          <TextInput accessibilityLabel="共享账号 ID，每行一个" placeholder="每行输入一个账号 ID"
            placeholderTextColor={colors.textTertiary} editable={!busy} multiline maxLength={4096}
            value={shareDraft?.value ?? state.access.sharedWith.join("\n")}
            onChangeText={(value) => setShareDraft((draft) => ({ value, revision: draft?.revision ?? state.access!.accessRevision }))} style={input} />
          <Button label="保存共享设置" disabled={busy || shareDraft === null} onPress={() => {
            if (shareDraft === null) return;
            run(async () => {
              await business.setSessionAccess(shareDraft.value.split(/\r?\n/).map((id) => id.trim()).filter(Boolean), shareDraft.revision);
              setShareDraft(null);
              return "共享设置已生效";
            }, "未能确认共享设置。请刷新并核对当前访问设置。");
          }} />
        </> : <Text style={muted}>共享设置为只读</Text>}
      </>}
    </>}
    {state.canFork && <>
      {confirmFork ? <>
        <Text style={muted}>{state.mode === "shared"
          ? "你将拥有新的私有会话。它会复制源会话历史。即使你以后失去源会话的访问权限，复制的历史仍会保留。"
          : "分叉会新建一个会话，并复制源会话历史。"}</Text>
        <Button label="确认分叉" disabled={busy} onPress={() => run(async () => {
          setConfirmFork(false);
          setForkNotice("请先刷新会话并核对分叉结果，再决定是否重试");
          const fork = await business.forkSession(sessionId);
          if (!current()) return;
          await business.listSessions();
          if (current()) await business.openHistory(fork);
        }, "未能确认分叉结果。请刷新会话并核对，避免重复分叉。")} />
        <Button label="取消分叉" disabled={busy} onPress={() => setConfirmFork(false)} />
      </> : <Button label="分叉会话" disabled={busy} onPress={() => setConfirmFork(true)} />}
      {forkNotice !== "" && <Text style={muted}>{forkNotice}</Text>}
    </>}
    {state.pending.filter((item) => item.sessionId === sessionId).map((item) => item.kind === "question" ?
      <PendingCardView key={`question:${item.pendingId}`} compact
        card={pendingCardFromQuestion({ ...item, questions: item.questions as QuestionItem[], answerable: item.answerable && !busy })}
        onApprove={() => {}}
        onAnswer={(answers) => run(async () => {
          if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
          await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
          return "答复已提交";
        })} /> : <View key={`approval:${item.pendingId}`}>
      <Text style={muted}>{`待审批 · ${item.toolName}`}</Text>
      {item.kind === "approval" && item.answerable && <>
        {item.displayReason && <Text style={muted}>{item.displayReason}</Text>}
        {item.commandText && <Text style={muted}>{item.commandText}</Text>}
        {pendingApproval === item ? <>
          <Button label="确认允许一次" disabled={busy} onPress={() => run(async () => {
            if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
            await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "allowed-once" });
            setPendingApproval(null);
            return "审批已提交";
          })} />
          <Button label="取消" onPress={() => setPendingApproval(null)} />
        </> : <Button label="允许一次" disabled={busy} onPress={() => setPendingApproval(item)} />}
        <Button label="拒绝" disabled={busy} onPress={() => run(async () => {
          if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
          await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "rejected" });
          return "审批已提交";
        })} />
      </>}
    </View>)}
    {state.caps.includes("file") && <Button label="查看会话交付文件" disabled={busy} onPress={() => run(() => business.loadFiles())} />}
    {state.files?.length === 0 && <Text style={muted}>没有交付文件</Text>}
    {state.files?.map(({ seq, index, name, previewable, inWorkspace, kind, absent }) => {
      const available = inWorkspace && !absent;
      const mode = previewMode(name, kind);
      return <View key={`${seq}:${index}`}>
        <Text style={muted}>{name}</Text>
        {available && <>
          {previewable && kind === "text" && <Button label={`预览 ${name}`} disabled={busy} onPress={() => run(() => business.previewText({ seq, index }))} />}
          {(mode === "pdf" || (mode === "office" && state.caps.includes("file/preview"))) &&
            <Button label={`PDF 预览 ${name}`} disabled={busy} onPress={() => run(() => business.readFile({ seq, index }, "pdf"), "无法预览此 PDF")} />}
          <Button label={`下载 ${name}`} disabled={busy} onPress={() => run(async () => {
            await business.readFile({ seq, index }, "download");
            return "完整文件已下载，可以保存到手机";
          }, "无法下载此文件")} />
        </>}
      </View>;
    })}
    {state.preview && <View>
      <Text style={muted}>{state.preview.name}</Text>
      <Text selectable style={muted}>{state.preview.text}</Text>
    </View>}
    {state.fileBytes?.mode === "pdf" && <PlatformPdf file={state.fileBytes} />}
    {state.fileBytes?.mode === "download" && <Button label={`保存 ${state.fileBytes.name} 到手机`} disabled={busy} onPress={() => run(async () => {
      const download = state.fileBytes;
      if (!download) return;
      const directory = await Directory.pickDirectoryAsync();
      if (!current() || business.getSnapshot().fileBytes !== download) return;
      const name = download.name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
      if (!name.trim() || name === "." || name === "..") throw new Error("Invalid file name");
      const file = directory.createFile(name, "application/octet-stream");
      try { file.write(download.bytes); }
      catch (error) { if (file.exists) file.delete(); throw error; }
      return "已保存到选择的文件夹";
    }, "未保存文件")} />}
    {(state.preview || state.fileBytes) && <Button label="关闭文件" onPress={() => business.closeFile()} />}
    {(busy || notice !== "") && <Text accessibilityLiveRegion="polite" accessibilityState={{ busy }} style={muted}>{busy ? "操作提交中…" : notice}</Text>}
  </View>;
}
