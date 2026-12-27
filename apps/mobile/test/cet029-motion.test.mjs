import assert from "node:assert/strict";
import test from "node:test";
import { codexColors } from "../src/ui/codex/palette.ts";
import { permissionIconKind } from "../src/ui/codex/session-permissions.ts";
import { mount } from "./p5-loop-ui.mjs";

function appearance() {
  const initial = Promise.withResolvers();
  const events = new Map(), hooks = [], disposals = [], effects = [], haptics = [];
  let cursor, theme;
  function state(value) {
    const id = cursor++;
    if (!(id in hooks)) hooks[id] = typeof value === "function" ? value() : value;
    return [hooks[id], next => { hooks[id] = typeof next === "function" ? next(hooks[id]) : next; }];
  }
  const addEventListener = (key, cb) => {
    events.set(key, cb);
    return { remove: () => events.delete(key) };
  };
  const react = {
    createContext: () => ({ Provider: "Provider" }), useState: state, useMemo: fn => fn(), useCallback: fn => fn,
    useRef: current => state({ current })[0], useEffect(fn, deps) {
      const [slot] = state({});
      if (!slot.deps || deps.some((v, i) => v !== slot.deps[i])) {
        slot.deps = deps;
        effects.push(() => { const dispose = fn(); if (dispose) disposals.push(dispose); });
      }
    },
  };
  const { ThemeProvider, BusyIndicator, useHaptics, icons } = mount({ renderer: {
    react: () => react,
    configure(m) {
      Object.assign(m["react-native"], { useColorScheme: () => "light", ActivityIndicator: "Spinner",
        AppState: { currentState: "active", addEventListener },
        AccessibilityInfo: { isReduceMotionEnabled: () => initial.promise, addEventListener } });
      m["index.ts"] = m["../../modules/dsh-mobile-native/index.ts"] = { getNativeModule: () => ({
        performHaptic: async kind => haptics.push(kind), syncSplashTheme: async () => {},
      }) };
      m["ThemeProvider.tsx"] = { useTheme: () => theme };
      m["tokens.ts"].useCodexColors = () => codexColors(theme.resolvedScheme);
      m["react-native-svg"] = { __esModule: true, default: "Svg", Path: "Path" };
    },
    load(component, m) {
      const icons = m["icons.tsx"] = component("ui/codex/icons");
      return { ...component("theme/ThemeProvider"), ...component("ui/codex/Motion"), icons };
    },
  } });
  const settingsStore = { get: async () => null, set: async () => {} };
  return { initial, events, haptics, icons, BusyIndicator, useHaptics,
    render() {
      cursor = 0;
      theme = ThemeProvider({ settingsStore }).props.value;
      effects.splice(0).forEach(fn => fn());
      return theme;
    },
    dispose() { disposals.forEach(fn => fn()); },
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("偏好未就绪先静止，迟到的读取不能覆盖系统更改，退后台只暂停运动", async () => {
  const ui = appearance();
  assert.equal(ui.render().motionReady, false);
  const pending = ui.BusyIndicator({});
  assert.equal(pending.props.children.type, ui.icons.ClockIcon);
  assert.equal(pending.props.accessibilityState.busy, true);
  ui.events.get("reduceMotionChanged")(true);
  ui.initial.resolve(false);
  await settle();
  assert.equal(ui.render().systemReduceMotion, true);
  ui.useHaptics()("selection");
  assert.deepEqual(ui.haptics, ["selection"]);
  ui.events.get("reduceMotionChanged")(false);
  assert.equal(ui.render().motionPaused, false);
  assert.equal(ui.BusyIndicator({}).type, "Spinner");
  ui.events.get("change")("background");
  assert.equal(ui.render().reduceMotion, false);
  assert.equal(ui.BusyIndicator({}).props.children.type, ui.icons.ClockIcon);
  ui.events.get("change")("active");
  ui.render().setSimplifiedShadows(true);
  assert.equal(ui.render().motionPaused, true);
  assert.equal(ui.BusyIndicator({ animating: false }).props.children, false);
  ui.render().setHaptics(false);
  ui.render();
  ui.useHaptics()("light");
  assert.deepEqual(ui.haptics, ["selection"]);
  ui.dispose();
  assert.equal(ui.events.size, 0);
});

test("系统读取失败时仍能结束开屏并保持静态", async () => {
  const ui = appearance();
  ui.render();
  ui.initial.reject(new Error("unavailable"));
  await settle();
  const theme = ui.render();
  assert.ok(theme.motionReady && theme.motionPaused);
  ui.dispose();
});

test("图标在两套配色中保留统一笔画、装饰语义与不同的操作轮廓", async () => {
  const ui = appearance();
  ui.render();
  ui.initial.resolve(false);
  await settle();
  for (const mode of ["dark", "light"]) {
    ui.render().setMode(mode);
    ui.render();
    const colors = codexColors(mode);
    const ink = name => ui.icons[name]({ size: 16 }).props.children.props;
    assert.equal(ink("SyncIcon").stroke, colors.textSecondary);
    assert.equal(ink("ArrowUpIcon").stroke, colors.invert);
    assert.equal(ink("StopIcon").fill, colors.danger);
    assert.equal(ink("FolderPlusIcon").strokeWidth, 1.92);
    assert.equal(ui.icons.ClockIcon({ size: 24 }).props.children.props.strokeWidth, 1.8);
    for (const set of [["InfoIcon", "AlertCircleIcon", "QuestionCircleIcon"],
      ["QueueIcon", "InterveneIcon", "DraftIcon", "ArrowUpIcon", "StopIcon", "EmergencyStopIcon"],
      ["PermissionDefaultIcon", "PermissionReadOnlyIcon", "PermissionWorkspaceWriteIcon", "PermissionAutoReviewIcon", "PermissionFullAccessIcon"]]) {
      assert.equal(new Set(set.map(name => ink(name).d)).size, set.length);
    }
    for (const [name, Icon] of Object.entries(ui.icons)) {
      const { type, props } = Icon({ size: 16 });
      assert.equal(type, name === "DotIcon" ? "View" : "Svg", name);
      assert.equal(props.accessible, false, name);
      if (name !== "DotIcon") assert.equal(props.viewBox, "0 0 24 24", name);
    }
  }
  ui.dispose();
});

test("权限预设只有明确匹配才显示可写或只读，保留高风险优先级", () => {
  assert.equal(permissionIconKind(), "default");
  assert.equal(permissionIconKind("default"), "default");
  assert.equal(permissionIconKind("read-only"), "read-only");
  assert.equal(permissionIconKind("workspace-write"), "workspace-write");
  assert.equal(permissionIconKind("custom-sandbox"), "unknown");
  assert.equal(permissionIconKind("not-read-only"), "unknown");
  assert.equal(permissionIconKind("sandbox-full-access"), "full-access");
});
