import { useEffect, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { BotContextV1, BotManagedSkillSummary } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ActionButton, Badge, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";

const reasons: Record<NonNullable<BotManagedSkillSummary["unavailableReason"]>, string> = {
  disabled: "此 Bot 已关闭", dependency: "依赖技能不可用", connector: "所需应用未连接或未授权",
  resource: "缺少所需资源", model: "不允许模型调用", space: "当前空间不可用",
  conflict: "同名技能冲突", unavailable: "暂不可用",
};

export function BotManagedSkills({ store, context, refreshTick }: {
  store: BotStore;
  context: BotContextV1;
  refreshTick?: number;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = useSyncExternalStore(store.subscribe, store.getSnapshot).active;
  const current = active?.context === context && store.isCurrentManagedSkillConnection(context);
  useEffect(() => {
    if (current) void store.refreshManagedSkills(context);
  }, [store, context, current, refreshTick]);
  if (!current) return null;
  const state = active.managedSkills;
  const busy = !state || state.busy;
  return (
    <View style={{ gap: metrics.space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>受管技能 · {active.displayName}</Text>
        <ActionButton label={busy ? "同步中…" : "刷新"} size="sm" disabled={busy} onPress={() => void store.refreshManagedSkills(context)} />
      </View>
      {state?.message ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{state.message}</Text> : null}
      {!busy && !state.message && !state.items.length ? <Hint>当前空间没有可配置的受管技能。</Hint> : null}
      {state?.items.map(skill => (
        <Card key={skill.skillId} style={{ gap: metrics.space.xs }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{skill.name} · v{skill.version}</Text>
            <Badge label={skill.available ? "可用" : "不可用"} tone={skill.available ? "online" : "idle"} />
            <CodexSwitch accessibilityLabel={`为 ${active.displayName} 启用受管技能 ${skill.name} ${skill.slug}`}
              value={skill.enabled} disabled={busy} onValueChange={enabled => void store.refreshManagedSkills(context, { skill, enabled })} />
          </View>
          <Hint>{skill.slug} · {skill.skillId}</Hint>
          {skill.description ? <Hint>{skill.description}</Hint> : null}
          {!skill.available ? <Hint>{reasons[skill.unavailableReason ?? (skill.enabled ? "unavailable" : "disabled")]}</Hint> : null}
          {skill.requiredConnectors.length ? <Hint>需连接应用 · {skill.requiredConnectors.join("、")}</Hint> : null}
          {skill.resources.length ? <Hint>需资源 · {skill.resources.join("、")}</Hint> : null}
          {skill.requiresSkills.length ? <Hint>依赖技能 · {skill.requiresSkills.map(id => state.items.find(s => s.skillId === id)?.name ?? id).join("、")}</Hint> : null}
        </Card>
      ))}
    </View>
  );
}
