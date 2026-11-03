import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { ConversationExportInput, ConversationExportRuntime } from "../../contracts/conversation-export.ts";
import { createConversationExportRuntime } from "../../chat/conversation-export.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Mounted only while open: the complete preview stays frozen until explicitly regenerated. */
export function ConversationExportSheet({ input, runtime: providedRuntime, bottomInset, onClose }: {
  input: ConversationExportInput;
  runtime?: ConversationExportRuntime;
  bottomInset: number;
  onClose(): void;
}) {
  const colors = useCodexColors();
  const [runtime] = useState(() => providedRuntime ?? createConversationExportRuntime());
  const [preview, setPreview] = useState(() => runtime.collect(input));
  const [available, setAvailable] = useState(false);
  const [availability, setAvailability] = useState("正在检查保存能力…");
  const [busy, setBusy] = useState(false);
  const [consumed, setConsumed] = useState(false);
  const [result, setResult] = useState("");
  const active = useRef(true);
  const saving = useRef(false);
  useEffect(() => {
    active.current = true;
    void runtime.availability().then((state) => {
      if (!active.current) return;
      setAvailable(state.supported);
      setAvailability(state.supported ? "保存时由系统选择位置" : "当前安装包无法保存，请更新 APK；仍可查看预览");
    });
    return () => { active.current = false; if (!providedRuntime) runtime.dispose(); };
  }, [runtime]);
  async function save() {
    if (!available || saving.current || consumed || preview.status !== "ready") return;
    saving.current = true; setBusy(true);
    const saved = await runtime.export(preview);
    saving.current = false;
    if (!active.current) return;
    setBusy(false); setConsumed(true);
    setResult(saved.status === "saved" ? "已保存到选择的位置" : saved.status === "cancelled" ? "已取消保存" : saved.status === "unavailable" ? "当前安装包无法保存，请更新 APK" : "保存失败，请重新预览后重试");
  }
  return <CodexSheet visible onClose={onClose} title="导出对话 Markdown" bottomInset={bottomInset}
    subtitle="仅导出当前已加载的用户和助手正文。正文可能包含隐私或凭据，请检查下方完整内容；保存位置可能由所选应用同步。">
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{availability}</Text>
      {preview.status === "ready" ? <>
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{preview.summary.messageCount} 条消息 · {preview.summary.bytes} 字节{preview.summary.hasMore ? " · 尚有更早历史未加载" : ""}{preview.summary.truncatedMessageCount > 0 ? ` · ${preview.summary.truncatedMessageCount} 条正文已被截断` : ""}</Text>
        {consumed ? <ActionButton label="重新生成预览" disabled={busy} onPress={() => { setPreview(runtime.collect(input)); setConsumed(false); setResult(""); }} /> :
          <ActionButton label={busy ? "等待系统保存…" : "选择位置并保存 Markdown"} variant="primary" disabled={!available || busy} onPress={() => void save()} />}
        {result ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>{result}</Text> : null}
        <Text selectable style={text(metrics.font.small, { color: colors.text, lineHeight: 21 })}>{preview.markdown}</Text>
      </> : <Text style={text(metrics.font.body, { color: colors.textSecondary })}>{preview.status === "empty" ? "当前没有可导出的已加载正文" : "已加载正文超过导出上限（1000 条或 512 KiB），未生成不完整文件"}</Text>}
    </View>
  </CodexSheet>;
}
