import test from "node:test";
import assert from "node:assert/strict";
import { createCompatibleModel, createModelSettings, normalizeModelConfig, DEFAULT_MODEL_CONFIG, MODEL_CONFIG_SETTING } from "../src/agent/models.ts";
import { DEEPSEEK_API_KEY_SETTING } from "../src/agent/deepseek.ts";
import { runAgentTurn } from "../src/agent/loop.ts";
import { T0_SKILLS } from "../src/agent/skills.ts";

function memory(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, get: async (key) => values.get(key) ?? null, set: async (key, value) => { values.set(key, value); }, delete: async (key) => { values.delete(key); }, keys: async () => [...values.keys()] };
}
const request = { messages: [{ role: "user", content: "你好" }], tools: [] };
const custom = { source: "custom", protocol: "openai-chat", baseUrl: "https://models.example/v1", model: "my-model" };
const ok = (body) => new Response(JSON.stringify(body), { status: 200 });

test("new installs default to account login without an API key", async () => {
  assert.deepEqual(await createModelSettings(memory()).get(), { ...DEFAULT_MODEL_CONFIG, hasApiKey: false });
});
test("legacy keys preserve API-key mode and never project the secret", async () => {
  const settings = await createModelSettings(memory({ [DEEPSEEK_API_KEY_SETTING]: "secret-key" })).get();
  assert.equal(settings.source, "deepseek");
  assert.equal(settings.hasApiKey, true);
  assert.equal(JSON.stringify(settings).includes("secret-key"), false);
});
test("custom settings and secrets persist separately; switching to account cannot reuse a key", async () => {
  const store = memory();
  const models = createModelSettings(store);
  await models.save(custom, "custom-secret");
  assert.equal((await models.get()).hasApiKey, true);
  assert.equal(store.values.get(MODEL_CONFIG_SETTING).includes("custom-secret"), false);
  await models.save(DEFAULT_MODEL_CONFIG);
  assert.equal((await models.get()).hasApiKey, false);
  assert.equal(await models.key(DEFAULT_MODEL_CONFIG), null);
});
test("changing a custom destination requires a newly supplied key", async () => {
  const models = createModelSettings(memory());
  await models.save(custom, "old-key");
  await assert.rejects(models.save({ ...custom, baseUrl: "https://other.example/v1" }), /重新输入/);
  assert.equal((await models.get()).baseUrl, custom.baseUrl);
  await models.save({ ...custom, baseUrl: "https://other.example/v1" }, "new-key");
  assert.equal(await models.key(await models.get()), "new-key");
});
test("failed destination save cannot replace the old service credential", async () => {
  const store = memory();
  const models = createModelSettings(store);
  await models.save(custom, "old-service-key");
  const set = store.set;
  store.set = async (key, value) => {
    if (key === MODEL_CONFIG_SETTING) throw new Error("storage unavailable");
    return set(key, value);
  };
  await assert.rejects(models.save({ ...custom, baseUrl: "https://other.example/v1" }, "new-service-key"));
  const previous = await models.get();
  assert.equal(previous.baseUrl, custom.baseUrl);
  assert.equal(await models.key(previous), "old-service-key");
});
test("custom endpoint rejects plain HTTP, embedded passwords, queries and fragments", () => {
  for (const baseUrl of ["http://models.example", "https://me:pass@models.example", "https://models.example?token=x", "https://models.example#frag"]) {
    assert.throws(() => normalizeModelConfig({ ...custom, baseUrl }));
  }
});
test("account source ignores injected custom origin and protocol", async () => {
  const captures = [];
  const model = createCompatibleModel({
    config: { ...custom, source: "account" }, credential: "account-secret",
    fetchImpl: async (url, init) => { captures.push({ url, init }); return ok({ content: [{ type: "text", text: "hi" }] }); },
  });
  assert.equal((await model(request)).text, "hi");
  assert.equal(captures[0].url, "https://api.deepseek.com/anthropic/v1/messages");
  assert.equal(captures[0].init.headers["x-dsh-auth-token"], "account-secret");
  assert.equal(captures[0].init.headers.authorization, undefined);
  assert.equal(captures[0].init.redirect, "error");
  assert.deepEqual(JSON.parse(captures[0].init.body).thinking, { type: "disabled" });
});
test("custom OpenAI transport sends only its own Bearer key and omits DeepSeek options", async () => {
  let captured;
  const model = createCompatibleModel({ config: custom, credential: "custom-secret", fetchImpl: async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return ok({ choices: [{ message: { content: "hello" } }] });
  } });
  assert.equal((await model(request)).text, "hello");
  assert.equal(captured.url, "https://models.example/v1/chat/completions");
  assert.equal(captured.init.headers.authorization, "Bearer custom-secret");
  assert.equal(captured.init.headers["x-dsh-auth-token"], undefined);
  assert.equal(captured.body.reasoning_effort, undefined);
  assert.equal(captured.body.thinking, undefined);
});
test("Anthropic custom base v1 is not duplicated and uses its own key header", async () => {
  const model = createCompatibleModel({ config: { ...custom, protocol: "anthropic" }, credential: "my-key", fetchImpl: async (url, init) => {
    assert.equal(url, "https://models.example/v1/messages");
    assert.equal(init.headers["x-api-key"], "my-key");
    assert.equal(init.headers["x-dsh-auth-token"], undefined);
    return ok({ content: [{ type: "text", text: "ok" }] });
  } });
  assert.equal((await model(request)).text, "ok");
});
test("account Anthropic tool cycle keeps tool-use IDs and groups parallel results", async () => {
  const bodies = [];
  const model = createCompatibleModel({ config: DEFAULT_MODEL_CONFIG, credential: "account-secret", fetchImpl: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1 ? ok({ content: [
      { type: "tool_use", id: "tool-a", name: "photos.recent", input: { limit: 1 } },
      { type: "tool_use", id: "tool-b", name: "photos.recent", input: { limit: 2 } },
    ] }) : ok({ content: [{ type: "text", text: "找到了" }] });
  } });
  const result = await runAgentTurn({ input: "找照片", skills: T0_SKILLS, context: { mediaRecent: async () => [{ id: 1 }], now: Date.now }, callModel: model });
  assert.equal(result.text, "找到了");
  assert.equal(result.toolCalls, 2);
  assert.equal(bodies[0].tools[0].input_schema.type, "object");
  const [assistant, results] = bodies[1].messages.slice(-2);
  assert.equal(assistant.role, "assistant");
  assert.deepEqual(assistant.content.map((block) => block.id), ["tool-a", "tool-b"]);
  assert.equal(results.role, "user");
  assert.deepEqual(results.content.map((block) => block.tool_use_id), ["tool-a", "tool-b"]);
});
test("401 invalidates the captured account token and response bodies never leak", async () => {
  let rejected = 0;
  const model = createCompatibleModel({ config: DEFAULT_MODEL_CONFIG, credential: "secret", onUnauthorized: async () => { rejected++; }, fetchImpl: async () => new Response("sensitive raw response", { status: 401 }) });
  await assert.rejects(model(request), (error) => /认证已失效/.test(error.message) && !error.message.includes("sensitive"));
  assert.equal(rejected, 1);
});
test("network errors and malformed responses expose no server content", async () => {
  const bad = createCompatibleModel({ config: custom, credential: "secret", fetchImpl: async () => ok({ user_token: "secret" }) });
  await assert.rejects(bad(request), /无效的 Chat 响应/);
  const network = createCompatibleModel({ config: custom, credential: "secret", fetchImpl: async () => { throw new Error("private URL token"); } });
  await assert.rejects(network(request), (error) => !error.message.includes("private URL token"));
});
