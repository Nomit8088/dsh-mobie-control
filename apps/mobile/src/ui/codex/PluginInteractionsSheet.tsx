import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Pressable, Text, TextInput, View } from "react-native";
import { validatePluginInteractionValues, type PluginInteractionAction, type PluginInteractionField, type PluginInteractionValues, type PluginInteractionView } from "@dsh-mobile/protocol";
import { PluginInteractionSession, type InteractionOwner } from "../../plugins/interactions.ts";
import type { PluginInteractionEffect } from "@dsh-mobile/protocol";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

function InteractionAction({ view, action, session, disabled }: {
  view: PluginInteractionView; action: PluginInteractionAction; session: PluginInteractionSession; disabled: boolean;
}) {
  const colors = useCodexColors();
  const [values, setValues] = useState<PluginInteractionValues>({});
  const [error, setError] = useState("");
  const update = (field: PluginInteractionField, value: string | string[] | boolean) => { setError(""); setValues(current => ({ ...current, [field.id]: value })); };
  function submit(): void {
    try {
      const clean = validatePluginInteractionValues(action.fields ?? [], values);
      setError(""); void session.invoke(view, action.actionId, clean);
    } catch { setError("请填写必填项、选择有效选项，并勾选需要的确认项。"); }
  }
  return <View style={{ gap: metrics.space.sm, marginTop: metrics.space.md }}>
    {(action.fields ?? []).map(field => <View key={field.id} style={{ gap: metrics.space.sm }}>
      <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{field.label}{field.required ? " *" : ""}</Text>
      {field.type === "text" ? <TextInput accessibilityLabel={field.label} editable={!disabled} value={typeof values[field.id] === "string" ? values[field.id] as string : ""}
        onChangeText={value => update(field, value)} maxLength={field.maxLength ?? 1000} multiline
        style={{ color: colors.text, backgroundColor: colors.bgRow, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10, minHeight: 44 }} /> :
        field.type === "confirm" ? <Pressable accessibilityRole="checkbox" accessibilityLabel={field.label} accessibilityState={{ checked: values[field.id] === true, disabled }} disabled={disabled}
          onPress={() => update(field, values[field.id] !== true)} style={{ minHeight: 44, justifyContent: "center" }}>
          <Text style={text(metrics.font.body, { color: colors.text })}>{values[field.id] === true ? "☑" : "☐"} {field.label}</Text>
        </Pressable> : <View style={{ gap: 4 }}>{field.options.map(option => {
          const selected = field.type === "select" ? values[field.id] === option.value : Array.isArray(values[field.id]) && (values[field.id] as string[]).includes(option.value);
          return <Pressable key={option.value} disabled={disabled} accessibilityRole={field.type === "select" ? "radio" : "checkbox"}
            accessibilityLabel={option.label} accessibilityState={{ checked: selected, disabled }} onPress={() => {
              if (field.type === "select") update(field, option.value);
              else { const previous = Array.isArray(values[field.id]) ? values[field.id] as string[] : []; update(field, selected ? previous.filter(value => value !== option.value) : [...previous, option.value]); }
            }} style={{ minHeight: 44, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: selected ? colors.text : colors.border }}>
            <Text style={text(metrics.font.small, { color: colors.text })}>{selected ? "● " : "○ "}{option.label}</Text>
          </Pressable>;
        })}</View>}
    </View>)}
    {error ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>{error}</Text> : null}
    <ActionButton label={action.label} variant="primary" disabled={disabled} onPress={submit} />
  </View>;
}

/** The sheet is mounted only while open; closing retires all of its view leases. */
export function PluginInteractionsSheet({ readOwner, applyEffect, retireEffects, subscribeOwner, bottomInset, onClose }: {
  readOwner(): InteractionOwner | null;
  applyEffect(effect: PluginInteractionEffect, owner: InteractionOwner): void;
  retireEffects?(): void;
  subscribeOwner(listener: () => void): () => void;
  bottomInset: number;
  onClose(): void;
}) {
  const colors = useCodexColors();
  const [session] = useState(() => new PluginInteractionSession({ readOwner, applyEffect, onRetire: retireEffects }));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => {
    session.setForeground(AppState.currentState === "active");
    const unsubscribe = subscribeOwner(() => session.sync());
    const app = AppState.addEventListener("change", value => session.setForeground(value === "active"));
    void session.load();
    return () => { unsubscribe(); app.remove(); session.dispose(); };
  }, [session]);
  return <CodexSheet visible onClose={() => { session.dispose(); onClose(); }} title="插件交互" bottomInset={bottomInset}
    subtitle="卡片由当前电脑的插件提供。提交可能执行宿主操作；返回文字仅填入草稿，由你确认发送。">
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      <ActionButton label={state.loading ? "读取中…" : "刷新卡片"} disabled={state.loading || !!state.busyViewId} onPress={() => void session.load()} />
      {state.message ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.textSecondary })}>{state.message}</Text> : null}
      {state.views.map(view => <View key={view.viewId} style={{ padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 12 }}>
        <Text style={[text(metrics.font.body, { color: colors.text }), { fontWeight: "600" }]}>{view.title}</Text>
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{view.pluginId} · 卡片有效期 60 秒</Text>
        {view.text ? <Text selectable style={text(metrics.font.body, { color: colors.text, marginTop: 8 })}>{view.text}</Text> : null}
        {view.actions.map(action => <InteractionAction key={action.actionId} view={view} action={action} session={session}
          disabled={!!state.busyViewId || state.consumed.includes(view.viewId)} />)}
      </View>)}
    </View>
  </CodexSheet>;
}
