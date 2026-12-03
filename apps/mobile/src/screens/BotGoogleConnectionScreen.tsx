import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, AppState, Linking, Modal } from "react-native";
import {
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_GOOGLE_SERVICES,
  BotError,
  isBotGoogleAuthorizationUrl,
  type BotContextV1,
  type BotGoogleAttemptState,
  type BotGoogleConnection,
  type BotGoogleConnectionRequest,
  type BotGoogleService,
} from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./app-connections-model.ts";

const services = {
  gmail: { name: "Gmail", description: "搜索和读取整个邮箱中的邮件" },
  calendar: { name: "Google Calendar", description: "读取主日历中的日程" },
  drive: { name: "Google Drive", description: "搜索账号可访问的云端硬盘文件，读取支持的文档和纯文本" },
} satisfies Record<BotGoogleService, { name: string; description: string }>;

const unavailable = "此 Bot 节点尚未配置 Google 或需要升级。";
const attemptNotices: Record<BotGoogleAttemptState, string> = {
  pending: "Google 尚未完成授权。请在浏览器完成后再次检查。",
  connected: "Google 授权已完成。",
  failed: "Google 授权未完成，请重新连接。",
  expired: "授权请求已过期，请重新连接。",
  cancelled: "已取消本次 Google 授权。",
};

const noSubscription = () => () => {};

type Attempt = { id: string; scope: string; services: readonly BotGoogleService[] };

type ConnectionView = { state: "loading" } | { state: "ready"; connection: BotGoogleConnection | null }
  | { state: "error"; message: string };

function googleError(error: unknown, fallback: string) {
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") return unavailable;
    if (error.code === "google/connection-conflict") return "Google 连接已更新，请刷新后重新选择。";
    if (error.code === "transport/rate-limited") return "此节点目前无法发起新的 Google 授权，请稍后重试。";
  }
  return fallback;
}

export function BotGoogleConnectionScreen({ store, target, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const getContext = useCallback(() => {
    const active = store?.getSnapshot().active;
    return active?.nodeId === target.nodeId && active.botId === target.botId && active.connectionState === "connected"
      ? active.context : null;
  }, [store, target.botId, target.nodeId]);
  const context = useSyncExternalStore(store?.subscribe ?? noSubscription, getContext);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  // A browser round trip may replace the socket. Keep the attempt only for its original authorization scope.
  const scope = context ? JSON.stringify([context.registrationId, context.authEpoch.account, context.authEpoch.node,
    context.authEpoch.registration, context.authEpoch.botGrant]) : null;
  useEffect(() => {
    if (scope && attempt && attempt.scope !== scope) setAttempt(null);
  }, [attempt, scope]);

  if (store && context && scope && context.googleConnection === true && context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION)) {
    return <GoogleConnectionPage key={context.leaseId} store={store} context={context} target={target} isCurrent={isCurrent}
      attempt={attempt?.scope === scope ? attempt : null}
      setAttempt={value => setAttempt(value && { ...value, scope })} onClose={onClose} />;
  }
  return <GoogleLayout target={target} onClose={onClose}>
    <Hint accessibilityLiveRegion="polite">{context ? unavailable : "请连接此 Bot 后管理 Google。"}</Hint>
  </GoogleLayout>;
}

function GoogleLayout({ target, trailing, children, onClose }: {
  target: ConnectionBotTarget;
  trailing?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <ManagementPage title="Google" onBack={onClose} trailing={trailing} columns={false}>
      <ManagementGroup>
        <ManagementRow label="当前 Bot" value={target.displayName} />
      </ManagementGroup>
      {children}
    </ManagementPage>
  </Modal>;
}

function GoogleConnectionPage({ store, context, target, isCurrent, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  target: ConnectionBotTarget;
  isCurrent: () => boolean;
  attempt: Attempt | null;
  setAttempt: (value: Omit<Attempt, "scope"> | null) => void;
  onClose: () => void;
}) {
  const { busy, notice, run } = usePlatformAction(context);
  const [view, setView] = useState<ConnectionView>({ state: "loading" });
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledPass = useRef(-1);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = useCallback((signal: AbortSignal) => mounted.current && !signal.aborted
    && isCurrent() && store.isCurrentGoogleConnection(context), [context, isCurrent, store]);
  const request = useCallback(async (input: BotGoogleConnectionRequest, signal: AbortSignal) => {
    if (!current(signal)) return;
    const result = await store.googleConnection(context, input, signal);
    if (current(signal)) return result;
  }, [context, current, store]);

  const readView = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await request({ action: "view" }, signal);
      if (result?.action === "view") {
        setView({ state: "ready", connection: result.connection });
        return result.connection;
      }
    } catch (error) {
      if (current(signal)) setView({ state: "error", message: googleError(error, "无法读取 Google 连接，请刷新。") });
    }
  }, [current, request]);

  const settleAttempt = useCallback((action: "status" | "cancel") => {
    if (!attempt) return;
    run(async signal => {
      try {
        const result = await request({ action, attemptId: attempt.id }, signal);
        if (!result || !("state" in result)) return;
        if (result.state === "pending") return attemptNotices.pending;
        setAttempt(null);
        const connection = await readView(signal);
        if (!current(signal)) return;
        if (result.state === "connected" && connection && attempt.services.some(service => !connection.services.includes(service))) {
          return "Google 只批准了部分服务。你可以为此 Bot 保存已批准的权限。";
        }
        return attemptNotices[result.state];
      } catch (error) {
        if (current(signal)) return googleError(error, action === "cancel" ? "无法取消 Google 授权，请重试。" : "无法检查 Google 授权，请重试。");
      }
    });
  }, [attempt, current, readView, request, run, setAttempt]);

  const refresh = useCallback(() => {
    if (attempt) settleAttempt("status");
    else run(async signal => { await readView(signal); });
  }, [attempt, readView, run, settleAttempt]);

  useEffect(() => {
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener("change", next => {
      if (next === "active" && previous !== "active") setForegroundPass(pass => pass + 1);
      previous = next;
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!busy && handledPass.current !== foregroundPass) {
      handledPass.current = foregroundPass;
      refresh();
    }
  }, [busy, foregroundPass, refresh]);

  function start(chosen: readonly BotGoogleService[]) {
    if (attempt || !chosen.length) return;
    run(async signal => {
      try {
        const result = await request({ action: "start", services: chosen }, signal);
        if (result?.action !== "start" || !current(signal)) return;
        if (!isBotGoogleAuthorizationUrl(result.authorizationUrl)) return "节点返回的 Google 授权链接无效。";
        setAttempt({ id: result.attemptId, services: chosen });
        if (AppState.currentState !== "active") return "请取消本次授权，然后在 Cetus 前台重试。";
        try {
          await Linking.openURL(result.authorizationUrl);
        } catch {
          if (current(signal)) return "无法打开浏览器。请取消本次授权后重试。";
        }
      } catch (error) {
        if (current(signal)) return googleError(error, "无法发起 Google 授权，请重试。");
      }
    });
  }

  function update(input: Extract<BotGoogleConnectionRequest, { action: "grant" | "disconnect" }>) {
    run(async signal => {
      try {
        const result = await request(input, signal);
        if (!result || !("connection" in result)) return;
        setView({ state: "ready", connection: result.connection });
        if (input.action === "disconnect") return result.connection ? "Google 账号仍已连接，请刷新。" : "已断开 Google 账号。";
        if (!result.connection) return "Google 账号已断开。";
        return input.services.length ? "已保存此 Bot 的 Google 访问权限。" : "已撤销此 Bot 的 Google 访问权限。";
      } catch (error) {
        if (!current(signal)) return;
        setView({ state: "error", message: googleError(error, "无法确认 Google 权限变更，请刷新核对。") });
      }
    });
  }

  return <GoogleLayout target={target} onClose={onClose}
    trailing={<ActionButton label="刷新" size="sm" disabled={busy} onPress={refresh} />}>
    {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}
    {attempt ? <ManagementGroup title="浏览器授权">
      <ManagementRow label="正在等待 Google 授权" subtitle="在浏览器完成后返回 Cetus 检查结果。" />
      <ManagementRow label="检查授权结果" disabled={busy} onPress={() => settleAttempt("status")} />
      <ManagementRow label="取消本次授权" disabled={busy} onPress={() => settleAttempt("cancel")} />
    </ManagementGroup> : null}
    {view.state === "loading" && !attempt ? <Hint accessibilityLiveRegion="polite">正在读取 Google 连接…</Hint> : null}
    {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}
    {view.state === "ready" ? <GooglePermissions key={view.connection?.revision ?? "disconnected"} connection={view.connection}
      target={target} start={start} update={update} disabled={busy || !!attempt} /> : null}
  </GoogleLayout>;
}

function GooglePermissions({ connection, target, disabled, start, update }: {
  connection: BotGoogleConnection | null;
  target: ConnectionBotTarget;
  disabled: boolean;
  start: (chosen: readonly BotGoogleService[]) => void;
  update: (input: Extract<BotGoogleConnectionRequest, { action: "grant" | "disconnect" }>) => void;
}) {
  const granted = connection?.grantedServices ?? [];
  const approved = connection?.services ?? [];
  const [chosen, setChosen] = useState<readonly BotGoogleService[]>(approved);
  const [draft, setDraft] = useState<readonly BotGoogleService[]>(granted);
  const edit = (items: readonly BotGoogleService[], service: BotGoogleService, checked: boolean) =>
    BOT_GOOGLE_SERVICES.filter(item => item === service ? checked : items.includes(item));
  const canGrant = connection?.state === "connected";
  const canStart = !canGrant || approved.length < BOT_GOOGLE_SERVICES.length;
  const grantChanged = draft.length !== granted.length || draft.some(service => !granted.includes(service));

  function revoke() {
    if (!connection) return;
    Alert.alert("撤销这只 Bot 的 Google 访问？", `将移除「${target.displayName}」的全部 Google 权限。此节点上其他 Bot 的授权继续有效。`, [
      { text: "取消", style: "cancel" },
      { text: "撤销授权", style: "destructive", onPress: () => update({ action: "grant", revision: connection.revision, services: [] }) },
    ]);
  }

  function disconnect() {
    if (!connection) return;
    Alert.alert("断开 Google 账号？", `将断开 ${connection.email}，并撤销当前 Cetus 账号在此节点上的所有 Bot 对此 Google 账号的访问。`, [
      { text: "取消", style: "cancel" },
      { text: "断开", style: "destructive", onPress: () => update({ action: "disconnect", revision: connection.revision }) },
    ]);
  }

  return <>
    <ManagementGroup title="Google 账号" hint="每个 Cetus 账号在此节点可连接一个 Google 账号。更换账号前请先断开。">
      <ManagementRow label={connection?.email ?? "未连接"} value={connection ? (canGrant ? "已连接" : "需重新授权") : undefined} />
    </ManagementGroup>
    <ManagementGroup title="Google 账号权限（只读）"
      hint="选择要向 Google 请求的服务。Google 可能只批准部分服务，完成后可单独为此 Bot 保存访问权限。">
      {BOT_GOOGLE_SERVICES.map(service => <ManagementRow key={service} label={services[service].name} subtitle={services[service].description}
        value={approved.includes(service) ? "已授权" : <CodexSwitch accessibilityLabel={`请求 Google 授权 ${services[service].name}`}
          value={chosen.includes(service)} disabled={disabled} onValueChange={checked => setChosen(items => edit(items, service, checked))} />} />)}
    </ManagementGroup>
    {canStart ? <ActionButton label={connection ? (canGrant ? "添加 Google 服务" : "重新授权 Google") : "连接 Google"}
      variant="primary" disabled={disabled || !chosen.length || (canGrant && chosen.length === approved.length)} onPress={() => start(chosen)} /> : null}
    {connection ? <>
      <ManagementGroup title="此 Bot 的访问权限" hint={canGrant ? "保存后，此 Bot 可只读访问选中的服务。" : "重新授权 Google 后可修改此 Bot 的访问范围。"}>
        {approved.length ? approved.map(service => <ManagementRow key={service} label={services[service].name}
          value={<CodexSwitch accessibilityLabel={`允许此 Bot 访问 ${services[service].name}`} value={draft.includes(service)}
            disabled={disabled || !canGrant} onValueChange={checked => setDraft(items => edit(items, service, checked))} />} />)
          : <ManagementRow label="Google 尚未批准可用服务" />}
      </ManagementGroup>
      {canGrant && approved.length ? <ActionButton label="保存此 Bot 的访问权限" variant="primary"
        disabled={disabled || !grantChanged || !draft.length} onPress={() => update({ action: "grant", revision: connection.revision, services: draft })} /> : null}
      {granted.length ? <ActionButton label="撤销此 Bot 的访问" variant="danger" disabled={disabled} onPress={revoke} /> : null}
      <ActionButton label="断开 Google 账号" variant="danger" disabled={disabled} onPress={disconnect} />
    </> : null}
  </>;
}
