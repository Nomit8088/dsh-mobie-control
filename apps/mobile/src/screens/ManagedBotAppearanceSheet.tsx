import { useRef, useState } from "react";
import { View } from "react-native";
import type { BotHomePrefsStore } from "../store/bot-home-prefs.ts";
import { botAvatarPreset } from "../theme/appearance-identity.ts";
import type { BotAppearance } from "../theme/bot-appearance.ts";
import { BotAppearancePicker } from "../ui/codex/BotAppearancePicker.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export function ManagedBotAppearanceSheet({ botKey, name, appearance, prefsStore, onBack, onClose }: {
  botKey: string;
  name: string;
  appearance: BotAppearance;
  prefsStore: BotHomePrefsStore;
  onClose: () => void;
  onBack?: (() => void) | undefined;
}) {
  const insets = useScreenInsets();
  const [draft, setDraft] = useState<BotAppearance>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const value = draft ?? appearance;
  const changed = botAvatarPreset(value.avatar) !== botAvatarPreset(appearance.avatar) || value.accessory !== appearance.accessory;

  async function save() {
    if (saving.current || !changed) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    try {
      await prefsStore.setAppearance(botKey, value);
      onClose();
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <CodexSheet
      visible
      title="更换 Bot 形象"
      bottomInset={insets.bottom}
      onClose={() => { if (!saving.current) onClose(); }}
      onBack={onBack ? () => { if (!saving.current) onBack(); } : undefined}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <BotAppearancePicker name={name} caption={name} appearance={value} onChange={setDraft} disabled={busy} />
        <Hint>此形象仅在本机显示。</Hint>
        {error ? <Hint accessibilityLiveRegion="polite">暂时无法保存形象，请重试。</Hint> : null}
        <ActionButton label={busy ? "正在保存…" : "保存"} variant="primary" disabled={busy || !changed} onPress={() => void save()} />
      </View>
    </CodexSheet>
  );
}
