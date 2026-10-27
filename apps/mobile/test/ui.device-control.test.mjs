import test from "node:test";
import assert from "node:assert/strict";
import { CAPABILITY_LABELS, defaultGrantActions, selectGrantResource, requestApprovalProblem, approveRequest, selectionConfirmationKey, pendingRequests, taskStateLabel } from "../src/screens/device-control-model.ts";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps } from "../src/store/fake-client.ts";

const file = { resourceId: "file:1", kind: "file", displayName: "实际账单.csv", identitySummary: "提供者文档", systemActions: ["read", "modify", "delete"] };
const request = (patch = {}) => ({ requestId: "r:1", sourceId: "host:1", taskId: "task:1", taskSummary: "汇总", targetSummary: "账单.csv", actions: ["read"], state: "pending", deadlineAt: new Date(Date.now() + 60_000).toISOString(), selectionRevision: 2, resolvedResource: file, needsSelection: false, dataDestination: "电脑及所选模型", ...patch });

test("device center pushes independent route and back returns to settings", () => {
  const store = createAppStore(createFakeDeps());
  store.getState().navigate({ name: "settings" });
  store.getState().navigate({ name: "device_control" });
  assert.equal(store.getState().routes.at(-1).name, "device_control");
  store.getState().back();
  assert.equal(store.getState().routes.at(-1).name, "settings");
});

test("capability states keep missing permission, offline conditions and unknown distinct", () => {
  assert.equal(new Set(Object.values(CAPABILITY_LABELS)).size, 7);
  assert.equal(CAPABILITY_LABELS.temporarily_unavailable, "临时不可用");
  assert.equal(CAPABILITY_LABELS.system_permission_required, "缺系统权限");
});

test("new writable directory excludes delete and never exceeds native action bits", () => {
  const directory = { ...file, kind: "directory", systemActions: ["read", "create", "modify", "delete"] };
  assert.deepEqual(defaultGrantActions(directory, true), ["read", "create", "modify"]);
  assert.deepEqual(defaultGrantActions(directory, false), ["read"]);
  assert.deepEqual(defaultGrantActions({ ...file, systemActions: [] }, true), []);
  assert.deepEqual(defaultGrantActions({ ...file, kind: "app", userId: "serial:1", systemActions: ["observe", "act"] }, true), ["observe"]);
});

test("cancelled native selector issues no grant or success-shaped draft", async () => {
  let grants = 0;
  const result = await selectGrantResource({ pickResource: async () => null, saveGrant: async () => grants++ }, "host:1", "file", false);
  assert.equal(result, null);
  assert.equal(grants, 0);
});

test("actual selection only prepares resource and action draft, saving remains explicit", async () => {
  const calls = [];
  const result = await selectGrantResource({ pickResource: async (options) => { calls.push(options); return file; }, saveGrant: async () => assert.fail("selection must not grant") }, "host:1", "file", true);
  assert.deepEqual(calls, [{ sourceId: "host:1", kind: "file", writable: true }]);
  assert.equal(result.resource, file);
  assert.deepEqual(result.actions, ["read", "modify"]);
});

test("unresolved, cancelled, expired and system-denied requests cannot approve", async () => {
  const invalid = [request({ needsSelection: true, resolvedResource: undefined }), request({ state: "cancelled" }), request({ deadlineAt: new Date(0).toISOString() }), request({ actions: ["create"] })];
  for (const value of invalid) {
    assert.notEqual(requestApprovalProblem(value), null);
    await assert.rejects(() => approveRequest({ decideRequest: async () => assert.fail("must not decide") }, value, false));
  }
});

test("different actual resource requires explicit difference acknowledgement and current selection revision", async () => {
  const changed = request({ state: "superseded", selectionChanged: true, originalTargetSummary: "原申请.csv" });
  const calls = [];
  const api = { decideRequest: async (input) => { calls.push(input); return { state: "approved" }; } };
  await assert.rejects(() => approveRequest(api, changed, false), /差异/);
  assert.equal(calls.length, 0);
  await approveRequest(api, changed, true);
  assert.deepEqual(calls, [{ requestId: "r:1", selectionRevision: 2, decision: "approved", acceptSelectionChange: true }]);
});

test("selection acknowledgement expires when actual identity, actions or revision changes", () => {
  const original = request({ selectionChanged: true });
  const key = selectionConfirmationKey(original);
  assert.notEqual(key, selectionConfirmationKey({ ...original, selectionRevision: 3 }));
  assert.notEqual(key, selectionConfirmationKey({ ...original, resolvedResource: { ...file, resourceId: "file:other" } }));
  assert.notEqual(key, selectionConfirmationKey({ ...original, actions: ["read", "modify"] }));
});

test("unconfirmed resource differences remain actionable after reopening, resolved originals do not", () => {
  const original = request({ state: "superseded", selectionChanged: true });
  const active = new Set(["task:1"]);
  assert.deepEqual(pendingRequests([original], active), [original]);
  const replacement = request({ requestId: "r:2", replacesRequestId: "r:1", state: "approved" });
  assert.deepEqual(pendingRequests([original, replacement], active), []);
  assert.deepEqual(pendingRequests([original], new Set()), []);
  assert.equal(taskStateLabel("waiting_authorization"), "等待手机授权");
  assert.equal(taskStateLabel("new-unknown-state"), "状态未知");
});

test("late kernel cancellation is never reported as approved", async () => {
  await assert.rejects(() => approveRequest({ decideRequest: async () => ({ state: "cancelled" }) }, request(), false), /未获批准/);
});
