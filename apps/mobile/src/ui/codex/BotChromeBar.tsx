import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { normalizeBrowserInput, type BrowserInput, type BrowserStatus, type WatchSource } from "../../computer/browser.ts";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const titles = { tabs: "标签页", downloads: "最近下载", settings: "浏览器设置" };
type Panel = keyof typeof titles;

interface Props {
  source: WatchSource;
  switching: boolean;
  status: BrowserStatus | null;
  takeover: boolean;
  busy: boolean;
  error: string | null;
  onSwitch: (source: WatchSource) => void;
  onAction: (input: BrowserInput) => void;
}

/** Mounted only after this stream advertises support. No browser data survives stream teardown. */
export function BotChromeBar({ source, switching, status, takeover, busy, error, onSwitch, onAction }: Props) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [url, setUrl] = useState("");
  const [invalid, setInvalid] = useState(false);
  const canEdit = takeover && !busy && !switching;
  const browser = source === "browser";
  const close = () => { setPanel(null); setUrl(""); setInvalid(false); };
  const show = (next: Panel) => {
    setPanel(next);
    if (!busy) onAction({ action: "status" });
  };
  const navigate = () => {
    const value = url.trim();
    const input = normalizeBrowserInput({ action: "open", url: /^[a-z][\w+.-]*:/i.test(value) ? value : `https://${value}` });
    if (!input) { setInvalid(true); return; }
    if (canEdit) { onAction(input); close(); }
  };
  const chip = (label: string, onPress: () => void, selected = false, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
      disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.chip, {
        backgroundColor: selected ? colors.text : colors.bgPillIdle,
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      }]}>
      <Text style={text(fonts.tiny, { color: selected ? colors.invert : colors.text, weight: "600" })}>{label}</Text>
    </Pressable>
  );
  const confirm = (action: "clear" | "restart") => {
    const clear = action === "clear";
    Alert.alert(clear ? "清除专属 Chrome 数据？" : "重启专属 Chrome？",
      clear ? "会关闭所有标签页并清除登录状态。已下载的文件会保留。" : "未保存的页面内容可能丢失。",
      [{ text: "取消", style: "cancel" }, { text: clear ? "清除" : "重启", style: "destructive", onPress: () => onAction({ action }) }]);
  };

  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tools}>
        {chip("专属 Chrome", () => onSwitch("browser"), browser, busy || switching)}
        {chip("桌面", () => onSwitch("desktop"), !browser, busy || switching)}
        {switching ? <Hint>正在切换画面…</Hint> : browser ? <>
          {chip(`标签${status ? ` ${status.tabs.length}` : ""}`, () => show("tabs"))}
          {chip("下载", () => show("downloads"))}
          {chip("设置", () => show("settings"))}
          {takeover ? <>
            {chip("后退", () => onAction({ action: "back" }), false, !canEdit)}
            {chip("前进", () => onAction({ action: "forward" }), false, !canEdit)}
            {chip("刷新网页", () => onAction({ action: "reload" }), false, !canEdit)}
          </> : null}
        </> : null}
      </ScrollView>
      {browser && !switching && !takeover ? (
        <Text style={text(fonts.micro, { color: colors.textSecondary, paddingHorizontal: metrics.space.md, paddingBottom: 5 })}>
          如需登录，先接管，在专属 Chrome 中完成验证后交还 Bot。
        </Text>
      ) : null}
      <CodexSheet visible={panel !== null} title={panel ? titles[panel] : ""} subtitle="Mac 专属 Chrome"
        bottomInset={0} onClose={close} avoidKeyboard
        headerAction={<ActionButton size="sm" label={busy ? "同步中…" : "刷新"} disabled={busy} onPress={() => onAction({ action: "status" })} />}>
        <View style={styles.content}>
          {error ? <Hint accessibilityLiveRegion="polite" style={{ color: colors.warn }}>{error}</Hint> : null}
          {!takeover && panel !== "downloads" ? <Hint>当前为只读观看，接管后可操作标签页和修改设置。</Hint> : null}
          {panel === "tabs" ? <>
            {takeover ? <>
              <View style={styles.row}>
                <TextInput accessibilityLabel="专属 Chrome 网址" value={url} onChangeText={value => { setUrl(value); setInvalid(false); }}
                  autoCapitalize="none" autoCorrect={false} autoComplete="off" keyboardType="url" returnKeyType="go" maxLength={4096}
                  onSubmitEditing={navigate} placeholder="在当前标签页打开网址" placeholderTextColor={colors.textTertiary}
                  style={text(fonts.small, { flex: 1, color: colors.text, backgroundColor: colors.bgRow, padding: 10, borderRadius: 12 })} />
                <ActionButton label="打开" size="sm" disabled={!canEdit || !url.trim()} onPress={navigate} />
              </View>
              {invalid ? <Hint style={{ color: colors.warn }}>请输入有效的 HTTP 或 HTTPS 网址。</Hint> : null}
              <ActionButton label="新建标签页" size="sm" disabled={!canEdit || (status?.tabs.length ?? 0) >= 32}
                onPress={() => onAction({ action: "new_tab" })} />
            </> : null}
            {status?.tabs.length === 0 ? <Hint>暂无标签页</Hint> : null}
            {status?.tabs.map(tab => (
              <View key={tab.id} style={[styles.row, styles.item, { borderColor: colors.hairline }]}>
                <Pressable accessibilityRole="button" disabled={!canEdit} accessibilityState={{ selected: tab.id === status.activeTabId }}
                  onPress={() => { onAction({ action: "switch_tab", tabId: tab.id }); close(); }} style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>
                    {tab.id === status.activeTabId ? "当前 · " : ""}{tab.title || "新标签页"}
                  </Text>
                  <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>{tab.url}</Text>
                </Pressable>
                {takeover ? <ActionButton label="关闭" accessibilityLabel={`关闭标签页 ${tab.title || tab.id}`} size="sm"
                  disabled={!canEdit} onPress={() => onAction({ action: "close_tab", tabId: tab.id })} /> : null}
              </View>
            ))}
          </> : null}
          {panel === "downloads" && status ? <>
            <Hint>{status.downloads.length ? "文件保存在 Mac 的专属下载目录。" : "专属 Chrome 暂无下载记录。"}</Hint>
            {status.downloads.map((file, i) => <Text key={i} selectable style={text(fonts.body, { color: colors.text })}>{file}</Text>)}
          </> : null}
          {panel === "settings" && status ? <>
            <Hint>此 Bot 使用独立的浏览器配置。网站登录状态会保留，过期后需要重新登录。</Hint>
            <View style={styles.row}>
              <Text style={text(fonts.body, { flex: 1, color: colors.text })}>自动下载文件</Text>
              <Switch accessibilityLabel="自动下载文件" value={status.autoDownload} disabled={!canEdit}
                onValueChange={autoDownload => onAction({ action: "settings", autoDownload, idleMinutes: status.idleMinutes })} />
            </View>
            <Text style={text(fonts.body, { color: colors.text })}>空闲 {status.idleMinutes} 分钟后关闭浏览器</Text>
            <View style={[styles.row, { flexWrap: "wrap" }]}>
              {[5, 15, 30, 60, 120].map(idleMinutes => <View key={idleMinutes}>
                {chip(`${idleMinutes} 分钟`, () => onAction({ action: "settings", idleMinutes, autoDownload: status.autoDownload }),
                  status.idleMinutes === idleMinutes, !canEdit)}
              </View>)}
            </View>
            <ActionButton label="重启专属 Chrome" disabled={!canEdit} onPress={() => confirm("restart")} />
            <ActionButton label="清除登录数据和标签页" variant="danger" disabled={!canEdit} onPress={() => confirm("clear")} />
          </> : null}
        </View>
      </CodexSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  tools: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 4 },
  chip: { minHeight: 34, justifyContent: "center", paddingHorizontal: 10, borderRadius: 12 },
  content: { padding: metrics.space.lg, gap: metrics.space.md },
  row: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  item: { paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
});
