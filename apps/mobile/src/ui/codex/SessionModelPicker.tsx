import { useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { ControlModelOption, ModelSelection } from "@dsh-mobile/protocol";

import { SearchIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface SessionModelPickerProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  models: readonly ControlModelOption[];
  current?: ModelSelection;
  loading?: boolean;
  saving?: boolean;
  error?: string;
  /** Explanation shown when the current configuration can only be viewed. */
  unavailableReason?: string;
  /** Extra scope information shown beside the apply action. */
  applyNote?: string;
  applyLabel?: string;
  title?: string;
  emptyText?: string;
  hideProvider?: boolean;
  onRetry?: () => void;
  onReset?: () => void;
  onApply: (selection: ModelSelection) => void;
}

const effortLabels = new Map([
  ["off", "关闭"],
  ["none", "关闭"],
  ["minimal", "极低"],
  ["low", "低"],
  ["medium", "中"],
  ["high", "高"],
  ["xhigh", "极高"],
  ["max", "最高"],
]);

export function modelEffortLabel(effort?: string): string {
  return effort === undefined ? "模型默认" : effortLabels.get(effort) ?? effort;
}

function sameModel(left: ModelSelection | undefined, right: ModelSelection): boolean {
  return left?.provider === right.provider && left.model === right.model;
}

export function SessionModelPicker(props: SessionModelPickerProps) {
  return props.visible ? <ModelSheet {...props} /> : null;
}

function ModelSheet({ visible, onClose, bottomInset, models, current, loading = false, saving = false, error, unavailableReason,
  applyNote, applyLabel = "应用到当前会话", title = "模型与思考强度", emptyText = "这台电脑没有可选模型", hideProvider = false, onRetry, onReset, onApply }: SessionModelPickerProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<ModelSelection>();
  const selection = draft ?? current;
  const selectedModel = models.find((model) => sameModel(selection, model));
  const currentModel = models.find((model) => sameModel(current, model));
  const selectedEffort = selection?.reasoningEffort;
  const efforts = [...new Set(selectedModel?.reasoningEfforts)];
  const canEdit = unavailableReason === undefined && !saving && !loading;
  const different = selection !== undefined && (!sameModel(current, selection) || current?.reasoningEffort !== selectedEffort);
  const canApply = canEdit && !error && selectedModel !== undefined && different && (selectedEffort === undefined || efforts.includes(selectedEffort));
  const search = query.trim().toLowerCase();
  const results = models.filter((model) => `${model.label} ${model.provider} ${model.model}`.toLowerCase().includes(search));
  const muted = text(fonts.small, { color: colors.textSecondary });
  const updateDraft = (model: ControlModelOption, effort: string | undefined) => {
    setDraft({ provider: model.provider, model: model.model, ...(effort === undefined ? {} : { reasoningEffort: effort }) });
  };
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };

  return <CodexSheet visible={visible} onClose={close} title={title} bottomInset={bottomInset} avoidKeyboard>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      {current && (!currentModel || !canEdit) && <Text style={muted}>
        {`当前 · ${currentModel?.label ?? current.model}${current.reasoningEffort !== undefined || currentModel?.reasoningEfforts?.length ?
          ` · ${modelEffortLabel(current.reasoningEffort)}` : ""}`}
      </Text>}
      {unavailableReason && <Text accessibilityLiveRegion="polite" style={muted}>{unavailableReason}</Text>}
      {onReset && <ActionButton label="使用电脑默认模型" onPress={onReset} disabled={saving} />}
      {error && <View style={{ gap: metrics.space.sm }}>
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>
        {onRetry && <ActionButton label="重新读取模型设置" onPress={onRetry} disabled={loading || saving} />}
      </View>}
      {loading && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text accessibilityLiveRegion="polite" style={muted}>正在读取模型设置…</Text>
      </View>}
      {models.length > 0 && <>
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.md,
          borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, backgroundColor: colors.bgRow }}>
          <SearchIcon size={16} color={colors.textSecondary} />
          <TextInput accessibilityLabel="搜索模型" placeholder="搜索模型" placeholderTextColor={colors.textTertiary}
            autoCapitalize="none" autoCorrect={false} value={query} onChangeText={setQuery} editable={!saving}
            style={text(fonts.body, { color: colors.text, minHeight: 44, flex: 1 })} />
        </View>
        {results.length === 0 ? <Text style={muted}>没有匹配的模型</Text> :
          <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 224 }}>
            {results.map((model) => {
              const isCurrent = sameModel(current, model);
              const isSelected = selectedModel?.id === model.id;
              return <Pressable key={model.id} accessibilityRole="radio"
                accessibilityLabel={`${model.label}${model.provider ? `，${model.provider}` : ""}${isCurrent ? "，当前模型" : ""}`}
                accessibilityState={{ checked: isSelected, disabled: !canEdit }} disabled={!canEdit}
                onPress={() => {
                  Keyboard.dismiss();
                  if (isSelected && (selectedEffort === undefined || efforts.includes(selectedEffort))) return;
                  const currentEffort = isCurrent ? current?.reasoningEffort : undefined;
                  updateDraft(model, currentEffort && model.reasoningEfforts?.includes(currentEffort) ? currentEffort : undefined);
                }}
                style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.md,
                  paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, borderRadius: metrics.radius.chip,
                  backgroundColor: isSelected || pressed ? colors.bgRow : "transparent" })}>
                <View style={{ flex: 1, minWidth: 0, gap: metrics.space.xs }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: isSelected ? "600" : "500" })}>{model.label}</Text>
                  {!hideProvider && model.provider ? <Text style={muted}>{model.provider}</Text> : null}
                </View>
                {isSelected ? <Text accessible={false} style={text(fonts.body, { color: colors.accent, weight: "600" })}>✓</Text> :
                  isCurrent && <Text style={muted}>当前</Text>}
              </Pressable>;
            })}
          </ScrollView>}
      </>}
      {!loading && models.length === 0 && unavailableReason === undefined && !error && <Text style={muted}>{emptyText}</Text>}
      {selectedModel && efforts.length > 0 && <View style={{ gap: metrics.space.sm }}>
        <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>思考强度</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {[undefined, ...efforts].map((effort) => {
            const checked = selectedEffort === effort;
            return <Pressable key={effort ?? ""} accessibilityRole="radio" accessibilityState={{ checked, disabled: !canEdit }}
              disabled={!canEdit} onPress={() => updateDraft(selectedModel, effort)}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingVertical: metrics.space.sm, paddingHorizontal: metrics.space.md,
                borderWidth: 1, borderRadius: metrics.radius.chip, borderColor: checked ? colors.borderStrong : colors.border,
                backgroundColor: checked || pressed ? colors.bgPill : colors.bgPillIdle })}>
              <Text style={text(fonts.small, { color: colors.text, weight: checked ? "600" : "400" })}>{modelEffortLabel(effort)}</Text>
            </Pressable>;
          })}
        </View>
      </View>}
      {unavailableReason === undefined && (models.length > 0 || saving) && <>
        {applyNote && <Text style={muted}>{applyNote}</Text>}
        <ActionButton label={saving ? "正在应用…" : applyLabel} variant="primary" disabled={!canApply}
          onPress={() => {
            if (!canApply || selection === undefined) return;
            Keyboard.dismiss();
            onApply(selection);
          }} />
      </>}
    </View>
  </CodexSheet>;
}
