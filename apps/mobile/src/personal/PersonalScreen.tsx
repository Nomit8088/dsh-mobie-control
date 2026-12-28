import { useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Linking, ScrollView, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { parsePersonalInvite, type PersonalDecision, type PersonalInvite, type PersonalPermission } from "@dsh-mobile/protocol";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PersonalScreenProps } from "../screens/AccessScreen.tsx";
import { ActionButton, ListRow, text } from "../ui/codex/Primitives.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { connectPersonal, listPersonal, loadBinding, pairPersonal, type PairPrompt, type PersonalBinding, type PersonalClient } from "./access.ts";
import { PersonalBot, pendingBotCount } from "./bot/bot.ts";
import { PersonalBotView } from "./bot/PersonalBotView.tsx";
import { blockPersonalCache } from "./cache.ts";
import { CacheView } from "./CacheView.tsx";
import { pendingPersonalCount } from "./operations.ts";
import { RemovalView } from "./RemovalView.tsx";
import { addressChange, readSavedVpn, type RouteSelection } from "./routes.ts";
import type { PersonalNative } from "./socket.ts";
import { PersonalWorkbench } from "./workbench.ts";
import { WorkbenchView } from "./WorkbenchView.tsx";

const permissions: Record<PersonalPermission, string> = {
  "session.read": "查看会话", "session.send": "发送消息", "session.create": "新建会话", "pending.question": "回答提问",
  "pending.approval": "处理工具审批", "file.read": "读取交付文件", "bot.read": "查看 Bot", "bot.chat": "与 Bot 聊天", "bot.model": "选择模型",
};
const messages: Record<string, string> = {
  "pair/invalid": "请扫描电脑上新生成的 Cetus 配对码。请检查两端时间是否一致。",
  "pair/busy": "这张码已有手机申请。请在电脑上核对申请，再生成新码。",
  "pair/expired": "配对码已过期，请在电脑上重新生成。",
  "pair/denied": "配对已拒绝。请在电脑上重新生成配对码。",
  "pair/cancelled": "配对已取消。",
  "auth/binding-revoked": "此连接已停用。请在原电脑或 Bot 上核对授权。若仅更改了权限，可重新连接。",
  "auth/expired": "访问已到期，请在电脑上核对授权。",
  "auth/invalid": "未能验证原电脑或手机身份。请在电脑上核对绑定和申请。",
  "protocol/incompatible": "两端版本或功能不匹配，请核对电脑和手机上的软件版本。",
  "protocol/bad-frame": "电脑返回的数据不符合协议，已停止连接。",
  "permission/denied": "会话授权已变更，请在电脑上核对后重新连接。",
  "ERR_TLS_PIN_MISMATCH": "电脑证书指纹不符，已停止连接。请在原电脑核对身份。",
  "ERR_PERSONAL_UPGRADE": "请检查电脑是否已开启个人连接并支持当前手机版本。",
  "ERR_PERSONAL_NETWORK": "电脑暂不可达。请检查是否在同一局域网、访客网络隔离、电脑网卡、防火墙及手机网络权限。",
  "ERR_PERSONAL_STALE": "连接方式或网络已变化，请重新选择。",
  "ERR_PERSONAL_ACCESS": "无法核实当前设备和网络授权，请在原电脑上核对。",
  "route/unchanged": "局域网地址没有变化，可以直接重新连接。",
  "personal/removal-pending": "本机移除尚未完成。请继续移除，并在原目标核对设备授权。",
  "personal/replaced": "此绑定已在另一条连接上使用。请核对设备后再手动连接。",
  "authority/unavailable": "电脑上的个人连接服务已停止，请核对服务状态后再连接。",
  "ERR_PERSONAL_FRAME": "电脑返回的消息不符合当前连接协议。",
  "rate/limited": "尝试次数过多，请稍后再试。",
};
function errorCode(error: unknown) {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.message : typeof error === "string" ? error : "";
}
function explain(error: unknown) {
  const code = errorCode(error);
  return Object.hasOwn(messages, code) ? messages[code]! : "暂时无法核实连接或读取安全存储，请解锁手机后重试。";
}

type Page = "loading" | "home" | "scan" | "preview" | "verify" | "confirm" | "waiting" | "connecting" | "online" | "offline"
  | "addressScan" | "addressReview";
type Attempt = { controller: AbortController; client?: PersonalClient; view?: PersonalWorkbench | PersonalBot; done?: Promise<void>;
  ready?: boolean; retry?: { timer?: ReturnType<typeof setTimeout>; editing: boolean; resume(): void } };
const retryDelays = [1000, 3000, 8000];
type Review = Pick<PersonalInvite, "name" | "scopeHint" | "expiresAt">;

export function PersonalScreen({ kind, onBack, initialKeyRef, onSelect, onLifecycle, onRemoved }: PersonalScreenProps) {
  const isBot = kind === "bot";
  const pendingCount = isBot ? pendingBotCount : pendingPersonalCount;
  const colors = useCodexColors(), fonts = useCodexFonts(), insets = useScreenInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [screen, show] = useState<{ page: Page }>({ page: "loading" });
  const { page } = screen;
  const latest = useRef(screen);
  const cameraRequest = useRef<object | null>(null);
  const [bindings, setBindings] = useState<Awaited<ReturnType<typeof listPersonal>>["bindings"]>([]);
  const [review, setReview] = useState<Review>();
  const [prompt, setPrompt] = useState<PairPrompt>();
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [revokedRef, setRevokedRef] = useState<string>();
  const [seconds, setSeconds] = useState(0);
  const [canScan, setCanScan] = useState(false);
  const [savedVpn, setSavedVpn] = useState<Awaited<ReturnType<typeof readSavedVpn>>>(null);
  const [change, setChange] = useState<ReturnType<typeof addressChange>>();
  const scanning = useRef<PersonalBinding | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const qr = useRef("");
  const decision = useRef<((choice: PersonalDecision) => void) | null>(null);
  const last = useRef<{ keyRef: string; kind: PersonalBinding["kind"]; selectedId?: string } | null>(null);
  const mounted = useRef(true);
  const frozen = useRef(false);
  const offlineCount = useRef(0);
  const native = (): PersonalNative => getNativeModule();

  // Invalidate callbacks immediately, including when the same page opens again for another invitation.
  function setPage(next: Page) {
    cameraRequest.current = null;
    latest.current = { page: next };
    show(latest.current);
    return latest.current;
  }

  function interactive() {
    return latest.current === screen && mounted.current && !frozen.current && AppState.currentState === "active";
  }

  function rememberSelection() {
    const target = last.current, view = attempt.current?.view;
    if (!target || !view || !attempt.current?.ready || target.keyRef !== view.client.binding.keyRef || target.kind !== view.client.binding.kind) return;
    const selected = view instanceof PersonalBot ? view.getSnapshot().threadId : view.getSnapshot().chat?.sessionId;
    target.selectedId = selected ?? undefined;
  }

  function forgetInvite() {
    qr.current = "";
    decision.current = null;
    setReview(undefined);
    setPrompt(undefined);
  }

  function pauseRetry(cancel = false) {
    const current = attempt.current;
    if (!current?.retry) return;
    clearTimeout(current.retry.timer);
    current.retry.timer = undefined;
    if (cancel) current.retry = undefined;
  }

  // Only a transport failure on the original LAN connection may schedule this.
  // Keep the same attempt while waiting for the previous native close to finish.
  function retryLan(current: Attempt, failures: number) {
    const target = last.current, delay = retryDelays[failures];
    if (!target || target.kind !== kind || delay === undefined) return;
    const eligible = () => current === attempt.current && current.retry === retry && target === last.current
      && !current.controller.signal.aborted && mounted.current && !frozen.current && !retry.editing && AppState.currentState === "active";
    const retry: NonNullable<Attempt["retry"]> = { editing: false, resume() {
      if (!eligible() || retry.timer !== undefined) return;
      const timer = setTimeout(async () => {
        if (!eligible() || retry.timer !== timer) return;
        try {
          await current.done;
          await current.client?.close();
        } catch {
          if (eligible() && retry.timer === timer) {
            pauseRetry(true);
            setNotice("连接尚未关闭，请稍后重试。");
          }
          return;
        }
        if (!eligible() || retry.timer !== timer) return;
        pauseRetry(true);
        current.controller.abort();
        attempt.current = null;
        begin(target.keyRef, failures + 1);
      }, delay);
      retry.timer = timer;
    } };
    current.retry = retry;
    retry.resume();
  }

  async function stop() {
    pauseRetry(true);
    const current = attempt.current;
    if (!current) return;
    current.controller.abort();
    current.view?.dispose();
    await current.done;
    await current.client?.close();
    if (attempt.current === current) attempt.current = null;
  }

  async function home(message = "") {
    const loading = setPage("loading");
    const current = () => latest.current === loading && mounted.current && !frozen.current;
    setNotice(message);
    setReason("");
    setCanScan(false);
    forgetInvite();
    last.current = null;
    try {
      await stop();
      if (!current()) return;
      const list = await listPersonal(native(), kind);
      if (!current()) return;
      setBindings(list.bindings);
      setCanScan(list.unavailable === 0);
      if (list.unavailable) setNotice(`有 ${list.unavailable} 条个人绑定暂时无法核实。请先解锁并重新读取，或选择已核实的连接。`);
    } catch {
      if (!current()) return;
      setBindings([]); setNotice(explain(null));
    }
    setPage("home");
  }

  async function back() {
    if (!interactive()) return;
    cameraRequest.current = null;
    if (page === "addressScan" || page === "addressReview") return cancelChange();
    if (initialKeyRef !== undefined) return onBack();
    if (page !== "home" && page !== "loading") return home();
    try { await stop(); onBack(); }
    catch { setNotice("上一个连接尚未关闭，请稍后再试。"); }
  }

  function begin(keyRef?: string, failures = 0, route?: RouteSelection) {
    if (attempt.current || frozen.current || !mounted.current) return;
    const current: Attempt = { controller: new AbortController() };
    attempt.current = current;
    const signal = current.controller.signal;
    const paused = new Error("personal/retry-paused");
    const active = () => mounted.current && !signal.aborted && current === attempt.current;
    let lost = false;
    setNotice("");
    setReason("");
    setRevokedRef(undefined);
    function disconnected(code: string) {
      if (!active() || lost) return;
      lost = true;
      if (current.view) offlineCount.current = current.view.pendingCount();
      rememberSelection();
      current.ready = false;
      current.view?.dispose();
      setReason(code);
      if (!isBot && keyRef && (code.startsWith("auth/") || ["permission/denied", "ERR_TLS_PIN_MISMATCH", "ERR_PERSONAL_ACCESS"].includes(code))) {
        void blockPersonalCache(native(), keyRef).catch(() => {});
      }
      setNotice(code === "ERR_PERSONAL_NETWORK" && route?.kind === "systemVpn"
        ? "无法通过已有系统 VPN 访问电脑。请检查系统 VPN 是否连接、是否覆盖 Cetus，以及电脑上的地址和端口。" : explain(code));
      setPage("offline");
      // A close code alone can also mean a changed grant. Only the native encrypted record is conclusive.
      if (keyRef && code === "auth/binding-revoked") {
        const ref = keyRef;
        void Promise.all([loadBinding(native(), ref), native().getPersonalIdentity(ref)]).then(([binding, device]) => {
          if (active() && binding.kind === kind && device.keyRef === ref && device.publicKeyB64url === binding.deviceKey && device.revoked === true) {
            setRevokedRef(ref);
            setNotice("已核实原目标撤销了此绑定。请移除本机记录，需要再次连接时重新扫码配对。");
          }
        }).catch(() => {});
      }
      if (keyRef) void pendingCount(native(), keyRef).then(n => { if (active()) offlineCount.current = n; }).catch(() => {});
      if ((!route || route.kind === "lan") && code === "ERR_PERSONAL_NETWORK") retryLan(current, failures);
    }
    current.done = (async () => {
      try {
        if (keyRef === "") throw new Error("protocol/incompatible");
        if (keyRef === undefined) {
          setPage("verify");
          const code = qr.current;
          qr.current = "";
          const binding = await pairPersonal(native(), code, info => new Promise(resolve => {
            if (!active()) return resolve("deny");
            decision.current = resolve;
            setPrompt(info);
            setPage("confirm");
          }), signal, kind);
          if (!active()) return;
          keyRef = binding.keyRef;
          forgetInvite();
        }
        if (initialKeyRef === undefined && onSelect) {
          // The outer switch awaits our close. Pairing is already closed, so detach before handing over.
          attempt.current = null;
          frozen.current = true;
          setPage("loading");
          try { await onSelect(keyRef); }
          catch (error) {
            if (mounted.current) { frozen.current = false; void home(explain(error)); }
          }
          return;
        }
        if (last.current?.keyRef !== keyRef || last.current.kind !== kind) last.current = { keyRef, kind };
        setPage("connecting");
        const client = await connectPersonal(native(), keyRef, { kind, signal, onClosed: disconnected,
          beforeDial: () => { if (failures > 0 && AppState.currentState !== "active") throw paused; },
          onEvent: frame => { if (active() && !lost) current.view?.receive(frame); } }, route);
        if (!active() || lost) return client.close();
        current.client = client;
        current.view = isBot ? new PersonalBot(client) : new PersonalWorkbench(client);
        await current.view.load(last.current.selectedId);
        client.check();
        if (active() && !lost) { failures = 0; current.ready = true; setPage("online"); }
      } catch (error) {
        if (!active() || lost) return;
        if (keyRef === undefined) {
          attempt.current = null;
          void home(explain(error));
        } else if (error === paused) {
          // No socket was opened. Preserve the original transport failure and retry slot.
          failures--;
          disconnected("ERR_PERSONAL_NETWORK");
        } else {
          disconnected(errorCode(error));
          void current.client?.close().catch(() => {}); // stop() awaits the same close before another connection.
        }
      }
    })();
  }

  async function reconnect(route?: RouteSelection) {
    const target = last.current;
    if (!interactive() || displayed !== attempt.current || !target || target.kind !== kind || (route && route.keyRef !== target.keyRef)) return;
    rememberSelection();
    setPage("connecting");
    setReason("");
    setChange(undefined);
    try { await stop(); if (target === last.current) begin(target.keyRef, 0, route); }
    catch { setPage("offline"); setNotice("连接尚未关闭，请稍后重试。"); }
  }

  function cancelChange(message = "") {
    scanning.current = null;
    setChange(undefined);
    setNotice(message);
    setPage("offline");
  }

  async function startScan() {
    if (!interactive() || cameraRequest.current || displayed !== attempt.current) return;
    const updating = page === "offline";
    const target = last.current;
    if (updating) pauseRetry(true);
    const request = {};
    cameraRequest.current = request;
    const current = () => interactive() && cameraRequest.current === request && target === last.current && displayed === attempt.current;
    setNotice("");
    try {
      let binding: PersonalBinding | null = null;
      if (updating) {
        if (!target || target.kind !== kind) throw new Error("auth/invalid");
        binding = await loadBinding(native(), target.keyRef);
        if (!current()) return;
        if (binding.kind !== kind) throw new Error("auth/invalid");
      }
      const result = permission?.granted ? permission : await requestPermission();
      if (!current()) return;
      if (!result.granted) return setNotice(updating ? "请在系统设置中允许使用相机后重试。" : "扫码需要相机权限。可以在系统设置中允许，或用已有绑定连接。");
      scanning.current = binding;
      setPage(updating ? "addressScan" : "scan");
    } catch (error) {
      if (current()) setNotice(updating ? explain(error) : "无法启动相机，请检查系统权限。");
    } finally { if (cameraRequest.current === request) cameraRequest.current = null; }
  }

  useEffect(() => {
    onLifecycle?.({
      close: async () => { frozen.current = true; qr.current = ""; decision.current = null; await stop(); },
      pending: () => attempt.current?.ready && attempt.current.view ? attempt.current.view.pendingCount() : offlineCount.current,
    });
    return () => onLifecycle?.(null);
  }, [onLifecycle]);
  useEffect(() => {
    mounted.current = true;
    frozen.current = false;
    offlineCount.current = 0;
    last.current = null;
    scanning.current = null;
    setReason("");
    setNotice("");
    forgetInvite();
    setChange(undefined);
    setSavedVpn(null);
    let cancelled = false;
    if (initialKeyRef === undefined) void home();
    else {
      setPage("connecting");
      void stop().then(() => {
        if (cancelled) return;
        void pendingCount(native(), initialKeyRef).then(n => { if (!cancelled) offlineCount.current = n; }).catch(() => {});
        begin(initialKeyRef);
      }).catch(() => {
        if (!cancelled) { setNotice("连接尚未关闭，请稍后重试。"); setPage("offline"); }
      });
    }
    return () => { cancelled = true; mounted.current = false; qr.current = ""; void stop().catch(() => {}); };
  }, [kind, initialKeyRef]);
  useEffect(() => {
    setSavedVpn(null);
    const target = last.current;
    if (page !== "offline" || !target || target.kind !== kind || revokedRef === target.keyRef || reason === "personal/removal-pending") return;
    let active = true;
    void readSavedVpn(native(), target.keyRef).then(saved => {
      if (active && last.current === target) setSavedVpn(saved);
    }).catch(() => { if (active && last.current === target) setNotice("未能核实已保存的 VPN 地址，请在局域网连接后重新设置。"); });
    return () => { active = false; };
  }, [page, initialKeyRef, kind, reason, revokedRef]);
  useEffect(() => {
    const listener = page === "online" ? undefined : BackHandler.addEventListener("hardwareBackPress", () => { void back(); return true; });
    const app = AppState.addEventListener("change", state => {
      if (state === "active") attempt.current?.retry?.resume();
      else {
        pauseRetry();
        cameraRequest.current = null;
        const activePage = latest.current.page;
        if (activePage === "addressScan" || activePage === "addressReview") cancelChange("地址更新已取消。");
        if (["scan", "preview", "verify", "confirm", "waiting"].includes(activePage)) void home("配对已暂停，请重新核对电脑上的申请。");
      }
    });
    return () => { listener?.remove(); app.remove(); };
  }, [screen, kind, initialKeyRef]);
  useEffect(() => {
    if (!review) return;
    const tick = () => setSeconds(Math.max(0, Math.ceil((review.expiresAt - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [review]);

  function scanned(data: string) {
    if (!interactive()) return;
    if (page === "addressScan") {
      const binding = scanning.current;
      scanning.current = null;
      if (!binding || binding.kind !== kind || binding.keyRef !== last.current?.keyRef || frozen.current) return;
      try {
        setChange(addressChange(binding, data));
        setPage("addressReview");
      } catch (error) { cancelChange(explain(error)); }
      return;
    }
    if (qr.current || page !== "scan") return;
    const invite = parsePersonalInvite(data, kind);
    if (!invite) { setPage("home"); setNotice(isBot ? "请扫描个人 Bot 新生成的配对码，并检查两端时间。" : explain("pair/invalid")); return; }
    const existing = bindings.find(b => b.targetId === invite.targetId);
    if (existing && (existing.pin !== invite.pin || existing.signKey !== invite.signKey)) {
      setPage("home"); setNotice(explain("ERR_TLS_PIN_MISMATCH")); return;
    }
    if (existing && existing.endpoint !== invite.endpoint) {
      setPage("home"); setNotice("这台电脑已有绑定。请选择原电脑，连接失败时点「扫码更新局域网地址」。"); return;
    }
    qr.current = data;
    setReview({ name: invite.name, scopeHint: invite.scopeHint, expiresAt: invite.expiresAt });
    setSeconds(Math.ceil((invite.expiresAt - Date.now()) / 1000));
    setPage("preview");
  }

  function choose(choice: PersonalDecision) {
    const resolve = decision.current;
    if (!interactive() || !resolve || displayed !== attempt.current) return;
    decision.current = null;
    setPage("waiting");
    resolve(choice);
  }

  const body = text(fonts.body, { color: colors.text, lineHeight: fonts.body * 1.5 });
  const hint = text(fonts.small, { color: colors.textSecondary, lineHeight: fonts.small * 1.5 });
  const displayed = attempt.current;
  const view = displayed?.view;
  async function freezeOfflineRemoval() {
    const current = () => mounted.current && !frozen.current && displayed === attempt.current && !displayed?.ready
      && last.current?.keyRef === initialKeyRef && last.current?.kind === kind;
    if (!current()) throw new Error("personal/replaced");
    pauseRetry(true);
    await displayed?.done;
    await displayed?.client?.close();
    if (!current()) throw new Error("personal/replaced");
  }
  const online = page === "online" && view && view.client.binding.kind === kind
    && (initialKeyRef === undefined || view.client.binding.keyRef === initialKeyRef);
  const offline = page === "offline" && last.current?.kind === kind
    && (initialKeyRef === undefined || last.current.keyRef === initialKeyRef);
  const revoked = !!revokedRef && revokedRef === last.current?.keyRef;
  const viewProps = { onRemoved, onBack: initialKeyRef !== undefined ? onBack : () => void home(),
    onConnectRoute: (route: RouteSelection) => void reconnect(route) };
  return <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom,
    paddingLeft: insets.left, paddingRight: insets.right }}>
    {online ? view instanceof PersonalBot ? <PersonalBotView key={view.client.connectionId} bot={view} {...viewProps} />
      : <WorkbenchView key={view.client.connectionId} bench={view} externalSwitch={initialKeyRef !== undefined} {...viewProps} /> : <>
      <TopBar><TopBarBackButton onPress={() => void back()} />
        <TopBarTitle title={isBot ? "连接我的 Bot" : "连接我的电脑"} subtitle={isBot ? "个人 Bot" : "个人工作台"} /></TopBar>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 16, width: "100%", maxWidth: 540, alignSelf: "center" }}>
        {!!notice && <Text accessibilityRole="alert" style={text(fonts.body, { color: colors.danger })}>{notice}</Text>}
        {page === "home" && <>
          {bindings.filter(b => b.kind === kind).map(b => <ListRow key={b.keyRef} onPress={() => { if (interactive()) begin(b.keyRef); }} accessibilityLabel={`连接${b.name}`}>
            <Text style={body}>{b.name}</Text>
            <Text style={hint}>{b.revoked ? "已撤权 · 查看移除选项" : b.grantRev === null ? "配对结果待核实 · 查询原绑定" : "使用原绑定重新连接"} · {b.bindingId.slice(-6)}</Text>
          </ListRow>)}
          {canScan ? <>
            <Text style={text(fonts.header, { color: colors.text, weight: "600" })}>让手机和电脑接入同一局域网</Text>
            <Text style={body}>{isBot ? "在电脑上以个人模式启动 Bot Runtime，选好模型，生成个人 Bot 配对码。"
              : "在电脑的 DSH 设置中打开「连接 Cetus 手机」，选择允许访问的会话，生成配对码。"}</Text>
            <ActionButton variant="primary" label={isBot ? "扫描 Bot 配对码" : "扫描电脑配对码"} onPress={startScan} />
            {permission && !permission.granted && !permission.canAskAgain && <ActionButton label="打开应用设置"
              onPress={() => void Linking.openSettings().catch(() => setNotice("请在系统设置中打开 Cetus 的相机权限。"))} />}
            {isBot ? <Text style={hint}>使用云模型可能产生费用。请在运行 Bot 的电脑上核对模型、账户和网络设置。</Text> : <>
              <Text style={hint}>还没看到入口？请在 DSH 0.4.0-rc.1 的插件管理器安装支持个人直连的 Bridge。核对发行版本、公钥签名和固定提交，勿跳过兼容性检查。</Text>
              <Text selectable style={hint}>git+https://github.com/Nomit8088/dsh-mobie-control.git?ref=cetus-market</Text>
            </>}
          </> : <ActionButton label="重新读取设备" onPress={() => { if (interactive()) void home(); }} />}
        </>}
        {(page === "scan" || page === "addressScan") && <>
          <Text style={body}>{page === "addressScan" ? "请扫描原电脑上新生成的 Cetus 配对码，仅更新局域网地址。"
            : isBot ? "将取景框对准个人 Bot 的配对码。" : "将取景框对准自己电脑上的 Cetus 配对码。"}</Text>
          <CameraView style={{ width: "100%", aspectRatio: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => scanned(data)} onMountError={() => {
              if (!interactive()) return;
              if (page === "addressScan") cancelChange("相机启动失败，请检查权限后重试。");
              else void home("相机启动失败，请检查权限后重试。");
            }} />
        </>}
        {page === "addressReview" && change && <>
          <Text style={body}>确认更换原电脑的局域网地址？</Text>
          <Text style={hint}>原地址 {new URL(change.original).host}</Text>
          <Text style={body}>新地址 {new URL(change.endpoint).host}</Text>
          <Text style={hint}>将使用原设备密钥重新验证电脑。验证成功后保存新地址，沿用原授权。</Text>
          <ActionButton variant="primary" label="验证并更新地址" onPress={() => void reconnect(change)} />
          <ActionButton label="取消" onPress={() => { if (interactive()) cancelChange(); }} />
        </>}
        {review && <>
          <Text style={text(fonts.header, { color: colors.text, weight: "600" })}>{review.name}</Text>
          <Text style={body}>授权 {review.scopeHint.resources} 项 · {review.scopeHint.actions.map(a => permissions[a]).join("、")}</Text>
          {review.scopeHint.actions.includes("session.send") && <Text style={hint}>发送消息可能触发电脑工具，沿用原会话的审批设置。</Text>}
          {review.scopeHint.actions.includes("bot.chat") && <Text style={hint}>消息会交给此 Bot 的模型处理。使用云模型时，内容会发送给模型提供方，可能产生费用。</Text>}
          <Text style={hint}>{seconds ? `配对码还剩 ${seconds} 秒` : "配对码已到期，请重新生成。"}</Text>
          {page === "preview" && <ActionButton variant="primary" label="连接并核对短码" disabled={!seconds} onPress={() => { if (interactive()) begin(); }} />}
          {prompt && <>
            <Text style={body}>请核对电脑上显示的六位数和授权范围，两端都同意后才能访问。</Text>
            <Text accessibilityLabel={prompt.shortCode.split("").join(" ")} style={text(fonts.header * 2, { mono: true, letterSpacing: 5,
              color: colors.text, textAlign: "center" })}>{prompt.shortCode}</Text>
          </>}
          {page === "confirm" && <>
            <ActionButton variant="primary" label="短码一致，同意配对" disabled={!seconds} onPress={() => choose("allow")} />
            <ActionButton variant="danger" label="拒绝配对" onPress={() => choose("deny")} />
          </>}
        </>}
        {offline && <>
          {!revoked && reason !== "personal/removal-pending" && <>
            <Text style={hint}>{isBot ? "重新连接时只查询原操作，不会重发消息、重复新建话题或更换模型。"
              : "重新连接时只查询原操作，不会重发消息或重复新建会话。"}</Text>
            <ActionButton label="用局域网重新连接" variant="primary" onPress={() => void reconnect()} />
            {savedVpn && savedVpn.keyRef === last.current?.keyRef && <>
              <Text style={hint}>已保存的 VPN 地址 {savedVpn.host}:{savedVpn.port}</Text>
              <ActionButton label="用已有系统 VPN 连接" onPress={() => void reconnect(savedVpn)} />
            </>}
            {!!native().preparePersonalAddressChange && <ActionButton label="扫码更新局域网地址" onPress={startScan} />}
          </>}
          {initialKeyRef && !isBot && (reason === "ERR_PERSONAL_NETWORK" || reason === "ERR_PERSONAL_STALE") &&
            <CacheView key={initialKeyRef} keyRef={initialKeyRef} native={native()} reason={reason} onEditing={editing => {
              if (displayed !== attempt.current || !displayed?.retry) return;
              displayed.retry.editing = editing;
              if (editing) pauseRetry(); else displayed.retry.resume();
            }} />}
          {initialKeyRef && <RemovalView keyRef={initialKeyRef} native={native()} onRemoved={onRemoved} revoked={revoked} freeze={freezeOfflineRemoval} />}
        </>}
        {(["loading", "verify", "waiting", "connecting"] as string[]).includes(page) && <Text accessibilityLiveRegion="polite" style={body}>
          {page === "waiting" ? "等待电脑确认…" : page === "verify" ? "正在验证电脑身份…" : page === "connecting" ? "正在连接并核实原操作…" : "正在读取绑定…"}</Text>}
      </ScrollView>
    </>}
  </View>;
}
