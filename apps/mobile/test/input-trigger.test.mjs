import assert from "node:assert/strict";
import test from "node:test";
import { inputTrigger, rankInputCandidates, replaceTrigger } from "../src/chat/input-trigger.ts";

function atEnd(value) {
  return inputTrigger(value, { start: value.length, end: value.length });
}

test("composer triggers follow DSH draft boundaries", () => {
  for (const value of ["源码/app", "name@example.com", "https://example.org/app", "git@host", "中文@文件", "文字（@file", "a_/compact"]) {
    assert.equal(atEnd(value), null, value);
  }
  assert.deepEqual(atEnd("/com"), { mark: "/", query: "com", quoted: false, leading: true, start: 0, end: 4 });
  assert.equal(atEnd("请试（/com")?.mark, "/");
  assert.equal(atEnd("请试（/com")?.leading, false);
  assert.equal(atEnd("请看\n@file")?.query, "file");
  assert.equal(atEnd('请看 @"发布 计划')?.query, "发布 计划");
  assert.equal(atEnd('请看 @"发布 计划')?.quoted, true);
  assert.equal(inputTrigger("/compact", { start: 2, end: 4 }), null);
});

test("candidate insertion keeps the draft on both sides of the cursor", () => {
  const value = "请读 @REA 并汇总";
  const hit = inputTrigger(value, { start: 7, end: 7 });
  assert.equal(replaceTrigger(value, hit, "@README.md"), "请读 @README.md 并汇总");
  assert.deepEqual(rankInputCandidates([{ name: "office-docx" }, { name: "dsh-doc" }, { name: "docs" }], "doc")
    .map(item => item.name), ["docs", "office-docx", "dsh-doc"]);
});
