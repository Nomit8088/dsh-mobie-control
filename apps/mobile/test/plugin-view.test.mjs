import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginView } from "../src/chat/plugin-view.ts";

const view = (node) => ({ meta: { "dsh-go/view": node } });

test("plugin view keeps a bounded read-only card and drops everything else", () => {
  const parsed = parsePluginView(view({
    type: "stack",
    children: [
      { type: "text", text: "构建完成" },
      { type: "keyValue", items: [{ label: "耗时", value: "2s" }] },
      { type: "list", items: ["app", "bridge"] },
    ],
  }));
  assert.equal(parsed.attribution, "工具展示 · 只读");
  assert.deepEqual(parsed.blocks.map((block) => block.type), ["text", "kv", "list"]);

  assert.equal(parsePluginView(view({ type: "text", text: "打开 https://example.test" })), undefined);
  assert.equal(parsePluginView(view({ type: "stack", children: [{ type: "button", text: "运行" }] })), undefined);
  assert.equal(parsePluginView({ output: { content: "plain" } }), undefined);
});
