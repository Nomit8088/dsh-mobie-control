import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as theme from "../src/theme/types.ts";
import * as palette from "../src/ui/codex/palette.ts";

function fixture() {
  const slots = [], writes = [], haptics = [], changes = [];
  const settings = { fontScale: "large", chatZoom: 100 };
  let cursor = 0, hide;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      cloneElement: (el, props) => jsx(el.type, { ...el.props, ...props }),
      createContext: value => ({ value, Provider: "Provider" }), useContext: ctx => ctx.value,
      useMemo: create => create(), useEffect() {}, useRef: current => slots[cursor++] ??= { current },
      useState(value) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = value;
        return [slots[i], next => { slots[i] = next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { View: "View", Pressable: "Pressable", Text: "Text" },
    "../../theme/ThemeProvider.tsx": { useTheme: () => ({ settings, resolvedScheme: "light",
      setChatZoom: n => { settings.chatZoom = n; writes.push(n); } }) },
    "../../theme/types.ts": theme, "./palette.ts": palette,
    "./Motion.tsx": { useHaptics: () => kind => haptics.push(kind) },
    "./Primitives.tsx": { text: (fontSize, options) => ({ fontSize, ...options }) },
  };
  for (const file of ["tokens.ts", "ChatZoom.tsx"]) {
    const source = readFileSync(new URL(`../src/ui/codex/${file}`, import.meta.url), "utf8");
    const js = ts.transpileModule(source, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    } }).outputText;
    const exports = {};
    runInNewContext(js, { exports, require: id => modules[id], setTimeout: f => { hide = f; }, clearTimeout() { hide = undefined; } });
    modules[`./${file}`] = exports;
  }
  const render = () => {
    cursor = 0;
    const view = modules["./ChatZoom.tsx"].ChatZoom({ children: jsx("FlatList", { scrollEnabled: true }),
      onPinchingChange: active => changes.push(active) });
    const [provider, hint] = view.props.children;
    const { ChatFontScale, useCodexFontScale } = modules["./tokens.ts"];
    const base = useCodexFontScale();
    ChatFontScale.value = provider.props.value;
    const scale = useCodexFontScale();
    ChatFontScale.value = 1;
    return { ...view.props, hint: hint?.props?.children.props, base, scale, scroll: provider.props.children.props.scrollEnabled };
  };
  return { render, writes, haptics, changes, expire: () => hide() };
}
const fingers = (...xs) => ({ nativeEvent: { touches: xs.map((x, identifier) => ({ identifier, pageX: x * 3, pageY: x * 4 })) } });

test("chat pinch scales only transcript typography, writes once on release and resets from hint", () => {
  const f = fixture(), handlers = f.render();
  handlers.onTouchStart(fingers(10));
  handlers.onTouchMove(fingers(20));
  assert.equal(handlers.onMoveShouldSetResponderCapture(), false);
  assert.equal(f.render().scroll, true);
  handlers.onTouchStart(fingers(20, 120));
  assert.equal(handlers.onMoveShouldSetResponderCapture(), true);
  assert.equal(f.render().scroll, false);
  handlers.onTouchMove(fingers(20, 137));
  assert.equal(f.render().base, 1.15);
  assert.equal(f.render().scale, 1.15 * 1.15);
  handlers.onTouchMove(fingers(20, 120));
  assert.deepEqual(f.haptics, ["selection"]);
  handlers.onTouchMove(fingers(20, 205));
  assert.deepEqual(f.writes, []);
  handlers.onTouchEnd(fingers(20));
  handlers.onTouchEnd(fingers());
  assert.equal(f.render().scroll, true);
  assert.deepEqual(f.changes, [true, false]);
  assert.deepEqual(f.writes, [160]);
  const after = f.render();
  assert.equal(after.scale, 1.15 * 1.6);
  assert.match(after.hint.accessibilityLabel, /160%/);
  after.hint.onPress();
  assert.deepEqual(f.writes, [160, 100]);
  f.expire();
  assert.equal(f.render().hint, undefined);
});

test("isolated first touch, cancellation and old preferences never leave scrolling locked", () => {
  const f = fixture(), view = f.render();
  view.onTouchStart(fingers(10, 110));
  view.onTouchMove(fingers(0, 200));
  assert.equal(f.render().scroll, true);
  view.onTouchStart(fingers(10));
  view.onTouchStart(fingers(10, 110));
  view.onTouchMove(fingers(10, 40));
  assert.equal(f.render().scale, 1.15 * 0.75);
  view.onTouchCancel();
  assert.deepEqual(f.changes, [true, false]);
  assert.equal(view.onMoveShouldSetResponderCapture(), false);
  assert.equal(f.render().scroll, true);
  for (const bad of [undefined, null, NaN, Infinity, "125"]) assert.equal(theme.chatZoomPercent(bad), 100);
});
