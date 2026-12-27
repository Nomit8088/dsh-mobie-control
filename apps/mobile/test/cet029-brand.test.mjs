import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { alphaBounds, alphaStats, decodePng } from "../../../tools/brand-assets/png.mjs";
import * as logic from "../src/update/logic.ts";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const native = "modules/dsh-mobile-native/android/src/main";
const source = (name) => read(`${native}/java/dev/dshmobile/nativemod/${name}.kt`);

test("the themed whale fits the circular safe zone and keeps both eyes transparent", () => {
  const { adaptiveIcon } = JSON.parse(read("app.json")).expo.android;
  assert.equal(adaptiveIcon.foregroundImage, "./assets/android-icon-foreground.png");
  assert.equal(adaptiveIcon.monochromeImage, "./assets/android-icon-monochrome.png");
  const bytes = readFileSync(new URL(`../${adaptiveIcon.monochromeImage}`, import.meta.url));
  const image = decodePng(bytes);
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1024);
  const metrics = { bytes: bytes.length, alphaStats: alphaStats(image), alphaBounds: alphaBounds(image) };
  assert.ok(metrics.alphaStats.partial > 0, "preserve antialiased edges");
  assert.deepEqual(metrics, JSON.parse(read("assets/brand/icon-metrics.json")).icons.monochrome);
  const icons = JSON.parse(read("assets/brand/icon-metrics.icons.json"));
  assert.deepEqual(metrics, icons.files.monochrome);
  assert.equal(icons.monochrome.source, `apps/mobile/${native}/res/drawable/ic_cetus_notification.xml`);
  const dp = 108 / image.width;
  for (let i = 0; i < image.data.length; i += 4) {
    if (!image.data[i + 3]) continue;
    const x = ((i / 4) % image.width + 0.5) * dp - 54;
    const y = (Math.floor(i / 4 / image.width) + 0.5) * dp - 54;
    assert.ok(x * x + y * y < 33 * 33);
    assert.equal(image.data[i] | image.data[i + 1] | image.data[i + 2], 0);
  }
  const alpha = (x, y) => image.data[(Math.floor((y + 22) / dp) * image.width + Math.floor((x + 22) / dp)) * 4 + 3];
  assert.deepEqual([16, 24, 32, 40, 48].map(x => alpha(x, 38)), [255, 0, 255, 0, 255]);
});

test("private and redacted alerts share the whale while foreground services and control have distinct signs", () => {
  const notifications = source("CetusNotifications");
  const pushes = source("CetusPushNotifications");
  const service = source("CetusBackgroundService");
  const update = source("UpdateDownloadService");
  const whale = /\.setSmallIcon\(R\.drawable\.ic_cetus_notification\)/g;
  assert.equal(notifications.match(whale)?.length, 5);
  assert.equal(pushes.match(whale)?.length, 2);
  assert.match(notifications, /if \(mode == "act"\) R\.drawable\.ic_cetus_act else R\.drawable\.ic_cetus_view/);
  assert.match(notifications, /\.addAction\(0, "立即停止", stop\)/);
  assert.match(service, /setSmallIcon\(R\.drawable\.ic_cetus_connection\)/);
  for (const stage of ["ready", "failed", "verifying"]) assert.ok(update.includes(`"${stage}" -> R.drawable.ic_cetus_${stage}`));
  assert.match(update, /else -> R\.drawable\.ic_cetus_download/);
  assert.match(update, /if \(status == "downloading" && total > 0\) setProgress/);
  const paths = new Set();
  const references = [notifications, pushes, service, update].join("\n").matchAll(/R\.drawable\.(ic_cetus_\w+)/g);
  for (const [, icon] of references) {
    const xml = read(`${native}/res/drawable/${icon}.xml`);
    assert.match(xml, /android:width="24dp" android:height="24dp"/);
    assert.match(xml, /android:(fill|stroke)Color="#FFFFFFFF"/);
    if (icon === "ic_cetus_notification") assert.match(xml, /android:fillType="evenOdd"/);
    const path = xml.match(/android:pathData="([^"]+)"/)?.[1];
    assert.ok(path);
    paths.add(path);
  }
  assert.equal(paths.size, 8);
});

function component(name, modules) {
  const { outputText } = ts.transpileModule(read(name), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: "element" },
  });
  const exports = {};
  const element = (type, props, ...children) => typeof type === "function" ? type(props) : { type, props, children };
  new Function("require", "exports", "element", outputText)(id => modules[id], exports, element);
  return exports;
}

test("update feedback follows real download progress, pauses with the app, and leaves verification static", () => {
  const theme = { motionPaused: false };
  const state = { updateStatus: { kind: "downloading", receivedBytes: 20, totalBytes: 80 } };
  const runs = [];
  let stop;
  const modules = {
    react: { useRef: current => ({ current }), useEffect(effect) { stop?.(); stop = effect(); } },
    "react-native": {
      Text: "Text", View: "View", Pressable: "Pressable", ActivityIndicator: "Spinner", Easing: { out: x => x },
      Animated: {
        View: "Track",
        Value: class { setValue(value) { this.value = value; } interpolate() { return this.value; } },
        timing: (_, { toValue }) => ({ start: () => runs.push(toValue), stop: () => runs.push("stop") }),
      },
    },
    "../store/AppStoreProvider.tsx": { useAppStore: select => select(state) },
    "../theme/ThemeProvider.tsx": { useTheme: () => theme },
    "../ui/codex/icons.tsx": { ShieldIcon: "Shield", SuccessIcon: "Ready", AlertCircleIcon: "Error" },
    "../ui/codex/Primitives.tsx": { Card: "Card", text: (_, style) => style },
    "../ui/codex/tokens.ts": { metrics: { space: {} }, useCodexColors: () => ({}), useCodexFonts: () => ({}) },
    "./logic.ts": logic,
  };
  modules["../ui/codex/Motion.tsx"] = component("src/ui/codex/Motion.tsx", {
    ...modules, "../../theme/ThemeProvider.tsx": modules["../theme/ThemeProvider.tsx"], "./icons.tsx": { ClockIcon: "Clock" },
  });
  const { AppUpdateCard } = component("src/update/AppUpdateCard.tsx", modules);
  const nodes = tree => typeof tree === "object" && tree ? [tree, ...tree.children.flatMap(nodes)] : [];
  const render = () => nodes(AppUpdateCard());
  const find = (tree, type) => tree.find(node => node.type === type);
  const initial = render();
  assert.equal(initial.find(node => node.props?.accessibilityLabel === "更新包下载进度").props.accessibilityValue.now, 25);
  assert.equal(find(initial, "Spinner"), undefined);
  theme.motionPaused = true;
  state.updateStatus.receivedBytes = 40;
  assert.equal(find(render(), "Track").props.style.width, 0.5);
  assert.deepEqual(runs, [0.25, "stop"]);
  state.updateStatus = { kind: "checking" };
  assert.ok(find(render(), "Clock"));
  theme.motionPaused = false;
  assert.ok(find(render(), "Spinner"));
  state.updateStatus = { kind: "verifying", totalBytes: 80 };
  const verifying = render();
  assert.ok(find(verifying, "Shield"));
  assert.equal(find(verifying, "Track"), undefined);
  assert.equal(find(verifying, "Spinner"), undefined);
  state.updateStatus = { kind: "ready-to-install", versionName: "1.2.3" };
  assert.ok(find(render(), "Ready"));
  state.updateStatus = { kind: "failed", retry: "download", message: "下载中断" };
  const failed = render();
  assert.ok(find(failed, "Error"));
  assert.equal(find(failed, "Pressable").props.accessibilityLabel, "继续下载");
});
