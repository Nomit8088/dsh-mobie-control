import assert from "node:assert/strict";
import test from "node:test";
import { deviceActions, diagnosticLines, emptyList, failureLabel, foregroundConnectRetryMs, homeConnectionLabel, instanceAvailability, refreshedList, registrationLabel, sourceLabel } from "../src/ui/codex/platform-account-view.ts";

const device = { accountId: "me", deviceId: "this-phone", deviceKeyFingerprint: "device-key", approval: "approved", status: "enabled" };
const actions = state => deviceActions(state, device.accountId, device.deviceId, device.deviceKeyFingerprint);
const success = rows => ({ ok: true, value: rows });
const failure = { ok: false, error: "network", recoverable: true };

test("only a successful current lookup can offer registration or connection", () => {
  const initial = emptyList();
  assert.equal(actions(initial).canRegister, false);
  const failed = refreshedList(initial, failure, 1000);
  assert.equal(failed.rows, null);
  assert.equal(actions(failed).canRegister, false);
  assert.match(sourceLabel(failed), /未知/);
  for (const mismatch of [{ deviceId: "other-phone" }, { accountId: "other-account" }, { deviceKeyFingerprint: "other-key" }]) {
    const list = refreshedList(failed, success([{ ...device, ...mismatch }]), 2000);
    assert.equal(actions(list).canRegister, true);
    assert.equal(actions(list).approved, false);
  }
  const list = refreshedList(initial, success([device]), 2000);
  assert.equal(actions(list).approved, true);
  const stale = refreshedList(list, failure, 3000);
  assert.equal(stale.rows, list.rows);
  assert.equal(stale.checkedAt, 2000);
  assert.match(sourceLabel(stale), /已过期/);
  assert.equal(actions(stale).approved, false);
  assert.equal(actions(stale).canRegister, false);
  const fresh = refreshedList(stale, success([]), 4000);
  assert.equal(fresh.failure, null);
  assert.equal(actions(fresh).canRegister, true);
  assert.equal(actions(refreshedList(fresh, failure, 5000)).canRegister, false);
  assert.match(registrationLabel({ ...device, status: "revoked" }), /撤销/);
});

test("a revision gap allows the authoritative lease check while an explicit mode change blocks", () => {
  const host = { status: "enabled", approval: "approved", mode: "exclusive", exclusiveOwnerAccountId: "me", pendingModeOperationId: null,
    appliedRevision: 4, desiredRevision: 5 };
  assert.deepEqual(instanceAvailability(host, "me"), { connect: true, reason: "策略版本尚未同步，可尝试连接以核对此手机授权" });
  for (const patch of [{ pendingModeOperationId: "change" }, { mode: null }, { status: "disabled" }, { approval: "pending" }, { exclusiveOwnerAccountId: "other" }]) {
    assert.equal(instanceAvailability({ ...host, ...patch }, "me").connect, false);
  }
  assert.equal(instanceAvailability({ ...host, mode: "shared", exclusiveOwnerAccountId: null }, "me").connect, true);
});

test("diagnostic labels distinguish blocked grants, stages, network readiness and storage without free-form server data", () => {
  const failed = { ok: false, recoverable: false, error: "server", code: "permission/denied", stage: "activate", status: 403 };
  assert.match(failureLabel({ ...failed, detail: "missing-phone-grant" }, "连接实例"), /activate.*此手机缺少实例授权.*HTTP 403.*missing-phone-grant/);
  assert.match(failureLabel({ ...failed, detail: "missing-member" }, "连接实例"), /缺少实例成员资格/);
  assert.match(failureLabel({ ...failure, code: "ERR_TAILNET_PAUSED" }, "syncTime"), /syncTime.*暂停.*ERR_TAILNET_PAUSED/);
  assert.match(failureLabel({ ...failure, code: "ERR_BRIDGE_UNAVAILABLE", stage: "ws" }, "连接实例"), /ws.*暂未就绪.*ERR_BRIDGE_UNAVAILABLE/);
  assert.match(failureLabel({ ...failure, code: "ERR_BRIDGE_ENDPOINT_NOT_FOUND", stage: "ws" }, "连接实例"), /ws.*HTTP 404.*ERR_BRIDGE_ENDPOINT_NOT_FOUND/);
  assert.match(failureLabel({ ...failure, error: "storage", stage: "acceptScope" }, "连接实例"), /acceptScope.*安全存储/);
  assert.doesNotMatch(failureLabel({ ...failed, code: "secret-server-body", detail: "secret-detail" }, "连接实例"), /secret/);
  assert.match(failureLabel({ ok: false, error: "connection-unavailable", stage: "ws" }, "连接电脑"), /还没连上这台电脑，不用重新绑定/);
});

test("a transport failure stays visible and keeps retrying without asking to rebind", () => {
  const notice = "ws · 还没连上这台电脑，不用重新绑定 · connection-unavailable";
  assert.equal(homeConnectionLabel({
    showConnecting: true, connecting: false, networkReady: true, offlineLabel: null, denied: false, notice, presence: "online",
  }), `正在重试 · ${notice}`);
  assert.equal(homeConnectionLabel({
    showConnecting: false, connecting: false, networkReady: true, offlineLabel: null, denied: false, notice, presence: "online",
  }), notice);
  assert.equal(homeConnectionLabel({
    showConnecting: false, connecting: false, networkReady: true, offlineLabel: "书房电脑 离线", denied: false, notice: "", presence: "offline",
  }), "书房电脑 离线");
  assert.equal(foregroundConnectRetryMs(0, "ok"), 1000);
  assert.equal(foregroundConnectRetryMs(3, "ok"), null);
  assert.equal(foregroundConnectRetryMs(3, "stop"), null);
  assert.equal(foregroundConnectRetryMs(3, "retry"), 15000);
  assert.equal(foregroundConnectRetryMs(9, "retry"), 60000);
});

test("timeline text includes the five latest request paths, HTTP or transport outcome, and duration", () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ at: i * 1000, path: `/route-${i}`, status: 200, durationMs: 17 }));
  entries[5] = { at: 5000, path: "/api/v1/trust/time", code: "ERR_TAILNET_NOT_READY", durationMs: 41 };
  const lines = diagnosticLines(entries);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /\/route-1.*HTTP 200.*17 ms/);
  assert.match(lines[4], /\/api\/v1\/trust\/time.*ERR_TAILNET_NOT_READY.*41 ms/);
});

test("connection diagnostics keep stage timings and probe outcomes beside the latest HTTP requests", () => {
  const at = 1000;
  const dial = { path: "mobile/v3 connect", durationMs: 2100, outcome: "failed", trust: "reused",
    stages: { syncTime: 0, binding: 50, activate: 50, ws: 2000 }, code: "ERR_TAILNET_NOT_READY" };
  const probe = { path: "mobile/v3 foreground probe", durationMs: 32, outcome: "pong" };
  const attach = { path: "mobile/v3 attach", durationMs: 24, outcome: "connected", stages: { acquire: 0, acceptScope: 24 }, code: "private-detail" };
  const rows = [dial, probe, attach].map(connection => ({ at, path: connection.path, durationMs: connection.durationMs, connection }));
  for (let i = 0; i < 6; i++) rows.push({ at, path: `/request-${i}`, durationMs: 1 });
  const lines = diagnosticLines(rows);
  assert.equal(lines.length, 8);
  assert.match(lines[0], /建连.*连接失败.*2100 ms.*复用可信时间.*可信时间 0 ms.*WSS 2000 ms.*ERR_TAILNET_NOT_READY/);
  assert.match(lines[1], /前台探活.*收到心跳回应.*32 ms/);
  assert.match(lines[2], /会话接续.*连接成功.*等待连接 0 ms.*会话接续 24 ms/);
  assert.doesNotMatch(lines[2], /private-detail/);
  assert.doesNotMatch(lines.join("\n"), /request-0/);
});

test("diagnostics distinguish public fallback, observed relay, unknown paths and subscription recovery", () => {
  const events = [
    { path: "bot/v1 connect", route: "public-wss", fallback: true, durationMs: 2160 },
    { path: "bot/v1 path", route: "derp", durationMs: 120 },
    { path: "mobile/v3 path", route: "unknown", durationMs: 0 },
    { path: "mobile/v3 session", outcome: "resumed", warm: true, durationMs: 90 },
    { path: "bot/v1 retry", attempt: 2, delayMs: 3000, durationMs: 0 },
    { path: "mobile/v3 close", reason: "timeout", durationMs: 0 },
  ];
  const lines = diagnosticLines(events.map(connection => ({ at: 1, ...connection, connection: { ...connection, message: "private-value" } })));
  assert.match(lines[0], /Bot 已连接.*回退公网.*2160 ms/);
  assert.match(lines[1], /Bot 路径.*DERP 中继.*120 ms/);
  assert.match(lines[2], /工作台路径.*未知$/);
  assert.match(lines[3], /已显示最近内容.*复用历史记录.*90 ms/);
  assert.match(lines[4], /第 2 次.*3000 ms/);
  assert.match(lines[5], /工作台连接结束.*心跳超时/);
  assert.doesNotMatch(lines.join("\n"), /private-value/);
});
