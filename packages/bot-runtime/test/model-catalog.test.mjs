import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  BotModelCatalogManager,
  validateBotRuntimeConfig,
} from "../lib/index.js";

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
});
