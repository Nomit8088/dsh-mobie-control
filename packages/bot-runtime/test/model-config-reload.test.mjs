import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { BotModelCatalogManager, startBotModelConfigPolling } from "../lib/model-catalog.js";

async function waitFor(predicate) {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail("Timed out waiting for model config polling");
    await setTimeout(10);
  }
}

test("polls the existing config path and keeps the last valid models across file replacement and errors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cetus-model-config-"));
  const configPath = join(dir, "bots.json");
  const replacementPath = join(dir, "replacement.json");
  const errors = [];
  const snapshots = [];
  const config = {
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    platformId: "plat_test",
    platformOrigin: "https://platform.example.com",
    dataDir: dir,
    models: [{ id: "mock/flash" }],
  };
  const catalog = new BotModelCatalogManager({
    config,
    onChanged: models => snapshots.push(models),
  });
  const replaceFile = async config => {
    await writeFile(replacementPath, JSON.stringify(config));
    await rename(replacementPath, configPath);
  };
  await replaceFile(config);
  const stop = startBotModelConfigPolling(configPath, catalog, {
    nodeId: config.nodeId,
    platformId: config.platformId,
    intervalMs: 10,
    onError: stage => errors.push(stage),
  });
  t.after(async () => {
    stop();
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(replacementPath, '{"apiKey":"partial-write');
  await rename(replacementPath, configPath);
  await waitFor(() => errors.length === 1);
  assert.deepEqual(errors, ["validate"]);
  assert.equal(catalog.supportsImages("mock/flash"), false);
  assert.equal(snapshots.length, 0);

  // A valid first entry must not be committed when a later entry is invalid.
  await replaceFile({ ...config, models: [
    { id: "mock/new-model", inputModalities: ["text", "image"] },
    { id: "mock/flash", inputModalities: null },
  ] });
  await waitFor(() => errors.length === 2);
  assert.equal(catalog.hasModel("mock/flash"), true);
  assert.equal(catalog.hasModel("mock/new-model"), false);
  assert.equal(snapshots.length, 0);

  await replaceFile({});
  await waitFor(() => errors.length === 3);
  assert.equal(catalog.hasModel("mock/flash"), true);

  const oldPath = join(dir, "bots.previous.json");
  await rename(configPath, oldPath);
  await waitFor(() => errors.length === 4);
  assert.deepEqual(errors, ["validate", "validate", "validate", "read"]);
  assert.equal(catalog.hasModel("mock/flash"), true);

  await replaceFile({
    ...config,
    // The watcher applies only models, even if full startup validation would fail elsewhere.
    computer: { enabled: true, authTokenEnv: "SCRUBBED_COMPUTER_TOKEN" },
    models: [{ id: "mock/flash", inputModalities: ["text", "image"], reasoningEfforts: ["low", "high"] }],
  });
  await waitFor(() => snapshots.length === 1);
  assert.equal(catalog.supportsImages("mock/flash"), true);
  assert.deepEqual(catalog.getReasoningEfforts("mock/flash"), ["low", "high"]);

  const { models: _models, ...withoutModels } = config;
  await replaceFile(withoutModels);
  await waitFor(() => snapshots.length === 2);
  assert.deepEqual(catalog.listModels(), []);
  assert.deepEqual(errors, ["validate", "validate", "validate", "read"]);
});
