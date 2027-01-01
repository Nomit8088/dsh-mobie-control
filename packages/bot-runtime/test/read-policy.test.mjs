import assert from "node:assert/strict";
import test from "node:test";
import { readToolExclusion, validateBotRuntimeConfig, workFollowEnabled } from "../lib/config.js";
import { BotModelCatalogManager } from "../lib/model-catalog.js";

const id = "mock/script";
const config = overrides => validateBotRuntimeConfig({
  nodeId: `bn_${"1".repeat(32)}`, platformId: "plat_test", platformOrigin: "https://platform.example.com",
  dataDir: "/tmp/cetus-unused", models: [{ id }], providers: { mock: { providerId: "mock" } }, ...overrides,
});
const exclusion = (settings, model = id) => readToolExclusion(settings, model, new BotModelCatalogManager({ config: settings, env: {} }));

test("managed reads and follow-up default on without any trial, bot or model list", () => {
  assert.equal(exclusion(config()), undefined);
  for (const api of [undefined, "chat", "responses"]) {
    for (const readToolTrial of [undefined, {}, { enabled: true }, { botIds: ["another_bot"] }]) {
      const settings = config({ providers: { mock: { providerId: "mock", api } }, readToolTrial });
      assert.equal(exclusion(settings), undefined);
      assert.equal(workFollowEnabled(settings), true);
    }
  }
  const followOff = config({ readToolTrial: { workFollow: false } });
  assert.equal(exclusion(followOff), undefined);
  assert.equal(workFollowEnabled(followOff), false);
  const off = config({ readToolTrial: { enabled: false, workFollow: true, botIds: [] } });
  assert.equal(exclusion(off), "off");
  assert.equal(workFollowEnabled(off), false);
});

test("legacy adapter and model declarations only narrow the live catalog", () => {
  const policy = { enabled: true, botIds: ["another_bot"], adapters: ["chat"], toolModels: [id] };
  const check = change => exclusion(config({ readToolTrial: { ...policy, ...change }, models: [{ id, supportsTools: true }] }));
  assert.equal(check({}), undefined);
  for (const adapters of [[], ["responses"]]) assert.equal(check({ adapters }), "adapter");
  for (const toolModels of [[], ["other/script"], ["mock/script-alt"]]) assert.equal(check({ toolModels }), "model");
  assert.equal(exclusion(config({ readToolTrial: policy, models: [] })), "model");
  assert.equal(exclusion(config({ readToolTrial: policy, models: [{ id, supportsTools: false }] })), "model");
  for (const providers of [undefined, {}, { mock: { providerId: "mock", exposeToGateway: false } },
    { mock: { providerId: "mock", api: "unknown" } }]) {
    assert.equal(exclusion(config({ providers, readToolTrial: policy })), "adapter");
  }
  for (const model of ["constructor/script", "mock/", "mock"]) {
    assert.equal(exclusion(config({ models: [{ id: model }] }), model), "adapter");
  }
});

test("local tool overrides update atomically without changing the Gateway projection", async () => {
  const settings = config({ models: [{ id, supportsTools: false }], providers: { mock: {
    providerId: "mock", discoverModels: true, baseUrl: "https://mock.example.com/v1",
  } } });
  const catalog = new BotModelCatalogManager({ config: settings, env: {}, fetch: async () => Response.json({ data: [{ id: "script" }] }) });
  const check = () => readToolExclusion(settings, id, catalog);
  assert.equal(check(), "model");
  assert.equal(readToolExclusion(settings, id, { hasModel: () => true }), "model");
  await catalog.refreshNow();
  assert.equal(check(), "model");
  const digest = catalog.getDigest();
  assert.equal(Object.hasOwn(catalog.getModel(id), "supportsTools"), false);
  assert.throws(() => catalog.replaceStaticModels([{ id, supportsTools: "false" }]), { code: "protocol/args-invalid" });
  assert.equal(check(), "model");
  catalog.replaceStaticModels([{ id, supportsTools: true }]);
  assert.equal(check(), undefined);
  catalog.replaceStaticModels([{ id, supportsTools: false }]);
  assert.equal(check(), "model");
  catalog.replaceStaticModels(undefined);
  assert.equal(check(), undefined);
  assert.equal(catalog.getDigest(), digest);
});

test("malformed opt-outs and legacy lists cannot silently activate managed reads", () => {
  for (const readToolTrial of [null, [], { enabled: 0 }, { workFollow: "false" }, { botIds: [] }, { botIds: ["*"] },
    { toolModels: [id, id] }, { toolModels: ["local-review/key"] }, { adapters: ["bad"] }, { groups: true }]) {
    assert.throws(() => config({ readToolTrial }), { code: "protocol/args-invalid" });
  }
  assert.throws(() => config({ models: [{ id, supportsTools: 0 }] }), { code: "protocol/args-invalid" });
});
