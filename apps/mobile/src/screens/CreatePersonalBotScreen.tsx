import { useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Text, View } from "react-native";
import {
  BOT_PERSONAL_DEFAULT_AVATAR,
  BOT_PERSONAL_MAX_NAME,
  type BotPersonalItem,
} from "@dsh-mobile/protocol";
import { EMPTY_BOT_GROUPS, type BotGroupStore } from "../store/bot-group-store.ts";
import { canCreatePersonalBot, type BotStore } from "../store/bot-store.ts";
import type { BotAppearance } from "../theme/bot-appearance.ts";
import { BotIdentityFields } from "../ui/codex/BotAppearancePicker.tsx";
import {
  botCreateLayout,
  botCreateOptions,
  botCreateTab,
  personalCreateBlockedReason,
  personalGroupBlockedReason,
  type BotCreateTab,
} from "../ui/codex/bot-create-view.ts";
import { CodexSegmented } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { useHaptics } from "../ui/codex/Motion.tsx";
import { ActionButton, Badge, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";

export type BotGroupCreateAction = "personal" | "shared" | "join";

const noSubscription = () => () => {};
const noGroups = () => EMPTY_BOT_GROUPS;
const TABS = [
  { value: "personal", label: "个人 Bot" },
  { value: "group", label: "群聊" },
] as const;

/**
 * The single creation entry behind the home "+": 「个人 Bot | 群聊」. The personal tab is the original form;
 * the group tab links to the existing group create and join routes. `groupController` is passed only while
 * the route's group scope is current.
 */
export function CreatePersonalBotScreen({
  store,
  scope,
  groupController,
  onBack,
  onAccepted,
  onGroupAction,
}: {
  store: BotStore;
  scope: number | null;
  groupController?: BotGroupStore | undefined;
  onBack: () => void;
  onAccepted: (item: BotPersonalItem) => void;
  onGroupAction?: (action: BotGroupCreateAction) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const frame = useLayoutFrame();
  const haptic = useHaptics();
  const { personal } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const groups = useSyncExternalStore(groupController?.subscribe ?? noSubscription, groupController?.getSnapshot ?? noGroups);
  const options = botCreateOptions(personal, groupController && onGroupAction ? groups : null);
  const layout = botCreateLayout(options);
  const [chosenTab, setChosenTab] = useState<BotCreateTab>(layout.initialTab);
  const tab = botCreateTab(layout, chosenTab);
  const intent = personal.createIntent;
  const [name, setName] = useState(intent?.displayName ?? "");
  const [appearance, setAppearance] = useState<BotAppearance>({ avatar: BOT_PERSONAL_DEFAULT_AVATAR, accessory: null });
  const draftAppearance = intent ? { avatar: intent.avatar, accessory: intent.accessory ?? null } : appearance;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const previousIntent = useRef(intent);
  if (intent) previousIntent.current = intent;
  const matched =
    !intent && previousIntent.current
      ? personal.directory?.bots.find(item => item.operationId === previousIntent.current?.operationId)
      : undefined;
  const canonicalName = (intent?.displayName ?? name).trim();
  const scopeCurrent = scope !== null && personal.scope === scope;
  const readyToCreate = scopeCurrent && (canCreatePersonalBot(personal) || !!intent);
  const creation = personal.directory?.creation;
  const remainingQuota = creation ? Math.max(0, creation.limit - creation.used) : 0;
  const quotaText =
    creation && creation.limit > 0
      ? `剩余 ${remainingQuota} / ${creation.limit} 名额`
      : undefined;

  const submit = async () => {
    if (scope === null || !readyToCreate || submitting.current || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME) {
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await store.createPersonalBot(scope, canonicalName, draftAppearance.avatar, draftAppearance.accessory);
      if (store.getSnapshot().personal.scope !== scope) return;
      if (result.ok) {
        haptic("success");
        onAccepted(result.value);
      } else {
        if (!store.getSnapshot().personal.createIntent) haptic("error");
        setError(personalBotError(result));
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const pendingCard = intent && !busy ? (
    <Card accent style={{ gap: metrics.space.xs }}>
      <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>上次创建请求待确认</Text>
      <Hint accessibilityLiveRegion="polite">
        已锁定原名称与形象，点击下方「继续原请求」核对进度，不会重复扣减名额。
      </Hint>
    </Card>
  ) : null;
  const actions = (
    <View style={{ gap: metrics.space.sm }}>
      {error && !matched ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
          {error}
        </Text>
      ) : null}
      {!readyToCreate && !matched ? (
        <>
          <Hint accessibilityLiveRegion="polite">
            {personal.journalError
              ? "暂时无法读取本机的创建记录。"
              : personal.error
                ? personalBotError(personal.error)
                : personal.refreshing
                  ? "正在核对创建资格…"
                  : "当前暂无可用的创建名额。"}
          </Hint>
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
        <ActionButton
          label={busy ? "正在提交…" : intent ? "继续原请求" : "创建 Bot"}
          variant="primary"
          disabled={busy || !readyToCreate || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME}
          onPress={() => void submit()}
        />
      )}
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
      arrangement={frame.landscape ? "aside" : "stack"}
      leading={frame.landscape ? pendingCard : undefined}
      footer={frame.landscape ? actions : undefined}
    />
  );

  // Keep the form once a submit or match is in flight, even if eligibility flickers meanwhile.
  const personalForm = layout.personalForm || busy || !!intent || !!matched;
  const landscapeForm = frame.landscape && tab === "personal" && personalForm;
  const toggle = layout.showToggle ? (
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
      <Hint accessibilityLiveRegion="polite">{personalCreateBlockedReason(personal)}</Hint>
      {scopeCurrent ? (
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
          onBack();
        }}
        trailing={tab === "personal" && quotaText ? <Badge label={quotaText} tone={remainingQuota > 0 ? "online" : "muted"} /> : undefined}
        columns={false}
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
            {actions}
          </> : personalBlocked}
        </>}
      </ManagementPage>
    </KeyboardViewport>
  );
}
