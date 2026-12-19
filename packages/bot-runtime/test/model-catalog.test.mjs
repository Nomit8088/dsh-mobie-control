import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { BotModelCatalogManager } from "../lib/model-catalog.js";

describe("BotModelCatalogManager (static models + Magpie /v1/models auto-discovery)", () => {
  const baseConfig = {
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    platformId: "plat_test",
    platformOrigin: "https://platform.example.com",
    dataDir: "/tmp/cetus-model-catalog-unused",
  };

  test("discovers Magpie /v1/models, applies include/exclude globs, enriches static metadata, and strips secrets", async () => {
    const requests = [];
    const config = validateBotRuntimeConfig({
      ...baseConfig,
      providers: {
        magpie: {
          providerId: "magpie",
          baseUrl: "https://magpie.example.com/v1",
          apiKey: "sk-magpie-secret-key",
          discoverModels: true,
          includeModels: ["gpt-*", "claude-*"],
          excludeModels: ["*-deprecated"],
        },
      },
      models: [
        {
          id: "magpie/gpt-5",
          displayName: "GPT-5 Vision",
          inputModalities: ["text", "image"],
          reasoningEfforts: ["low", "medium", "high"],
        },
        {
          id: "ollama/qwen3:8b",
          displayName: "Local Qwen3",
          inputModalities: ["text"],
        },
      ],
    });

    const changedSnapshots = [];
    const catalog = new BotModelCatalogManager({
      config,
      fetch: async (url, init) => {
        requests.push({ url: String(url), headers: init?.headers });
        return new Response(
          JSON.stringify({
            object: "list",
            data: [
              { id: "gpt-5", object: "model" },
              { id: "claude-sonnet-4", display_name: "Claude Sonnet 4" },
              { id: "gpt-4-deprecated", object: "model" },
              { id: "whisper-1", object: "model" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      onChanged: models => changedSnapshots.push(models),
    });

    // Before refresh, only static models exist
    assert.deepEqual(catalog.listModels().map(m => m.id), ["magpie/gpt-5", "ollama/qwen3:8b"]);
    assert.equal(catalog.supportsImages("magpie/gpt-5"), true);

    const models = await catalog.refreshNow();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://magpie.example.com/v1/models");
    assert.equal(requests[0].headers.Authorization, "Bearer sk-magpie-secret-key");

    assert.deepEqual(
      models.map(m => ({ id: m.id, source: m.source, displayName: m.displayName })),
      [
        { id: "magpie/claude-sonnet-4", source: "discovered", displayName: "Claude Sonnet 4" },
        { id: "magpie/gpt-5", source: "discovered", displayName: "GPT-5 Vision" },
        { id: "ollama/qwen3:8b", source: "config", displayName: "Local Qwen3" },
      ],
    );
    assert.equal(catalog.hasModel("magpie/gpt-4-deprecated"), false);
    assert.equal(catalog.hasModel("magpie/whisper-1"), false);
    assert.equal(catalog.supportsImages("magpie/gpt-5"), true);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/gpt-5"), ["low", "medium", "high"]);
    assert.equal(changedSnapshots.length, 1);
    assert.equal(JSON.stringify(models).includes("sk-magpie-secret-key"), false);

    // Identical second refresh does not emit spurious change notifications
    await catalog.refreshNow();
    assert.equal(changedSnapshots.length, 1);
  });

  test("discovers opt-in model capabilities and applies explicit overrides independently", async () => {
    const config = validateBotRuntimeConfig({
      ...baseConfig,
      providers: {
        magpie: {
          providerId: "magpie",
          baseUrl: "https://magpie.example.com/v1",
          discoverModels: true,
          discoverModelCapabilities: true,
        },
        plain: { providerId: "plain", baseUrl: "https://plain.example.com/v1", discoverModels: true },
      },
      models: [
        { id: "magpie/flash", displayName: "Local Flash" },
        { id: "magpie/text-only", inputModalities: ["text"] },
        { id: "magpie/override-efforts", reasoningEfforts: ["high"] },
      ],
    });
    const advertised = {
      modalities: { input: ["image", "audio", "text", "image"], output: ["text"] },
      reasoning_levels: ["none", "low", "high", "ultra", "max", "low", null],
      supported_reasoning_levels: [{ effort: "medium" }],
    };
    const catalog = new BotModelCatalogManager({
      config,
      fetch: async () => Response.json({ data: [
        { id: "flash", display_name: "Upstream Flash", ...advertised },
        { id: "text-only", ...advertised },
        { id: "override-efforts", ...advertised },
        {
          id: "fallback-efforts",
          modalities: { input: "image" },
          reasoning_levels: ["unknown"],
          supported_reasoning_levels: [{ effort: "high" }, null, { effort: "high" }, { effort: "max" }],
        },
        { id: "malformed", modalities: { output: ["image"] }, reasoning_levels: "high" },
        { id: "no-reasoning", reasoning: false, reasoning_levels: ["high"] },
      ] }),
    });
    await catalog.refreshNow();

    assert.equal(catalog.getModel("magpie/flash").displayName, "Local Flash");
    assert.deepEqual(catalog.getModel("magpie/flash").inputModalities, ["text", "image"]);
    assert.equal(catalog.supportsImages("magpie/text-only"), false);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/text-only"), ["none", "low", "high", "max"]);
    assert.equal(catalog.supportsImages("magpie/override-efforts"), true);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/override-efforts"), ["high"]);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/fallback-efforts"), ["high", "max"]);
    assert.equal(catalog.supportsImages("magpie/fallback-efforts"), false);
    assert.deepEqual(catalog.getModel("magpie/malformed").inputModalities, ["text"]);
    assert.equal(catalog.getReasoningEfforts("magpie/malformed"), undefined);
    assert.equal(catalog.getReasoningEfforts("magpie/no-reasoning"), undefined);
    assert.deepEqual(catalog.getModel("plain/flash").inputModalities, ["text"]);
    assert.equal(catalog.getReasoningEfforts("plain/flash"), undefined);
  });

  test("uses the latest static replacement when an in-flight provider refresh completes", async () => {
    const changedSnapshots = [];
    const { promise, resolve } = Promise.withResolvers();
    let requests = 0;
    const catalog = new BotModelCatalogManager({
      config: validateBotRuntimeConfig({
        ...baseConfig,
        providers: { magpie: {
          providerId: "magpie",
          baseUrl: "https://magpie.example.com/v1",
          discoverModels: true,
          discoverModelCapabilities: true,
        } },
        models: [{ id: "magpie/flash", inputModalities: ["text", "image"] }],
      }),
      fetch: () => {
        requests += 1;
        return promise;
      },
      onChanged: models => changedSnapshots.push(models),
    });
    const refresh = catalog.refreshNow();
    const overlappingRefresh = catalog.refreshNow();
    const replacement = [{ id: "magpie/flash", inputModalities: ["text"], reasoningEfforts: ["low"] }];
    assert.equal(catalog.replaceStaticModels(replacement), true);
    assert.equal(catalog.replaceStaticModels(replacement), false);
    assert.throws(() => catalog.replaceStaticModels([...replacement, ...replacement]), /duplicate model pool entry/);
    assert.equal(requests, 1);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/flash"), ["low"]);
    resolve(Response.json({ data: [{
      id: "flash",
      modalities: { input: ["text", "image"] },
      reasoning_levels: ["high"],
    }] }));
    await Promise.all([refresh, overlappingRefresh]);
    assert.equal(catalog.getModel("magpie/flash").source, "discovered");
    assert.equal(catalog.supportsImages("magpie/flash"), false);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/flash"), ["low"]);
    assert.equal(changedSnapshots.length, 2);

    assert.equal(catalog.replaceStaticModels(undefined), true);
    assert.equal(catalog.supportsImages("magpie/flash"), true);
    assert.deepEqual(catalog.getReasoningEfforts("magpie/flash"), ["high"]);
    assert.equal(changedSnapshots.length, 3);
  });

  test("rejects non-boolean opt-in values", () => {
    assert.throws(() => validateBotRuntimeConfig({
      ...baseConfig,
      providers: { magpie: { providerId: "magpie", discoverModelCapabilities: "true" } },
    }), /discoverModelCapabilities must be a boolean/);
    assert.throws(() => validateBotRuntimeConfig({
      ...baseConfig,
      providers: { magpie: { providerId: "magpie", exposeToGateway: "false" } },
    }), /exposeToGateway must be a boolean/);
  });

  test("can hide a provider from both discovery and the Gateway catalog", async () => {
    const config = validateBotRuntimeConfig({
      ...baseConfig,
      providers: {
        magpie: { providerId: "magpie", baseUrl: "https://magpie.example.com/v1", discoverModels: true },
        ollama: { providerId: "ollama", baseUrl: "http://127.0.0.1:11434/v1", discoverModels: true, exposeToGateway: false },
      },
      models: [{ id: "ollama/qwen3:8b" }, { id: "magpie/static" }],
    });
    const requests = [];
    const catalog = new BotModelCatalogManager({
      config,
      fetch: async url => {
        requests.push(String(url));
        return Response.json({ data: [{ id: "live" }] });
      },
    });
    await catalog.refreshNow();
    assert.deepEqual(requests, ["https://magpie.example.com/v1/models"]);
    assert.deepEqual(catalog.listModels().map(model => model.id), ["magpie/live", "magpie/static"]);
  });

  test("keeps static models and reports error without crashing when upstream /v1/models fails", async () => {
    const errors = [];
    const config = validateBotRuntimeConfig({
      ...baseConfig,
      providers: {
        magpie: {
          providerId: "magpie",
          baseUrl: "https://magpie.example.com/v1",
          discoverModels: true,
        },
      },
      models: [{ id: "magpie/gpt-5-mini" }],
    });

    const catalog = new BotModelCatalogManager({
      config,
      fetch: async () => new Response("upstream unavailable", { status: 503 }),
      onError: (providerId, err) => errors.push({ providerId, message: err instanceof Error ? err.message : String(err) }),
    });

    const models = await catalog.refreshNow();
    assert.equal(errors.length, 1);
    assert.equal(errors[0].providerId, "magpie");
    assert.deepEqual(models.map(m => m.id), ["magpie/gpt-5-mini"]);
  });

  test("expires discovered models after two consecutive refresh failures", async () => {
    let requests = 0;
    const changedSnapshots = [];
    const catalog = new BotModelCatalogManager({
      config: validateBotRuntimeConfig({
        ...baseConfig,
        providers: { magpie: { providerId: "magpie", baseUrl: "https://magpie.example.com/v1", discoverModels: true } },
      }),
      fetch: async () => {
        requests += 1;
        if (requests === 1) return Response.json({ data: [{ id: "live" }] });
        throw new Error("Magpie unavailable");
      },
      onChanged: models => changedSnapshots.push(models.map(model => model.id)),
    });

    await catalog.refreshNow();
    assert.deepEqual(catalog.listModels().map(model => model.id), ["magpie/live"]);
    await catalog.refreshNow();
    assert.deepEqual(catalog.listModels().map(model => model.id), ["magpie/live"]);
    await catalog.refreshNow();
    assert.deepEqual(catalog.listModels(), []);
    assert.deepEqual(changedSnapshots, [["magpie/live"], []]);
  });
});
