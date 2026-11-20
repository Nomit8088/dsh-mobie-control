import { useEffect, useRef, useState } from "react";
import { Linking, Text, View } from "react-native";
import type { TailnetRuntime, TailnetSnapshot, TailnetState } from "../../contracts/tailnet.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

const labels: Record<TailnetState, string> = {
  stopped: "已停止 / 手动暂停", starting: "正在连接网络", needs_login: "等待网络登录",
  needs_approval: "等待管理员批准设备", running: "网络已连接", error: "网络连接失败",
};

/** Authorization URLs are short-lived native state and never enter settings or diagnostics. */
export function isTailnetLoginUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "login.tailscale.com" &&
      (url.port === "" || url.port === "443") && url.username === "" && url.password === "";
  } catch { return false; }
}

export function TailnetCard({ runtime }: { runtime?: TailnetRuntime }) {
  const colors = useCodexColors();
  const [snapshot, setSnapshot] = useState<TailnetSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const owner = useRef({ revision: 0, mounted: false, busy: false, generation: -1,
    login: null as { revision: number; deadline: number; opened: boolean } | null });

  function accept(value: TailnetSnapshot, revision: number): void {
    const current = owner.current;
    if (!current.mounted || current.revision !== revision || value.generation < current.generation) return;
    current.generation = value.generation;
    setSnapshot(value);
    const login = current.login;
    if (!login || login.revision !== revision) return;
    if (value.state === "running" || value.state === "needs_approval" || value.state === "error" || value.state === "stopped") {
      current.login = null;
      setMessage("");
      return;
    }
    if (login.opened) return;
    if (Date.now() > login.deadline) {
      current.login = null;
      setMessage("登录地址尚未就绪，请重试登录。");
      return;
    }
    if (!value.authUrl) return;
    if (!isTailnetLoginUrl(value.authUrl)) {
      current.login = null;
      setMessage("登录地址未通过安全检查，请重试。");
      return;
    }
    // Only a user's explicit login action arms this path. Browser return is not node readiness.
    login.opened = true;
    setMessage("请在浏览器完成登录，返回后等待网络状态确认。");
    void Linking.openURL(value.authUrl).catch(() => {
      if (current.mounted && current.revision === revision) setMessage("无法打开登录页面，请重试登录。");
    });
  }

  useEffect(() => {
    const current = owner.current;
    current.mounted = true;
    current.generation = -1;
    current.busy = false;
    current.login = null;
    current.revision++;
    setSnapshot(null); setBusy(false); setMessage("");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    async function poll() {
      const revision = current.revision;
      if (runtime && !current.busy) {
        try { const value = await runtime.status(); if (!disposed) accept(value, revision); }
        catch { if (!disposed && current.revision === revision) setMessage("暂时无法读取网络状态。"); }
      }
      if (!disposed) timer = setTimeout(() => { void poll(); }, 1000);
    }
    if (runtime) void poll();
    return () => {
      disposed = true; current.mounted = false; current.revision++; current.login = null;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [runtime]);

  async function act(action: "start" | "login" | "stop" | "logout") {
    if (!runtime || !owner.current.mounted) return;
    const current = owner.current;
    // Pause/logout can supersede an outstanding start or login, including its browser intent.
    if (current.busy && action !== "stop" && action !== "logout") return;
    const revision = ++current.revision;
    current.busy = true;
    current.login = action === "login" ? { revision, deadline: Date.now() + 15_000, opened: false } : null;
    setBusy(true); setMessage(action === "login" ? "正在准备网络登录，请稍候…" : "");
    try {
      const value = await runtime[action]();
      accept(value, revision);
      if (current.mounted && current.revision === revision) {
        if (action === "stop") setMessage("已手动暂停网络，电脑配对保持不变。");
        if (action === "logout") setMessage("已退出本机网络登录，电脑配对保持不变。设备管理请在 Tailscale 中处理。");
      }
    } catch {
      if (current.mounted && current.revision === revision) {
        current.login = null;
        setMessage("网络操作失败，请检查网络后重试。");
      }
    } finally {
      if (current.mounted && current.revision === revision) { current.busy = false; setBusy(false); }
    }
  }

  if (!runtime) return null;
  return <Card style={{ gap: metrics.space.md }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
      <View style={{ gap: 2 }}>
        <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>远程网络</Text>
        <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>
          {snapshot ? labels[snapshot.state] : "正在读取网络状态"}
        </Text>
      </View>
      <ActionButton label={expanded ? "收起网络详情" : "网络详情"} size="sm" onPress={() => setExpanded(!expanded)} />
    </View>
    {expanded && <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>平台实例和独立电脑均通过手机内置的 Tailscale 网络连接。</Text>}
    {message ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>{message}</Text> : null}
    {(expanded || snapshot?.state === "needs_login" || snapshot?.state === "stopped" || snapshot?.state === "error") &&
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {(snapshot?.state === "stopped" || snapshot?.state === "error") && <ActionButton label="连接网络" size="sm" disabled={busy} onPress={() => { void act("start"); }} />}
        {(expanded || snapshot?.state === "needs_login") && <ActionButton label="登录网络" size="sm" disabled={busy} onPress={() => { void act("login"); }} />}
        {expanded && <ActionButton label="暂停网络" size="sm" onPress={() => { void act("stop"); }} />}
        {expanded && <ActionButton label="退出网络登录" size="sm" variant="danger" onPress={() => { void act("logout"); }} />}
      </View>}
  </Card>;
}
