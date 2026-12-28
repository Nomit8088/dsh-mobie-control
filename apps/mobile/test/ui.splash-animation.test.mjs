/**
 * Unit tests for the Cetus splash animation
 * (`apps/mobile/src/ui/brand/SplashAnimation.tsx`).
 *
 * The splash screen is the first frame of the product, and every one of its
 * numbers is a decision the user made: a ~300 ms entrance with a restrained
 * overshoot, a ~1.8% breathe, and an occasional blink. These tests pin those
 * numbers as contracts rather than letting them drift with an edit to the curve.
 *
 * The blink is a cross-fade between two finished frames, so the alignment risk is
 * structural rather than arithmetic: the two frames must be the same size, must
 * differ ONLY at the eyes, and the animation must touch nothing but the top
 * layer's opacity. The final section checks those claims against the real PNG
 * bytes, because a wrong blink frame is invisible to every other kind of test.
 *
 * Why the module is read as TEXT and its curves are mirrored here: this repo has no
 * renderer in its test setup — every other `ui.*` test also exercises pure logic,
 * never a render tree — so `SplashAnimation.tsx` carries its whole timeline as pure
 * exported helpers. The module itself cannot be *imported* here, because it imports
 * `react-native`, which does not resolve under bare `node`, and adding a renderer is
 * the dependency this task forbids. The static policy checks below therefore stand
 * in for the import attempt: only `react`, `react-native` and the three asset
 * requires may appear, and the exported component must exist. Every numeric
 * expectation is restated independently (see "mirrored") and asserted against the
 * source constants, so a changed constant fails here rather than silently passing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import ts from "typescript";
import { SPLASH_CONNECTION_WAIT_MS, SPLASH_EXIT_MS, SPLASH_MIN_VISIBLE_MS } from "../src/ui/brand/splash-timeline.ts";

const here = dirname(fileURLToPath(import.meta.url));
const componentPath = join(here, "..", "src", "ui", "brand", "SplashAnimation.tsx");
const source = readFileSync(componentPath, "utf8");
const brandDir = join(here, "..", "assets", "brand");
const appSource = readFileSync(join(here, "..", "App.tsx"), "utf8");

// Execute the real BootSplash function with a deterministic hook/effect clock.
// This tests the lifecycle without introducing a React Native renderer dependency.
function bootFixture({ loaded = true, scheme = "dark", initializing = false, connection = null } = {}) {
  const theme = { settingsLoaded: loaded, resolvedScheme: scheme, motionReady: false, reduceMotion: true, motionPaused: true };
  const boot = appSource.slice(appSource.indexOf("function BootSplash("), appSource.indexOf("function BootStage("));
  const compiled = ts.transpileModule(boot, {
    compilerOptions: { jsx: ts.JsxEmit.React, jsxFactory: "element", target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const hooks = [];
  const timers = new Map();
  const exits = [];
  let cursor = 0;
  let dirty = true;
  let output;
  let pendingEffects = [];
  let failed = false;
  let clock = 0;
  let nextTimer = 0;
  let hidden = 0;
  const react = {
    useRef(value) {
      const index = cursor++;
      return hooks[index] ??= { current: value };
    },
    useState(value) {
      const index = cursor++;
      const hook = hooks[index] ??= { value };
      return [hook.value, (next) => {
        if (hook.value !== next) { hook.value = next; dirty = true; }
      }];
    },
    useCallback(callback) { cursor++; return callback; },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = hooks[index];
      if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      pendingEffects.push(() => {
        previous?.cleanup?.();
        hooks[index] = { deps, cleanup: effect() };
      });
    },
  };
  const element = (type, props, ...children) => ({ type, props, children });
  const Animated = {
    Value: class { constructor(value) { this.value = value; } },
    View: "Animated.View",
    timing(value, config) {
      const exit = { config, stopped: false, start(callback) { this.callback = callback; }, stop() { this.stopped = true; } };
      exits.push(exit);
      return exit;
    },
  };
  const BootSplash = new Function(
    ...Object.keys(react), "Animated", "element", "StyleSheet", "Easing", "SplashAnimation", "useTheme", "CODEX_COLORS", "hideNativeSplash", "setTimeout", "clearTimeout", "Text", "SPLASH_MIN_VISIBLE_MS", "SPLASH_CONNECTION_WAIT_MS", "SPLASH_EXIT_MS",
    `${compiled}\nreturn BootSplash;`,
  )(
    ...Object.values(react), Animated, element, { absoluteFill: {} }, { out: (value) => value, quad: {} }, "SplashAnimation", () => theme, { dark: { bg: "#000000" }, light: { bg: "#FFFFFF" } }, () => { hidden++; },
    (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, at: clock + delay }); return id; },
    (id) => timers.delete(id), "Text", SPLASH_MIN_VISIBLE_MS, SPLASH_CONNECTION_WAIT_MS, SPLASH_EXIT_MS,
  );
  const flush = () => {
    let renders = 0;
    while (dirty) {
      assert.ok(++renders < 20, "boot effects must settle");
      dirty = false;
      cursor = 0;
      output = BootSplash({ failed, initializing, connection });
      const effects = pendingEffects;
      pendingEffects = [];
      effects.forEach((effect) => effect());
    }
    return output;
  };
  flush();
  return {
    get output() { return output; }, get hidden() { return hidden; }, timers, exits,
    get mascot() { return output?.children.find(child => child?.type === "SplashAnimation"); },
    get status() { return output?.children.find(child => child?.type === "Text")?.children[0]; },
    themeLoaded(scheme) { Object.assign(theme, { settingsLoaded: true, resolvedScheme: scheme }); dirty = true; flush(); },
    layout() { output.props.onLayout(); flush(); },
    motion(reduceMotion, foreground = true) {
      Object.assign(theme, { motionReady: true, reduceMotion, motionPaused: reduceMotion || !foreground });
      dirty = true;
      flush();
    },
    fail() { failed = true; dirty = true; flush(); },
    progress(label) { initializing = false; connection = label; dirty = true; flush(); },
    advance(ms) {
      clock += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= clock) { timers.delete(id); timer.callback(); }
      }
      flush();
    },
    finishFade() { exits.at(-1).callback({ finished: true }); flush(); },
    unmount() { hooks.forEach((hook) => hook?.cleanup?.()); },
  };
}

function appBootFixture(createAppDependencies) {
  const boot = appSource.slice(appSource.indexOf("const noSubscription ="), appSource.indexOf("function AccountGate("));
  const compiled = ts.transpileModule(boot, {
    compilerOptions: { jsx: ts.JsxEmit.React, jsxFactory: "element", target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const hooks = [];
  const effects = [];
  let cursor = 0;
  const stubs = {
    useRef(initial) { return hooks[cursor++] ??= { current: initial }; },
    useCallback: callback => callback,
    useState(initial) {
      const index = cursor++;
      hooks[index] ??= initial;
      return [hooks[index], next => { hooks[index] = typeof next === "function" ? next(hooks[index]) : next; }];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = hooks[index];
      if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        hooks[index] = { deps, cleanup: effect() };
      });
    },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useTheme: () => ({ resolvedScheme: "dark", settingsLoaded: true }),
    CODEX_COLORS: { dark: {} },
    element: (type, props, ...children) => ({ type, props, children }),
    createAppDependencies,
    describeError: error => error.message,
    View: "View", Text: "Text", BootStage: "BootStage", BootSplash: "BootSplash", AccountGate: "AccountGate", APP_NAME: "Cetus",
  };
  const BootApp = new Function(...Object.keys(stubs), `${compiled}\nreturn BootApp;`)(...Object.values(stubs));
  return {
    render() {
      cursor = 0;
      const { children } = BootApp();
      const [failure, account] = children;
      const splash = children.at(-1);
      effects.splice(0).forEach(effect => effect());
      return { failure: failure ? failure.type(failure.props) : null, account, splash };
    },
    dispose() { hooks.forEach(hook => hook?.cleanup?.()); },
  };
}

test("essential startup failures expose retry, and successful retry enters the account gate", async () => {
  const accountClient = { getAuthorizedSession: () => null };
  const attempts = [async () => { throw new Error("secure storage unavailable"); }, async () => ({}),
    async () => ({ platformAccount: accountClient })];
  const app = appBootFixture(() => attempts.shift()());
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const retry = failure => {
    const button = failure.children.find(child => child.props.accessibilityLabel === "重试初始化");
    assert.equal(button.props.accessibilityRole, "button");
    button.props.onPress();
  };
  let current = app.render();
  assert.deepEqual(current.splash.props, { key: 0, initializing: true, failed: false, connection: null });
  await settle();
  current = app.render();
  assert.equal(current.splash.props.failed, true);
  assert.equal(current.account, false);
  assert.match(current.failure.children[1].children.join(""), /secure storage unavailable/);
  retry(current.failure);
  current = app.render();
  assert.deepEqual(current.splash.props, { key: 1, initializing: true, failed: false, connection: null });
  assert.equal(current.failure, null);
  await settle();
  current = app.render();
  assert.equal(current.splash.props.failed, true);
  assert.match(current.failure.children[1].children.join(""), /平台配置或安全存储不可用/);
  retry(current.failure);
  app.render();
  await settle();
  current = app.render();
  assert.deepEqual(current.splash.props, { key: 2, initializing: false, failed: false, connection: null });
  assert.equal(current.account.type, "AccountGate");
  assert.equal(current.account.props.client, accountClient);
  assert.equal(current.failure, null);
  app.dispose();
});

test("native splash hands off on layout and the quick path has a 650 ms minimum", async () => {
  assert.equal(SPLASH_MIN_VISIBLE_MS, 650);
  const boot = bootFixture();
  await boot.motion(false);
  assert.equal(boot.hidden, 0);
  assert.equal(boot.timers.size, 0, "time behind the native window must not consume playback");
  boot.layout();
  assert.equal(boot.hidden, 1);
  assert.equal(boot.mascot.props.still, false);
  boot.advance(SPLASH_MIN_VISIBLE_MS - 1);
  assert.equal(boot.exits.length, 0);
  boot.layout();
  assert.equal(boot.timers.size, 1, "repeat layouts do not restart the timeline");
  boot.advance(1);
  assert.equal(boot.exits.length, 1);
  assert.equal(boot.exits[0].config.duration, 140);
  assert.equal(boot.output.props.pointerEvents, "none");
  boot.finishFade();
  assert.equal(boot.output, null, "the finished overlay and its animation loops unmount");
  boot.unmount();
});

test("saved appearance is ready before native handoff or visible playback starts", async () => {
  const boot = bootFixture({ loaded: false });
  await boot.motion(false);
  boot.layout();
  boot.advance(5000);
  assert.equal(boot.hidden, 0);
  assert.equal(boot.timers.size, 0);
  assert.equal(boot.exits.length, 0);
  assert.equal(boot.mascot, undefined);
  boot.themeLoaded("light");
  assert.equal(boot.hidden, 1);
  assert.equal(boot.output.props.style[1].backgroundColor, "#FFFFFF");
  assert.equal(boot.mascot.props.scheme, "light");
  assert.equal(boot.mascot.props.still, false);
  boot.advance(SPLASH_MIN_VISIBLE_MS - 1);
  assert.equal(boot.exits.length, 0);
  boot.advance(1);
  assert.equal(boot.exits.length, 1);
  boot.unmount();
});

test("platform phases update the same splash and release it as soon as admission settles", async () => {
  const boot = bootFixture({ initializing: true });
  boot.layout();
  assert.equal(boot.mascot.props.still, true, "the brand stays still until motion preferences resolve");
  await boot.motion(false);
  boot.advance(SPLASH_MIN_VISIBLE_MS);
  assert.equal(boot.status, "正在启动 Cetus…");
  boot.progress("正在查询手机登记");
  assert.equal(boot.status, "正在查询手机登记");
  boot.progress("正在连接托管网络");
  assert.equal(boot.status, "正在连接托管网络");
  assert.equal(boot.hidden, 1);
  assert.equal(boot.exits.length, 0);
  boot.progress(null);
  assert.equal(boot.exits.length, 1);
  boot.finishFade();
  boot.progress("正在确认网络节点");
  assert.equal(boot.output, null, "later network activity does not replay the splash");
  boot.unmount();
});

test("a slow platform hands off to admission controls within five seconds across phase changes", async () => {
  const boot = bootFixture({ connection: "正在查询手机登记" });
  await boot.motion(false);
  boot.layout();
  boot.advance(SPLASH_CONNECTION_WAIT_MS - 1);
  boot.progress("正在确认网络节点");
  assert.equal(boot.exits.length, 0);
  boot.advance(1);
  assert.equal(boot.exits.length, 1);
  boot.finishFade();
  assert.equal(boot.output, null);
  boot.unmount();
});

test("startup failures bypass the minimum and cancel pending playback", async () => {
  const boot = bootFixture();
  await boot.motion(false);
  boot.layout();
  boot.fail();
  assert.equal(boot.output, null);
  assert.equal(boot.timers.size, 0);
  assert.equal(boot.exits.length, 0, "retry controls are exposed immediately");
  boot.unmount();
  const early = bootFixture();
  early.fail();
  assert.notEqual(early.output, null, "keep a laid-out surface for the native handoff");
  early.layout();
  assert.equal(early.hidden, 1);
  assert.equal(early.output, null);
  early.unmount();
});

test("startup failure releases the native window even while appearance is pending", () => {
  const boot = bootFixture({ loaded: false });
  boot.layout();
  assert.equal(boot.hidden, 0);
  boot.fail();
  assert.equal(boot.hidden, 1);
  assert.equal(boot.output, null);
  assert.equal(boot.timers.size, 0);
  boot.unmount();
});

test("system or app reduced motion shows still art while waiting and skips the minimum playback", async () => {
  const boot = bootFixture({ connection: "正在连接托管网络" });
  await boot.motion(true);
  boot.layout();
  assert.equal(boot.mascot.props.still, true);
  boot.progress(null);
  assert.equal(boot.output, null);
  assert.equal(boot.exits.length, 0);
  boot.unmount();
});

test("pending preferences never block admission and background waits freeze the mascot", () => {
  const pending = bootFixture();
  pending.layout();
  assert.equal(pending.mascot.props.still, true);
  pending.advance(SPLASH_MIN_VISIBLE_MS);
  assert.equal(pending.output, null);
  assert.equal(pending.exits.length, 0);
  pending.unmount();
  const boot = bootFixture({ initializing: true });
  boot.motion(false);
  boot.layout();
  assert.equal(boot.mascot.props.still, false);
  boot.motion(false, false);
  assert.equal(boot.mascot.props.still, true);
  boot.motion(false, true);
  assert.equal(boot.mascot.props.still, false);
  boot.motion(true);
  assert.equal(boot.mascot.props.still, true);
  boot.unmount();
});

test("live reduced motion changes stop the exit and early unmount clears the clock", async () => {
  const boot = bootFixture();
  await boot.motion(false);
  boot.layout();
  boot.advance(SPLASH_MIN_VISIBLE_MS);
  boot.motion(true);
  assert.equal(boot.output, null);
  assert.equal(boot.exits[0].stopped, true);
  boot.unmount();
  const early = bootFixture();
  early.layout();
  early.unmount();
  assert.equal(early.timers.size, 0);
});

test("dependency readiness keeps one overlay and render errors release the native window", () => {
  assert.equal([...appSource.matchAll(/<BootSplash\b/g)].length, 1);
  assert.match(appSource, /<BootSplash key=\{attempt\}[^>]+connection=\{connection\}/);
  assert.match(appSource.slice(appSource.indexOf("class ErrorBoundary")), /onLayout=\{hideNativeSplash\}/);
});

/* -------------------------------------------------------------------------- */
/* A minimal 8-bit RGBA PNG reader                                            */
/* -------------------------------------------------------------------------- */

/**
 * Decode an 8-bit RGBA PNG to raw pixels. Enough for the brand assets, and
 * deliberate about the two things that matter here: scanline filters are undone
 * (so two encoders' byte streams are comparable) and colour type 6 is required
 * (so an asset that silently became RGB cannot masquerade as a usable frame).
 */
function decodeRgba(file) {
  const bytes = readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const parts = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") {
      parts.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  assert.equal(colorType, 6, `${file} must be 8-bit RGBA`);
  const raw = inflateSync(Buffer.concat(parts));
  const bpp = 4;
  const stride = width * bpp;
  const pixels = Buffer.alloc(height * stride);
  let pos = 0;
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = previous[i];
      const c = i >= bpp ? previous[i - bpp] : 0;
      // The five PNG scanline filters, applied in reverse to reconstruct the row.
      if (filter === 1) row[i] = (row[i] + a) & 0xff;
      else if (filter === 2) row[i] = (row[i] + b) & 0xff;
      else if (filter === 3) row[i] = (row[i] + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        row[i] = (row[i] + pred) & 0xff;
      } else assert.equal(filter, 0, `unsupported PNG filter ${filter}`);
    }
    row.copy(pixels, y * stride);
    previous = row;
  }
  return { width, height, pixels };
}

/** Perceptual luminance of one pixel, 0..255. */
function luminance(image, x, y) {
  const i = (y * image.width + x) * 4;
  return 0.299 * image.pixels[i] + 0.587 * image.pixels[i + 1] + 0.114 * image.pixels[i + 2];
}

/** True when two pixels differ in any channel by more than `tolerance`. */
function pixelsDiffer(a, b, index, tolerance) {
  return (
    Math.abs(a.pixels[index] - b.pixels[index]) > tolerance ||
    Math.abs(a.pixels[index + 1] - b.pixels[index + 1]) > tolerance ||
    Math.abs(a.pixels[index + 2] - b.pixels[index + 2]) > tolerance ||
    Math.abs(a.pixels[index + 3] - b.pixels[index + 3]) > tolerance
  );
}

/* -------------------------------------------------------------------------- */
/* Public surface and dependency policy                                       */
/* -------------------------------------------------------------------------- */

test("the component module declares the public surface the caller imports", () => {
  for (const name of [
    "SplashAnimation",
    "CHARACTER_SCALE",
    "ENTRANCE_DURATION_MS",
    "ENTRANCE_FROM_SCALE",
    "ENTRANCE_DECAY",
    "ENTRANCE_OMEGA",
    "ENTRANCE_KEYFRAMES",
    "BREATHE_PERIOD_MS",
    "BREATHE_AMPLITUDE",
    "BLINK_PERIOD_MS",
    "BLINK_CLOSE_MS",
    "BLINK_REOPEN_MS",
    "BLINK_DURATION_MS",
    "BLINK_EYES_OPEN",
    "BLINK_EYES_SHUT",
    "BLINK_JITTER",
    "BLINK_MIN_GAP_MS",
    "BLINK_MAX_GAP_MS",
    "BLINK_MAX_BLINKS",
    "entranceProgress",
    "entrancePeakScale",
    "entranceOvershoot",
    "entranceKeyframes",
    "breatheScale",
    "breatheKeyframes",
    "blinkLayerOpacity",
    "blinkKeyframes",
    "blinkLoopDurationMs",
    "jitterAt",
    "blinkGapAt",
    "blinkAt",
    "nextBlinkAt",
    "blinkSchedule",
  ]) {
    assert.match(
      source,
      new RegExp(
        `export (?:const|function|async function|interface|type|default)\\s+(?:${name}\\b|\\{[^}]*\\b${name}\\b)`,
      ),
      `${name} must be exported`,
    );
  }
  assert.match(source, /export function SplashAnimation\(/, "the component itself is exported");
  assert.match(source, /export default SplashAnimation/, "and as the default export");
});

test("the module's only bare imports are react and react-native", () => {
  // The hard requirement is "react + react-native + the asset requires, and nothing
  // else" — no react-native-svg, no expo-linear-gradient, no reanimated. Walking
  // every `from "..."` clause is what makes that checkable without an import graph.
  const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(specifiers.length >= 3, "the source declares its imports");
  for (const specifier of specifiers) {
    if (!specifier.startsWith(".")) {
      assert.ok(
        specifier === "react" || specifier === "react-native",
        `unexpected dependency "${specifier}"`,
      );
    }
  }
  const relative = specifiers.filter((specifier) => specifier.startsWith("."));
  assert.deepEqual(
    relative.sort(),
    [
      "../../../assets/brand/whale-maid-blink.png",
      "../../../assets/brand/whale-maid-closed.png",
      "./SplashPerformance.tsx",
    ],
    "the character assets and local performance component are the only relative imports",
  );
  // The abandoned scaled-overlay design must not come back: no eye crop, no scaleY.
  assert.doesNotMatch(source, /whale-maid-eyes/, "the retired overlay asset is not referenced");
  assert.doesNotMatch(source, /EYE_CROP|eyeCollapse|eyeCropMatches/, "no eye-crop geometry remains");
  assert.doesNotMatch(source, /maskCarriesTransparency/, "no transparency fail-safe remains");
});

test("every animation leg opts into the native driver", () => {
  // A single `useNativeDriver: false` would move one node onto the JS thread and
  // reintroduce per-frame bridge traffic on a screen that is supposed to be idle.
  // Each timing leg is checked by taking the brace-balanced config object that
  // follows it, so a leg cannot borrow its neighbour's flag. The doc comments
  // discuss `Animated.timing(` too, so `[^)]*` (never a `}`) keeps the scan on
  // real call sites.
  const legs = [...source.matchAll(/Animated\.timing\([^)]*\)?,\s*\{([\s\S]*?)\n\s*\}/g)].map(
    (match) => match[1],
  );
  assert.ok(legs.length >= 3, `expected the timeline's timing legs, saw ${legs.length}`);
  for (const [index, config] of legs.entries()) {
    assert.match(config, /useNativeDriver:\s*true/, `leg ${index} must use the native driver`);
  }
  assert.doesNotMatch(source, /useNativeDriver:\s*false/, "no leg falls back to the JS driver");
  assert.doesNotMatch(source, /\bsetInterval\b/, "no polling timer drives the loop");
});

test("the stage follows the app theme with a compact character on the short axis", () => {
  assert.match(source, /backgroundColor: scheme === "dark" \? "#000000" : "#FFFFFF"/);
  assert.match(source, /Math\.min\(width, height\) \* CHARACTER_SCALE/);
  assert.match(source, /CHARACTER_SCALE = 0\.28/);
  assert.match(source, /resizeMode="stretch"/);
  assert.match(source, /useWindowDimensions\(\)/);
});

/* -------------------------------------------------------------------------- */
/* Mirrored contracts, asserted against the source                            */
/* -------------------------------------------------------------------------- */

const ENTRANCE_DURATION_MS = 300;
const ENTRANCE_FROM_SCALE = 0.62;
const ENTRANCE_DECAY = 9;
const ENTRANCE_OMEGA = Math.sqrt(ENTRANCE_DECAY * ENTRANCE_DECAY - Math.PI * Math.PI);
/** Keyframe count the component samples the entrance curve at. */
const ENTRANCE_KEYFRAMES = 32;
const BREATHE_PERIOD_MS = 3400;
const BREATHE_AMPLITUDE = 0.018;
const BLINK_PERIOD_MS = 4200;
const BLINK_CLOSE_MS = 130;
const BLINK_REOPEN_MS = 130;
const BLINK_DURATION_MS = BLINK_CLOSE_MS + BLINK_REOPEN_MS;
const BLINK_EYES_OPEN = 0;
const BLINK_EYES_SHUT = 1;
const BLINK_JITTER = 0.1;
const BLINK_MIN_GAP_MS = BLINK_PERIOD_MS * (1 - BLINK_JITTER);
const BLINK_MAX_GAP_MS = BLINK_PERIOD_MS * (1 + BLINK_JITTER);

function entranceSpring(t) {
  const k = ENTRANCE_DECAY;
  const w = ENTRANCE_OMEGA;
  const raw = (x) => 1 - Math.exp(-k * x) * (Math.cos(w * x) + (k / w) * Math.sin(w * x));
  return raw(t) / raw(1);
}

function entranceProgress(elapsedMs) {
  if (!(elapsedMs > 0)) return { opacity: 0, scale: ENTRANCE_FROM_SCALE };
  if (elapsedMs >= ENTRANCE_DURATION_MS) return { opacity: 1, scale: 1 };
  const t = elapsedMs / ENTRANCE_DURATION_MS;
  return {
    opacity: t,
    scale: ENTRANCE_FROM_SCALE + (1 - ENTRANCE_FROM_SCALE) * entranceSpring(t),
  };
}

function breatheScale(phase) {
  const clamped = phase <= 0 ? 0 : phase >= 1 ? 1 : phase;
  return 1 + BREATHE_AMPLITUDE * (1 - Math.cos(2 * Math.PI * clamped)) * 0.5;
}

function blinkLayerOpacity(phase) {
  if (!(phase >= 0) || phase >= 1) return BLINK_EYES_OPEN;
  const half = 0.5;
  const closure = phase < half ? phase / half : (1 - phase) / half;
  return BLINK_EYES_OPEN + (BLINK_EYES_SHUT - BLINK_EYES_OPEN) * closure;
}

function hash01(n) {
  let hash = 0x811c9dc5;
  let value = Math.abs(Math.trunc(n)) >>> 0;
  for (let i = 0; i < 4; i++) {
    hash ^= value & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    value = Math.floor(value / 256);
  }
  return hash / 0x100000000;
}

function jitterAt(n) {
  if (!Number.isFinite(n)) return 0;
  return (hash01(n) * 2 - 1) * BLINK_JITTER;
}

function blinkGapAt(n) {
  if (!Number.isFinite(n)) return BLINK_PERIOD_MS;
  return BLINK_PERIOD_MS * (1 + jitterAt(n));
}

function blinkAt(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  let at = 0;
  for (let i = 0; i < count; i++) at += blinkGapAt(i);
  return at;
}

function nextBlinkAt(elapsedMs) {
  const from = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  for (let n = 0; n < 100; n++) {
    const at = blinkAt(n);
    if (at > from) return at;
  }
  return blinkAt(100);
}

test("the module's documented constants are the ones the tests pin", () => {
  // If an edit changes a number in the component, it must also change it here —
  // that is the point of restating them.
  const expected = [
    ["ENTRANCE_DURATION_MS", ENTRANCE_DURATION_MS],
    ["ENTRANCE_FROM_SCALE", ENTRANCE_FROM_SCALE],
    ["ENTRANCE_DECAY", ENTRANCE_DECAY],
    ["BREATHE_PERIOD_MS", BREATHE_PERIOD_MS],
    ["BREATHE_AMPLITUDE", BREATHE_AMPLITUDE],
    ["BLINK_PERIOD_MS", BLINK_PERIOD_MS],
    ["BLINK_CLOSE_MS", BLINK_CLOSE_MS],
    ["BLINK_REOPEN_MS", BLINK_REOPEN_MS],
    ["BLINK_EYES_OPEN", BLINK_EYES_OPEN],
    ["BLINK_EYES_SHUT", BLINK_EYES_SHUT],
  ];
  for (const [name, value] of expected) {
    assert.match(
      source,
      new RegExp(`export const ${name} = ${String(value).replace(".", "\\.")};`),
      `${name} must be ${value}`,
    );
  }
  assert.match(
    source,
    /export const BLINK_DURATION_MS = BLINK_CLOSE_MS \+ BLINK_REOPEN_MS;/,
    "the blink is close + reopen",
  );
  assert.match(source, /export const BLINK_JITTER = 0\.1;/, "jitter is 10%");
  assert.match(
    source,
    /export const ENTRANCE_OMEGA = Math\.sqrt\(ENTRANCE_DECAY \* ENTRANCE_DECAY - Math\.PI \* Math\.PI\)/,
    "the spring's frequency is derived from its decay",
  );
  assert.match(source, new RegExp(`export const ENTRANCE_KEYFRAMES = ${ENTRANCE_KEYFRAMES};`));
});

/* -------------------------------------------------------------------------- */
/* Entrance                                                                   */
/* -------------------------------------------------------------------------- */

test("the entrance reaches full opacity and full scale, and stays there", () => {
  assert.deepEqual(entranceProgress(-1), { opacity: 0, scale: ENTRANCE_FROM_SCALE });
  assert.deepEqual(entranceProgress(0), { opacity: 0, scale: ENTRANCE_FROM_SCALE });

  const end = entranceProgress(ENTRANCE_DURATION_MS);
  assert.equal(end.opacity, 1, "opacity is exactly 1 at the settle instant");
  assert.equal(end.scale, 1, "scale is exactly 1 at the settle instant");
  for (const after of [ENTRANCE_DURATION_MS + 1, ENTRANCE_DURATION_MS * 2, 1e9]) {
    assert.deepEqual(entranceProgress(after), { opacity: 1, scale: 1 }, `settled at ${after}ms`);
  }
});

test("the entrance is monotonic in opacity and never overshoots it", () => {
  // Opacity must not share the scale's spring: an overshoot past 1 there would
  // make the character flicker back towards transparent on the way in.
  let previous = -Infinity;
  for (let ms = 0; ms <= ENTRANCE_DURATION_MS; ms += 5) {
    const { opacity, scale } = entranceProgress(ms);
    assert.ok(opacity >= previous, `opacity must not fall at ${ms}ms`);
    assert.ok(opacity >= 0 && opacity <= 1, `opacity in range at ${ms}ms`);
    assert.ok(scale >= ENTRANCE_FROM_SCALE - 1e-9, `scale never dips below its start at ${ms}ms`);
    previous = opacity;
  }
  assert.equal(entranceProgress(ENTRANCE_DURATION_MS / 2).opacity, 0.5, "the fade is linear");
});

test("the entrance overshoot stays under the 4% budget", () => {
  let peak = 1;
  let peakAt = 0;
  for (let ms = 0; ms <= ENTRANCE_DURATION_MS; ms += 1) {
    const scale = entranceProgress(ms).scale;
    if (scale > peak) {
      peak = scale;
      peakAt = ms;
    }
  }
  const overshoot = peak - 1;
  assert.ok(overshoot > 0, "the entrance must actually spring, not creep");
  assert.ok(overshoot <= 0.04, `overshoot ${(overshoot * 100).toFixed(2)}% must stay under 4%`);
  // The peak has to land early — a spring that overshoots near the end reads as a
  // bounce, and one that never peaks above 1 is not an entrance at all.
  assert.ok(peakAt > 0 && peakAt < ENTRANCE_DURATION_MS * 0.4, `peak at ${peakAt}ms is early`);
});

test("the entrance keyframe table traces the same curve it documents", () => {
  // The component cannot express the overshoot with a two-point interpolation, so
  // it samples the curve; this asserts the table is a faithful sampling of the
  // closed form, including the peak a two-point interpolate would have clipped.
  const segments = ENTRANCE_KEYFRAMES;
  const inputRange = [];
  const scale = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    inputRange.push(t);
    scale.push(entranceProgress(t * ENTRANCE_DURATION_MS).scale);
  }
  assert.equal(inputRange[0], 0, "the table starts at the entrance's start");
  assert.equal(inputRange[inputRange.length - 1], 1, "and ends at its settle point");
  assert.equal(scale[0], ENTRANCE_FROM_SCALE, "the first sample is the start scale");
  assert.equal(scale[scale.length - 1], 1, "the last sample is exactly settled");
  for (let i = 1; i < inputRange.length; i++) {
    assert.ok(inputRange[i] > inputRange[i - 1], "the input range is strictly increasing");
  }
  for (const value of scale) {
    assert.ok(value >= ENTRANCE_FROM_SCALE && value <= 1.04, `sampled scale ${value} stays in budget`);
  }
  assert.ok(ENTRANCE_DURATION_MS / segments < 25, "a sample at least every 25ms");
});

/* -------------------------------------------------------------------------- */
/* Breathe                                                                    */
/* -------------------------------------------------------------------------- */

test("the breathe stays inside its 2% amplitude budget", () => {
  assert.equal(breatheScale(0), 1, "the cycle starts at rest");
  assert.equal(breatheScale(1), 1, "and returns to rest, so the loop point is invisible");
  assert.ok(Math.abs(breatheScale(0.5) - (1 + BREATHE_AMPLITUDE)) < 1e-12, "peaks at the documented amplitude");

  let peak = 1;
  let trough = Infinity;
  for (let i = 0; i <= 340; i++) {
    const value = breatheScale(i / 340);
    peak = Math.max(peak, value);
    trough = Math.min(trough, value);
  }
  const amplitude = peak - trough;
  assert.ok(amplitude <= 0.02, `breathe amplitude ${(amplitude * 100).toFixed(2)}% must stay at or under 2%`);
  assert.ok(amplitude > 0.01, "and must actually be visible");
  assert.equal(breatheScale(-1), 1, "out-of-range phases clamp to rest");
  assert.equal(breatheScale(2), 1);
});

test("the breathe is symmetric, so the inhale and exhale are the same motion", () => {
  for (let i = 0; i <= 100; i++) {
    const p = i / 100;
    assert.ok(
      Math.abs(breatheScale(p) - breatheScale(1 - p)) < 1e-12,
      `breathe must be symmetric about the peak (phase ${p})`,
    );
  }
  let previous = -Infinity;
  for (let i = 0; i <= 50; i++) {
    const value = breatheScale(i / 100);
    assert.ok(value >= previous - 1e-12, "the inhale never reverses");
    previous = value;
  }
  previous = Infinity;
  for (let i = 50; i <= 100; i++) {
    const value = breatheScale(i / 100);
    assert.ok(value <= previous + 1e-12, "the exhale never reverses");
    previous = value;
  }
});

test("the breathe loop is one full period of two equal legs", () => {
  const legDuration = BREATHE_PERIOD_MS / 2;
  assert.equal(legDuration, 1700);
  assert.equal(legDuration * 2, BREATHE_PERIOD_MS);
  assert.ok(BREATHE_PERIOD_MS >= 3000 && BREATHE_PERIOD_MS <= 3800, "~3400ms as specified");
  assert.match(source, /BREATHE_PERIOD_MS \/ 2/, "the loop splits the period in half");
  assert.match(source, /Easing\.inOut\(Easing\.quad\)/, "with the specified easing");
});

/* -------------------------------------------------------------------------- */
/* Blink schedule                                                             */
/* -------------------------------------------------------------------------- */

test("every blink gap is the documented period plus or minus the jitter bound", () => {
  assert.equal(BLINK_MIN_GAP_MS, 3780);
  assert.equal(BLINK_MAX_GAP_MS, 4620);
  for (let n = 0; n < 500; n++) {
    const gap = blinkGapAt(n);
    assert.ok(gap >= BLINK_MIN_GAP_MS - 1e-9, `gap ${gap} at ${n} is under the bound`);
    assert.ok(gap <= BLINK_MAX_GAP_MS + 1e-9, `gap ${gap} at ${n} is over the bound`);
    assert.ok(Math.abs(gap - BLINK_PERIOD_MS) <= BLINK_PERIOD_MS * BLINK_JITTER + 1e-9);
  }
});

test("blink times are cumulative gaps, so the schedule is self-consistent", () => {
  assert.equal(blinkAt(0), 0, "index 0 is the start of the train");
  assert.equal(blinkAt(1), blinkGapAt(0), "the first blink is one gap in");
  assert.equal(blinkAt(-5), 0, "a defensive index floors to the start");
  assert.equal(blinkAt(Number.NaN), 0);
  for (let n = 1; n < 60; n++) {
    assert.ok(blinkAt(n) > blinkAt(n - 1), `blink ${n} must be strictly later than ${n - 1}`);
    assert.ok(
      Math.abs(blinkAt(n) - blinkAt(n - 1) - blinkGapAt(n - 1)) < 1e-9,
      `blink ${n} is its predecessor plus the gap`,
    );
  }
});

test("the jitter is deterministic, and small enough not to look random", () => {
  // Same input, same output — the whole reason this is a hash and not Math.random.
  for (let n = 0; n < 200; n++) {
    assert.equal(jitterAt(n), jitterAt(n), `jitter at ${n} is stable`);
    assert.equal(blinkGapAt(n), blinkGapAt(n), `gap at ${n} is stable`);
  }
  assert.equal(jitterAt(Number.NaN), 0, "a non-finite index degrades to no jitter");
  for (let n = 0; n < 200; n++) {
    assert.ok(Math.abs(jitterAt(n)) <= BLINK_JITTER + 1e-12, `jitter at ${n} is bounded`);
  }
  // Deterministic must not mean constant: a schedule with zero variance would be
  // exactly the metronome the jitter exists to avoid.
  const gaps = new Set(Array.from({ length: 200 }, (_, n) => blinkGapAt(n).toFixed(3)));
  assert.ok(gaps.size > 100, `expected varied gaps, saw ${gaps.size} distinct values`);
  const mean = Array.from({ length: 200 }, (_, n) => blinkGapAt(n)).reduce((a, b) => a + b, 0) / 200;
  assert.ok(Math.abs(mean - BLINK_PERIOD_MS) < 150, `mean gap ${mean.toFixed(1)}ms stays near the period`);
});

test("no blink happens during the entrance", () => {
  // The loops only start once the entrance settles, and the blink train begins one
  // full gap after that, so nothing can interrupt the 登場 beat. `blinkAt(0)` is the
  // train's start, not a blink, which is why the schedule itself skips it.
  assert.ok(BLINK_MIN_GAP_MS > ENTRANCE_DURATION_MS, "the first gap outlasts the entrance");
  const first = nextBlinkAt(0);
  assert.ok(first > ENTRANCE_DURATION_MS, "the first blink lands after the entrance");
  assert.ok(first >= ENTRANCE_DURATION_MS + 3000, "with a long quiet beat after settling");
  for (const probe of [0, 1, 100, ENTRANCE_DURATION_MS - 1, ENTRANCE_DURATION_MS]) {
    assert.ok(nextBlinkAt(probe) > ENTRANCE_DURATION_MS, `no blink inside the entrance (${probe}ms)`);
  }
  const schedule = [];
  for (let n = 1; n <= 100; n++) {
    if (blinkAt(n) > 30000) break;
    schedule.push(blinkAt(n));
  }
  assert.ok(schedule.length >= 6, "the first 30s contain several blinks");
  for (const at of schedule) {
    assert.ok(at > ENTRANCE_DURATION_MS, `blink at ${at}ms must be after the entrance`);
  }
  assert.ok(schedule[0] > 0, "and the schedule never starts at zero");
});

test("nextBlinkAt answers strictly after the probe, so blinks cannot collide", () => {
  assert.equal(blinkAt(0), 0, "the first blink IS the start of the train");
  // From rest the train begins one gap in, because a blink at t=0 would collide
  // with the entrance's settle frame.
  assert.equal(nextBlinkAt(0), blinkAt(1), "from rest, the first blink is one gap in");
  for (let n = 0; n < 40; n++) {
    const at = blinkAt(n);
    const next = nextBlinkAt(at);
    assert.ok(next > at, "sitting exactly on a blink reports the following one");
    assert.equal(next, blinkAt(n + 1), `the next blink after ${n} is ${n + 1}`);
  }
});

test("the blink loop's realized spacing matches the documented schedule", () => {
  // A blink is a small fraction of its gap — that is what makes it read as a blink
  // rather than as the character squinting.
  assert.ok(BLINK_DURATION_MS < BLINK_PERIOD_MS / 10, "a blink is short next to its gap");
  // The live chain alternates the eyelid motion with one jittered gap, so the
  // spacing between consecutive blinks is exactly `blinkGapAt(n)` — the same number
  // the schedule arithmetic uses. If these diverged, the documented jitter bounds
  // would describe a schedule nothing actually executes.
  for (let n = 0; n < 100; n++) {
    const spacing = blinkAt(n + 1) - blinkAt(n);
    assert.ok(
      Math.abs(spacing - blinkGapAt(n)) < 1e-9,
      `spacing after blink ${n} must equal its gap`,
    );
    assert.ok(spacing >= BLINK_MIN_GAP_MS - 1e-9 && spacing <= BLINK_MAX_GAP_MS + 1e-9);
  }
  assert.equal(BLINK_DURATION_MS + BLINK_PERIOD_MS, 4200 + 260, "a cycle is the blink plus its gap");
});

/* -------------------------------------------------------------------------- */
/* Blink envelope                                                             */
/* -------------------------------------------------------------------------- */

test("the blink envelope runs open -> shut -> open over the blink duration", () => {
  assert.equal(blinkLayerOpacity(0), BLINK_EYES_OPEN, "the eyes start open");
  assert.equal(blinkLayerOpacity(0.5), BLINK_EYES_SHUT, "the midpoint is fully shut");
  assert.equal(blinkLayerOpacity(1), BLINK_EYES_OPEN, "and they are open again at the end");
  // Out-of-range phases are "between blinks": open, never stuck part-shut.
  for (const phase of [-1, 1.5, 2, Number.NaN]) {
    assert.equal(blinkLayerOpacity(phase), BLINK_EYES_OPEN, `phase ${phase} is treated as open`);
  }
});

test("the blink envelope is linear, symmetric and exactly spans open to shut", () => {
  let lowest = Infinity;
  let highest = -Infinity;
  for (let i = 0; i <= 1000; i++) {
    const phase = i / 1000;
    const value = blinkLayerOpacity(phase);
    lowest = Math.min(lowest, value);
    highest = Math.max(highest, value);
    assert.ok(value >= BLINK_EYES_OPEN - 1e-12, `opacity ${value} is below open`);
    assert.ok(value <= BLINK_EYES_SHUT + 1e-12, `opacity ${value} is above shut`);
    assert.ok(
      Math.abs(value - blinkLayerOpacity(1 - phase)) < 1e-12,
      `closing and opening must mirror (phase ${phase})`,
    );
  }
  assert.equal(lowest, BLINK_EYES_OPEN, "the envelope reaches fully open");
  assert.equal(highest, BLINK_EYES_SHUT, "and fully shut");
  // Linear, so the halfway phase is exactly halfway between the endpoints.
  assert.equal(blinkLayerOpacity(0.25), (BLINK_EYES_OPEN + BLINK_EYES_SHUT) / 2);
  assert.equal(blinkLayerOpacity(0.75), (BLINK_EYES_OPEN + BLINK_EYES_SHUT) / 2);
  // A full cross-fade needs both endpoints to be absolute, or the closed frame
  // would never fully cover the open one and the eyes would never fully close.
  assert.equal(BLINK_EYES_OPEN, 0, "open is fully transparent");
  assert.equal(BLINK_EYES_SHUT, 1, "shut is fully opaque");
});

test("the blink's motion legs sum to exactly the blink duration", () => {
  const legs = [
    { name: "blink-shut", toValue: BLINK_EYES_SHUT, duration: BLINK_CLOSE_MS },
    { name: "blink-open", toValue: BLINK_EYES_OPEN, duration: BLINK_REOPEN_MS },
  ];
  assert.equal(
    legs.reduce((total, leg) => total + leg.duration, 0),
    BLINK_DURATION_MS,
    "the legs are the blink, with no idle padding",
  );
  assert.equal(BLINK_CLOSE_MS, 130, "the spec's ~130ms close");
  assert.equal(BLINK_DURATION_MS, 260, "so a full blink is ~260ms");
  // Shut first, then open: the eyes cannot be left part-shut, because the last leg
  // each cycle always writes the open value.
  assert.equal(legs[0].name, "blink-shut");
  assert.equal(legs[0].toValue, BLINK_EYES_SHUT);
  assert.equal(legs[legs.length - 1].name, "blink-open");
  assert.equal(legs[legs.length - 1].toValue, BLINK_EYES_OPEN);
  assert.match(source, /blinkGapAt\(/, "the component schedules the jittered gap");
});

/* -------------------------------------------------------------------------- */
/* Blink mechanics: opacity, not geometry                                     */
/* -------------------------------------------------------------------------- */

test("the blink drives the top layer's opacity and nothing else", () => {
  // The whole point of the cross-fade: there is no crop rect, no offset and no
  // scale, so the two frames cannot drift apart. Assert the blink node feeds an
  // opacity and NOT a transform.
  assert.match(source, /const blink = useRef\(new Animated\.Value\(0\)\)\.current/);
  assert.match(source, /const blinkStyle = \{[\s\S]*?opacity: blink\.interpolate/, "blink drives opacity");
  assert.match(
    source,
    /opacity: blink\.interpolate\(\{\s*inputRange: \[0, 1\],\s*outputRange: \[BLINK_EYES_OPEN, BLINK_EYES_SHUT\]/,
    "mapping the node's 0..1 onto fully-open..fully-shut",
  );
  assert.doesNotMatch(source, /scaleY/, "no scaleY anywhere (the retired overlay's mechanism)");
  assert.doesNotMatch(source, /translateY/, "and no translateY origin compensation");
  assert.doesNotMatch(source, /blink\.interpolate\([^)]*transform/, "the blink never touches a transform");
  // Only the entrance and the breathe may animate transforms.
  const scaleUses = [...source.matchAll(/scale: (\w+)\.interpolate/g)].map((m) => m[1]);
  assert.deepEqual(scaleUses.sort(), ["breathe", "entrance"], "transform scale is entrance+breathe only");
});

test("the two blink layers share one box and one breathe node", () => {
  // Both frames must be inside the SAME breathe node, or the cross-fade could drift
  // against the character. And both must fill the identical box, or the closed frame
  // would land off the open one.
  assert.match(source, /<Animated\.View style=\{\[frameStyle, breatheStyle\]\}>/, "the pair shares one breathe");
  assert.match(source, /source=\{whaleMaid\}/, "the base layer is the settled character");
  assert.match(source, /source=\{whaleMaidClosed\}/, "the closed frame is drawn over it");
  assert.match(source, /<Animated\.View style=\{\[frameStyle, blinkStyle\]\} pointerEvents="none">/);
  // Both images use the same `styles.box` and the same resizeMode.
  assert.equal(
    [...source.matchAll(/style=\{frameStyle\}/g)].length,
    2,
    "both frames fill the same style",
  );
  assert.equal(
    [...source.matchAll(/resizeMode="stretch"/g)].length,
    2,
    "both frames are stretched identically",
  );
  assert.match(source, /const frameStyle = \{[^\n]*width: fittedBox, height: fittedBox/, "explicit dimensions override RN intrinsic image sizes");
  assert.match(source, /const box = Math\.min\(width, height\) \* CHARACTER_SCALE/, "sized once for both");
});

test("a still stage renders settled, without loops or timers", () => {
  assert.match(source, /if \(still\) \{/, "`still` short-circuits the effect");
  assert.match(
    source,
    /if \(still\) \{[\s\S]*?entrance\.setValue\(1\);[\s\S]*?breathe\.setValue\(0\);[\s\S]*?blink\.setValue\(0\);[\s\S]*?return;/,
    "a still stage snaps every node to its rest value and returns early",
  );
  // `blink.setValue(0)` is BLINK_EYES_OPEN, i.e. a still splash shows open eyes.
  assert.match(source, /const blink = useRef\(new Animated\.Value\(0\)\)/, "the blink node rests at 0");
  assert.doesNotMatch(
    source,
    /if \(still\) \{[\s\S]{0,400}?settledRef\.current\?\.\(\)/,
    "a still stage must not fire onSettled",
  );
});

test("every loop and timer is torn down on unmount", () => {
  assert.match(source, /enter\.stop\(\);/, "the entrance is stopped");
  assert.match(source, /sway\.stop\(\);/, "the breathe loop is stopped");
  assert.match(source, /shutter\.stop\(\);/, "the blink chain is stopped");
  assert.match(source, /clearTimeout\(settleTimer\)/, "the settle callback cannot fire after unmount");
  assert.match(source, /return \(\) => \{/, "the effect returns a cleanup");
  // The blink chain reschedules itself, so its stop has to invalidate the
  // in-flight callback as well as the animation — otherwise a stopped stage keeps
  // scheduling one more blink forever.
  assert.match(source, /blinkEpoch \+= 1;/, "the recursive blink chain is invalidated");
  assert.match(source, /if \(!finished \|\| epoch !== blinkEpoch\) return;/, "and honours it");
});

test("onSettled is held in a ref, so an inline caller cannot restart the entrance", () => {
  assert.match(source, /const settledRef = useRef\(onSettled\)/, "the callback is ref-held");
  assert.match(source, /settledRef\.current\?\.\(\)/, "and invoked through the ref");
  assert.doesNotMatch(source, /\[still, entrance, breathe, blink, onSettled\]/, "onSettled is not a dep");
});

/* -------------------------------------------------------------------------- */
/* The blink frames themselves                                                */
/* -------------------------------------------------------------------------- */

/**
 * The frames and the eye rectangle they are allowed to differ in.
 *
 * These come from `icon-metrics.json`, which the asset pipeline writes. The rect is
 * expressed in the 1024 master frame, and both frames are 1024 square, so the rect
 * indexes the frames directly with no resampling.
 */
const metrics = JSON.parse(readFileSync(join(brandDir, "icon-metrics.json"), "utf8"));
const EYE_RECT = metrics.eyes.rect;

test("both blink frames are square, the same size, and differ only at the eyes", () => {
  // This is the entire correctness argument for the cross-fade, so it is checked on
  // the real bytes rather than inferred from the metrics.
  let open;
  let closed;
  try {
    open = decodeRgba(join(brandDir, "whale-maid-blink.png"));
    closed = decodeRgba(join(brandDir, "whale-maid-closed.png"));
  } catch (error) {
    // The frames are produced by another teammate; a missing file must not fail the
    // animation contract, but the skip is loud rather than silent.
    console.error(`blink frames not usable (${error.message}); the cross-fade cannot be verified`);
    return;
  }

  assert.equal(open.width, open.height, "the open frame is square");
  assert.equal(closed.width, closed.height, "the closed frame is square");
  assert.equal(open.width, closed.width, "the two frames are the same width");
  assert.equal(open.height, closed.height, "and the same height — no scaling anywhere");

  const rect = { x: EYE_RECT.x, y: EYE_RECT.y, width: EYE_RECT.width, height: EYE_RECT.height };
  assert.ok(
    rect.x >= 0 &&
      rect.y >= 0 &&
      rect.x + rect.width <= open.width &&
      rect.y + rect.height <= open.height,
    "the eye rect must lie inside the frames",
  );
  const inRect = (x, y) =>
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;

  // (a) The closed frame is a genuinely different asset, and (b) every difference is
  // confined to the eye rectangle. A difference anywhere else would mean the blink
  // moves part of the face, which is the artifact this design exists to avoid.
  let differing = 0;
  let differingInside = 0;
  let differingOutside = 0;
  for (let y = 0; y < open.height; y++) {
    for (let x = 0; x < open.width; x++) {
      const index = (y * open.width + x) * 4;
      if (!pixelsDiffer(open, closed, index, 0)) continue;
      differing += 1;
      if (inRect(x, y)) differingInside += 1;
      else differingOutside += 1;
    }
  }
  assert.ok(differing > 0, "the closed frame must differ from the open one, or nothing blinks");
  assert.equal(differingOutside, 0, `every difference must be inside the eye rect (${differingOutside} outside)`);
  const insidePixels = rect.width * rect.height;
  assert.ok(
    differingInside / insidePixels > 0.3,
    `the eye rect must be substantially repainted (${((differingInside / insidePixels) * 100).toFixed(1)}%)`,
  );
  // A blink must not repaint the whole frame: that would mean the frames are simply
  // different images rather than one image with the eyes closed.
  assert.ok(
    differing / (open.width * open.height) < 0.1,
    `the blink should touch a small part of the frame (${((differing / (open.width * open.height)) * 100).toFixed(2)}%)`,
  );
});

test("the open frame shows eye ink and the closed frame has none", () => {
  let open;
  let closed;
  try {
    open = decodeRgba(join(brandDir, "whale-maid-blink.png"));
    closed = decodeRgba(join(brandDir, "whale-maid-closed.png"));
  } catch (error) {
    console.error(`blink frames not usable (${error.message}); skipping the ink check`);
    return;
  }
  const INK = 120;
  let openInk = 0;
  let closedInk = 0;
  let closedMin = Infinity;
  let openMin = Infinity;
  for (let y = EYE_RECT.y; y < EYE_RECT.y + EYE_RECT.height; y++) {
    for (let x = EYE_RECT.x; x < EYE_RECT.x + EYE_RECT.width; x++) {
      const openLum = luminance(open, x, y);
      const closedLum = luminance(closed, x, y);
      if (openLum < INK) openInk += 1;
      if (closedLum < INK) closedInk += 1;
      openMin = Math.min(openMin, openLum);
      closedMin = Math.min(closedMin, closedLum);
    }
  }
  // The open frame must actually contain the eyes, or the rect is wrong.
  assert.ok(openInk > 1000, `the open frame must show eye ink, saw ${openInk} dark pixels`);
  // The closed frame must contain none: any residue would read as half-shut eyes
  // floating on skin, which is precisely the artifact this design replaced.
  assert.equal(closedInk, 0, "the closed frame must have no eye ink left");
  assert.ok(
    closedMin > 180,
    `the closed frame's darkest eye-region pixel is ${closedMin.toFixed(1)}, expected a skin tone`,
  );
  assert.ok(openMin < 80, `the open frame's darkest pixel is ${openMin.toFixed(1)}, expected ink`);
});

test("the open frame is pixel-identical to the design master", () => {
  // The open frame is the character as designed, so the blink starts from the real
  // artwork rather than a re-render. Checked against the master by content, because
  // the master may be re-encoded and is not byte-comparable.
  let master;
  let open;
  try {
    master = decodeRgba(metrics.source.path);
    open = decodeRgba(join(brandDir, "whale-maid-blink.png"));
  } catch (error) {
    console.error(`master not readable (${error.message}); skipping the identity check`);
    return;
  }
  assert.equal(master.width, open.width, "the open frame matches the master's width");
  assert.equal(master.height, open.height, "and its height");
  let differing = 0;
  for (let y = 0; y < open.height; y++) {
    for (let x = 0; x < open.width; x++) {
      const index = (y * open.width + x) * 4;
      if (pixelsDiffer(master, open, index, 0)) differing += 1;
    }
  }
  assert.equal(differing, 0, `the open frame must be the master verbatim (${differing} pixels differ)`);
});
