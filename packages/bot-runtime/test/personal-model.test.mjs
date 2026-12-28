import assert from "node:assert/strict";
import test from "node:test";
import { parsePersonalModel, inspectPersonalModels } from "../src/personal-model.ts";

const local = { name: "我的助手", providerId: "ollama", baseUrl: "http://127.0.0.1:11434/v1",
  allowedModels: ["ollama/chat", "ollama/local"], defaultModel: "ollama/chat" };
const invalid = { code: "protocol/args-invalid" };

test("personal configuration is explicit, exact and bounded by the shared account limits", () => {
  const parsed = parsePersonalModel(local);
  assert.deepEqual(parsed, { ...local, maxDailyTokens: 200000, maxDailyTurns: 100 });
  assert.notEqual(parsed.allowedModels, local.allowedModels);
  assert.equal(parsePersonalModel({ ...local, baseUrl: "http://[::1]:8080/v1", maxDailyTurns: 1 }).maxDailyTurns, 1);
  let read = false;
  assert.throws(() => parsePersonalModel({ ...local, get apiKeyEnv() { read = true; } }), invalid);
  assert.equal(read, false);
  for (const patch of [{ apiKey: "never-persist" }, { apiKeyEnv: "bad name" }, { headers: {} }, { mode: "managed" },
    { providerId: "other" }, { allowedModels: [] }, { allowedModels: ["ollama/chat", "ollama/chat"] },
    { allowedModels: ["ollama/chat", "ollama/*"] }, { allowedModels: ["ollama/chat", "local-review/private"] },
    { defaultModel: "ollama/unknown" }, { name: "bad\nname" }, { maxDailyTurns: 0 }, { maxDailyTokens: 1_000_000_001 },
    { maxDailyTurns: 100001 }, { maxDailyTokens: 1.1 }]) {
    assert.throws(() => parsePersonalModel({ ...local, ...patch }), invalid);
  }
  for (const baseUrl of ["http://127.1/v1", "http://2130706433/v1", "http://10.0.0.2/v1", "http://example.org/v1",
    "http://localhost:0/v1", "https://user:pass@example.org/v1", "https://example.org/v1?redirect=x", "https://example.org/v1#",
    "https://example.org/../v1", "https://example.org/v1%2fsecret", "file:///v1", "https://example.org\\v1"]) {
    assert.throws(() => parsePersonalModel({ ...local, baseUrl, apiKeyEnv: "TEST_ONLY" }), invalid);
  }
});

test("GET checks only the chosen OpenAI directory and never borrows implicit managed credentials", async () => {
  const config = parsePersonalModel(local);
  const requests = [];
  const request = async (url, options) => {
    requests.push({ url: String(url), method: options.method, redirect: options.redirect, headers: new Headers(options.headers) });
    return Response.json({ data: [{ id: "local" }, { id: "hidden" }, { id: "chat" }, { id: "chat" }] });
  };
  const result = await inspectPersonalModels(config, request, { OLLAMA_API_KEY: "managed-secret" });
  assert.deepEqual(result.models, local.allowedModels);
  assert.equal(requests[0].headers.has("authorization"), false);
  const cloud = parsePersonalModel({ ...local, baseUrl: "https://api.example.org/v1", apiKeyEnv: "EXPLICIT_KEY" });
  await assert.rejects(inspectPersonalModels(cloud, request, {}), { code: "authority/unavailable" });
  assert.equal(requests.length, 1);
  await inspectPersonalModels(cloud, request, { EXPLICIT_KEY: "model-test-secret" });
  assert.equal(requests[1].headers.get("authorization"), "Bearer model-test-secret");
  assert.deepEqual(requests.map(({ url, method, redirect }) => [url, method, redirect]), [
    ["http://127.0.0.1:11434/v1/models", "GET", "error"], ["https://api.example.org/v1/models", "GET", "error"],
  ]);
});

test("missing defaults, redirects, oversized catalogs and provider exceptions fail without leaking their text", async () => {
  const config = parsePersonalModel(local);
  await assert.rejects(inspectPersonalModels(config, async () => Response.json({ data: [{ id: "local" }] })),
    { code: "turn/model-not-allowed" });
  const imageOnly = async () => Response.json({ data: [{ id: "chat", modalities: { input: ["text"], output: ["image"] } }] });
  await assert.rejects(inspectPersonalModels(config, imageOnly), { code: "turn/model-not-allowed" });
  for (const request of [async () => { throw new Error("sensitive provider message"); },
    async () => Response.redirect("https://unrelated.example.org"), async () => new Response("not-json"),
    async () => Response.json({ data: [{ id: "chat" }], padding: "x".repeat(2 * 1024 * 1024) })]) {
    await assert.rejects(inspectPersonalModels(config, request), error => error.code === "authority/unavailable"
      && error.message === error.code && !error.cause);
  }
});
