/**
 * CET-055 V2 delegation receipt card matching Cetus-Chat-V2.html Scenario 06 & 07:
 *  - Active / running tasks render as a calm, compact card (tile + title/host + spec line + session/progress + collapsible live step row)
 *  - Collapsed by default (never dumps raw debug lines like 请求配置/已写回读/证据不足 on a running card)
 *  - Successful runs collapse into a receipt bar with quick actions for file declarations and the workbench
 *  - Never fakes completion from acceptance alone or replaces real DSH evidence with prose
 *  - Preserves manual expansion, paginated call evidence, real deliverable file links, workbench jump, and failure recovery
 */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { DispatchActualCall, DispatchModelChoice, DispatchWireTask } from "@dsh-mobile/protocol";
import { dispatchFiles, dispatchTaskStatus, type PrivateDispatchController } from "../../store/private-dispatch.ts";
import { BusyIndicator } from "./Motion.tsx";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileIcon,
  LaptopIcon,
  PauseIcon,
  QuestionCircleIcon,
  RefreshIcon,
  ShieldIcon,
  SparkIcon,
  SuccessIcon,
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

  const visual = dispatchTaskStatus(task);
  const { leaves } = visual;
  const observed = task.verifiedAt ? `执行记录核实于 ${new Date(task.verifiedAt).toLocaleString()}` : `更新于 ${new Date(task.updatedAt).toLocaleString()}`;
  const current = task.freshness === "current" && task.delivery !== "unknown" && task.result !== "unknown";
  const StatusIcon = !current ? QuestionCircleIcon : task.result === "paused" ? PauseIcon
    : task.result === "needs_user" || task.delivery === "prepared" ? ShieldIcon
    : visual.tone === "warn" ? QuestionCircleIcon : visual.tone === "danger" ? AlertCircleIcon
    : visual.tone === "ok" ? SuccessIcon : visual.running ? LaptopIcon : ClockIcon;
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

  const canRecheck = current && ((task.delivery === "queued" && task.result === "paused")
    || task.result === "failed"
    || task.result === "not_sent");
  const canRemove = current && task.delivery === "queued" && (task.result === "pending" || task.result === "paused");
  const isAccepted = task.delivery === "accepted";
  const files = dispatchFiles(task);

  // A successful run can declare files even when its overall goal still needs verification.
  if (!expanded && current && isAccepted && task.result === "succeeded") {
    return (
      <View style={{ gap: 6, marginTop: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          accessibilityLabel={`查看任务记录，${titleText}，${task.hostName}，${visual.liveLabel}`}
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
          <StatusIcon size={18} color={tileInk} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {titleText}
            </Text>
            <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
              {task.hostName} · {task.workspaceName}
            </Text>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{visual.liveLabel}</Text>
          </View>
          <ChevronRightIcon size={13} color={colors.textSecondary} />
        </Pressable>

        {(files.length > 0 || (task.canOpenWorkbench && task.workbenchRef)) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {files.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={files.length === 1 ? `尝试打开已声明的文件 ${files[0]!.name}` : `查看 ${files.length} 个文件声明`}
                onPress={() => {
                  if (files.length === 1) {
                    void controller.openFile(task.dispatchId, task.attemptId, files[0]!.ref);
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
                  minHeight: 44,
                  opacity: pressed ? 0.78 : 1,
                })}
              >
                <FileIcon size={15} color={accentInk} />
                <Text style={text(fonts.tiny, { color: accentInk, weight: "600" })}>
                  {files.length === 1 ? "尝试打开声明文件" : `文件声明 (${files.length})`}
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
                  minHeight: 44,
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
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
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
          <StatusIcon size={20} color={tileInk} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>
            {titleText}
          </Text>
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
            {task.hostName} · {task.workspaceName}
          </Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="刷新任务状态" disabled={inspecting}
          accessibilityState={{ busy: inspecting, disabled: inspecting }}
          onPress={() => void controller.inspectTask(task.dispatchId, task.attemptId)}
          style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
          {inspecting ? <BusyIndicator size="small" color={accentInk} /> : <RefreshIcon size={18} color={accentInk} />}
        </Pressable>
      </View>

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

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 }}>
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: visual.tone === "muted" ? colors.textSecondary : tileInk, weight: "600", flex: 1 })}>
          {visual.liveLabel}
        </Text>
        {leaves && <Text style={text(fonts.small, { color: colors.text, weight: "600", fontVariant: ["tabular-nums"] })}>{`${leaves.done} / ${leaves.total}`}</Text>}
      </View>
      {leaves ? (
        <View
          accessible accessibilityRole="progressbar" accessibilityLabel="已完成步骤"
          accessibilityValue={{ min: 0, max: leaves.total, now: leaves.done, text: `已完成 ${leaves.done} 步，共 ${leaves.total} 步` }}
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
              width: `${leaves.done / leaves.total * 100}%`,
              borderRadius: 6,
              backgroundColor: greenInk,
            }}
          />
        </View>
      ) : null}

      {/* Bottom collapsible live status row matching `.panel .log` */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={expanded ? "收起步骤" : "展开步骤"}
        accessibilityHint={observed}
        onPress={() => controller.toggleTaskExpanded(task.attemptId)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          minHeight: 44,
          marginTop: 2,
          opacity: pressed ? 0.72 : 1,
        })}
      >
        <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
          {observed}
        </Text>
        <Text style={text(fonts.tiny, { color: accentInk, weight: "500" })}>{expanded ? "收起步骤" : "展开步骤"}</Text>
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
              {isAccepted
                ? <CheckIcon size={14} color={greenInk} />
                : <ClockIcon size={14} color={colors.textSecondary} />}
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {isAccepted ? `电脑已受理（${task.hostName}）` : task.delivery === "denied" ? "电脑未受理" : "尚无电脑受理回执"}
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
                  ? `已核实执行配置 · ${task.requested.model}`
                  : task.verification === "mismatch"
                    ? `实际配置与请求不一致（已写：${choiceText(task.applied)}）`
                    : "执行配置尚待核实"}
              </Text>
            </View>

            {/* Step 3: Completion / outcome */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <StatusIcon size={14} color={tileInk} />
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {visual.liveLabel}
              </Text>
            </View>
          </View>

          {/* Optional expandable call evidence details (kept quiet by default) */}
          {allCalls.length > 0 ? (
            <View style={{ gap: 4 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowRawCalls(prev => !prev)}
                accessibilityState={{ expanded: showRawCalls }}
                style={{ flexDirection: "row", alignItems: "center", minHeight: 44, gap: 5 }}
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
          {files.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>文件声明 · 打开时核对版本和读取权限</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {files.map(file => (
                  <ActionButton
                    key={file.ref}
                    label={`查看 · ${file.name}`}
                    size="sm"
                    onPress={() => void controller.openFile(task.dispatchId, task.attemptId, file.ref)}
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
                  minHeight: 44,
                  opacity: pressed || openingWorkbench ? 0.65 : 1,
                })}
              >
                <LaptopIcon size={15} color={accentInk} />
                <Text style={text(fonts.tiny, { color: accentInk, weight: "600" })}>
                  {openingWorkbench ? "正在打开…" : "打开工作台"}
                </Text>
              </Pressable>
            ) : null}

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
