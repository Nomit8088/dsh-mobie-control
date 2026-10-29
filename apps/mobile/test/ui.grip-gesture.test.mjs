/**
 * Shared grip lifecycle regressions. The hook runs against persistent memo/ref/
 * state slots and committed effect cleanups, with a deterministic native-clock
 * substitute. RN's PanResponder boundary is stubbed; this is not device testing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks, createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { dropHostTargetIndex } from "../src/ui/codex/host-organization.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const hookUrl = new URL("useLongPressDrag.ts", root).href;
const reactStubUrl = "grip-test:react";
const rnStubUrl = "grip-test:react-native";
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === hookUrl) {
      if (specifier === "react") return { url: reactStubUrl, shortCircuit: true };
      if (specifier === "react-native") return { url: rnStubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === reactStubUrl) return { format: "module", shortCircuit: true, source: `
      export const useRef = (value) => globalThis.__gripTest.useRef(value);
      export const useState = (value) => globalThis.__gripTest.useState(value);
      export const useMemo = (factory, deps) => globalThis.__gripTest.useMemo(factory, deps);
      export const useEffect = (effect, deps) => globalThis.__gripTest.useEffect(effect, deps);
    ` };
    if (url === rnStubUrl) return { format: "module", shortCircuit: true, source: `
      export const PanResponder = { create: (config) => globalThis.__gripTest.create(config) };
    ` };
    return next(url, context);
  },
});
const { DRAG_HOLD_MS, DRAG_MOVE_THRESHOLD, PRESSABLE_RESERVED_KEYS, useLongPressDrag } = await import(hookUrl);
const at = (pageY, touches = 1) => ({ nativeEvent: { pageY, touches: Array.from({ length: touches }, () => ({ pageY })) } });
const gesture = (dy = 0, dx = 0, numberActiveTouches = 1) => ({ dy, dx, numberActiveTouches });
const equalDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));

function mount(t, overrides = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let slot = 0, dirty = false, unmounted = false;
  const slots = [], pendingEffects = [], calls = [];
  let options = {
    draggable: true, rowId: "row-1", index: 0, scopeKey: "host:binding:workspace",
    getRowStep: () => 100,
    targetSlotFor: (dy) => dropHostTargetIndex(0, Math.round(dy / 100), 3),
    onTap: () => calls.push(["tap"]),
    onDragStart: (...args) => calls.push(["start", ...args]),
    onDragMove: (...args) => calls.push(["move", ...args]),
    onDragEnd: (...args) => calls.push(["end", ...args]),
    ...overrides,
  };
  const runtime = {
    config: null, creates: 0, renders: 0, grip: null,
    useRef(value) {
      const index = slot++;
      if (!(index in slots)) slots[index] = { current: value };
      return slots[index];
    },
    useState(value) {
      const index = slot++;
      if (!(index in slots)) slots[index] = { value: typeof value === "function" ? value() : value };
      return [slots[index].value, (next) => {
        assert.equal(unmounted, false, "setState after unmount is a lifecycle error");
        const value = typeof next === "function" ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; }
      }];
    },
    useMemo(factory, deps) {
      const index = slot++;
      if (!(index in slots) || !equalDeps(slots[index].deps, deps)) slots[index] = { value: factory(), deps };
      return slots[index].value;
    },
    useEffect(effect, deps) {
      const index = slot++;
      if (!(index in slots) || !equalDeps(slots[index].deps, deps)) {
        const previous = slots[index];
        slots[index] = { deps, cleanup: previous?.cleanup, effect };
        pendingEffects.push(() => {
          slots[index].cleanup?.();
          slots[index].cleanup = effect();
        });
      }
    },
    create(config) {
      runtime.config = config; runtime.creates++;
      return { panHandlers: {
        onResponderGrant: config.onPanResponderGrant,
        onResponderStart: config.onPanResponderStart,
        onResponderMove: config.onPanResponderMove,
        onResponderRelease: config.onPanResponderRelease,
        onResponderTerminate: config.onPanResponderTerminate,
      } };
    },
    render(patch) {
      if (patch) options = { ...options, ...patch };
      assert.equal(unmounted, false);
      slot = 0; dirty = false; runtime.renders++;
      globalThis.__gripTest = runtime;
      runtime.grip = useLongPressDrag(options);
      while (pendingEffects.length) pendingEffects.shift()();
      runtime.flush();
      return runtime.grip;
    },
    flush() { if (dirty && !unmounted) runtime.render(); },
    advance(ms = DRAG_HOLD_MS) { t.mock.timers.tick(ms); runtime.flush(); },
    fire(name, event, state) { runtime.config[name](event, state); runtime.flush(); },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      for (const slot of slots) slot?.cleanup?.();
    },
  };
  runtime.render(); t.after(() => runtime.unmount());
  return { calls, runtime, grant: (y = 500) => runtime.fire("onPanResponderGrant", at(y), gesture()),
    move: (y, dy = y - 500, dx = 0) => runtime.fire("onPanResponderMove", at(y), gesture(dy, dx)),
    release: (y = 500) => runtime.fire("onPanResponderRelease", at(y, 0), gesture(y - 500, 0, 0)) };
}

test("hold starts after the deadline with the row's pitch and absolute pointer position", (t) => {
  const { calls, runtime, grant } = mount(t);
  grant(); runtime.advance(DRAG_HOLD_MS - 1);
  assert.deepEqual(calls, []);
  runtime.advance(1);
  assert.deepEqual(calls, [["start", "row-1", 0, 100, 500]]);
  assert.equal(runtime.grip.pressed, true);
});

test("missing initial native pageY falls back to the responder's initial coordinate", (t) => {
  const { calls, runtime } = mount(t);
  runtime.fire("onPanResponderGrant", { nativeEvent: { touches: [{}] } }, { ...gesture(), y0: 500 });
  runtime.advance();
  assert.deepEqual(calls[0], ["start", "row-1", 0, 100, 500]);
  runtime.fire("onPanResponderRelease", at(705, 0), gesture(205, 0, 0));
  assert.deepEqual(calls.slice(-2), [["move", 205, 2, 705], ["end", 2, 0]]);
});

test("unavailable initial absolute coordinates remain optional and use relative movement safely", (t) => {
  const { calls, runtime } = mount(t);
  runtime.fire("onPanResponderGrant", { nativeEvent: { pageY: NaN, touches: [{}] } }, gesture());
  runtime.advance();
  assert.deepEqual(calls[0], ["start", "row-1", 0, 100, undefined]);
  runtime.fire("onPanResponderMove", at(620), gesture(120));
  runtime.fire("onPanResponderRelease", at(705, 0), gesture(205, 0, 0));
  assert.deepEqual(calls.slice(-2), [["move", 205, 2, 705], ["end", 2, 0]]);
});

test("a wobbly fingertip survives the hold instead of failing at the old four-pixel threshold", (t) => {
  const { calls, runtime, grant, move } = mount(t);
  assert.ok(DRAG_MOVE_THRESHOLD >= 10 && DRAG_MOVE_THRESHOLD <= 16);
  grant(); move(508, 8, 6); runtime.advance();
  assert.deepEqual(calls, [["start", "row-1", 0, 100, 508]]);
});

for (const direction of ["vertical", "horizontal"]) {
  test(`${direction} scroll before hold cancels both reorder and tap even after returning to origin`, (t) => {
    const { calls, runtime, grant, move, release } = mount(t);
    grant();
    move(direction === "vertical" ? 520 : 500, direction === "vertical" ? 20 : 0, direction === "horizontal" ? 20 : 0);
    move(500, 0, 0); runtime.advance(); release();
    assert.deepEqual(calls, []);
    assert.equal(runtime.grip.pressed, false);
  });
}

test("quick release taps once and cancels its hold timer", (t) => {
  const { calls, runtime, grant, release } = mount(t);
  grant(); runtime.advance(DRAG_HOLD_MS - 1); release(); runtime.advance(1000);
  release();
  assert.deepEqual(calls, [["tap"]]);
  assert.equal(runtime.grip.pressed, false);
});

test("release movement alone can cancel a tap when native move frames were coalesced", (t) => {
  const { calls, runtime, grant, release } = mount(t);
  grant(); release(525); runtime.advance();
  assert.deepEqual(calls, []);
});

test("drop follows the release coordinate even when it differs from the last move", (t) => {
  const { calls, runtime, grant, move, release } = mount(t);
  grant(); runtime.advance(); move(750); move(620); release(705);
  assert.deepEqual(calls, [
    ["start", "row-1", 0, 100, 500], ["move", 250, 2, 750], ["move", 120, 1, 620],
    ["move", 205, 2, 705], ["end", 2, 0],
  ]);
  assert.equal(runtime.grip.pressed, false);
});

test("release with missing coordinates keeps the last valid position rather than emitting NaN", (t) => {
  const { calls, runtime, grant, move } = mount(t);
  grant(); runtime.advance(); move(620);
  runtime.fire("onPanResponderRelease", { nativeEvent: { touches: [] } }, undefined);
  assert.deepEqual(calls.at(-1), ["end", 1, 0]);
});

test("idle responder yields to scrolling; active reorder retains ownership and termination snaps back once", (t) => {
  const { calls, runtime, grant, move, release } = mount(t);
  grant(); assert.equal(runtime.config.onPanResponderTerminationRequest(), true);
  runtime.advance(); move(750);
  assert.equal(runtime.config.onPanResponderTerminationRequest(), false);
  runtime.fire("onPanResponderTerminate"); runtime.fire("onPanResponderTerminate"); release(750);
  assert.deepEqual(calls.at(-1), ["end", 0, 0]);
  assert.equal(calls.filter((call) => call[0] === "end").length, 1);
});

test("termination while holding cancels its timer and never taps", (t) => {
  const { calls, runtime, grant, release } = mount(t);
  grant(); runtime.fire("onPanResponderTerminate"); runtime.advance(); release();
  assert.deepEqual(calls, []);
});

for (const started of [false, true]) {
  test(`second finger ${started ? "during reorder" : "during hold"} safely cancels the entire gesture`, (t) => {
    const { calls, runtime, grant, release } = mount(t);
    grant(); if (started) runtime.advance();
    runtime.fire("onPanResponderStart", at(500, 2), gesture(0, 0, 2));
    runtime.advance(); release();
    assert.deepEqual(calls, started ? [["start", "row-1", 0, 100, 500], ["end", 0, 0]] : []);
  });
}

test("multiple touches at grant, move, or release never commit a reorder", (t) => {
  const { calls, runtime, grant } = mount(t);
  runtime.fire("onPanResponderGrant", at(500, 2), gesture(0, 0, 2)); runtime.advance();
  assert.deepEqual(calls, []);
  grant(); runtime.advance();
  runtime.fire("onPanResponderMove", at(700, 2), gesture(200, 0, 2));
  assert.deepEqual(calls.at(-1), ["end", 0, 0]);
  grant(); runtime.advance();
  runtime.fire("onPanResponderRelease", at(700, 2), gesture(200, 0, 2));
  assert.deepEqual(calls.at(-1), ["end", 0, 0]);
});

test("stationary disabled grip still taps and supports TalkBack, but a disabled scroll never opens it", (t) => {
  const { calls, runtime, grant, move, release } = mount(t, { draggable: false });
  grant(); runtime.advance(); release();
  grant(); move(700); release(700);
  assert.deepEqual(calls, [["tap"]]);
  assert.equal(runtime.grip.gripProps.accessibilityRole, "button");
  assert.deepEqual(runtime.grip.gripProps.accessibilityActions, [{ name: "activate" }]);
  runtime.grip.gripProps.onAccessibilityAction({ nativeEvent: { actionName: "activate" } });
  runtime.grip.gripProps.onAccessibilityAction({ nativeEvent: { actionName: "magicTap" } });
  assert.deepEqual(calls, [["tap"], ["tap"]]);
});

test("one stable responder uses latest options for the next gesture after a disabled-to-enabled render", (t) => {
  const { calls, runtime, grant, release } = mount(t, { draggable: false });
  const oldHandlers = runtime.grip.gripProps;
  runtime.render({ draggable: true, rowId: "row-new", index: 1, getRowStep: () => 80 });
  assert.equal(runtime.creates, 1, "memo dependencies really persist the native responder");
  assert.equal(runtime.grip.gripProps, oldHandlers);
  grant(); runtime.advance(); release();
  assert.deepEqual(calls[0], ["start", "row-new", 1, 80, 500]);
  assert.deepEqual(calls.at(-1), ["end", 0, 1]);
});

test("same-row renders freeze pitch, callback identity, and slot math for an in-flight gesture", (t) => {
  const { calls, runtime, grant, move, release } = mount(t);
  let pitch = 100;
  runtime.render({ getRowStep: () => pitch });
  grant(); pitch = 40;
  runtime.render({ index: 0, onDragStart: () => calls.push(["wrong-start"]),
    targetSlotFor: () => 99, onDragMove: () => calls.push(["wrong-move"]), onDragEnd: () => calls.push(["wrong-end"]) });
  runtime.advance(); move(620); release(620);
  assert.deepEqual(calls, [["start", "row-1", 0, 100, 500], ["move", 120, 1, 620], ["move", 120, 1, 620], ["end", 1, 0]]);
  assert.equal(runtime.creates, 1);
});

for (const field of ["rowId", "index", "scopeKey", "draggable"]) {
  for (const started of [false, true]) {
    test(`${field} changing ${started ? "mid-drag" : "during hold"} cancels the frozen row without invoking replacement callbacks`, (t) => {
      const { calls, runtime, grant, move, release } = mount(t);
      grant(); if (started) { runtime.advance(); move(620); }
      const next = { rowId: "other-row", index: 2, scopeKey: "new-binding-or-workspace", draggable: false };
      runtime.render({ [field]: next[field], onDragEnd: () => calls.push(["wrong-end"]), onTap: () => calls.push(["wrong-tap"]) });
      runtime.advance(); release(700);
      assert.equal(calls.some((call) => call[0].startsWith("wrong")), false);
      assert.equal(calls.filter((call) => call[0] === "end").length, started ? 1 : 0);
      if (started) assert.deepEqual(calls.at(-1), ["end", 0, 0]);
      else assert.deepEqual(calls, []);
      assert.equal(runtime.grip.pressed, false);
    });
  }
}

test("disabled hold cannot become a drag merely because it was enabled before its release", (t) => {
  const { calls, runtime, grant, release } = mount(t, { draggable: false });
  grant(); runtime.render({ draggable: true }); runtime.advance(); release();
  assert.deepEqual(calls, [["tap"]]);
});

for (const started of [false, true]) {
  test(`unmount ${started ? "during reorder" : "during hold"} clears timers and uses frozen snap-back without setState`, (t) => {
    const { calls, runtime, grant } = mount(t);
    grant(); if (started) runtime.advance();
    const callbacks = runtime.config, accessible = runtime.grip.gripProps.onAccessibilityAction;
    runtime.unmount(); t.mock.timers.tick(DRAG_HOLD_MS + 100);
    callbacks.onPanResponderRelease(at(800), gesture(300));
    accessible({ nativeEvent: { actionName: "activate" } });
    assert.deepEqual(calls, started ? [["start", "row-1", 0, 100, 500], ["end", 0, 0]] : []);
  });
}

test("responder props themselves drive the hold and a new grant cancels previous drag ownership", (t) => {
  const { calls, runtime } = mount(t);
  runtime.grip.gripProps.onResponderGrant(at(500), gesture()); runtime.flush(); runtime.advance();
  runtime.grip.gripProps.onResponderGrant(at(600), gesture()); runtime.flush(); runtime.advance();
  assert.deepEqual(calls, [["start", "row-1", 0, 100, 500], ["end", 0, 0], ["start", "row-1", 0, 100, 600]]);
});

const require = createRequire(new URL("../package.json", import.meta.url));
const rnRoot = new URL(".", pathToFileURL(require.resolve("react-native/package.json")));
function objectKeys(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `RN source no longer contains ${marker}`);
  const open = source.indexOf("{", start);
  let depth = 0, end = -1;
  for (let index = open; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}" && --depth === 0) { end = index; break; }
  }
  assert.notEqual(end, -1);
  const found = [];
  for (const line of source.slice(open + 1, end).split("\n")) {
    const match = /^(\s*)(on[A-Z][A-Za-z]*)\s*[:(]/.exec(line);
    if (match) found.push({ indent: match[1].length, name: match[2] });
  }
  const min = Math.min(...found.map((entry) => entry.indent));
  return found.filter((entry) => entry.indent === min).map((entry) => entry.name);
}

test("the installed RN Pressability still overwrites exactly the documented responder keys", () => {
  const pan = objectKeys(readFileSync(new URL("Libraries/Interaction/PanResponder.js", rnRoot), "utf8"), "const panHandlers");
  const press = objectKeys(readFileSync(new URL("Libraries/Pressability/Pressability.js", rnRoot), "utf8"), "const responderEventHandlers");
  assert.deepEqual(pan.filter((name) => press.includes(name)).sort(), [...PRESSABLE_RESERVED_KEYS].sort());
});

test("Pressable spreads its own handlers after the caller's props", () => {
  const source = readFileSync(new URL("Libraries/Components/Pressable/Pressable.js", rnRoot), "utf8");
  const rest = source.indexOf("{...restPropsWithDefaults}");
  assert.notEqual(rest, -1);
  assert.ok(source.indexOf("{...eventHandlers}", rest) > rest);
});

test("session and computer grips spread the handler bag onto plain Views", () => {
  for (const url of [new URL("SessionRow.tsx", root), new URL("../../screens/HostSettingsScreen.tsx", root)]) {
    const source = readFileSync(url, "utf8");
    assert.ok(!source.includes("{...panHandlers}"));
    assert.match(source, /<View\s*\n\s*\{\.\.\.gripProps\}/);
  }
});
