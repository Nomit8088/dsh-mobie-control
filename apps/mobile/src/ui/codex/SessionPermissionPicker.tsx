import { useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import type { ControlOption } from "@dsh-mobile/protocol";

import {
  PermissionAutoReviewIcon,
  PermissionDefaultIcon,
  PermissionFullAccessIcon,
  PermissionReadOnlyIcon,
  PermissionWorkspaceWriteIcon,
  QuestionCircleIcon,
  SparkIcon,
  SuccessIcon,
} from "./icons.tsx";
import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { isHighRiskPermissionPreset, permissionIconKind, permissionOptionLabel, presetOptionLabel } from "./session-permissions.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function PermissionPresetIcon({ id, size = 18, color }: {
  id?: string | undefined;
  size?: number | undefined;
  color?: string | undefined;
}) {
  const kind = permissionIconKind(id);
  const props = {
    ...(size === undefined ? {} : { size }),
    ...(color === undefined ? {} : { color }),
  };
  switch (kind) {
    case "workspace-write":
      return <PermissionWorkspaceWriteIcon {...props} />;
    case "full-access":
      return <PermissionFullAccessIcon {...props} />;
    case "auto-review":
      return <PermissionAutoReviewIcon {...props} />;
    case "read-only":
      return <PermissionReadOnlyIcon {...props} />;
    case "default":
      return <PermissionDefaultIcon {...props} />;
    case "unknown":
      return <QuestionCircleIcon {...props} />;
  }
}

export interface SessionPermissionPickerProps {
  visible: boolean;
  onClose: () => void;
  onBack?: (() => void) | undefined;
  bottomInset: number;
  permissions: readonly ControlOption[];
  current?: string | undefined;
  loading?: boolean | undefined;
  saving?: boolean | undefined;
  error?: string | undefined;
  unavailableReason?: string | undefined;
  computerTitle?: string | undefined;
  sessionTitle?: string | undefined;
  applyNote?: string | undefined;
  onRetry?: (() => void) | undefined;
  onReset?: (() => void) | undefined;
  onSelect: (permissionId: string) => void;
}

export function SessionPermissionPicker(props: SessionPermissionPickerProps) {
  return props.visible ? <PermissionPickerSheet {...props} /> : null;
}

function PermissionPickerSheet({
  visible,
  onClose,
  onBack,
  bottomInset,
  permissions,
  current,
  loading = false,
  saving = false,
  error,
  unavailableReason,
  computerTitle,
  sessionTitle,
  applyNote,
  onRetry,
  onReset,
  onSelect,
}: SessionPermissionPickerProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [confirming, setConfirming] = useState<ControlOption | null>(null);
  const canEdit = unavailableReason === undefined && !saving && !loading;
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };
  const backHandler = confirming !== null
    ? () => setConfirming(null)
    : onBack;

  return (
    <CodexSheet visible={visible} onClose={close} onBack={backHandler} title={confirming ? "确认高风险权限" : "权限预设"} bottomInset={bottomInset}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        {confirming ? (
          <Card accent>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <PermissionFullAccessIcon size={20} color={colors.danger} />
              <Text style={text(fonts.body, { color: colors.danger, weight: "600", flex: 1 })}>{confirming.label}</Text>
              <Badge label="高风险" tone="danger" />
            </View>
            {confirming.description ? <Text style={muted}>{confirming.description}</Text> : null}
            <Text style={text(fonts.small, { color: colors.text, lineHeight: Math.round(fonts.small * 1.5) })}>
              完全权限允许代理在工作区外读写并执行未受限命令，请确认当前电脑与会话范围无误：
            </Text>
            <View style={{ padding: metrics.space.md, borderRadius: metrics.radius.chip, backgroundColor: colors.bgRow, gap: metrics.space.xs }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`电脑 · ${computerTitle || "当前电脑"}`}</Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`目标 · ${sessionTitle || "新建会话"}`}</Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`当前权限 · ${permissionOptionLabel(current, permissions)}`}</Text>
            </View>
            {error ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
              <ActionButton
                label={saving ? "正在切换…" : "确认切换完全权限"}
                variant="danger"
                disabled={!canEdit}
                onPress={() => onSelect(confirming.id)}
              />
              <ActionButton
                label="取消"
                variant="secondary"
                disabled={saving}
                onPress={() => setConfirming(null)}
              />
            </View>
          </Card>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <PermissionPresetIcon
                id={current}
                size={18}
                color={current && isHighRiskPermissionPreset(current) ? colors.danger : colors.textSecondary}
              />
              <Text style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>
                {`当前 · ${permissionOptionLabel(current, permissions)}`}
              </Text>
              {current && isHighRiskPermissionPreset(current) ? <Badge label="完全权限" tone="danger" /> : null}
            </View>
            {unavailableReason ? <Text accessibilityLiveRegion="polite" style={muted}>{unavailableReason}</Text> : null}
            {onReset ? <ActionButton label="使用电脑默认权限" onPress={onReset} disabled={saving} /> : null}
            {error ? (
              <View style={{ gap: metrics.space.sm }}>
                <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>
                {onRetry ? <ActionButton label="重新读取权限预设" onPress={onRetry} disabled={loading || saving} /> : null}
              </View>
            ) : null}
            {loading ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                <BusyIndicator size="small" color={colors.textSecondary} />
                <Text accessibilityLiveRegion="polite" style={muted}>正在读取权限预设…</Text>
              </View>
            ) : null}
            {permissions.length > 0 ? (
              <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 280 }}>
                {permissions.map((option) => {
                  const selected = option.id === current;
                  const highRisk = isHighRiskPermissionPreset(option.id);
                  return (
                    <Pressable
                      key={option.id}
                      accessibilityRole="radio"
                      accessibilityLabel={`${option.label}${option.description ? `，${option.description}` : ""}${highRisk ? "，高风险" : ""}${selected ? "，当前" : ""}`}
                      accessibilityState={{ checked: selected, disabled: !canEdit }}
                      disabled={!canEdit}
                      onPress={() => {
                        Keyboard.dismiss();
                        if (selected) {
                          close();
                          return;
                        }
                        if (highRisk) {
                          setConfirming(option);
                          return;
                        }
                        onSelect(option.id);
                      }}
                      style={({ pressed }) => ({
                        minHeight: 48,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: metrics.space.md,
                        paddingHorizontal: metrics.space.md,
                        paddingVertical: metrics.space.sm,
                        borderRadius: metrics.radius.chip,
                        backgroundColor: selected || pressed ? colors.bgRow : "transparent",
                        opacity: !canEdit ? 0.55 : 1,
                      })}
                    >
                      <View style={{ width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 10,
                        backgroundColor: highRisk ? colors.dangerSoft : selected ? colors.replyActionTint : colors.v2Soft }}>
                        <PermissionPresetIcon id={option.id} size={20}
                          color={highRisk ? colors.danger : selected ? colors.replyActionInk : colors.textSecondary} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: metrics.space.xs }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
                          <Text style={text(fonts.body, { color: highRisk ? colors.danger : colors.text, weight: selected ? "600" : "500" })}>
                            {option.label}
                          </Text>
                          {highRisk ? <Badge label="高风险" tone="danger" /> : null}
                        </View>
                        {option.description ? <Text style={muted}>{option.description}</Text> : null}
                      </View>
                      {selected ? <SuccessIcon size={19} color={colors.replyActionInk} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : !loading && unavailableReason === undefined && !error ? (
              <Text style={muted}>这台电脑没有可选权限预设</Text>
            ) : null}
            {applyNote ? <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.45) })}>{applyNote}</Text> : null}
          </>
        )}
      </View>
    </CodexSheet>
  );
}

export interface SessionPresetPickerProps {
  visible: boolean;
  onClose: () => void;
  onBack?: (() => void) | undefined;
  bottomInset: number;
  presets: readonly ControlOption[];
  current?: string | undefined;
  loading?: boolean | undefined;
  saving?: boolean | undefined;
  error?: string | undefined;
  unavailableReason?: string | undefined;
  applyNote?: string | undefined;
  onRetry?: (() => void) | undefined;
  onReset?: (() => void) | undefined;
  onSelect: (presetId: string) => void;
}

export function SessionPresetPicker(props: SessionPresetPickerProps) {
  return props.visible ? <PresetPickerSheet {...props} /> : null;
}

function PresetPickerSheet({
  visible,
  onClose,
  onBack,
  bottomInset,
  presets,
  current,
  loading = false,
  saving = false,
  error,
  unavailableReason,
  applyNote,
  onRetry,
  onReset,
  onSelect,
}: SessionPresetPickerProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const canEdit = unavailableReason === undefined && !saving && !loading;
  const currentOption = current ? presets.find((item) => item.id === current) : undefined;
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };

  return (
    <CodexSheet visible={visible} onClose={close} onBack={onBack} title="Agent 预设" bottomInset={bottomInset}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
          <SparkIcon size={16} color={colors.textSecondary} />
          <Text style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>
            {`当前 · ${presetOptionLabel(current, presets)}`}
          </Text>
        </View>
        {currentOption?.description ? <Text style={muted}>{currentOption.description}</Text> : null}
        {unavailableReason ? <Text accessibilityLiveRegion="polite" style={muted}>{unavailableReason}</Text> : null}
        {onReset ? <ActionButton label="使用电脑默认预设" onPress={onReset} disabled={saving} /> : null}
        {error ? (
          <View style={{ gap: metrics.space.sm }}>
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>
            {onRetry ? <ActionButton label="重新读取 Agent 预设" onPress={onRetry} disabled={loading || saving} /> : null}
          </View>
        ) : null}
        {loading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <BusyIndicator size="small" color={colors.textSecondary} />
            <Text accessibilityLiveRegion="polite" style={muted}>正在读取 Agent 预设…</Text>
          </View>
        ) : null}
        {presets.length > 0 ? (
          <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 280 }}>
            {presets.map((option) => {
              const selected = option.id === current;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="radio"
                  accessibilityLabel={`${option.label}${option.description ? `，${option.description}` : ""}${selected ? "，当前" : ""}`}
                  accessibilityState={{ checked: selected, disabled: !canEdit }}
                  disabled={!canEdit}
                  onPress={() => {
                    Keyboard.dismiss();
                    if (selected) {
                      close();
                      return;
                    }
                    onSelect(option.id);
                  }}
                  style={({ pressed }) => ({
                    minHeight: 48,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: metrics.space.md,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.sm,
                    borderRadius: metrics.radius.chip,
                    backgroundColor: selected || pressed ? colors.bgRow : "transparent",
                    opacity: !canEdit ? 0.55 : 1,
                  })}
                >
                  <SparkIcon size={16} color={selected ? colors.text : colors.textSecondary} />
                  <View style={{ flex: 1, minWidth: 0, gap: metrics.space.xs }}>
                    <Text style={text(fonts.body, { color: colors.text, weight: selected ? "600" : "500" })}>{option.label}</Text>
                    {option.description ? <Text style={muted}>{option.description}</Text> : null}
                  </View>
                  {selected ? <Text style={text(fonts.small, { color: colors.textSecondary })}>当前</Text> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        ) : !loading && unavailableReason === undefined && !error ? (
          <Text style={muted}>这台电脑没有可选 Agent 预设</Text>
        ) : null}
        {applyNote ? <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.45) })}>{applyNote}</Text> : null}
      </View>
    </CodexSheet>
  );
}
