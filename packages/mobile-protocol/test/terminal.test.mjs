import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_CAPABILITIES,
  CAP_TERMINAL,
  ERROR_DEFINITIONS,
  PERSONAL_METHODS,
  TERMINAL_LIMITS,
  TERMINAL_METHODS,
  chunkTerminalScreen,
  isTerminalMethod,
  parsePersonalRpc,
  parseTerminalAttachArgs,
  parseTerminalAttachValue,
  parseTerminalCreateArgs,
  parseTerminalEventFrame,
  parseTerminalHandBackArgs,
  parseTerminalHandBackValue,
  parseTerminalInputArgs,
  parseTerminalListValue,
  parseTerminalRenameArgs,
  parseTerminalResizeArgs,
} from "../lib/index.js";

const SAMPLE_SHELL = { path: "/bin/zsh", name: "zsh", args: ["-i"] };
const SAMPLE_TERMINAL = {
  id: "term_01",
  title: "zsh",
  shell: SAMPLE_SHELL,
  cwd: "/workspace/demo",
  cols: 80,
  rows: 24,
  state: "running",
  exitCode: null,
  origin: "user",
  control: "user",
};

test("terminal capability, methods, and error codes are registered", () => {
  assert.equal(CAP_TERMINAL, "terminal/v1");
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_TERMINAL));
  assert.equal(TERMINAL_METHODS.length, 11);
  for (const method of TERMINAL_METHODS) {
    assert.equal(isTerminalMethod(method), true);
    assert.ok(PERSONAL_METHODS.workbench.includes(method));
  }
  assert.equal(isTerminalMethod("terminal/unknown"), false);
  assert.ok(ERROR_DEFINITIONS["terminal/unavailable"]);
  assert.ok(ERROR_DEFINITIONS["terminal/limit-reached"]);
  assert.ok(ERROR_DEFINITIONS["terminal/control-unavailable"]);
});

test("terminal argument parsers accept valid payloads and reject invalid shapes", () => {
  const created = parseTerminalCreateArgs({
    sessionId: "sess-1",
    terminalId: "term_01",
    cols: 80,
    rows: 24,
    shellPath: "/bin/zsh",
  });
  assert.equal(created.terminalId, "term_01");
  assert.throws(() => parseTerminalCreateArgs({ sessionId: "sess-1", terminalId: "../bad", cols: 80, rows: 24 }), /terminalId/);
  assert.throws(() => parseTerminalCreateArgs({ sessionId: "sess-1", terminalId: "ok", cols: 1, rows: 24 }), /cols/);
  assert.throws(() => parseTerminalCreateArgs({ sessionId: "sess-1", terminalId: "ok", cols: 80, rows: 24, extra: true }), /unexpected field/);

  const renamed = parseTerminalRenameArgs({ sessionId: "sess-1", terminalId: "term_01", title: "  Build Shell  " });
  assert.equal(renamed.title, "Build Shell");
  assert.throws(() => parseTerminalRenameArgs({ sessionId: "sess-1", terminalId: "term_01", title: "   " }), /title/);

  const hb = parseTerminalHandBackArgs({ sessionId: "sess-1", terminalId: "term_01", confirmed: false });
  assert.equal(hb.confirmed, false);
  assert.throws(() => parseTerminalHandBackArgs({ sessionId: "sess-1", terminalId: "term_01", confirmed: "yes" }), /confirmed/);

  const att = parseTerminalAttachArgs({ sessionId: "sess-1", terminalId: "term_01", retain: true });
  assert.equal(att.retain, true);

  const inp = parseTerminalInputArgs({ attachId: "att_1", sequence: 1, data: "ls\r", typed: true });
  assert.equal(inp.typed, true);
  assert.throws(() => parseTerminalInputArgs({ attachId: "att_1", sequence: 0, data: "ls" }), /sequence/);
  assert.throws(() => parseTerminalInputArgs({ attachId: "att_1", sequence: 1, data: "" }), /data/);
  assert.throws(() => parseTerminalInputArgs({ attachId: "att_1", sequence: 1, data: "x".repeat(TERMINAL_LIMITS.maxInputBytes + 1) }), /maxInputBytes/);

  const rsz = parseTerminalResizeArgs({ attachId: "att_1", sequence: 2, cols: 100, rows: 32 });
  assert.equal(rsz.cols, 100);
  assert.throws(() => parseTerminalResizeArgs({ attachId: "att_1", sequence: 2, cols: 501, rows: 32 }), /cols/);
});

test("terminal response and event parsers validate strict shapes", () => {
  const list = parseTerminalListValue({
    items: [
      SAMPLE_TERMINAL,
      { ...SAMPLE_TERMINAL, id: "ag-1", origin: "agent", control: "agent", sandboxMode: "workspace-write" },
    ],
  });
  assert.equal(list.items.length, 2);
  assert.equal(list.items[1].sandboxMode, "workspace-write");

  assert.equal(parseTerminalHandBackValue({ outcome: "needs-confirmation" }).outcome, "needs-confirmation");
  assert.throws(() => parseTerminalHandBackValue({ outcome: "bogus" }));

  const attached = parseTerminalAttachValue({ attachId: "att-1", terminal: SAMPLE_TERMINAL, writable: true });
  assert.equal(attached.writable, true);

  const snap = parseTerminalEventFrame({
    t: "terminal/snapshot",
    attachId: "att-1",
    sequence: 0,
    screen: "hello",
    chunkIndex: 0,
    chunkCount: 1,
    terminal: SAMPLE_TERMINAL,
    writable: true,
  });
  assert.equal(snap.t, "terminal/snapshot");

  assert.throws(() => parseTerminalEventFrame({
    t: "terminal/snapshot",
    attachId: "att-1",
    sequence: 0,
    screen: "hello",
    chunkIndex: 1,
    chunkCount: 1,
    terminal: SAMPLE_TERMINAL,
    writable: true,
  }));

  const ack = parseTerminalEventFrame({ t: "terminal/ack", attachId: "att-1", sequence: 1, refusal: "read-only" });
  assert.equal(ack.t, "terminal/ack");

  const closed = parseTerminalEventFrame({ t: "terminal/closed", attachId: "att-1", reason: "revoked" });
  assert.equal(closed.t, "terminal/closed");
});

test("personal direct workbench RPC allowlist accepts valid terminal calls and rejects wildcards", () => {
  const ok = parsePersonalRpc({
    t: "req",
    id: "req-1",
    method: "terminal/create",
    args: { sessionId: "sess_1", terminalId: "term_1", cols: 80, rows: 24 },
  }, "workbench");
  assert.ok(ok);
  assert.equal(ok.method, "terminal/create");

  const okInput = parsePersonalRpc({
    t: "req",
    id: "req-2",
    method: "terminal/input",
    args: { attachId: "att-1", sequence: 1, data: "pwd\r", typed: true },
  }, "workbench");
  assert.ok(okInput);

  const rejectedWildcard = parsePersonalRpc({
    t: "req",
    id: "req-3",
    method: "terminal/list",
    args: { sessionId: "sess*" },
  }, "workbench");
  assert.equal(rejectedWildcard, null);

  const rejectedBot = parsePersonalRpc({
    t: "req",
    id: "req-4",
    method: "terminal/list",
    args: { sessionId: "sess_1" },
  }, "bot");
  assert.equal(rejectedBot, null);
});

test("chunkTerminalScreen splits large screens without tearing UTF-16 surrogate pairs", () => {
  const emoji = "🚀"; // 2 UTF-16 code units
  const body = "a".repeat(1023) + emoji + "b".repeat(20);
  const chunks = chunkTerminalScreen(body, 1024);
  assert.equal(chunks.length, 2);
  assert.equal(chunks.join(""), body);
  // First chunk should back off by 1 code unit so the high surrogate stays with its low surrogate.
  assert.equal(chunks[0].length, 1023);
  assert.ok(chunks[1].startsWith(emoji));
});
