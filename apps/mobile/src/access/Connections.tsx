import { useEffect, useState } from "react";
import { Modal, Text, View } from "react-native";
import { reloadAppAsync } from "expo";
import { PlatformEntryPage } from "../ui/PlatformEntryPage.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { SwitchBlocked, type AccessManager, type AccessTarget } from "./manager.ts";
import { SWITCH_FAILED, type AccessId } from "./active.ts";
import { PersonalReleaseButton } from "./PersonalReleaseButton.tsx";
import type { PersonalLifecycle } from "../screens/AccessScreen.tsx";

/** The old runtime stays mounted behind this sheet until an explicit confirmation. */
export function Connections({ access, personal, onCancel, onSwitch }: {
  access: AccessManager;
  personal: PersonalLifecycle | null;
  onCancel(): void;
  onSwitch(id: AccessId): Promise<void>;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [targets, setTargets] = useState<AccessTarget[]>();
  const [failed, setFailed] = useState(false);
  const [choice, setChoice] = useState<AccessTarget | null>(null);
  const [count, setCount] = useState<number | null>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let live = true;
    void access.list().then(rows => { if (live) setTargets(rows); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [access]);
  useEffect(() => {
    if (!choice) return;
    let live = true;
    void access.pending().then(n => { if (live) setCount(Math.max(n, personal?.pending() ?? 0)); })
      .catch(() => { if (live) setCount(null); });
    return () => { live = false; };
  }, [choice, access, personal]);
  const cancel = () => {
    if (busy) return;
    setNotice("");
    if (choice) { setChoice(null); setCount(undefined); }
    else onCancel();
  };
  const hint = text(fonts.body, { color: colors.textSecondary });
  return <Modal visible onRequestClose={cancel}>
    <PlatformEntryPage title={choice ? "确认切换" : "连接与设备"}>
      <View style={{ gap: metrics.space.lg }}>
        {choice ? <>
          <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>{choice.label}</Text>
          <Text accessibilityLiveRegion="polite" style={hint}>{count === undefined ? "正在核对原连接…"
            : count === null ? "暂时无法核实原连接的操作数量。" : `本机当前可见 ${count} 项正在执行或待核实的操作。`}</Text>
          <Text style={hint}>原设备可能继续执行任务。切换会重新打开应用，保留原登录、绑定和已保存的草稿，不会自动发送消息。</Text>
          {!!notice && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.danger })}>{notice}</Text>}
          <ActionButton label={busy ? "正在核对连接…" : "确认切换"} variant="primary" disabled={busy || count === undefined}
            onPress={() => {
              if (busy || count === undefined) return;
              setBusy(true);
              void onSwitch(choice.id).catch(error => {
                setNotice(error instanceof SwitchBlocked ? error.message : SWITCH_FAILED);
                setBusy(false);
              });
            }} />
        </> : <>
          {failed ? <Text accessibilityRole="alert" style={hint}>暂时无法读取设备列表，请解锁手机后重试。</Text>
            : !targets && <Text style={hint}>正在读取已保存的连接…</Text>}
          {targets?.map(target => target.unavailable ? <Text key="unavailable" accessibilityRole="alert" style={hint}>{target.label}</Text>
            : <ActionButton key={target.id} disabled={target.id === access.current}
            label={`${target.label}${target.id === access.current ? "（当前）" : ""}`} onPress={() => setChoice(target)} />)}
          <ActionButton label="添加连接或选择其他接入方式" onPress={() => setChoice({ id: null, label: "返回接入方式选择页" })} />
          {access.current && access.current !== "managed" && <PersonalReleaseButton />}
        </>}
        <ActionButton label="取消" disabled={busy} onPress={cancel} />
      </View>
    </PlatformEntryPage>
  </Modal>;
}

/** Never retry bootstrap in the frozen JS instance, even if Android could not reload it. */
export function AccessReload({ failed }: { failed: boolean }) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [retry, setRetry] = useState(failed);
  useEffect(() => {
    if (retry) return;
    const timeout = setTimeout(() => setRetry(true), 8000);
    void reloadAppAsync("access-switch").catch(() => setRetry(true));
    return () => clearTimeout(timeout);
  }, [retry]);
  return <PlatformEntryPage title={retry ? "请重新打开应用" : "正在切换连接…"}>
    {retry && <>
      <Text accessibilityRole="alert" style={text(fonts.body, { color: colors.textSecondary })}>{SWITCH_FAILED}</Text>
      <ActionButton label="重新打开应用" onPress={() => setRetry(false)} />
    </>}
  </PlatformEntryPage>;
}
