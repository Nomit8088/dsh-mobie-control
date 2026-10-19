/**
 * SettingsScreen (minimal P2): appearance (dark mode / font size / simplified
 * shadows), current pairing info, connection diagnostics and the on-device
 * connection self-test (`runSelfCheck` -> PASS/FAIL rows + `[selftest]` logs).
 */
import { useMemo, useState } from "react";
import { Text, View } from "react-native";

import {
  closeCodeMeaning,
  displayUrl,
  formatFingerprint,
  formatRelativeTime,
  hostPlatformLabel,
  phaseLabel,
  selfTestStatusLabel,
  selfTestTone,
  summarizeSelfTest,
} from "../store/logic.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { FontScaleName, ThemeMode } from "../theme/neumorphism.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton } from "../ui/neu/buttons.tsx";
import { NeuSegmented, NeuSwitch } from "../ui/neu/controls.tsx";
import { NeuBadge, NeuCard, NeuDivider, NeuHintText } from "../ui/neu/primitives.tsx";
import { ConfirmSheet } from "../ui/components/ConfirmSheet.tsx";
import { SectionLabel } from "../ui/components/EmptyState.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

export function SettingsScreen() {
  const { tokens, settings, setMode, setFontScale, setSimplifiedShadows, reduceMotion, resolvedScheme } = useTheme();
  const now = useNow(15_000);
  const back = useAppStore((state) => state.back);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const reconnecting = useAppStore((state) => state.reconnecting);
  const lastClose = useAppStore((state) => state.lastClose);
  const lastConnectError = useAppStore((state) => state.lastConnectError);
  const appVersion = useAppStore((state) => state.appVersion);
  const selfCheck = useAppStore((state) => state.selfCheck);
  const runSelfCheck = useAppStore((state) => state.runSelfCheck);
  const retryNow = useAppStore((state) => state.retryNow);
  const disconnect = useAppStore((state) => state.disconnect);
  const forgetHost = useAppStore((state) => state.forgetHost);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const [includeSend, setIncludeSend] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const currentHost = hosts.find((row) => row.binding.hostId === currentHostId);
  const summary = useMemo(() => summarizeSelfTest(selfCheck.results), [selfCheck.results]);

  return (
    <ScreenScaffold title="设置" subtitle="外观、配对信息与连接诊断" onBack={back} backLabel="返回" scroll>
      <View style={{ gap: tokens.space.x3 }}>
        <SectionLabel>外观</SectionLabel>
        <NeuCard style={{ gap: tokens.space.x3 }}>
          <View style={{ gap: tokens.space.x2 }}>
            <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>深色模式</Text>
            <NeuSegmented<ThemeMode>
              value={settings.mode}
              onChange={setMode}
              accessibilityLabel="深色模式"
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
            <NeuHintText>当前解析结果：{resolvedScheme === "dark" ? "深色" : "浅色"}</NeuHintText>
          </View>
          <NeuDivider />
          <View style={{ gap: tokens.space.x2 }}>
            <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>字号</Text>
            <NeuSegmented<FontScaleName>
              value={settings.fontScale}
              onChange={setFontScale}
              accessibilityLabel="字号"
              options={[
                { value: "small", label: "小" },
                { value: "standard", label: "标准" },
                { value: "large", label: "大" },
              ]}
            />
          </View>
          <NeuDivider />
          <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x3 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>低端机绘制优化</Text>
              <NeuHintText>界面已改为纯平涂装，没有阴影与位移；该开关保留用于兼容旧设置。</NeuHintText>
            </View>
            <NeuSwitch
              value={settings.simplifiedShadows}
              onValueChange={setSimplifiedShadows}
              accessibilityLabel="低端机绘制优化"
            />
          </View>
          <NeuHintText>
            系统「减少动态效果」：{reduceMotion ? "已开启（本 App 不做位移动画）" : "未开启"}
          </NeuHintText>
        </NeuCard>

        <SectionLabel>当前配对信息</SectionLabel>
        <NeuCard style={{ gap: tokens.space.x2 }}>
          {currentHost === undefined ? (
            <NeuHintText>尚未配对电脑。前往「我的电脑」添加。</NeuHintText>
          ) : (
            <>
              <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
                <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightSemibold, flex: 1 })}>
                  {currentHost.binding.hostName}
                </Text>
                <NeuBadge tone={currentHost.revoked ? "danger" : phase.kind === "ready" ? "success" : "muted"}>
                  {currentHost.revoked ? "已吊销" : phaseLabel(phase)}
                </NeuBadge>
              </View>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>平台 / 版本</Text>
              <Text style={textStyle(tokens, "sm")}>
                {hostPlatformLabel(currentHost.binding.platform)}
                {currentHost.binding.dshVersion === undefined ? "" : ` · DSH ${currentHost.binding.dshVersion}`}
                {currentHost.binding.bridgeVersion === undefined ? "" : ` · bridge ${currentHost.binding.bridgeVersion}`}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>主机 ID</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {currentHost.binding.hostId}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>TLS 证书指纹（SHA-256/SPKI）</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {formatFingerprint(currentHost.binding.tlsFp)}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>连接地址 / 绑定 / authEpoch</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {displayUrl(currentHost.binding.wsUrl)}
                {"\n"}
                {currentHost.binding.bindingId} · epoch {String(currentHost.binding.authEpoch)}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
                配对时间 {formatRelativeTime(now, currentHost.binding.addedAt)}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: tokens.space.x2 }}>
                <NeuButton variant="secondary" size="sm" onPress={() => startPairingFlow("scan")} accessibilityLabel="重新配对">
                  重新配对
                </NeuButton>
                <NeuButton variant="danger" size="sm" onPress={() => setConfirmForget(true)} accessibilityLabel="忘记本机凭据">
                  忘记本机…
                </NeuButton>
              </View>
            </>
          )}
        </NeuCard>

        <SectionLabel>连接诊断</SectionLabel>
        <NeuCard style={{ gap: tokens.space.x2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
            <NeuBadge tone={phase.kind === "ready" ? "success" : phase.kind === "revoked" || phase.kind === "fatal" ? "danger" : "warn"}>
              {phaseLabel(phase)}
            </NeuBadge>
            <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
              {reconnecting ? "自动重连进行中" : "自动重连未运行"}
            </Text>
          </View>
          {phase.kind === "ready" ? (
            <>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>generation / hostBootId</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {String(phase.generation)} · {phase.hostBootId}
              </Text>
            </>
          ) : null}
          {phase.kind === "reconnecting" ? (
            <Text style={textStyle(tokens, "sm")}>
              第 {String(phase.attempt)} 次重试，约 {String(Math.ceil(phase.nextRetryInMs / 1000))} 秒后
            </Text>
          ) : null}
          {phase.kind === "revoked" ? (
            <NeuHintText tone="danger">授权已被电脑吊销：本机凭据已清除，请重新配对。</NeuHintText>
          ) : null}
          {phase.kind === "fatal" ? (
            <NeuHintText tone="danger">
              {phase.code === undefined ? "" : `[${phase.code}] `}
              {phase.message}
            </NeuHintText>
          ) : null}
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>最近关闭</Text>
          <Text style={monoTextStyle(tokens, "xs")}>
            {lastClose === undefined
              ? "无"
              : `${String(lastClose.code)}（${closeCodeMeaning(lastClose.code)}）${lastClose.reason === undefined ? "" : ` · ${lastClose.reason}`}`}
          </Text>
          {lastConnectError !== undefined ? <NeuHintText tone="danger">最近错误：{lastConnectError}</NeuHintText> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: tokens.space.x2 }}>
            <NeuButton variant="secondary" size="sm" onPress={retryNow} accessibilityLabel="立即重试连接">
              立即重试
            </NeuButton>
            <NeuButton variant="ghost" size="sm" onPress={() => setConfirmDisconnect(true)} accessibilityLabel="断开连接并停止自动重连">
              断开连接
            </NeuButton>
          </View>
          <NeuHintText>
            配对二维码/配对码不会写入日志；诊断里只包含主机 ID、连接阶段与关闭码。
          </NeuHintText>
        </NeuCard>

        <SectionLabel>运行连接自检</SectionLabel>
        <NeuCard style={{ gap: tokens.space.x3 }}>
          <NeuHintText>
            在真机/模拟器上实际执行：连接 → session/list → 打开会话 → pending/list（可选发送一条测试消息）。
            结果只反映真实观测，失败就是 FAIL，不会伪造 PASS。
          </NeuHintText>
          <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x3 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>包含测试消息发送</Text>
              <NeuHintText>
                开启后会在当前会话中真实发送一条标注为自检的消息，并额外运行 basic 高级自检
                （新建验收会话、发送、结束时断开连接）。关闭时既不发送也不断连。
              </NeuHintText>
            </View>
            <NeuSwitch
              value={includeSend}
              onValueChange={setIncludeSend}
              accessibilityLabel="自检包含发送测试消息"
            />
          </View>
          <NeuButton
            variant="primary"
            loading={selfCheck.running}
            disabled={selfCheck.running}
            onPress={() => void runSelfCheck({ includeSend })}
            accessibilityLabel="运行连接自检"
          >
            {selfCheck.running ? "自检运行中…" : "运行连接自检"}
          </NeuButton>
          {selfCheck.results.length > 0 ? (
            <View style={{ gap: tokens.space.x2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
                <NeuBadge tone={summary.ok ? "success" : "danger"}>
                  {selfCheck.running ? "运行中" : summary.ok ? "全部通过" : "存在失败"}
                </NeuBadge>
                <NeuHintText>
                  PASS {summary.passed} · FAIL {summary.failed} · SKIP {summary.skipped}
                </NeuHintText>
              </View>
              {selfCheck.results.map((step) => (
                <View
                  key={step.id}
                  style={[
                    { borderRadius: tokens.radius.sm, padding: tokens.space.x2, gap: 2 },
                    surfaceStyle(tokens, "inset-sm"),
                  ]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
                    <NeuBadge tone={selfTestTone(step.status)}>{selfTestStatusLabel(step.status)}</NeuBadge>
                    <Text style={textStyle(tokens, "xs", { fontWeight: tokens.font.weightMedium, flex: 1 })} numberOfLines={1}>
                      {step.label}
                    </Text>
                  </View>
                  {step.detail !== undefined ? (
                    <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>{step.detail}</Text>
                  ) : null}
                </View>
              ))}
              <NeuHintText>结果同时输出到 console（`[selftest]` 前缀），可用 adb logcat 抓取。</NeuHintText>
              {selfCheck.error !== undefined ? <NeuHintText tone="danger">{selfCheck.error}</NeuHintText> : null}
            </View>
          ) : null}
          <NeuHintText>
            验收深链：`dshmobile://selftest?mode=basic&pairstr=…`（由 tools/mobile-e2e 提供）。
          </NeuHintText>
        </NeuCard>

        <SectionLabel>关于</SectionLabel>
        <NeuCard style={{ gap: tokens.space.x2 }}>
          <Text style={textStyle(tokens, "sm")}>DSH Mobile {appVersion ?? "0.1.0"}</Text>
          <NeuHintText>协议 mobile/v1 · Expo 58 / React Native 0.88 · Android LAN MVP</NeuHintText>
          <NeuHintText>
            会话内容与工具输出来自电脑端 DSH；本机仅在启用「深色/字号/简化阴影」时本地保存设置。
          </NeuHintText>
        </NeuCard>
        <View style={{ height: tokens.space.x8 }} />
      </View>

      <ConfirmSheet
        visible={confirmForget}
        title="忘记这台电脑？"
        message="将删除本机保存的绑定证书与凭据并断开连接，需要重新扫码配对。"
        confirmLabel="忘记凭据"
        danger
        onConfirm={() => {
          setConfirmForget(false);
          if (currentHostId !== null) void forgetHost(currentHostId);
        }}
        onClose={() => setConfirmForget(false)}
      />
      <ConfirmSheet
        visible={confirmDisconnect}
        title="断开连接？"
        message="会断开当前电脑连接并停止自动重连；之后可手动重新连接。"
        confirmLabel="断开"
        onConfirm={() => {
          setConfirmDisconnect(false);
          void disconnect();
        }}
        onClose={() => setConfirmDisconnect(false)}
      />
    </ScreenScaffold>
  );
}
