import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { BIND_REFUSAL_VERSION } from "@dsh-mobile/protocol/task-journal";
import { Bridge } from "../lib/bridge.js";
import { createDsh, makeTree, makeProbe, openHost, recovered, actor } from "./fixtures/task-stop.mjs";

const channel = { authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION };
for (const state of ["clear", "unknown", "conflict"]) {
  test(`negotiated bind survives a lost ${state} response and a fresh host`, async t => {
    const dsh = createDsh(["ws"]);
    const options = { tree: makeTree(t), dsh, ctl: makeProbe(dsh), state: { nowMs: 1700000000000, grantEpoch: 3 } };
    const first = openHost(t, options);
    await recovered(first);
    first.host.options.resourceClaims.conflicts = () => ({ state });
    let command, response;
    const send = t.mock.method(first.host, "run", async (...args) => {
      command = args[0];
      response = await first.host.runNegotiatedBind(...args, channel);
      throw new Error("response lost");
    });
    await assert.rejects(first.bind("ws"), /response lost/);
    first.close();
    const second = openHost(t, options);
    await recovered(second);
    const lookup = t.mock.method(second.host, "runNegotiatedBind");
    for (let i = 0; i < 2; i++) {
      const result = await second.host.runNegotiatedBind(command, undefined, true, () => {}, actor, channel);
      assert.deepEqual(result, response);
      if (state === "clear") assert.equal(result?.phase, "bound");
      else assert.equal(result?.refusal, state === "conflict" ? "busy" : "unverified");
    }
    const counts = [send.mock.callCount(), dsh.counts.create, lookup.mock.callCount()];
    assert.deepEqual(counts, [1, state === "clear" ? 1 : 0, 2]);
    console.log(state, "send, create, lookup", counts);
    if (state !== "clear") {
      t.mock.method(dsh.sessionPersistence, "open", async () => { throw Object.assign(new Error("unreadable"), { code: "EIO" }); });
      await assert.rejects(second.host.runNegotiatedBind(command, undefined, true, () => {}, actor, channel));
      assert.equal(dsh.counts.create, 0);
    }
  });
}

test("legacy switches and unilateral capability claims cannot publish task writes or input", async t => {
  const tree = makeTree(t), dsh = createDsh(["ws"]);
  const ctx = { sessionController: dsh.sessionController, get() {} };
  for (const enabled of [undefined, true]) {
    const bridge = new Bridge(ctx, { dataDir: join(tree.root, String(enabled)), platformTaskWritesEnabled: enabled });
    assert.equal(bridge.composeTaskResourceClaims(() => undefined), undefined);
    for (const method of ["task/input/chunk", "task/submit", "task/bind"]) {
      const scope = { authorize() {}, taskWrites: true, taskLease: { payload: { purpose: "task", requestedCaps: [method] } } };
      await assert.rejects(bridge.handleTaskRequest(scope, { id: "request", method, args: { bindChannel: channel } }), { code: "permission/denied" });
    }
  }
  assert.equal(dsh.counts.create, 0);
  assert.equal(dsh.counts.prompt, 0);
  console.log("production defaults", dsh.counts);
});
