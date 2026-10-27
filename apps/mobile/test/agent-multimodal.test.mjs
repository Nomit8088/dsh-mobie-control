import test from "node:test";
import assert from "node:assert/strict";
import { createCompatibleModel, createModelSettings, modelCapabilities, supportsModelImages } from "../src/agent/models.ts";
import { runAgentTurn } from "../src/agent/loop.ts";
import { createConversationStore } from "../src/agent/conversation.ts";
import { createHash } from "node:crypto";
import { ControlService } from "../src/device/control-service.ts";
import { LocalTaskOwnerController } from "../src/agent/task-owner.ts";
import { CONTROL_SKILLS } from "../src/agent/control-skills.ts";
const image = { type: "image", artifactId: "image:1", mediaType: "image/jpeg", width: 10, height: 20 };
const config = { source: "custom", protocol: "openai-chat", baseUrl: "https://model.example/v1", model: "vision" };
const memory = () => { const values = new Map(); return { values, get: async (key) => values.get(key) ?? null, set: async (key, value) => { values.set(key, value); }, delete: async (key) => { values.delete(key); } }; };
const response = (protocol) => new Response(JSON.stringify(protocol === "anthropic" ? { content: [{ type: "text", text: "seen" }] } : { choices: [{ message: { content: "seen" } }] }));
const calls = [{ id: "a", name: "observe", arguments: "{}" }, { id: "b", name: "observe", arguments: "{}" }];
const messages = [ { role: "user", content: "look" }, { role: "assistant", content: "", tool_calls: calls },
  { role: "tool", tool_call_id: "a", content: [{ type: "text", text: '{"untrusted":true}' }, image] },
  { role: "tool", tool_call_id: "b", content: "{}" } ];
for (const protocol of ["openai-chat", "anthropic"]) test(protocol + " encodes real image blocks without breaking parallel call pairing", async () => {
  const route = { ...config, protocol }; let body; let resolved = 0;
  const call = createCompatibleModel({ config: route, capabilities: { ...route, inputModalities: ["text", "image"] }, credential: "secret",
    resolveArtifact: async (ref) => { resolved++; assert.deepEqual(ref, image); return { ...ref, dataBase64: "YWJj" }; },
    fetchImpl: async (_url, init) => { body = JSON.parse(init.body); return response(protocol); } });
  assert.equal((await call({ messages, tools: [] })).text, "seen"); assert.equal(resolved, 1);
  assert.equal(JSON.stringify(messages).includes("YWJj"), false);
  if (protocol === "openai-chat") {
    assert.equal(body.messages[2].tool_call_id, "a"); assert.equal(body.messages[3].tool_call_id, "b");
    assert.equal(body.messages[4].role, "user"); assert.equal(body.messages[4].content[1].type, "image_url");
    assert.equal(body.messages[4].content[1].image_url.url, "data:image/jpeg;base64,YWJj");
  } else {
    assert.deepEqual(body.messages[2].content.map((part) => part.tool_use_id), ["a", "b"]);
    assert.deepEqual(body.messages[2].content[0].content[1], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "YWJj" } });
  }
});
test("unsupported or mismatched route rejects before resolving or dispatching", async () => {
  for (const capabilities of [undefined, { ...config, model: "other", inputModalities: ["image"] }]) {
    const call = createCompatibleModel({ config, capabilities, credential: "secret", resolveArtifact: async () => assert.fail("no resolution"), fetchImpl: async () => assert.fail("no dispatch") });
    await assert.rejects(call({ messages, tools: [] }), { code: "device/model-unsupported" });
  }
});
test("image count, pixels, bytes, reference identity and cancellation fail before HTTP", async () => {
  for (const [imageBudget, resolveArtifact] of [
    [{ maxImages: 1 }, async (part) => ({ ...part, dataBase64: "YWJj" })],
    [{ maxPixels: 1 }, async (part) => ({ ...part, dataBase64: "YWJj" })],
    [{ maxImageBytes: 1 }, async (part) => ({ ...part, dataBase64: "YWJj" })],
    [{}, async (part) => ({ ...part, artifactId: "other-task", dataBase64: "YWJj" })],
  ]) {
    const call = createCompatibleModel({ config, capabilities: { ...config, inputModalities: ["image"] }, credential: "s", imageBudget, resolveArtifact, fetchImpl: async () => assert.fail("no dispatch") });
    const content = imageBudget.maxImages ? [image, image] : [image];
    await assert.rejects(call({ messages: [{ role: "user", content }], tools: [] }), (error) => ["device/too-large", "device/conflict"].includes(error.code));
  }
  const abort = new AbortController();
  const call = createCompatibleModel({ config, capabilities: { ...config, inputModalities: ["image"] }, credential: "s", resolveArtifact: async () => { abort.abort(); return { ...image, dataBase64: "YWJj" }; }, fetchImpl: async () => assert.fail("no dispatch") });
  await assert.rejects(call({ messages, tools: [], signal: abort.signal }), { name: "AbortError" });
});
test("tool image references bypass text truncation and remain paired in persisted history", async () => {
  let turns = 0;
  const backing = memory(); const store = createConversationStore(backing);
  const result = await runAgentTurn({ input: "look", context: { now: Date.now }, skills: [{ id: "observe", title: "observe", description: "", risk: "read", fields: {}, summarize: () => "", execute: async () => ({ image, text: "x".repeat(40_000) }) }],
    callModel: async () => ++turns === 1 ? { tool_calls: [calls[0]] } : { text: "seen" } });
  const tool = result.history.find((item) => item.role === "tool"); assert.equal(tool.content[1].artifactId, image.artifactId); assert.ok(tool.content[0].text.length < 24_000);
  await store.save({ entries: [{ id: "wait", role: "action", text: "等待", status: "waiting" }], history: result.history });
  const live = await store.load(); assert.equal(live.entries[0].status, "waiting"); assert.equal(live.history.find((item) => item.role === "tool").content[1].type, "image");
  const restored = await createConversationStore(backing).load(); assert.equal(restored.entries[0].status, "cancelled");
  assert.equal(restored.history.find((item) => item.role === "assistant").tool_calls[0].id, "a");
  const old = restored.history.find((item) => item.role === "tool"); assert.equal(old.tool_call_id, "a"); assert.equal(old.content.some((part) => part.type === "image"), false);
});
test("legacy history migration preserves tool pairs and discards malformed whole turns", async () => {
  const backing = memory(); await backing.set("dsh-mobile/assistant/conversation-v1", JSON.stringify({ entries: [], history: messages }));
  const conversation = createConversationStore(backing); const loaded = await conversation.load();
  assert.equal(loaded.history.length, 4); assert.equal(loaded.history[2].tool_call_id, "a"); assert.equal(loaded.history[3].tool_call_id, "b");
  await conversation.save(loaded); assert.ok(backing.values.has("dsh-mobile/assistant/conversation-v2"));
  await conversation.save({ entries: [], history: messages.slice(0, 3) }); assert.deepEqual((await conversation.load()).history, []);
});
for (const protocol of ["openai-chat", "anthropic"]) test(protocol + " completes observe image -> tap -> observe image -> final through the real controller and service", async () => {
  let id = 0; let epoch = 1; let captures = 0; let modelSteps = 0; const data = Buffer.from("screen pixels");
  const checksum = createHash("sha256").update(data).digest("hex"); const backing = memory(); const artifacts = new Map();
  const native = {
    installContext: async () => {}, revokeTask: async () => {}, invalidateTask: async () => {},
    execute: async ({ operation, input }) => {
      if (operation === "ui.tap") { assert.equal(input.observationId, "observation:1"); epoch++; return { effect: "executed", result: { dispatched: true } }; }
      assert.equal(operation, "ui.observe"); const observationId = "observation:" + ++captures; const artifactId = "capture:" + captures;
      artifacts.set(artifactId, epoch);
      return { effect: "executed", result: { observationId, nodes: [{ nodeId: "node:1", text: "continue" }], image: { ...image, artifactId, bytes: data.length, sha256: checksum, imageToScreen: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 } } } };
    },
    readArtifact: async (_context, artifactId, offset, maxBytes) => {
      if (artifacts.get(artifactId) !== epoch) throw new Error("device/stale-observation");
      const chunk = data.subarray(offset, offset + maxBytes);
      return { artifactId, mediaType: "image/jpeg", totalBytes: data.length, bytes: chunk.length, data: chunk.toString("base64"), offset, eof: offset + chunk.length === data.length, sha256: checksum };
    },
  };
  const service = await new ControlService({ storage: backing, native, id: () => "s" + ++id }).initialize();
  await service.connectSource({ sourceId: "local:assistant", kind: "local" });
  await service.registerResource({ resourceId: "app:map", kind: "app", displayName: "Map", packageName: "example.maps", userId: "0", systemActions: ["observe", "act"] });
  await service.grant({ sourceId: "local:assistant", resourceId: "app:map", actions: ["observe", "act"] });
  const controller = new LocalTaskOwnerController({ service, deviceId: "phone", createId: () => "l" + ++id, operationWaitMs: 100 });
  try {
    await controller.startGoal({ originInputId: "user:visual", input: "tap and check the screen" }); controller.setImageSupport(true);
    const route = { ...config, protocol }; const resolver = controller.artifactResolver(); const resolved = []; const imageCounts = [];
    const callModel = createCompatibleModel({ config: route, capabilities: { ...route, inputModalities: ["image"] }, credential: "secret", imageBudget: { maxImages: 1 },
      resolveArtifact: async (part, signal) => { resolved.push(part.artifactId); return resolver(part, signal); },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body); const blocks = [];
        const visit = (value) => { if (Array.isArray(value)) { for (const child of value) visit(child); } else if (value && typeof value === "object") { if (value.type === "image" || value.type === "image_url") blocks.push(value); for (const child of Object.values(value)) visit(child); } };
        visit(body.messages); imageCounts.push(blocks.length); modelSteps++;
        const requested = modelSteps === 1 ? { name: "device_ui_observe", input: { resourceId: "app:map", image: true } }
          : modelSteps === 2 ? { name: "device_ui_tap", input: { observationId: "observation:1", nodeId: "node:1" } }
          : modelSteps === 3 ? { name: "device_ui_observe", input: { resourceId: "app:map", image: true } } : undefined;
        return new Response(JSON.stringify(protocol === "anthropic" ? { content: requested ? [{ type: "tool_use", id: "call:" + modelSteps, name: requested.name, input: requested.input }] : [{ type: "text", text: "verified the new screen" }] }
          : { choices: [{ message: requested ? { content: "", tool_calls: [{ id: "call:" + modelSteps, type: "function", function: { name: requested.name, arguments: JSON.stringify(requested.input) } }] } : { content: "verified the new screen" } }] }));
      } });
    const result = await controller.run({ context: { now: Date.now }, skills: CONTROL_SKILLS, callModel });
    assert.equal(result.text, "verified the new screen"); assert.equal(modelSteps, 4); assert.deepEqual(imageCounts, [0, 1, 0, 1]); assert.deepEqual(resolved, ["capture:1", "capture:2"]);
    const tools = result.history.filter((message) => message.role === "tool"); assert.deepEqual(tools.map((message) => message.tool_call_id), ["call:1", "call:2", "call:3"]);
    assert.ok(tools[0].content.every((part) => part.type === "text")); assert.equal(tools[2].content[1].artifactId, "capture:2");
    assert.equal(result.pending, false);
  } finally { await controller.dispose(); await service.dispose(); }
});

test("a newer observation replaces older screenshots even without an intervening action", async () => {
  let captures = 0; let requests = 0; const resolved = [];
  const callModel = createCompatibleModel({ config, capabilities: { ...config, inputModalities: ["image"] }, credential: "s", imageBudget: { maxImages: 1 },
    resolveArtifact: async (part) => { assert.equal(part.artifactId, "capture:" + captures, "only current native observation is resolvable"); resolved.push(part.artifactId); return { ...part, dataBase64: "YWJj" }; },
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: ++requests <= 2 ? { tool_calls: [{ id: "observe:" + requests, function: { name: "device_ui_observe", arguments: '{}' } }] } : { content: "done" } }] })) });
  const result = await runAgentTurn({ input: "observe twice", context: { now: Date.now }, skills: [{ id: "device_ui_observe", title: "observe", description: "", risk: "read", policyManaged: true, fields: {}, summarize: () => "", execute: async () => ({ result: { image: { ...image, artifactId: "capture:" + ++captures } } }) }], callModel });
  assert.equal(result.text, "done"); assert.deepEqual(resolved, ["capture:1", "capture:2"]);
  assert.equal(result.history.flatMap((message) => Array.isArray(message.content) ? message.content : []).filter((part) => part.type === "image").length, 1);
});
for (const outcome of [{ effect: "unknown", phase: "settled" }, { effect: "not_started", phase: "ready" }]) test("UI mutation " + outcome.effect + "/" + outcome.phase + " expires old screenshots before another model request", async () => {
  let requests = 0;
  const result = await runAgentTurn({ input: "tap", context: { now: Date.now }, skills: CONTROL_SKILLS,
    executeSkill: async (skill) => skill.id === "device_ui_observe" ? { result: { image } } : outcome,
    callModel: async (request) => {
      requests++;
      if (requests === 3) {
        assert.equal(request.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []).some((part) => part.type === "image"), false);
        return { text: "reobserve before retrying" };
      }
      return { tool_calls: [{ id: "call:" + requests, name: requests === 1 ? "device_ui_observe" : "device_ui_tap", arguments: requests === 1 ? '{"resourceId":"app:a"}' : '{"observationId":"obs:a","nodeId":"node:a"}' }] };
    } });
  assert.equal(result.text, "reobserve before retrying"); assert.deepEqual(result.history.filter((message) => message.role === "tool").map((message) => message.tool_call_id), ["call:1", "call:2"]);
});

test("a successful node-only observation retires earlier screenshot references", async () => {
  let requests = 0; let observations = 0;
  const result = await runAgentTurn({ input: "observe then inspect nodes", context: { now: Date.now }, skills: CONTROL_SKILLS,
    executeSkill: async () => ++observations === 1 ? { effect: "executed", result: { image } } : { effect: "executed", result: { observationId: "nodes:2", nodes: [] } },
    callModel: async (request) => {
      if (++requests === 3) {
        assert.equal(request.messages.flatMap((message) => Array.isArray(message.content) ? message.content : []).some((part) => part.type === "image"), false);
        return { text: "fresh nodes" };
      }
      return { tool_calls: [{ id: "observe:" + requests, name: "device_ui_observe", arguments: JSON.stringify({ resourceId: "app:a", image: requests === 1 }) }] };
    } });
  assert.equal(result.text, "fresh nodes");
});

test("persistent image declarations bind to the exact route and reset after route changes", async () => {
  const settings = createModelSettings(memory()); await settings.save(config, "s");
  await settings.save({ ...config, inputModalities: ["text", "image"] }); const vision = await settings.get();
  assert.equal(supportsModelImages(vision, modelCapabilities(vision)), true);
  await settings.save({ ...vision, model: "different" }); const changed = await settings.get();
  assert.deepEqual(modelCapabilities(changed).inputModalities, ["text"]);
  const discovered = { ...changed, inputModalities: ["text"] };
  assert.deepEqual(modelCapabilities(vision, discovered).inputModalities, ["text", "image"]);
  assert.deepEqual(modelCapabilities(vision, { ...vision, inputModalities: ["text"] }).inputModalities, ["text"]);
});
