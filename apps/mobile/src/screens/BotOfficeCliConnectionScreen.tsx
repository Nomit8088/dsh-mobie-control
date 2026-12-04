import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, AppState, Image, Linking, Modal } from "react-native";
import {
  BOT_CAP_OFFICE_CLI,
  BotError,
  isFeishuVerificationUrl,
  isOfficeCliQrPng,
  officeCliServices,
  type BotContextV1,
  type BotOfficeCliAttemptState,
  type BotOfficeCliConnection,
  type BotOfficeCliConnectionRequest,
  type FeishuReadService,
  type OfficeCliConnector,
  type OfficeCliService,
  type WecomReadService,
} from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./app-connections-model.ts";

const copy = {
  feishu: {
    title: "飞书",
    account: "飞书账号",
    connect: "连接飞书",
    reconnect: "重新授权飞书",
    save: "保存此 Bot 的飞书访问",
    revoke: "撤销此 Bot 的飞书访问",
    disconnect: "断开飞书",
    hint: "每个 Bot 单独保存飞书登录。授权地址和二维码只在这个页面显示。",
  },
  wecom: {
    title: "企业微信",
    account: "企业微信",
    connect: "连接企业微信",
    reconnect: "重新扫码",
    save: "保存此 Bot 的企业微信访问",
    revoke: "撤销此 Bot 的企业微信访问",
    disconnect: "断开企业微信",
    hint: "用企业微信扫描二维码。二维码只在这个页面显示，不会写入聊天记录。",
  },
} as const;

const services: Record<OfficeCliService, { name: string; description: string }> = {
  calendar: { name: "日历", description: "读取即将开始的日程" },
  docs: { name: "云文档", description: "按关键词搜索云空间文档，最多 30 个字" },
  doc: { name: "文档", description: "按关键词搜索文档，最多 30 个字" },
};

const attemptNotices: Record<BotOfficeCliAttemptState, string> = {
  pending: "尚未完成授权。请完成后再检查。",
  connected: "授权已完成。请保存此 Bot 的访问范围。",
  failed: "授权未完成，请重新连接。",
  expired: "授权请求已过期，请重新连接。",
  cancelled: "已取消本次授权。",
};

const noSubscription = () => () => {};

type Attempt = { id: string; scope: string; connector: OfficeCliConnector; services: readonly OfficeCliService[] };
type ConnectionView = { state: "loading" } | { state: "ready"; connection: BotOfficeCliConnection | null }
  | { state: "error"; message: string };

function officeError(error: unknown, fallback: string) {
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") return "此 Bot 节点尚未配置该连接，或当前账号没有连接器权限。";
    if (error.code === "office-cli/connection-conflict") return "连接已更新，请刷新后重新选择。";
    if (error.code === "transport/rate-limited") return "暂时不能发起新的授权，请稍后再试。";
  }
  return fallback;
}

export function BotOfficeCliConnectionScreen({ store, target, connector, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  connector: OfficeCliConnector;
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
  const enabled = context?.officeCli?.[connector] === true && context.negotiatedCaps.includes(BOT_CAP_OFFICE_CLI);
  const text = copy[connector];

  if (store && context && scope && enabled) {
    return <OfficePage key={context.leaseId} store={store} context={context} target={target} connector={connector}
      isCurrent={isCurrent} attempt={attempt?.scope === scope ? attempt : null}
      setAttempt={value => setAttempt(value && { ...value, scope })} onClose={onClose} />;
  }
  return <OfficeLayout title={text.title} target={target} onClose={onClose}>
    <Hint accessibilityLiveRegion="polite">{context ? "此 Bot 节点尚未配置该连接，或需要升级。" : "请连接此 Bot 后管理授权。"}</Hint>
  </OfficeLayout>;
}

function OfficeLayout({ title, target, trailing, children, onClose }: {
  title: string;
  target: ConnectionBotTarget;
  trailing?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <ManagementPage title={title} onBack={onClose} trailing={trailing} columns={false}>
      <ManagementGroup>
        <ManagementRow label="当前 Bot" value={target.displayName} />
      </ManagementGroup>
      {children}
    </ManagementPage>
  </Modal>;
}

function OfficePage({ store, context, target, connector, isCurrent, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  target: ConnectionBotTarget;
  connector: OfficeCliConnector;
  isCurrent: () => boolean;
  attempt: Attempt | null;
  setAttempt: (value: Omit<Attempt, "scope"> | null) => void;
  onClose: () => void;
}) {
  const text = copy[connector];
  const { busy, notice, run } = usePlatformAction(context);
  const [view, setView] = useState<ConnectionView>({ state: "loading" });
  const [challenge, setChallenge] = useState<{ url?: string; qr?: string }>({});
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = useCallback((signal: AbortSignal) => mounted.current && !signal.aborted
    && isCurrent() && store.isCurrentOfficeCliConnection(context), [context, isCurrent, store]);
  const request = useCallback(async (input: BotOfficeCliConnectionRequest, signal: AbortSignal) => {
    if (!current(signal)) return;
    const result = await store.officeCliConnection(context, input, signal);
    if (current(signal)) return result;
  }, [context, current, store]);

  const readView = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await request({ action: "view", connector }, signal);
      if (result?.action === "view") {
        setView({ state: "ready", connection: result.connection });
        return result.connection;
      }
    } catch (error) {
      if (current(signal)) setView({ state: "error", message: officeError(error, "无法读取连接，请刷新。") });
    }
  }, [connector, current, request]);

  const settle = useCallback((action: "status" | "cancel") => {
    if (!attempt) return;
    run(async signal => {
      try {
        const result = await request({ action, attemptId: attempt.id }, signal);
        if (!result || !("state" in result)) return;
        if (result.state === "pending") return attemptNotices.pending;
        setAttempt(null);
        setChallenge({});
        await readView(signal);
        return attemptNotices[result.state];
      } catch (error) {
        if (current(signal)) return officeError(error, "无法检查授权，请重试。");
      }
    });
  }, [attempt, current, readView, request, run, setAttempt]);

  const refresh = useCallback(() => {
    if (attempt) settle("status");
    else run(async signal => { await readView(signal); });
  }, [attempt, readView, run, settle]);

  useEffect(() => {
    const previous = { current: AppState.currentState };
    const subscription = AppState.addEventListener("change", next => {
      if (next === "active" && previous.current !== "active") refresh();
      previous.current = next;
    });
    return () => subscription.remove();
  }, [refresh]);
  useEffect(() => { run(async signal => { await readView(signal); }); }, [readView, run]);

  function start(chosen: readonly OfficeCliService[]) {
    if (attempt || !chosen.length) return;
    run(async signal => {
      try {
        const input = connector === "feishu"
          ? { action: "start" as const, connector, services: chosen.filter((item): item is FeishuReadService => item !== "doc") }
          : { action: "start" as const, connector, services: chosen.filter((item): item is WecomReadService => item === "doc") };
        if (!input.services.length) return;
        const result = await request(input, signal);
        if (result?.action !== "start" || !current(signal)) return;
        if (result.challenge.kind === "url" && !isFeishuVerificationUrl(result.challenge.url)) return "节点返回的授权地址无效。";
        if (result.challenge.kind === "qr" && !isOfficeCliQrPng(result.challenge.qrPngBase64)) return "节点返回的二维码无效。";
        if (result.challenge.kind === "url" && result.challenge.qrPngBase64 && !isOfficeCliQrPng(result.challenge.qrPngBase64)) {
          return "节点返回的二维码无效。";
        }
        setAttempt({ id: result.attemptId, connector, services: input.services });
        setChallenge({
          ...(result.challenge.kind === "url" ? { url: result.challenge.url } : {}),
          ...(result.challenge.kind === "qr" ? { qr: result.challenge.qrPngBase64 }
            : result.challenge.qrPngBase64 ? { qr: result.challenge.qrPngBase64 } : {}),
        });
        if (result.challenge.kind === "url" && AppState.currentState === "active") {
          try { await Linking.openURL(result.challenge.url); } catch { return "无法打开授权页面。请使用页面上的二维码或链接。"; }
        }
      } catch (error) {
        if (current(signal)) return officeError(error, "无法发起授权，请重试。");
      }
    });
  }

  function update(input: Extract<BotOfficeCliConnectionRequest, { action: "grant" | "disconnect" }>) {
    run(async signal => {
      try {
        const result = await request(input, signal);
        if (!result || !("connection" in result)) return;
        setView({ state: "ready", connection: result.connection });
        if (input.action === "disconnect") return "已断开连接，本机登录目录已删除。";
        return input.services.length ? "已保存此 Bot 的访问范围。" : "已撤销此 Bot 的访问。";
      } catch (error) {
        if (current(signal)) setView({ state: "error", message: officeError(error, "无法确认权限变更，请刷新核对。") });
      }
    });
  }

  return <OfficeLayout title={text.title} target={target} onClose={onClose}
    trailing={<ActionButton label="刷新" size="sm" disabled={busy} onPress={refresh} />}>
    {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}
    {attempt ? <ManagementGroup title="等待授权">
      {challenge.url ? <ManagementRow label="打开授权页面" disabled={busy} onPress={() => { void Linking.openURL(challenge.url!); }} /> : null}
      {challenge.qr ? <Image accessibilityLabel="登录二维码" source={{ uri: `data:image/png;base64,${challenge.qr}` }}
        style={{ width: 180, height: 180, alignSelf: "center" }} /> : null}
      <ManagementRow label="检查授权结果" disabled={busy} onPress={() => settle("status")} />
      <ManagementRow label="取消本次授权" disabled={busy} onPress={() => settle("cancel")} />
    </ManagementGroup> : null}
    {view.state === "loading" && !attempt ? <Hint accessibilityLiveRegion="polite">正在读取连接…</Hint> : null}
    {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}
    {view.state === "ready" ? <OfficePermissions key={view.connection?.revision ?? "disconnected"} connection={view.connection}
      connector={connector} target={target} start={start} update={update} disabled={busy || !!attempt} /> : null}
  </OfficeLayout>;
}

function OfficePermissions({ connection, connector, target, disabled, start, update }: {
  connection: BotOfficeCliConnection | null;
  connector: OfficeCliConnector;
  target: ConnectionBotTarget;
  disabled: boolean;
  start: (chosen: readonly OfficeCliService[]) => void;
  update: (input: Extract<BotOfficeCliConnectionRequest, { action: "grant" | "disconnect" }>) => void;
}) {
  const text = copy[connector];
  const catalog = officeCliServices(connector);
  const granted = connection?.grantedServices ?? [];
  const approved = connection?.services ?? [];
  const [chosen, setChosen] = useState<readonly OfficeCliService[]>(approved.length ? approved : catalog);
  const [draft, setDraft] = useState<readonly OfficeCliService[]>(granted);
  const edit = (items: readonly OfficeCliService[], service: OfficeCliService, checked: boolean) =>
    catalog.filter(item => item === service ? checked : items.includes(item));
  const canGrant = connection?.state === "connected";
  const grantChanged = draft.length !== granted.length || draft.some(service => !granted.includes(service));

  function revoke() {
    if (!connection) return;
    Alert.alert(`撤销这只 Bot 的${text.title}访问？`, `将移除「${target.displayName}」的读取权限。登录仍保留，直到断开。`, [
      { text: "取消", style: "cancel" },
      { text: "撤销授权", style: "destructive", onPress: () => update({ action: "grant", connector, revision: connection.revision, services: [] }) },
    ]);
  }

  function disconnect() {
    if (!connection) return;
    Alert.alert(`断开${text.title}？`, "将删除这只 Bot 在节点上的登录目录。其他 Bot 的登录不受影响。", [
      { text: "取消", style: "cancel" },
      { text: "断开", style: "destructive", onPress: () => update({ action: "disconnect", connector, revision: connection.revision }) },
    ]);
  }

  return <>
    <ManagementGroup title={text.account} hint={text.hint}>
      <ManagementRow label={connection?.label ?? "未连接"} value={connection ? (canGrant ? "已连接" : "需重新授权") : undefined} />
    </ManagementGroup>
    <ManagementGroup title="请求的只读范围">
      {catalog.map(service => <ManagementRow key={service} label={services[service].name} subtitle={services[service].description}
        value={approved.includes(service) ? "已登录" : <CodexSwitch accessibilityLabel={`请求 ${services[service].name}`}
          value={chosen.includes(service)} disabled={disabled} onValueChange={checked => setChosen(items => edit(items, service, checked))} />} />)}
    </ManagementGroup>
    <ActionButton label={connection ? text.reconnect : text.connect} variant="primary" disabled={disabled || !chosen.length}
      onPress={() => start(chosen)} />
    {connection ? <>
      <ManagementGroup title="此 Bot 的访问权限" hint={canGrant ? "保存后，交互对话才能读取选中的范围。" : "重新授权后可修改访问范围。"}>
        {approved.length ? approved.map(service => <ManagementRow key={service} label={services[service].name}
          value={<CodexSwitch accessibilityLabel={`允许此 Bot 读取 ${services[service].name}`} value={draft.includes(service)}
            disabled={disabled || !canGrant} onValueChange={checked => setDraft(items => edit(items, service, checked))} />} />)
          : <ManagementRow label="还没有可用的只读范围" />}
      </ManagementGroup>
      {canGrant && approved.length ? <ActionButton label={text.save} variant="primary"
        disabled={disabled || !grantChanged} onPress={() => update({ action: "grant", connector, revision: connection.revision, services: draft })} /> : null}
      {granted.length ? <ActionButton label={text.revoke} variant="danger" disabled={disabled} onPress={revoke} /> : null}
      <ActionButton label={text.disconnect} variant="danger" disabled={disabled} onPress={disconnect} />
    </> : null}
  </>;
}

