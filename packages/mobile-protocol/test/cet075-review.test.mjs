import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeBotFrame, isBotChatModelId, isBotPrivateReview, parseBotClientFrame, parseBotComputerSettings,
  parseBotComputerSettingsSetArgs, parseBotLocalReviewReceipt, parseBotLocalReviewSettings,
  parseBotLocalReviewStatus, parseBotLocalReviewUpdate, parseBotNodeCapabilitiesReport,
} from "../lib/index.js";

const key = `lr_${"a".repeat(32)}`;
const reference = `local-review/${key}`;
const accountIds = [`acc_${"A".repeat(22)}`];
const model = { key, name: "Review Demo", version: "v1.2", ready: true };

test("ordinary settings preserve legacy semantics and only selected accepts a model", () => {
  const set = autoReview => parseBotComputerSettingsSetArgs({ autoReview, expectedRevision: 2 });
  for (const route of ["node", "current", "selected"]) {
    const autoReview = { mode: "smart", route, ...(route === "selected" && { reviewModelId: "normal" }) };
    assert.deepEqual(set(autoReview).autoReview, autoReview);
    const get = { autoReview, revision: 3, enabled: true, execPolicy: "always_ask", localReviewState: "ready" };
    assert.deepEqual(parseBotComputerSettings(get), get);
    assert.equal(parseBotComputerSettings({ ...get, localReviewState: "yes" }), null);
    assert.equal(parseBotComputerSettingsSetArgs({ ...set(autoReview), localReviewState: "ready" }), null);
    assert.equal(set({ ...autoReview, mode: "manual" }), null);
    assert.equal(set(route === "selected" ? { mode: "smart", route } : { ...autoReview, reviewModelId: "normal" }), null);
  }
  assert.equal(set({ mode: "smart", route: "fallback" }), null);
  assert.equal(set({ mode: "smart", route: "node", endpoint: "host" }), null);
});

test("local review references only attribute routed history, never chat or ordinary review", () => {
  const review = { source: "ai", kind: "paginate", mode: "smart", reason: "low_risk", stage: "enforce", reviewModelId: reference };
  assert.equal(isBotPrivateReview({ ...review, route: "node" }), true);
  assert.equal(isBotPrivateReview(review), false);
  assert.equal(isBotPrivateReview({ ...review, route: "node", reviewModelId: "chat" }), false);
  for (const id of [key, reference, `provider/${key}`, "local-review/other"]) {
    assert.equal(isBotChatModelId(id), false);
    assert.equal(parseBotComputerSettingsSetArgs({ autoReview: { mode: "smart", reviewModelId: id }, expectedRevision: 2 }), null);
    assert.throws(() => parseBotClientFrame(encodeBotFrame({ t: "req", id: "change", method: "bot/model/set", args: { model: id } })));
  }
});

test("review settings, node reports and observations are distinct exact contracts", () => {
  const capabilities = { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false };
  assert.ok(parseBotNodeCapabilitiesReport({ ...capabilities, localReview: true }));
  assert.equal(parseBotNodeCapabilitiesReport({ ...capabilities, localReview: false }), null);
  const update = { expectedRevision: 0, enabled: true, reviewerKey: key, accountIds };
  assert.deepEqual(parseBotLocalReviewUpdate(update), update);
  assert.equal(parseBotLocalReviewSettings(update), null);
  assert.ok(parseBotLocalReviewSettings({ revision: 0, enabled: false, reviewerKey: null, accountIds: [] }));
  for (const change of [{ accountIds: [...accountIds, ...accountIds] }, { reviewerKey: reference }, { expectedRevision: -1 }, { token: "abc" }]) {
    assert.equal(parseBotLocalReviewUpdate({ ...update, ...change }), null);
  }
  const status = { schemaVersion: 1, nodeEpoch: 1, sampledAt: 1000, state: "ready", stage: "shadow", engine: "ollama",
    models: [model], latencyMs: 42, stats: { calls: 3, timeouts: 1, manual: 2 } };
  assert.deepEqual(parseBotLocalReviewStatus(status), status);
  assert.ok(parseBotLocalReviewStatus({ ...status, stage: false, state: "absent", models: [], latencyMs: null, engine: null }));
  for (const change of [{ port: 1 }, { models: [] }, { models: [model, model] }, { models: [{ ...model, name: "http://host" }] },
    { models: [{ ...model, model: "private" }] }, { latencyMs: -1 }, { nodeEpoch: 0 }, { state: "unavailable" }, { stage: true }]) {
    assert.equal(parseBotLocalReviewStatus({ ...status, ...change }), null);
  }
  assert.ok(parseBotLocalReviewReceipt({ accepted: true, receivedAt: 1 }));
  assert.equal(parseBotLocalReviewReceipt({ accepted: false, receivedAt: 1 }), null);
});
