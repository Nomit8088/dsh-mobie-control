import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/access/PersonalReleaseButton.tsx", import.meta.url), "utf8");
const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
} }).outputText, ["exports", "require"]);
const installed = { packageName: "dev.dshmobile.app", versionCode: 109, versionName: "1.2.3" };
const releasePage = "https://github.com/Nomit8088/dsh-mobie-control/releases";

function fixture(build = () => installed, open = () => {}) {
  const alerts = [], calls = [], exports = {};
  let dispose;
  const modules = {
    react: { useEffect(effect) { dispose = effect(); }, useRef: current => ({ current }) },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "react-native": { Alert: { alert: (title, message, buttons, options) => alerts.push({ title, message, buttons, options }) },
      Linking: { openURL(url) { calls.push(url); return open(); } } },
    "../ui/codex/Primitives.tsx": { ActionButton: "button" },
    "../../modules/dsh-mobile-native/index.ts": { getNativeModule: () => ({ getAppBuildInfo() { calls.push("build"); return build(); } }) },
  };
  load(exports, name => { assert.ok(name in modules, name); return modules[name]; });
  const button = exports.PersonalReleaseButton({ url: "https://example.invalid/from-qr" });
  assert.equal(button.props.label, "手动更新 App");
  const confirm = () => alerts.at(-1).buttons.find(b => b.text === "前往发行页").onPress;
  return { press: button.props.onPress, calls, alerts, confirm, dispose };
}

test("personal releases require two gestures and open only the fixed repository with no parameters", async () => {
  const f = fixture();
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.alerts, []);
  await Promise.all([f.press(), f.press()]);
  await f.press();
  assert.deepEqual(f.calls, ["build"]);
  assert.equal(f.alerts.length, 1);
  for (const text of [installed.versionName, String(installed.versionCode), installed.packageName, "app/v", "签名", "更高", "勿卸载"]) {
    assert.ok(f.alerts[0].message.includes(text), text);
  }
  const confirm = f.confirm();
  await Promise.all([confirm(), confirm()]);
  await confirm();
  assert.deepEqual(f.calls, ["build", releasePage]);
});

test("cancel, system dismissal and a stale dialog cannot send permission to a later request", async () => {
  for (const how of ["button", "system"]) {
    const f = fixture();
    await f.press();
    const stale = f.confirm();
    const { buttons, options } = f.alerts[0];
    if (how === "button") buttons.find(button => button.style === "cancel").onPress();
    else options.onDismiss();
    await f.press();
    await stale();
    options.onDismiss();
    assert.deepEqual(f.calls, ["build", "build"]);
    await f.confirm()();
    assert.deepEqual(f.calls, ["build", "build", releasePage]);
  }
});

test("leaving the chooser or target retires the build read, confirmation and browser failure", async () => {
  const read = Promise.withResolvers(), open = Promise.withResolvers();
  const first = fixture(() => read.promise);
  const waiting = first.press();
  first.dispose(); read.resolve(installed); await waiting;
  assert.deepEqual(first.alerts, []);
  const second = fixture();
  await second.press(); second.dispose(); await second.confirm()();
  assert.deepEqual(second.calls, ["build"]);
  const third = fixture(undefined, () => open.promise);
  await third.press(); const opening = third.confirm()();
  third.dispose(); open.reject(new Error("sensitive")); await opening;
  assert.equal(third.alerts.length, 1);
});

test("unknown installed versions do not fall back to a hardcoded build or disclose native failures", async () => {
  for (const value of [null, { ...installed, versionCode: 0 }, { ...installed, versionCode: "109" },
    { ...installed, versionCode: 1.5 }, { ...installed, versionName: "bad\nsource" }, { ...installed, packageName: "bad/source" }]) {
    const f = fixture(() => value);
    await f.press();
    assert.match(f.alerts[0].title, /无法核实/);
    assert.equal(f.alerts[0].buttons, undefined);
    assert.deepEqual(f.calls, ["build"]);
  }
  let locked = true;
  const f = fixture(() => { if (locked) throw Error("sensitive"); return installed; }, () => Promise.reject(Error("sensitive")));
  await f.press(); locked = false;
  await f.press(); await f.confirm()();
  assert.match(f.alerts.at(-1).title, /无法打开/);
  assert.doesNotMatch(JSON.stringify(f.alerts), /sensitive/);
  assert.deepEqual(f.calls, ["build", "build", releasePage]);
});
