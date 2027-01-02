import test from "node:test";
import assert from "node:assert/strict";
import { TerminalEmulator, resolveColorCss } from "../src/terminal/emulator.ts";
import {
  DEFAULT_TERMINAL_CURSOR_STYLE,
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_THEME,
  TERMINAL_THEME_OPTIONS,
  normalizeTerminalCursorStyle,
  normalizeTerminalFontSize,
  normalizeTerminalTheme,
  resolveTerminalFontMetrics,
  resolveTerminalPalette,
} from "../src/theme/terminal-themes.ts";
import { TerminalSessionController } from "../src/store/terminal.ts";

test("TerminalEmulator handles ANSI SGR, 256-color, TrueColor, alt-screen, CJK, DSR, and scrollback", () => {
  const replies = [];
  const titles = [];
  const emu = new TerminalEmulator({
    cols: 20,
    rows: 4,
    scrollback: 10,
    onReply: (data) => replies.push(data),
    onTitleChange: (title) => titles.push(title),
  });

  emu.write("\x1b]2;zsh - demo\x07");
  assert.deepEqual(titles, ["zsh - demo"]);

  emu.write("\x1b[1;32mOK\x1b[0m \x1b[38;5;208morange\x1b[0m\r\n");
  emu.write("\x1b[38;2;12;34;56m中文测试\x1b[0m\r\n");
  emu.write("\x1b[6n");
  assert.deepEqual(replies, ["\x1b[3;1R"]);

  const visible = emu.getVisibleText();
  assert.equal(visible[0], "OK orange");
  assert.equal(visible[1], "中文测试");

  const rendered = emu.getAllRenderLines();
  assert.equal(rendered.lines[0].spans[0].bold, true);
  assert.equal(rendered.lines[0].spans[0].fg, 2);
  assert.equal(rendered.lines[0].spans[2].fg, 208);
  assert.equal(rendered.lines[1].spans[0].fg, 0x1000000 | (12 << 16) | (34 << 8) | 56);
  assert.equal(resolveColorCss(rendered.lines[1].spans[0].fg, []), "rgb(12,34,56)");

  // Alternate screen preserves main screen
  emu.write("\x1b[?1049hALT MODE");
  assert.equal(emu.getState().altScreen, true);
  assert.equal(emu.getVisibleText()[0], "ALT MODE");
  emu.write("\x1b[?1049l");
  assert.equal(emu.getState().altScreen, false);
  assert.equal(emu.getVisibleText()[0], "OK orange");

  // Scrollback captures scrolled-off lines
  emu.write("L3\r\nL4\r\nL5\r\nL6\r\n");
  assert.ok(emu.getState().scrollbackCount >= 2);
});

test("terminal-themes normalizes preferences and resolves all 5 themes", () => {
  assert.equal(TERMINAL_THEME_OPTIONS.length, 5);
  assert.equal(normalizeTerminalTheme("invalid"), DEFAULT_TERMINAL_THEME);
  assert.equal(normalizeTerminalFontSize("huge"), DEFAULT_TERMINAL_FONT_SIZE);
  assert.equal(normalizeTerminalCursorStyle("dot"), DEFAULT_TERMINAL_CURSOR_STYLE);

  const followLight = resolveTerminalPalette("follow-app", "light");
  const followDark = resolveTerminalPalette("follow-app", "dark");
  assert.equal(followLight.isDark, false);
  assert.equal(followDark.isDark, true);
  assert.notEqual(followLight.background, followDark.background);

  const warm = resolveTerminalPalette("warm-light", "dark");
  assert.equal(warm.isDark, false);
  const forest = resolveTerminalPalette("forest-ink", "light");
  assert.equal(forest.isDark, true);

  assert.ok(resolveTerminalFontMetrics("compact").px < resolveTerminalFontMetrics("standard").px);
  assert.ok(resolveTerminalFontMetrics("standard").px < resolveTerminalFontMetrics("comfortable").px);
});

function createMockTransport(options = {}) {
  const eventListeners = new Set();
  const disconnectListeners = new Set();
  const calls = [];
  let items = options.items ?? [];
  let nextAttach = 1;

  const transport = {
    scopeKey: options.scopeKey ?? "managed:h1:b1:r1",
    available: true,
    async list(sessionId) {
      calls.push({ method: "list", sessionId });
      return {
        items,
        environment: {
          cwd: "/workspace/app",
          maxInputBytes: 65536,
          maxBufferedBytes: 262144,
          maxCols: 500,
          maxRows: 200,
          scrollback: 5000,
        },
      };
    },
    async environment() {
      return { cwd: "/workspace/app", maxInputBytes: 65536, maxBufferedBytes: 262144, maxCols: 500, maxRows: 200, scrollback: 5000 };
    },
    async shells() {
      return { shells: [{ path: "/bin/zsh", name: "zsh", args: ["-l"] }] };
    },
    async create(args) {
      calls.push({ method: "create", args });
      const created = {
        id: args.terminalId,
        title: "zsh",
        shell: { path: "/bin/zsh", name: "zsh", args: ["-l"] },
        cwd: "/workspace/app",
        cols: args.cols,
        rows: args.rows,
        state: "running",
        exitCode: null,
        origin: "user",
        control: "user",
      };
      items = [...items, created];
      return { terminal: created };
    },
    async rename(args) {
      calls.push({ method: "rename", args });
      items = items.map((t) => (t.id === args.terminalId ? { ...t, title: args.title } : t));
    },
    async close(args) {
      calls.push({ method: "close", args });
      items = items.filter((t) => t.id !== args.terminalId);
    },
    async handBack(args) {
      calls.push({ method: "handBack", args });
      if (!args.confirmed) return { outcome: "needs-confirmation" };
      items = items.map((t) => (t.id === args.terminalId ? { ...t, control: "agent" } : t));
      return { outcome: "returned" };
    },
    async attach(args) {
      calls.push({ method: "attach", args });
      const found = items.find((t) => t.id === args.terminalId) ?? items[0];
      return { attachId: `att_${nextAttach++}`, terminal: found, writable: options.writable ?? true };
    },
    async detach(args) {
      calls.push({ method: "detach", args });
    },
    async input(args) {
      calls.push({ method: "input", args });
      return { accepted: true };
    },
    async resize(args) {
      calls.push({ method: "resize", args });
      return { accepted: true };
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    subscribeDisconnect(listener) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    emit(frame) {
      for (const l of eventListeners) l(frame);
    },
    disconnect(reason) {
      for (const l of disconnectListeners) l(reason);
    },
    calls,
  };
  return transport;
}

test("TerminalSessionController assembles chunked snapshots, buffers interleaved output, enforces zero-replay disconnect, and detaches without closing", async () => {
  const transport = createMockTransport();
  const sinkLog = [];
  const controller = new TerminalSessionController(transport, "sess-1", {
    onSnapshot: (screen, cols, rows) => sinkLog.push({ type: "snapshot", screen, cols, rows }),
    onOutput: (data) => sinkLog.push({ type: "output", data }),
    onClear: () => sinkLog.push({ type: "clear" }),
  });

  // Auto-creates when empty
  await controller.open(90, 28, true);
  const snap = controller.getSnapshot();
  assert.equal(snap.items.length, 1);
  assert.equal(snap.status, "connected");
  assert.ok(snap.attachId);

  const term = snap.items[0];
  // Emit chunked snapshot with an output frame interleaved before chunk 2 arrives
  transport.emit({
    t: "terminal/snapshot",
    attachId: snap.attachId,
    sequence: 0,
    screen: "PART1-",
    chunkIndex: 0,
    chunkCount: 2,
    terminal: term,
    writable: true,
  });
  transport.emit({
    t: "terminal/output",
    attachId: snap.attachId,
    sequence: 1,
    data: "LIVE",
  });
  assert.equal(sinkLog.length, 0, "output must wait until snapshot completes");

  transport.emit({
    t: "terminal/snapshot",
    attachId: snap.attachId,
    sequence: 0,
    screen: "PART2",
    chunkIndex: 1,
    chunkCount: 2,
    terminal: term,
    writable: true,
  });
  assert.deepEqual(sinkLog, [
    { type: "snapshot", screen: "PART1-PART2", cols: 90, rows: 28 },
    { type: "output", data: "LIVE" },
  ]);

  // Typed input vs DSR auto-reply
  assert.equal(await controller.sendInput("ls\r", true), true);
  assert.equal(await controller.sendInput("\x1b[1;1R", false), true);
  const inputs = transport.calls.filter((c) => c.method === "input");
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].args.typed, true);
  assert.equal(inputs[1].args.typed, false);
  assert.ok(inputs[1].args.sequence > inputs[0].args.sequence);

  // Disconnect immediately locks input (zero offline replay)
  transport.disconnect("network-lost");
  assert.equal(controller.getSnapshot().status, "disconnected");
  assert.equal(await controller.sendInput("should-not-send\r", true), false);
  assert.equal(transport.calls.filter((c) => c.method === "input").length, 2);

  // Dispose never calls terminal/close
  controller.dispose();
  assert.equal(transport.calls.filter((c) => c.method === "close").length, 0);
});

test("TerminalSessionController handles Agent terminal takeover, hand-back confirmation, and read-only refusal", async () => {
  const agentTerm = {
    id: "agent-t1",
    title: "Agent Build",
    shell: { path: "/bin/zsh", name: "zsh", args: ["-l"] },
    cwd: "/workspace/app",
    cols: 80,
    rows: 24,
    state: "running",
    exitCode: null,
    origin: "agent",
    control: "agent",
    sandboxMode: "workspace-write",
  };
  const transport = createMockTransport({ items: [agentTerm] });
  const controller = new TerminalSessionController(transport, "sess-1");

  await controller.open(80, 24, false);
  assert.ok(controller.getSnapshot().banner?.text.includes("Agent 终端"));

  // User types → host transitions control to user
  transport.emit({
    t: "terminal/state",
    attachId: controller.getSnapshot().attachId,
    terminal: { ...agentTerm, control: "user" },
    writable: true,
  });
  assert.equal(controller.getSnapshot().banner?.action, "handback");

  // Hand-back requires confirmation first
  const hb1 = await controller.requestHandBack("agent-t1", false);
  assert.equal(hb1, "needs-confirmation");
  assert.equal(controller.getSnapshot().pendingHandBackConfirm?.terminalId, "agent-t1");

  const hb2 = await controller.requestHandBack("agent-t1", true);
  assert.equal(hb2, "returned");
  assert.equal(controller.getSnapshot().pendingHandBackConfirm, null);

  // Read-only refusal locks typed input
  transport.emit({
    t: "terminal/ack",
    attachId: controller.getSnapshot().attachId,
    sequence: 1,
    refusal: "read-only",
  });
  assert.equal(controller.getSnapshot().status, "readonly");
  assert.equal(await controller.sendInput("blocked", true), false);

  controller.dispose();
  assert.equal(transport.calls.filter((c) => c.method === "detach").length, 1);
  assert.equal(transport.calls.filter((c) => c.method === "close").length, 0);
});
