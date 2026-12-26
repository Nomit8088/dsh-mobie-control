import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Keyboard, Text, TextInput, View } from "react-native";
import {
  BOT_PERSONAL_DEFAULT_AVATAR,
  BOT_PERSONAL_MAX_INSTRUCTIONS,
  BOT_PERSONAL_MAX_NAME,
  checkBotPersonalInstructions,
  type BotPersonalItem,
} from "@dsh-mobile/protocol";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { EMPTY_BOT_GROUPS, type BotGroupStore } from "../store/bot-group-store.ts";
import { canCreatePersonalBot, type BotStore } from "../store/bot-store.ts";
import type { BotAppearance } from "../theme/bot-appearance.ts";
import { BotFieldLabel, BotIdentityFields } from "../ui/codex/BotAppearancePicker.tsx";
import {
  botCreateLayout,
  botCreateOptions,
  botCreateTab,
  instructionSaveError,
  personalCreateBlockedReason,
  personalGroupBlockedReason,
  type BotCreateTab,
} from "../ui/codex/bot-create-view.ts";
import { CodexSegmented } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ScalePressable, useHaptics } from "../ui/codex/Motion.tsx";
import { ActionButton, Badge, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useKeyboardOpen, useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";

export type BotGroupCreateAction = "personal" | "shared" | "join";

const noSubscription = () => () => {};
const noGroups = () => EMPTY_BOT_GROUPS;
const TABS = [
  { value: "personal", label: "个人 Bot" },
  { value: "group", label: "群聊" },
] as const;

export function CreatePersonalBotScreen({
  store,
  scope,
  isCurrent,
  groupController,
  onBack,
  onAccepted,
  onGroupAction,
}: {
  store: BotStore;
  scope: number | null;
  isCurrent: () => boolean;
  groupController?: BotGroupStore | undefined;
  onBack: () => void;
  onAccepted: (item: BotPersonalItem) => void;
  onGroupAction?: (action: BotGroupCreateAction) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const frame = useLayoutFrame();
  const keyboardOpen = useKeyboardOpen();
  const compact = frame.landscape && keyboardOpen;
  const haptic = useHaptics();
  const clipboard = useAppStore(state => state.deps.pluginClipboard);
  const showToast = useAppStore(state => state.showToast);
  const { personal } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const groups = useSyncExternalStore(groupController?.subscribe ?? noSubscription, groupController?.getSnapshot ?? noGroups);
  const options = botCreateOptions(personal, groupController && onGroupAction ? groups : null);
  const layout = botCreateLayout(options);
  const [chosenTab, setChosenTab] = useState<BotCreateTab>(layout.initialTab);
  const tab = botCreateTab(layout, chosenTab);
  const intent = personal.createIntent;
  const [name, setName] = useState(intent?.displayName ?? "");
  const [appearance, setAppearance] = useState<BotAppearance>({ avatar: intent?.avatar ?? BOT_PERSONAL_DEFAULT_AVATAR, accessory: intent?.accessory ?? null });
  const draftAppearance = intent ? { avatar: intent.avatar, accessory: intent.accessory ?? null } : appearance;
  const [prompt, setPrompt] = useState(intent?.instructions ?? "");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = sending || personal.submitting;
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); clipboard?.retire(); }, [clipboard]);
  const previousOperation = useRef(intent?.operationId);
  const previouslyCreated = useRef(!!intent?.target);
  if (intent) previousOperation.current = intent.operationId;
  if (intent?.target) previouslyCreated.current = true;
  const target = intent?.target;
  const retired = previouslyCreated.current && !intent;
  const matched = !intent && !retired && previousOperation.current
    ? personal.directory?.bots.find(item => item.operationId === previousOperation.current) : undefined;
  const created = target ? store.findPersonalBot(target.nodeId, target.botId) : undefined;
  const accessoryOnly = target?.retryAccessory && intent?.instructions === undefined;
  const instructions = intent?.instructions ?? prompt;
  const invalid = !checkBotPersonalInstructions(instructions);
  const canonicalName = (intent?.displayName ?? name).trim();
  const scopeCurrent = scope !== null && personal.scope === scope;
  const readyToCreate = scopeCurrent && !retired && (canCreatePersonalBot(personal) || !!intent);
  const disabled = busy || !readyToCreate || invalid || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME
    || (!!target && !accessoryOnly && !instructions.trim());
  const creation = personal.directory?.creation;
  const remainingQuota = creation ? Math.max(0, creation.limit - creation.used) : 0;
  const quotaText =
    creation && creation.limit > 0
      ? `剩余 ${remainingQuota} / ${creation.limit} 名额`
      : undefined;

  const submit = async () => {
    if (scope === null || disabled || matched || request.current || store.getSnapshot().personal.createIntent !== intent) return;
    if (!isCurrent()) { setError("连接已更新，请返回列表后继续。"); return; }
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && isCurrent() && store.getSnapshot().personal.scope === scope;
    request.current = controller;
    setSending(true);
    setError(null);
    Keyboard.dismiss();
    try {
      if (!target) {
        const result = await store.createPersonalBot(scope, canonicalName, draftAppearance.avatar, draftAppearance.accessory, instructions);
        if (!current()) return;
        if (!result.ok) {
          haptic("error");
          setError(personalBotError(result));
          return;
        }
        previouslyCreated.current = true;
        setPrompt("");
        if (store.getSnapshot().personal.createIntent?.target?.retryAccessory) {
          haptic("error");
          setError(instructionSaveError.accessory);
          return;
        }
        if (!instructions.trim()) {
          haptic("success");
          onAccepted(result.value);
          return;
        }
      }
      const pending = store.getSnapshot().personal.createIntent;
      if (!pending?.target) return;
      const saved = await store.saveCreatedBotSettings(scope, pending.operationId, controller.signal, isCurrent);
      if (!current()) return;
      if (typeof saved === "string") {
        haptic("error");
        setError(instructionSaveError[saved]);
        return;
      }
      haptic("success");
      onAccepted(saved);
    } finally {
      request.current = null;
      setSending(false);
    }
  };

  const skip = () => {
    if (!intent?.target || scope === null || busy || !isCurrent()) return;
    const { nodeId, botId } = intent.target;
    Alert.alert("放弃未保存的设置？", "Bot 已创建。放弃后将清除手机上的草稿，不会修改节点设置。", [
      { text: "取消", style: "cancel" },
      { text: created ? "放弃草稿并打开 Bot" : "放弃草稿并返回", style: "destructive", onPress: () => {
        if (!isCurrent() || store.getSnapshot().personal.createIntent !== intent || store.getSnapshot().personal.submitting) return;
        const latest = store.findPersonalBot(nodeId, botId);
        store.updateCreatedBotInstructions(scope, intent.operationId, null);
        if (created && latest) onAccepted(latest);
        else onBack();
      } },
    ]);
  };

  const pendingCard = intent && !target && !busy ? (
    <Card accent style={{ gap: metrics.space.xs }}>
      <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>上次创建请求待确认</Text>
      <Hint accessibilityLiveRegion="polite">
        已锁定原名称与形象，点击下方「继续原请求」核对进度，不会重复扣减名额。
      </Hint>
    </Card>
  ) : null;
  const progress = accessoryOnly ? "正在保存装饰…" : created?.state === "preparing" ? "正在准备 Bot…" : "正在保存性格提示…";
  const retry = accessoryOnly ? "重试保存装饰" : target?.retryAccessory ? "重试保存设置" : "重试保存性格提示";
  const pendingMessage = target?.retryAccessory ? instructionSaveError.accessory : "性格提示待保存。";
  const label = target ? (busy ? progress : retry)
    : busy ? "正在提交…" : intent ? "继续原请求" : "创建并开始聊天";
  const actions = (
    <View style={{ gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.sm }}>
      {(error || target) && !matched ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: error ? colors.warn : colors.textSecondary })}>
          {target ? "Bot 已创建。" : ""}{error || (busy ? "设置尚待确认。" : pendingMessage)}
        </Text>
      ) : null}
      {!readyToCreate && !matched ? (
        <>
          <Hint accessibilityLiveRegion="polite">{personalCreateBlockedReason(personal)}</Hint>
          <ActionButton
            label="刷新资格"
            disabled={!scopeCurrent || personal.refreshing}
            onPress={() => void store.refreshPersonalDirectory()}
          />
        </>
      ) : null}
      {matched ? (
        <ActionButton label="打开 Bot" variant="primary" onPress={() => onAccepted(matched)} />
      ) : (
        <ScalePressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy }}
          disabled={disabled} onPress={() => void submit()}
          style={{ backgroundColor: colors.v2Action, minHeight: 48, borderRadius: 14, padding: metrics.space.md,
            justifyContent: "center", alignItems: "center", opacity: disabled ? 0.6 : 1 }}>
          <Text style={text(fonts.body, { color: colors.v2ActionInk, weight: "600" })}>{label}</Text>
        </ScalePressable>
      )}
    </View>
  );
  const promptField = (
    <View style={{ gap: metrics.space.sm }}>
      <BotFieldLabel label="性格提示" detail={instructions ? `${instructions.length} / ${BOT_PERSONAL_MAX_INSTRUCTIONS}` : "可选"} invalid={invalid} />
      <TextInput accessibilityLabel="性格提示（可选）" placeholder="例如，说话温和，回答时先给结论。"
        placeholderTextColor={colors.textTertiary} value={instructions} multiline maxLength={BOT_PERSONAL_MAX_INSTRUCTIONS}
        editable={scopeCurrent && !busy && !matched && (!intent || (!!target && !accessoryOnly))}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChangeText={value => {
          if (intent?.target && scope !== null) store.updateCreatedBotInstructions(scope, intent.operationId, value);
          else setPrompt(value);
        }}
        style={text(fonts.body, { color: colors.text, textAlignVertical: "top", minHeight: 76, maxHeight: 168,
          backgroundColor: colors.v2Soft, paddingVertical: metrics.space.md, paddingHorizontal: 14,
          borderWidth: 1, borderColor: invalid ? colors.danger : focused ? colors.replyActionInk : "transparent", borderRadius: 12 })} />
      {invalid ? <Hint accessibilityLiveRegion="polite">{instructionSaveError.invalid}</Hint> : null}
      {intent && (instructions || target) ? <>
        <Hint>未保存的设置仅在本次登录中保留，重启应用或退出登录会清除草稿。</Hint>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {instructions && clipboard && clipboard.available !== false ? (
            <ActionButton label="复制提示" onPress={() => {
              if (!isCurrent() || intent !== store.getSnapshot().personal.createIntent) return;
              void clipboard.copy(instructions, Date.now() + 3_000).then(
                () => { if (isCurrent()) showToast("已复制性格提示", "success"); },
                () => { if (isCurrent()) showToast("复制失败", "warn"); },
              );
            }} />
          ) : null}
          {target && !busy ? <ActionButton label={created ? "跳过并打开 Bot" : "放弃草稿并返回"} onPress={skip} /> : null}
        </View>
      </> : null}
      {compact ? actions : null}
    </View>
  );
  const fields = (
    <BotIdentityFields
      name={intent?.displayName ?? name}
      appearance={draftAppearance}
      onName={setName}
      onAppearance={setAppearance}
      disabled={busy || !!intent || !!matched || !scopeCurrent}
      onSubmit={() => void submit()}
      afterAppearance={promptField}
      arrangement={frame.landscape ? "aside" : "stack"}
      leading={frame.landscape ? pendingCard : undefined}
      footer={frame.landscape && !compact ? actions : undefined}
    />
  );

  const personalForm = !retired && (layout.personalForm || busy || !!intent || !!matched || !!error || !!name || !!prompt);
  const landscapeForm = frame.landscape && tab === "personal" && personalForm;
  const toggle = layout.showToggle && !compact ? (
    <CodexSegmented options={TABS} value={tab} accessibilityLabel="创建类型"
      disabled={busy} onChange={value => { Keyboard.dismiss(); if (value !== tab) haptic("selection"); setChosenTab(value); }} />
  ) : null;
  const groupReason = personalGroupBlockedReason(options);
  const groupActions = (
    <ManagementGroup>
      <ManagementRow
        label="新建个人群"
        subtitle={groupReason ?? "和自己的多个 Bot 聊天"}
        disabled={!options.personalGroup}
        onPress={() => { if (options.personalGroup) onGroupAction?.("personal"); }}
      />
      {options.sharedGroup ? (
        <ManagementRow label="新建协作群" subtitle="邀请其他账号一起和 Bot 聊天" onPress={() => onGroupAction?.("shared")} />
      ) : null}
      {options.joinShared ? (
        <ManagementRow label="输入邀请码加入" subtitle="加入其他账号创建的协作群" onPress={() => onGroupAction?.("join")} />
      ) : null}
    </ManagementGroup>
  );
  const personalBlocked = (
    <Card style={{ gap: metrics.space.sm }}>
      <Hint accessibilityLiveRegion="polite">{retired ? "原 Bot 的设置任务已结束或授权已变化，请返回列表核对。" : personalCreateBlockedReason(personal)}</Hint>
      {retired ? <ActionButton label="返回列表" onPress={onBack} /> : scopeCurrent ? (
        <ActionButton
          label="刷新资格"
          size="sm"
          disabled={personal.refreshing}
          onPress={() => void store.refreshPersonalDirectory()}
          style={{ alignSelf: "flex-start" }}
        />
      ) : null}
    </Card>
  );

  return (
    <KeyboardViewport>
      <ManagementPage
        title={tab === "group" ? "新建群聊" : "创建 Bot"}
        onBack={() => {
          Keyboard.dismiss();
          request.current?.abort();
          onBack();
        }}
        trailing={tab === "personal" && quotaText ? <Badge label={quotaText} tone={remainingQuota > 0 ? "online" : "muted"} /> : undefined}
        plain
        columns={false}
        footer={!landscapeForm && tab === "personal" && personalForm ? actions : undefined}
        scroll={!landscapeForm}
      >
        {landscapeForm ? <>
          {toggle ? <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.sm }}>{toggle}</View> : null}
          <View style={{ flex: 1, minHeight: 0 }}>{fields}</View>
        </> : <>
          {toggle}
          {tab === "group" ? groupActions : personalForm ? <>
            {pendingCard}
            {fields}
          </> : personalBlocked}
        </>}
      </ManagementPage>
    </KeyboardViewport>
  );
}
