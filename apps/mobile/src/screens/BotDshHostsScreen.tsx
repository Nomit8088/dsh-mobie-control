import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  BotError,
  type BotContextV1,
  type BotDshConnectionView,
  type BotDshHostsDirectory,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { BotStore } from "../store/bot-store.ts";
import { botDshGrantChange } from "../store/bot-dsh-view.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ConnectorInfoCard, ConnectorPage } from "./connector-ui.tsx";

export const BOT_DSH_HOSTS_TITLE = "DSH 开发主机";
const ONLINE_REFRESH_MS = 15_000;

export function BotDshHostsScreen({ client, initialDirectory, registrationId, bot, isCurrent, onUnavailable, onClose }: {
  client: PlatformAccountClient;
  initialDirectory: BotDshHostsDirectory;
  registrationId: string;
  bot?: { store: BotStore; context: BotContextV1; name: string };
  isCurrent: () => boolean;
  onUnavailable: () => void;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [directory, setDirectory] = useState<BotDshHostsDirectory | null>(initialDirectory);
  const [connection, setConnection] = useState<BotDshConnectionView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  const presence = useRef<AbortController | null>(null);
  const botStore = bot?.store;
  const context = bot?.context;
  const available = () => isCurrent() && (!context || botStore?.isCurrentDshConnection(context) === true);

  useEffect(() => {
    if (!botStore || !context) return;
    const store = botStore;
    const botContext = context;
    const refresh = async () => {
      if (!isCurrent() || !store.isCurrentDshConnection(botContext) || operation.current || presence.current) return;
      const controller = new AbortController();
      presence.current = controller;
      try {
        const result = await store.dshConnection(botContext, { action: "list" }, controller.signal);
        if (!controller.signal.aborted && isCurrent()) setConnection(result);
      } catch (cause) {
        if (controller.signal.aborted || !isCurrent()) return;
        setConnection(null);
        if (cause instanceof BotError && (cause.code === "permission/denied" || cause.code === "capability/unavailable")) {
          onUnavailable();
        }
      } finally {
        if (presence.current === controller) presence.current = null;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), ONLINE_REFRESH_MS);
    return () => {
      clearInterval(timer);
      presence.current?.abort();
      presence.current = null;
    };
  }, [botStore, context, isCurrent, onUnavailable]);

  useEffect(() => () => operation.current?.abort(), []);

  const run = async (perform: (signal: AbortSignal, current: () => boolean) => Promise<void>) => {
    if (operation.current || !available()) return;
    presence.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const current = () => !controller.signal.aborted && available();
    setBusy(true);
    setError(null);
    try {
      await perform(controller.signal, current);
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof BotError && (cause.code === "permission/denied" || cause.code === "capability/unavailable")) {
        onUnavailable();
      } else {
        setError("无法同步设置，请刷新后核对当前状态。");
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (current()) setBusy(false);
    }
  };

  const readDirectory = async (signal: AbortSignal, current: () => boolean) => {
    const result = await client.listBotDshHosts(registrationId, signal);
    if (!current()) return;
    if (!result.ok || result.value.nodeId !== initialDirectory.nodeId || result.value.hosts.length === 0) {
      if (result.ok || !result.recoverable) onUnavailable();
      else setError("无法读取电脑授权，请刷新重试。");
      return;
    }
    setDirectory(result.value);
  };

  const reload = () => void run(async (signal, current) => {
    setDirectory(null);
    setConnection(null);
    await readDirectory(signal, current);
    if (current() && botStore && context) {
      const result = await botStore.dshConnection(context, { action: "list" }, signal);
      if (current()) setConnection(result);
    }
  });

  const changeGrant = (hostId: string, enabled: boolean) => {
    const input = directory && botDshGrantChange(directory, hostId, enabled, registrationId);
    if (!input) return;
    void run(async (signal, current) => {
      const result = await client.setBotDshHostGrant(input, signal);
      if (!current()) return;
      if (!result.ok) {
        setDirectory(null);
        setConnection(null);
        if (result.status === 401 || result.status === 403) {
          onUnavailable();
          return;
        }
        await readDirectory(signal, current);
        if (current()) setError(result.code === "revision/conflict"
          ? "授权已在别处更新，请核对当前状态后再操作。"
          : "无法确认授权更新，请核对当前状态。");
        return;
      }
      setDirectory(previous => previous && ({ ...previous,
        hosts: previous.hosts.map(host => host.hostId === result.value.hostId ? result.value : host),
      }));
      if (botStore && context) {
        setConnection(null);
        const view = await botStore.dshConnection(context, { action: "list" }, signal);
        if (current()) setConnection(view);
      }
    });
  };

  if (!available()) return null;
  return (
    <ConnectorPage title={BOT_DSH_HOSTS_TITLE} onBack={onClose} refreshing={busy} onRefresh={reload}>
      {bot && botStore && context && directory ? (
        <ConnectorInfoCard>
          <SettingRow title={`允许「${bot.name}」派发`} note={connection ? "此设置仅对当前 Bot 生效" : "正在核对此 Bot 的设置"}>
            <CodexSwitch accessibilityLabel="允许此 Bot 派发" value={connection?.botEnabled === true}
              disabled={!connection || busy} onValueChange={botEnabled => void run(async (signal, current) => {
                setConnection(null);
                const result = await botStore.dshConnection(context, { action: "toggle", botEnabled }, signal);
                if (current()) setConnection(result);
              })} />
          </SettingRow>
        </ConnectorInfoCard>
      ) : null}
      {directory ? (
        <View style={{ gap: metrics.space.sm }}>
          <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700" })}>账号授权的电脑</Text>
          <Hint>逐台授权后，还需为每个 Bot 开启派发。个人会话沿用目标电脑的 DSH 权限，可访问工作区、接续会话并执行指令。敏感操作仍需本人在工作台审批。</Hint>
          {directory.hosts.map(host => {
            const enabled = host.status === "enabled";
            const name = host.displayAlias ?? host.displayName;
            const presence = connection?.hosts.find(item => item.hostId === host.hostId);
            const status = enabled ? presence ? presence.online ? "已授权 · 在线" : "已授权 · 离线" : "已授权" : "未授权";
            return (
              <ConnectorInfoCard key={host.hostId}>
                <SettingRow title={name} note={status}>
                  <CodexSwitch accessibilityLabel={`授权 ${name}`} value={enabled} disabled={busy}
                    onValueChange={value => changeGrant(host.hostId, value)} />
                </SettingRow>
              </ConnectorInfoCard>
            );
          })}
        </View>
      ) : null}
      {error ? <Hint accessibilityLiveRegion="assertive">{error}</Hint> : null}
    </ConnectorPage>
  );
}

function SettingRow({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ padding: metrics.space.md, flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text>
        <Hint>{note}</Hint>
      </View>
      {children}
    </View>
  );
}
