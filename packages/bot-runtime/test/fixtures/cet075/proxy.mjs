import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBotLocalReviewStatus } from "@dsh-mobile/protocol";
import { LocalReviewClient } from "../../../lib/local-review/index.js";

const allow = '{"decision":"allow","reason":"low_risk"}';
const usage = { prompt_tokens: 17, completion_tokens: 9, total_tokens: 26 };

export async function fixture(t, nodeId = `bn_${"a".repeat(32)}`, mockTimers = true) {
  if (mockTimers) t.mock.timers.enable({ apis: ["setInterval"] });
  const root = mkdtempSync(join(tmpdir(), "cet075-"));
  const configPath = join(root, "review.json");
  const tokenPath = join(root, "review.token");
  const key = randomBytes(32);
  const mac = parts => createHmac("sha256", key).update(parts.join("\n")).digest("hex");
  const calls = [], reports = [], nonces = new Set();
  const proxy = {};
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { "x-cetus-auth": auth, "x-cetus-nonce": nonce, "x-cetus-node": id, "x-cetus-time": time } = req.headers;
    assert.equal(id, nodeId);
    assert.match(nonce, /^[a-f0-9]{32}$/);
    assert.equal(nonces.has(nonce), false);
    nonces.add(nonce);
    assert.ok(Math.abs(Date.now() - Number(time)) < 30_000);
    assert.equal(auth, mac([req.method, req.url, id, time, nonce, raw]));
    assert.ok(!JSON.stringify(req.headers).includes(key.toString("hex")));
    assert.equal(req.url, req.method === "GET" ? "/health" : "/v1/chat/completions");
    assert.equal(req.method, raw ? "POST" : "GET");
    calls.push(raw ? JSON.parse(raw) : "health");
    const send = (value, { status = 200, proof, headers } = {}) => {
      const body = typeof value === "string" ? value : JSON.stringify(value);
      res.writeHead(status, { "content-type": "application/json", "x-cetus-auth": proof ?? mac([status, nonce, body]), ...headers });
      res.end(body);
    };
    if (raw) proxy.infer(send, res);
    else proxy.health(send, res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const makeModel = (version, sha256 = "b".repeat(64)) => {
    const model = `review-only:${version}`;
    const binding = JSON.stringify([nodeId, "ollama", "loopback", port, model, version, sha256]);
    return { key: `lr_${createHash("sha256").update(binding).digest("hex").slice(0, 32)}`,
      model, name: "独立审核", version, sha256 };
  };
  const a = makeModel("v1"), b = makeModel("v2");
  const config = { schemaVersion: 1, engine: "ollama", nodeId, target: "loopback", port, models: [a] };
  const health = (...models) => ({ nodeId, engine: config.engine, models: models.map(({ name, ...m }) => ({ ...m, ready: true })) });
  const reply = (content = allow) => ({ model: a.model, reviewerKey: a.key, usage,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] });
  proxy.health = send => send(health(a));
  proxy.infer = send => send(reply());
  const write = (value = config) => writeFileSync(configPath, typeof value === "string" ? value : JSON.stringify(value, null, 2), { mode: 0o600 });
  const install = () => { writeFileSync(tokenPath, key.toString("hex") + "\n", { mode: 0o600 }); write(); };
  const chat = ["cloud/main"];
  const status = () => client.status(3, Date.now(), "shadow");
  const client = new LocalReviewClient({ nodeId, configPath, chatModelIds: () => chat, onChange: () => reports.push(status()) });
  const waitState = state => t.waitFor(() => assert.equal(status().state, state));
  const start = async () => { install(); client.start(); await waitState("ready"); };
  const bind = () => client.bind(a.key, chat[0]);
  t.after(async () => {
    client.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { force: true, recursive: true });
    for (const report of reports) assert.deepEqual(parseBotLocalReviewStatus(report), report);
  });
  return { configPath, tokenPath, install, write, config, a, b, start, proxy, calls, reports, chat, status, bind, waitState, client, health, reply };
}
