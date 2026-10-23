/**
 * LocalAssistantScreen (需求③, D3): the on-device assistant surface.
 *
 * Routing order (ondevice-agent-runtime §5.6): T0 offline match first (zero
 * latency, zero cost, works offline); T2 cloud loop only when no T0 skill
 * matches AND an API key is configured. `external`/`write-local` skills always
 * confirm with the STRUCTURED summary — never a model-written description.
 */
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StatusBar, Text, TextInput, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

interface LogLine {
  id: number;
  tone: "user" | "skill" | "model" | "error" | "info";
  text: string;
}

const TOP_INSET = StatusBar.currentHeight ?? 24;

export function LocalAssistantScreen() {
  const colors = useCodexColors();
  const back = useAppStore((state) => state.back);
  const assistant = useAppStore((state) => state.deps.localAssistant);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [log, setLog] = useState<LogLine[]>([]);
  const [keyDraft, setKeyDraft] = useState<string | null>(null);
  const logCounter = useRef(0);

  useEffect(() => {
    void assistant?.hasApiKey().then(setHasKey);
  }, [assistant]);

  const push = (tone: LogLine["tone"], line: string): void => {
    logCounter.current += 1;
    const id = logCounter.current;
    setLog((current) => [...current, { id, tone, text: line }]);
  };

  const confirmRisk = async (summary: string): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      Alert.alert("确认执行", summary, [
        { text: "取消", style: "cancel", onPress: () => resolve(false) },
        { text: "允许", style: "default", onPress: () => resolve(true) },
      ]);
    });

  const send = async (): Promise<void> => {
    if (assistant === undefined || input.trim().length === 0 || busy) return;
    const message = input.trim();
    setInput("");
    push("user", message);
    setBusy(true);
    try {
      // T0 first: deterministic, offline, zero cost.
      const offline = assistant.matchOffline(message);
      if (offline !== null) {
        push("info", "离线技能：" + offline.title + " · " + offline.summary);
        const allowed = offline.risk === "read" ? true : await confirmRisk(offline.summary);
        if (!allowed) {
          push("info", "已取消");
        } else {
          const value = await assistant.runSkill(offline.skillId, offline.args);
          push("skill", typeof value === "object" && value !== null ? JSON.stringify(value) : String(value));
        }
        return;
      }
      if (!(await assistant.hasApiKey())) {
        push("info", "离线模式：此请求未命中离线技能；配置 DeepSeek 密钥后可使用云端理解。");
        return;
      }
      push("info", "云端理解中…");
      const result = await assistant.runCloud(message, async (_skillId, summary) => confirmRisk(summary));
      push("model", result.text.length > 0 ? result.text : "（无输出；工具调用 " + String(result.toolCalls) + " 次）");
    } catch (error) {
      push("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveKey = async (): Promise<void> => {
    if (assistant === undefined || keyDraft === null) return;
    const trimmed = keyDraft.trim();
    if (trimmed.length === 0) return;
    await assistant.setApiKey(trimmed);
    setKeyDraft(null);
    setHasKey(true);
    push("info", "密钥已保存（仅存本机安全存储）");
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          gap: metrics.space.md,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>本机助手</Text>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.sm, paddingBottom: 160 }}>
        {log.length === 0 ? (
          <Card style={{ gap: metrics.space.xs }}>
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
              离线可用：新建日程、短信草稿、打开链接、找最近照片。命中即执行，无需联网。
            </Text>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
              未命中时回落到云端理解（需 DeepSeek API 密钥）。外部动作一律先经确认。
            </Text>
          </Card>
        ) : null}
        {log.map((line) => (
          <Text
            key={line.id}
            style={text(metrics.font.small, {
              color: line.tone === "error" ? colors.warn : line.tone === "user" ? colors.text : colors.textSecondary,
              ...(line.tone === "skill" ? { mono: true } : {}),
            })}
          >
            {line.tone === "user" ? "我：" : line.tone === "model" ? "助手：" : line.tone === "error" ? "出错：" : "· "}
            {line.text}
          </Text>
        ))}
      </ScrollView>

      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          padding: metrics.space.lg,
          gap: metrics.space.sm,
          backgroundColor: colors.bg,
          borderTopWidth: 1,
          borderTopColor: colors.hairline,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="例如：提醒我 18:30 开会 / 找最近照片"
            placeholderTextColor={colors.textTertiary}
            style={{
              flex: 1,
              color: colors.text,
              fontSize: metrics.font.body,
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: 10,
              paddingHorizontal: metrics.space.md,
              height: 44,
            }}
            editable={!busy}
          />
          <ActionButton label={busy ? "处理中…" : "发送"} variant="primary" disabled={busy || input.trim().length === 0} onPress={() => void send()} />
        </View>
        {keyDraft === null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="配置云端密钥"
            onPress={() => setKeyDraft("")}
            hitSlop={6}
          >
            <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
              {hasKey ? "云端已配置（DeepSeek 密钥存于本机安全存储）· 点按更换" : "未配置云端密钥 · 点按配置（离线技能不受影响）"}
            </Text>
          </Pressable>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <TextInput
              value={keyDraft}
              onChangeText={setKeyDraft}
              secureTextEntry
              placeholder="sk-…"
              placeholderTextColor={colors.textTertiary}
              autoCapitalize="none"
              style={{
                flex: 1,
                color: colors.text,
                fontSize: metrics.font.small,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 10,
                paddingHorizontal: metrics.space.md,
                height: 40,
              }}
            />
            <ActionButton label="保存" variant="primary" onPress={() => void saveKey()} />
            <ActionButton label="取消" variant="secondary" onPress={() => setKeyDraft(null)} />
          </View>
        )}
      </View>
    </View>
  );
}
