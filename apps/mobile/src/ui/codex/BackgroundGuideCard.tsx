import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { BackgroundGuideSnapshot, BackgroundGuideTarget } from "../../contracts/notifications.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Renders the existing notification runtime's read-only guide; owns no permission state. */
export function BackgroundGuideCard({ guide, onOpen }: {
  guide?: BackgroundGuideSnapshot;
  onOpen: (step: BackgroundGuideTarget) => Promise<void>;
}) {
  const colors = useCodexColors();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const flight = useRef<object | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; flight.current = null; };
  }, []);
  if (!guide) return null;
  return <View style={{ gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.md }}>
    <ActionButton label={expanded ? "收起后台设置向导" : "后台设置向导"} size="sm" variant="secondary" onPress={() => setExpanded(!expanded)} />
    {expanded ? <>
      <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{guide.title}</Text>
      <Text style={text(metrics.font.small, { color: colors.textSecondary })}>系统读数返回 App 后自动刷新。厂商开关无法可靠读取，需手动核对；打开设置不会标记为已允许。</Text>
      {guide.system.map((step) => <View key={step.id} style={{ gap: 3 }}>
        <Text style={text(metrics.font.small, { color: step.status === "restricted" ? colors.danger : colors.text })}>
          {step.title} · {step.status === "unknown" ? "未知 / 尚未读取" : step.status === "restricted" ? "受限 / 需检查" : step.id === "battery" ? "不受系统电池优化限制" : step.id === "background" ? "系统未报告后台限制" : "已允许"}
        </Text>
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{step.detail}</Text>
      </View>)}
      {guide.vendor.map((step) => <View key={step.id} style={{ gap: metrics.space.xs }}>
        <Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>{step.title} · {step.status === "manual" ? "需手动核对" : "未知，需手动核对"}</Text>
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{step.detail}</Text>
        {step.target ? <ActionButton label={step.target === "autostart" ? "打开自启动设置" : "打开应用电池设置"} size="sm" variant="secondary" disabled={busy}
          onPress={async () => {
            if (!mounted.current || flight.current !== null) return;
            const token = {}; flight.current = token;
            setBusy(true); setError(undefined);
            try { await onOpen(step.target!); }
            catch (cause: unknown) {
              if (mounted.current && flight.current === token) setError(cause instanceof Error ? cause.message : "无法打开系统设置，请按文字路径操作");
            } finally {
              if (mounted.current && flight.current === token) { flight.current = null; setBusy(false); }
            }
          }} /> : null}
      </View>)}
      {error ? <Text style={text(metrics.font.small, { color: colors.danger })}>{error}</Text> : null}
      <Text style={text(metrics.font.small, { color: colors.textTertiary })}>页面不可用时会尝试应用信息或标准设置。允许后台运行会增加耗电，仍不能保证 App 被系统结束后继续收取消息。</Text>
    </> : null}
  </View>;
}
