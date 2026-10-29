/**
 * Session command and skill picker opened from the composer "+" dock.
 *
 * Filtering is local. Selecting a skill only inserts the host's `/name`
 * gesture; selecting a command asks the bridge to execute a catalogued name.
 */
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from "react-native";

import type { CommandExecuteValue, HostCommandSummary, HostSkillSummary } from "@dsh-mobile/protocol";

import { describeError, makeRequestId, paletteMatches } from "../../store/logic.ts";
import { text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export interface SessionPalette {
  commands: HostCommandSummary[];
  skills: HostSkillSummary[];
  commandsUnavailable: boolean;
  skillsUnavailable: boolean;
  commandsError?: string;
  skillsError?: string;
  truncated: boolean;
}

export function CommandPicker({
  visible,
  onClose,
  bottomInset,
  load,
  execute,
  onInsertSkill,
  onExecuted,
  onFailed,
}: {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  load: () => Promise<SessionPalette | null>;
  execute: (input: { name: string; args?: string; requestId: string }) => Promise<CommandExecuteValue>;
  onInsertSkill: (name: string) => void;
  onExecuted: (message: string) => void;
  onFailed: (message: string) => void;
}) {
  const colors = useCodexColors();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"commands" | "skills">("commands");
  const [palette, setPalette] = useState<SessionPalette | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [pending, setPending] = useState<HostCommandSummary | null>(null);
  const [args, setArgs] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) {
      setQuery("");
      setCategory("commands");
      setPending(null);
      setArgs("");
      setBusy(false);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(undefined);
    setPalette(null);
    void load()
      .then((value) => {
        if (!active) return;
        if (value === null) setLoadError("电脑未连接");
        else setPalette(value);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(describeError(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [visible, load]);

  const commands = (palette?.commands ?? []).filter((item) => paletteMatches(item, query));
  const skills = (palette?.skills ?? []).filter((item) => paletteMatches(item, query));
  async function run(command: HostCommandSummary, commandArgs?: string) {
    if (busy || command.attachments === true) return;
    setBusy(true);
    try {
      const result = await execute({
        name: command.name,
        requestId: makeRequestId(),
        ...(commandArgs === undefined || commandArgs.length === 0 ? {} : { args: commandArgs }),
      });
      if (result.kind === "error") {
        onFailed(result.text ?? `/${command.name} 未成功，没有自动重试`);
        return;
      }
      onExecuted(result.text ?? `已执行 /${command.name}`);
      onClose();
    } catch (error) {
      onFailed(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title={pending === null ? "命令与技能" : `/${pending.name}`}
      subtitle={pending === null ? "选择分类，按名称或说明筛选" : pending.hint ?? "输入参数"}
      bottomInset={bottomInset}
      scroll={false}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md, maxHeight: 460 }}>
        {pending === null ? (
          <>
            <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: metrics.space.xs, padding: 4, borderRadius: metrics.radius.card, backgroundColor: colors.bgRow }}>
              <PaletteTab label="命令" count={palette?.commands.length} selected={category === "commands"} onPress={() => setCategory("commands")} />
              <PaletteTab label="技能" count={palette?.skills.length} selected={category === "skills"} onPress={() => setCategory("skills")} />
            </View>
            <View style={{ borderRadius: 10, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.borderStrong, paddingHorizontal: metrics.space.md, height: 44, justifyContent: "center" }}>
              <TextInput
                accessibilityLabel={category === "commands" ? "筛选命令" : "筛选技能"}
                value={query}
                onChangeText={setQuery}
                placeholder={category === "commands" ? "筛选命令" : "筛选技能"}
                placeholderTextColor={colors.textTertiary}
                autoCorrect={false}
                autoCapitalize="none"
                style={{ color: colors.text, fontSize: metrics.font.body }}
              />
            </View>
            <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>
              {category === "commands" ? "直接执行当前会话操作" : "插入输入框，发送后调用"}
            </Text>
          </>
        ) : (
          <View style={{ borderRadius: 10, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.borderStrong, paddingHorizontal: metrics.space.md, height: 44, justifyContent: "center" }}>
            <TextInput
              accessibilityLabel={`命令 /${pending.name} 的参数`}
              value={args}
              onChangeText={setArgs}
              placeholder={pending.hint ?? "参数"}
              placeholderTextColor={colors.textTertiary}
              editable={!busy}
              style={{ color: colors.text, fontSize: metrics.font.body }}
            />
          </View>
        )}
        {loading ? <ActivityIndicator color={colors.textSecondary} /> : null}
        {loadError === undefined ? null : (
          <Text style={text(metrics.font.small, { color: colors.danger })}>{loadError}</Text>
        )}
        {palette?.truncated === true ? (
          <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>目录过长，只显示前面一部分</Text>
        ) : null}
        <ScrollView key={category} keyboardShouldPersistTaps="handled" style={{ maxHeight: 360, flexShrink: 1 }} contentContainerStyle={{ gap: metrics.space.lg, paddingBottom: metrics.space.sm }}>
          {pending !== null ? (
            <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
              <PickerButton label={busy ? "正在执行" : "执行"} disabled={busy} onPress={() => void run(pending, args.trim())} />
              <PickerButton label="返回" disabled={busy} secondary onPress={() => { setPending(null); setArgs(""); }} />
            </View>
          ) : category === "commands" ? (
            <PaletteSection
              title="命令"
              empty={palette?.commandsUnavailable === true ? "这台电脑不支持命令" : palette?.commandsError ?? (commands.length === 0 && palette !== null ? "没有匹配的命令" : undefined)}
              error={palette?.commandsError !== undefined || palette?.commandsUnavailable === true}
            >
              {commands.map((command) => {
                const blocked = command.attachments === true;
                const note = blocked ? "暂不支持带附件" : command.hint;
                return (
                  <PaletteRow
                    key={`command:${command.name}`}
                    title={`/${command.name}`}
                    note={command.description}
                    extra={note}
                    disabled={busy || blocked}
                    onPress={() => {
                      if (command.hint === undefined) void run(command);
                      else { setPending(command); setArgs(""); }
                    }}
                  />
                );
              })}
            </PaletteSection>
          ) : (
            <PaletteSection
              title="技能"
              empty={palette?.skillsUnavailable === true ? "这台电脑不支持技能" : palette?.skillsError ?? (skills.length === 0 && palette !== null ? "没有匹配的技能" : undefined)}
              error={palette?.skillsError !== undefined || palette?.skillsUnavailable === true}
            >
              {skills.map((skill) => (
                <PaletteRow
                  key={`skill:${skill.name}`}
                  title={`/${skill.name}`}
                  note={skill.description}
                  extra={skill.commandConflict === true ? "与同名命令冲突" : skill.modelInvocable ? undefined : "仅手动调用"}
                  disabled={busy || skill.commandConflict === true}
                  onPress={() => onInsertSkill(skill.name)}
                />
              ))}
            </PaletteSection>
          )}
        </ScrollView>
      </View>
    </CodexSheet>
  );
}

function PaletteTab({ label, count, selected, onPress }: { label: string; count?: number; selected: boolean; onPress: () => void }) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 44,
        borderRadius: metrics.radius.card - 4,
        backgroundColor: selected ? colors.bgSheet : "transparent",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: metrics.space.sm,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <Text style={text(metrics.font.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "500" })}>{label}</Text>
      {count === undefined ? null : <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>{count}</Text>}
    </Pressable>
  );
}

function PaletteSection({
  title,
  empty,
  error = false,
  children,
}: {
  title: string;
  empty?: string;
  error?: boolean;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <View style={{ gap: metrics.space.xs }}>
      <Text accessibilityRole="header" style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600" })}>{title}</Text>
      {empty === undefined ? null : <Text style={text(metrics.font.small, { color: error ? colors.danger : colors.textSecondary })}>{empty}</Text>}
      {children}
    </View>
  );
}

function PaletteRow({
  title,
  note,
  extra,
  disabled,
  onPress,
}: {
  title: string;
  note: string;
  extra?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={extra === undefined ? title : `${title}，${extra}`}
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingVertical: metrics.space.sm,
        opacity: disabled === true ? 0.45 : pressed ? 0.65 : 1,
      })}
    >
      <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{title}</Text>
      {note.length === 0 ? null : <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{note}</Text>}
      {extra === undefined ? null : <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>{extra}</Text>}
    </Pressable>
  );
}

function PickerButton({ label, onPress, disabled, secondary = false }: { label: string; onPress: () => void; disabled?: boolean; secondary?: boolean }) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        minHeight: 44,
        borderRadius: metrics.radius.card,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: secondary ? colors.bgRow : colors.text,
        opacity: disabled === true ? 0.5 : pressed ? 0.75 : 1,
      })}
    >
      <Text style={text(metrics.font.body, { color: secondary ? colors.text : colors.invert, weight: "600" })}>{label}</Text>
    </Pressable>
  );
}
