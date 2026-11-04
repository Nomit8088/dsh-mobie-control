/**
 * Unit tests for the control-surface view model
 * (`apps/mobile/src/ui/codex/view-model.ts`).
 *
 * These cover the visual decisions that the screenshots encode: which dot a
 * chip shows, which hosts appear in the rail, how search narrows sessions and
 * what copy the empty/offline states use.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDeviceChips,
  chipStateFor,
  composerPlaceholder,
  emptySessionCopy,
  filterSessions,
  connectionHoldAction,
  hostConnectionCard,
  runningSummary,
  shortDir,
  workspaceActivityBadges,
  workspaceActivityLabel,
} from "../src/ui/codex/view-model.ts";

const hosts = [
  { hostId: "h_1", hostName: "nomit", revoked: false },
  { hostId: "h_2", hostName: "daisy", revoked: false },
  { hostId: "h_3", hostName: "retired", revoked: true },
];

test("chip state maps the connection phase for the current host", () => {
  assert.equal(chipStateFor({ kind: "ready", generation: 1, hostBootId: "b", since: 0 }, { isCurrentHost: true, revoked: false }), "online");
  assert.equal(chipStateFor({ kind: "handshaking" }, { isCurrentHost: true, revoked: false }), "reconnecting");
  assert.equal(chipStateFor({ kind: "reconnecting", attempt: 2, nextRetryInMs: 1000 }, { isCurrentHost: true, revoked: false }), "reconnecting");
  assert.equal(chipStateFor({ kind: "offline" }, { isCurrentHost: true, revoked: false }), "offline");
  assert.equal(chipStateFor({ kind: "fatal", message: "boom" }, { isCurrentHost: true, revoked: false }), "offline");
  // Revocation outranks everything: the chip must never claim a live link.
  assert.equal(chipStateFor({ kind: "ready", generation: 1, hostBootId: "b", since: 0 }, { isCurrentHost: true, revoked: true }), "revoked");
  // A non-current host is offline even while another binding is connected.
  assert.equal(chipStateFor({ kind: "ready", generation: 1, hostBootId: "b", since: 0 }, { isCurrentHost: false, revoked: false }), "offline");
});

test("device rail retains the saved computer order including revoked pairings and selects the current host", () => {
  const chips = buildDeviceChips(hosts, {
    currentHostId: "h_1",
    phase: { kind: "ready", generation: 1, hostBootId: "b", since: 0 },
  });
  assert.deepEqual(chips.map((chip) => chip.label), ["NOMIT", "DAISY", "RETIRED"]);
  assert.equal(chips[0].selected, true);
  assert.equal(chips[0].state, "online");
  assert.equal(chips[1].state, "offline");
  assert.equal(chips[2].state, "revoked");
});

test("selection follows host changes and remains empty when no host is selected", () => {
  for (const currentHostId of [null, "h_2"]) {
    const chips = buildDeviceChips(hosts, { currentHostId, phase: { kind: "offline" } });
    assert.deepEqual(chips.filter((chip) => chip.selected).map((chip) => chip.id), currentHostId === null ? [] : ["h_2"]);
  }
  assert.deepEqual(buildDeviceChips([], { currentHostId: null, phase: { kind: "offline" } }), []);
});

test("device rail preserves gateway presence without masking current reconnect state", () => {
  const chips = buildDeviceChips([
    { hostId: "h_1", hostName: "nomit", revoked: false, online: true },
    { hostId: "h_2", hostName: "daisy", revoked: false, online: true },
    { hostId: "h_3", hostName: "offline", revoked: false, online: false },
    { hostId: "h_4", hostName: "revoked", revoked: true, online: true },
  ], {
    currentHostId: "h_1",
    phase: { kind: "reconnecting", attempt: 1, nextRetryInMs: 1000 },
  });
  assert.deepEqual(chips.map(({ id, state }) => [id, state]), [
    ["h_1", "reconnecting"], ["h_2", "online"], ["h_3", "offline"], ["h_4", "revoked"],
  ]);
  assert.deepEqual(chips.filter((chip) => chip.selected).map((chip) => chip.id), ["h_1"]);
});

test("one connection card separates active progress from retry actions", () => {
  const host = { hostName: "daisy", revoked: false };
  const ready = { kind: "ready", generation: 1, hostBootId: "b", since: 0 };
  assert.equal(hostConnectionCard(ready, host), null);
  for (const phase of [{ kind: "connecting", attempt: 1 }, { kind: "handshaking" }]) {
    const card = hostConnectionCard(phase, host);
    assert.equal(card.busy, true);
    assert.equal(card.actionLabel, undefined);
    assert.match(card.title, /DAISY/);
    assert.doesNotMatch(card.title, /失败|无法连接/);
  }
  for (const phase of [{ kind: "offline" }, { kind: "fatal", message: "transport failure" }, { kind: "reconnecting", attempt: 2, nextRetryInMs: 1000 }]) {
    const card = hostConnectionCard(phase, host);
    assert.equal(card.busy, false);
    assert.ok(card.actionLabel);
  }
  assert.equal(hostConnectionCard({ kind: "handshaking" }, host).title, "正在认证 · DAISY");
  assert.equal(hostConnectionCard({ kind: "fatal", code: "auth/attempt-limit", message: "认证已连续失败 5 次，已停止自动重试。" }, host).description, "认证已连续失败 5 次，已停止自动重试。");
  assert.equal(connectionHoldAction({ kind: "handshaking" }), "stop");
  assert.equal(connectionHoldAction({ kind: "reconnecting", attempt: 2, nextRetryInMs: 1000 }), "stop");
  assert.equal(connectionHoldAction({ kind: "fatal", message: "stopped" }), "reconnect");
  assert.equal(connectionHoldAction({ kind: "offline" }), "reconnect");
  assert.equal(connectionHoldAction({ kind: "handshaking" }, true), null);
});

test("revocation overrides progress and offers pairing instead of reconnect", () => {
  const host = { hostName: "daisy", revoked: false };
  assert.equal(hostConnectionCard({ kind: "revoked", reason: "授权已失效" }, host).actionLabel, "重新配对");
  assert.deepEqual(hostConnectionCard({ kind: "connecting", attempt: 1 }, { ...host, revoked: true, revokedReason: "电脑已撤销授权" }), {
    title: "需要重新配对 · DAISY", description: "电脑已撤销授权", busy: false, actionLabel: "重新配对",
  });
});

test("session search matches title and cwd, case-insensitively", () => {
  const sessions = [
    { sessionId: "s_1", title: "Refactor Control Surface", cwd: "D:\\dev\\dsh-mobie-control" },
    { sessionId: "s_2", title: "修复配对二维码", cwd: "D:\\dev\\other" },
    { sessionId: "s_3" },
  ];
  assert.equal(filterSessions(sessions, "").length, 3);
  assert.deepEqual(filterSessions(sessions, "control").map((s) => s.sessionId), ["s_1"]);
  assert.deepEqual(filterSessions(sessions, "DSH-MOBIE").map((s) => s.sessionId), ["s_1"]);
  assert.deepEqual(filterSessions(sessions, "配对").map((s) => s.sessionId), ["s_2"]);
  assert.equal(filterSessions(sessions, "nothing-here").length, 0);
});

test("empty/offline copy and composer placeholder follow the connection", () => {
  assert.match(emptySessionCopy("NOMIT"), /NOMIT/);
  assert.equal(emptySessionCopy(undefined), "电脑端暂无会话。");
  // Connected: no prompt phrase in the box at all.
  assert.equal(composerPlaceholder({ kind: "ready", generation: 1, hostBootId: "b", since: 0 }), "");
  // Offline keeps the explanation, because that is why typing is disabled.
  assert.equal(composerPlaceholder({ kind: "offline" }), "连接电脑后可发送指令");
});

test("running summary only appears when something runs", () => {
  assert.equal(runningSummary([{ sessionId: "s_1" }]), undefined);
  assert.equal(runningSummary([{ sessionId: "s_1", running: true }, { sessionId: "s_2", running: true }]), "2 运行中");
});

test("workspace activity badges omit zeros and stay silent when running is unknown", () => {
  // Nothing happening: no chips at all, so idle workspaces stay quiet.
  assert.deepEqual(workspaceActivityBadges({ running: 0, pending: 0 }), []);
  // Unknown running (older host) must not print a number the host never sent.
  assert.deepEqual(workspaceActivityBadges({ pending: 0 }), []);
  assert.deepEqual(workspaceActivityBadges({ running: 2, pending: 1 }), ["2 运行中", "1 待审批"]);
  // Running is listed before pending: it is the state that changes on its own.
  assert.deepEqual(workspaceActivityBadges({ running: 1, pending: 0 }), ["1 运行中"]);
  assert.deepEqual(workspaceActivityBadges({ pending: 3 }), ["3 待审批"]);
});

test("workspace activity label is undefined when there is nothing to announce", () => {
  // A dangling comma in a row's accessibility label would be worse than silence.
  assert.equal(workspaceActivityLabel({ running: 0, pending: 0 }), undefined);
  assert.equal(workspaceActivityLabel({ running: 2, pending: 1 }), "2 运行中，1 待审批");
  assert.equal(workspaceActivityLabel({ running: 1, pending: 0 }), "1 运行中");
});

test("shortDir keeps the last two segments", () => {
  assert.equal(shortDir("D:\\dev\\agent_dev\\dsh-mobie-control"), "…/agent_dev/dsh-mobie-control");
  assert.equal(shortDir("/repo"), "/repo");
});
