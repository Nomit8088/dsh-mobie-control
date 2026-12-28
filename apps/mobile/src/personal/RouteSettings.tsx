import { useLayoutEffect, useRef, useState } from "react";
import { AppState, BackHandler, ScrollView, Text, View } from "react-native";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import type { PersonalClient } from "./access.ts";
import { signedVpnChoices, type RouteSelection } from "./routes.ts";

type Choices = Awaited<ReturnType<typeof signedVpnChoices>>;
type Menu = { choices: Choices; saved: Choices["saved"] };
type Page = { client: PersonalClient; menu?: Menu; busy: boolean };

export function RouteSettings({ client, onClose, onConnect }: {
  client: PersonalClient;
  onClose(): void;
  onConnect?(selection: RouteSelection): void;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const body = text(fonts.body, { color: colors.text, lineHeight: fonts.body * 1.5 });
  const hint = text(fonts.small, { color: colors.textSecondary, lineHeight: fonts.small * 1.5 });
  const [menu, setMenu] = useState<Menu>();
  const { choices, saved } = menu ?? {};
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef<Page | null>(null);
  const { keyRef } = client.binding;
  function close() {
    if (live.current?.client !== client) return;
    live.current = null;
    onClose();
  }
  useLayoutEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    const app = AppState.addEventListener("change", state => { if (state !== "active") close(); });
    return () => { listener.remove(); app.remove(); };
  }, [client, onClose]);
  useLayoutEffect(() => {
    const page: Page = { client, busy: false };
    live.current = page;
    setMenu(undefined);
    setBusy(false);
    setMessage("");
    const check = () => {
      if (live.current !== page || AppState.currentState !== "active") throw new Error("ERR_PERSONAL_STALE");
    };
    void signedVpnChoices(client, check).then(choices => {
      check();
      client.check();
      page.menu = { choices, saved: choices.saved };
      setMenu(page.menu);
    }).catch(error => {
      if (live.current === page) setMessage(error?.message === "capability/unavailable" ? "这台电脑或手机暂不支持设置已有系统 VPN。"
        : "无法核实电脑签名或最新地址，已停止更新。请回到原网络，在电脑上核对。");
    });
    return () => { if (live.current === page) live.current = null; };
  }, [client, keyRef]);

  async function select(action: "save" | "vpn" | "lan", routeId?: string) {
    const page = live.current;
    if (!page || page.client !== client || page.menu !== menu || page.busy || AppState.currentState !== "active") return;
    page.busy = true;
    setBusy(true);
    try {
      client.check();
      if (action === "save") {
        if (!choices || !routeId) return;
        const stored = await choices.save(routeId);
        if (live.current !== page) return;
        page.menu = { choices, saved: stored };
        setMenu(page.menu);
        setMessage("已保存。手机连接到已有系统 VPN 后，可手动切换。");
      } else if (onConnect) {
        let selection: RouteSelection;
        if (action === "lan") selection = { kind: "lan", keyRef };
        else {
          if (!choices || !saved) return;
          await choices.confirm(saved);
          selection = saved;
        }
        if (live.current !== page || AppState.currentState !== "active") return;
        client.check();
        live.current = null;
        onConnect(selection);
      }
    } catch {
      if (live.current !== page) return;
      page.menu = undefined;
      setMenu(undefined);
      setMessage("未能核实最新地址或保存结果。请重新打开设置，核对电脑地址。");
    } finally {
      if (live.current === page) { page.busy = false; setBusy(false); }
    }
  }

  return <View style={{ flex: 1 }}>
    <TopBar><TopBarBackButton onPress={close} /><TopBarTitle title="连接方式" subtitle={client.binding.name} /></TopBar>
    <ScrollView contentContainerStyle={{ gap: 14, padding: 18, maxWidth: 540, width: "100%", alignSelf: "center" }}>
      <Text style={body}>当前通过{client.routeKind === "systemVpn" ? "已有系统 VPN" : "局域网"}连接</Text>
      <Text style={hint}>使用手机系统中已连接的 VPN 或 Tailscale。请先确认它能访问这台电脑。Cetus 不会替你登录、启动或切换系统 VPN。</Text>
      {!choices && !message && <Text style={hint}>正在核对电脑签名…</Text>}
      {choices?.routes.length === 0 && <Text style={hint}>电脑尚未提供 VPN 地址。请在电脑的「连接 Cetus 手机」中设置。</Text>}
      {choices?.routes.map(route => <View key={route.routeId} style={{ gap: 8, backgroundColor: colors.bgElevated, padding: 14, borderRadius: 16 }}>
        <Text style={text(fonts.body, { color: colors.text, mono: true })}>{route.host}:{route.port}</Text>
        {saved?.routeId === route.routeId ? <Text style={hint}>已保存 · 电脑签名已验证</Text> :
          <ActionButton label="保存此 VPN 地址" accessibilityLabel={`保存 VPN 地址 ${route.host} 端口 ${route.port}`}
            disabled={busy} onPress={() => void select("save", route.routeId)} />}
      </View>)}
      {!!message && <Text accessibilityLiveRegion="polite" style={body}>{message}</Text>}
      {onConnect && saved && <ActionButton variant="primary" label="用已有系统 VPN 连接" disabled={busy} onPress={() => void select("vpn")} />}
      {onConnect && client.routeKind === "systemVpn" && <ActionButton label="改用局域网" disabled={busy}
        onPress={() => void select("lan")} />}
      <Text style={hint}>每次切换都要重新验证这台电脑。若局域网地址变化，可在断开后扫描原电脑的新码更新地址。</Text>
    </ScrollView>
  </View>;
}
