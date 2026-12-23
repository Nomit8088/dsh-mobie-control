/**
 * CET-055 delegation receipt card showing requested / applied / actual configuration,
 * real delivery/result status without fake percentages or ETAs, preserved manual expansion,
 * real `present` deliverable file links, and permission-checked workbench jump.
 */
import { Pressable, Text, View } from "react-native";
import type { DispatchActualCall, DispatchModelChoice, DispatchWireTask } from "@dsh-mobile/protocol";
import type { PrivateDispatchController } from "../../store/private-dispatch.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

function choiceText(choice: DispatchModelChoice | undefined): string {
  if (!choice) return "未记录";
  if (choice.effortMode === "unsupported") return `${choice.provider}/${choice.model} · 不支持调整`;
  if (choice.effortMode === "default") return `${choice.provider}/${choice.model} · 默认（${choice.effectiveDefault}）`;
  return `${choice.provider}/${choice.model} · ${choice.reasoningEffort}`;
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
  onRecheck?: () => void;
  onRemoveWaiting?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const resultLabel =
    task.result === "failed" ? "执行失败"
    : task.result === "cancelled" ? "已取消，未成功"
    : task.result === "interrupted" ? "已中断，待核实"
    : task.result === "succeeded" ? "已完成（证据已核实）"
    : task.result === "turn_end" ? "本轮已结束，任务结果待核实"
    : task.result === "not_sent" ? "未发送"
    : task.result === "paused" ? "已暂停，请重新核对"
    : task.result === "running" ? "运行中"
    : task.result === "unknown" ? "结果未知"
    : "等待处理";

  const verificationLabel =
    task.verification === "matched" ? "请求参数与调用头一致（仅配置核实）"
    : task.verification === "mismatch" ? "实际配置与请求不一致"
    : task.verification === "pending" ? "等待执行证据"
    : "证据不足，待核实";

  const canRecheck = task.delivery === "queued" && task.result === "paused";
  const canRemove = task.delivery === "queued" && (task.result === "pending" || task.result === "paused");

  return (
    <Card>
      <View style={{ gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => controller.toggleTaskExpanded(task.attemptId)}
        >
          <View style={{ gap: 2 }}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
              {task.title}
            </Text>
            <Text style={text(fonts.small, {
              color: task.result === "failed" ? colors.danger
                : task.result === "cancelled" || task.result === "interrupted" || task.result === "unknown" ? colors.warn
                : colors.textSecondary,
            })}>
              {task.hostName} · {task.workspaceName} · {resultLabel} · {task.statusText}
            </Text>
          </View>
        </Pressable>

        {task.progress?.leaves ? (
          <Hint>
            已完成叶子任务：{task.progress.leaves.done} / {task.progress.leaves.total}
            {task.progress.stage ? ` · ${task.progress.stage}` : ""}
          </Hint>
        ) : null}

        {expanded ? (
          <View style={{ gap: 6, paddingTop: 4 }}>
            <Text style={text(fonts.small, { color: colors.text })}>请求配置：{choiceText(task.requested)}</Text>
            <Text style={text(fonts.small, { color: colors.text })}>已写回读：{choiceText(task.applied)}</Text>
            <Text style={text(fonts.small, { color: task.verification === "matched" ? colors.accent : colors.textSecondary })}>
              核实状态：{verificationLabel}
            </Text>
            {(() => {
              const seen = new Set<string>();
              const allCalls: DispatchActualCall[] = [];
              for (const c of [...(task.actual ?? []), ...(extraCalls ?? [])]) {
                const k = `${c.step}:${c.attempt}:${c.headerSeq}:${c.eventSeq}`;
                if (!seen.has(k)) { seen.add(k); allCalls.push(c); }
              }
              if (!allCalls.length) return null;
              return (
                <View style={{ gap: 2 }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>
                    调用证据（已加载 {allCalls.length} 条）
                  </Text>
                  {allCalls.map(call => (
                    <Text
                      key={`${call.step}:${call.attempt}:${call.headerSeq}:${call.eventSeq}`}
                      style={text(fonts.small, { color: colors.textSecondary })}
                    >
                      第 {call.step} 步 · 尝试 {call.attempt} · header#{call.headerSeq} → {call.eventKind}#{call.eventSeq} · {choiceText(call.choice)}
                    </Text>
                  ))}
                </View>
              );
            })()}
            {callsError ? <Hint accessibilityLiveRegion="polite">{callsError}</Hint> : null}
            {callsCursor !== undefined || (!callsDone && task.actualTruncated) ? (
              <ActionButton
                label={callsBusy ? "正在加载证据…" : "加载更多调用证据"}
                size="sm"
                variant="secondary"
                disabled={callsBusy}
                onPress={() => void controller.loadMoreCalls(task.dispatchId, task.attemptId)}
              />
            ) : null}

            {task.files.length ? (
              <View style={{ gap: 4 }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>交付文件</Text>
                {task.files.map(file => (
                  <ActionButton
                    key={file.ref}
                    label={`查看文件 · ${file.name}`}
                    onPress={() => void controller.resolveFile(task.dispatchId, task.attemptId, file.ref)}
                  />
                ))}
              </View>
            ) : null}

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <ActionButton label="重新核实" onPress={() => void controller.inspectTask(task.dispatchId, task.attemptId)} />
              {task.canOpenWorkbench && task.workbenchRef ? (
                <ActionButton label="打开工作台" onPress={() => void controller.resolveWorkbench(task.attemptId, task.workbenchRef!)} />
              ) : null}
              {canRecheck && onRecheck ? (
                <ActionButton label="重新确认" variant="primary" onPress={onRecheck} />
              ) : null}
              {canRemove && onRemoveWaiting ? (
                <ActionButton label="撤销等待项" variant="danger" onPress={onRemoveWaiting} />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </Card>
  );
}
