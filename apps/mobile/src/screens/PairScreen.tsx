/**
 * PairScreen: QR scan (expo-camera CameraView + barcodeScannerSettings qr) with
 * a mandatory confirmation step (host name / hostId / TLS fingerprint), plus
 * the manual-code fallback. All parsing/claiming goes through the injected
 * PairingApi; this screen never sends a frame itself.
 *
 * Safety (task requirement #6):
 * - only dshmobile:// QR payloads are accepted (http(s)/other schemes rejected
 *   with an explicit message before any parsing/network);
 * - oversized / whitespace payloads rejected;
 * - the scanned content is never logged;
 * - the confirm step requires the user to compare the certificate fingerprint
 *   with the computer screen; manual entry without hk/fp warns that the host
 *   identity cannot be pinned.
 */
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";

import { formatFingerprint, hasManualPairingErrors, validateManualPairing, type ManualPairingErrors } from "../store/logic.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { displayUrl } from "../store/logic.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuButton } from "../ui/neu/buttons.tsx";
import { NeuSegmented } from "../ui/neu/controls.tsx";
import { NeuInput } from "../ui/neu/NeuInput.tsx";
import { NeuBadge, NeuCard, NeuHintText } from "../ui/neu/primitives.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

type Tab = "paste" | "scan" | "manual";

export function PairScreen() {
  const { tokens } = useTheme();
  const pairing = useAppStore((state) => state.pairing);
  const scanPairingPayload = useAppStore((state) => state.scanPairingPayload);
  const manualPairing = useAppStore((state) => state.manualPairing);
  const confirmPairing = useAppStore((state) => state.confirmPairing);
  const resetPairing = useAppStore((state) => state.resetPairing);
  const back = useAppStore((state) => state.back);
  const [tab, setTab] = useState<Tab>("paste");
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = useState({ wsUrl: "", pairCode: "", hostId: "", hostPubKey: "", tlsFp: "" });
  const [pastedUri, setPastedUri] = useState("");
  // The real PairingApi.manualTarget needs a TLS pin (tlsFp) and a hostId, so
  // the advanced section starts expanded for the manual fallback.
  const [advanced, setAdvanced] = useState(true);
  const [manualErrors, setManualErrors] = useState<ManualPairingErrors>({});
  const scanLock = useRef(false);
  const now = useNow(1000);

  useEffect(() => {
    if (pairing.phase === "idle") scanLock.current = false;
  }, [pairing.phase]);

  const onBarcodeScanned = (result: BarcodeScanningResult): void => {
    if (scanLock.current) return;
    if (pairing.phase !== "idle") return;
    scanLock.current = true;
    // Never log result.data: it carries the one-time pairing code.
    void scanPairingPayload(result.data);
  };

  function submitManual(): void {
    const errors = validateManualPairing(manual);
    setManualErrors(errors);
    if (hasManualPairingErrors(errors)) return;
    void manualPairing(manual);
  }

  return (
    <ScreenScaffold
      title="添加电脑"
      subtitle="配对请求只会发往二维码中固定的主机"
      onBack={back}
      backLabel="返回我的电脑"
      showBanner={false}
      scroll
    >
      {pairing.phase === "confirm" && pairing.draft !== undefined ? (
        <ConfirmPairingCard
          draft={pairing.draft}
          now={now}
          onConfirm={() => void confirmPairing()}
          onCancel={resetPairing}
        />
      ) : pairing.phase === "claiming" && pairing.draft !== undefined ? (
        <NeuCard style={{ gap: tokens.space.x3, alignItems: "center" }}>
          <ActivityIndicator color={tokens.colors.accent} />
          <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightMedium })}>正在与电脑配对…</Text>
          <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted, textAlign: "center" })}>
            正在通过固定的 TLS 证书连接「{pairing.draft.hostName}」，提交设备公钥并校验主机签名证书。
          </Text>
          <NeuHintText>配对过程中请保持手机与电脑在同一局域网。</NeuHintText>
        </NeuCard>
      ) : pairing.phase === "error" && pairing.error !== undefined ? (
        <NeuCard spec="inset-sm" style={{ gap: tokens.space.x3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
            <NeuBadge tone="danger">配对失败</NeuBadge>
            {pairing.error.code !== undefined ? <NeuBadge tone="muted">{pairing.error.code}</NeuBadge> : null}
          </View>
          <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightSemibold })}>{pairing.error.title}</Text>
          <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })}>{pairing.error.hint}</Text>
          <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
            <NeuButton variant="primary" size="sm" onPress={resetPairing} accessibilityLabel="重新尝试配对">
              重试
            </NeuButton>
            <NeuButton variant="secondary" size="sm" onPress={back} accessibilityLabel="返回我的电脑">
              返回
            </NeuButton>
          </View>
        </NeuCard>
      ) : (
        <>
          <NeuSegmented
            value={tab}
            onChange={setTab}
            accessibilityLabel="配对方式"
            options={[
              { value: "paste", label: "🔗 粘贴链接(推荐)" },
              { value: "scan", label: "📷 扫码配对" },
              { value: "manual", label: "⌨️ 手填参数" },
            ]}
          />

          {tab === "paste" ? (
            <View style={{ gap: tokens.space.x3 }}>
              <NeuCard spec="raised-md" style={{ gap: tokens.space.x3 }}>
                <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightSemibold })}>
                  粘贴扫描结果或配对链接
                </Text>
                <NeuHintText>
                  无论通过手机浏览器、微信或系统扫码工具识别出的配对二维码文本，直接粘贴到下方即可一键自动连接电脑：
                </NeuHintText>
                <NeuInput
                  value={pastedUri}
                  onChangeText={(text) => {
                    setPastedUri(text);
                    if (text.trim().startsWith("dshmobile://pair/v1")) {
                      void scanPairingPayload(text.trim());
                    }
                  }}
                  placeholder="在此粘贴 dshmobile://pair/v1?... 链接"
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="粘贴配对链接"
                />
                <NeuButton
                  variant="primary"
                  fullWidth
                  onPress={() => {
                    if (pastedUri.trim().length === 0) return;
                    void scanPairingPayload(pastedUri.trim());
                  }}
                  disabled={pastedUri.trim().length === 0}
                  accessibilityLabel="立即解析并连接电脑"
                >
                  🚀 立即解析并连接电脑
                </NeuButton>
              </NeuCard>
              <NeuCard spec="inset-sm" style={{ gap: tokens.space.x2 }}>
                <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>使用指南</Text>
                <NeuHintText>• 推荐：用手机微信或浏览器扫电脑上的二维码，复制识别结果粘贴到上方。</NeuHintText>
                <NeuHintText>• 也可点击「📷 扫码配对」使用 App 内相机，或点击「⌨️ 手填参数」逐项填报。</NeuHintText>
              </NeuCard>
            </View>
          ) : tab === "scan" ? (
            <View style={{ gap: tokens.space.x3 }}>
              {permission === null ? (
                <NeuCard style={{ alignItems: "center", gap: tokens.space.x2 }}>
                  <ActivityIndicator color={tokens.colors.accent} />
                  <NeuHintText>正在读取相机权限…</NeuHintText>
                </NeuCard>
              ) : permission.granted ? (
                <View style={[{ borderRadius: tokens.radius.md, overflow: "hidden" }, surfaceStyle(tokens, "raised-md")]}>
                  <CameraView
                    style={{ width: "100%", height: 320 }}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                    onBarcodeScanned={onBarcodeScanned}
                  />
                </View>
              ) : (
                <NeuCard style={{ gap: tokens.space.x3 }}>
                  <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightMedium })}>需要相机权限</Text>
                  <NeuHintText>
                    扫描电脑上的配对二维码需要相机权限。若不方便授权，可使用「手填配对码」作为兜底（无法固定主机身份）。
                  </NeuHintText>
                  <NeuButton
                    variant="primary"
                    onPress={() => void requestPermission()}
                    accessibilityLabel="请求相机权限"
                  >
                    允许相机
                  </NeuButton>
                </NeuCard>
              )}
              <NeuCard spec="inset-sm" style={{ gap: tokens.space.x2 }}>
                <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>扫码或粘贴配对链接</Text>
                <NeuHintText>若相机扫码未触发，可直接在此粘贴浏览器或系统扫码得到的完整链接：</NeuHintText>
                <NeuInput
                  value={pastedUri}
                  onChangeText={(text) => {
                    setPastedUri(text);
                    if (text.trim().startsWith("dshmobile://pair/v1")) {
                      void scanPairingPayload(text.trim());
                    }
                  }}
                  placeholder="在此粘贴 dshmobile://pair/v1?... 链接"
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel="粘贴配对链接"
                />
                {pastedUri.trim().length > 0 ? (
                  <NeuButton
                    variant="primary"
                    size="sm"
                    onPress={() => void scanPairingPayload(pastedUri.trim())}
                    accessibilityLabel="立即解析配对链接"
                  >
                    立即解析并配对
                  </NeuButton>
                ) : null}
              </NeuCard>
              <NeuButton
                variant="ghost"
                onPress={() => setTab("manual")}
                accessibilityLabel="切换到手动填写配对码"
              >
                相机不可用？改用手填
              </NeuButton>
            </View>
          ) : (
            <View style={{ gap: tokens.space.x3 }}>
              <NeuInput
                label="电脑地址"
                value={manual.wsUrl}
                onChangeText={(text) => {
                  if (text.trim().startsWith("dshmobile://pair/v1")) {
                    void scanPairingPayload(text.trim());
                    return;
                  }
                  setManual((current) => ({ ...current, wsUrl: text }));
                }}
                placeholder="wss://192.168.1.8:3780/mobile/v1"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                error={manualErrors.wsUrl}
                hint="必须是 wss:// 加密地址；http/ws 明文连接会被拒绝。"
                accessibilityLabel="电脑地址"
              />
              <NeuInput
                label="配对码"
                value={manual.pairCode}
                onChangeText={(text) => setManual((current) => ({ ...current, pairCode: text.toUpperCase() }))}
                placeholder="K7Q2-M4XZ"
                autoCapitalize="characters"
                autoCorrect={false}
                error={manualErrors.pairCode}
                hint="8 位字符，电脑端生成后 60 秒内有效。"
                accessibilityLabel="配对码"
              />
              <NeuButton
                variant="ghost"
                size="sm"
                onPress={() => setAdvanced((value) => !value)}
                accessibilityLabel={advanced ? "收起高级选项" : "展开高级选项"}
              >
                {advanced ? "▾ 收起高级选项" : "▸ 高级：手动固定主机身份"}
              </NeuButton>
              {advanced ? (
                <View style={{ gap: tokens.space.x2 }}>
                  <NeuInput
                    label="主机 ID（手填必填）"
                    value={manual.hostId}
                    onChangeText={(text) => setManual((current) => ({ ...current, hostId: text.trim() }))}
                    placeholder="h_…"
                    autoCapitalize="none"
                    autoCorrect={false}
                    error={manualErrors.hostId}
                    accessibilityLabel="主机 ID（手填必填）"
                  />
                  <NeuInput
                    label="主机公钥 hk（可选，建议填写）"
                    value={manual.hostPubKey}
                    onChangeText={(text) => setManual((current) => ({ ...current, hostPubKey: text.trim() }))}
                    placeholder="base64url 32 字节"
                    autoCapitalize="none"
                    autoCorrect={false}
                    error={manualErrors.hostPubKey}
                    accessibilityLabel="主机公钥（可选）"
                  />
                  <NeuInput
                    label="TLS 证书指纹 fp（手填必填）"
                    value={manual.tlsFp}
                    onChangeText={(text) => setManual((current) => ({ ...current, tlsFp: text.trim() }))}
                    placeholder="base64url sha256(SPKI)"
                    autoCapitalize="none"
                    autoCorrect={false}
                    error={manualErrors.tlsFp}
                    accessibilityLabel="TLS 证书指纹（手填必填）"
                  />
                  <NeuHintText tone="warn">
                    手填无法认证「这台电脑」的身份：必须提供 TLS 证书指纹（固定连接，禁止降级）与主机 ID；建议同时填写主机公钥 hk，
                    并人工与电脑屏幕核对。扫码配对始终是首选。
                  </NeuHintText>
                </View>
              ) : (
                <NeuHintText tone="warn">
                  手填配对码只用于认领，不提供主机身份认证。若能看到电脑端指纹，建议展开高级选项填写 hk/fp，或直接扫码。
                </NeuHintText>
              )}
              <NeuButton variant="primary" fullWidth onPress={submitManual} accessibilityLabel="解析手填信息并继续">
                解析并继续
              </NeuButton>
            </View>
          )}
        </>
      )}
    </ScreenScaffold>
  );
}

function ConfirmPairingCard(props: {
  draft: {
    hostName: string;
    hostId: string;
    fingerprint: string;
    expiresAt: number;
    manual: boolean;
    identityPinned: boolean;
    wsUrl: string;
  };
  now: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { tokens } = useTheme();
  const { draft, now } = props;
  const remainingSeconds = Math.max(0, Math.ceil((draft.expiresAt - now) / 1000));
  const expired = remainingSeconds <= 0;
  return (
    <NeuCard style={{ gap: tokens.space.x3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <Text style={textStyle(tokens, "lg", { fontWeight: tokens.font.weightSemibold, flex: 1 })}>
          确认要配对的电脑
        </Text>
        <NeuBadge tone={expired ? "danger" : "accent"}>{expired ? "已过期" : `${String(remainingSeconds)} 秒`}</NeuBadge>
      </View>
      <View style={{ gap: tokens.space.x2 }}>
        <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightSemibold })}>{draft.hostName}</Text>
        <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>主机 ID</Text>
        <Text selectable style={monoTextStyle(tokens, "xs")}>{draft.hostId}</Text>
        <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>TLS 证书指纹（SHA-256 / SPKI，base64url）</Text>
        <View style={[{ borderRadius: tokens.radius.sm, padding: tokens.space.x3 }, surfaceStyle(tokens, "inset-md")]}>
          <Text selectable style={monoTextStyle(tokens, "sm")}>
            {formatFingerprint(draft.fingerprint)}
          </Text>
        </View>
        <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>连接地址</Text>
        <Text selectable style={monoTextStyle(tokens, "xs")}>{displayUrl(draft.wsUrl)}</Text>
      </View>
      <NeuHintText tone={draft.identityPinned ? "muted" : "warn"}>
        {draft.identityPinned
          ? "请与电脑屏幕上显示的证书指纹逐段核对一致后再继续。"
          : "手填未提供主机公钥 hk：TLS 连接已固定，但主机身份未经公钥固定。请核对主机 ID 与证书指纹来源可信后再继续。"}
      </NeuHintText>
      <NeuHintText>
        配对会通过固定对端证书的 TLS 连接提交本机设备公钥与一次性配对码；不会发送明文密码，也不会把设备私钥交给电脑。
      </NeuHintText>
      {expired ? (
        <NeuHintText tone="danger">配对码已过期：请取消并在电脑上重新生成二维码/配对码。</NeuHintText>
      ) : null}
      <View style={{ flexDirection: "row", gap: tokens.space.x3 }}>
        <NeuButton
          variant="primary"
          style={{ flex: 1 }}
          disabled={expired}
          onPress={props.onConfirm}
          accessibilityLabel="核对无误，开始配对"
        >
          核对无误，开始配对
        </NeuButton>
        <NeuButton variant="secondary" onPress={props.onCancel} accessibilityLabel="取消配对">
          取消
        </NeuButton>
      </View>
    </NeuCard>
  );
}
