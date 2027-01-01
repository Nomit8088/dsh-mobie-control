/**
 * Fullscreen landscape-capable Admin Mac Computer live watch & human takeover modal.
 *
 * Security & architecture boundaries:
 *  - Hosts the zero-egress offline Canvas viewer via Android native `BotComputerLocalProxy`
 *    (`127.0.0.1:<ephemeralPort>` + single-use 256-bit Bootstrap Nonce + HttpOnly Cookie).
 *  - One-time `ticket` and `tlsSpkiSha256B64` are passed ONLY to native `startNativeBotComputerStream`
 *    and NEVER embedded into WebView HTML, JS, or persisted into `BotCache`.
 *  - On-demand Tailnet activation via `platformOverlay.acquireTemporaryOverlay()` keeps pure-Bot
 *    accounts Tailnet-free until admin explicitly opens this screen, restoring the original
 *    workbench policy on close.
 *  - Watch-only mode (default) never emits pointer/key frames; only explicit `human_takeover`
 *    unlocks trackpad/direct input, quick shortcuts, and whole-sentence text input.
 *  - Every `<Text>` declares an explicit palette color via the codex text style helper.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  AppState,
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { WebView } from "react-native-webview";
import type {
  BotComputerContext,
  BotComputerControlAction,
  BotComputerStateMode,
  BotConfirmDecision,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../../agent/platform-overlay.ts";
import {
  getNativeBotComputerSupport,
  startNativeBotComputerStream,
  stopNativeBotComputerStream,
  type NativeBotComputerStartResult,
} from "../../computer/native.ts";
import {
  BOT_COMPUTER_QUICK_KEYS,
  buildViewerCommandScript,
  describeComputerStreamClose,
  isAllowedBotComputerNavigation,
  parseViewerInboundMessage,
  type BotComputerInputMode,
  type ComputerStreamCloseNotice,
  type ViewerOutboundCommand,
} from "../../computer/policy.ts";
import type { BrowserInput, BrowserStatus, WatchSource } from "../../computer/browser.ts";
import { buildBotComputerViewerHtml } from "../../computer/viewer.ts";
import type { BotConfirmationEntry, BotStore, BotStreamingTurn } from "../../store/bot-store.ts";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useModalOrientation } from "../hooks/useScreenOrientation.ts";
import { BotChromeBar } from "./BotChromeBar.tsx";
import { BotConfirmationCard } from "./BotConfirmationCard.tsx";
import {
  describeBotComputerModalStatus,
  describeOtherBotComputerOwner,
  humanizeBotComputerError,
  humanizeBotTool,
} from "./bot-ui-helpers.ts";
import {
  AlertCircleIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  ControlIcon,
  EmergencyStopIcon,
  EyeIcon,
  FitIcon,
  HandIcon,
  KeyboardIcon,
  LockIcon,
  OfflineIcon,
  PauseIcon,
  QuestionCircleIcon,
  RefreshIcon,
} from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotComputerModalProps {
  currentBotId?: string;
  preferChrome?: boolean;
  computer: BotComputerContext;
  stateMode: BotComputerStateMode | null;
  stateReason: string | null;
  streaming: BotStreamingTurn | null;
  pendingConfirmations: readonly BotConfirmationEntry[];
  approval?: ReactNode;
  botStore: BotStore;
  platformAccount?: PlatformAccountClient;
  platformOverlay?: PlatformOverlay;
  onClose: () => void;
  onToast?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

const noSubscription = () => () => {};
const defaultOverlaySnapshot = (): PlatformOverlayState => "ready";

interface ActiveLocalStream {
  readonly streamSessionId: string;
  readonly proxy: NativeBotComputerStartResult;
}

const BACKGROUND_GRACE_MS = 15_000;
type ControlRequest = BotComputerControlAction | "verify";

export function BotComputerModal({
  currentBotId,
  preferChrome,
  computer,
  stateMode,
  stateReason,
  streaming,
  pendingConfirmations,
  approval,
  botStore,
  platformAccount,
  platformOverlay,
  onClose,
  onToast,
}: BotComputerModalProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const orientation = useModalOrientation(true);
  const { width, height, fontScale } = useWindowDimensions();
  const compact = (width - insets.left - insets.right) / Math.max(1, fontScale) < 600;
  const bottomControls = compact && height >= 480;
  const [support] = useState(() => getNativeBotComputerSupport());

  const overlayState = useSyncExternalStore(
    platformOverlay?.subscribe ?? noSubscription,
    platformOverlay?.getSnapshot ?? defaultOverlaySnapshot,
  );

  const webViewRef = useRef<{ injectJavaScript(script: string): void } | null>(null);
  const activeStreamRef = useRef<ActiveLocalStream | null>(null);
  const closedRef = useRef(false);
  const openingRef = useRef(false);
  const bgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [localStream, setLocalStream] = useState<ActiveLocalStream | null>(null);
  const [connectingStream, setConnectingStream] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerMode, setViewerMode] = useState<BotComputerStateMode | null>(null);
  const [paintedSource, setPaintedSource] = useState<WatchSource | null>(null);
  const [browserReady, setBrowserReady] = useState(false);
  const [source, setSource] = useState<WatchSource>("desktop");
  const [switching, setSwitching] = useState(false);
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserStatus, setBrowserStatus] = useState<BrowserStatus | null>(null);
  const initialChrome = useRef(preferChrome);
  const [viewerZoom, setViewerZoom] = useState(1);
  const [viewerFps, setViewerFps] = useState<number | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [closeNotice, setCloseNotice] = useState<ComputerStreamCloseNotice | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [controlBusy, setControlBusy] = useState<ControlRequest | null>(null);
  const controlRequest = useRef<{ action: ControlRequest; controller: AbortController } | null>(null);
  const [controlUnknown, setControlUnknown] = useState(false);
  const [stoppedHere, setStoppedHere] = useState(false);
  const [inputMode, setInputMode] = useState<BotComputerInputMode>("trackpad");
  const inputModeRef = useRef<BotComputerInputMode>("trackpad");
  inputModeRef.current = inputMode;
  const [auxExpanded, setAuxExpanded] = useState(true);
  const [textInput, setTextInput] = useState("");
  const [progressExpanded, setProgressExpanded] = useState(false);
  const [confirmExpanded, setConfirmExpanded] = useState(true);
  const [retryCounter, setRetryCounter] = useState(0);

  const reportedMode = stateMode ?? computer.controlMode;
  // A status snapshot maps estop to idle. Preserve the stronger live signal.
  const effectiveMode = viewerMode === "estop" ? "estop" : reportedMode;
  const canControl = computer.enabled && computer.botEnabled !== false && computer.daemonOnline && !closeNotice?.revoked;
  const needsCheck = controlUnknown || (viewerReady && viewerMode !== effectiveMode && effectiveMode !== "estop");
  const isTakeover = canControl && !stoppedHere && !needsCheck && !controlBusy && effectiveMode === "human_takeover" &&
    viewerMode === "human_takeover" && !computer.screenLocked && computer.tccReady && !streamError;
  const otherOwnerNotice = describeOtherBotComputerOwner(computer, currentBotId);
  const statusView = describeBotComputerModalStatus(computer, effectiveMode, currentBotId);
  const latestTool = streaming?.tools.length ? streaming.tools[streaming.tools.length - 1] : null;
  const latestToolView = latestTool ? humanizeBotTool(latestTool) : null;
  // Do not put the next decision under the user's finger after an acknowledgement.
  const [original] = useState(() => pendingConfirmations[0]?.confirmation);

  const canDialStream =
    canControl &&
    support.streamProxySupported &&
    !computer.screenLocked &&
    computer.tccReady &&
    (platformOverlay === undefined || overlayState === "ready");
  const canDecide = canDialStream && viewerReady && paintedSource === source && !switching && !streamError
    && !closeNotice && !needsCheck && !stoppedHere && !controlBusy && effectiveMode === "bot_active" && !otherOwnerNotice;
  const firstConfirmation = canDecide && original && pendingConfirmations.find(({ confirmation }) =>
    confirmation.confirmId === original.confirmId && confirmation.turnId === original.turnId
      && confirmation.toolCallId === original.toolCallId && confirmation.argsDigest === original.argsDigest);
  const showApproval = canDecide && !!approval;

  const dispatchToViewer = useCallback((cmd: ViewerOutboundCommand) => {
    const script = buildViewerCommandScript(cmd);
    if (!script) return;
    try {
      webViewRef.current?.injectJavaScript(script);
    } catch {
      /* WebView may be detaching */
    }
  }, []);

  const browserAction = useCallback((input: BrowserInput) => {
    if (switching || browserBusy || source !== "browser" || (input.action !== "status" && !isTakeover)) return;
    if (input.action !== "status" && input.action !== "settings") setTextInput("");
    setBrowserBusy(true);
    setBanner(null);
    dispatchToViewer({ t: "browser", input });
  }, [browserBusy, dispatchToViewer, isTakeover, source, switching]);

  const switchSource = useCallback((target: WatchSource) => {
    if (switching || browserBusy || source === target) return;
    Keyboard.dismiss();
    setTextInput("");
    setBanner(null);
    setSwitching(true);
    dispatchToViewer({ t: "source", source: target });
  }, [browserBusy, dispatchToViewer, source, switching]);

  const teardownLocalStream = useCallback((notifyServer: boolean) => {
    const current = activeStreamRef.current;
    activeStreamRef.current = null;
    setLocalStream(null);
    setViewerReady(false);
    setViewerMode(null);
    setPaintedSource(null);
    setBrowserReady(false);
    setSource("desktop");
    setSwitching(false);
    setBrowserBusy(false);
    setBrowserStatus(null);
    setTextInput("");
    setBanner(null);
    setViewerFps(null);
    setViewerZoom(1);
    if (current) {
      void stopNativeBotComputerStream(current.proxy.localSessionId);
      if (notifyServer) {
        void botStore.closeComputerStream(current.streamSessionId).catch(() => undefined);
      }
    }
  }, [botStore]);

  useEffect(() => {
    if (!browserBusy) return;
    const timer = setTimeout(() => {
      teardownLocalStream(true);
      setStreamError("专属 Chrome 响应超时，操作结果未知。请重新连接并检查页面。");
    }, 45_000);
    return () => clearTimeout(timer);
  }, [browserBusy, teardownLocalStream]);

  useEffect(() => {
    if (!isTakeover) setTextInput("");
  }, [isTakeover]);

  const handleClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    if (bgTimerRef.current) {
      clearTimeout(bgTimerRef.current);
      bgTimerRef.current = null;
    }
    teardownLocalStream(true);
    onClose();
  }, [onClose, teardownLocalStream]);

  // Acquire temporary on-demand Tailnet overlay while this modal is open; release on unmount.
  useEffect(() => {
    if (!platformOverlay) return;
    const release = platformOverlay.acquireTemporaryOverlay();
    return () => {
      release();
    };
  }, [platformOverlay]);

  // Cleanup native stream & server session on unmount.
  useEffect(() => () => {
    closedRef.current = true;
    if (bgTimerRef.current) {
      clearTimeout(bgTimerRef.current);
      bgTimerRef.current = null;
    }
    teardownLocalStream(true);
  }, [teardownLocalStream]);

  // Hardware back closes the modal cleanly.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      handleClose();
      return true;
    });
    return () => sub.remove();
  }, [handleClose]);

  // Tear down native proxy if app stays in background past grace window.
  useEffect(() => {
    const sub = AppState.addEventListener("change", nextState => {
      if (nextState === "active") {
        if (bgTimerRef.current) {
          clearTimeout(bgTimerRef.current);
          bgTimerRef.current = null;
        }
        return;
      }
      if (nextState === "background" && !bgTimerRef.current && activeStreamRef.current) {
        bgTimerRef.current = setTimeout(() => {
          bgTimerRef.current = null;
          if (!closedRef.current && AppState.currentState !== "active") {
            teardownLocalStream(true);
            setCloseNotice({
              revoked: false,
              authFailed: false,
              canRetry: true,
              title: "切至后台已暂停画面流",
              detail: "为节省电量与保障安全，切至后台后已断开直连流，返回后可点击重新连接。",
            });
          }
        }, BACKGROUND_GRACE_MS);
      }
    });
    return () => {
      sub.remove();
      if (bgTimerRef.current) {
        clearTimeout(bgTimerRef.current);
        bgTimerRef.current = null;
      }
    };
  }, [teardownLocalStream]);

  // Both the authenticated control channel and the live stream must agree before input is enabled.
  useEffect(() => {
    if (!localStream || !viewerReady) return;
    dispatchToViewer({ t: "setInputLocked", locked: !isTakeover || switching || paintedSource !== source });
  }, [dispatchToViewer, isTakeover, localStream, viewerReady, switching, paintedSource, source]);

  // Sync trackpad/direct input mode changes to the WebView canvas viewer.
  useEffect(() => {
    if (!localStream) return;
    dispatchToViewer({ t: "setInputMode", inputMode });
  }, [dispatchToViewer, inputMode, localStream]);

  // Tear down local stream if Mac becomes offline, locked, or missing TCC while open.
  useEffect(() => {
    if (!computer.daemonOnline || computer.screenLocked || !computer.tccReady) {
      if (activeStreamRef.current) {
        teardownLocalStream(false);
      }
    }
  }, [computer.daemonOnline, computer.screenLocked, computer.tccReady, teardownLocalStream]);

  // Open stream ticket via /bot/v1 and start native loopback proxy when ready.
  useEffect(() => {
    if (!canDialStream || activeStreamRef.current || openingRef.current || closeNotice?.revoked) {
      return;
    }
    let cancelled = false;
    openingRef.current = true;
    setConnectingStream(true);
    setStreamError(null);
    setCloseNotice(null);

    void (async () => {
      try {
        const opened = await botStore.openComputerStream();
        if (cancelled || closedRef.current) {
          void botStore.closeComputerStream(opened.sessionId).catch(() => undefined);
          return;
        }
        const viewerHtml = buildBotComputerViewerHtml({
          width: opened.display.width,
          height: opened.display.height,
          initialControlMode: opened.controlMode,
          initialInputLocked: true,
          initialInputMode: inputModeRef.current,
        });
        const generation = platformAccount?.currentGeneration() ?? null;
        // CRITICAL: ticket and tlsSpkiSha256B64 are handed strictly to native Kotlin and never passed to WebView JS.
        const proxy = await startNativeBotComputerStream({
          tailnetUrl: opened.tailnetUrl,
          expectedSpkiB64: opened.tlsSpkiSha256B64,
          sessionId: opened.sessionId,
          ticket: opened.ticket,
          generation,
          viewerHtml,
        });
        if (cancelled || closedRef.current) {
          void stopNativeBotComputerStream(proxy.localSessionId);
          void botStore.closeComputerStream(opened.sessionId).catch(() => undefined);
          return;
        }
        const nextStream: ActiveLocalStream = { streamSessionId: opened.sessionId, proxy };
        activeStreamRef.current = nextStream;
        setLocalStream(nextStream);
      } catch (error) {
        if (!cancelled && !closedRef.current) {
          const message = error instanceof Error ? error.message : "建立电脑画面直连失败";
          setStreamError(message);
        }
      } finally {
        openingRef.current = false;
        if (!cancelled && !closedRef.current) setConnectingStream(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [botStore, canDialStream, closeNotice?.revoked, platformAccount, retryCounter]);

  const transferAction: ControlRequest = needsCheck ? "verify" : effectiveMode === "human_takeover" ? "release" : "takeover";
  const canTransfer = canControl && !controlBusy && (transferAction !== "takeover" ||
    (!stoppedHere && canDialStream && viewerReady && !switching && paintedSource === source && !streamError));
  const canStop = canControl && controlBusy !== "estop" && (effectiveMode !== "estop" || !!controlBusy || needsCheck);
  const handleControlAction = async (action: ControlRequest) => {
    const previous = controlRequest.current;
    if (closedRef.current || (action === "estop" ? !canStop || previous?.action === "estop" : !canTransfer || previous)) return;
    // Abort suppresses a late store update. Only the daemon can confirm the remote effect.
    previous?.controller.abort();
    const controller = new AbortController();
    controlRequest.current = { action, controller };
    dispatchToViewer({ t: "setInputLocked", locked: true });
    setControlBusy(action);
    setBanner(null);
    Keyboard.dismiss();
    try {
      if (action === "verify") {
        await botStore.refreshComputerStatus(controller.signal);
        if (!controller.signal.aborted && !closedRef.current) setControlUnknown(false);
        return;
      }
      const res = await botStore.controlComputer(action, controller.signal);
      if (controller.signal.aborted || closedRef.current) return;
      const expected = action === "takeover" ? "human_takeover" : action === "release" ? "idle" : "estop";
      if (!res.ok || res.action !== action || res.controlMode !== expected) {
        throw new Error("电脑回执与请求不一致，请核实控制权");
      }
      setControlUnknown(false);
      if (action === "takeover") {
        setAuxExpanded(true);
        onToast?.("已接管 Mac，Bot 已暂停键鼠操作", "info");
      } else if (action === "release") {
        onToast?.("电脑已确认交还控制权", "success");
      } else {
        setStoppedHere(true);
        onToast?.("电脑已确认急停", "warn");
      }
    } catch (error) {
      if (controller.signal.aborted || closedRef.current) return;
      setControlUnknown(true);
      const msg = error instanceof Error ? error.message : "未收到电脑确认，请核实控制权";
      setBanner(msg);
    } finally {
      if (controlRequest.current?.controller === controller) {
        controlRequest.current = null;
        if (!closedRef.current) setControlBusy(null);
      }
    }
  };

  const handleReconnect = useCallback(() => {
    teardownLocalStream(true);
    setStreamError(null);
    setCloseNotice(null);
    setBanner(null);
    if (platformOverlay && overlayState !== "ready") {
      platformOverlay.refresh({ recover: true });
    }
    void botStore.refreshComputerStatus().catch(() => undefined);
    setRetryCounter(c => c + 1);
  }, [botStore, overlayState, platformOverlay, teardownLocalStream]);

  const handleViewerMessage = useCallback((event: { nativeEvent: { data: string } }) => {
    const parsed = parseViewerInboundMessage(event.nativeEvent.data);
    if (!parsed) return;
    switch (parsed.t) {
      case "viewer/ready":
        setViewerReady(true);
        setViewerMode(parsed.mode);
        setBrowserReady(parsed.browserReady === true);
        if (parsed.browserReady && initialChrome.current) switchSource("browser");
        setViewerFps(parsed.fps);
        setStreamError(null);
        setCloseNotice(null);
        return;
      case "viewer/blank":
        setPaintedSource(null);
        setViewerZoom(1);
        setTextInput("");
        return;
      case "viewer/painted":
        setPaintedSource(parsed.source);
        return;
      case "viewer/source":
        initialChrome.current = parsed.source === "browser";
        setSource(parsed.source);
        setSwitching(false);
        setBrowserStatus(null);
        setViewerZoom(1);
        setTextInput("");
        if (parsed.source === "browser") {
          setBrowserBusy(true);
          dispatchToViewer({ t: "browser", input: { action: "status" } });
        }
        return;
      case "viewer/browser":
        setBrowserBusy(false);
        setBrowserStatus(parsed.status);
        return;
      case "viewer/browserError":
        setBrowserBusy(false);
        setSwitching(false);
        setBanner(`专属 Chrome 操作失败 · ${parsed.error}`);
        return;
      case "viewer/state":
        setViewerMode(parsed.mode);
        if (parsed.fps !== undefined) setViewerFps(parsed.fps);
        return;
      case "viewer/zoom":
        setViewerZoom(parsed.zoom);
        return;
      case "viewer/stats":
        setViewerFps(Math.round(parsed.fps));
        setViewerZoom(parsed.zoom);
        return;
      case "viewer/revoked": {
        const notice = describeComputerStreamClose(parsed.code ?? 4008, parsed.reason);
        setCloseNotice(notice);
        teardownLocalStream(false);
        return;
      }
      case "viewer/closed": {
        if (closedRef.current) return;
        const notice = describeComputerStreamClose(parsed.code, parsed.reason);
        setCloseNotice(notice);
        teardownLocalStream(false);
        return;
      }
      case "viewer/error": {
        const msg = parsed.code ? humanizeBotComputerError(parsed.code, parsed.message) : parsed.message;
        setBanner(msg);
        return;
      }
      default:
        return;
    }
  }, [dispatchToViewer, switchSource, teardownLocalStream]);

  const handleSendText = useCallback(() => {
    const trimmed = textInput;
    if (!trimmed || !isTakeover) return;
    dispatchToViewer({ t: "sendKey", action: "type", text: trimmed, mode: "auto" });
    setTextInput("");
  }, [dispatchToViewer, isTakeover, textInput]);

  const onShouldStartLoad = useCallback(
    (request: { url: string }) => {
      const origin = localStream?.proxy.localOrigin ?? "";
      const allowed = origin !== "" && isAllowedBotComputerNavigation(request.url, origin);
      if (!allowed) {
        setBanner("已拦截外部或非法导航请求");
      }
      return allowed;
    },
    [localStream?.proxy.localOrigin],
  );

  // Determine blocking overlay state (priority: old APK > revoked > Mac offline/locked/TCC > Tailnet > stream error/closed)
  const blocker = useMemo(() => {
    if (!support.streamProxySupported) {
      return {
        tone: "warn" as const,
        title: "当前安装包不支持电脑屏幕直连",
        detail: "当前 App 安装包版本过低，缺少原生 Tailnet 画面流桥接模块。请更新至最新 Release APK 后使用（对话内的配置查询与审批命令不受影响）。",
        actionLabel: "关闭",
        onAction: handleClose,
      };
    }
    if (closeNotice?.revoked) {
      return {
        tone: "danger" as const,
        title: closeNotice.title,
        detail: closeNotice.detail,
        actionLabel: "返回聊天页",
        onAction: handleClose,
      };
    }
    if (!computer.daemonOnline) {
      return {
        tone: "muted" as const,
        title: "Mac mini 守护进程未连接",
        detail: humanizeBotComputerError("computer/unavailable"),
        actionLabel: "刷新状态",
        onAction: handleReconnect,
      };
    }
    if (computer.screenLocked) {
      return {
        tone: "danger" as const,
        title: "Mac 当前已锁屏",
        detail: humanizeBotComputerError("computer/screen-locked"),
        actionLabel: "已解锁，重新检查",
        onAction: handleReconnect,
      };
    }
    if (!computer.tccReady) {
      return {
        tone: "danger" as const,
        title: "Mac 缺少系统授权（TCC）",
        detail: humanizeBotComputerError("computer/permission-missing"),
        actionLabel: "已授权，重新检查",
        onAction: handleReconnect,
      };
    }
    if (platformOverlay && overlayState !== "ready") {
      if (overlayState === "blocked" || overlayState === "unregistered" || overlayState === "pending") {
        return {
          tone: "danger" as const,
          title: "手机暂未获得 Tailnet 入网授权",
          detail: "电脑屏幕直连需经内嵌 Tailscale P2P 加密传输，请先在账号/电脑管理页确认手机接入已获批。",
          actionLabel: "关闭",
          onAction: handleClose,
        };
      }
      const stepHint =
        overlayState === "enrolling"
          ? "正在按需启动内嵌 Tailscale 节点并完成入网登记…"
          : overlayState === "reporting"
            ? "正在确认 Tailnet 路由状态…"
            : overlayState === "retrying"
              ? "Tailnet 入网暂时波动，正在自动重试…"
              : "正在按需激活 Tailnet 加密直连通道…";
      return {
        tone: "loading" as const,
        title: "正在接入 Tailnet 直连网络",
        detail: stepHint,
        actionLabel: "重试入网",
        onAction: () => platformOverlay.refresh({ recover: true }),
      };
    }
    if (closeNotice) {
      return {
        tone: closeNotice.authFailed ? ("danger" as const) : ("warn" as const),
        title: closeNotice.title,
        detail: closeNotice.detail,
        actionLabel: "重新连接",
        onAction: handleReconnect,
      };
    }
    if (streamError) {
      return {
        tone: "danger" as const,
        title: "无法建立 Mac 屏幕直连",
        detail: streamError,
        actionLabel: "重试连接",
        onAction: handleReconnect,
      };
    }
    return null;
  }, [
    closeNotice,
    computer.daemonOnline,
    computer.screenLocked,
    computer.tccReady,
    handleClose,
    handleReconnect,
    overlayState,
    platformOverlay,
    streamError,
    support.streamProxySupported,
  ]);

  const waiting = controlBusy && ({ takeover: "正在请求接管", release: "正在交还电脑", estop: "正在急停", verify: "正在核实控制权" })[controlBusy];
  const status = closeNotice?.revoked ? "控制权限已收回" : waiting ?? (needsCheck ? "控制权待核实"
    : effectiveMode === "estop" ? "电脑已确认急停" : isTakeover ? "你正在控制" : statusView.label);
  const StatusIcon = closeNotice?.revoked ? LockIcon : waiting ? ClockIcon : needsCheck ? QuestionCircleIcon
    : effectiveMode === "estop" ? EmergencyStopIcon : !computer.daemonOnline ? OfflineIcon
    : computer.screenLocked || !computer.tccReady ? LockIcon : effectiveMode === "human_takeover" ? HandIcon
    : effectiveMode === "yielding" ? PauseIcon : effectiveMode === "bot_active" ? ControlIcon : EyeIcon;
  const statusColor = closeNotice?.revoked || controlBusy === "estop" || effectiveMode === "estop" ? colors.danger
    : needsCheck || controlBusy ? colors.warn : isTakeover ? colors.mentionInk : statusView.tone === "online" ? colors.online
    : statusView.tone === "warn" ? colors.warn : statusView.tone === "danger" ? colors.danger : colors.textSecondary;
  const TransferIcon = controlBusy ? ClockIcon : needsCheck ? RefreshIcon : transferAction === "release" ? ControlIcon : HandIcon;
  const transferLabel = waiting && controlBusy !== "estop" ? waiting : needsCheck ? "核实控制权"
    : transferAction === "release" ? "交还 Bot" : effectiveMode === "estop" && !stoppedHere ? "重新接管" : "接管电脑";
  const showProgress = !showApproval && !isTakeover && !needsCheck && !controlBusy && effectiveMode === "bot_active" && !!(latestToolView || streaming?.text.trim());
  const controlButtons = (
    <View style={[styles.controlBar, compact && { paddingHorizontal: metrics.space.md, paddingVertical: 6,
      paddingBottom: bottomControls ? insets.bottom + 6 : 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={transferLabel}
        accessibilityState={{ disabled: !canTransfer, busy: !!controlBusy && controlBusy !== "estop" }}
        disabled={!canTransfer} onPress={() => void handleControlAction(transferAction)}
        style={({ pressed }) => [styles.takeoverBtn, compact && { flex: 1 }, {
          backgroundColor: colors.text, opacity: !canTransfer ? 0.48 : pressed ? 0.82 : 1,
        }]}>
        <TransferIcon size={17} color={colors.invert} />
        <Text style={text(fonts.small, { color: colors.invert, weight: "700", flexShrink: 1 })}>{transferLabel}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={controlBusy === "estop" ? "正在急停" : "紧急停止电脑操作"}
        accessibilityState={{ disabled: !canStop, busy: controlBusy === "estop" }}
        disabled={!canStop} onPress={() => void handleControlAction("estop")}
        style={({ pressed }) => [styles.estopBtn, { backgroundColor: colors.danger, opacity: !canStop ? 0.48 : pressed ? 0.82 : 1 }]}>
        <EmergencyStopIcon size={18} color={colors.invert} />
        <Text style={text(fonts.small, { color: colors.invert, weight: "700" })}>
          {controlBusy === "estop" ? "急停中" : "急停"}
        </Text>
      </Pressable>
    </View>
  );

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        {
          zIndex: 110,
          elevation: 110,
          backgroundColor: colors.bg,
          ...screenEdges(insets),
        },
      ]}
    >
      {/* Top control bar */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭电脑屏幕"
          onPress={handleClose}
          style={({ pressed }) => [
            styles.iconBtn,
            { backgroundColor: pressed ? colors.bgRow : "transparent" },
          ]}
        >
          <CloseIcon size={16} color={colors.text} />
        </Pressable>

        <View style={styles.statusCluster} accessible accessibilityLabel={status}
          accessibilityLiveRegion={controlBusy === "estop" || effectiveMode === "estop" ? "assertive" : "polite"}>
          <StatusIcon size={21} color={statusColor} />
          <Text numberOfLines={2} style={text(fonts.small, { color: statusColor, weight: "700", flexShrink: 1 })}>{status}</Text>
          {!compact && viewerReady && viewerFps !== null ? (
            <Text style={text(fonts.micro, { color: colors.textTertiary, mono: true })}>
              {`${viewerFps}fps`}
            </Text>
          ) : null}
        </View>

        <View style={styles.topActions}>
          {viewerZoom > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`当前为适屏的 ${Math.round(viewerZoom * 100)}%，恢复适屏`}
              onPress={() => {
                dispatchToViewer({ t: "resetView" });
              }}
              style={({ pressed }) => [
                styles.compactChip,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                },
              ]}
            >
              <FitIcon size={18} color={colors.text} />
              <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>适屏</Text>
            </Pressable>
          ) : null}

          {orientation.supported ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={orientation.isLandscape ? "切换为竖屏" : "切换为横屏"}
              onPress={orientation.toggleLandscape}
              style={({ pressed }) => [
                styles.compactChip,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                },
              ]}
            >
              <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>
                {orientation.isLandscape ? "竖屏" : "横屏"}
              </Text>
            </Pressable>
          ) : null}

          {!compact && controlButtons}
        </View>
      </View>
      {compact && !bottomControls && controlButtons}

      {/* Secondary live notices (host busy yielding / other Bot owner / error banner) */}
      {banner || effectiveMode === "yielding" || otherOwnerNotice ? (
        <View
          style={[
            styles.noticeStrip,
            { backgroundColor: colors.bgRow, borderBottomColor: colors.hairline },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            numberOfLines={2}
            style={text(fonts.tiny, { color: colors.warn, flex: 1 })}
          >
            {banner ??
              (effectiveMode === "yielding"
                ? (stateReason?.trim()
                    ? `本机使用中，Bot 已礼让（${stateReason.trim()}）`
                    : "检测到你正在 Mac 本机操作键鼠，Bot 已自动礼让")
                : `${otherOwnerNotice!.message}，当前 Bot 将自动排队等待`)}
          </Text>
          {banner ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭提示"
              onPress={() => setBanner(null)}
              hitSlop={8}
            >
              <CloseIcon size={12} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {browserReady && localStream && !blocker ? (
        <BotChromeBar key={localStream.proxy.localSessionId} source={source} switching={switching}
          busy={browserBusy} status={browserStatus} takeover={isTakeover} error={banner}
          onSwitch={switchSource} onAction={browserAction} />
      ) : null}

      {/* Main desktop canvas viewport */}
      <View style={styles.canvasWrap}>
        {localStream && !blocker ? (
          <WebView
            key={localStream.proxy.localSessionId}
            ref={node => {
              webViewRef.current = node;
            }}
            source={{ uri: localStream.proxy.bootstrapUrl }}
            style={styles.webView}
            originWhitelist={[localStream.proxy.localOrigin]}
            javaScriptEnabled
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            thirdPartyCookiesEnabled={false}
            mixedContentMode="never"
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={onShouldStartLoad}
            onMessage={event => {
              if (activeStreamRef.current === localStream) handleViewerMessage(event);
            }}
            onError={(event: { nativeEvent: { description?: string } }) => {
              setStreamError(event.nativeEvent.description || "查看器页面加载失败");
            }}
          />
        ) : null}

        {/* Connecting indicator while proxy starts or awaits first frame */}
        {!blocker && (connectingStream || (localStream && !viewerReady)) ? (
          <View
            pointerEvents="none"
            style={[
              styles.loadingPill,
              { backgroundColor: colors.bgHeader, borderColor: colors.border },
            ]}
          >
            <BusyIndicator size="small" color={colors.text} />
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
              {connectingStream ? "正在建立 Tailnet 加密直连…" : "正在等待 Mac 副屏画面…"}
            </Text>
          </View>
        ) : null}

        {/* Blocker card for locked / missing TCC / old APK / Tailnet wait / revoked / disconnect */}
        {blocker ? (
          <View style={styles.blockerOverlay}>
            <View
              style={[
                styles.blockerCard,
                { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong },
              ]}
            >
              <View style={styles.blockerHeader}>
                {blocker.tone === "loading" ? (
                  <BusyIndicator size="small" color={colors.text} />
                ) : (
                  <AlertCircleIcon
                    size={18}
                    color={blocker.tone === "danger" ? colors.danger : blocker.tone === "warn" ? colors.warn : colors.textSecondary}
                  />
                )}
                <Text style={text(fonts.title, { color: colors.text, weight: "600", flex: 1 })}>
                  {blocker.title}
                </Text>
              </View>
              <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.5) })}>
                {blocker.detail}
              </Text>
              <View style={styles.blockerActions}>
                <ActionButton
                  label={blocker.actionLabel}
                  size="sm"
                  variant={blocker.tone === "danger" && closeNotice?.revoked ? "danger" : "primary"}
                  onPress={blocker.onAction}
                />
                {blocker.onAction !== handleClose ? (
                  <ActionButton label="返回聊天页" size="sm" onPress={handleClose} />
                ) : null}
              </View>
            </View>
          </View>
        ) : null}

        {/* Floating pending confirmation card (e.g. bot_computer_exec approval directly inside screen) */}
        {firstConfirmation ? (
          <View style={styles.floatingConfirmWrap}>
            {confirmExpanded ? (
              <View style={{ gap: metrics.space.xs }}>
                <View style={[styles.floatingConfirmBar, { backgroundColor: colors.bgHeader, borderColor: colors.warn }]}>
                  <Text style={text(fonts.tiny, { color: colors.warn, weight: "600", flex: 1 })}>
                    {`有 ${pendingConfirmations.length} 项待审批操作`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="折叠审批卡片"
                    onPress={() => setConfirmExpanded(false)}
                    style={styles.collapseToggle}
                  >
                    <Text style={text(fonts.micro, { color: colors.textSecondary, weight: "600" })}>收起</Text>
                  </Pressable>
                </View>
                <ScrollView style={{ maxHeight: orientation.isLandscape ? 220 : 320 }} nestedScrollEnabled>
                  <BotConfirmationCard
                    key={firstConfirmation.confirmation.confirmId}
                    confirmation={firstConfirmation.confirmation}
                    routeChanged={firstConfirmation.routeChanged}
                    privateChat
                    answerable
                    busy={firstConfirmation.submitting}
                    error={firstConfirmation.error}
                    onRespond={(decision: BotConfirmDecision) => {
                      void botStore.respondConfirmation(firstConfirmation.confirmation.confirmId, decision);
                    }}
                  />
                </ScrollView>
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="展开待审批确认卡片"
                onPress={() => setConfirmExpanded(true)}
                style={[styles.floatingConfirmBar, { backgroundColor: colors.bgHeader, borderColor: colors.warn }]}
              >
                <AlertCircleIcon size={14} color={colors.warn} />
                <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.warn, weight: "600", flex: 1 })}>
                  {firstConfirmation.routeChanged ? "目标已改选，原确认已失效（点击处理）" : `待审批：${firstConfirmation.confirmation.title || firstConfirmation.confirmation.toolName}（点击处理）`}
                </Text>
              </Pressable>
            )}
          </View>
        ) : null}
      </View>

      {showApproval && <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.42 }} nestedScrollEnabled
        contentContainerStyle={{ paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm }}>
        {approval}
      </ScrollView>}
      {/* Watch-mode collapsible Bot progress strip */}
      {showProgress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={progressExpanded ? "收起 Bot 执行进度" : "展开 Bot 执行进度"}
          onPress={() => setProgressExpanded(prev => !prev)}
          style={[
            styles.progressStrip,
            {
              backgroundColor: colors.bgHeader,
              borderTopColor: colors.border,
              paddingBottom: bottomControls ? 6 : insets.bottom + 4,
            },
          ]}
        >
          <View style={styles.progressHeader}>
            <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "600", flex: 1 })}>
              {latestToolView ? latestToolView.label : "Bot 正在回复…"}
            </Text>
            <ChevronDownIcon
              size={11}
              color={colors.textSecondary}
              style={{ transform: [{ rotate: progressExpanded ? "0deg" : "180deg" }] }}
            />
          </View>
          {progressExpanded ? (
            <Text
              numberOfLines={3}
              style={text(fonts.micro, { color: colors.textSecondary, marginTop: 4 })}
            >
              {latestToolView?.detail || streaming?.text.trim() || "正在持续处理中…"}
            </Text>
          ) : null}
        </Pressable>
      ) : null}

      {/* Takeover-mode collapsible touch & keyboard auxiliary bar */}
      {isTakeover && !switching && paintedSource === source ? (
        <View
          style={[
            styles.auxPanel,
            {
              backgroundColor: colors.bgHeader,
              borderTopColor: colors.border,
              paddingBottom: bottomControls ? 6 : insets.bottom + 4,
            },
          ]}
        >
          <View style={styles.auxHeader}>
            <View style={styles.modeToggleGroup}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切换为触控板模式"
                accessibilityState={{ selected: inputMode === "trackpad" }}
                onPress={() => setInputMode("trackpad")}
                style={[
                  styles.modePill,
                  {
                    backgroundColor: inputMode === "trackpad" ? colors.text : colors.bgPill,
                  },
                ]}
              >
                <Text
                  style={text(fonts.micro, {
                    color: inputMode === "trackpad" ? colors.invert : colors.textSecondary,
                    weight: "600",
                  })}
                >
                  触控板
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切换为直点模式"
                accessibilityState={{ selected: inputMode === "direct" }}
                onPress={() => setInputMode("direct")}
                style={[
                  styles.modePill,
                  {
                    backgroundColor: inputMode === "direct" ? colors.text : colors.bgPill,
                  },
                ]}
              >
                <Text
                  style={text(fonts.micro, {
                    color: inputMode === "direct" ? colors.invert : colors.textSecondary,
                    weight: "600",
                  })}
                >
                  直点
                </Text>
              </Pressable>
            </View>

            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>
              {inputMode === "trackpad"
                ? "单指移动 · 轻点左键 · 双指右键/滚轮"
                : "指哪点哪 · 双指缩放/右键"}
            </Text>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={auxExpanded ? "收起快捷键盘栏" : "展开快捷键盘栏"}
              onPress={() => setAuxExpanded(prev => !prev)}
              style={({ pressed }) => [
                styles.compactChip,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                  flexDirection: "row",
                  gap: 4,
                },
              ]}
            >
              <KeyboardIcon size={12} color={colors.textSecondary} />
              <Text style={text(fonts.micro, { color: colors.textSecondary, weight: "600" })}>
                {auxExpanded ? "收起" : "键盘"}
              </Text>
            </Pressable>
          </View>

          {auxExpanded ? (
            <View style={{ gap: metrics.space.xs + 2 }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.shortcutRow}
              >
                {BOT_COMPUTER_QUICK_KEYS.filter(item => source !== "browser" || !["cmd_c", "cmd_v", "cmd_space"].includes(item.id)).map(item => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={item.accessibilityLabel}
                    onPress={() => dispatchToViewer(item.command)}
                    style={({ pressed }) => [
                      styles.keyCap,
                      {
                        backgroundColor: pressed ? colors.bgRow : colors.bgPill,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Text style={text(fonts.tiny, { color: colors.text, weight: "600", mono: true })}>
                      {item.label}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>

              <View style={styles.textInputRow}>
                <TextInput
                  accessibilityLabel="输入发送到 Mac 的文本"
                  autoCorrect={false}
                  autoComplete="off"
                  maxLength={4000}
                  secureTextEntry={source === "browser"}
                  placeholder={source === "browser" ? "发送到当前网页输入框（隐藏文字）" : "输入中英文整句后直接发送到 Mac（不进入聊天记录）…"}
                  placeholderTextColor={colors.textTertiary}
                  value={textInput}
                  onChangeText={setTextInput}
                  returnKeyType="send"
                  onSubmitEditing={handleSendText}
                  style={text(fonts.small, {
                    color: colors.text,
                    flex: 1,
                    minHeight: 38,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: 6,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.bg,
                  })}
                />
                <ActionButton
                  label="发送"
                  size="sm"
                  variant="primary"
                  disabled={!textInput.length}
                  onPress={handleSendText}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Minimal watch-only footer when no streaming progress is active */}
      {!isTakeover && !showProgress && !showApproval ? (
        <View
          style={[
            styles.watchFooter,
            {
              backgroundColor: colors.bgHeader,
              borderTopColor: colors.border,
              paddingBottom: bottomControls ? 6 : insets.bottom + 4,
            },
          ]}
        >
          <EyeIcon size={16} color={colors.textSecondary} />
          <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
            {controlBusy ? "已锁定输入，等待电脑确认" : needsCheck ? "已锁定输入，请核实控制权"
              : stoppedHere ? "本次控制已结束。如需重新接管，请关闭后重新打开屏幕。"
              : effectiveMode === "estop" ? "已急停，仅可查看。不会自动恢复操作。"
              : viewerReady ? "仅查看 · 双指缩放平移，接管后可操作" : "尚未连上画面，输入已锁定"}
          </Text>
          {!controlBusy && !closeNotice?.revoked && <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新画面连接"
            onPress={handleReconnect}
            style={({ pressed }) => [
              styles.refreshMiniBtn,
              { backgroundColor: pressed ? colors.bgRow : "transparent" },
            ]}
          >
            <RefreshIcon size={14} color={colors.textSecondary} />
          </Pressable>}
        </View>
      ) : null}
      {bottomControls && controlButtons}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: metrics.space.xs,
    paddingVertical: metrics.space.xs,
    gap: metrics.space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  statusCluster: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  compactChip: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: "row",
    gap: 5,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  controlBar: {
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
  },
  takeoverBtn: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 23,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  estopBtn: {
    minHeight: 48,
    paddingHorizontal: 18,
    borderRadius: 23,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  noticeStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  canvasWrap: {
    flex: 1,
    backgroundColor: "#000000",
    position: "relative",
  },
  webView: {
    flex: 1,
    backgroundColor: "#000000",
  },
  loadingPill: {
    position: "absolute",
    top: metrics.space.sm,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
  },
  blockerOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: metrics.space.lg,
  },
  blockerCard: {
    width: "100%",
    maxWidth: 440,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    padding: metrics.space.lg,
    gap: metrics.space.md,
  },
  blockerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  blockerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.sm,
  },
  floatingConfirmWrap: {
    position: "absolute",
    left: metrics.space.sm,
    right: metrics.space.sm,
    bottom: metrics.space.sm,
  },
  floatingConfirmBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: metrics.space.md,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  collapseToggle: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  progressStrip: {
    paddingHorizontal: metrics.space.md,
    paddingTop: metrics.space.xs + 2,
    borderTopWidth: 1,
  },
  progressHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  auxPanel: {
    paddingHorizontal: metrics.space.md,
    paddingTop: metrics.space.xs + 2,
    borderTopWidth: 1,
    gap: metrics.space.xs + 2,
  },
  auxHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  modeToggleGroup: {
    flexDirection: "row",
    gap: 4,
  },
  modePill: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  shortcutRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  keyCap: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  textInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
  },
  watchFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    paddingTop: 6,
    borderTopWidth: 1,
  },
  refreshMiniBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
});
