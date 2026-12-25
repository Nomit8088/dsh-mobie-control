/**
 * CET-055 V2 pre-dispatch confirmation sheet & inline pending card:
 *  - Compact single-screen layout:
 *      1. Task summary box (tap directly to expand/collapse full instruction)
 *      2. Host row (inline picker)
 *      3. Workspace row (inline picker)
 *      4. Target session segmented toggle (新建会话 | 已有会话 + session picker)
 *      5. Unified "模型与思考" row (single expandable section for both model list & thinking effort)
 *  - Closing the sheet (`×` / swipe / backdrop) minimizes to `PendingDispatchCard` in chat
 *    without cancelling the preview; only explicit「取消」dismisses on server.
 *  - Expired / stale previews expose one-tap「重新核对」in both the sheet and inline card.
 *  - Responsive scroll height + sticky footer for short screens (T24) and light/dark contrast.
 */
import { useRef, type ComponentRef } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import type { DispatchModelChoice, DispatchModelOption, DispatchTargetOption } from "@dsh-mobile/protocol";
import type { PrivateDispatchController, DispatchSheetState } from "../../store/private-dispatch.ts";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  LaptopIcon,
  SparkIcon,
  ThinkIcon,
} from "./icons.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  off: "关闭",
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
};

function effortLabel(raw: string): string {
  return EFFORT_LABELS[raw.toLowerCase()] ?? raw;
}

function summarizeTask(instruction: string): string {
  const first = instruction.split(/\r?\n/u).map(s => s.trim()).find(Boolean) ?? "电脑任务";
  return first.length > 72 ? `${first.slice(0, 71)}…` : first;
}

function effortShortText(choice: DispatchModelChoice | undefined): string {
  if (!choice) return "待选强度";
  if (choice.effortMode === "unsupported") return "默认";
  if (choice.effortMode === "default") return `默认(${effortLabel(choice.effectiveDefault)})`;
  return effortLabel(choice.reasoningEffort);
}

function formatFooterSummary(
  hostName: string,
  mode: "create" | "continue",
  sessionName: string | undefined,
  choice: DispatchModelChoice | undefined,
): string {
  const sessionLabel = mode === "create" ? "新建会话" : `续发${sessionName ? ` · ${sessionName.slice(0, 14)}` : ""}`;
  if (!choice) return `${hostName} · ${sessionLabel} · 待选择模型/强度`;
  const effortText =
    choice.effortMode === "unsupported" ? "不支持调整强度"
    : choice.effortMode === "default" ? `思考 · 默认(${effortLabel(choice.effectiveDefault)})`
    : `思考 · ${effortLabel(choice.reasoningEffort)}`;
  return `${hostName} · ${sessionLabel} · ${effortText}`;
}

function shortModelName(models: readonly DispatchModelOption[], pick?: { provider: string; model: string }): string {
  if (!pick) return "请选择模型";
  const found = models.find(m => m.provider === pick.provider && m.model === pick.model);
  return found?.name || pick.model;
}

/**
 * Compact inline card rendered in the chat stream (and 电脑任务 sheet) whenever a dispatch
 * preview is pending confirmation or minimized, so the user always has an entry point to
 * reopen, edit, refresh an expired preview, or cancel explicitly.
 */
export function PendingDispatchCard({
  controller,
  state,
  onOpen,
}: {
  controller: PrivateDispatchController;
  state: DispatchSheetState;
  onOpen?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const preview = state.preview;
  if (!preview) return null;

  const softBg = colors.v2Soft ?? colors.bgRow;
  const tintBg = colors.v2Tint ?? colors.accentSoft;
  const sandBg = colors.v2Sand ?? colors.bgElevated;
  const actionBg = colors.v2Action ?? colors.accent;
  const actionInk = colors.v2ActionInk ?? colors.accentInk;
  const accentInk = colors.replyActionInk ?? colors.accent;
  const amberInk = colors.v2Amber ?? colors.warn;

  const stale = state.expired || Boolean(state.needsRefresh) || preview.expiresAt <= Date.now();
  const hostLabel = preview.hostName || preview.target.hostId;
  const wsLabel = preview.workspaceName || preview.target.workspaceId;
  const sessionLabel = preview.target.mode === "create" ? "新建会话" : `续发 · ${preview.sessionName ?? preview.target.sessionId}`;
  const modelText = shortModelName(preview.catalog.models, preview.pick);
  const effortText = effortShortText(preview.choice);

  const handleOpen = () => {
    if (onOpen) {
      onOpen();
      return;
    }
    void controller.reopen();
  };

  return (
    <View
      style={{
        backgroundColor: colors.bgSheet,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: stale ? amberInk : colors.border,
        padding: 13,
        gap: 9,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${stale ? "预览已过期，重新核对派发" : "查看待确认派发"}，${summarizeTask(preview.instruction)}`}
        onPress={handleOpen}
        style={{ gap: 7 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{
            width: 26, height: 26, borderRadius: 8,
            backgroundColor: stale ? sandBg : tintBg,
            alignItems: "center", justifyContent: "center",
          }}>
            {stale ? <AlertCircleIcon size={15} color={amberInk} /> : <LaptopIcon size={15} color={accentInk} />}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {stale ? "派发预览已过期" : "待确认派发电脑任务"}
            </Text>
          </View>
          <View style={{
            paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999,
            backgroundColor: stale ? sandBg : tintBg,
          }}>
            <Text style={text(fonts.micro, { color: stale ? amberInk : accentInk, weight: "600" })}>
              {stale ? "需重新核对" : "等待确认"}
            </Text>
          </View>
          <ChevronRightIcon size={13} color={colors.textSecondary} />
        </View>

        <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, lineHeight: 20 })}>
          {summarizeTask(preview.instruction)}
        </Text>

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
            {`${hostLabel} · ${wsLabel} · ${sessionLabel}`}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: softBg, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 5 }}>
          <SparkIcon size={13} color={colors.textSecondary} />
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "500", flex: 1 })}>
            {`${modelText} · 思考 ${effortText}`}
          </Text>
        </View>
      </Pressable>

      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="取消本次派发"
          disabled={state.confirming}
          onPress={() => void controller.dismiss()}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: 38,
            borderRadius: 11,
            backgroundColor: softBg,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <Text style={text(fonts.small, { color: colors.text, weight: "500" })}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={stale ? "重新核对配置" : "查看并确认派发"}
          disabled={state.busy || state.confirming}
          onPress={handleOpen}
          style={({ pressed }) => ({
            flex: 1.6,
            minHeight: 38,
            borderRadius: 11,
            backgroundColor: actionBg,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.85 : 1,
          })}
        >
          <Text style={text(fonts.small, { color: actionInk, weight: "600" })}>
            {stale ? "重新核对" : "查看并确认"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function DispatchSheet({
  controller,
  state,
  bottomInset,
}: {
  controller: PrivateDispatchController;
  state: DispatchSheetState;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { height: windowHeight } = useWindowDimensions();
  const sheetBodyMaxHeight = Math.max(300, Math.min(580, Math.round((windowHeight || 800) * 0.76)));
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const modelEffortY = useRef(0);
  const {
    preview,
    expired,
    needsRefresh,
    busy,
    confirming,
    reselectingTarget,
    activePicker,
    fieldBusy,
    hostOptions,
    workspaceOptions,
    sessionOptions,
    modelsBusy,
    modelsError,
    secondCheckConfirmed,
    instructionExpanded,
  } = state;

  const softBg = colors.v2Soft ?? colors.bgRow;
  const tintBg = colors.v2Tint ?? colors.accentSoft;
  const sandBg = colors.v2Sand ?? colors.bgElevated;
  const actionBg = colors.v2Action ?? colors.accent;
  const actionInk = colors.v2ActionInk ?? colors.accentInk;
  const accentInk = colors.replyActionInk ?? colors.accent;
  const amberInk = colors.v2Amber ?? colors.warn;

  const selectedModel = preview?.pick
    ? preview.catalog.models.find(m => m.provider === preview.pick!.provider && m.model === preview.pick!.model)
    : undefined;

  const needsRecheck = Boolean(expired || needsRefresh || (preview && preview.expiresAt <= Date.now()));
  const modelPanelOpen = activePicker === "model"
    || !selectedModel
    || state.needsEffortScroll
    || preview?.reasonCode === "default_fallback";

  const canConfirm = Boolean(
    preview
    && !reselectingTarget
    && preview.ready
    && preview.choice
    && !needsRecheck
    && !busy
    && !confirming
    && (!preview.needsSecondCheck || secondCheckConfirmed),
  );

  const selectEffort = (model: DispatchModelOption, choice: DispatchModelChoice) => {
    void controller.reviseModel(model, choice);
  };

  const sheetTitle = preview && !reselectingTarget
    ? "派发电脑任务"
    : state.optionStep === "host"
      ? "选择目标电脑"
      : state.optionStep === "workspace"
        ? "选择工作区"
        : "选择新建或续发";

  const hostLabel = preview ? (preview.hostName || preview.target.hostId) : "";
  const workspaceLabel = preview ? (preview.workspaceName || preview.target.workspaceId) : "";

  return (
    <CodexSheet
      visible={state.open}
      bottomInset={bottomInset}
      title={sheetTitle}
      subtitle={!preview || reselectingTarget ? "确认前不会创建会话、修改配置或执行任务" : undefined}
      onClose={() => controller.minimize()}
      scroll={false}
    >
      <View style={{ maxHeight: sheetBodyMaxHeight, flexShrink: 1, minHeight: 0 }}>
        <ScrollView
          ref={scrollRef}
          style={{ flexShrink: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 12, gap: 8 }}
          onScroll={e => controller.setInstructionScrollY(e.nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
        >
          {state.error ? (
            <View style={{ backgroundColor: sandBg, borderRadius: 12, padding: 10, flexDirection: "row", alignItems: "center", gap: 8 }}>
              <AlertCircleIcon size={16} color={amberInk} />
              <Hint accessibilityLiveRegion="polite" style={{ flex: 1, color: amberInk }}>{state.error}</Hint>
            </View>
          ) : null}

          {!preview || reselectingTarget ? (
            <View style={{ gap: 6 }}>
              {state.options.map(option => (
                <SheetRow
                  key={option.kind === "target" ? option.targetRef : option.optionId}
                  title={option.label}
                  onPress={() => void controller.selectOption(option)}
                />
              ))}
              {state.optionsNextCursor ? (
                <ActionButton label={busy ? "加载中…" : "加载更多"} disabled={busy} onPress={() => void controller.loadMoreOptions()} />
              ) : null}
              {!busy && !state.options.length ? <Hint>暂无可用目标</Hint> : null}
              {reselectingTarget ? (
                <ActionButton label="返回当前预览" onPress={() => controller.cancelTargetReselect()} />
              ) : null}
            </View>
          ) : (
            <>
              {/* Task summary box — tap directly to expand/collapse full dispatch instruction */}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: instructionExpanded }}
                accessibilityLabel={instructionExpanded ? "收起完整派发指令" : "展开查看完整派发指令"}
                onPress={() => controller.setInstructionExpanded(!instructionExpanded)}
                style={{ backgroundColor: softBg, borderRadius: 13, paddingHorizontal: 13, paddingVertical: 10, gap: 5 }}
              >
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <Text
                    selectable={instructionExpanded}
                    numberOfLines={instructionExpanded ? undefined : 2}
                    style={text(fonts.small, { color: colors.text, weight: instructionExpanded ? "400" : "600", flex: 1, lineHeight: 20 })}
                  >
                    {instructionExpanded ? preview.instruction : summarizeTask(preview.instruction)}
                  </Text>
                  <ChevronDownIcon size={13} color={colors.textSecondary} style={{ marginTop: 4 }} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                    {instructionExpanded ? "点击收起完整指令" : "点击查看完整派发指令"}
                  </Text>
                  {preview.target.route === "personal" ? (
                    <Text style={text(fonts.micro, { color: accentInk, weight: "600" })}>个人队列 · 本人原文</Text>
                  ) : null}
                </View>
              </Pressable>

              {/* Host row + inline host picker (T06) */}
              <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`目标电脑，当前 ${hostLabel}`}
                  disabled={busy || confirming}
                  onPress={() => void controller.openFieldPicker("host")}
                  style={{ minHeight: 46, flexDirection: "row", alignItems: "center", gap: 9 }}
                >
                  <LaptopIcon size={17} color={colors.textSecondary} />
                  <Text style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>目标电脑</Text>
                  <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", maxWidth: "56%" })}>
                    {hostLabel}
                  </Text>
                  <ChevronDownIcon size={13} color={colors.textSecondary} />
                </Pressable>
                {activePicker === "host" ? (
                  <View style={{ paddingBottom: 10, gap: 6 }}>
                    {fieldBusy === "host" ? <Hint>正在读取已授权电脑…</Hint> : null}
                    {(hostOptions ?? []).filter((o): o is Extract<DispatchTargetOption, { kind: "host" | "workspace" }> => o.kind === "host").map(hostOpt => {
                      const active = hostOpt.optionId === preview.target.hostId;
                      return (
                        <Pressable
                          key={hostOpt.optionId}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => void controller.switchHost(hostOpt.optionId)}
                          style={{
                            minHeight: 42,
                            borderRadius: 11,
                            paddingHorizontal: 12,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            backgroundColor: active ? tintBg : softBg,
                          }}
                        >
                          <Text style={text(fonts.small, { color: active ? accentInk : colors.text, weight: active ? "600" : "500" })}>
                            {hostOpt.label}
                          </Text>
                          {active ? <CheckIcon size={15} color={accentInk} /> : null}
                        </Pressable>
                      );
                    })}
                    {!fieldBusy && !(hostOptions ?? []).length ? <Hint>当前没有其他可切换的电脑</Hint> : null}
                  </View>
                ) : null}
              </View>

              {/* Workspace row + inline workspace picker (T07) */}
              <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`工作区，当前 ${workspaceLabel}`}
                  disabled={busy || confirming}
                  onPress={() => void controller.openFieldPicker("workspace")}
                  style={{ minHeight: 46, flexDirection: "row", alignItems: "center", gap: 9 }}
                >
                  <FolderIcon size={17} color={colors.textSecondary} />
                  <Text style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>工作区</Text>
                  <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", maxWidth: "56%" })}>
                    {workspaceLabel}
                  </Text>
                  <ChevronDownIcon size={13} color={colors.textSecondary} />
                </Pressable>
                {activePicker === "workspace" ? (
                  <View style={{ paddingBottom: 10, gap: 6 }}>
                    {fieldBusy === "workspace" ? <Hint>正在读取工作区列表…</Hint> : null}
                    {(workspaceOptions ?? []).filter((o): o is Extract<DispatchTargetOption, { kind: "host" | "workspace" }> => o.kind === "workspace").map(wsOpt => {
                      const active = wsOpt.optionId === `${preview.target.hostId}::${preview.target.workspaceId}` || wsOpt.optionId === preview.target.workspaceId;
                      return (
                        <Pressable
                          key={wsOpt.optionId}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => void controller.switchWorkspace(wsOpt.optionId)}
                          style={{
                            minHeight: 42,
                            borderRadius: 11,
                            paddingHorizontal: 12,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            backgroundColor: active ? tintBg : softBg,
                          }}
                        >
                          <Text numberOfLines={1} style={text(fonts.small, { color: active ? accentInk : colors.text, weight: active ? "600" : "500", flex: 1 })}>
                            {wsOpt.label}
                          </Text>
                          {active ? <CheckIcon size={15} color={accentInk} /> : null}
                        </Pressable>
                      );
                    })}
                    {!fieldBusy && !(workspaceOptions ?? []).length ? <Hint>当前电脑暂无其他已登记工作区</Hint> : null}
                  </View>
                ) : null}
              </View>

              {/* Target Session segmented control: 新建会话 / 已有会话 (T08) */}
              <View style={{ paddingVertical: 4, gap: 7, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: 10 }}>
                <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>目标会话</Text>
                <View style={{ flexDirection: "row", backgroundColor: softBg, borderRadius: 13, padding: 3, gap: 4 }}>
                  {(["create", "continue"] as const).map(mode => {
                    const selected = preview.target.mode === mode;
                    return (
                      <Pressable
                        key={mode}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        disabled={busy || confirming}
                        onPress={() => void controller.switchSessionMode(mode)}
                        style={{
                          flex: 1,
                          minHeight: 36,
                          borderRadius: 10,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: selected ? colors.bgSheet : "transparent",
                        }}
                      >
                        <Text style={text(fonts.small, {
                          color: selected ? accentInk : colors.textSecondary,
                          weight: selected ? "600" : "500",
                        })}>
                          {mode === "create" ? "新建会话" : "已有会话"}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {preview.target.mode === "continue" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="切换已有会话"
                    disabled={busy || confirming}
                    onPress={() => void controller.switchSessionMode("continue")}
                    style={{
                      minHeight: 40,
                      borderRadius: 11,
                      paddingHorizontal: 12,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      backgroundColor: tintBg,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={text(fonts.small, { color: accentInk, weight: "600" })}>
                        {preview.sessionName ?? preview.target.sessionId}
                      </Text>
                      <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
                        会话尾号 {preview.target.sessionId.slice(-8)} · 点击更换
                      </Text>
                    </View>
                    <ChevronDownIcon size={13} color={accentInk} />
                  </Pressable>
                ) : null}

                {activePicker === "session" ? (
                  <View style={{ gap: 6 }}>
                    {fieldBusy === "session" ? <Hint>正在读取该工作区的已有会话…</Hint> : null}
                    {(sessionOptions ?? []).filter((o): o is Extract<DispatchTargetOption, { kind: "target" }> => o.kind === "target" && o.mode === "continue").map(sessOpt => {
                      const active = preview.target.mode === "continue" && preview.target.sessionId === sessOpt.sessionId;
                      return (
                        <Pressable
                          key={sessOpt.targetRef}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => void controller.switchSession(sessOpt)}
                          style={{
                            minHeight: 42,
                            borderRadius: 11,
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            backgroundColor: active ? tintBg : softBg,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text numberOfLines={1} style={text(fonts.small, { color: active ? accentInk : colors.text, weight: active ? "600" : "500" })}>
                              {sessOpt.label}
                            </Text>
                            {sessOpt.sessionId ? (
                              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                                尾号 {sessOpt.sessionId.slice(-8)}
                              </Text>
                            ) : null}
                          </View>
                          {active ? <CheckIcon size={15} color={accentInk} /> : null}
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
              </View>

              {/* Unified Model & Thinking Effort row + single expandable panel */}
              <View
                onLayout={e => { modelEffortY.current = e.nativeEvent.layout.y; }}
                style={{ borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: modelPanelOpen ? 10 : 0 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: modelPanelOpen }}
                  accessibilityLabel={`模型与思考，当前 ${shortModelName(preview.catalog.models, preview.pick)}，思考 ${effortShortText(preview.choice)}`}
                  disabled={busy || confirming}
                  onPress={() => void controller.openFieldPicker("model")}
                  style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 9 }}
                >
                  <SparkIcon size={17} color={colors.textSecondary} />
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>模型与思考</Text>
                  <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flex: 1, textAlign: "right" })}>
                    {`${shortModelName(preview.catalog.models, preview.pick)} · ${effortShortText(preview.choice)}`}
                  </Text>
                  <ChevronDownIcon size={13} color={colors.textSecondary} />
                </Pressable>

                {modelPanelOpen ? (
                  <View style={{ gap: 10, paddingTop: 2 }}>
                    {preview.reasonCode === "default_fallback" ? (
                      <View style={{ backgroundColor: sandBg, borderRadius: 10, padding: 9 }}>
                        <Text style={text(fonts.tiny, { color: amberInk })}>
                          目标默认模型暂不可用，已为您推荐可用候选，请核对后确认。
                        </Text>
                      </View>
                    ) : null}

                    {state.needsEffortScroll ? (
                      <View style={{ backgroundColor: sandBg, borderRadius: 10, padding: 9, gap: 6 }}>
                        <Hint accessibilityLiveRegion="assertive" style={{ color: amberInk }}>
                          原思考强度在当前模型不可用，请重新选择后再确认。
                        </Hint>
                        <ActionButton label="定位到思考强度" size="sm" onPress={() => scrollRef.current?.scrollTo({ y: modelEffortY.current, animated: true })} />
                      </View>
                    ) : null}

                    {/* Model list */}
                    <View style={{ gap: 6 }}>
                      {preview.catalog.models.map(model => {
                        const active = preview.pick?.provider === model.provider && preview.pick?.model === model.model;
                        return (
                          <Pressable
                            key={`${model.provider}/${model.model}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            disabled={busy || confirming}
                            onPress={() => void controller.reviseModel(model)}
                            style={{
                              minHeight: 42,
                              borderRadius: 11,
                              paddingHorizontal: 12,
                              paddingVertical: 7,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              backgroundColor: active ? tintBg : softBg,
                            }}
                          >
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text numberOfLines={1} style={text(fonts.small, { color: active ? accentInk : colors.text, weight: active ? "600" : "500" })}>
                                {model.name}
                              </Text>
                              <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
                                {model.provider} / {model.model}
                              </Text>
                            </View>
                            {active ? <CheckIcon size={15} color={accentInk} /> : null}
                          </Pressable>
                        );
                      })}
                      {modelsError ? <Hint accessibilityLiveRegion="polite">{modelsError}</Hint> : null}
                      {preview.catalog.nextCursor ? (
                        <ActionButton
                          label={modelsBusy ? "正在加载模型…" : "加载更多模型"}
                          size="sm"
                          disabled={modelsBusy || busy}
                          onPress={() => void controller.loadMoreModels()}
                        />
                      ) : null}
                    </View>

                    {/* Thinking Effort segmented control inside the same panel */}
                    <View style={{ gap: 6, paddingTop: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <ThinkIcon size={15} color={colors.textSecondary} />
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>思考强度</Text>
                      </View>
                      {selectedModel ? (
                        selectedModel.effortSupport === "unsupported" ? (
                          <View style={{ backgroundColor: softBg, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 9 }}>
                            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>此模型不支持调整思考强度</Text>
                          </View>
                        ) : selectedModel.effortSupport === "unknown" ? (
                          <Hint>当前无法核实该模型支持的思考强度，请选择其他模型。</Hint>
                        ) : (
                          <View style={{ gap: 6 }}>
                            <View style={{ flexDirection: "row", backgroundColor: softBg, borderRadius: 13, padding: 3, gap: 3 }}>
                              {selectedModel.efforts.map(level => {
                                const isSelected = preview.choice?.effortMode === "explicit" && preview.choice.reasoningEffort === level;
                                return (
                                  <Pressable
                                    key={level}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected: isSelected }}
                                    disabled={busy || confirming}
                                    onPress={() => selectEffort(selectedModel, {
                                      provider: selectedModel.provider,
                                      model: selectedModel.model,
                                      effortMode: "explicit",
                                      reasoningEffort: level,
                                    })}
                                    style={{
                                      flex: 1,
                                      minHeight: 36,
                                      borderRadius: 10,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      paddingHorizontal: 4,
                                      backgroundColor: isSelected ? colors.bgSheet : "transparent",
                                    }}
                                  >
                                    <Text numberOfLines={1} style={text(fonts.small, {
                                      color: isSelected ? accentInk : colors.textSecondary,
                                      weight: isSelected ? "600" : "500",
                                    })}>
                                      {effortLabel(level)}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                            </View>
                            {selectedModel.defaultEffort ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityState={{ selected: preview.choice?.effortMode === "default" }}
                                disabled={busy || confirming}
                                onPress={() => selectEffort(selectedModel, {
                                  provider: selectedModel.provider,
                                  model: selectedModel.model,
                                  effortMode: "default",
                                  effectiveDefault: selectedModel.defaultEffort!,
                                })}
                                style={{ alignSelf: "flex-start", paddingVertical: 2 }}
                              >
                                <Text style={text(fonts.tiny, {
                                  color: preview.choice?.effortMode === "default" ? accentInk : colors.textSecondary,
                                  weight: preview.choice?.effortMode === "default" ? "600" : "400",
                                })}>
                                  {preview.choice?.effortMode === "default" ? "● " : "○ "}
                                  沿用默认强度（当前为 {effortLabel(selectedModel.defaultEffort)}）
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        )
                      ) : (
                        <Hint>请先选择执行模型</Hint>
                      )}
                      <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                        {preview.catalog.origin === "host_default" ? "沿用目标电脑默认配置" : "继承已有会话当前配置"}
                        {preview.catalog.partial ? " · 部分提供方目录未完整返回" : ""}
                      </Text>
                    </View>
                  </View>
                ) : null}
              </View>

              {/* Safety & scope disclosure (compact) */}
              <View style={{ gap: 3, paddingTop: 2 }}>
                <Hint>确认前不会创建会话或执行任务；右上角关闭仅收起到会话卡片。</Hint>
                <Hint>{state.disclosure}</Hint>
                {preview.executeBy ? (
                  <Hint>队列执行截止：{new Date(preview.executeBy).toLocaleTimeString()}</Hint>
                ) : null}
              </View>

              {preview.needsSecondCheck ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: secondCheckConfirmed }}
                  onPress={() => controller.setSecondCheckConfirmed(!secondCheckConfirmed)}
                  style={{ paddingVertical: 4 }}
                >
                  <Text style={text(fonts.small, { color: colors.text })}>
                    {secondCheckConfirmed ? "☑ " : "☐ "}我已核对目标、配置与完整原文，同意加入个人队列或派发
                  </Text>
                </Pressable>
              ) : null}
            </>
          )}
        </ScrollView>

        {/* Sticky bottom summary & Cancel / Confirm (or One-Tap Re-check) bar */}
        {preview && !reselectingTarget ? (
          <View style={{ flexShrink: 0, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 18, paddingTop: 10, paddingBottom: Math.max(bottomInset, 10), gap: 9 }}>
            <View style={{
              borderRadius: 10,
              paddingHorizontal: (!canConfirm && (state.needsEffortScroll || needsRecheck)) ? 9 : 0,
              paddingVertical: (!canConfirm && (state.needsEffortScroll || needsRecheck)) ? 7 : 0,
              backgroundColor: (!canConfirm && (state.needsEffortScroll || needsRecheck)) ? sandBg : "transparent",
            }}>
              <Text numberOfLines={2} style={text(fonts.tiny, {
                color: (!canConfirm && (state.needsEffortScroll || needsRecheck)) ? amberInk : colors.textSecondary,
                weight: "600",
              })}>
                {needsRecheck
                  ? "预览已过期或目标有更新，点击下方「重新核对」即可刷新"
                  : !canConfirm && state.needsEffortScroll
                    ? `${shortModelName(preview.catalog.models, preview.pick)} 不支持原强度，请重新选择`
                    : formatFooterSummary(hostLabel, preview.target.mode, preview.sessionName, preview.choice)}
              </Text>
              {preview.choice && !needsRecheck ? (
                <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "600", marginTop: 2 })}>
                  {shortModelName(preview.catalog.models, preview.pick)}
                </Text>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", gap: 9 }}>
              <View style={{ flex: 1 }}>
                <ActionButton label="取消" disabled={confirming} onPress={() => void controller.dismiss()} />
              </View>
              {needsRecheck ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重新核对配置"
                  disabled={busy}
                  onPress={() => void controller.refreshPreview()}
                  style={({ pressed }) => ({
                    flex: 1.45,
                    minHeight: 44,
                    borderRadius: 14,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingHorizontal: 16,
                    backgroundColor: actionBg,
                    opacity: pressed || busy ? 0.8 : 1,
                  })}
                >
                  <Text style={text(fonts.small, { color: actionInk, weight: "600" })}>
                    {busy ? "正在核对…" : "重新核对"}
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={confirming ? "正在提交" : "确认派发"}
                  accessibilityState={{ disabled: !canConfirm }}
                  disabled={!canConfirm}
                  onPress={() => void controller.confirm()}
                  style={({ pressed }) => ({
                    flex: 1.45,
                    minHeight: 44,
                    borderRadius: 14,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingHorizontal: 16,
                    backgroundColor: canConfirm ? actionBg : softBg,
                    opacity: pressed && canConfirm ? 0.85 : 1,
                  })}
                >
                  <Text style={text(fonts.small, {
                    color: canConfirm ? actionInk : colors.textSecondary,
                    weight: "600",
                  })}>
                    {confirming ? "正在提交…" : "确认派发"}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <View style={{ flexShrink: 0, borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 18, paddingTop: 10, paddingBottom: Math.max(bottomInset, 10) }}>
            <ActionButton label="取消" onPress={() => void controller.dismiss()} />
          </View>
        )}
      </View>
    </CodexSheet>
  );
}
