import assert from "node:assert/strict";
import { test } from "node:test";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";

function fixture() {
  const service = new BotDshDispatch({});
  const hosts = ["one", "two"].map(hostId => ({ hostId, grantEpoch: 1, online: true }));
  service.settings = () => ({ enabled: true, revision: 1 });
  service.hosts = () => hosts;
  service.listHosts = async (_, signal, revision, allowed) => hosts.filter(h => allowed.has(h.hostId));
  const read = service.read.bind(service);
  service.read = async (_, request) => {
    if (request.action === "list_workspaces") return { workspaces: [{ workspaceId: "private-workspace" }] };
    if (request.action === "list_sessions") return { sessions: [{ sessionId: "private-session" }] };
    if (request.hostId === "two") throw Error("private diagnostic");
    return { models: [{ id: "private-model" }] };
  };
  return (args, observe) => read({}, { action: "preflight_dispatch", ...args }, new AbortController().signal,
    undefined, false, false, observe);
}

test("preflight reports only aggregate timings and counts once per concurrent read", async () => {
  const run = fixture(), full = [], ambiguous = [];
  const [result] = await Promise.all([
    run({ hostId: "one" }, event => full.push(event)),
    run({}, event => ambiguous.push(event)),
  ]);
  assert.deepEqual(result, await run({ hostId: "one" }));
  assert.equal(full.length, 1);
  const { hostsMs, workspacesMs, sessionsAndCatalogMs, ...fields } = full[0];
  for (const ms of [hostsMs, workspacesMs, sessionsAndCatalogMs, ambiguous[0].hostsMs]) assert.ok(Number.isFinite(ms) && ms >= 0);
  assert.deepEqual(fields, { hostCandidates: 1, workspaceCandidates: 1, partial: false, warnings: [] });
  assert.deepEqual(ambiguous, [{ hostsMs: ambiguous[0].hostsMs, hostCandidates: 2, partial: false, warnings: [] }]);
});

test("partial preflight isolates warning codes and observer failures from the tool result", async () => {
  const run = fixture(), events = [];
  const result = await run({ hostId: "two" }, event => {
    events.push(structuredClone(event));
    event.warnings.push("unexpected");
    throw Error("observer failed");
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].partial, true);
  assert.deepEqual(events[0].warnings, ["catalog_unavailable"]);
  assert.deepEqual(result.warnings, events[0].warnings);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  await assert.rejects(run({ hostId: "denied" }, event => events.push(event)), { code: "permission/denied" });
  assert.equal(events.length, 1);
});
