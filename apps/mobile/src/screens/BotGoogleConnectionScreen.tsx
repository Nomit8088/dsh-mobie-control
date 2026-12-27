import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Linking, View } from "react-native";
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
import { ConnectorIcon, type ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { metrics } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import {
  ConnectorCardRow,
  ConnectorDetailHero,
  ConnectorHeaderPill,
  ConnectorInfoCard,
  ConnectorPage,
  ConnectorStatusBadge,
} from "./connector-ui.tsx";

const SERVICE_META = {
  gmail: {
    name: "Gmail",
    icon: "gmail" as ConnectorIconKind,
    description: "搜索、阅读、撰写与发送邮件",
  },
  drive: {
    name: "Google Drive",
    icon: "google-drive" as ConnectorIconKind,
    description: "搜索、读取、创建与更新云端文件",
  },
  calendar: {
    name: "Google Calendar",
    icon: "google-calendar" as ConnectorIconKind,
    description: "查看、创建、修改与删除主日历日程",
  },
} satisfies Record<BotGoogleService, { name: string; icon: ConnectorIconKind; description: string }>;

const DISPLAY_ORDER: readonly BotGoogleService[] = ["gmail", "drive", "calendar"];

const unavailable = "当前服务节点尚未配置 Google OAuth 客户端凭据，请联系节点管理员配置后启用。";
const attemptNotices: Record<BotGoogleAttemptState, string> = {
  pending: "Google 尚未完成授权。请在浏览器完成后返回检查。",
  connected: "Google 授权已完成，Gmail、Google Drive 与 Google Calendar 已对全部 Bot 生效。",
  failed: "Google 授权未完成，请重新连接。",
  expired: "授权请求已过期，请重新连接。",
  cancelled: "已取消本次 Google 授权。",
};

const noSubscription = () => () => {};

type Attempt = { id: string; scope: string; services: readonly BotGoogleService[] };
type ConnectionView =
  | { state: "loading" }
  | { state: "ready"; connection: BotGoogleConnection | null }
  | { state: "error"; message: string };

function googleError(error: unknown, fallback: string) {
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") return unavailable;
    if (error.code === "google/connection-conflict") return "Google 连接已更新，请刷新后重试。";
    if (error.code === "transport/rate-limited") return "此节点目前无法发起新的 Google 授权，请稍后重试。";
  }
  return fallback;
}

function heroMeta(focusService?: BotGoogleService): { title: string; icon: ConnectorIconKind; subtitle: string } {
  if (!focusService) {
    return {
      title: "Google",
      icon: "google",
      subtitle: "一次授权即可同时启用 Gmail、Google Drive 和 Google Calendar",
    };
  }
  const item = SERVICE_META[focusService];
  return {
    title: item.name,
    icon: item.icon,
    subtitle: `${item.description} · 一次授权同步启用全部 Google 服务`,
  };
}

export function BotGoogleConnectionScreen({ store, target, botName, focusService, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  botName?: string;
  focusService?: BotGoogleService;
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

  const hero = heroMeta(focusService);

  if (store && context && scope && context.googleConnection === true && context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION)) {
    return (
      <GoogleConnectionPage
        key={context.leaseId}
        store={store}
        context={context}
        botName={botName}
        hero={hero}
        isCurrent={isCurrent}
        attempt={attempt?.scope === scope ? attempt : null}
        setAttempt={value => setAttempt(value && { ...value, scope })}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title={hero.title} onBack={onClose}>
      <ConnectorDetailHero
        icon={hero.icon}
        title={hero.title}
        subtitle={hero.subtitle}
        statusLabel={context ? "节点未配置" : "服务未连接"}
        statusTone="muted"
        muted={!!context}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
          <Hint accessibilityLiveRegion="polite">
            {context ? unavailable : "正在连接账号服务，请稍候或返回重试管理 Google 连接。"}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function GoogleConnectionPage({ store, context, botName, hero, isCurrent, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  botName?: string;
  hero: { title: string; icon: ConnectorIconKind; subtitle: string };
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
    setView(prev => prev.state === "error" ? { state: "loading" } : prev);
    try {
      const result = await request({ action: "view" }, signal);
      if (result?.action === "view") {
        setView({ state: "ready", connection: result.connection });
        return result.connection;
      }
      if (current(signal)) setView({ state: "error", message: "未能核实 Google 连接，请重试。" });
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
          return "Google 只批准了部分服务，已批准的服务已自动生效。";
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

  function startAll() {
    if (attempt) return;
    const requested = BOT_GOOGLE_SERVICES;
    run(async signal => {
      try {
        const result = await request({ action: "start", services: requested }, signal);
        if (result?.action !== "start" || !current(signal)) return;
        if (!isBotGoogleAuthorizationUrl(result.authorizationUrl)) return "节点返回的 Google 授权链接无效。";
        setAttempt({ id: result.attemptId, services: requested });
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

  function disconnect(connection: BotGoogleConnection) {
    Alert.alert("断开 Google 账号？", `将断开 ${connection.email}，当前账号下的所有 Bot 都将停止访问 Gmail、Google Drive 与 Google Calendar。`, [
      { text: "取消", style: "cancel" },
      {
        text: "断开",
        style: "destructive",
        onPress: () => {
          run(async signal => {
            try {
              const result = await request({ action: "disconnect", revision: connection.revision }, signal);
              if (!result || !("connection" in result)) return;
              setView({ state: "ready", connection: result.connection });
              return result.connection ? "Google 账号仍已连接，请刷新。" : "已断开 Google 账号。";
            } catch (error) {
              if (!current(signal)) return;
              setView({ state: "error", message: googleError(error, "无法确认 Google 断开结果，请刷新核对。") });
            }
          });
        },
      },
    ]);
  }

  const connection = view.state === "ready" ? view.connection : null;
  const canUse = connection?.state === "connected";
  const approved = connection?.services ?? [];
  const missingServices = BOT_GOOGLE_SERVICES.filter(service => !approved.includes(service));
  const needsAuthAction = !connection || !canUse || missingServices.length > 0;

  const heroStatus = view.state === "loading"
    ? { label: "同步中…", tone: "muted" as const }
    : view.state === "error" ? { label: "读取失败", tone: "warn" as const }
    : !connection
      ? { label: "未连接", tone: "idle" as const }
      : canUse
        ? { label: "已连接", tone: "connected" as const }
        : { label: "需重新授权", tone: "warn" as const };

  return (
    <ConnectorPage
      title={hero.title}
      onBack={onClose}
      refreshing={busy}
      onRefresh={refresh}
      trailing={<ConnectorHeaderPill label={view.state === "error" ? "重试" : "刷新"} disabled={busy} onPress={refresh} />}
    >
      <ConnectorDetailHero
        icon={hero.icon}
        title={hero.title}
        subtitle={hero.subtitle}
        statusLabel={heroStatus.label}
        statusTone={heroStatus.tone}
      />

      {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}

      {attempt ? (
        <ConnectorInfoCard title="浏览器授权">
          <ConnectorCardRow label="正在等待 Google 授权" subtitle="请在浏览器完成登录后返回 Cetus 检查结果。" />
          <ConnectorCardRow label="检查授权结果" divider disabled={busy} onPress={() => settleAttempt("status")} />
          <ConnectorCardRow label="取消本次授权" divider disabled={busy} onPress={() => settleAttempt("cancel")} />
        </ConnectorInfoCard>
      ) : null}

      {view.state === "loading" && !attempt ? <Hint accessibilityLiveRegion="polite">正在读取 Google 连接…</Hint> : null}
      {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}

      {view.state === "ready" ? (
        <>
          <ConnectorInfoCard
            title="Google 账号"
            hint="凭据按当前账号加密保存，授权一次即可在全部 Bot 中共享使用。更换 Google 账号前请先断开。"
          >
            <ConnectorCardRow
              label={connection?.email ?? "未连接"}
              subtitle={connection ? (canUse ? "账号已连接" : "授权已失效，请重新连接") : "一次授权同时连接三项 Google Workspace 应用"}
              value={
                connection ? (
                  <ConnectorStatusBadge label={canUse ? "已连接" : "需重连"} tone={canUse ? "connected" : "warn"} />
                ) : undefined
              }
            />
          </ConnectorInfoCard>

          <ConnectorInfoCard title="包含的 Google 应用">
            {DISPLAY_ORDER.map((service, index) => {
              const meta = SERVICE_META[service];
              const isGranted = canUse && approved.includes(service);
              return (
                <ConnectorCardRow
                  key={service}
                  divider={index > 0}
                  leading={<ConnectorIcon kind={meta.icon} size={34} muted={!!connection && !isGranted} />}
                  label={meta.name}
                  subtitle={meta.description}
                  value={
                    connection ? (
                      <ConnectorStatusBadge
                        label={isGranted ? "已授权" : "未授权"}
                        tone={isGranted ? "connected" : "idle"}
                      />
                    ) : "读写权限"
                  }
                />
              );
            })}
          </ConnectorInfoCard>

          {botName && canUse ? approved.filter(service => !connection.grantedServices.includes(service)).map(service => (
            <ActionButton key={service} label={`为 ${botName} 启用 ${SERVICE_META[service].name}`} disabled={busy || !!attempt}
              onPress={() => run(async signal => {
                try {
                  const result = await request({ action: "grant", revision: connection.revision, services: [...connection.grantedServices, service] }, signal);
                  if (result?.action === "grant") setView({ state: "ready", connection: result.connection });
                } catch (error) {
                  if (current(signal)) return googleError(error, "无法启用，请刷新核对。");
                }
              })} />
          )) : null}
          {needsAuthAction ? (
            <ActionButton
              label={!connection ? "连接 Google" : canUse ? "补充授权剩余服务" : "重新授权 Google"}
              variant="primary"
              disabled={busy || !!attempt}
              onPress={startAll}
            />
          ) : null}

          {connection ? (
            <ActionButton
              label="断开 Google 账号"
              variant="danger"
              disabled={busy || !!attempt}
              onPress={() => disconnect(connection)}
            />
          ) : null}
        </>
      ) : null}
    </ConnectorPage>
  );
}
