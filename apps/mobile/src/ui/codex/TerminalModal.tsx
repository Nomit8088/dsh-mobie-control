/**
 * Full-screen interactive DSH terminal modal (CET-085).
 *
 * Shared by Managed (`/mobile/v3`) and Personal Direct (`/personal/workbench/v1`)
 * sessions via {@link TerminalTransport}. Follows the Cetus minimalist visual
 * grammar (`TopBar`, `CodexSheet`, `palette.ts`) and reads live terminal styles
 * from `ThemeProvider`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import {
  TERMINAL_CURSOR_OPTIONS,
  TERMINAL_FONT_SIZE_OPTIONS,
  TERMINAL_THEME_OPTIONS,
  resolveTerminalFontMetrics,
  resolveTerminalPalette,
} from "../../theme/terminal-themes.ts";
import { buildTerminalDocument } from "../../terminal/document.ts";
import {
  TerminalSessionController,
  type TerminalScreenSink,
  type TerminalTransport,
} from "../../store/terminal.ts";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ChevronRightIcon, MoreIcon, PlusIcon } from "./icons.tsx";
import { ScalePressable, useHaptics } from "./Motion.tsx";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface TerminalModalProps {
  visible: boolean;
  sessionId: string;
  sessionTitle: string;
  transport: TerminalTransport | null;
  onClose: () => void;
  onOpenAppearanceSettings?: () => void;
}

type TerminalSubSheet = null | "new" | "more" | "rename" | "style";

function shortenPath(path: string | undefined): string {
  if (!path) return "";
  const normalized = path.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `…/${parts.slice(-2).join("/")}`;
}

function applyCtrlModifier(input: string): string {
  if (input.length !== 1) return input;
  const code = input.toUpperCase().charCodeAt(0);
  if (code >= 64 && code <= 95) {
    return String.fromCharCode(code - 64);
  }
  return input;
}

function makeNonce(): string {
  return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

const EMPTY_SNAP_SUB = () => () => {};

export function TerminalModal({
  visible,
  sessionId,
  sessionTitle,
  transport,
  onClose,
  onOpenAppearanceSettings,
}: TerminalModalProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const haptics = useHaptics();
  const {
    settings,
    resolvedScheme,
    setTerminalTheme,
    setTerminalFontSize,
    setTerminalCursorStyle,
  } = useTheme();

  const palette = useMemo(
    () => resolveTerminalPalette(settings.terminalTheme, resolvedScheme),
    [settings.terminalTheme, resolvedScheme],
  );
  const fontMetrics = useMemo(
    () => resolveTerminalFontMetrics(settings.terminalFontSize),
    [settings.terminalFontSize],
  );

  const [subSheet, setSubSheet] = useState<TerminalSubSheet>(null);
  const [cmdBarOpen, setCmdBarOpen] = useState(false);
  const [cmdDraft, setCmdDraft] = useState("");
  const [ctrlSticky, setCtrlSticky] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [viewportDims, setViewportDims] = useState<{ cols: number; rows: number }>({ cols: 80, rows: 24 });

  const webViewRef = useRef<{ injectJavaScript(script: string): void } | null>(null);
  const webReadyRef = useRef(false);
  const pendingWebMessagesRef = useRef<Array<Record<string, unknown>>>([]);
  const nonceRef = useRef<string>(makeNonce());
  const dimsRef = useRef<{ cols: number; rows: number }>({ cols: 80, rows: 24 });
  const ctrlStickyRef = useRef(false);
  ctrlStickyRef.current = ctrlSticky;

  const postToWeb = useCallback((payload: Record<string, unknown>) => {
    if (!webReadyRef.current || !webViewRef.current) {
      pendingWebMessagesRef.current.push(payload);
      if (pendingWebMessagesRef.current.length > 256) {
        pendingWebMessagesRef.current.splice(0, pendingWebMessagesRef.current.length - 256);
      }
      return;
    }
    const script = `window.__CETUS_TERMINAL_RECEIVE__&&window.__CETUS_TERMINAL_RECEIVE__(${JSON.stringify(payload)});true;`;
    webViewRef.current.injectJavaScript(script);
  }, []);

  const sink = useMemo<TerminalScreenSink>(
    () => ({
      onSnapshot: (screen, cols, rows) => {
        pendingWebMessagesRef.current = [];
        postToWeb({ type: "snapshot", screen, cols, rows });
      },
      onOutput: (data) => {
        postToWeb({ type: "output", data });
      },
      onClear: () => {
        postToWeb({ type: "clear" });
      },
    }),
    [postToWeb],
  );

  // Recreate controller whenever visibility, transport scope, or session changes
  const controller = useMemo(() => {
    if (!visible || !transport) return null;
    nonceRef.current = makeNonce();
    webReadyRef.current = false;
    pendingWebMessagesRef.current = [];
    return new TerminalSessionController(transport, sessionId, sink);
  }, [visible, transport, sessionId, sink]);

  const emptyState = useMemo(
    () => ({
      scopeKey: transport?.scopeKey ?? "",
      sessionId,
      items: [],
      environment: null,
      shells: [],
      activeTerminalId: null,
      attachId: null,
      writable: false,
      status: "idle" as const,
      banner: null,
      error: null,
      busy: false,
      pendingHandBackConfirm: null,
    }),
    [transport?.scopeKey, sessionId],
  );

  const state = useSyncExternalStore(
    controller?.subscribe ?? EMPTY_SNAP_SUB,
    controller?.getSnapshot ?? (() => emptyState),
  );

  useEffect(() => {
    if (!controller) return;
    void controller.open(dimsRef.current.cols, dimsRef.current.rows, true);
    return () => {
      controller.dispose();
    };
  }, [controller]);

  // Initial static HTML for this modal mount (subsequent theme/font changes push via postMessage without reloading)
  const initialHtml = useMemo(() => {
    if (!visible) return "";
    return buildTerminalDocument({
      nonce: nonceRef.current,
      palette,
      fontSize: fontMetrics.px,
      lineHeight: fontMetrics.lineHeight,
    });
    // Only rebuild document when controller identity changes; live style updates go through postToWeb("config").
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, controller]);

  const syncWebConfig = useCallback(() => {
    postToWeb({
      type: "config",
      theme: {
        background: palette.background,
        foreground: palette.foreground,
        cursor: palette.cursor,
        cursorText: palette.cursorText,
        selection: palette.selection,
        ansi: palette.ansi,
      },
      fontSize: fontMetrics.px,
      lineHeight: fontMetrics.lineHeight,
      cursorStyle: settings.terminalCursorStyle,
      writable: state.writable && state.status !== "disconnected" && state.status !== "revoked",
    });
  }, [palette, fontMetrics, settings.terminalCursorStyle, state.writable, state.status, postToWeb]);

  useEffect(() => {
    if (!visible) return;
    syncWebConfig();
  }, [visible, syncWebConfig]);

  // Handle Agent hand-back confirmation dialog
  useEffect(() => {
    const confirm = state.pendingHandBackConfirm;
    if (!confirm || !controller) return;
    Alert.alert(
      "归还终端给 Agent？",
      `「${confirm.title}」当前仍在运行前景任务或存在未确认状态。确认归还后，Agent 将重新接管控制权。`,
      [
        { text: "暂不归还", style: "cancel", onPress: () => controller.dismissHandBackConfirm() },
        {
          text: "确认归还",
          onPress: () => {
            void controller.requestHandBack(confirm.terminalId, true);
          },
        },
      ],
    );
  }, [state.pendingHandBackConfirm, controller]);

  const activeTerminal = useMemo(
    () => state.items.find((item) => item.id === state.activeTerminalId) ?? null,
    [state.items, state.activeTerminalId],
  );

  const sendTyped = useCallback(
    (raw: string) => {
      if (!controller || !raw) return;
      let payload = raw;
      if (ctrlStickyRef.current && raw.length === 1) {
        payload = applyCtrlModifier(raw);
        setCtrlSticky(false);
      }
      void controller.sendInput(payload, true);
    },
    [controller],
  );

  const handleWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      if (!controller) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.nativeEvent.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.nonce !== nonceRef.current) return;
      if (msg.type === "ready") {
        webReadyRef.current = true;
        if (typeof msg.cols === "number" && typeof msg.rows === "number") {
          dimsRef.current = { cols: msg.cols, rows: msg.rows };
          setViewportDims({ cols: msg.cols, rows: msg.rows });
          void controller.sendResize(msg.cols, msg.rows);
        }
        syncWebConfig();
        const queued = pendingWebMessagesRef.current.splice(0);
        for (const item of queued) {
          postToWeb(item);
        }
      } else if (msg.type === "resize") {
        if (typeof msg.cols === "number" && typeof msg.rows === "number") {
          dimsRef.current = { cols: msg.cols, rows: msg.rows };
          setViewportDims({ cols: msg.cols, rows: msg.rows });
          void controller.sendResize(msg.cols, msg.rows);
        }
      } else if (msg.type === "input" && typeof msg.data === "string") {
        sendTyped(msg.data);
      } else if (msg.type === "reply" && typeof msg.data === "string") {
        // Terminal protocol auto-replies MUST use typed: false so observing Agent terminals never triggers accidental takeover.
        void controller.sendInput(msg.data, false);
      }
    },
    [controller, postToWeb, sendTyped, syncWebConfig],
  );

  const handleSendCommandDraft = useCallback(() => {
    if (!controller) return;
    const value = cmdDraft;
    setCmdDraft("");
    void controller.sendInput(`${value}\r`, true);
    haptics("selection");
  }, [controller, cmdDraft, haptics]);

  const handleCloseActiveTerminal = useCallback(() => {
    if (!controller || !activeTerminal) return;
    setSubSheet(null);
    Alert.alert(
      "关闭此终端？",
      `将终止宿主机上的「${activeTerminal.title}」进程。如果只是暂时离开，点左上角关闭页面即可保持后台运行。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "关闭终端",
          style: "destructive",
          onPress: () => {
            void controller.closeTerminal(activeTerminal.id);
          },
        },
      ],
    );
  }, [controller, activeTerminal]);

  const handleBannerAction = useCallback(() => {
    if (!controller || !state.banner?.action) return;
    if (state.banner.action === "handback" && activeTerminal) {
      void controller.requestHandBack(activeTerminal.id, false);
    } else if (state.banner.action === "reconnect") {
      void controller.open(dimsRef.current.cols, dimsRef.current.rows, false);
    } else if (state.banner.action === "reopen") {
      void controller.createTerminal(dimsRef.current.cols, dimsRef.current.rows);
    }
  }, [controller, state.banner, activeTerminal]);

  const handleKeyPress = useCallback(
    (seq: string) => {
      haptics("selection");
      if (seq === "CTRL_TOGGLE") {
        setCtrlSticky((prev) => !prev);
        return;
      }
      if (seq === "CMD_TOGGLE") {
        setCmdBarOpen((prev) => !prev);
        return;
      }
      setCtrlSticky(false);
      void controller?.sendInput(seq, true);
    },
    [controller, haptics],
  );

  const subtitleText = useMemo(() => {
    if (activeTerminal) {
      const dir = shortenPath(activeTerminal.cwd || state.environment?.cwd);
      const dims = `${activeTerminal.cols || viewportDims.cols}×${activeTerminal.rows || viewportDims.rows}`;
      return dir ? `${dir} · ${dims}` : dims;
    }
    return sessionTitle;
  }, [activeTerminal, state.environment?.cwd, viewportDims, sessionTitle]);

  const inputLocked = !state.writable
    || state.status === "disconnected"
    || state.status === "revoked"
    || state.status === "exited"
    || state.status === "failed";

  const bannerToneStyle = state.banner
    ? state.banner.tone === "danger"
      ? { bg: colors.dangerSoft, fg: colors.danger }
      : state.banner.tone === "warning"
        ? { bg: colors.bgRow, fg: colors.text }
        : { bg: colors.accentSoft, fg: colors.accent }
    : null;

  const accessoryKeys = useMemo(
    () => [
      { id: "esc", label: "Esc", seq: "\x1b" },
      { id: "tab", label: "Tab", seq: "\t" },
      { id: "ctrl", label: "Ctrl", seq: "CTRL_TOGGLE", active: ctrlSticky },
      { id: "up", label: "↑", seq: "\x1b[A" },
      { id: "down", label: "↓", seq: "\x1b[B" },
      { id: "left", label: "←", seq: "\x1b[D" },
      { id: "right", label: "→", seq: "\x1b[C" },
      { id: "ctrlc", label: "^C", seq: "\x03" },
      { id: "cmd", label: cmdBarOpen ? "收起" : "命令", seq: "CMD_TOGGLE", active: cmdBarOpen },
    ],
    [ctrlSticky, cmdBarOpen],
  );

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <KeyboardViewport>
        <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
          {/* Top Bar: max 2 right buttons (+ and ⋯) */}
          <TopBar>
            <TopBarBackButton close onPress={onClose} label="关闭终端" />
            <TopBarTitle title={activeTerminal?.title ?? "终端"} subtitle={subtitleText} />
            <View style={styles.topActions}>
              <ScalePressable
                pressedScale={0.94}
                accessibilityRole="button"
                accessibilityLabel="新建终端"
                disabled={state.busy || state.status === "disconnected" || state.status === "revoked"}
                onPress={() => setSubSheet("new")}
                style={({ pressed }) => [
                  styles.topIconBtn,
                  {
                    backgroundColor: pressed ? colors.bgPill : "transparent",
                    opacity: state.busy || state.status === "disconnected" || state.status === "revoked" ? 0.4 : 1,
                  },
                ]}
              >
                <PlusIcon size={18} color={colors.text} />
              </ScalePressable>
              <ScalePressable
                pressedScale={0.94}
                accessibilityRole="button"
                accessibilityLabel="终端更多操作"
                onPress={() => setSubSheet("more")}
                style={({ pressed }) => [
                  styles.topIconBtn,
                  { backgroundColor: pressed ? colors.bgPill : "transparent" },
                ]}
              >
                <MoreIcon size={18} color={colors.text} />
              </ScalePressable>
            </View>
          </TopBar>

          {/* Compact Pill Tab Strip */}
          {state.items.length > 0 && (
            <View
              style={[
                styles.tabStripWrap,
                {
                  backgroundColor: colors.bg,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.tabStripContent}
              >
                {state.items.map((item) => {
                  const selected = item.id === state.activeTerminalId;
                  const dotColor = item.state === "running"
                    ? colors.online
                    : item.state === "failed"
                      ? colors.danger
                      : colors.textTertiary;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="tab"
                      accessibilityState={{ selected }}
                      onPress={() => void controller?.selectTerminal(item.id, dimsRef.current.cols, dimsRef.current.rows)}
                      style={({ pressed }) => [
                        styles.tabPill,
                        {
                          backgroundColor: selected ? colors.bgPill : pressed ? colors.bgRow : "transparent",
                          borderColor: selected ? colors.borderStrong : colors.border,
                        },
                      ]}
                    >
                      <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
                      <Text
                        numberOfLines={1}
                        style={text(fonts.small, {
                          color: selected ? colors.text : colors.textSecondary,
                          weight: selected ? "600" : "400",
                        })}
                      >
                        {item.title}
                      </Text>
                      {item.origin === "agent" && (
                        <View
                          style={[
                            styles.agentTag,
                            {
                              backgroundColor: item.control === "agent" ? colors.accentSoft : colors.bgRow,
                            },
                          ]}
                        >
                          <Text
                            style={text(fonts.micro, {
                              color: item.control === "agent" ? colors.accent : colors.textSecondary,
                              weight: "600",
                            })}
                          >
                            {item.control === "agent" ? "Agent" : "已接管"}
                          </Text>
                        </View>
                      )}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* Single-slot Edge Status Banner */}
          {state.banner && bannerToneStyle && (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor: bannerToneStyle.bg,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <Text numberOfLines={2} style={[text(fonts.small, { color: bannerToneStyle.fg }), { flex: 1 }]}>
                {state.banner.text}
              </Text>
              {state.banner.action && (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleBannerAction}
                  style={({ pressed }) => [
                    styles.bannerAction,
                    {
                      borderColor: colors.borderStrong,
                      backgroundColor: pressed ? colors.bgPill : colors.bg,
                    },
                  ]}
                >
                  <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>
                    {state.banner.action === "handback"
                      ? "归还 Agent"
                      : state.banner.action === "reconnect"
                        ? "重新连接"
                        : "新建终端"}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {/* Terminal Canvas */}
          <View style={[styles.canvasWrap, { backgroundColor: palette.background }]}>
            {state.status === "loading" && state.items.length === 0 ? (
              <View style={styles.centerOverlay}>
                <ActivityIndicator color={palette.cursor} />
                <Text style={[text(fonts.small, { color: palette.muted }), { marginTop: 10 }]}>
                  正在连接宿主机终端…
                </Text>
              </View>
            ) : state.items.length === 0 && !state.busy ? (
              <View style={styles.centerOverlay}>
                <Text style={text(fonts.body, { color: palette.foreground, weight: "600" })}>
                  当前会话暂无打开的终端
                </Text>
                <Text style={[text(fonts.small, { color: palette.muted }), { marginTop: 6, marginBottom: 16 }]}>
                  终端运行在宿主机工作目录中，关闭页面不会终止后台进程
                </Text>
                <ActionButton
                  label="新建终端"
                  variant="primary"
                  onPress={() => void controller?.createTerminal(dimsRef.current.cols, dimsRef.current.rows)}
                />
              </View>
            ) : (
              <WebView
                ref={(node) => {
                  webViewRef.current = node;
                }}
                source={{ html: initialHtml, baseUrl: "about:blank" }}
                originWhitelist={["about:blank"]}
                javaScriptEnabled
                domStorageEnabled={false}
                allowFileAccess={false}
                mixedContentMode="never"
                setSupportMultipleWindows={false}
                overScrollMode="never"
                keyboardDisplayRequiresUserAction={false}
                onShouldStartLoadWithRequest={(req: WebViewNavigation) => req.url === "about:blank"}
                onMessage={handleWebMessage}
                style={[styles.webview, { backgroundColor: palette.background }]}
              />
            )}
          </View>

          {/* Toggleable Capsule Command Bar */}
          {cmdBarOpen && (
            <View
              style={[
                styles.cmdBar,
                {
                  backgroundColor: colors.bg,
                  borderTopColor: colors.border,
                },
              ]}
            >
              <TextInput
                value={cmdDraft}
                onChangeText={setCmdDraft}
                editable={!inputLocked}
                placeholder={inputLocked ? "当前不可输入" : "输入命令，回车执行…"}
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="send"
                onSubmitEditing={handleSendCommandDraft}
                style={[
                  text(fonts.body, { color: colors.text }),
                  styles.cmdInput,
                  {
                    backgroundColor: colors.bgRow,
                    borderColor: colors.border,
                  },
                ]}
              />
              <ActionButton
                label="发送"
                size="sm"
                variant="primary"
                disabled={inputLocked}
                onPress={handleSendCommandDraft}
              />
            </View>
          )}

          {/* Single-row Matte Accessory Keybar */}
          <View
            style={[
              styles.keybar,
              {
                backgroundColor: colors.bgSheet,
                borderTopColor: colors.border,
                paddingBottom: Math.max(8, insets.bottom),
              },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="always"
              contentContainerStyle={styles.keybarContent}
            >
              {accessoryKeys.map((key) => {
                const disabled = inputLocked && key.seq !== "CMD_TOGGLE";
                return (
                  <Pressable
                    key={key.id}
                    accessibilityRole="button"
                    accessibilityLabel={key.label}
                    disabled={disabled}
                    onPress={() => handleKeyPress(key.seq)}
                    style={({ pressed }) => [
                      styles.keyCap,
                      {
                        backgroundColor: key.active
                          ? colors.accent
                          : pressed
                            ? colors.bgPill
                            : colors.bg,
                        borderColor: key.active ? colors.accent : colors.border,
                        opacity: disabled ? 0.38 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={text(fonts.small, {
                        color: key.active ? colors.invert : colors.text,
                        weight: "600",
                      })}
                    >
                      {key.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </KeyboardViewport>

      {/* New Terminal / Shell Picker Sheet */}
      <CodexSheet
        visible={subSheet === "new"}
        onClose={() => setSubSheet(null)}
        title="新建终端"
        subtitle={state.environment?.cwd ? `工作目录：${shortenPath(state.environment.cwd)}` : "在当前会话工作目录启动 Shell"}
        bottomInset={insets.bottom}
      >
        <Card>
          <SheetRow
            title="默认 Shell"
            note="使用宿主机为当前会话配置的默认终端"
            onPress={() => {
              setSubSheet(null);
              void controller?.createTerminal(dimsRef.current.cols, dimsRef.current.rows);
            }}
            trailing={<ChevronRightIcon color={colors.textSecondary} />}
          />
          {state.shells.map((shell) => (
            <SheetRow
              key={shell.path}
              title={shell.name}
              note={shell.path}
              onPress={() => {
                setSubSheet(null);
                void controller?.createTerminal(dimsRef.current.cols, dimsRef.current.rows, shell.path);
              }}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />
          ))}
        </Card>
      </CodexSheet>

      {/* More Actions Sheet */}
      <CodexSheet
        visible={subSheet === "more"}
        onClose={() => setSubSheet(null)}
        title="终端操作"
        subtitle={activeTerminal ? `${activeTerminal.title} · ${activeTerminal.shell.name}` : undefined}
        bottomInset={insets.bottom}
      >
        <Card>
          {activeTerminal && (
            <SheetRow
              title="重命名终端"
              note={`当前名称：${activeTerminal.title}`}
              onPress={() => {
                setRenameDraft(activeTerminal.title);
                setSubSheet("rename");
              }}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />
          )}
          {activeTerminal?.origin === "agent" && activeTerminal.control === "user" && (
            <SheetRow
              title="归还给 Agent"
              note="结束人工接管，交由 Agent 继续执行"
              onPress={() => {
                setSubSheet(null);
                void controller?.requestHandBack(activeTerminal.id, false);
              }}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />
          )}
          <SheetRow
            title="终端样式"
            note="切换配色主题、字号与光标样式"
            onPress={() => setSubSheet("style")}
            trailing={<ChevronRightIcon color={colors.textSecondary} />}
          />
          <SheetRow
            title="清空屏幕显示"
            note="仅清理手机端当前缓冲，不影响宿主机进程"
            onPress={() => {
              setSubSheet(null);
              postToWeb({ type: "clear" });
            }}
          />
          {onOpenAppearanceSettings && (
            <SheetRow
              title="外观与显示设置"
              note="前往系统外观设置调整完整偏好"
              onPress={() => {
                setSubSheet(null);
                onClose();
                onOpenAppearanceSettings();
              }}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />
          )}
          {activeTerminal && (
            <SheetRow
              title="关闭并终止终端"
              note="结束宿主机 PTY 进程"
              danger
              onPress={handleCloseActiveTerminal}
            />
          )}
        </Card>
      </CodexSheet>

      {/* Rename Sheet */}
      <CodexSheet
        visible={subSheet === "rename"}
        onClose={() => setSubSheet(null)}
        onBack={() => setSubSheet("more")}
        title="重命名终端"
        avoidKeyboard
        bottomInset={insets.bottom}
      >
        <View style={{ gap: metrics.space.md, paddingBottom: metrics.space.md }}>
          <TextInput
            value={renameDraft}
            onChangeText={setRenameDraft}
            placeholder="输入新的终端名称"
            placeholderTextColor={colors.textTertiary}
            maxLength={120}
            autoFocus
            style={[
              text(fonts.body, { color: colors.text }),
              styles.renameInput,
              {
                backgroundColor: colors.bgRow,
                borderColor: colors.border,
              },
            ]}
          />
          <ActionButton
            label="保存名称"
            variant="primary"
            disabled={!renameDraft.trim() || !activeTerminal}
            onPress={() => {
              if (!activeTerminal) return;
              const next = renameDraft.trim();
              setSubSheet(null);
              void controller?.renameTerminal(activeTerminal.id, next);
            }}
          />
        </View>
      </CodexSheet>

      {/* Quick Style Switcher Sheet */}
      <CodexSheet
        visible={subSheet === "style"}
        onClose={() => setSubSheet(null)}
        onBack={() => setSubSheet("more")}
        title="终端样式"
        subtitle="即时生效，并同步保存至「外观与显示」"
        bottomInset={insets.bottom}
      >
        <View style={{ gap: metrics.space.md, paddingBottom: metrics.space.md }}>
          <View style={styles.swatchGrid}>
            {TERMINAL_THEME_OPTIONS.map((opt) => {
              const selected = settings.terminalTheme === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => {
                    haptics("selection");
                    setTerminalTheme(opt.id);
                  }}
                  style={[
                    styles.swatchCard,
                    {
                      borderColor: selected ? colors.accent : colors.border,
                      backgroundColor: selected ? colors.accentSoft : colors.bgRow,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.swatchPreview,
                      {
                        backgroundColor: opt.swatchBg,
                        borderColor: opt.swatchBorder,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 10, color: opt.swatchAccent, fontFamily: "monospace" }}>$</Text>
                    <Text style={{ fontSize: 10, color: opt.swatchFg, fontFamily: "monospace" }}> ls</Text>
                  </View>
                  <Text style={text(fonts.small, { color: colors.text, weight: selected ? "600" : "400" })}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>终端字号</Text>
            <View style={styles.segmentRow}>
              {TERMINAL_FONT_SIZE_OPTIONS.map((opt) => {
                const selected = settings.terminalFontSize === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      haptics("selection");
                      setTerminalFontSize(opt.value);
                    }}
                    style={[
                      styles.segmentBtn,
                      {
                        borderColor: selected ? colors.accent : colors.border,
                        backgroundColor: selected ? colors.accentSoft : colors.bgRow,
                      },
                    ]}
                  >
                    <Text style={text(fonts.small, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>光标样式</Text>
            <View style={styles.segmentRow}>
              {TERMINAL_CURSOR_OPTIONS.map((opt) => {
                const selected = settings.terminalCursorStyle === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      haptics("selection");
                      setTerminalCursorStyle(opt.value);
                    }}
                    style={[
                      styles.segmentBtn,
                      {
                        borderColor: selected ? colors.accent : colors.border,
                        backgroundColor: selected ? colors.accentSoft : colors.bgRow,
                      },
                    ]}
                  >
                    <Text style={text(fonts.small, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </CodexSheet>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  tabStripWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabStripContent: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  tabPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 200,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  agentTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bannerAction: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  canvasWrap: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
  centerOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  cmdBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cmdInput: {
    flex: 1,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
  },
  keybar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  keybarContent: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    gap: 6,
  },
  keyCap: {
    minWidth: 42,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  renameInput: {
    height: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
  },
  swatchGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  swatchCard: {
    width: "48%",
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  swatchPreview: {
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  segmentRow: {
    flexDirection: "row",
    gap: 8,
  },
  segmentBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
