/** The phone's per-computer preset preference for sessions created later.
 * Mirrors DSH Settings' roster selection without editing presets or writing
 * the computer's global agent-preset-registry settings namespace.
 */
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useAppStore, useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import { ChevronRightIcon } from "./icons.tsx";
import { DshSelectionSheet, type DshSelectionOption } from "./DshControls.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

interface PresetSheetScope {
  hostId: string;
  generation: number;
}

const HOST_DEFAULT = "host-default";
const PRESET_PREFIX = "preset:";

export function AgentPresetSettings() {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const hosts = useAppStore((state) => state.hosts);
  const hostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const catalog = useAppStore((state) => state.controlCatalog);
  const createPreset = useAppStore((state) => state.createPreset);
  const controlsLoading = useAppStore((state) => state.controlsLoading);
  const controlsSaving = useAppStore((state) => state.controlsSaving);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const presetPreferenceLoading = useAppStore((state) => state.presetPreferenceLoading);
  const controlsError = useAppStore((state) => state.controlsError);
  const [sheetScope, setSheetScope] = useState<PresetSheetScope | null>(null);
  const hostName = hosts.find((host) => host.binding.hostId === hostId)?.binding.hostName ?? "未选择电脑";
  const generation = phase.kind === "ready" ? phase.generation : null;
  const online = generation !== null;
  const busy = controlsLoading || controlsSaving || creatingSession || presetPreferenceLoading;
  const supported = catalog?.canSelectPreset === true;
  const canSelect = hostId !== null && online && (supported || createPreset !== undefined) && !busy;
  const selected = catalog?.presets.find((preset) => preset.id === createPreset);
  const selectedLabel = presetPreferenceLoading ? "正在读取本机偏好…"
    : createPreset === undefined ? "跟随电脑默认" : selected?.label || createPreset;

  // A fresh connection may not yet have loaded its roster. Do this once per
  // connection, and leave retries to the explicit action rather than a loop.
  useEffect(() => {
    if (hostId === null || generation === null) return;
    const state = store.getState();
    if (state.currentHostId === hostId && state.phase.kind === "ready" && state.phase.generation === generation &&
      state.controlCatalog === null && !state.controlsLoading) {
      void state.refreshControlCatalog();
    }
  }, [store, hostId, generation]);

  useEffect(() => {
    setSheetScope(null);
  }, [hostId, generation]);

  const options = useMemo<readonly DshSelectionOption[]>(() => {
    const values: DshSelectionOption[] = [{
      id: HOST_DEFAULT,
      label: "跟随电脑默认",
      description: "新会话使用电脑端当时的默认 Agent 预设。",
      selected: createPreset === undefined,
    }];
    for (const preset of catalog?.presets ?? []) {
      values.push({
        id: PRESET_PREFIX + preset.id,
        label: preset.label || preset.id,
        description: [preset.description, preset.label !== preset.id ? preset.id : undefined].filter(Boolean).join(" · ") || undefined,
        selected: preset.id === createPreset,
        disabled: !catalog?.canSelectPreset,
      });
    }
    if (createPreset !== undefined && !catalog?.presets.some((preset) => preset.id === createPreset)) {
      values.push({
        id: PRESET_PREFIX + createPreset,
        label: createPreset,
        description: "已保存的预设不在当前电脑清单中。可选择其他预设或跟随电脑默认。",
        selected: true,
        disabled: true,
      });
    }
    return values;
  }, [catalog, createPreset]);

  function openSheet(): void {
    const state = store.getState();
    if (state.currentHostId === null || state.phase.kind !== "ready" || (!state.controlCatalog?.canSelectPreset && state.createPreset === undefined) ||
      state.controlsLoading || state.controlsSaving || state.creatingSession || state.presetPreferenceLoading) return;
    setSheetScope({ hostId: state.currentHostId, generation: state.phase.generation });
  }

  function choosePreset(optionId: string): void {
    const state = store.getState();
    if (sheetScope === null || state.currentHostId !== sheetScope.hostId || state.phase.kind !== "ready" ||
      state.phase.generation !== sheetScope.generation ||
      state.controlsLoading || state.controlsSaving || state.creatingSession || state.presetPreferenceLoading) {
      setSheetScope(null);
      return;
    }
    if (optionId === HOST_DEFAULT) {
      state.setCreatePreset(undefined);
    } else {
      if (!optionId.startsWith(PRESET_PREFIX)) return;
      const presetId = optionId.slice(PRESET_PREFIX.length);
      if (!state.controlCatalog?.canSelectPreset || !state.controlCatalog.presets.some((preset) => preset.id === presetId)) return;
      state.setCreatePreset(presetId);
    }
    setSheetScope(null);
  }

  function refreshCatalog(): void {
    const state = store.getState();
    if (state.currentHostId !== hostId || state.phase.kind !== "ready" || state.controlsLoading) return;
    void state.refreshControlCatalog();
  }

  let availability: string | undefined;
  if (hostId === null) availability = "配对并连接电脑后，可选择新会话的 Agent 预设。";
  else if (!online) availability = "连接这台电脑后可读取并选择 Agent 预设。";
  else if (presetPreferenceLoading) availability = "正在读取本机为这台电脑保存的预设偏好。";
  else if (controlsLoading) availability = "正在读取电脑提供的预设清单…";
  else if (catalog === null) availability = controlsError ? "预设清单读取失败，可重试。" : "这台电脑未提供 Agent 预设设置能力。";
  else if (!supported) availability = "这台电脑不支持选择新会话的 Agent 预设。";
  else if (createPreset !== undefined && selected === undefined) availability = "已保存的预设不在当前电脑清单中，请重新选择。";

  const sheetVisible = sheetScope !== null && sheetScope.hostId === hostId && sheetScope.generation === generation;
  return (
    <View style={{ gap: metrics.space.sm }}>
      <Text accessibilityRole="header" style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
        Agent 预设
      </Text>
      <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>当前电脑：{hostName}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`新会话 Agent 预设：${selectedLabel}，当前电脑 ${hostName}`}
        accessibilityHint="打开电脑提供的预设清单，仅影响今后新建的会话"
        accessibilityState={{ disabled: !canSelect, expanded: sheetVisible }} disabled={!canSelect} onPress={openSheet}
        style={({ pressed }) => ({ minHeight: 56, paddingVertical: metrics.space.md, paddingHorizontal: metrics.space.sm,
          borderBottomWidth: 1, borderBottomColor: colors.hairline, flexDirection: "row", alignItems: "center",
          gap: metrics.space.md, backgroundColor: pressed ? colors.bgRow : "transparent", opacity: canSelect ? 1 : 0.55 })}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={text(metrics.font.body, { color: colors.text, weight: "500" })}>新会话预设</Text>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>{selectedLabel}</Text>
          {selected?.description ? <Text style={text(metrics.font.small, { color: colors.textTertiary, lineHeight: 21 })}>{selected.description}</Text> : null}
        </View>
        <ChevronRightIcon size={14} color={colors.textTertiary} />
      </Pressable>
      <Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>
        为这台电脑保存本机的新会话偏好；不改变已有会话或电脑端的默认预设。
      </Text>
      {availability ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>{availability}</Text> : null}
      {controlsError ? <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.danger, lineHeight: 21 })}>{controlsError}</Text> : null}
      {online && !controlsLoading ? <View style={{ alignItems: "flex-start" }}>
        <ActionButton label={catalog === null ? "重试读取预设清单" : "刷新预设清单"} onPress={refreshCatalog} disabled={controlsSaving || creatingSession} />
      </View> : null}
      <DshSelectionSheet visible={sheetVisible} title="新会话 Agent 预设" subtitle={`当前电脑：${hostName}`} options={options}
        busy={busy} error={controlsError} onSelect={choosePreset} onClose={() => setSheetScope(null)}
        footer={<Text style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>
          预设名称与说明来自电脑。选择只用于手机在这台电脑上新建的会话，不编辑预设内容。
        </Text>} />
    </View>
  );
}
