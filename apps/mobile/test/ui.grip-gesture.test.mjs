/**
 * Device-gesture coverage for the shared long-press drag
 * (`useLongPressDrag`), which both the paired-computer list and the session list
 * use to reorder.
 *
 * Why this file exists: the feature shipped with the grip rendered as a
 * `Pressable`, and `Pressable` silently overwrites the responder props the drag
 * needs — so on device the hold timer was never armed and the lists simply could
 * not be dragged. Every unit test passed, because they only exercised the pure
 * order maths. These tests drive the real responder callbacks, and pin the RN
 * overwrite fact so the mistake cannot come back.
 *
 * The hook is loaded with `react` / `react-native` redirected to tiny stubs: a
 * hook dispatcher (the hook only uses `useRef`/`useState`/`useMemo`/`useEffect`,
 * so a slot counter is enough) and a `PanResponder.create` that hands back the
 * config, letting the test invoke `onPanResponder*` exactly as RN would.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { dropHostTargetIndex } from "../src/ui/codex/host-organization.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const hookUrl = new URL("useLongPressDrag.ts", root).href;
const reactStubUrl = "grip-test:react";
const rnStubUrl = "grip-test:react-native";

// ---------------------------------------------------------------------------
// A minimal hook runtime: one slot per hook call, in call order.
// ---------------------------------------------------------------------------

function makeHarness() {
  let slot = 0;
  const refs = [];
  const states = [];
  const harness = {
    /** The config last handed to `PanResponder.create`. */
    config: null,
    /** How many times the hook body has run. */
    renders: 0,
    begin() {
      slot = 0;
      harness.renders += 1;
    },
    useRef(initial) {
      const index = slot;
      slot += 1;
      if (refs[index] === undefined) refs[index] = { current: initial };
      return refs[index];
    },
    useState(initial) {
      const index = slot;
      slot += 1;
      if (states[index] === undefined) states[index] = typeof initial === "function" ? initial() : initial;
      return [
        states[index],
        (next) => {
          states[index] = typeof next === "function" ? next(states[index]) : next;
        },
      ];
    },
    // The hook's `useMemo` calls recompute here (deps are ignored), which is the
    // stricter reading: a responder is only ever used within one render anyway.
    useMemo(factory) {
      slot += 1;
      return factory();
    },
    useEffect() {
      slot += 1;
    },
    create(config) {
      harness.config = config;
      return { panHandlers: {} };
    },
  };
  return harness;
}

const harness = makeHarness();
globalThis.__gripTest = harness;

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === hookUrl) {
      if (specifier === "react") return { url: reactStubUrl, shortCircuit: true };
      if (specifier === "react-native") return { url: rnStubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === reactStubUrl) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          const g = globalThis.__gripTest;
          export const useRef = (initial) => g.useRef(initial);
          export const useState = (initial) => g.useState(initial);
          export const useMemo = (factory) => g.useMemo(factory);
          export const useEffect = (effect) => g.useEffect(effect);
        `,
      };
    }
    if (url === rnStubUrl) {
      return {
        format: "module",
        shortCircuit: true,
        source: `export const PanResponder = { create: (config) => globalThis.__gripTest.create(config) };`,
      };
    }
    return next(url, context);
  },
});

const { DRAG_HOLD_MS, DRAG_MOVE_THRESHOLD, PRESSABLE_RESERVED_KEYS, useLongPressDrag } = await import(hookUrl);

// ---------------------------------------------------------------------------
// Driving the gesture
// ---------------------------------------------------------------------------

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Long enough for the 250 ms hold to fire, without depending on exact timing. */
const afterHold = () => wait(DRAG_HOLD_MS + 60);

const at = (pageY) => ({ nativeEvent: { pageY } });
const gesture = (dy) => ({ dy, dx: 0 });

/**
 * Render the hook once and return the call recorder plus the live config.
 * `targetSlotFor` uses the real pixel→slot maths for a 3-row list with 100px
 * pitches, so the assertions cover the integration and not just the hook.
 */
function mount(overrides = {}) {
  const calls = [];
  harness.begin();
  const grip = useLongPressDrag({
    draggable: true,
    rowId: "row-1",
    index: 0,
    getRowStep: () => 100,
    targetSlotFor: (deltaY) => dropHostTargetIndex(0, Math.round(deltaY / 100), 3),
    onTap: () => calls.push(["tap"]),
    onDragStart: (rowId, index, rowStep) => calls.push(["start", rowId, index, rowStep]),
    onDragMove: (deltaY, targetIndex) => calls.push(["move", deltaY, targetIndex]),
    onDragEnd: (targetIndex, anchorIndex) => calls.push(["end", targetIndex, anchorIndex]),
    ...overrides,
  });
  return { calls, grip, config: harness.config };
}

// ---------------------------------------------------------------------------
// The hold
// ---------------------------------------------------------------------------

test("a hold starts the drag and reports the row's own pitch", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  assert.deepEqual(calls, [], "nothing may start before the hold delay elapses");

  await afterHold();
  assert.deepEqual(calls, [["start", "row-1", 0, 100]]);
});

test("movement before the hold cancels it: that gesture is a scroll", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  config.onPanResponderMove(at(500), gesture(DRAG_MOVE_THRESHOLD + 2));

  await afterHold();
  assert.deepEqual(calls, [], "a scroll must never begin a reorder");

  // The list did not take the responder away, so the press still resolves.
  config.onPanResponderRelease(at(500));
  assert.deepEqual(calls, [["tap"]]);
});

test("a hold survives jitter below the movement threshold", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  config.onPanResponderMove(at(500), gesture(DRAG_MOVE_THRESHOLD - 1));

  await afterHold();
  assert.deepEqual(calls, [["start", "row-1", 0, 100]], "a wobbly fingertip is still a hold");
});

test("horizontal movement alone cancels the hold", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  config.onPanResponderMove(at(500), { dy: 0, dx: DRAG_MOVE_THRESHOLD + 2 });

  await afterHold();
  assert.deepEqual(calls, []);
});

// ---------------------------------------------------------------------------
// Release
// ---------------------------------------------------------------------------

test("release before the hold is a tap, not a reorder", () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  config.onPanResponderRelease(at(500));
  assert.deepEqual(calls, [["tap"]]);
});

test("release during a drag lands on the slot from the LAST displacement", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  await afterHold();

  // Out past two rows, then back to one: the drop must follow the finger's final
  // position, never the furthest point it reached.
  config.onPanResponderMove(at(750), gesture(250));
  config.onPanResponderMove(at(620), gesture(120));
  config.onPanResponderRelease(at(620));

  assert.deepEqual(calls, [
    ["start", "row-1", 0, 100],
    ["move", 250, 2],
    ["move", 120, 1],
    ["end", 1, 0],
  ]);
});

test("a drag that ends where it started reports its own slot", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  await afterHold();
  config.onPanResponderMove(at(505), gesture(5));
  config.onPanResponderRelease(at(505));

  assert.deepEqual(calls.at(-1), ["end", 0, 0], "the screen turns this into 'send nothing'");
});

test("a terminated drag lands the row where it started", async () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  await afterHold();
  config.onPanResponderMove(at(800), gesture(300));
  config.onPanResponderTerminate();

  assert.deepEqual(calls.at(-1), ["end", 0, 0]);
});

test("an idle press taken away to scroll never counts as a tap", () => {
  const { calls, config } = mount();
  config.onPanResponderGrant(at(500));
  config.onPanResponderTerminate();
  assert.deepEqual(calls, []);
});

// ---------------------------------------------------------------------------
// The ScrollView tug-of-war
// ---------------------------------------------------------------------------

test("the gesture is surrendered when idle and held while dragging", async () => {
  const { config } = mount();
  config.onPanResponderGrant(at(500));
  assert.equal(config.onPanResponderTerminationRequest(), true, "idle: let the list scroll");

  await afterHold();
  assert.equal(config.onPanResponderTerminationRequest(), false, "mid-drag: the ScrollView must not steal it");
});

// ---------------------------------------------------------------------------
// The disabled case (one computer) and accessibility
// ---------------------------------------------------------------------------

test("draggable false disables the drag but never the tap", async () => {
  const { calls, config } = mount({ draggable: false });
  config.onPanResponderGrant(at(500));
  await afterHold();
  config.onPanResponderMove(at(700), gesture(200));
  assert.deepEqual(calls, [], "one computer has no order to change");

  config.onPanResponderRelease(at(700));
  assert.deepEqual(calls, [["tap"]], "the grip is still the way into the row");
});

test("the grip exposes a TalkBack activate action", () => {
  const { calls, grip } = mount();
  assert.equal(grip.gripProps.accessibilityRole, "button");
  assert.deepEqual(grip.gripProps.accessibilityActions, [{ name: "activate" }]);

  grip.gripProps.onAccessibilityAction({ nativeEvent: { actionName: "activate" } });
  assert.deepEqual(calls, [["tap"]]);

  grip.gripProps.onAccessibilityAction({ nativeEvent: { actionName: "magicTap" } });
  assert.deepEqual(calls, [["tap"]], "unrelated actions are ignored");
});

test("the pressed visual follows the touch", () => {
  const { grip, config } = mount();
  assert.equal(grip.pressed, false);
  config.onPanResponderGrant(at(500));
  assert.equal(mount().grip.pressed, true, "a rejected tap still has to look pressed");
});

// ---------------------------------------------------------------------------
// The RN fact this whole fix rests on
// ---------------------------------------------------------------------------

const require = createRequire(new URL("../package.json", import.meta.url));
const rnRoot = new URL(".", pathToFileURL(require.resolve("react-native/package.json")));

/** Top-level method/property names of the object literal starting at `marker`. */
function objectKeys(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `RN source no longer contains ${marker}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.notEqual(end, -1, `unbalanced literal after ${marker}`);
  const body = source.slice(open + 1, end);
  const found = [];
  for (const line of body.split("\n")) {
    const match = /^(\s*)(on[A-Z][A-Za-z]*)\s*[:(]/.exec(line);
    if (match) found.push({ indent: match[1].length, name: match[2] });
  }
  const min = Math.min(...found.map((entry) => entry.indent));
  return found.filter((entry) => entry.indent === min).map((entry) => entry.name);
}

test("the RN overwrite this fix avoids is still exactly as documented", () => {
  const panHandlers = objectKeys(
    readFileSync(new URL("Libraries/Interaction/PanResponder.js", rnRoot), "utf8"),
    "const panHandlers",
  );
  const pressabilityHandlers = objectKeys(
    readFileSync(new URL("Libraries/Pressability/Pressability.js", rnRoot), "utf8"),
    "const responderEventHandlers",
  );

  const overwritten = panHandlers.filter((name) => pressabilityHandlers.includes(name));
  assert.deepEqual(
    [...overwritten].sort(),
    [...PRESSABLE_RESERVED_KEYS].sort(),
    "PRESSABLE_RESERVED_KEYS must stay the exact set of drag props Pressable overwrites",
  );
  assert.ok(
    overwritten.includes("onStartShouldSetResponder") && overwritten.includes("onResponderGrant"),
    "the two props that arm the hold must be in the overwritten set",
  );
});

test("Pressable spreads its own handlers after the caller's props", () => {
  const source = readFileSync(new URL("Libraries/Components/Pressable/Pressable.js", rnRoot), "utf8");
  const rest = source.indexOf("{...restPropsWithDefaults}");
  const handlers = source.indexOf("{...eventHandlers}", rest);
  assert.notEqual(rest, -1, "Pressable no longer spreads restPropsWithDefaults");
  assert.ok(handlers > rest, "restProps must come first, or `{...panHandlers}` would survive");
});

test("no list spreads the raw responder bag onto a Pressable", () => {
  const lists = [
    new URL("SessionRow.tsx", root),
    new URL("../../screens/HostSettingsScreen.tsx", root),
  ];
  for (const url of lists) {
    const source = readFileSync(url, "utf8");
    assert.ok(!source.includes("{...panHandlers}"), `${url.pathname} must not spread panHandlers (use gripProps)`);
    assert.match(source, /<View\s*\n\s*\{\.\.\.gripProps\}/, `${url.pathname} must spread gripProps onto a plain View`);
  }
});
