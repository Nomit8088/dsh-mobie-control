/** HTML redraw of the current native chat components; all content is simulated. */
import { parseMarkdown } from "../../apps/mobile/src/ui/codex/markdown.ts";
import { compactionLabel, toolGroupSummary } from "../../apps/mobile/src/ui/codex/chat-presentation.ts";
import { summarizeToolArgs } from "../../apps/mobile/src/ui/codex/markdown.ts";

export const CHAT_CSS = `
.conversation{padding:12px 16px 0}.msg-wrap{margin-bottom:8px;min-width:0}.msg-wrap.assistant{width:94%}.msg-wrap .message.assistant{width:100%;max-width:100%;padding:12px 16px;border-radius:18px 18px 18px 4px;background:var(--bg);border:1px solid var(--border);white-space:normal;font-size:15px;line-height:1.5}.msg-wrap .message.user{max-width:86%;padding:12px 16px;border-radius:22px 22px 6px 22px;background:var(--accentSoft);border:1px solid var(--border);font-size:15px;line-height:1.45;white-space:pre-wrap}.reply-sig{margin-bottom:8px}.markdown{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;overflow-wrap:anywhere}.markdown p,.markdown h1,.markdown h2,.markdown h3,.markdown h4,.markdown h5,.markdown h6{margin:0;line-height:1.5}.markdown h1{font-size:26px}.markdown h2{font-size:23px}.markdown h3{font-size:20px}.markdown h4{font-size:18px}.markdown h5{font-size:16px}.markdown h6{font-size:15px}.markdown strong{font-weight:700}.markdown code{font-family:ui-monospace,Consolas,monospace;font-size:13px;background:var(--bgPill);color:var(--text)}.markdown a{color:var(--accent);text-decoration:underline}.markdown blockquote{margin:0;padding-left:12px;border-left:3px solid var(--borderStrong);display:flex;flex-direction:column;gap:8px}.markdown ul,.markdown ol{margin:0;padding-left:26px;display:flex;flex-direction:column;gap:8px}.markdown li>div{display:flex;flex-direction:column;gap:8px}.markdown li.task{list-style:none;position:relative}.markdown .task-mark{position:absolute;left:-24px;color:var(--textSecondary)}.markdown hr{border:0;height:1px;background:var(--border);width:100%;margin:4px 0}.md-code{border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bgElevated);min-width:0}.md-code-head{background:var(--bgRow);border-bottom:1px solid var(--border);padding:4px 12px;color:var(--textSecondary);font:600 11px ui-monospace,Consolas,monospace}.md-code-scroll{max-height:220px;overflow:auto;overscroll-behavior:contain}.md-code pre{padding:12px;margin:0;width:max-content;min-width:100%;white-space:pre;font:13px/20px ui-monospace,Consolas,monospace;color:var(--text)}.md-table-scroll{max-width:100%;overflow-x:auto;overscroll-behavior:contain}.md-table-scroll table{border-collapse:separate;border-spacing:0;table-layout:fixed;width:max-content;border:1px solid var(--border);border-radius:8px;overflow:hidden;font-size:13px;line-height:20px;background:var(--bgElevated)}.md-table-scroll th,.md-table-scroll td{width:168px;min-width:168px;max-width:168px;word-break:normal;padding:8px;vertical-align:top;border-left:1px solid var(--border);border-top:1px solid var(--border)}.md-table-scroll th{background:var(--bgRow);font-weight:600;border-top:0}.md-table-scroll tr>*:first-child{border-left:0}.chat-compact,.chat-tool-group{margin:8px 0;border:1px solid var(--border);border-radius:10px;background:var(--bgElevated);overflow:hidden;min-width:0}.chat-fold-head{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:8px 12px;text-align:left;border:0;background:transparent;color:var(--textSecondary);font-size:12px}.chat-fold-head:active,.chat-tool-pill:active{opacity:.75}.chat-fold-head .chat-fold-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chat-fold-mark,.chat-fold-toggle{color:var(--textTertiary);flex-shrink:0;font-size:11px}.chat-compact-body{max-height:360px;overflow-y:auto;overscroll-behavior:contain;border-top:1px solid var(--border);padding:12px;display:flex;flex-direction:column;gap:8px}.chat-compact-meta{font-size:11px;color:var(--textTertiary);line-height:1.6}.chat-tool-group{margin:3px 0}.chat-tool-group .chat-fold-head{min-height:48px}.chat-tool-label{display:flex;flex:1;min-width:0;flex-direction:column;gap:3px}.chat-tool-label b{font-size:13px;font-weight:600;color:var(--text)}.chat-tool-names{font:11px ui-monospace,Consolas,monospace;color:var(--textTertiary);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.chat-tool-status{font-size:11px;color:var(--textSecondary)}.chat-tool-group.has-error{border-color:var(--danger)}.has-error .chat-tool-status,.chat-tool-pill.is-error .tool-state{color:var(--danger)}.chat-tool-items{border-top:1px solid var(--border);padding:8px}.chat-tool-pill{display:flex;align-items:center;gap:8px;min-height:42px;width:100%;padding:8px 12px;margin:3px 0;border:1px solid var(--border);border-radius:10px;background:var(--bgElevated);text-align:left;color:var(--textSecondary);font-size:12px}.chat-tool-pill.is-error{border-color:var(--danger)}.chat-tool-pill b{max-width:42%;flex-shrink:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 13px ui-monospace,Consolas,monospace;color:var(--text)}.chat-tool-args{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:12px ui-monospace,Consolas,monospace;color:var(--textTertiary)}.tool-state{padding:3px 7px;border-radius:7px;background:var(--bgPill);font-size:11px;white-space:nowrap}.chat-tool-detail{padding:0 20px 20px;display:flex;flex-direction:column;gap:16px;overflow-y:auto}.chat-detail-label{font-size:13px;font-weight:600;color:var(--textSecondary);margin:0 0 8px}.chat-tool-detail pre{margin:0;padding:12px;border:1px solid var(--border);border-radius:8px;background:var(--bgRow);white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.4 ui-monospace,Consolas,monospace;color:var(--text)}.chat-tool-detail .failed{border-color:var(--danger);color:var(--danger)}
`;

/** Reuse the native parser and summary helpers instead of a second Markdown parser. */
export function buildChatFixtures() {
  const tools = [
    { id: "read", toolName: "read", status: "done", argsText: '{"file_path":"src/screens/ChatScreen.tsx"}', resultText: "已读取会话页面与消息列表组件。" },
    { id: "grep", toolName: "grep", status: "done", argsText: '{"pattern":"compact|Markdown","path":"apps/mobile/src"}', resultText: "找到 compact 标记与 Markdown 渲染入口。" },
    { id: "edit", toolName: "edit", status: "done", argsText: '{"file_path":"src/ui/codex/ChatMessageViews.tsx"}', resultText: "已更新消息组件。" },
    { id: "typecheck", toolName: "pwsh", status: "done", argsText: '{"command":"pnpm typecheck:mobile"}', resultText: "TypeScript 类型检查通过。" },
    { id: "test", toolName: "pwsh", status: "done", argsText: '{"command":"node --test apps/mobile/test/*.test.mjs"}', resultText: "593 tests passed · 0 failed（模拟输出）" },
    { id: "verify", toolName: "pwsh", status: "running", argsText: '{"command":"git diff --check"}', resultText: "等待模拟执行结果…" },
  ].map((tool, index) => ({ ...tool, kind: "tool", callId: tool.id, seq: index + 1, argsSummary: summarizeToolArgs(tool.argsText) }));
  const compactText = "## 历史摘要\n\n用户希望优化手机端的会话阅读体验。\n\n- **回答**：正常显示标题、列表、表格与代码。\n- **compact**：默认只展示一行摘要，可展开查看详情。\n- **连续工具调用**：合并为工具组，保留每条调用的参数与结果。\n\n> 保持当前 App 的中性配色、圆角卡片和底部输入区。\n\n" + Array.from({ length: 8 }, (_, index) => `${index + 1}. 已完成的历史阶段：核对消息数据与页面布局。`).join("\n");
  const reply = "### 会话页面已优化\n\n**回答内容**现在支持 Markdown，`compact` 和连续工具调用可折叠。\n\n| 能力 | 展示方式 |\n| --- | --- |\n| Markdown | 标题、列表与表格 |\n| 工具调用 | 合并折叠，按需查看 |\n\n- 点击上方 **compact** 查看历史摘要。\n- 展开工具组后，可查看每条调用的详情。\n\n> 表格可左右滑动，长代码块在卡片内滚动。\n\n```tsx\n<MarkdownContent content={reply} />\n```\n\n#### 代码示例\n\n```typescript\n" + Array.from({ length: 18 }, (_, index) => `const message${index + 1} = { content: "这是一条较长的模拟消息，用于展示代码横向滚动", expanded: false };`).join("\n") + "\n```";
  return { tools, toolSummary: toolGroupSummary(tools), compactLabel: compactionLabel({ recordCount: 164, tokenCount: 122634 }), compact: parseMarkdown(compactText), reply: parseMarkdown(reply) };
}

/** Serialized runtime: all dependencies must be passed explicitly. */
export function createChatPreview({ escapeHtml, icon, fixtures }) {
  function inline(nodes) {
    return nodes.map((node) => {
      if (node.type === "text") return escapeHtml(node.content).replace(/\n/g, "<br>");
      if (node.type === "code") return `<code>${escapeHtml(node.content)}</code>`;
      const content = inline(node.children);
      if (node.type === "link") return `<span class="md-link">${content}</span>`;
      const tag = { strong: "strong", emphasis: "em", delete: "del" }[node.type];
      return `<${tag}>${content}</${tag}>`;
    }).join("");
  }
  function markdown(nodes) {
    return `<div class="markdown">${nodes.map((node) => {
      if (node.type === "paragraph") return `<p>${inline(node.children)}</p>`;
      if (node.type === "heading") return `<h${node.level}>${inline(node.children)}</h${node.level}>`;
      if (node.type === "quote") return `<blockquote>${markdown(node.children)}</blockquote>`;
      if (node.type === "rule") return "<hr>";
      if (node.type === "code") return `<div class="md-code"><div class="md-code-head">${escapeHtml(node.language || "CODE")}</div><div class="md-code-scroll" tabindex="0" aria-label="代码，可滚动"><pre><code>${escapeHtml(node.content)}</code></pre></div></div>`;
      if (node.type === "list") {
        const tag = node.ordered ? "ol" : "ul";
        return `<${tag}${node.ordered ? ` start="${node.start}"` : ""}>${node.items.map((item) => `<li${item.checked === undefined ? "" : ' class="task"'}>${item.checked === undefined ? "" : `<span class="task-mark">${item.checked ? "☑" : "☐"}</span>`}<div>${markdown(item.children)}</div></li>`).join("")}</${tag}>`;
      }
      return `<div class="md-table-scroll" tabindex="0" aria-label="表格，可左右滑动"><table><thead><tr>${node.header.map((cell, column) => `<th style="text-align:${node.alignments[column]}">${inline(cell)}</th>`).join("")}</tr></thead><tbody>${node.rows.map((row) => `<tr>${row.map((cell, column) => `<td style="text-align:${node.alignments[column]}">${inline(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    }).join("")}</div>`;
  }
  const scope = (s) => `${s.currentHost}:${s.route}`;
  const expanded = (s, kind) => s.chat.expanded[scope(s) + ":" + kind] === true;
  function compact(s) {
    const open = expanded(s, "compact");
    return `<section class="chat-compact"><button type="button" class="chat-fold-head" data-action="chat-compact" aria-expanded="${open}" aria-label="${escapeHtml(fixtures.compactLabel)}，${open ? "收起" : "展开"}详情"><span class="chat-fold-mark">${open ? "⌄" : "›_"}</span><span class="chat-fold-label">${escapeHtml(fixtures.compactLabel)}</span><span class="chat-fold-toggle">${open ? "收起" : "展开"}</span></button>${open ? `<div class="chat-compact-body"><div class="chat-compact-meta">${escapeHtml(fixtures.compactLabel)}</div>${markdown(fixtures.compact)}</div>` : ""}</section>`;
  }
  function toolPill(tool) {
    const label = tool.status === "running" ? "执行中" : tool.status === "error" ? "失败" : "完成";
    return `<button type="button" class="chat-tool-pill${tool.status === "error" ? " is-error" : ""}" data-action="chat-tool:${tool.id}" aria-label="工具调用 ${escapeHtml(tool.toolName)}，${label}，点击查看详情">${icon("gear", 14)}<b>${escapeHtml(tool.toolName)}</b><span class="chat-tool-args">${escapeHtml(tool.argsSummary)}</span><span class="tool-state">${label}</span><span class="chat-fold-toggle">▸</span></button>`;
  }
  function tools(s) {
    const open = expanded(s, "tools");
    const summary = fixtures.toolSummary;
    return `<section class="chat-tool-group${summary.errors ? " has-error" : ""}"><button type="button" class="chat-fold-head" data-action="chat-tools" aria-expanded="${open}" aria-label="工具调用 ${fixtures.tools.length} 次，${escapeHtml(summary.status)}，${open ? "收起" : "展开"}">${icon("gear", 14)}<span class="chat-tool-label"><b>工具调用 · ${fixtures.tools.length} 次</b><span class="chat-tool-names">${escapeHtml(summary.names)}</span><span class="chat-tool-status">${escapeHtml(summary.status)}</span></span><span class="chat-fold-toggle">${open ? "收起 ▾" : "展开 ▸"}</span></button>${open ? `<div class="chat-tool-items">${fixtures.tools.map(toolPill).join("")}</div>` : ""}</section>`;
  }
  function render(s, signature, attachmentMessage) {
    const initial = s.route === "new" ? "" : `<div class="msg-wrap user"><div class="message user">优化会话页面，保持当前 UI 风格。</div><div class="msg-time">14:57</div></div>${compact(s)}${tools(s)}<div class="msg-wrap assistant"><div class="message assistant">${signature}${markdown(fixtures.reply)}</div><div class="msg-time">14:58</div></div>`;
    return `<div class="conversation">${initial}${s.messages.map((message) => `<div class="msg-wrap ${message.user ? "user" : "assistant"}"><div class="message ${message.user ? "user" : "assistant"}">${message.user ? "" : signature}${attachmentMessage(message.attachments)}${escapeHtml(message.text)}</div><div class="msg-time">${message.time || "14:59"}</div></div>`).join("")}</div>`;
  }
  function overlay(s) {
    const tool = fixtures.tools.find((item) => item.id === s.chat.selectedTool);
    if (!tool) return "";
    return `<div class="overlay"><button class="scrim" aria-label="关闭工具详情" data-action="close"></button><section class="sheet" role="dialog" aria-modal="true" aria-label="工具详情"><div class="grabber"></div><div class="sheet-head"><h2>工具 · ${escapeHtml(tool.toolName)}</h2><button type="button" class="icon-btn" aria-label="关闭工具详情" data-action="close">${icon("close")}</button></div><div class="chat-tool-detail"><div><p class="chat-detail-label">调用参数 (Arguments)</p><pre>${escapeHtml(tool.argsText)}</pre></div><div><p class="chat-detail-label">执行输出 (Output)</p><pre class="chat-tool-output${tool.status === "error" ? " failed" : ""}">${escapeHtml(tool.resultText)}</pre></div><button type="button" class="small-btn" data-action="close">关闭</button></div></section></div>`;
  }
  function action(s, name) {
    if (name === "chat-compact" || name === "chat-tools") {
      const key = scope(s) + ":" + (name === "chat-compact" ? "compact" : "tools");
      s.chat.expanded[key] = !s.chat.expanded[key];
      return true;
    }
    if (name.startsWith("chat-tool:")) {
      s.chat.selectedTool = name.slice("chat-tool:".length); s.overlay = "chat-tool"; return true;
    }
    return false;
  }
  return { fresh: () => ({ expanded: {}, selectedTool: null }), render, overlay, action };
}
