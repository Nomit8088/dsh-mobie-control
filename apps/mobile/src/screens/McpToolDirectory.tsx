import { useMemo, useState } from "react";
import { Alert, FlatList, Pressable, Text, View } from "react-native";
import type { BotMcpServer } from "@dsh-mobile/protocol";
import { ChevronRightIcon, FileIcon, PencilIcon, PlusIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { Hint, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ConnectorCardRow, ConnectorInfoCard, ConnectorPage } from "./connector-ui.tsx";
import { findMcpPresetByUrl, mcpToolLabel } from "./mcp-presets.ts";

const accessHint = "实际可调用的工具取决于节点配置和账号权限。";
const commonNotionTools = ["notion-search", "notion-fetch", "notion-create-pages", "notion-update-page"];

export function McpToolDirectory({ server }: { server: BotMcpServer }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const tools = useMemo(() => {
    const preset = findMcpPresetByUrl(server.url)?.key;
    const names = new Set(server.toolNames?.filter(name => name.trim()));
    const common = preset === "notion" ? commonNotionTools.filter(name => names.has(name)) : [];
    return [...new Set([...common, ...names])].map(id => ({ id, title: mcpToolLabel(preset, id) }));
  }, [server]);

  if (server.state !== "ready") {
    return <Hint>{server.state === "error" ? "连接异常，请测试连接后刷新工具目录。"
      : server.state === "reauthorize" ? "请重新授权后刷新工具目录。"
      : "完成授权并验证连接后即可查看工具目录。"}</Hint>;
  }
  const total = server.toolCount;
  const missing = total === null ? 0 : total - tools.length;
  const summary = `已收到 ${tools.length} 个工具名称${missing > 0 ? `，另 ${missing} 项未返回名称` : ""}。`;
  const heading = total === null || missing < 0 ? "发现的工具（总数待核实）" : `发现的工具（${total}）`;
  if (!tools.length) {
    return (
      <ConnectorInfoCard title={heading}>
        <ConnectorCardRow label={total === 0 ? "未发现工具" : total === null ? "尚未同步工具目录" : "节点未返回工具名称"}
          subtitle="可测试连接并刷新工具。" />
      </ConnectorInfoCard>
    );
  }

  const needle = query.trim().toLowerCase();
  const results = needle ? tools.filter(({ id, title }) => id.toLowerCase().includes(needle) || title?.toLowerCase().includes(needle)) : tools;
  function renderRow({ id, title }: typeof tools[number], index: number) {
    const [Icon, color, backgroundColor] = title?.startsWith("搜索") ? [SearchIcon, colors.replyActionInk, colors.v2Tint]
      : title?.startsWith("创建") ? [PlusIcon, colors.replyActionInk, colors.v2Tint]
        : title?.startsWith("更新") ? [PencilIcon, colors.v2Amber, colors.v2Sand]
          : [FileIcon, colors.online, colors.onlineSoft];
    return (
      <ConnectorCardRow key={id} label={title ?? id} subtitle={title ? id : undefined} monoSubtitle divider={index > 0}
        leading={<View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor, justifyContent: "center", alignItems: "center" }}>
          <Icon size={18} color={color} />
        </View>}
        onPress={() => Alert.alert(title ?? "工具标识", `${id}\n\n这是服务返回的工具标识。${accessHint}`)} />
    );
  }
  if (open) {
    return (
      <ConnectorPage title="工具目录" compactHeader scroll={false} onBack={() => { setOpen(false); setQuery(""); }}
        headerExtension={<View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.sm, gap: metrics.space.sm }}>
          <SearchField label="搜索中文名或工具标识" value={query} onChangeText={setQuery} />
          <Hint accessibilityLiveRegion="polite">{needle ? `在 ${tools.length} 个名称中找到 ${results.length} 项` : `${heading}，${summary}`}</Hint>
        </View>}>
        <FlatList key={needle} data={results} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: metrics.space.sm, paddingBottom: metrics.space.lg }}
          renderItem={({ item, index }) => renderRow(item, index)}
          ListEmptyComponent={<Hint>没有匹配的工具，请换个关键词。</Hint>} />
      </ConnectorPage>
    );
  }
  return (
    <ConnectorInfoCard title={heading} hint={summary + accessHint} trailing={
      <Pressable accessibilityRole="button" accessibilityLabel="查看目录" onPress={() => setOpen(true)}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>查看目录</Text>
        <ChevronRightIcon color={colors.replyActionInk} />
      </Pressable>
    }>{tools.slice(0, 4).map(renderRow)}</ConnectorInfoCard>
  );
}
