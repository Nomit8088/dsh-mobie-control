/**
 * CET-055 pre-dispatch model & reasoning-effort verification sheet.
 * Reuses CodexSheet with pinned summary footer, mandatory disclosure copy,
 * effort invalidation banner, collapsible full instruction retention, and
 * full Cancel / Back / Swipe / Backdrop anchor restoration.
 */
import { useRef, type ComponentRef } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { DispatchModelChoice, DispatchModelOption } from "@dsh-mobile/protocol";
import type { PrivateDispatchController, DispatchSheetState } from "../../store/private-dispatch.ts";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

function formatChoiceLabel(choice: DispatchModelChoice | undefined): string {
  if (!choice) return "未选定";
  if (choice.effortMode === "unsupported") return `${choice.provider} / ${choice.model} · 此模型不支持调整`;
  if (choice.effortMode === "default") return `${choice.provider} / ${choice.model} · 默认（当前为 ${choice.effectiveDefault}）`;
  return `${choice.provider} / ${choice.model} · ${choice.reasoningEffort}`;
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
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const effortY = useRef(0);
  const { preview, expired, busy, confirming, reselectingTarget, modelsBusy, modelsError, secondCheckConfirmed, instructionExpanded } = state;

  const canConfirm = Boolean(
    preview
    && !reselectingTarget
    && preview.ready
    && preview.choice
    && !expired
    && !busy
    && !confirming
    && (!preview.needsSecondCheck || secondCheckConfirmed),
  );

  const selectEffort = (model: DispatchModelOption, choice: DispatchModelChoice) => {
    void controller.reviseModel(model, choice);
  };

  return (
    <CodexSheet
      visible={state.open}
      bottomInset={bottomInset}
      title={preview && !reselectingTarget ? "核对派发配置" : state.optionStep === "host" ? "选择目标电脑" : state.optionStep === "workspace" ? "选择工作区" : "选择新建或续发"}
      subtitle={preview && !reselectingTarget ? `${preview.hostName} · ${preview.workspaceName}${preview.target.mode === "continue" ? ` · 续发` : " · 新建会话"}` : "确认前不会创建会话、修改配置或入队"}
      onClose={() => void controller.dismiss()}
      scroll={false}
    >
      <View style={{ maxHeight: 520 }}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ gap: 12, paddingBottom: 12 }}
          onScroll={e => controller.setInstructionScrollY(e.nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
        >
          {state.error ? (
            <Card>
              <Hint accessibilityLiveRegion="polite">{state.error}</Hint>
            </Card>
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
              <Card>
                <View style={{ gap: 6 }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>目标</Text>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
                    {preview.hostName} / {preview.workspaceName}
                  </Text>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>
                    {preview.target.mode === "continue" ? `续发：${preview.sessionName ?? preview.target.sessionId}` : "新建会话"} · {preview.target.route === "personal" ? "个人队列" : "普通派发"}
                  </Text>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>
                    配置来源：{preview.catalog.origin === "host_default" ? "目标电脑默认" : "原会话当前配置"}
                    {preview.catalog.partial ? " · 部分提供方获取失败" : ""}
                  </Text>
                  <ActionButton label="更换目标" size="sm" variant="secondary" disabled={busy || confirming} onPress={() => void controller.startTargetReselect()} />
                  {preview.executeBy ? (
                    <Hint>队列执行截止：{new Date(preview.executeBy).toLocaleTimeString()}</Hint>
                  ) : null}
                  {expired ? <Hint>预览已过期，请关闭后重新核对。</Hint> : null}
                </View>
              </Card>

              <View onLayout={e => { effortY.current = e.nativeEvent.layout.y; }} style={{ gap: 8 }}>
                {state.needsEffortScroll ? (
                  <Card>
                    <View style={{ gap: 6 }}>
                      <Hint accessibilityLiveRegion="assertive">原思考强度在当前目标不可用，请重新选择后再确认。</Hint>
                      <ActionButton label="定位到思考强度" onPress={() => scrollRef.current?.scrollTo({ y: effortY.current, animated: true })} />
                    </View>
                  </Card>
                ) : null}

                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>选择模型</Text>
                {preview.catalog.models.map(model => {
                  const selected = preview.pick?.provider === model.provider && preview.pick?.model === model.model;
                  return (
                    <Card key={`${model.provider}/${model.model}`}>
                      <View style={{ gap: 8 }}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() => void controller.reviseModel(model)}
                        >
                          <Text style={text(fonts.body, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                            {model.name}（{model.provider} / {model.model}）
                          </Text>
                        </Pressable>
                        {selected ? (
                          model.effortSupport === "unsupported" ? (
                            <Hint>此模型不支持调整思考强度</Hint>
                          ) : (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              {model.defaultEffort ? (
                                <ActionButton
                                  label={`默认（当前为 ${model.defaultEffort}）`}
                                  variant={preview.choice?.effortMode === "default" ? "primary" : "secondary"}
                                  disabled={busy}
                                  onPress={() => selectEffort(model, {
                                    provider: model.provider,
                                    model: model.model,
                                    effortMode: "default",
                                    effectiveDefault: model.defaultEffort!,
                                  })}
                                />
                              ) : null}
                              {model.efforts.map(level => (
                                <ActionButton
                                  key={level}
                                  label={level}
                                  variant={preview.choice?.effortMode === "explicit" && preview.choice.reasoningEffort === level ? "primary" : "secondary"}
                                  disabled={busy}
                                  onPress={() => selectEffort(model, {
                                    provider: model.provider,
                                    model: model.model,
                                    effortMode: "explicit",
                                    reasoningEffort: level,
                                  })}
                                />
                              ))}
                            </View>
                          )
                        ) : null}
                      </View>
                    </Card>
                  );
                })}
                {modelsError ? <Hint accessibilityLiveRegion="polite">{modelsError}</Hint> : null}
                {preview.catalog.nextCursor ? (
                  <ActionButton
                    label={modelsBusy ? "正在加载模型…" : "加载更多模型"}
                    disabled={modelsBusy || busy}
                    onPress={() => void controller.loadMoreModels()}
                  />
                ) : null}
              </View>

              <Card>
                <View style={{ gap: 6 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: instructionExpanded }}
                    onPress={() => controller.setInstructionExpanded(!instructionExpanded)}
                  >
                    <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>
                      完整指令（{instructionExpanded ? "点击收起" : "点击展开核对原文"}）
                    </Text>
                  </Pressable>
                  <Text
                    selectable
                    numberOfLines={instructionExpanded ? undefined : 4}
                    style={text(fonts.small, { color: colors.text })}
                  >
                    {preview.instruction}
                  </Text>
                </View>
              </Card>

              <Hint>{state.disclosure}</Hint>

              {preview.needsSecondCheck ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: secondCheckConfirmed }}
                  onPress={() => controller.setSecondCheckConfirmed(!secondCheckConfirmed)}
                  style={{ paddingVertical: 6 }}
                >
                  <Text style={text(fonts.small, { color: colors.text })}>
                    {secondCheckConfirmed ? "☑ " : "☐ "}我已核对目标、配置与完整原文，同意加入个人队列或派发
                  </Text>
                </Pressable>
              ) : null}
            </>
          )}
        </ScrollView>

        {preview ? (
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10, gap: 8 }}>
            <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {formatChoiceLabel(preview.choice)}
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <ActionButton label="取消" disabled={confirming} onPress={() => void controller.dismiss()} />
              </View>
              <View style={{ flex: 1 }}>
                <ActionButton label={confirming ? "提交中…" : "确认派发"} variant="primary" disabled={!canConfirm} onPress={() => void controller.confirm()} />
              </View>
            </View>
          </View>
        ) : (
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
            <ActionButton label="取消" onPress={() => void controller.dismiss()} />
          </View>
        )}
      </View>
    </CodexSheet>
  );
}
