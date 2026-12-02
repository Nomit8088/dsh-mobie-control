import { useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Text, View } from "react-native";
import {
  BOT_PERSONAL_DEFAULT_AVATAR,
  BOT_PERSONAL_MAX_NAME,
  type BotPersonalItem,
} from "@dsh-mobile/protocol";
import { canCreatePersonalBot, type BotStore } from "../store/bot-store.ts";
import type { BotAppearance } from "../theme/bot-appearance.ts";
import { BotIdentityFields } from "../ui/codex/BotAppearancePicker.tsx";
import { ManagementPage } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Badge, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";

export function CreatePersonalBotScreen({
  store,
  scope,
  onBack,
  onAccepted,
}: {
  store: BotStore;
  scope: number;
  onBack: () => void;
  onAccepted: (item: BotPersonalItem) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const frame = useLayoutFrame();
  const { personal } = useSyncExternalStore(store.subscribe, store.getSnapshot);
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
  const scopeCurrent = personal.scope === scope;
  const readyToCreate = scopeCurrent && (canCreatePersonalBot(personal) || !!intent);
  const creation = personal.directory?.creation;
  const remainingQuota = creation ? Math.max(0, creation.limit - creation.used) : 0;
  const quotaText =
    creation && creation.limit > 0
      ? `剩余 ${remainingQuota} / ${creation.limit} 名额`
      : undefined;

  const submit = async () => {
    if (!readyToCreate || submitting.current || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME) {
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await store.createPersonalBot(scope, canonicalName, draftAppearance.avatar, draftAppearance.accessory);
      if (result.ok) onAccepted(result.value);
      else if (store.getSnapshot().personal.scope === scope) setError(personalBotError(result));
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

  return (
    <KeyboardViewport>
      <ManagementPage
        title="创建 Bot"
        onBack={() => {
          Keyboard.dismiss();
          onBack();
        }}
        trailing={quotaText ? <Badge label={quotaText} tone={remainingQuota > 0 ? "online" : "muted"} /> : undefined}
        columns={false}
        scroll={!frame.landscape}
      >
        {frame.landscape ? fields : <>
          {pendingCard}
          {fields}
          {actions}
        </>}
      </ManagementPage>
    </KeyboardViewport>
  );
}
