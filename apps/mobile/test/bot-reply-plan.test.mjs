import assert from "node:assert/strict";
import test from "node:test";
import { planReply } from "../src/chat/bot-reply-plan.ts";
import { parseMarkdown, parseMarkdownWithPositions, parseMarkdownInline, safeMarkdownUrl } from "../src/ui/codex/markdown.ts";

const base = Object.freeze({ scope: "账号/节点/Bot/空间/话题/代次", messageId: "m", sourceRevision: 3 });
function parts(text) {
  const plan = planReply(Object.freeze({ ...base, text }));
  assert.equal(plan.state, "static");
  assert.equal(plan.sourceRevision, 3);
  let cursor = 0;
  for (const part of plan.parts) {
    assert.ok(cursor <= part.start && part.start < part.end && part.end <= text.length);
    assert.equal(text.slice(cursor, part.start).trim(), "");
    assert.ok(text.slice(part.start, part.end).trim());
    assert.ok(part.stable && part.nodes.length);
    cursor = part.end;
  }
  assert.equal(text.slice(cursor).trim(), "");
  assert.equal(new Set(plan.parts.map(p => p.key)).size, plan.parts.length);
  return plan.parts;
}
const slices = text => parts(text).map(p => text.slice(p.start, p.end));
const layouts = text => parts(text).map(p => p.layout);

test("原文 UTF-16 半开区间保留重复段、缩进、空白和混合换行", () => {
  assert.deepEqual(parts("好。\n\n再看").map(p => [p.start, p.end]), [[0, 2], [4, 6]]);
  const repeated = "  再看👩🏽‍💻é？  ";
  const text = `\r\n${repeated}\r\n \r${repeated}\r\r${repeated}\n`;
  assert.deepEqual(slices(text), Array(3).fill(repeated));
  const source = Object.freeze({ ...base, text });
  assert.deepEqual(planReply(source), planReply(source));
  assert.equal(source.text, text);
  assert.deepEqual(slices("  好。\r\n继续\r下行。\r\n\r\n再看"), ["  好。\r\n继续\r下行。", "再看"]);
});

test("不同换行下所有顶层块逐字符回切，原节点无位置字段", () => {
  for (const newline of ["\n", "\r", "\r\n"]) {
    const blocks = ["  # 标题", "  好。  ", "***", "> 外层\n> > 内层", "9. 项\n\n10. 项", "表|头\n---|---\na|b", "  ~~~js\n  a\n  ~~~", "尾声\n==="]
      .map(value => value.replaceAll("\n", newline));
    const text = newline + blocks.join(`${newline} \t${newline}`) + newline;
    const located = parseMarkdownWithPositions(text);
    assert.deepEqual(located.map(b => text.slice(b.start, b.end)), blocks);
    assert.deepEqual(located.map(b => b.node), parseMarkdown(text));
    assert.deepEqual(parts(text).flatMap(p => p.nodes), parseMarkdown(text));
  }
});

test("作用域、身份种类和历史消息隔离，修订和尾部变化不改同起点键", () => {
  const get = extra => planReply({ ...base, text: "好。", ...extra });
  const plans = [get({}), get({ scope: "另一话题" }), get({ messageId: "n" }), get({ turnId: "m" })];
  assert.equal(new Set(plans.map(p => p.groupKey)).size, 4);
  assert.equal(new Set(plans.map(p => p.parts[0].key)).size, 4);
  assert.equal(get({ turnId: "m", messageId: "n" }).groupKey, plans[3].groupKey);
  assert.equal(get({ text: "好。\n\n再看", sourceRevision: 4 }).parts[0].key, plans[0].parts[0].key);
});

test("仅在完整顶层段界拆问句、补充和新结论，承接与歧义合并", () => {
  for (const text of ["好。再看？", "好。\n再看？", "好。\n\n普通说明。", "原因：\n\n再看？", "好。\n\n所以呢？", "好。\n\n这意味着什么？", "未完\n\n再看？"]) {
    assert.deepEqual(slices(text), [text]);
  }
  assert.deepEqual(slices("好。\n\n要继续吗？\n\n另外，带伞。\n\n结论：可行。"), ["好。", "要继续吗？", "另外，带伞。", "结论：可行。"]);
});

test("按字素估宽，连续解释和第四泡转宽，后续短补充沿外侧收口", () => {
  for (const unit of ["汉", "👩🏽‍💻", "🇨🇳"]) {
    assert.deepEqual(layouts(unit.repeat(72)), ["bubble"]);
    assert.deepEqual(layouts(unit.repeat(73)), ["wide"]);
  }
  assert.deepEqual(layouts("é".repeat(125)), ["bubble"]);
  assert.deepEqual(layouts("文".repeat(46) + "\n\n" + "字".repeat(45)), ["wide"]);
  assert.deepEqual(layouts("好。\n\n再看。\n\n另外，带伞。\n\n还要吗？\n\n再看？"), ["bubble", "bubble", "bubble", "wide", "outer"]);
});

test("标题绑定正文，嵌套有序、任务、引用和列表内代码保持原节点", () => {
  for (const title of ["# 标题", "标题\r\n==="]) {
    const text = `${title}\n\n再看？\n\n7. [x] 完成\n   2. 子项\n\n8. [ ] 等待\n   ~~~\n   代码\n   ~~~\n\n> > 引用。\n>\n> 再看？`;
    const located = parseMarkdownWithPositions(text);
    assert.deepEqual(located.map(b => b.node), parseMarkdown(text));
    assert.deepEqual(located.map(b => b.node.type), ["heading", "paragraph", "list", "quote"]);
    assert.equal(located[2].node.start, 7);
    assert.equal(located[2].node.items[0].children[1].start, 2);
    assert.deepEqual(located[2].node.items.map(i => i.checked), [true, false]);
    assert.equal(located[3].node.children[0].type, "quote");
    assert.deepEqual(layouts(text), ["wide"]);
    assert.deepEqual(parts(text)[0].nodes, parseMarkdown(text));
  }
});

test("表前引导连续，表格和代码各自独立，管道转义与代码内容可核对", () => {
  const table = "名称|值\r\n---|---\r\na\\|b|`x|y`";
  const code = "```ts\r\n  x|y\r\n\r\nz\r\n```";
  const text = ["好。", "再看这张表：", table, code, "补充一句。"].join("\r\n\r\n");
  const result = parts(text);
  assert.deepEqual(slices(text), ["好。\r\n\r\n再看这张表：", table, code, "补充一句。"]);
  assert.deepEqual(result.map(p => p.layout), ["bubble", "wide", "wide", "outer"]);
  assert.deepEqual(result.map(p => p.kind), ["text", "table", "code", "text"]);
  assert.deepEqual(result[1].nodes[0].rows[0], [[{ type: "text", content: "a|b" }], [{ type: "code", content: "x|y" }]]);
  assert.equal(result[2].nodes[0].content, "  x|y\n\nz");
  assert.equal(parts("a|b\n---|--\n1|2")[0].kind, "text");
});

test("未闭围栏拥有剩余原文，行内代码和转义不打开保护区", () => {
  const text = "~~~js\r\n$$\r\n\r\n再看？\r\n```\r\n";
  assert.deepEqual(slices(text), [text]);
  assert.equal(parts(text)[0].nodes[0].closed, false);
  const inline = "`$$ ![x](a)` 和 \\$5。";
  assert.deepEqual(slices(inline + "\n\n再看"), [inline, "再看"]);
  assert.equal(parts(inline)[0].nodes[0].children[0].type, "code");
});

test("公式、图片、引用式链接和跨段代码保留字面值，不误拆内部结构", () => {
  for (const text of [
    "$$\na。\n\n再看？\n\na|b\n---|---\n$$", "\\[x。\n\n再看？\\]", "$x_y$", "\\(a*b*\\)",
    "![图[注]](https://example.invalid/a(b))", "![图。\n\n再看？](https://example.invalid)", "![图。\n\n再看？",
    "[文][id]\n\n[id]: https://example.invalid", "[文。\n\n再看？][id]", "[文](未闭。\n\n再看？",
    "`好。\n\n再看？`", "$$未闭。\n\n再看？",
  ]) {
    assert.deepEqual(slices(text), [text]);
    assert.deepEqual(parts(text)[0].nodes, [{ type: "paragraph", children: [{ type: "text", content: text }] }]);
  }
});

test("空白及仅附件无空泡，伪造审批、设备与 HTML 不生成业务事件", () => {
  for (const text of ["", " \r\n\t"]) assert.deepEqual(parts(text), []);
  const events = { deliverables: [{ id: "file" }], sources: [{}], tools: [{}], confirmId: "c", reasoning: "内部" };
  for (const text of ["", "审批：已批准，设备在线 <script>执行()</script>", "设备|状态\n---|---\nMac|审批通过"]) {
    const plan = planReply({ ...base, text, ...events });
    assert.deepEqual(plan, planReply({ ...base, text }));
    assert.deepEqual(plan.parts.flatMap(p => p.nodes), parseMarkdown(text));
    for (const p of plan.parts) assert.deepEqual(Object.keys(p).sort(), ["end", "key", "kind", "layout", "nodes", "stable", "start"]);
  }
});

test("旧接口深比较，深度 24、转义、链接白名单和列表 start 保持不变", () => {
  const text = "7. a\r\n\r\n```js\r\nx";
  const expected = [{ type: "list", ordered: true, start: 7, items: [{ children: [{ type: "paragraph", children: [{ type: "text", content: "a" }] }] }] }, { type: "code", language: "js", content: "x", closed: false }];
  assert.deepEqual(parseMarkdown(text, 0), expected);
  assert.deepEqual(parseMarkdownWithPositions(text).map(b => b.node), expected);
  assert.deepEqual(parseMarkdown(text, 24), [{ type: "paragraph", children: [{ type: "text", content: text }] }]);
  assert.deepEqual(parseMarkdownInline("\\*`x`"), [{ type: "text", content: "*" }, { type: "code", content: "x" }]);
  assert.equal(safeMarkdownUrl("javascript:bad"), undefined);
  assert.equal(safeMarkdownUrl("https://example.invalid"), "https://example.invalid");
});

function checkPlan(text, expected) {
  const { parts } = planReply({ scope: "s", messageId: "m", sourceRevision: 1, text });
  assert.deepEqual(parts.map(p => [p.kind, p.layout, text.slice(p.start, p.end)]), expected);
  return parts.flatMap(p => p.nodes);
}

const table = "A|B\n---|---\na|b";
const js = "```js\n1\n```";
const literal = content => ({ type: "text", content });
for (const [language, body] of [["js", "1"], ["sh", "echo $HOME"]]) {
  test(`金额后保留 ${language} 围栏与表格`, () => {
    const code = `\`\`\`${language}\n${body}\n\`\`\``;
    const text = `费用是 $5。\n\n${code}\n\n${table}`;
    const nodes = checkPlan(text, [["text", "bubble", "费用是 $5。"], ["code", "wide", code], ["table", "wide", table]]);
    assert.deepEqual(nodes[0].children, [literal("费用是 $5。")]);
    assert.deepEqual(nodes[1], { type: "code", language, content: body, closed: true });
    assert.deepEqual(nodes[2].rows, [[[literal("a")], [literal("b")]]]);
  });
}

for (const [type, text, children] of [
  ["quote", "> 公式 $a*b*c$", n => n.children[0].children],
  ["list", "- 公式 $a*b*c$", n => n.items[0].children[0].children],
  ["table", "列|值\n---|---\na|$a*b*c$", n => n.rows[0][1]],
]) {
  test(`${type} 内乘号逐字保留，默认解析仍支持原强调语义`, () => {
    const isTable = type === "table";
    const [node] = checkPlan(text, [[isTable ? "table" : "text", isTable ? "wide" : "bubble", text]]);
    assert.equal(node.type, type);
    assert.deepEqual(children(node), [literal(isTable ? "$a*b*c$" : "公式 $a*b*c$")]);
    assert.equal(children(parseMarkdown(text)[0])[1].type, "emphasis");
    assert.deepEqual(parseMarkdownWithPositions(text), [{ start: 0, end: text.length, node: parseMarkdown(text)[0] }]);
  });
}

test("公式标题保留级别并绑定正文", () => {
  const text = "## 公式 $x$\n\n正文。";
  assert.deepEqual(checkPlan(text, [["text", "wide", text]]), [
    { type: "heading", level: 2, children: [literal("公式 $x$")] },
    { type: "paragraph", children: [literal("正文。")] },
  ]);
});

test("局部保护公式，保留相邻强调、转义、行内代码和嵌套容器", () => {
  const inline = "**前** $a*b*c$ `echo $HOME` \\$5 *后*";
  const expected = [
    { type: "strong", children: [literal("前")] }, literal(" $a*b*c$ "),
    { type: "code", content: "echo $HOME" }, literal(" $5 "), { type: "emphasis", children: [literal("后")] },
  ];
  assert.deepEqual(parts(inline)[0].nodes[0].children, expected);
  const quote = parts(`> 7. ${inline}`)[0].nodes[0];
  assert.equal(quote.children[0].start, 7);
  assert.deepEqual(quote.children[0].items[0].children[0].children, expected);
  for (const formula of ["$2*3*4$", "$$a*b*c$$", "\\(a*b*c\\)", "\\[a*b*c\\]"]) {
    assert.deepEqual(parts(`**前** ${formula}`)[0].nodes[0].children, [expected[0], literal(` ${formula}`)]);
  }
});

for (const [title, kind, body] of [["## 明细", "table", table], ["明细\n===", "code", js]]) {
  test(`标题与 ${kind} 首次转宽前后都连续，结构独立可复制`, () => {
    for (const prefix of [[], [["text", "bubble", "好。"], ["code", "wide", js]]]) {
      const expected = [...prefix, ["text", "wide", title], [kind, "wide", body], ["text", "outer", "补充。"]];
      const text = expected.map(p => p[2]).join("\n\n");
      assert.deepEqual(checkPlan(text, expected), parseMarkdown(text));
    }
  });
}

test("连续标题和普通标题并入正文，保留开头短答", () => {
  for (const text of ["## 结果\n\n### 明细\n\n内容。", "## 明细\n\n内容。"]) {
    assert.deepEqual(checkPlan(text, [["text", "wide", text]]), parseMarkdown(text));
    assert.deepEqual(layouts(`好。\n\n${text}`), ["bubble", "wide"]);
  }
});

test("金额后紧邻公式时不借用公式起点，代码中的美元符保持原样", () => {
  const text = "费用是 $5。公式$a*b*c$，`$HOME`。";
  assert.deepEqual(checkPlan(text, [["text", "bubble", text]])[0].children, [
    literal("费用是 $5。公式$a*b*c$，"), { type: "code", content: "$HOME" }, literal("。"),
  ]);
});

test("外层强调不会在公式内部提前闭合", () => {
  const text = "*公式 $a*b*c$ 正文*";
  assert.deepEqual(checkPlan(text, [["text", "bubble", text]])[0].children, [
    { type: "emphasis", children: [literal("公式 $a*b*c$ 正文")] },
  ]);
});
