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
import { GlobeIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { useCodexColors } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";

const services = {
  gmail: { name: "Gmail", description: "读取、搜索、发送邮件与创建草稿" },
  calendar: { name: "Google Calendar", description: "读取、创建、修改与删除主日历日程" },
  drive: { name: "Google Drive", description: "搜索、读取、创建与更新云端硬盘文档" },
} satisfies Record<BotGoogleService, { name: string; description: string }>;

const unavailable = "此 Bot 节点尚未配置 Google OAuth 或需要升级。";
const attemptNotices: Record<BotGoogleAttemptState, string> = {
  pending: "Google 尚未完成授权。请在浏览器完成后返回检查。",
  connected: "Google 授权已完成，已自动对此账号的 Bot 启用。",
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
    if (error.code === "google/connection-conflict") return "Google 连接已更新，请刷新后重试。";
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
    <Hint accessibilityLiveRegion="polite">{context ? unavailable : `请先连接「${target.displayName}」后再管理 Google。`}</Hint>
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
  const colors = useCodexColors();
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
          return "Google 只批准了部分服务，已批准的服务已自动启用。";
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
        return input.services.length ? `已更新「${target.displayName}」的 Google 访问服务。` : `已为「${target.displayName}」停用 Google 访问。`;
      } catch (error) {
        if (!current(signal)) return;
        setView({ state: "error", message: googleError(error, "无法确认 Google 权限变更，请刷新核对。") });
      }
    });
  }

  return <GoogleLayout target={target} onClose={onClose}
    trailing={<ActionButton label="刷新" size="sm" disabled={busy} onPress={refresh} />}>
    <ManagementHero title="Google" subtitle="读写 Gmail、Calendar 和 Drive"
      leading={<ManagementTile><GlobeIcon size={18} color={colors.textSecondary} /></ManagementTile>} />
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
  const [chosen, setChosen] = useState<readonly BotGoogleService[]>(
    connection ? (approved.length ? approved : BOT_GOOGLE_SERVICES) : BOT_GOOGLE_SERVICES,
  );
  const edit = (items: readonly BotGoogleService[], service: BotGoogleService, checked: boolean) =>
    BOT_GOOGLE_SERVICES.filter(item => item === service ? checked : items.includes(item));
  const canUse = connection?.state === "connected";
  const botEnabled = granted.length > 0;
  const missingServices = BOT_GOOGLE_SERVICES.filter(service => !approved.includes(service));
  const canStart = !canUse || missingServices.length > 0;

  function disconnect() {
    if (!connection) return;
    Alert.alert("断开 Google 账号？", `将断开 ${connection.email}，并撤销当前账号在此节点上的所有 Bot 对此 Google 账号的访问。`, [
      { text: "取消", style: "cancel" },
      { text: "断开", style: "destructive", onPress: () => update({ action: "disconnect", revision: connection.revision }) },
    ]);
  }

  return <>
    <ManagementGroup title="Google 账号"
      hint="当前账号在此节点可连接一个 Google 账号，连接后自动对所有 Bot 生效。更换账号前请先断开。">
      <ManagementRow label={connection?.email ?? "未连接"} value={connection ? (canUse ? "已连接" : "需重新授权") : undefined} />
      {connection && approved.length > 0 ? (
        <ManagementRow
          label="在此 Bot 中启用"
          subtitle={canUse ? `开启后「${target.displayName}」可直接读写已授权的 Google 服务` : "重新授权 Google 后恢复可用"}
          value={
            <CodexSwitch
              accessibilityLabel="在此 Bot 中启用 Google"
              value={botEnabled}
              disabled={disabled || !canUse}
              onValueChange={checked => update({ action: "grant", revision: connection.revision, services: checked ? approved : [] })}
            />
          }
        />
      ) : null}
    </ManagementGroup>

    {!connection || canStart ? (
      <>
        <ManagementGroup title={connection ? "补充或重新授权服务" : "选择授权服务（读写）"}
          hint="默认勾选全部服务，授权完成后立即可用。">
          {BOT_GOOGLE_SERVICES.map(service => (
            <ManagementRow
              key={service}
              label={services[service].name}
              subtitle={services[service].description}
              value={
                canUse && approved.includes(service) ? "已授权" : (
                  <CodexSwitch
                    accessibilityLabel={`请求 Google 授权 ${services[service].name}`}
                    value={chosen.includes(service)}
                    disabled={disabled}
                    onValueChange={checked => setChosen(items => edit(items, service, checked))}
                  />
                )
              }
            />
          ))}
        </ManagementGroup>
        <ActionButton
          label={connection ? (canUse ? "添加 Google 服务" : "重新授权 Google") : "连接 Google"}
          variant="primary"
          disabled={disabled || !chosen.length || (canUse && chosen.every(service => approved.includes(service)))}
          onPress={() => start(chosen)}
        />
      </>
    ) : null}

    {connection ? <>
      <ManagementGroup title={`「${target.displayName}」启用的服务`}
        hint={canUse ? "可单独关闭某项服务，开关变更立即生效。" : "重新授权 Google 后可修改此 Bot 的服务开关。"}>
        {approved.length ? approved.map(service => (
          <ManagementRow
            key={service}
            label={services[service].name}
            subtitle={services[service].description}
            value={
              <CodexSwitch
                accessibilityLabel={`允许此 Bot 访问 ${services[service].name}`}
                value={granted.includes(service)}
                disabled={disabled || !canUse}
                onValueChange={checked => update({
                  action: "grant",
                  revision: connection.revision,
                  services: edit(granted, service, checked),
                })}
              />
            }
          />
        )) : <ManagementRow label="Google 尚未批准可用服务" />}
      </ManagementGroup>
      <ActionButton label="断开 Google 账号" variant="danger" disabled={disabled} onPress={disconnect} />
    </> : null}
  </>;
}
