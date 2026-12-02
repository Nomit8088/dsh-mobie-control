import assert from "node:assert/strict";
import test from "node:test";

import { botModelName, botModelOption, botModelSelection } from "../src/ui/codex/bot-model-name.ts";

test("botModelName shows the last segment and keeps the vendor prefix as provider", () => {
  assert.deepEqual(botModelName("magpie/codex/gpt-6.2-sol"), { name: "gpt-6.2-sol", provider: "magpie/codex" });
  assert.deepEqual(botModelName("magpie/workbuddy/deepseek-v4.1-flash"), { name: "deepseek-v4.1-flash", provider: "magpie/workbuddy" });
  assert.deepEqual(botModelName("ollama/qwen3:8b"), { name: "qwen3:8b", provider: "ollama" });
});

test("botModelName falls back to the whole id when there is no usable prefix", () => {
  assert.deepEqual(botModelName("deepseek-chat"), { name: "deepseek-chat", provider: "" });
  assert.deepEqual(botModelName("/leading"), { name: "/leading", provider: "" });
  assert.deepEqual(botModelName("trailing/"), { name: "trailing/", provider: "" });
  assert.deepEqual(botModelName(""), { name: "", provider: "" });
});

test("botModelOption keeps the full id as the value and attaches efforts only when present", () => {
  assert.deepEqual(botModelOption("magpie/codex/gpt-6.2-sol", ["low", "high"]), {
    id: "magpie/codex/gpt-6.2-sol", provider: "magpie/codex", model: "magpie/codex/gpt-6.2-sol", label: "gpt-6.2-sol",
    reasoningEfforts: ["low", "high"],
  });
  assert.equal("reasoningEfforts" in botModelOption("ollama/qwen3:8b", []), false);
  assert.equal("reasoningEfforts" in botModelOption("ollama/qwen3:8b"), false);
});

test("botModelSelection matches the option's provider and model pair", () => {
  const option = botModelOption("magpie/codex/gpt-6.2-sol", ["high"]);
  const selection = botModelSelection("magpie/codex/gpt-6.2-sol", "high");
  assert.equal(selection.provider, option.provider);
  assert.equal(selection.model, option.model);
  assert.equal(selection.reasoningEffort, "high");
  assert.equal("reasoningEffort" in botModelSelection("magpie/codex/gpt-6.2-sol", null), false);
});
