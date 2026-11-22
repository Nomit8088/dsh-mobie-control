import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const withSplashAppearance = require("../plugins/withSplashAppearance.js");
const { injectSplashAppearance } = withSplashAppearance;
const readMobile = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// In-memory startup fixtures keep the Expo-generated project out of these checks.
const kotlinApplication = `package dev.dshmobile.app
import android.app.Application
class MainApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;
const javaApplication = `package dev.dshmobile.app;
import android.app.Application;
public class MainApplication extends Application {
  @Override
  public void onCreate() {
    super.onCreate();
    loadReactNative(this);
  }
}
`;

for (const [language, fixture] of [["kt", kotlinApplication], ["java", javaApplication]]) {
  for (const newline of ["\n", "\r\n"]) {
    test(`startup hook precedes React and remains idempotent (${language}, ${JSON.stringify(newline)})`, () => {
      const input = fixture.replaceAll("\n", newline);
      const output = injectSplashAppearance(input, language);
      const call = "dev.dshmobile.nativemod.SplashAppearance.restore(this)";
      assert.equal(output.split(call).length - 1, 1);
      assert.ok(output.indexOf("super.onCreate()") < output.indexOf(call));
      assert.ok(output.indexOf(call) < output.indexOf("loadReactNative(this)"));
      assert.equal(injectSplashAppearance(output, language), output);
      assert.equal(output.replace(/    \/\/ @generated begin dsh-splash-appearance\r?\n[\s\S]*?    \/\/ @generated end dsh-splash-appearance\r?\n/, ""), input);
      if (language === "java") assert.ok(output.includes(`${call};`));
      if (newline === "\r\n") assert.ok(!/(?<!\r)\n/.test(output));
    });
  }
}

test("updates an older managed block without touching neighboring plugin code", () => {
  const old = kotlinApplication.replace("    loadReactNative(this)", `    // @generated begin dsh-splash-appearance
    OldSplash.restore(this)
    // @generated end dsh-splash-appearance
    // @generated begin another-plugin
    preserveThis()
    // @generated end another-plugin
    loadReactNative(this)`);
  const result = injectSplashAppearance(old, "kt");
  assert.ok(!result.includes("OldSplash"));
  assert.equal(result.split("SplashAppearance.restore(this)").length - 1, 1);
  assert.ok(result.includes("// @generated begin another-plugin\n    preserveThis()\n    // @generated end another-plugin"));
});

test("rejects unsupported templates and damaged managed blocks", () => {
  assert.throws(() => injectSplashAppearance(kotlinApplication, "swift"), /unsupported/);
  assert.throws(() => injectSplashAppearance("class MainApplication {}", "kt"), /startup anchor/);
  assert.throws(() => injectSplashAppearance(kotlinApplication + "// @generated begin dsh-splash-appearance\n", "kt"), /incomplete/);
  assert.throws(() => injectSplashAppearance(kotlinApplication + "// @generated end dsh-splash-appearance\n", "kt"), /incomplete/);
});

test("Expo mod registration runs the tested transform without filesystem generation", async () => {
  const config = withSplashAppearance({ name: "Cetus", slug: "cetus" });
  assert.deepEqual(Object.keys(config.mods.android), ["mainApplication"]);
  const result = await config.mods.android.mainApplication({
    ...config,
    modRequest: { platform: "android", modName: "mainApplication" },
    modResults: { path: "MainApplication.kt", language: "kt", contents: kotlinApplication },
  });
  assert.equal(result.modResults.contents, injectSplashAppearance(kotlinApplication, "kt"));
  const repeat = await config.mods.android.mainApplication(result);
  assert.equal(repeat.modResults.contents, result.modResults.contents);
});

test("Expo generates a background-only Android splash and clears previous logo variants", async (t) => {
  const { expo } = JSON.parse(readMobile("app.json"));
  const [, splash] = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-splash-screen");
  const drawable = splash.android.drawable.icon;
  assert.equal(expo.android.userInterfaceStyle, "automatic");
  assert.equal(expo.plugins.filter((plugin) => plugin === "./plugins/withSplashAppearance.js").length, 1);
  assert.deepEqual(splash.ios, { image: "./assets/splash-icon.png", imageWidth: 72, resizeMode: "contain" });

  const projectRoot = await mkdtemp(join(tmpdir(), "cetus-splash-test-"));
  t.after(() => rm(projectRoot, { force: true, recursive: true }));
  const res = join(projectRoot, "android/app/src/main/res");
  const logoPaths = ["drawable-mdpi", "drawable-night-xxxhdpi"].map((dir) => join(res, dir, "splashscreen_logo.png"));
  for (const path of logoPaths) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "previous splash logo");
  }
  const source = join(projectRoot, drawable);
  await mkdir(dirname(source), { recursive: true });
  await copyFile(new URL(`../${drawable}`, import.meta.url), source);

  const { default: withSplashScreen } = require("expo-splash-screen/app.plugin.js");
  const { XML } = require("expo/config-plugins");
  const config = withSplashScreen({ name: expo.name, slug: expo.slug, _internal: { projectRoot } }, splash);
  async function runMod(modName) {
    const result = await config.mods.android[modName]({
      ...config,
      modRequest: { platform: "android", modName, projectRoot },
      modResults: { resources: {} },
    });
    return result.modResults;
  }
  await runMod("dangerous");
  const readDrawable = async (name) => XML.parseXMLAsync(await readFile(join(res, `drawable/${name}.xml`), "utf8"));
  const { "layer-list": transparentIcon } = await readDrawable("splashscreen_logo");
  assert.deepEqual(transparentIcon.item, [{ $: { "android:drawable": "@android:color/transparent" } }]);
  const { "layer-list": startingLayer } = await readDrawable("ic_launcher_background");
  assert.deepEqual(startingLayer.item, [{ $: { "android:drawable": "@color/splashscreen_background" } }]);
  const resourcePaths = await readdir(res, { recursive: true });
  assert.deepEqual(resourcePaths.filter((path) => path.includes("splashscreen_logo")), [join("drawable", "splashscreen_logo.xml")]);

  const { resources: { style } } = await runMod("styles");
  const theme = style.find(({ $ }) => $.name === "Theme.App.SplashScreen");
  assert.equal(theme.$.parent, "Theme.SplashScreen");
  const themeItems = Object.fromEntries(theme.item.map(({ $, _ }) => [$.name, _]));
  assert.equal(themeItems.windowSplashScreenAnimatedIcon, "@drawable/splashscreen_logo");
  assert.equal(themeItems.windowSplashScreenBackground, "@color/splashscreen_background");
  assert.equal(themeItems.postSplashScreenTheme, "@style/AppTheme");
  for (const [modName, expected] of [["colors", "#ffffff"], ["colorsNight", "#000000"]]) {
    const { resources: { color } } = await runMod(modName);
    assert.equal(color.find(({ $ }) => $.name === "splashscreen_background")._.toLowerCase(), expected);
  }
});

test("bridge persists before resolving and runs UI mode changes on the main queue", () => {
  const module = readMobile("modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt");
  const bridge = module.slice(module.indexOf('AsyncFunction("syncSplashTheme")'), module.indexOf("    OnCreate {"));
  assert.match(bridge, /SplashAppearance\.sync\(appContext\.applicationContext, mode\)/);
  assert.ok(bridge.indexOf("SplashAppearance.sync") < bridge.indexOf("promise.resolve(null)"));
  assert.match(bridge, /runOnQueue\(Queues\.MAIN\)/);
  assert.match(bridge, /ERR_SPLASH_THEME/);
  assert.match(readMobile("modules/dsh-mobile-native/index.ts"), /syncSplashTheme\(mode: "light" \| "dark" \| "system"\): Promise<void>/);
});

test("native policy retains system tracking, guards API 31, and deduplicates platform updates", () => {
  const native = readMobile("modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/SplashAppearance.kt");
  assert.match(native, /require\(mode == "light" \|\| mode == "dark" \|\| mode == "system"\)/);
  assert.match(native, /if \(persistedMode != mode\)/);
  assert.match(native, /if \(!preferences\.edit\(\)\.putString\(MODE_KEY, mode\)\.commit\(\)\)/);
  const sync = native.slice(native.indexOf("  fun sync("), native.indexOf("  private fun savedMode"));
  assert.ok(sync.indexOf("throw IOException") < sync.indexOf("persistedMode = mode"));
  assert.ok(sync.indexOf(".commit()") < sync.indexOf("    applyMode(context, mode)"));
  assert.match(native, /if \(appliedMode == mode\) return/);
  assert.match(native, /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S/);
  assert.match(native, /manager\.setApplicationNightMode\(/);
  assert.match(native, /"light" -> UiModeManager\.MODE_NIGHT_NO/);
  assert.match(native, /"dark" -> UiModeManager\.MODE_NIGHT_YES/);
  assert.match(native, /else -> UiModeManager\.MODE_NIGHT_AUTO/);
  assert.match(native, /else -> AppCompatDelegate\.MODE_NIGHT_FOLLOW_SYSTEM/);
  assert.ok(native.lastIndexOf("appliedMode = mode") > native.indexOf("manager.setApplicationNightMode("));
  assert.doesNotMatch(native, /\.recreate\(|\.setNightMode\(|Resources\.getSystem\(/);
});
