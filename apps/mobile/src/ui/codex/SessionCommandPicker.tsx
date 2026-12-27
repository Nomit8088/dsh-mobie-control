import { useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import type { HostCommandSummary, HostSkillSummary } from "@dsh-mobile/protocol";

import { ChevronRightIcon, SearchIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type SessionCommandTab = "commands" | "skills";

export interface SessionCommandPickerProps {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  commands?: readonly HostCommandSummary[];
  skills?: readonly HostSkillSummary[];
  commandsLoading?: boolean;
  skillsLoading?: boolean;
  commandsError?: string;
  skillsError?: string;
  commandsUnavailableReason?: string;
  skillsUnavailableReason?: string;
  commandExecutionUnavailableReason?: string;
  /** A reason that blocks just this command, for example an unconfirmed earlier execution. */
  commandUnavailableReason?: (command: HostCommandSummary) => string | undefined;
  skillInsertionUnavailableReason?: string;
  executing?: boolean;
  executionError?: { name: string; message: string };
  initialQuery?: string;
  initialTab?: SessionCommandTab;
  initialCommand?: string | undefined;
  onRetryCommands?: () => void;
  onRetrySkills?: () => void;
  /** Action shown when a new draft needs a real session before loading this tab. */
  prepareCatalog?: { label: string; onPress: () => void; commands: boolean; skills: boolean };
  notice?: string;
  onExecute: (command: HostCommandSummary, args?: string) => void;
  onInsertSkill: (skill: HostSkillSummary) => void;
}

const COMMAND_ARGUMENT_LIMIT = 2_000;
const COMMAND_ARGUMENT_CONTROLS = /[\u0000-\u001f\u007f]/;
const tabs = [
  { id: "commands", label: "命令" },
  { id: "skills", label: "技能" },
] as const;

export function SessionCommandPicker(props: SessionCommandPickerProps) {
  return props.visible ? <CommandSheet {...props} /> : null;
}

function CommandSheet({ visible, bottomInset, onClose, commands, skills, commandsLoading, skillsLoading, commandsError, skillsError,
  commandsUnavailableReason, skillsUnavailableReason, commandExecutionUnavailableReason, commandUnavailableReason,
  skillInsertionUnavailableReason, executing = false, executionError, initialQuery = "", initialTab = "commands", onRetryCommands, onRetrySkills,
  onExecute, onInsertSkill, prepareCatalog, notice, initialCommand }: SessionCommandPickerProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [tab, setTab] = useState<SessionCommandTab>(initialTab);
  const [query, setQuery] = useState(initialQuery);
  const [selectedName, setSelectedName] = useState(initialCommand);
  const selected = commands?.find((command) => command.name === selectedName);
  const search = query.trim().replace(/^\//, "").toLowerCase();
  const matches = (item: { name: string; description: string }) => `${item.name} ${item.description}`.toLowerCase().includes(search);
  const commandResults = commands?.filter(matches);
  const skillResults = skills?.filter(matches);
  const showingCommands = tab === "commands";
  const listLabel = showingCommands ? "命令" : "技能";
  const results = showingCommands ? commandResults : skillResults;
  const loading = showingCommands ? commandsLoading : skillsLoading;
  const error = showingCommands ? commandsError : skillsError;
  const unavailable = showingCommands ? commandsUnavailableReason : skillsUnavailableReason;
  const actionUnavailable = showingCommands ? commandExecutionUnavailableReason : skillInsertionUnavailableReason;
  const retry = showingCommands ? onRetryCommands : onRetrySkills;
  const muted = text(fonts.small, { color: colors.textSecondary });
  const commandReason = (command: HostCommandSummary) => commandUnavailableReason?.(command) ??
    (command.attachments ? "此命令要求附件，目前无法执行" : undefined);
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };

  return <CodexSheet visible={visible} onClose={close} title={selected ? `/${selected.name}` : "命令与技能"}
    bottomInset={bottomInset} avoidKeyboard scroll={selected !== undefined}>
    {selected ? <CommandDetails command={selected} executing={executing} error={selected.name === executionError?.name ? executionError.message : undefined} onExecute={onExecute}
      unavailable={commandsUnavailableReason ?? commandExecutionUnavailableReason ?? commandReason(selected)}
      onBack={() => { Keyboard.dismiss(); setSelectedName(undefined); }} /> :
      <View style={{ flexShrink: 1, paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
        <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: metrics.space.xs, padding: metrics.space.xs,
          borderRadius: metrics.radius.card, backgroundColor: colors.bgRow }}>
          {tabs.map(({ id, label }) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: id === tab }}
            onPress={() => setTab(id)} style={({ pressed }) => ({ flex: 1, minHeight: 44, justifyContent: "center", padding: metrics.space.sm,
              borderRadius: metrics.radius.card - 4, backgroundColor: id === tab || pressed ? colors.bgSheet : "transparent" })}>
            <Text style={text(fonts.body, { color: id === tab ? colors.text : colors.textSecondary, textAlign: "center",
              weight: id === tab ? "600" : "400" })}>{label}</Text>
          </Pressable>)}
        </View>
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.md,
          borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, backgroundColor: colors.bgRow }}>
          <SearchIcon size={16} color={colors.textSecondary} />
          <TextInput accessibilityLabel={`搜索${listLabel}`} placeholder={`搜索${listLabel}`} placeholderTextColor={colors.textTertiary}
            autoCapitalize="none" autoCorrect={false} value={query} onChangeText={setQuery}
            style={text(fonts.body, { color: colors.text, minHeight: 44, flex: 1 })} />
        </View>
        <ScrollView key={tab} keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }}
          contentContainerStyle={{ gap: metrics.space.xs, paddingBottom: metrics.space.xs }}>
          {loading && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <BusyIndicator size="small" color={colors.textSecondary} />
            <Text accessibilityLiveRegion="polite" style={muted}>{`正在加载${listLabel}…`}</Text>
          </View>}
          {unavailable && <Text accessibilityLiveRegion="polite" style={muted}>{unavailable}</Text>}
          {unavailable && !executing && prepareCatalog?.[tab] && <ActionButton label={prepareCatalog.label} onPress={prepareCatalog.onPress} />}
          {notice && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
          {!unavailable && actionUnavailable && <Text accessibilityLiveRegion="polite" style={muted}>{actionUnavailable}</Text>}
          {error && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>}
          {!loading && !error && !unavailable && results?.length === 0 &&
            <Text style={muted}>{search ? `没有匹配的${listLabel}` : `此会话没有可用${listLabel}`}</Text>}
          {!loading && !unavailable && (error || results === undefined) && retry &&
            <ActionButton label={error ? `重试加载${listLabel}` : `加载${listLabel}`} onPress={retry} />}
          {showingCommands ? commandResults?.map((command) =>
            <CatalogRow key={command.name} name={`/${command.name}`} description={command.description}
              reason={commandReason(command)} opensDetails
              disabled={executing || unavailable !== undefined}
              onPress={() => { Keyboard.dismiss(); setSelectedName(command.name); }} />) : skillResults?.map((skill) =>
            <CatalogRow key={skill.name} name={skill.name} description={skill.description}
              reason={skill.commandConflict ? "有同名命令，无法调用此技能" : undefined}
              disabled={unavailable !== undefined || actionUnavailable !== undefined || skill.commandConflict === true}
              onPress={() => { Keyboard.dismiss(); onInsertSkill(skill); }} />)}
        </ScrollView>
      </View>}
  </CodexSheet>;
}

function CatalogRow({ name, description, reason, opensDetails, disabled, onPress }: {
  name: string;
  description: string;
  reason?: string;
  opensDetails?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    accessibilityLabel={[name, description, reason].filter(Boolean).join("，")} accessibilityHint={opensDetails ? "查看命令详情" : "将技能加入草稿"}
    style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.md,
      paddingVertical: metrics.space.sm, paddingHorizontal: metrics.space.sm, borderBottomWidth: 1, borderBottomColor: colors.hairline,
      backgroundColor: pressed ? colors.bgRow : "transparent" })}>
    <View style={{ flex: 1, minWidth: 0, gap: metrics.space.xs }}>
      <Text style={text(fonts.body, { color: disabled ? colors.textSecondary : colors.text, weight: "600" })}>{name}</Text>
      {description.length > 0 && <Text style={text(fonts.small, { color: colors.textSecondary })}>{description}</Text>}
      {reason && <Text style={text(fonts.small, { color: colors.warn })}>{reason}</Text>}
    </View>
    {opensDetails && <ChevronRightIcon color={colors.textSecondary} />}
  </Pressable>;
}

function CommandDetails({ command, executing, error, unavailable, onBack, onExecute }: {
  command: HostCommandSummary;
  executing: boolean;
  error?: string;
  unavailable?: string;
  onBack: () => void;
  onExecute: (command: HostCommandSummary, args?: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [args, setArgs] = useState("");
  const [attempted, setAttempted] = useState(false);
  const inputError = command.hint !== undefined && COMMAND_ARGUMENT_CONTROLS.test(args) ? "参数需写在同一行，且不能包含制表符等控制字符" : undefined;
  const muted = text(fonts.body, { color: colors.textSecondary });
  const canExecute = unavailable === undefined && inputError === undefined && !executing;

  return <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
    {command.description.length > 0 && <Text style={muted}>{command.description}</Text>}
    {command.hint !== undefined && <View style={{ gap: metrics.space.xs }}>
      <Text style={muted}>参数</Text>
      <TextInput accessibilityLabel={`${command.name} 的参数`} placeholder={command.hint} placeholderTextColor={colors.textTertiary}
        autoCapitalize="none" autoCorrect={false} value={args} maxLength={COMMAND_ARGUMENT_LIMIT} editable={!executing && unavailable === undefined}
        onChangeText={(value) => { setArgs(value); setAttempted(false); }}
        style={text(fonts.body, { color: colors.text, minHeight: 44, borderWidth: 1, borderColor: colors.border,
          borderRadius: metrics.radius.card, backgroundColor: colors.bgRow, paddingHorizontal: metrics.space.md })} />
    </View>}
    {unavailable && <Text accessibilityLiveRegion="polite" style={muted}>{unavailable}</Text>}
    {(inputError || (attempted && error && error !== unavailable)) &&
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{inputError || error}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
      <ActionButton label="返回目录" onPress={onBack} disabled={executing} />
      <ActionButton label={executing ? "正在执行…" : "执行命令"} variant="primary" disabled={!canExecute} onPress={() => {
        if (!canExecute) return;
        Keyboard.dismiss();
        setAttempted(true);
        onExecute(command, command.hint === undefined ? undefined : args.trim() || undefined);
      }} />
    </View>
  </View>;
}
