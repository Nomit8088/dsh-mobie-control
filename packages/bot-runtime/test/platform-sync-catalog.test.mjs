import assert from "node:assert/strict";
import { test } from "node:test";
import { generateBotEd25519KeyPair } from "../lib/admission.js";
import { BotPlatformSync } from "../lib/platform-sync.js";

test("serializes concurrent catalog reports behind one Gateway request", async () => {
  const nodeId = `bn_${"1".repeat(32)}`;
  const modelCatalog = { listModels: () => [] };
  const capabilities = {
    webSearch: false,
    webRead: false,
    browser: false,
    computer: false,
    schedules: false,
    connectors: false,
    dshDispatch: false,
    managedSkills: false,
  };
  const sync = new BotPlatformSync({
    config: { nodeId, platformId: "plat_test", platformOrigin: "https://platform.example.com" },
    nodeKeyPair: generateBotEd25519KeyPair(),
    ledger: {
      getLastReportRevision: () => 0,
      setLastReportRevision: () => {},
    },
    admission: { modelCatalog, getNodeCapabilities: () => capabilities },
    modelCatalog,
    getNodeCapabilities: () => capabilities,
  });
  const { promise, resolve } = Promise.withResolvers();
  let requests = 0;
  sync.authenticatedNodeRequest = async () => {
    requests += 1;
    await promise;
    return { body: { schemaVersion: 1, nodeId, reportRevision: 1, acceptedCount: 0, reportedAt: 1 } };
  };

  const first = sync.reportCatalog();
  const second = sync.reportCatalog();
  assert.equal(requests, 1);
  resolve();
  assert.equal((await first).reportRevision, 1);
  assert.equal((await second).reportRevision, 1);
  assert.equal(requests, 1);
});
