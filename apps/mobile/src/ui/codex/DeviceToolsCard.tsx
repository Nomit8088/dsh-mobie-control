/**
 * DeviceToolsCard (protocol §5.12, D1): the phone-side grant surface.
 *
 * The bridge holds the authorization truth (`StoredDeviceGrant`); this card is
 * the only grant entry point in D1. Per tool: platform state, one Grant/Revoke
 * pair. Media/calendar first fire their android permission dialog — the grant
 * then records the scope on the bridge and re-reports capabilities, so the
 * effective state the model sees updates in one round trip.
 */
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { describeError } from "../../store/logic.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** D1 default scopes; SAF-rooted fs scopes arrive with D2. */
const TOOL_ROWS: Array<{ id: string; label: string; scope: string; permission?: string }> = [
  { id: "fs.list", label: "文件列表（应用目录）", scope: "fs.list:*" },
  { id: "fs.read", label: "文件读取（应用目录）", scope: "fs.read:*" },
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
  const deps = useAppStore((state) => state.deps);
  const deviceCapability = useAppStore((state) => state.deviceCapability);
  const showToast = useAppStore((state) => state.showToast);
  const api = deps.deviceTools;
  const [states, setStates] = useState<Record<string, string>>({});
  const [grants, setGrants] = useState<Array<{ grantId: string; displayName: string; mode: string }>>([]);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (api === undefined) return;
    try {
      const rows = await api.states();
      setStates(Object.fromEntries(rows.map((row) => [row.id, row.state])));
    } catch {
      // Platform state is best-effort display; the card never blocks settings.
    }
    try {
      setGrants((await api.saf?.grants()) ?? []);
    } catch {
      setGrants([]);
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload, deviceCapability]);

  if (api === undefined) return null;

  const grant = async (row: (typeof TOOL_ROWS)[number]): Promise<void> => {
    setBusy(true);
    try {
      if (row.permission !== undefined) {
        await api.ensurePermission(row.permission);
        // The dialog is async; the grant below still records the scope, and a
        // later visit re-reads the platform state.
      }
      await api.grant(row.id, row.scope);
      await api.refresh();
      showToast(`已授权：${row.label}`, "success");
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
   * Two authorities, deliberately reported apart:
   *  - **本机**: `saf.pick` persists the OS grant and writes the L2 policy row. That
   *    is already complete — the kernel enforces it, and no later network failure
   *    takes it back.
   *  - **电脑**: the bridge scope (`device/grant`) needs a ready connection
   *    (`requireConnection` throws `protocol/not-ready` otherwise).
   * Reporting the second failure as "folder authorization failed" was doubly wrong:
   * the folder *was* added, and `reload()` then sat behind the throw, so the new row
   * never appeared and the press looked dead. The local success is announced first
   * and the unsynced scope is a distinct, actionable warning.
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
        await api.grant("fs.read", "fs.read:" + (grantRow.treeUri ?? "*"));
        if (grantRow.mode === "rw") {
          await api.grant("fs.write", "fs.write:" + (grantRow.treeUri ?? "*"));
        }
        await api.refresh();
      } catch (error) {
        // Honest about what is missing: the scope is not queued anywhere, so it
        // only lands once a computer is connected and 「授权」 is pressed again.
        showToast(`本机已授权，但未同步到电脑（${describeError(error)}）。连接电脑后请再点一次「授权」。`, "warn");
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
          授权后，电脑上的 DSH 可以在本机执行对应的只读工具（protocol §5.12）；读写分离，随时可撤销。
        </Text>
      </View>
      {!deviceCapability ? (
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
          当前电脑的 bridge 未提供设备工具能力，以下授权在连接后生效。
        </Text>
      ) : null}
      {TOOL_ROWS.map((row) => {
        const state = states[row.id];
        const grantedOnBridge = state === "granted" && deviceCapability;
        return (
          <View key={row.id} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 44 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(metrics.font.small, { color: colors.text })}>{row.label}</Text>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                {STATE_LABELS[state ?? "unavailable"] ?? "未知"}
              </Text>
            </View>
            {grantedOnBridge ? (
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
