import assert from "node:assert/strict";
import test from "node:test";
import { botDshGrantChange, canShowBotDshHosts, openBotDshReceipt, scopedDshHosts, scopedDshTasks } from "../src/store/bot-dsh-view.ts";
import { formatBotConfirmation, getBotConfirmationActions } from "../src/ui/codex/bot-ui-helpers.ts";

const nodeId = "bn_" + "1".repeat(32);
const hostId = "h_" + "2".repeat(32);
const otherHostId = "h_" + "3".repeat(32);
const registrationId = "reg_AAAAAAAAAAAAAAAAAAAAAA";
const host = { hostId, displayName: "Studio", displayAlias: "Work", status: "revoked", grantEpoch: 2, revision: 4 };
const directory = { nodeId, hosts: [host] };
const receipt = { hostId, hostName: "Studio", workspaceName: "Project", sessionId: "session-42" };

test("T19 space access intersects Bot hosts, revision and grant, removing hidden tasks and auxiliary views", () => {
  const grant = { botId: "A", spaceId: "space", enabled: true, revision: 2,
    resources: [{ resourceType: "dsh-host", resourceId: hostId, actions: ["dispatch"] }] };
  const allowed = (patch = {}, hosts = [hostId, otherHostId]) => scopedDshHosts(new Set(hosts), [{ ...grant, ...patch }], "A", "space", 2);
  for (const patch of [{ enabled: false }, { botId: "B" }, { spaceId: "elsewhere" }, { revision: 1 }, { resources: [] }]) {
    assert.equal(allowed(patch).size, 0);
  }
  assert.equal(allowed({}, [otherHostId]).size, 0);
  assert.deepEqual([...allowed()], [hostId]);
  const items = [{ target: { hostId } }, { target: { hostId: otherHostId } }];
  const task = scopedDshTasks({ items, summaryItems: items, knownHosts: items.map(i => i.target), hostFilter: otherHostId,
    detail: { task: items[1] }, localDrafts: { hidden: { hostId: otherHostId } }, selectedTaskId: "hidden", queue: {}, files: {} }, allowed());
  assert.deepEqual(task.items, [items[0]]);
  assert.deepEqual(task.summaryItems, [items[0]]);
  assert.deepEqual(task.knownHosts, [{ hostId }]);
  assert.deepEqual(task.localDrafts, {});
  for (const field of ["detail", "selectedTaskId", "queue", "files", "hostFilter"]) assert.equal(task[field], null);
});

test("connector hub hides DSH until a current host directory and any explicit Bot both authorize it", () => {
  const global = { current: true, hasBotTarget: false, botAuthorized: false };
  const bot = { ...global, hasBotTarget: true, activeNodeId: nodeId };
  assert.equal(canShowBotDshHosts(null, global), false);
  assert.equal(canShowBotDshHosts({ nodeId, hosts: [] }, global), false);
  assert.equal(canShowBotDshHosts(directory, { ...global, current: false }), false);
  assert.equal(canShowBotDshHosts(directory, global), true);
  assert.equal(canShowBotDshHosts(directory, bot), false);
  assert.equal(canShowBotDshHosts(directory, { ...bot, botAuthorized: true }), true);
  assert.equal(canShowBotDshHosts(directory, { ...bot, botAuthorized: true, activeNodeId: "bn_" + "4".repeat(32) }), false);
  assert.deepEqual(botDshGrantChange(directory, hostId, true, registrationId), {
    nodeId, hostId, enabled: true, expectedRevision: 4, registrationId,
  });
  assert.equal(botDshGrantChange(directory, hostId, false, registrationId), null);
  assert.equal(botDshGrantChange(directory, otherHostId, true, registrationId), null);
});

test("DSH dispatch and stop confirmations show exact target fields and never offer turn-wide approval", () => {
  const confirmation = {
    toolName: "bot_dsh_dispatch", allowTurnGrant: true, argsPreview: {
      ...receipt, action: "send_to_session", sessionName: "Release tests", instruction: "Run the test suite\nRecord the result",
    },
  };
  const dispatch = formatBotConfirmation(confirmation);
  assert.equal(dispatch.title, "续发至 DSH 会话");
  assert.deepEqual(dispatch.rows.map(({ value }) => value), [receipt.hostName, hostId, receipt.workspaceName,
    receipt.sessionId, "Release tests", "Run the test suite\nRecord the result"]);
  assert.equal(getBotConfirmationActions(confirmation).allowTurnGrant, false);
  const stop = { toolName: "bot_dsh_stop", allowTurnGrant: true, argsPreview: { ...receipt, action: "stop" } };
  const preview = formatBotConfirmation(stop);
  assert.equal(preview.title, "请求停止指定 DSH 会话的当前回合");
  assert.match(preview.summary, /会话尾号 ssion-42。.*执行时.*当前回合.*可能与预览时不同.*工作台核对/);
  assert.deepEqual(preview.rows.map(row => row.value), [receipt.hostName, hostId, receipt.workspaceName, receipt.sessionId]);
  assert.deepEqual(getBotConfirmationActions(stop), { allowTurnGrant: false, approveOnceLabel: "允许停止",
    confirmOnceAgainLabel: "再次点击 · 确认停止", rejectLabel: "拒绝" });
  assert.equal(formatBotConfirmation({ ...stop, argsPreview: { ...stop.argsPreview, sessionId: undefined } }).approvalDisabled, true);
  assert.equal(formatBotConfirmation({ ...confirmation, argsPreview: { ...confirmation.argsPreview, action: "create_and_send", sessionId: undefined } }).title,
    "新建 DSH 会话并派发");
  assert.equal(getBotConfirmationActions({ ...confirmation, toolName: "bot_computer_exec" }).allowTurnGrant, true);
});

test("receipt navigation opens only the exact host, registration, and managed workbench session", async () => {
  let active = { hostId, registrationId };
  let sessionId = receipt.sessionId;
  let current = true;
  let pending;
  let resolve;
  const business = {
    openHostSession: (target, isCurrent) => {
      assert.equal(isCurrent(), true);
      assert.deepEqual(target, { hostId, displayName: receipt.hostName, sessionId: receipt.sessionId, registrationId });
      return pending ?? Promise.resolve({ ok: true });
    },
    getSnapshot: () => ({ active, sessionId }),
  };
  assert.equal(await openBotDshReceipt(business, receipt, registrationId, () => current), "opened");
  active = { hostId: otherHostId, registrationId };
  assert.equal(await openBotDshReceipt(business, receipt, registrationId, () => current), "unavailable");
  active = { hostId, registrationId };
  sessionId = "different-session";
  assert.equal(await openBotDshReceipt(business, receipt, registrationId, () => current), "unavailable");
  pending = new Promise(done => { resolve = done; });
  const attempt = openBotDshReceipt(business, receipt, registrationId, () => current);
  current = false;
  resolve({ ok: true });
  assert.equal(await attempt, "stale");
});
