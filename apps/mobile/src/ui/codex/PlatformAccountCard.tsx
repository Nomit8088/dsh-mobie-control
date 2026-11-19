import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { PhoneRegistration, PlatformInstance } from "@dsh-mobile/protocol";

import type { PlatformAccountClient, PlatformAccountFailure } from "../../agent/platform-account.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { PlatformBusinessPanel } from "./PlatformBusinessPanel.tsx";
import { Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

function failureLabel(failure: PlatformAccountFailure): string {
  switch (failure.code) {
    case "device/not-approved": return "手机登记待审批或已失效";
    case "instance/mode-blocked": return "实例模式阻断";
    case "revision/conflict": return "实例策略待同步";
    case "permission/denied":
      if (failure.detail === "missing-member") return "缺少实例成员资格";
      if (failure.detail === "missing-phone-grant") return "此手机缺少实例授权";
      return "租约申请被拒绝，请核对成员和手机授权";
    case "lease-expired":
    case "auth/expired": return "授权已过期，请检查登录并重新申请";
  }
  switch (failure.error) {
    case "network":
    case "timeout": return "平台网络不可达";
    case "unauthorized":
    case "not-logged-in": return "请核对登录信息或重新登录";
    case "storage": return "本机安全存储失败，请重试";
    case "lease-invalid": return "无法验证租约或可信时间";
    default: return "平台操作未完成，请重试";
  }
}

export function PlatformAccountCard({ client, business }: {
  client: PlatformAccountClient;
  business?: PlatformBusinessStore | undefined;
}) {
  const colors = useCodexColors();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [session, setSession] = useState(() => client.getSession());
  const [registrations, setRegistrations] = useState<readonly PhoneRegistration[]>([]);
  const [instances, setInstances] = useState<readonly PlatformInstance[] | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current !== null) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("");
    void action(controller.signal).catch(() => {
      if (!controller.signal.aborted) setNotice("平台操作未完成，请重试");
    }).finally(() => {
      pending.current = null;
      if (!controller.signal.aborted) {
        setSession(client.getSession());
        setBusy(false);
      }
    });
  }

  async function loadFacts(signal: AbortSignal) {
    const registrationsResult = await client.listRegistrations({ signal });
    if (signal.aborted) return;
    if (!registrationsResult.ok) return setNotice(failureLabel(registrationsResult));
    const instancesResult = await client.listInstances({ signal });
    if (signal.aborted) return;
    if (!instancesResult.ok) return setNotice(failureLabel(instancesResult));
    setRegistrations(registrationsResult.value);
    setInstances(instancesResult.value);
  }

  const deviceRegistration = registrations.find((entry) => entry.deviceId === client.getDeviceId()
    && entry.deviceKeyFingerprint === client.getDeviceKeyFingerprint());
  const approved = deviceRegistration?.approval === "approved" && deviceRegistration.status === "enabled";
  const mutedText = text(metrics.font.small, { color: colors.textSecondary });
  const inputStyle = { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10 };
  const button = (label: string, onPress: () => void, disabled = busy) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={{ minHeight: 44, justifyContent: "center", opacity: disabled ? 0.5 : 1 }}>
      <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{label}</Text>
    </Pressable>
  );

  return (
    <Card style={{ gap: metrics.space.sm }}>
      <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>平台账号</Text>
      {session === null ? <>
        <TextInput accessibilityLabel="平台用户名" placeholder="用户名" placeholderTextColor={colors.textTertiary}
          autoCapitalize="none" autoCorrect={false} value={username} onChangeText={setUsername} style={inputStyle} />
        <TextInput accessibilityLabel="平台密码" placeholder="密码" placeholderTextColor={colors.textTertiary}
          secureTextEntry autoCapitalize="none" autoCorrect={false} value={password} onChangeText={setPassword} style={inputStyle} />
        {button("登录平台", () => run(async (signal) => {
          const input = { username: username.trim(), password, signal };
          setPassword("");
          const time = await client.syncTime({ signal });
          if (signal.aborted) return;
          if (!time.ok) return setNotice(failureLabel(time));
          const result = await client.login(input);
          if (signal.aborted) return;
          if (!result.ok) return setNotice(failureLabel(result));
          setSession(result.value);
          await loadFacts(signal);
        }), busy || username.trim().length === 0 || password.length === 0)}
      </> : <>
        <Text style={mutedText}>{deviceRegistration === undefined ? "尚未查询到本机登记" :
          approved ? "手机登记已批准" : deviceRegistration.approval === "pending" ? "手机登记待审批" : "手机登记被拒绝或已失效"}</Text>
        {button("检查登记和实例", () => run(loadFacts))}
        {deviceRegistration === undefined && button("登记此手机", () => run(async (signal) => {
          const result = await client.registerPhone({ signal });
          if (signal.aborted) return;
          if (!result.ok) return setNotice(failureLabel(result));
          await loadFacts(signal);
        }))}
        {instances?.length === 0 && <Text style={mutedText}>尚无实例成员资格</Text>}
        {instances?.map((instance) => {
          const pendingPolicy = instance.pendingModeOperationId !== null || instance.desiredRevision > instance.appliedRevision;
          const unavailable = (instance.mode === "exclusive" && instance.exclusiveOwnerAccountId !== session.accountId)
            || instance.approval !== "approved" || instance.status !== "enabled";
          const modeLabel = instance.mode === "exclusive" ? "独享" : "共享";
          const status = instance.approval === "pending" ? "实例待审批" : pendingPolicy ? "策略待同步" : unavailable ? "实例不可用" : null;
          return <View key={instance.hostId}>
            <Text style={mutedText}>{instance.displayName}{status === null ? "" : ` · ${status}`}</Text>
            {approved && status === null && button(`连接${modeLabel}实例`, () => run(async (signal) => {
              if (!business) return setNotice("此版本缺少可信实例绑定来源");
              const result = await business.connect({ hostId: instance.hostId, registrationId: deviceRegistration.registrationId, signal });
              if (signal.aborted) return;
              if (result.ok) return;
              if ("recoverable" in result) return setNotice(failureLabel(result));
              if (result.error === "binding-unavailable") return setNotice("尚无可信实例绑定，无法连接");
              if (result.error === "binding-invalid") return setNotice("可信实例绑定无效或已过期");
              setNotice(`无法建立${modeLabel}实例连接，请重试`);
            }))}
          </View>;
        })}
        {business && <PlatformBusinessPanel business={business} />}
        {button("退出平台账号", () => run(async (signal) => {
          business?.disconnect();
          const result = await client.logout({ signal });
          if (signal.aborted) return;
          if (!result.ok) return setNotice(failureLabel(result));
          setRegistrations([]);
          setInstances(null);
          setNotice(result.value.serverRevoked ? "已退出，平台已确认注销" : "已在本机退出，平台注销尚未确认");
        }))}
      </>}
      {notice !== "" && <Text accessibilityLiveRegion="polite" style={mutedText}>{notice}</Text>}
    </Card>
  );
}
