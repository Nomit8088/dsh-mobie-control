import type { DevPreviewPortCandidate, DevPreviewPortRange } from "@dsh-mobile/protocol";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";

import { getNativeDevPreviewSupport } from "../../dev-preview/native.ts";
import { parseManualDevPreviewInput } from "../../dev-preview/policy.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { failureLabel } from "../../screens/platform-chat/helpers.ts";
import { ChevronRightIcon } from "./icons.tsx";
import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface DevPreviewSheetProps {
  business: PlatformBusinessStore;
  sessionId: string;
  busy?: boolean | undefined;
  onOpenPreview: (port: number, path: string) => void;
}

function formatRanges(ranges: readonly DevPreviewPortRange[]): string {
  if (ranges.length === 0) return "未配置";
  return ranges.map((r) => (r.min === r.max ? String(r.min) : `${r.min}–${r.max}`)).join("、");
}

export function DevPreviewSheet({ business, sessionId, busy = false, onOpenPreview }: DevPreviewSheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [support] = useState(() => getNativeDevPreviewSupport());
  const [loading, setLoading] = useState(true);
  const [candidates, setCandidates] = useState<readonly DevPreviewPortCandidate[]>([]);
  const [allowedRanges, setAllowedRanges] = useState<readonly DevPreviewPortRange[]>([]);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [portInput, setPortInput] = useState("");
  const [pathInput, setPathInput] = useState("/");
  const [inputError, setInputError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!support.proxySupported) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setProbeError(null);
    void business
      .discoverDevPreviewPorts(sessionId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setCandidates(result.candidates);
        setAllowedRanges(result.allowedRanges);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setProbeError(failureLabel(error, "暂时无法探测宿主机本地服务端口"));
        setLoading(false);
      });
    return () => controller.abort();
  }, [business, sessionId, support.proxySupported, reloadTick]);

  const inputStyle = {
    color: colors.text,
    fontSize: fonts.body,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    backgroundColor: colors.bgRow,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm + 2,
  };

  if (!support.proxySupported) {
    return (
      <Card>
        <Text style={text(fonts.body, { color: colors.warn, weight: "600" })}>当前安装包不支持宿主机网页预览</Text>
        <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>
          手机端需要包含内嵌 Tailnet 本地回环桥接模块的较新 APK 才能安全预览宿主机开发服务（不会回退到明文直连或外部浏览器）。请更新 App 后再试。
        </Text>
      </Card>
    );
  }

  const submitManual = () => {
    setInputError(null);
    const parsed = parseManualDevPreviewInput(portInput, pathInput);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    onOpenPreview(parsed.port, parsed.path);
  };

  const normalizedInitialPath = () => {
    const raw = pathInput.trim();
    if (!raw) return "/";
    return raw.startsWith("/") ? raw : `/${raw}`;
  };

  return (
    <View style={{ gap: metrics.space.md }}>
      <Card>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>正在监听的候选端口</Text>
          <ActionButton
            label={loading ? "探测中…" : "刷新探测"}
            size="sm"
            disabled={busy || loading}
            onPress={() => setReloadTick((n) => n + 1)}
          />
        </View>
        {loading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.xs }}>
            <BusyIndicator size="small" color={colors.text} />
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>正在探测宿主机 loopback 常见开发端口…</Text>
          </View>
        ) : probeError ? (
          <Text style={text(fonts.tiny, { color: colors.warn })}>{probeError}</Text>
        ) : candidates.length === 0 ? (
          <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
            未在常见开发端口检测到运行中的服务。可先让 Agent 启动开发服务，或在下方手动输入端口号。
          </Text>
        ) : (
          <View style={{ gap: metrics.space.xs }}>
            {candidates.map((item) => {
              const subtitle = [
                `${item.host}:${item.port}`,
                item.status ? `HTTP ${item.status}` : undefined,
                item.server,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Pressable
                  key={item.port}
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => {
                    const parsed = parseManualDevPreviewInput(String(item.port), normalizedInitialPath());
                    if (!parsed.ok) {
                      setInputError(parsed.error);
                      return;
                    }
                    setInputError(null);
                    onOpenPreview(parsed.port, parsed.path);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: metrics.space.sm,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.sm + 2,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: pressed ? colors.bgPill : colors.bgRow,
                    opacity: busy ? 0.5 : 1,
                  })}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs }}>
                      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{`:${item.port}`}</Text>
                      {item.status !== undefined && item.status < 400 ? <Badge label="HTTP" tone="running" /> : null}
                    </View>
                    <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
                      {subtitle}
                    </Text>
                  </View>
                  <ChevronRightIcon color={colors.textSecondary} />
                </Pressable>
              );
            })}
          </View>
        )}
      </Card>

      <Card>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>手动指定宿主机端口与路径</Text>
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>端口（仅 loopback）</Text>
            <TextInput
              accessibilityLabel="宿主机开发端口"
              keyboardType="number-pad"
              placeholder="如 5173 或 3000"
              placeholderTextColor={colors.textSecondary}
              editable={!busy}
              value={portInput}
              maxLength={5}
              onChangeText={(value) => {
                setPortInput(value.replace(/[^0-9]/g, ""));
                setInputError(null);
              }}
              style={inputStyle}
            />
          </View>
          <View style={{ flex: 1.4, gap: 4 }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>初始路径（可选）</Text>
            <TextInput
              accessibilityLabel="预览初始路径"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="/ 或 /login"
              placeholderTextColor={colors.textSecondary}
              editable={!busy}
              value={pathInput}
              maxLength={512}
              onChangeText={(value) => {
                setPathInput(value);
                setInputError(null);
              }}
              style={inputStyle}
            />
          </View>
        </View>
        {inputError ? <Text style={text(fonts.tiny, { color: colors.warn })}>{inputError}</Text> : null}
        <ActionButton label="打开预览" variant="primary" disabled={busy || portInput.trim().length === 0} onPress={submitManual} />
        {allowedRanges.length > 0 ? (
          <Text style={text(fonts.micro, { color: colors.textSecondary, lineHeight: Math.round(fonts.micro * 1.45) })}>
            {`允许范围：${formatRanges(allowedRanges)}（已自动屏蔽系统特权端口与宿主管理/内部端口）`}
          </Text>
        ) : null}
      </Card>
    </View>
  );
}
