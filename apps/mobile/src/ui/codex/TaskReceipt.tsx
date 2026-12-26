/**
 * CET-055 V2 delegation receipt card matching Cetus-Chat-V2.html Scenario 06 & 07:
 *  - Active / running tasks render as a calm, compact card (tile + title/host + spec line + session/progress + collapsible live step row)
 *  - Collapsed by default (never dumps raw debug lines like 请求配置/已写回读/证据不足 on a running card)
 *  - Completed verified tasks collapse into a sleek green-check receipt bar with quick action pills (查看文件 / 打开工作台)
 *  - Never fakes completion from acceptance alone or replaces real DSH evidence with prose
 *  - Preserves manual expansion, paginated call evidence, real deliverable file links, workbench jump, and failure recovery
 */
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { DispatchActualCall, DispatchModelChoice, DispatchWireTask } from "@dsh-mobile/protocol";
import type { PrivateDispatchController } from "../../store/private-dispatch.ts";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileIcon,
  LaptopIcon,
  RefreshIcon,
  SparkIcon,
  ThinkIcon,
} from "./icons.tsx";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const EFFORT_ZH: Readonly<Record<string, string>> = {
  off: "关闭",
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
};

function effortZh(raw: string): string {
  return EFFORT_ZH[raw.toLowerCase()] ?? raw;
}

function shortEffortLabel(choice: DispatchModelChoice): string {
  if (choice.effortMode === "explicit") return `思考 · ${effortZh(choice.reasoningEffort)}`;
  if (choice.effortMode === "default") return `思考 · 默认(${effortZh(choice.effectiveDefault)})`;
  return "不支持思考强度";
}

function choiceText(choice: DispatchModelChoice | undefined): string {
  if (!choice) return "未记录";
  if (choice.effortMode === "unsupported") return `${choice.provider}/${choice.model} · 不支持调整`;
  if (choice.effortMode === "default") return `${choice.provider}/${choice.model} · 默认(${effortZh(choice.effectiveDefault)})`;
  return `${choice.provider}/${choice.model} · 思考 ${effortZh(choice.reasoningEffort)}`;
}

function conciseTaskTitle(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!cleaned) return "电脑任务";
  // Strip verbose boilerplate prefix like "请在 Mac mini 的 dsh-mobie-control 工作区" when host/workspace is already shown right below.
  const stripped = cleaned.replace(/^请在\s+.{1,40}?\s*的\s+\S{1,64}\s*工作区(?:内|中)?/u, "").trim();
  const candidate = stripped.length >= 6 ? stripped : cleaned;
  const firstSentence = candidate.split(/[。！？\n]/u)[0]?.trim() ?? candidate;
  return firstSentence.length > 26 ? `${firstSentence.slice(0, 26)}…` : firstSentence;
}

type CardVisualState = {
  readonly tone: "ok" | "accent" | "warn" | "danger" | "muted";
  readonly running: boolean;
  readonly liveLabel: string;
  readonly progressPct: number | null;
};

function describeCardState(task: DispatchWireTask, stepCount: number): CardVisualState {
  if (task.delivery === "prepared") {
    return { tone: "warn", running: false, liveLabel: "等待用户确认", progressPct: 8 };
  }
  if (task.delivery === "creating" || task.delivery === "configuring" || task.delivery === "sending") {
    return { tone: "accent", running: true, liveLabel: "正在提交到电脑…", progressPct: 18 };
  }
  if (task.result === "failed") {
    return { tone: "danger", running: false, liveLabel: "执行失败，展开查看详情", progressPct: 100 };
  }
  if (task.result === "cancelled") {
    return { tone: "muted", running: false, liveLabel: "已取消，未执行", progressPct: null };
  }
  if (task.result === "needs_user" || task.result === "paused") {
    return { tone: "warn", running: false, liveLabel: "等待电脑端确认操作…", progressPct: 55 };
  }
  if (task.freshness === "offline") {
    return { tone: "warn", running: false, liveLabel: "断线 · 状态待核实", progressPct: 45 };
  }
  if (task.result === "succeeded") {
    return { tone: "ok", running: false, liveLabel: "电脑任务已完成", progressPct: 100 };
  }
  if (task.result === "turn_end" || task.result === "interrupted" || task.result === "unknown" || task.delivery === "unknown") {
    return {
      tone: "warn",
      running: false,
      liveLabel: task.result === "turn_end" ? "本轮已结束 · 点击核实结果" : "状态待核实 · 点击刷新",
      progressPct: 85,
    };
  }
  if (task.delivery === "accepted" && task.result === "running") {
    const leaves = task.progress?.leaves;
    const leafPct = leaves && leaves.total > 0
      ? Math.max(15, Math.min(95, Math.round((leaves.done / leaves.total) * 100)))
      : null;
    const stepPct = stepCount > 0 ? Math.min(88, 28 + stepCount * 10) : 34;
    const stageText = task.progress?.stage
      ? `${task.progress.stage}…`
      : leaves && leaves.total > 0
        ? `正在执行（${leaves.done}/${leaves.total}）…`
        : stepCount > 0
          ? `正在电脑端执行（第 ${stepCount} 步）…`
          : "正在电脑端执行…";
    return { tone: "accent", running: true, liveLabel: stageText, progressPct: leafPct ?? stepPct };
  }
  if (task.delivery === "accepted" || task.delivery === "created" || task.delivery === "configured") {
    return { tone: "accent", running: true, liveLabel: "电脑已受理，准备执行…", progressPct: 24 };
  }
  if (task.delivery === "queued") {
    return { tone: "muted", running: false, liveLabel: "已入队，等待电脑受理", progressPct: 14 };
  }
  if (task.result === "not_sent") {
    return { tone: "muted", running: false, liveLabel: "尚未发送，点击展开重核", progressPct: null };
  }
  return { tone: "muted", running: false, liveLabel: "等待处理…", progressPct: 12 };
}

export function TaskReceipt({
  task,
  expanded,
  controller,
  extraCalls,
  callsCursor,
  callsDone,
  callsBusy,
  callsError,
  inspecting = false,
  openingWorkbench = false,
  onRecheck,
  onRemoveWaiting,
}: {
  task: DispatchWireTask;
  expanded: boolean;
  controller: PrivateDispatchController;
  extraCalls?: readonly DispatchActualCall[];
  callsCursor?: string;
  callsDone?: boolean;
  callsBusy?: boolean;
  callsError?: string;
  inspecting?: boolean;
  openingWorkbench?: boolean;
  onRecheck?: () => void;
  onRemoveWaiting?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [showRawCalls, setShowRawCalls] = useState(false);

  const softBg = colors.v2Soft ?? colors.bgRow;
  const tintBg = colors.v2Tint ?? colors.accentSoft;
  const lineColor = colors.border;
  const greenInk = colors.v2Green ?? colors.online;
  const mintBg = colors.v2Mint ?? colors.onlineSoft;
  const amberInk = colors.v2Amber ?? colors.warn;
  const sandBg = colors.v2Sand ?? colors.bgRow;
  const accentInk = colors.replyActionInk ?? colors.accent;
  const actionBg = colors.v2Action ?? colors.accent;

  const allCalls: DispatchActualCall[] = [];
  {
    const seen = new Set<string>();
    for (const c of [...(task.actual ?? []), ...(extraCalls ?? [])]) {
      const k = `${c.step}:${c.attempt}:${c.headerSeq}:${c.eventSeq}`;
      if (!seen.has(k)) {
        seen.add(k);
        allCalls.push(c);
      }
    }
  }

  const visual = describeCardState(task, allCalls.length);
  const titleText = conciseTaskTitle(task.title);
  const sessionModeText = task.target.mode === "continue"
    ? `续发${task.sessionName ? ` · ${task.sessionName}` : ""}`
    : "新建会话";

  const tileBg = visual.tone === "ok"
    ? mintBg
    : visual.tone === "warn" || visual.tone === "danger"
      ? sandBg
      : tintBg;
  const tileInk = visual.tone === "ok"
    ? greenInk
    : visual.tone === "danger"
      ? colors.danger
      : visual.tone === "warn"
        ? amberInk
        : accentInk;

  const canRecheck = (task.delivery === "queued" && task.result === "paused")
    || task.result === "failed"
    || task.result === "not_sent";
  const canRemove = task.delivery === "queued" && (task.result === "pending" || task.result === "paused");
  const isAcceptedOrBeyond = task.delivery === "accepted" || task.result === "running"
    || task.result === "succeeded" || task.result === "failed" || task.result === "turn_end";

  // Scenario 07: Completed & verified compact green-check receipt bar + quick action pills
  if (!expanded && task.result === "succeeded") {
    const stepSuffix = allCalls.length > 0 ? ` · ${allCalls.length} 个步骤` : " · 已完成";
    return (
      <View style={{ gap: 6, marginTop: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          accessibilityLabel={`查看任务记录，${titleText}，${task.hostName}，已完成`}
          onPress={() => controller.toggleTaskExpanded(task.attemptId)}
          style={({ pressed }) => ({
            backgroundColor: softBg,
            borderRadius: 14,
            paddingHorizontal: 12,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <CheckIcon size={18} color={greenInk} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {titleText}
            </Text>
            <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
              {task.hostName} · {task.workspaceName}{stepSuffix}
            </Text>
          </View>
          <ChevronRightIcon size={13} color={colors.textSecondary} />
        </Pressable>

        {(task.files.length > 0 || (task.canOpenWorkbench && task.workbenchRef)) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {task.files.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={task.files.length === 1 ? `查看文件 ${task.files[0]!.name}` : "查看交付文件"}
                onPress={() => {
                  if (task.files.length === 1) {
                    void controller.resolveFile(task.dispatchId, task.attemptId, task.files[0]!.ref);
                  } else {
                    controller.toggleTaskExpanded(task.attemptId);
                  }
                }}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: tintBg,
                  borderRadius: 30,
                  paddingHorizontal: 12,
                  minHeight: 34,
                  opacity: pressed ? 0.78 : 1,
                })}
              >
                <FileIcon size={15} color={accentInk} />
                <Text style={text(fonts.tiny, { color: accentInk, weight: "600" })}>
                  {task.files.length === 1 ? "查看文件" : `查看文件 (${task.files.length})`}
                </Text>
              </Pressable>
            ) : null}
            {task.canOpenWorkbench && task.workbenchRef ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开工作台"
                disabled={openingWorkbench}
                onPress={() => void controller.resolveWorkbench(task.attemptId, task.workbenchRef!)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: tintBg,
                  borderRadius: 30,
                  paddingHorizontal: 12,
                  minHeight: 34,
                  opacity: pressed || openingWorkbench ? 0.65 : 1,
                })}
              >
                <LaptopIcon size={15} color={accentInk} />
                <Text style={text(fonts.tiny, { color: accentInk, weight: "600" })}>
                  {openingWorkbench ? "正在打开…" : "打开工作台"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  // Scenario 06: Active / Expanded V2 Panel matching Cetus-Chat-V2.html `.panel`
  return (
    <View
      style={{
        backgroundColor: colors.bg,
        borderWidth: 1,
        borderColor: lineColor,
        borderRadius: 19,
        padding: 14,
        marginTop: 8,
        shadowColor: "#24255c",
        shadowOpacity: 0.07,
        shadowRadius: 11,
        shadowOffset: { width: 0, height: 3 },
        elevation: 2,
      }}
    >
      {/* Header row: icon tile + concise title + Host · Workspace */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => controller.toggleTaskExpanded(task.attemptId)}
        style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 12,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: tileBg,
          }}
        >
          {visual.tone === "ok"
            ? <CheckIcon size={18} color={tileInk} />
            : visual.tone === "warn" || visual.tone === "danger"
              ? <AlertCircleIcon size={18} color={tileInk} />
              : <LaptopIcon size={18} color={tileInk} />}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>
            {titleText}
          </Text>
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
            {task.hostName} · {task.workspaceName}
          </Text>
        </View>
      </Pressable>

      {/* Compact single-line spec row matching `.spec` */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <SparkIcon size={14} color={colors.textSecondary} />
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
            {task.requested.model}
          </Text>
        </View>
        <View style={{ width: 1, height: 13, backgroundColor: lineColor, marginHorizontal: 4 }} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <ThinkIcon size={14} color={colors.textSecondary} />
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
            {shortEffortLabel(task.requested)}
          </Text>
        </View>
      </View>

      {/* Session mode line */}
      <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
        {sessionModeText}
      </Text>

      {/* Slim rounded progress bar matching `.progress` */}
      {visual.progressPct !== null ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: visual.progressPct }}
          style={{
            height: 5,
            borderRadius: 6,
            backgroundColor: softBg,
            marginTop: 10,
            marginBottom: 4,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: "100%",
              width: `${visual.progressPct}%`,
              borderRadius: 6,
              backgroundColor: visual.tone === "ok"
                ? greenInk
                : visual.tone === "danger"
                  ? colors.danger
                  : visual.tone === "warn"
                    ? amberInk
                    : actionBg,
            }}
          />
        </View>
      ) : null}

      {/* Bottom collapsible live status row matching `.panel .log` */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={expanded ? "收起步骤" : "展开步骤"}
        onPress={() => controller.toggleTaskExpanded(task.attemptId)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          minHeight: 38,
          marginTop: 2,
          opacity: pressed ? 0.72 : 1,
        })}
      >
        {visual.running ? (
          <ActivityIndicator size="small" color={accentInk} style={{ transform: [{ scale: 0.75 }] }} />
        ) : visual.tone === "ok" ? (
          <CheckIcon size={16} color={greenInk} />
        ) : visual.tone === "warn" || visual.tone === "danger" ? (
          <AlertCircleIcon size={16} color={tileInk} />
        ) : (
          <ClockIcon size={15} color={colors.textSecondary} />
        )}
        <Text
          numberOfLines={1}
          style={text(fonts.tiny, {
            color: visual.tone === "danger" ? colors.danger : visual.tone === "warn" ? amberInk : colors.textSecondary,
            weight: "500",
            flex: 1,
          })}
        >
          {visual.liveLabel}
        </Text>
        <View style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}>
          <ChevronDownIcon size={13} color={colors.textSecondary} />
        </View>
      </Pressable>

      {/* Expanded steps & actions drawer matching `.steps` */}
      {expanded ? (
        <View style={{ gap: 10, paddingTop: 6 }}>
          <View
            style={{
              marginLeft: 8,
              borderLeftWidth: 2,
              borderLeftColor: lineColor,
              paddingLeft: 12,
              gap: 7,
            }}
          >
            {/* Step 1: Host acceptance */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              {isAcceptedOrBeyond
                ? <CheckIcon size={14} color={greenInk} />
                : <ClockIcon size={14} color={colors.textSecondary} />}
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {isAcceptedOrBeyond ? `电脑已受理（${task.hostName}）` : "等待电脑受理"}
              </Text>
            </View>

            {/* Step 2: Execution & model verification */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              {task.verification === "matched" ? (
                <CheckIcon size={14} color={greenInk} />
              ) : task.verification === "mismatch" ? (
                <AlertCircleIcon size={14} color={colors.danger} />
              ) : visual.running ? (
                <ClockIcon size={14} color={accentInk} />
              ) : (
                <AlertCircleIcon size={14} color={amberInk} />
              )}
              <Text
                style={text(fonts.tiny, {
                  color: task.verification === "mismatch"
                    ? colors.danger
                    : visual.running
                      ? accentInk
                      : colors.textSecondary,
                  weight: visual.running ? "600" : "400",
                  flex: 1,
                })}
              >
                {task.verification === "matched"
                  ? `已核实执行配置 · ${task.requested.model}（${allCalls.length} 步）`
                  : task.verification === "mismatch"
                    ? `实际配置与请求不一致（已写：${choiceText(task.applied)}）`
                    : visual.running
                      ? `正在电脑端执行${allCalls.length > 0 ? ` · 已记录 ${allCalls.length} 步` : ""}`
                      : "尚未采集到完整调用头证据，可点击刷新状态"}
              </Text>
            </View>

            {/* Step 3: Completion / outcome */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              {task.result === "succeeded" ? (
                <CheckIcon size={14} color={greenInk} />
              ) : task.result === "failed" ? (
                <AlertCircleIcon size={14} color={colors.danger} />
              ) : (
                <ClockIcon size={14} color={colors.textTertiary} />
              )}
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {task.result === "succeeded"
                  ? "本轮执行已完成"
                  : task.result === "failed"
                    ? "执行失败，可在工作台查看会话详情"
                    : task.result === "turn_end"
                      ? "本轮已结束，待核实调用证据"
                      : "等待执行完成"}
              </Text>
            </View>
          </View>

          {/* Optional expandable call evidence details (kept quiet by default) */}
          {allCalls.length > 0 ? (
            <View style={{ gap: 4 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowRawCalls(prev => !prev)}
                style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 2 }}
              >
                <Text style={text(fonts.tiny, { color: accentInk, weight: "500" })}>
                  {showRawCalls ? `收起调用记录（${allCalls.length}）` : `查看已核实调用记录（${allCalls.length}）`}
                </Text>
              </Pressable>
              {showRawCalls ? (
                <View style={{ backgroundColor: softBg, borderRadius: 10, padding: 8, gap: 3 }}>
                  {allCalls.map(call => (
                    <Text
                      key={`${call.step}:${call.attempt}:${call.headerSeq}:${call.eventSeq}`}
                      style={text(fonts.micro, { color: colors.textSecondary })}
                    >
                      第 {call.step} 步 · header#{call.headerSeq} → {call.eventKind}#{call.eventSeq} · {choiceText(call.choice)}
                    </Text>
                  ))}
                  {callsError ? <Hint accessibilityLiveRegion="polite">{callsError}</Hint> : null}
                  {callsCursor !== undefined || (!callsDone && task.actualTruncated) ? (
                    <ActionButton
                      label={callsBusy ? "正在加载…" : "加载更多记录"}
                      size="sm"
                      variant="secondary"
                      disabled={callsBusy}
                      onPress={() => void controller.loadMoreCalls(task.dispatchId, task.attemptId)}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Deliverable files */}
          {task.files.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>交付文件</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {task.files.map(file => (
                  <ActionButton
                    key={file.ref}
                    label={`查看 · ${file.name}`}
                    size="sm"
                    onPress={() => void controller.resolveFile(task.dispatchId, task.attemptId, file.ref)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {/* Clean bottom action row */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
            {task.canOpenWorkbench && task.workbenchRef ? (
              <Pressable
                accessibilityRole="button"
                disabled={openingWorkbench}
                onPress={() => void controller.resolveWorkbench(task.attemptId, task.workbenchRef!)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: tintBg,
                  borderRadius: 12,
                  paddingHorizontal: 12,
                  minHeight: 36,
                  opacity: pressed || openingWorkbench ? 0.65 : 1,
                })}
              >
                <LaptopIcon size={15} color={accentInk} />
                <Text style={text(fonts.tiny, { color: accentInk, weight: "600" })}>
                  {openingWorkbench ? "正在打开…" : "打开工作台"}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={inspecting}
              onPress={() => void controller.inspectTask(task.dispatchId, task.attemptId)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: softBg,
                borderRadius: 12,
                paddingHorizontal: 12,
                minHeight: 36,
                opacity: pressed || inspecting ? 0.65 : 1,
              })}
            >
              <RefreshIcon size={14} color={colors.textSecondary} />
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {inspecting ? "刷新中…" : "刷新状态"}
              </Text>
            </Pressable>

            {canRecheck && onRecheck ? (
              <ActionButton
                label={task.result === "failed" ? "恢复配置重试" : "重新确认"}
                size="sm"
                variant="primary"
                onPress={onRecheck}
              />
            ) : null}
            {canRemove && onRemoveWaiting ? (
              <ActionButton
                label="撤销等待项"
                size="sm"
                variant="danger"
                onPress={onRemoveWaiting}
              />
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
