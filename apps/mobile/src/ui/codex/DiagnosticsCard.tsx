import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { DiagnosticsPreview, DiagnosticsRuntime } from "../../contracts/diagnostics.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Receives the bootstrap-owned runtime. This card never reads store or native objects. */
export function DiagnosticsCard({ runtime }: { runtime?: DiagnosticsRuntime }) {
  const colors = useCodexColors();
  const [preview, setPreview] = useState<DiagnosticsPreview>();
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(false);
  const [status, setStatus] = useState("");
  const version = useRef(0);
  useEffect(() => {
    const current = ++version.current;
    setPreview(undefined); setBusy(false); setSupported(false); setStatus("");
    if (runtime) void runtime.availability().then(value => {
      if (version.current === current) setSupported(value.supported);
    }).catch(() => { /* A missing old-APK bridge remains unavailable. */ });
    return () => { version.current++; };
  }, [runtime]);
  const collect = async () => {
    if (!runtime || busy) return;
    const current = version.current;
    setBusy(true); setStatus(""); setPreview(undefined);
    try {
      const value = await runtime.collect();
      if (version.current === current) setPreview(value);
    } catch { if (version.current === current) setStatus("诊断预览失败，请重试。"); }
    finally { if (version.current === current) setBusy(false); }
  };
  const save = async () => {
    if (!runtime || !preview || busy || !supported) return;
    const current = version.current;
    setBusy(true); setStatus("");
    try {
      const result = await runtime.export(preview);
      if (version.current !== current) return;
      setStatus(result.status === "saved" ? "已保存到你选择的位置。" : result.status === "cancelled" ? "已取消保存。" : result.status === "unavailable" ? "当前安装包不支持诊断导出，请更新 APK。" : "保存未完成，请重试。");
      if (result.status === "unavailable") setSupported(false);
    } catch { if (version.current === current) setStatus("保存未完成，请重试。"); }
    finally { if (version.current === current) setBusy(false); }
  };
  return <Card style={{ gap: metrics.space.md }}>
    <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>本地诊断包</Text>
    <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
      只包含版本、系统开关、连接与任务计数及有限的状态事件，不包含电脑名称、标识、地址、凭据、聊天、屏幕或输入内容。先预览摘要，再选择保存位置；不会自动上传。
    </Text>
    {!runtime ? <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>当前版本未提供诊断运行时。</Text> : <>
      <ActionButton label={busy ? "处理中…" : preview ? "重新生成预览" : "生成诊断预览"} onPress={() => { void collect(); }} disabled={busy} />
      {preview ? <View style={{ gap: metrics.space.sm }}>
        <Text style={text(metrics.font.tiny, { color: colors.text })}>
          JSON 约 {Math.ceil(preview.summary.bytes / 1024)} KB · {preview.summary.eventCount} 条事件 · {preview.summary.availableSources}/{preview.summary.totalSources} 个来源可用
        </Text>
        <Text style={text(metrics.font.tiny, { color: colors.text })}>
          采集时连接路径：{preview.summary.connection?.transport === "lan" ? "局域网直连" : preview.summary.connection?.transport === "relay" ? "网关中继" : "未知"}
          {"\n"}连接耗时：{preview.summary.connection?.connectDurationMs === undefined ? "未知" : `${preview.summary.connection.connectDurationMs} ms`}
          {"\n"}心跳往返：{preview.summary.connection?.roundTripMs === undefined ? "尚无测量" : `${preview.summary.connection.roundTripMs} ms`}
          {"\n"}回退原因：{preview.summary.connection?.fallbackReason === "lan_timeout" ? "局域网连接超时" : preview.summary.connection?.fallbackReason === "lan_failed" ? "局域网连接失败" : preview.summary.connection?.fallbackReason === "relay_timeout" ? "网关连接超时" : preview.summary.connection?.fallbackReason === "relay_failed" ? "网关连接失败" : "未记录回退"}
          {"\n"}系统网络可用：{preview.summary.network?.networkAvailable === undefined ? "未知" : preview.summary.network.networkAvailable ? "是" : "否"}
          {"\n"}系统阻断本应用网络：{preview.summary.network?.networkBlocked === undefined ? "未知" : preview.summary.network.networkBlocked ? "是" : "否"}
        </Text>
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>心跳往返包含电脑处理时间；系统网络读数不能单独判断电脑是否离线。以上为生成预览时的快照。</Text>
        {preview.summary.degradedSources > 0 ? <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>部分来源不可用或超时，诊断包保留明确的降级状态。</Text> : null}
        {preview.summary.droppedEvents > 0 ? <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>已省略 {preview.summary.droppedEvents} 条较早事件。</Text> : null}
        <ActionButton label="选择位置并保存 JSON" onPress={() => { void save(); }} disabled={busy || !supported} />
      </View> : null}
      {!supported ? <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>当前安装包的诊断导出能力不可用；需要包含此能力的新 APK。</Text> : null}
    </>}
    {status ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.tiny, { color: colors.textTertiary })}>{status}</Text> : null}
  </Card>;
}
