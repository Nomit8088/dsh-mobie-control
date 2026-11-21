import assert from "node:assert/strict";
import test from "node:test";

import { summarizeToolArgs, toolGroupSummary } from "../src/ui/codex/tool-presentation.ts";

test("tool pill summarizes a relevant argument on one bounded line", () => {
  assert.equal(summarizeToolArgs(JSON.stringify({ path: "/tmp/example", command: "git status\n git diff" })), "command: git status git diff");
  assert.equal(summarizeToolArgs('{"file_path":"apps/mobile/src/App.tsx"}'), "file_path: apps/mobile/src/App.tsx");
  assert.equal(summarizeToolArgs("first line\nsecond line"), "first line");
  assert.equal(summarizeToolArgs("x".repeat(60)), "x".repeat(49) + "…");
  assert.equal(summarizeToolArgs(), "");
});

test("collapsed tool group shows pending and failed calls with completed calls", () => {
  const items = [
    { toolName: "pwsh", status: "done" },
    { toolName: "pwsh", status: "error" },
    { toolName: "read", status: "running" },
    { toolName: "read", status: "done" },
  ];
  assert.deepEqual(toolGroupSummary(items), {
    running: 1, errors: 1, done: 2, names: "pwsh · read", status: "1 项执行中 · 1 项失败 · 2 项完成",
  });
});
