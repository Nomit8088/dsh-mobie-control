/**
 * DeviceToolsCard (protocol §5.12, D1): the phone-side grant surface.
 *
 * Each row distinguishes phone-local consent, Android permission and the current
 * computer's effective authorization. Permission requests settle before refresh.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import type { DeviceAuthorizationState } from "../../store/deps.ts";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { describeError } from "../../store/logic.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** D1 default scopes; SAF-rooted fs scopes arrive with D2. */
const TOOL_ROWS: Array<{ id: string; label: string; scope: string; permission?: string }> = [
  { id: "fs.list", label: "文件列表", scope: "fs.list:*" },
  { id: "fs.read", label: "文件读取", scope: "fs.read:*" },
  { id: "media.search", label: "相册检索", scope: "media.search:*", permission: "android.permission.READ_MEDIA_IMAGES" },
  { id: "calendar.read", label: "日程读取", scope: "calendar.read:*", permission: "android.permission.READ_CALENDAR" },
];

const STATE_LABELS: Record<string, string> = {
  granted: "已授权",
  partial: "部分授权",
  denied: "未授权",
  unavailable: "系统不支持",
  unsupported: "此版本不支持",
};

export function DeviceToolsCard() {
  const colors = useCodexColors();
  const control = useAppStore((state) => state.deps.deviceControl);
  const navigate = useAppStore((state) => state.navigate);
  if (!control) return <LegacyDeviceToolsCard />;
  return <Card>
    <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>按来源管理手机权限</Text>
    <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>旧全局授权不自动迁移到任何电脑。请在权限中心选择来源与实际资源；旧授权按钮已停用。</Text>
    <ActionButton label="打开手机能力与授权" onPress={() => navigate({ name: "device_control" })} />
  </Card>;
}

function LegacyDeviceToolsCard() {
  const colors = useCodexColors();
  const deps = useAppStore((state) => state.deps);
  const deviceCapability = useAppStore((state) => state.deviceCapability);
  const phase = useAppStore((state) => state.phase);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const showToast = useAppStore((state) => state.showToast);
  const api = deps.deviceTools;
  const [states, setStates] = useState<Record<string, DeviceAuthorizationState>>({});
  const reloadVersion = useRef(0);
  const [grants, setGrants] = useState<Array<{ grantId: string; displayName: string; mode: string }>>([]);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (api === undefined) return;
    const version = ++reloadVersion.current;
    const [rows, folders] = await Promise.all([
      api.states().catch(() => undefined),
      api.saf?.grants().catch(() => []) ?? Promise.resolve([]),
    ]);
    // An older read must not overwrite the post-grant/revoke snapshot.
    if (version !== reloadVersion.current) return;
    if (rows !== undefined) setStates(Object.fromEntries(rows.map((row) => [row.id, row])));
    setGrants(folders);
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload, deviceCapability, phase, currentHostId]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void reload();
    });
    return () => { subscription.remove(); reloadVersion.current += 1; };
  }, [reload]);

  if (api === undefined) return null;

  const grant = async (row: (typeof TOOL_ROWS)[number]): Promise<void> => {
    setBusy(true);
    try {
      if (row.permission !== undefined) {
        if (!(await api.ensurePermission(row.permission))) {
          showToast("系统权限未授予，请允许权限后重试", "warn");
          return;
        }
      }
      await api.grant(row.id, row.scope);
      await api.refresh();
      showToast(phase.kind === "ready" && deviceCapability ? `已授权：${row.label}` : `本机已授权：${row.label}，连接电脑后可同步授权`, "success");
    } catch (error) {
      showToast("授权失败：" + describeError(error), "error");
    } finally {
      // Always re-read: a half-applied grant (dialog asked, scope not recorded)
      // must still show its real platform state instead of the stale one.
      await reload();
      setBusy(false);
    }
  };

  const revoke = async (row: (typeof TOOL_ROWS)[number]): Promise<void> => {
    setBusy(true);
    try {
      await api.revoke(row.id);
      await api.refresh();
      showToast(`已撤销：${row.label}`, "info");
    } catch (error) {
      showToast("撤销失败：" + describeError(error), "error");
    } finally {
      await reload();
      setBusy(false);
    }
  };

  /**
   * Add one SAF folder root.
   *
   * The folder and per-tool consent are stored on the phone. When a computer
   * is connected, the same scopes are synchronized to that computer as well.
   */
  const pickFolder = async (writable: boolean): Promise<void> => {
    if (api.saf === undefined) return;
    setBusy(true);
    try {
      const grantRow = await api.saf.pick(writable);
      if (grantRow === null) {
        showToast("已取消选择文件夹", "info");
        return;
      }
      showToast(`已添加${writable ? "可写" : "只读"}文件夹：${grantRow.displayName}`, "success");
      // The bridge grant for fs.list/fs.read/fs.write covering this tree.
      try {
        await api.grant("fs.list", "fs.list:" + (grantRow.treeUri ?? "*"));
        await api.grant("fs.read", "fs.read:" + (grantRow.treeUri ?? "*"));
        if (grantRow.mode === "rw") {
          await api.grant("fs.write", "fs.write:" + (grantRow.treeUri ?? "*"));
        }
        await api.refresh();
      } catch (error) {
        // Local grants survive a synchronization failure.
        showToast(`本机已授权，电脑端同步未完成（${describeError(error)}）。连接电脑后可重试同步。`, "warn");
      }
    } catch (error) {
      showToast("文件夹授权失败：" + describeError(error), "error");
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const releaseFolder = async (grantId: string): Promise<void> => {
    if (api.saf === undefined) return;
    setBusy(true);
    try {
      await api.saf.release(grantId);
      showToast("已移除文件夹授权", "info");
    } catch (error) {
      showToast("移除失败：" + describeError(error), "error");
    } finally {
      await reload();
      setBusy(false);
    }
  };

  return (
    <Card style={{ gap: metrics.space.md }}>
      <View style={{ gap: 2 }}>
        <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>设备工具授权</Text>
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
          可分别授权文件列表、文件读取、相册和日程，随时撤销。文件操作仅限已授权目录；本机授权与当前电脑授权分别显示。
        </Text>
      </View>
      {!deviceCapability ? (
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
          当前未连接支持设备工具的电脑；可先管理本机授权，连接后再同步到电脑。
        </Text>
      ) : null}
      {TOOL_ROWS.map((row) => {
        const status = states[row.id];
        const state = status?.state;
        const localGranted = status?.localGranted === true;
        const needsPermission = localGranted && status?.platformState === "denied";
        const syncNeeded = localGranted && deviceCapability && phase.kind === "ready" &&
          status?.bridgeState !== "granted" && status?.bridgeState !== "partial";
        return (
          <View key={row.id} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 44 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(metrics.font.small, { color: colors.text })}>{row.label}</Text>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                本机：{STATE_LABELS[state ?? "unavailable"] ?? "未知"}
                {status?.bridgeState === "offline" ? " · 电脑未连接" : status?.bridgeState ? ` · 电脑：${STATE_LABELS[status.bridgeState] ?? "未知"}` : ""}
              </Text>
            </View>
            {syncNeeded || needsPermission ? (
              <ActionButton label={needsPermission ? "允许系统权限" : "同步授权"} variant="primary" disabled={busy} onPress={() => void grant(row)} />
            ) : null}
            {localGranted ? (
              <ActionButton label="撤销" variant="secondary" disabled={busy} onPress={() => void revoke(row)} />
            ) : (
              <ActionButton label="授权" variant="primary" disabled={busy} onPress={() => void grant(row)} />
            )}
          </View>
        );
      })}

      {/* SAF folder grants (D2, 需求① 读写分离): ro/rw roots for fs tools. */}
      {api.saf === undefined ? null : (
        <View style={{ gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.md }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>文件夹授权（只读/可写分离）</Text>
          {grants.map((row) => (
            <View key={row.grantId} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 44 }}>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.text })}>
                  {row.displayName}
                </Text>
                <Text style={text(metrics.font.tiny, { color: row.mode === "rw" ? colors.warn : colors.textTertiary })}>
                  {row.mode === "rw" ? "可写" : "只读"}
                </Text>
              </View>
              <ActionButton label="移除" variant="secondary" disabled={busy} onPress={() => void releaseFolder(row.grantId)} />
            </View>
          ))}
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <ActionButton label="添加只读文件夹" variant="primary" disabled={busy} onPress={() => void pickFolder(false)} />
            <ActionButton label="添加可写文件夹" variant="secondary" disabled={busy} onPress={() => void pickFolder(true)} />
          </View>
        </View>
      )}
    </Card>
  );
}
