import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotToolActivity } from "../../store/bot-store.ts";
import {
  humanizeBotTool,
  shouldCollapseBotToolGroup,
  summarizeBotToolGroup,
  type BotToolPresentationKind,
} from "./bot-ui-helpers.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import {
  AlertCircleIcon,
  ClockIcon,
  FileIcon,
  GearIcon,
  GlobeIcon,
  LaptopIcon,
  SearchIcon,
  TerminalPromptIcon,
} from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

function BotToolGlyph({ kind, color }: { kind: BotToolPresentationKind; color: string }) {
  switch (kind) {
    case "web":
      return <GlobeIcon size={13} color={color} />;
    case "search":
      return <SearchIcon size={13} color={color} />;
    case "schedule":
      return <ClockIcon size={13} color={color} />;
    case "download":
      return <FileIcon size={13} color={color} />;
    case "computer":
      return <LaptopIcon size={13} color={color} />;
    case "terminal":
      return <TerminalPromptIcon size={13} color={color} />;
    default:
      return <GearIcon size={13} color={color} />;
  }
}

function BotToolStepRow({ tool }: { tool: BotToolActivity }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const view = humanizeBotTool(tool);
  const isDone = tool.phase === "completed";
  const isErr = tool.phase === "failed";
  const tileTone = view.blocked ? "amber" : isErr ? "red" : isDone ? "green" : "blue";
  const iconColor = view.blocked
    ? colors.warn
    : isErr
      ? colors.danger
      : isDone
        ? colors.online
        : colors.text;

  return (
    <View
      style={[
        styles.stepRow,
        {
          backgroundColor: colors.bgRow,
          borderColor: view.blocked ? colors.warn : isErr ? colors.danger : colors.hairline,
        },
      ]}
    >
      <CardIconTile size={26} tone={tileTone}>
        {view.blocked ? (
          <AlertCircleIcon size={13} color={colors.warn} />
        ) : (
          <BotToolGlyph kind={view.kind} color={iconColor} />
        )}
      </CardIconTile>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
          {view.label}
        </Text>
        {view.detail ? (
          <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.micro, { color: colors.textSecondary })}>
            {view.detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export interface BotToolCallGroupProps {
  readonly turnId: string;
  readonly tools: readonly BotToolActivity[];
}

/**
 * Collapsible tool execution list for remote Bot turns, aligned with DSH `ToolCallGroup`:
 *  - 1 tool step: compact single-row card (no extra group chrome)
 *  - >= 2 tool steps: collapsed by default into a 1-row summary bar (`展开/收起`) showing
 *    step count, completed/incomplete progress, and current active step brief; expands to
 *    reveal every step and its sanitized `detail`. Resets to collapsed on new `turnId`.
 */
export function BotToolCallGroup({ turnId, tools }: BotToolCallGroupProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [turnId]);

  if (tools.length === 0) return null;
  if (!shouldCollapseBotToolGroup(tools)) {
    return <BotToolStepRow tool={tools[0]!} />;
  }

  const summary = summarizeBotToolGroup(tools);
  const hasError = summary.failed > 0;
  const isActive = summary.running > 0 || summary.awaiting > 0;
  const tone = hasError ? colors.danger : isActive ? colors.online : colors.textSecondary;
  const tileTone = hasError ? "red" : isActive ? "green" : "neutral";

  return (
    <View
      style={[
        styles.groupCard,
        {
          borderColor: hasError ? colors.danger : colors.border,
          backgroundColor: colors.bgElevated,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${summary.headline}，${expanded ? "收起" : "展开"}`}
        onPress={() => setExpanded(prev => !prev)}
        style={({ pressed }) => [styles.groupHeader, { opacity: pressed ? 0.75 : 1 }]}
      >
        <CardIconTile size={26} tone={tileTone}>
          <GearIcon size={13} color={tone} />
        </CardIconTile>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={text(fonts.small, {
              color: hasError ? colors.danger : colors.text,
              weight: "500",
            })}
          >
            {summary.headline}
          </Text>
          {summary.activeBrief ? (
            <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.micro, { color: colors.textSecondary })}>
              {summary.activeBrief}
            </Text>
          ) : null}
        </View>
        <View style={styles.toggleWrap}>
          <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{expanded ? "收起" : "展开"}</Text>
          <RotatingChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0} size={11} color={colors.textTertiary} />
        </View>
      </Pressable>

      {expanded ? (
        <View style={[styles.groupBody, { borderTopColor: colors.border }]}>
          {tools.map(tool => (
            <BotToolStepRow key={tool.toolCallId} tool={tool} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  groupCard: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  groupHeader: {
    minHeight: 48,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  toggleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  groupBody: {
    borderTopWidth: 1,
    padding: metrics.space.sm,
    gap: metrics.space.xs,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.sm,
    paddingVertical: metrics.space.xs,
    borderRadius: 10,
    borderWidth: 1,
  },
});
