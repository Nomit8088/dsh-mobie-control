import { useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Text, View } from "react-native";
import { BOT_PERSONAL_DEFAULT_AVATAR, BOT_PERSONAL_MAX_NAME, type BotPersonalAvatar, type BotPersonalItem } from "@dsh-mobile/protocol";
import { canCreatePersonalBot, type BotStore } from "../store/bot-store.ts";
import { BotIdentityFields } from "../ui/codex/BotAvatar.tsx";
import { ManagementPage } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";

export function CreatePersonalBotScreen({ store, scope, onBack, onAccepted }: {
  store: BotStore;
  scope: number;
  onBack: () => void;
  onAccepted: (item: BotPersonalItem) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { personal } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const intent = personal.createIntent;
  const [name, setName] = useState(intent?.displayName ?? "");
  const [avatar, setAvatar] = useState<BotPersonalAvatar>(intent?.avatar ?? BOT_PERSONAL_DEFAULT_AVATAR);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const previousIntent = useRef(intent);
  if (intent) previousIntent.current = intent;
  const matched = !intent && previousIntent.current
    ? personal.directory?.bots.find(item => item.operationId === previousIntent.current?.operationId)
    : undefined;
  const canonicalName = (intent?.displayName ?? name).trim();
  const scopeCurrent = personal.scope === scope;
  const readyToCreate = scopeCurrent && (canCreatePersonalBot(personal) || !!intent);
  const submit = async () => {
    if (!readyToCreate || submitting.current || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await store.createPersonalBot(scope, canonicalName, intent?.avatar ?? avatar);
      if (result.ok) onAccepted(result.value);
      else if (store.getSnapshot().personal.scope === scope) setError(personalBotError(result));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return <KeyboardViewport><ManagementPage title="创建 Bot" onBack={() => { Keyboard.dismiss(); onBack(); }}>
    <View style={{ gap: metrics.space.xs }}>
      <Text accessibilityRole="header" style={text(fonts.large, { color: colors.text, weight: "700" })}>你的个人 Bot</Text>
      <Hint>由你的账号专用。取个名字，就可以开始创建。</Hint>
    </View>
    <BotIdentityFields name={intent?.displayName ?? name} avatar={intent?.avatar ?? avatar} onName={setName}
      onAvatar={setAvatar} disabled={busy || !!intent || !!matched || !scopeCurrent} onSubmit={() => void submit()} />
    <View style={{ gap: metrics.space.sm }}>
      {error && !matched && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>}
      {intent && !busy && <Hint accessibilityLiveRegion="polite">上次提交结果待确认，可以用原请求继续查询。</Hint>}
      {!readyToCreate && !matched && <>
        <Hint accessibilityLiveRegion="polite">{personal.journalError ? "暂时无法读取本机的创建记录。"
          : personal.error ? personalBotError(personal.error)
            : personal.refreshing ? "正在核对创建资格…" : "当前暂无可用的创建名额。"}</Hint>
        <ActionButton label="刷新资格" disabled={!scopeCurrent || personal.refreshing} onPress={() => void store.refreshPersonalDirectory()} />
      </>}
      {matched ? <ActionButton label="打开 Bot" variant="primary" onPress={() => onAccepted(matched)} />
        : <ActionButton label={busy ? "正在提交…" : intent ? "继续原请求" : "创建 Bot"} variant="primary"
          disabled={busy || !readyToCreate || !canonicalName || [...canonicalName].length > BOT_PERSONAL_MAX_NAME}
          onPress={() => void submit()} />}
    </View>
  </ManagementPage></KeyboardViewport>;
}
