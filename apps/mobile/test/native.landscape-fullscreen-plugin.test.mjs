import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const withLandscapeFullscreen = require("../plugins/withLandscapeFullscreen.js");
const { injectLandscapeFullscreen } = withLandscapeFullscreen;

const activity = `package dev.dshmobile.app

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // @generated begin expo-splashscreen
    SplashScreenManager.registerOnActivity(this)
    // @generated end expo-splashscreen
    super.onCreate(null)
  }
}
`;

test("the Android mod installs activity lifecycle hooks and survives repeated prebuilds", async () => {
  const config = withLandscapeFullscreen({ name: "Cetus", slug: "cetus" });
  const run = config.mods.android.mainActivity;
  const input = activity.replaceAll("\n", "\r\n");
  const result = await run({
    ...config,
    modRequest: { platform: "android", modName: "mainActivity" },
    modResults: { language: "kt", contents: input },
  });
  const output = result.modResults.contents;
  assert.match(output, /super\.onCreate\(null\)\r\n.*\r\n +cetusSystemBars\.start\(reactHost\)/);
  assert.match(output, /super\.onConfigurationChanged\(newConfig\)\r\n +cetusSystemBars\.update\(\)/);
  assert.match(output, /if \(hasFocus\) cetusSystemBars\.update\(\)/);
  assert.match(output, /cetusSystemBars\.close\(\)\r\n +super\.onDestroy\(\)/);
  assert.doesNotMatch(output, /(?<!\r)\n/);
  assert.equal(injectLandscapeFullscreen(output, "kt"), output);
  assert.equal(output.replace(/^ *\/\/ @generated begin cetus-landscape-fullscreen\r\n[\s\S]*?^ *\/\/ @generated end cetus-landscape-fullscreen\r\n/gm, ""), input);
});

test("app config enables the plugin and template changes fail explicitly", () => {
  const { expo } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  assert.equal(expo.plugins.filter(plugin => plugin === "./plugins/withLandscapeFullscreen.js").length, 1);
  assert.throws(() => injectLandscapeFullscreen(activity, "java"), /unsupported/);
  assert.throws(() => injectLandscapeFullscreen(activity.replace("super.onCreate(null)", ""), "kt"), /startup anchors/);
  assert.throws(() => injectLandscapeFullscreen(activity + "// @generated begin cetus-landscape-fullscreen\n", "kt"), /incomplete/);
});
