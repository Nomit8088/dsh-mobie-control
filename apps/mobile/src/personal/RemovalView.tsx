import { useLayoutEffect, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { ActionButton } from "../ui/codex/Primitives.tsx";
import type { PersonalNative } from "./socket.ts";
import type { PersonalClient } from "./access.ts";
import { removePersonal } from "./removal.ts";

export type OnRemoved = (keyRef: string) => Promise<void>;

export function RemovalView({ native, keyRef, client, freeze, onRemoved, revoked }: {
  native: PersonalNative; keyRef: string; client?: PersonalClient; freeze?: () => void | Promise<void>; onRemoved?: OnRemoved; revoked?: boolean;
}) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const owner = useRef<{ native: PersonalNative; keyRef: string; client?: PersonalClient; prompt?: object } | null>(null);
  const allowed = !!onRemoved;
  useLayoutEffect(() => {
    if (!allowed) return;
    owner.current = { native, keyRef, client };
    const listener = AppState.addEventListener("change", state => {
      if (owner.current && state !== "active") owner.current.prompt = undefined;
    });
    return () => { owner.current = null; listener.remove(); };
  }, [native, keyRef, client, revoked, allowed]);
  if (!onRemoved) return null;
  async function confirm() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const { revoked } = await removePersonal(native, keyRef, client, freeze);
      Alert.alert("本机已移除", revoked ? "目标已确认撤销此手机的授权。" : "目标端撤销未确认。请在原电脑或 Bot 上移除此手机。",
        [{ text: "返回连接选择", onPress: () => void onRemoved?.(keyRef).catch(() => {
          Alert.alert("切换未完成", "请重新打开应用，在连接与设备中选择其他入口。");
        }) }], { cancelable: false });
    } catch {
      lock.current = false;
      setBusy(false);
      Alert.alert("移除未完成", "无法核实本机清理结果。请在原目标核对授权，解锁后再完成本机移除。");
    }
  }
  function ask() {
    const live = owner.current;
    if (!live || live.prompt || lock.current || AppState.currentState !== "active"
      || live.native !== native || live.client !== client || live.keyRef !== keyRef) return;
    const ticket = live.prompt = {};
    const dismiss = () => { if (live.prompt === ticket) live.prompt = undefined; };
    Alert.alert("移除此设备绑定？",
      revoked ? "目标已撤销此绑定。移除后将删除本机剩余的身份和密钥。已发送的操作可能继续执行。"
        : `这会删除本机的密钥、离线文字、草稿和待查记录。${client ? "将先向原目标申请撤销授权。" : "当前离线，仍需在原目标撤销手机授权。"} 已发送的操作可能继续执行。`,
      [{ text: "取消", style: "cancel", onPress: dismiss }, { text: "确认移除", style: "destructive", onPress: () => {
        if (owner.current !== live || live.prompt !== ticket) return;
        dismiss();
        if (AppState.currentState === "active") void confirm();
      } }], { onDismiss: dismiss });
  }
  return <ActionButton label={busy ? "正在移除…" : "移除此设备绑定"} variant="danger" disabled={busy} onPress={ask} />;
}
