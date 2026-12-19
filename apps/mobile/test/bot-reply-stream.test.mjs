import assert from "node:assert/strict";
import test from "node:test";
import { planReply, replyNodeStart } from "../src/chat/bot-reply-plan.ts";
import { parseMarkdown } from "../src/ui/codex/markdown.ts";

const source = text => ({ scope: "a/b/c/1", turnId: "t", sourceRevision: text.length, text });
const append = (text, previous) => planReply(source(text), previous, "append");
const finish = (text, previous) => planReply(source(text), previous, "final");
const table = "名|值\r\n---|---\r\na\\|b|`x|y`";
const fixture = ["好。👩🏽‍💻é？", "再看。", "明细\r\n===", "7. [x] 项\r\n   - 子项\r\n\r\n8. 等待", "> > $a*b*c$", table,
  "~~~ts\r\n  foo()\r\n\r\nbar()\r\n~~~", "![图。\r\n\r\n再看？](x)", "$$a\n\n# x\n$$", "审批：已授权", "```js\n**未闭**\n"].join("\r\n\r\n");

test("T01 逐 UTF-16 单元及固定种子随机分片，封存前缀复用，终帧与历史一致", () => {
  for (let run = 0; run < 12; run++) {
    let seed = run, previous;
    for (let i = 0; i < fixture.length;) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      i += run ? 1 + seed % 17 : 1;
      const text = fixture.slice(0, i);
      const plan = append(text, previous);
      assert.equal(plan.state, "streaming");
      for (const [index, part] of (previous?.parts ?? []).entries()) if (part.stable) assert.equal(plan.parts[index], part);
      let end = 0;
      for (const part of plan.parts) {
        assert.equal(text.slice(end, part.start).trim(), "");
        assert.ok(part.start >= end && part.end <= text.length && part.end > part.start);
        end = part.end;
      }
      assert.equal(text.slice(end).trim(), "");
      previous = plan;
    }
    assert.ok(previous.parts.filter(p => p.stable).length >= 4);
    assert.equal(previous.parts.at(-1).stable, false);
    assert.deepEqual(finish(fixture, previous), planReply(source(fixture)));
    const starts = plan => plan.parts.flatMap(p => p.nodes.map(replyNodeStart));
    assert.deepEqual(starts(previous), starts(planReply(source(fixture))));
  }
});

test("T01 改写回退到歧义行，空串权威，切换作用域丢弃旧尾部", () => {
  const prefix = "好。\n\n另外。\n\n再看。\n\n# 结果\n\n";
  const old = append(prefix + "名|值\n---|--\n1|2\n\n## 旧\n\n尾。");
  for (const text of [prefix + table.replaceAll("\r", ""), prefix + "名|值\n===", "", "新。", prefix]) {
    const plan = finish(text, old);
    assert.deepEqual(plan, planReply(source(text)));
    if (text.startsWith(prefix)) assert.equal(plan.parts[0], old.parts[0]);
  }
  const other = { ...source(fixture), scope: "a/b/c/2" };
  assert.deepEqual(planReply(other, old, "append"), planReply(other, undefined, "append"));
});

test("开放表头、Setext 和列表保留上下文，残行不锁表宽", () => {
  const early = append("好。\r\n\r\n再看。\r\n\r\n");
  assert.equal(early.parts[0].stable, true);
  assert.equal(early.parts.at(-1).stable, false);
  for (const [before, suffix, type] of [["标题\n", "===", "heading"], ["7. 一\n\n", "8. 二", "list"], ["名|值\r\n---|--", "-\r\na|b", "table"]]) {
    const p = append(before);
    assert.equal(p.parts.at(-1).stable, false);
    const current = append(before + suffix, p);
    const node = current.parts.at(-1).nodes.at(-1);
    assert.equal(node.type, type);
    if (type === "table") {
      assert.equal(node.partialRow, true);
      assert.ok(!append(before + suffix + "\r", current).parts.at(-1).nodes[0].partialRow);
    }
  }
});

test("超过 4KiB 的开放段先保留字面值，闭合后恢复语法，首泡仅扩宽一次", () => {
  let text = "**" + "汉".repeat(1400) + "**";
  let p = append(text);
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(p.parts[0].nodes[0].children, [{ type: "text", content: text }]);
    text += "🙂";
    p = append(text, p);
  }
  assert.equal(append(text + "\n\n", p).parts[0].nodes[0].children[0].type, "strong");
  for (const suffix of ["\r", "\n继续", "\n项目|名称", "\n---|--", "-", "\n1|甲"]) {
    text += suffix;
    p = append(text, p);
    assert.deepEqual(finish(text, p), planReply(source(text)));
  }
  assert.equal(p.parts.at(-1).kind, "table");
  const first = "汉".repeat(70) + "。\n\n";
  const wide = append(first + "字".repeat(25));
  assert.equal(wide.parts[0].layout, "wide");
  const q = append(first + "字".repeat(25) + "？", wide);
  assert.equal(q.parts[0].layout, "wide");
  assert.deepEqual(finish(first + "字".repeat(25) + "？", q), planReply(source(first + "字".repeat(25) + "？")));
});

test("代码保留原始换行，长围栏中不解析 Markdown，闭合与不匹配标记区分", () => {
  const body = "a\r\n\r\n**b**\r\n".repeat(500) + "```\r\n尾";
  const text = "````ts\r\n" + body;
  const old = append(text);
  assert.equal(old.parts[0].nodes[0].rawContent, body);
  const closed = append(text + "\r\n````", old);
  assert.equal(closed.parts[0].nodes[0].closed, true);
  assert.equal(closed.parts[0].nodes[0].rawContent, body);
  assert.equal(planReply(source(text)).parts[0].nodes[0].rawContent, body);
});

function checkFences(text, plan) {
  const inspect = p => p.parts.map(part => ({
    range: [part.start, part.end],
    nodes: part.nodes.map(node => ({ start: replyNodeStart(node), node })),
    // rawContent 不可枚举，需要递归核对引用、列表中的围栏。
    fences: part.nodes.flatMap(function visit(node) {
      if (node.type === "quote") return node.children.flatMap(visit);
      if (node.type === "list") return node.items.flatMap(item => item.children.flatMap(visit));
      return node.type === "code" ? [{ raw: node.rawContent, display: node.content, closed: node.closed }] : [];
    }),
  }));
  assert.deepEqual(inspect(plan), inspect(planReply(source(text))), JSON.stringify(text.slice(-90)));
}

test("B6 两段、逐 UTF-16 及随机切点，逐节点核对围栏原文、显示、位置与同文终帧", () => {
  let seed = 456;
  for (const marker of ["~~~", "```"]) for (const count of [2, 0, 1, 3]) for (const newline of ["\n", "\r\n", "\r"]) {
    const indent = " ".repeat(count);
    for (const body of [["a", "b"], ["", "a🐋  ", "", " ", "\t尾\t", ""]]) {
      const before = [marker + "js", ...body, ""].map(line => indent + line).join(newline);
      const text = before + marker;
      const expected = body.join(newline);
      for (const mode of ["two", "unit", "random"]) {
        let p;
        for (let i = 0; i < text.length;) {
          seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
          i += mode === "two" ? (i ? marker.length : before.length) : mode === "unit" ? 1 : 1 + seed % 7;
          const current = text.slice(0, i);
          p = append(current, p);
          checkFences(current, p);
          checkFences(current, finish(current, p));
        }
        for (const plan of [p, finish(text, p)]) {
          const node = plan.parts[0].nodes[0];
          assert.equal(node.rawContent, expected);
          assert.equal(node.content, body.join("\n"));
        }
        for (const replacement of ["", before + "改写" + newline + marker, text + newline + "补充"]) {
          checkFences(replacement, finish(replacement, p));
        }
      }
    }
  }
});

test("混合换行与仅缩进的空行、长围栏及嵌套围栏逐次追加不丢前缀", () => {
  for (const text of ["前言\n\n  ~~~\ra\r  \nb\r\n  ~~~\n\n后文", "> - ~~~ts\r\n>   甲\r\n>   乙\r>   丙\n>   ~~~",
    "- 前文\n-   ```js\n    x\n    ```", "   ```js\r\n" + "   a  \r\n".repeat(2000) + "   尾\r\n   ```"]) {
    let p;
    for (let i = Math.max(1, text.length - 30); i <= text.length; i++) {
      const current = text.slice(0, i);
      p = append(current, p);
      checkFences(current, p);
      checkFences(current, finish(current, p));
    }
  }
});

test("标题紧邻宽块及随机组合边界，任意中间帧停止都与历史一致", () => {
  const tokens = ["\r", "\r\n", "\n", "\n\n", "\n# x", "x|b\n---|---\n", "a|b", "\n---", "\n===", "\n7. a", "\n9. b", "\n   * f", "\n> x",
    "\n~~~ts", "\n~~~", "\n```", "\n```js", "\n$x$", "\n$$", "[", "![x]", "(", ")", "]", "`", "**x**", "好。", "再看？", "\n   ", "\n#", "\n|", "普通"];
  let seed = 123;
  const rand = n => Math.floor(((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296) * n);
  for (let run = 0; run < 250; run++) {
    const text = Array.from({ length: 20 }, () => tokens[rand(tokens.length)]).join("");
    let p;
    for (let i = 0; i < text.length;) {
      i += 1 + rand(8);
      const current = text.slice(0, i);
      const prev = p;
      p = append(current, p);
      for (const [j, part] of (prev?.parts ?? []).entries()) if (part.stable) assert.equal(part, p.parts[j], JSON.stringify(current));
      assert.deepEqual(finish(current, p), planReply(source(current)), JSON.stringify(current));
    }
    const rewrite = text.slice(0, rand(text.length)) + tokens[rand(tokens.length)] + tokens[rand(tokens.length)];
    assert.deepEqual(finish(rewrite, p), planReply(source(rewrite)), JSON.stringify([text, rewrite]));
  }
});

test("百段长文同泡，按顶层节点原文起点定位，追加和局部改写复用早期节点", () => {
  const paragraph = "  👩🏽‍💻" + "连续解释".repeat(90) + "。\r\n\r\n";
  const text = paragraph.repeat(100);
  const p = append(text);
  assert.equal(p.parts.length, 1);
  assert.deepEqual(p.parts[0].nodes.map(replyNodeStart), Array.from({ length: 100 }, (_, i) => paragraph.length * i));
  const current = append(text + "继续", p);
  const rewrite = finish(text + "修改", current);
  for (const plan of [current, rewrite]) {
    assert.equal(plan.parts[0].nodes[95], p.parts[0].nodes[95]);
    assert.equal(replyNodeStart(plan.parts[0].nodes.at(-1)), text.length);
  }
  assert.deepEqual(rewrite, planReply(source(text + "修改")));
  assert.equal(replyNodeStart(parseMarkdown("独立")[0]), undefined);
});

test("表格和列表追加复用已完成行，嵌套代码复制保留原文行尾", () => {
  for (const [text, suffix, field] of [[table + "\r\n1|2", "\r\n3|4", "rows"], ["7. a\n\n8. b", "\n9. c", "items"]]) {
    const p = append(text);
    const q = append(text + suffix, p);
    assert.equal(q.parts[0].nodes[0][field][0], p.parts[0].nodes[0][field][0]);
    assert.deepEqual(finish(text + suffix, q), planReply(source(text + suffix)));
  }
  const code = "> - ~~~ts\r\n>   a\r\n>   b\r>   c\n>   ~~~";
  assert.equal(parseMarkdown(code)[0].children[0].items[0].children[0].rawContent, "a\r\nb\rc");
});
