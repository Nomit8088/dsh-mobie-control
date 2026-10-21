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
  runningSummary,
  shortDir,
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

test("device rail is 全部 plus the non-revoked hosts, uppercased", () => {
  const chips = buildDeviceChips(hosts, {
    scope: "all",
    currentHostId: "h_1",
    phase: { kind: "ready", generation: 1, hostBootId: "b", since: 0 },
  });
  assert.deepEqual(
    chips.map((chip) => chip.label),
    ["全部", "NOMIT", "DAISY"],
  );
  assert.equal(chips[0].selected, true);
  assert.equal(chips[1].state, "online");
  assert.equal(chips[2].state, "offline");
});

test("selecting a host marks exactly one chip", () => {
  const chips = buildDeviceChips(hosts, {
    scope: "h_2",
    currentHostId: "h_1",
    phase: { kind: "offline" },
  });
  assert.deepEqual(
    chips.filter((chip) => chip.selected).map((chip) => chip.id),
    ["h_2"],
  );
  assert.equal(chips[0].selected, false);
});

test("device rail preserves gateway presence without masking current reconnect state", () => {
  const chips = buildDeviceChips([
    { hostId: "h_1", hostName: "nomit", revoked: false, online: true },
    { hostId: "h_2", hostName: "daisy", revoked: false, online: true },
    { hostId: "h_3", hostName: "offline", revoked: false, online: false },
    { hostId: "h_4", hostName: "revoked", revoked: true, online: true },
  ], {
    scope: "h_1", currentHostId: "h_1",
    phase: { kind: "reconnecting", attempt: 1, nextRetryInMs: 1000 },
  });
  assert.deepEqual(chips.slice(1).map(({ id, state }) => [id, state]), [
    ["h_1", "reconnecting"], ["h_2", "online"], ["h_3", "offline"],
  ]);
  assert.deepEqual(chips.filter((chip) => chip.selected).map((chip) => chip.id), ["h_1"]);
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

test("shortDir keeps the last two segments", () => {
  assert.equal(shortDir("D:\\dev\\agent_dev\\dsh-mobie-control"), "…/agent_dev/dsh-mobie-control");
  assert.equal(shortDir("/repo"), "/repo");
});
