import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import dns from "node:dns";
import { chmodSync, linkSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname } from "node:path";
import { test } from "node:test";
import { instructions, modelReason, reviewBrowserAction, schema } from "../lib/auto-review/index.js";
import { fixture } from "./fixtures/cet075/proxy.mjs";

const prompt = { intent: { resource: "gitlab_issues" }, operation: "click", kind: "paginate", field: "page" };
const input = { instructions, schema, prompt, signal: new AbortController().signal };
const normalized = { inputTokens: 17, outputTokens: 9, totalTokens: 26 };

test("CET-075 absent and invalid installs report periodically without traffic, including unsafe files", async t => {
  const f = await fixture(t);
  f.client.start();
  f.client.start();
  t.mock.timers.tick(20_000);
  assert.deepEqual(f.reports.map(r => r.state), ["absent", "absent"]);
  const invalid = () => {
    t.mock.timers.tick(5_000);
    assert.equal(f.status().state, "invalid_config");
    assert.deepEqual(f.status().models, []);
    assert.equal(f.bind(), undefined);
  };
  f.write();
  invalid(); // missing token
  writeFileSync(f.tokenPath, "not a credential", { mode: 0o600 });
  invalid();
  f.install();
  const base = f.config;
  for (const value of ["{", " ".repeat(16_385), JSON.stringify(base).replace('"port":', '"port":3,"port":'),
    { ...base, nodeId: `bn_${"d".repeat(32)}` }, { ...base, target: "https://example.org" }, { ...base, extra: true },
    { ...base, models: [] }, { ...base, models: [f.a, f.a] }, { ...base, port: 65536 }, { ...base, port: base.port - 1 },
    ...[{ name: "secret/path" }, { version: "replaced" }, { model: "different" }, { sha256: "f".repeat(64) }, { extra: true }]
      .map(patch => ({ ...base, models: [{ ...f.a, ...patch }] }))]) {
    f.write(value);
    invalid();
  }
  f.write();
  if (process.getuid) {
    chmodSync(dirname(f.configPath), 0o770);
    invalid();
    chmodSync(dirname(f.configPath), 0o700);
  }
  for (const path of [f.configPath, f.tokenPath]) {
    linkSync(path, path + ".link");
    invalid();
    unlinkSync(path + ".link");
    if (process.getuid) {
      chmodSync(path, 0o644);
      invalid();
      chmodSync(path, 0o600);
    }
  }
  assert.deepEqual(f.calls, []);
});

test("CET-075 authenticated lightweight health, one-shot inference, no chat alias, no private diagnostics", async t => {
  const f = await fixture(t);
  await f.start();
  assert.deepEqual(f.reports.map(r => r.state), ["preparing", "ready"]);
  assert.deepEqual(f.status().models, [{ key: f.a.key, name: f.a.name, version: f.a.version, ready: true }]);
  assert.doesNotMatch(JSON.stringify(f.status()), /127\.0\.0\.1|loopback|sha256|review-only|token|port|prompt/);
  assert.equal(f.client.bind(f.a.key, `custom/${f.a.model.toUpperCase()}@128k`), undefined);
  assert.equal(f.client.bind(f.b.key, "cloud/main"), undefined);
  assert.equal(f.client.bind(f.a.key, `local-review/${f.a.key}`), undefined);
  for (const patch of [{ instructions: "raw text" }, { schema: {} }, { prompt: { ...prompt, ref: "e1" } },
    { prompt: { ...prompt, intent: { resource: "gitlab_issues", project: "private" } } }, { signal: AbortSignal.abort() }]) {
    await assert.rejects(f.bind().generate({ ...input, ...patch }));
  }
  const h = f.bind();
  const result = await h.generate(input);
  assert.equal(modelReason(result.output), "low_risk");
  assert.deepEqual(result.usage, normalized);
  await assert.rejects(h.generate(input));
  assert.deepEqual(f.calls, ["health", { model: f.a.model, reviewerKey: f.a.key, max_tokens: 64, stream: false,
    messages: [{ role: "system", content: instructions }, { role: "user", content: JSON.stringify(prompt) }],
    response_format: { type: "json_schema", json_schema: { name: "review", strict: true, schema } } }]);
  assert.deepEqual(f.status().stats, { calls: 1, manual: 0, timeouts: 0 });
  t.mock.timers.tick(20_000);
  await t.waitFor(() => assert.equal(f.reports.length, 3));
  assert.equal(h.valid(), true);
  assert.equal(f.calls.at(-1), "health");
  f.chat.push(`other/${f.a.model}`);
  assert.equal(h.valid(), false);
  assert.equal(f.status().state, "unavailable");
  f.chat.pop();
  t.mock.timers.tick(20_000);
  await f.waitState("ready");
  assert.equal(h.valid(), false);
});

test("CET-075 proxy and artifact proofs, bounded responses and no redirects", async t => {
  const f = await fixture(t);
  const ok = f.health(f.a);
  const m = ok.models[0];
  f.install();
  for (const broken of [send => send(ok, { proof: "0".repeat(64) }), send => send(ok, { status: 302, headers: { location: "/management" } }),
    send => send(" ".repeat(16_385)), send => send({ ...ok, engine: "llama.cpp" }), send => send({ ...ok, nodeId: "wrong" }),
    send => send({ ...ok, models: [m, m] }), send => send({ ...ok, models: [] }),
    ...[{ version: "v0" }, { sha256: "1".repeat(64) }, { model: "alias" }, { key: f.b.key }, { ready: false }]
      .map(patch => send => send({ ...ok, models: [{ ...m, ...patch }] }))]) {
    f.proxy.health = broken;
    f.client.start();
    await f.waitState("unavailable");
    assert.equal(f.bind(), undefined);
    f.client.stop();
  }
  assert.ok(f.calls.every(c => c === "health"));
});

test("CET-075 delayed probe and in-flight decision cannot survive hot changes, rotation or stop", async t => {
  const f = await fixture(t);
  f.install();
  const probe = Promise.withResolvers();
  f.proxy.health = send => probe.resolve(send);
  f.client.start();
  const delayed = await probe.promise;
  f.write({ ...f.config, models: [f.a, f.b] });
  f.proxy.health = send => send(f.health(f.b));
  t.mock.timers.tick(5_000);
  await f.waitState("ready");
  delayed(f.health(f.a));
  assert.equal(f.client.ready(f.b.key), true);
  assert.equal(f.client.ready(f.a.key), false);
  const old = f.client.bind(f.b.key, f.chat[0]);
  f.proxy.health = send => send(f.health(f.a));
  f.write();
  assert.equal(old.valid(), false);
  await f.waitState("ready");
  const handle = f.bind();
  const started = Promise.withResolvers();
  f.proxy.infer = send => started.resolve(send);
  const pending = assert.rejects(handle.generate(input), /review unavailable/);
  const late = await started.promise;
  unlinkSync(f.configPath);
  t.mock.timers.tick(5_000);
  assert.equal(f.status().state, "absent");
  late(f.reply());
  await pending;
  f.write();
  t.mock.timers.tick(5_000);
  await f.waitState("ready");
  assert.equal(handle.valid(), false);
  const rotated = f.bind();
  writeFileSync(f.tokenPath, randomBytes(32).toString("hex"));
  assert.equal(rotated.valid(), false);
  f.client.stop();
  assert.equal(f.bind(), undefined);
  assert.deepEqual(f.status().stats, { calls: 1, manual: 1, timeouts: 0 });
});

test("CET-075 host gateway lookup refuses a loopback result before sending credentials", async t => {
  const f = await fixture(t);
  f.install();
  const lookup = t.mock.method(dns, "lookup", (name, options, done) => {
    assert.equal(name, "host.docker.internal");
    assert.equal(options.family, 4);
    process.nextTick(done, null, "127.0.0.1", 4);
  });
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); syncBuiltinESMExports(); });
  const { nodeId, engine, port } = f.config;
  const { model, version, sha256 } = f.a;
  const binding = JSON.stringify([nodeId, engine, "host", port, model, version, sha256]);
  const key = `lr_${createHash("sha256").update(binding).digest("hex").slice(0, 32)}`;
  f.write({ ...f.config, target: "host", models: [{ ...f.a, key }] });
  f.client.start();
  await f.waitState("unavailable");
  assert.equal(lookup.mock.callCount(), 1);
  assert.deepEqual(f.calls, []);
});

test("CET-075 only complete, tool-free replies are usable and authenticated usage survives invalid output", async t => {
  const f = await fixture(t);
  await f.start();
  const base = f.reply();
  const choice = base.choices[0];
  const broken = [{ ...base, choices: [] }, f.reply("not JSON"), f.reply('{"decision":"manual","decision":"allow","reason":"low_risk"}'),
    f.reply('{"decision":"allow","reason":"uncertain"}'), f.reply('{"decision":"allow","reason":"low_risk","extra":0}'),
    { ...base, extra: "unexpected" }, { ...base, choices: [choice, choice] },
    { ...base, choices: [{ ...choice, finish_reason: "length" }] },
    { ...base, choices: [{ ...choice, message: { ...choice.message, tool_calls: [{}] } }] }];
  for (const value of broken) {
    f.proxy.infer = send => send(value);
    const result = await f.bind().generate(input);
    assert.equal(modelReason(result.output), "invalid_output");
    assert.deepEqual(result.usage, normalized);
  }
  f.proxy.infer = send => send({ ...base, usage: { prompt_tokens: 17, completion_tokens: 65, total_tokens: 82 } });
  const over = await f.bind().generate(input);
  assert.equal(modelReason(over.output), "invalid_output");
  assert.equal(over.usage.outputTokens, 65);
  for (const usage of [undefined, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }]) {
    f.proxy.infer = send => send({ ...f.reply('{"decision":"manual","reason":"uncertain"}'), usage });
    const manual = await f.bind().generate(input);
    assert.equal(modelReason(manual.output), "uncertain");
    assert.equal(manual.usage, undefined);
  }
  const count = broken.length + 3;
  assert.deepEqual(f.status().stats, { calls: count, manual: count, timeouts: 0 });
  assert.equal(f.calls.length, count + 1);
});

test("CET-075 invalid inference identity, bad signature, duplicate envelope, overload and corrupted usage fail without retry", async t => {
  const f = await fixture(t);
  const result = f.reply();
  const failures = [send => send({ ...result, model: "different" }), send => send({ ...result, reviewerKey: f.b.key }),
    send => send(result, { proof: "1".repeat(64) }), send => send(JSON.stringify(result).replace('{"model":', '{"model":"other","model":')),
    send => send({ ...result, usage: { ...result.usage, total_tokens: 0 } }), send => send("secret error detail", { status: 503 })];
  for (const fail of failures) {
    await f.start();
    f.proxy.infer = fail;
    const h = f.bind();
    await assert.rejects(h.generate(input), { message: "review unavailable" });
    assert.equal(h.valid(), false);
    assert.equal(f.status().state, "unavailable");
    f.client.stop();
  }
  assert.deepEqual(f.status().stats, { calls: failures.length, manual: failures.length, timeouts: 0 });
  assert.equal(f.calls.filter(c => c !== "health").length, failures.length);
});

test("CET-075 cancellation, timeout, expiration and recovery do not revive old bindings", async t => {
  const f = await fixture(t);
  await f.start();
  const now = Date.now();
  const date = t.mock.method(Date, "now", () => now + 61_000);
  assert.equal(f.status().state, "unavailable");
  assert.equal(f.bind(), undefined);
  date.mock.restore();
  t.mock.timers.tick(20_000);
  await f.waitState("ready");
  const h = f.bind();
  for (const reason of ["AbortError", "TimeoutError"]) {
    const started = Promise.withResolvers();
    f.proxy.infer = send => started.resolve(send);
    const controller = new AbortController();
    const pending = assert.rejects(f.bind().generate({ ...input, signal: controller.signal }), /review unavailable/);
    const send = await started.promise;
    controller.abort(new DOMException("expired", reason));
    await pending;
    send(f.reply());
    assert.equal(h.valid(), reason === "AbortError");
  }
  assert.deepEqual(f.status().stats, { calls: 2, manual: 2, timeouts: 1 });
  assert.deepEqual(f.reports.at(-1).stats, f.status().stats);
  t.mock.timers.tick(20_000);
  await f.waitState("ready");
  assert.equal(h.valid(), false);
  assert.equal(f.calls.filter(c => c !== "health").length, 2);
});

test("CET-075 client deadline aborts a stalled HTTP inference without a caller timer", { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  await f.start();
  f.proxy.infer = () => {};
  const started = performance.now();
  await assert.rejects(f.bind().generate(input), /review unavailable/);
  assert.ok(performance.now() - started >= 2_900);
  assert.equal(f.status().state, "unavailable");
  assert.deepEqual(f.status().stats, { calls: 1, manual: 1, timeouts: 1 });
  assert.equal(f.calls.length, 2);
});

test("CET-075 browser reviewer through a real local handle sends only issue-list enums", async t => {
  const f = await fixture(t, "bn_0123456789abcdef0123456789abcdef", false);
  await f.start();
  const project = "team/private";
  const evidence = {
    action: "select", field: "scope", kind: "query", value: "assigned_to_me", origin: "https://gitlab.com", project,
    projectHash: createHash("sha256").update(`/${project}/-/issues`).digest("hex"),
    tabId: randomUUID(), ref: "e777", targetHash: "d".repeat(64), token: randomUUID(), expiresAt: Date.now() + 30_000,
  };
  const result = await reviewBrowserAction({
    preference: { mode: "smart", route: "node" }, routing: true, shadow: false, forceManual: false, signal: input.signal,
    evidence, action: { action: evidence.action, text: evidence.value, ref: evidence.ref }, userIntent: "List open GitLab issues assigned to me",
    effectiveModel: f.chat[0], allowedModels: f.chat, bindLocal: () => ({ ...f.bind(), revision: 5 }), assertAccess() {},
    resolveModel() { throw new Error("unexpected chat inference"); },
  });
  assert.equal(result.decision, "allow");
  assert.equal(result.reviewModelId, `local-review/${f.a.key}`);
  assert.deepEqual(result.usage, normalized);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(JSON.parse(f.calls[1].messages[1].content), {
    intent: { resource: "gitlab_issues", scope: "assigned_to_me", state: "opened" },
    operation: "select", kind: "query", field: "scope", value: "assigned_to_me",
  });
});
