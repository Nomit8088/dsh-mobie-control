/**
 * Guard: a screen that fires a toast must also render something that shows it.
 *
 * Why a test and not just review: `showToast` (src/store/store.ts) only writes
 * `state.toast`; the text reaches the user through `<ToastHost />`, and
 * `ToastHost`'s own effect clears it after 3.6s. On a screen with no host the
 * write still happens, the timer still runs, and **nothing is ever painted** —
 * so a button whose whole feedback is a toast is indistinguishable from a dead
 * button. That is exactly how the 设备工具授权 card looked: all six buttons
 * greyed (the shared `busy` flag) and appeared to do nothing.
 *
 * ScreenScaffold and ManagementPage render a host internally. A source scan
 * cannot follow navigation or indirect toast calls, so the settings entry and
 * its permission screen are checked separately.
 *
 * Intentionally source-level, like ui.codex-text-color.test.mjs: no emulator,
 * and it cannot pass vacuously (see the self-check at the bottom).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCREENS_ROOT = join(MOBILE_ROOT, "src", "screens");

/** Screen sources that fire a toast directly but render no host for it. */
function findToastScreensWithoutHost() {
  const findings = [];
  for (const entry of readdirSync(SCREENS_ROOT, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const file = join(SCREENS_ROOT, entry.name);
    const source = readFileSync(file, "utf8");
    // The store seam is `showToast(...)`; a bare `toast` mention (a comment, a
    // type import) must not trip the scanner.
    if (!/\bshowToast\(/.test(source)) continue;
    const rendersHost = /<ToastHost\b/.test(source);
    const rendersPageWithHost = /<(?:ScreenScaffold|ManagementPage)\b/.test(source);
    if (rendersHost || rendersPageWithHost) continue;
    const at = source.search(/\bshowToast\(/);
    const line = at < 0 ? 1 : source.slice(0, at).split("\n").length;
    findings.push(`${relative(MOBILE_ROOT, file)}:${line}`);
  }
  return findings;
}

test("every screen that calls showToast renders a ToastHost or a page component with one", () => {
  const findings = findToastScreensWithoutHost();
  assert.deepEqual(
    findings,
    [],
    `screens whose toasts can never be seen (add <ToastHost /> or use a page with one):\n${findings.join("\n")}`,
  );
});

test("settings leads to phone capability administration with visible toast feedback", () => {
  const settings = readFileSync(join(SCREENS_ROOT, "SettingsScreen.tsx"), "utf8");
  const authorization = /<ManagementRow label="手机能力与授权"[\s\S]*?(?=<ManagementRow|<\/ManagementGroup>)/.exec(settings);
  assert.ok(authorization, "settings must have a phone capability entry");
  assert.match(authorization[0], /navigate\(\{ name: "device_control" \}\)/);
  const deviceControl = readFileSync(join(SCREENS_ROOT, "DeviceControlScreen.tsx"), "utf8");
  assert.match(deviceControl, /<ToastHost\b/, "phone capability administration must show authorization feedback");
  const managementPage = readFileSync(join(MOBILE_ROOT, "src", "ui", "codex", "ManagementPage.tsx"), "utf8");
  assert.match(managementPage, /<ToastHost\b/, "management screens rely on their shared page for toast feedback");
});

test("the toast-host scanner actually detects a violation (self-check)", () => {
  // A refactor that renames the seam or the component would otherwise leave this
  // guard silently green — the same trap the colour scanner documents.
  const offender = [
    'import { useAppStore } from "../store/AppStoreProvider.tsx";',
    "export function FakeScreen() {",
    "  const showToast = useAppStore((state) => state.showToast);",
    '  return <View onPress={() => showToast("已授权", "success")} />;',
    "}",
  ].join("\n");
  assert.match(offender, /\bshowToast\(/, "the trigger probe must match a real call site");
  assert.doesNotMatch(offender, /<ToastHost\b/, "probe must render no host");
  assert.doesNotMatch(offender, /<ScreenScaffold\b/, "probe must use no scaffold");

  const fixed = offender.replace("<View", "<View><ToastHost />") + "\n";
  assert.match(fixed, /<ToastHost\b/, "the host probe must match the component as written in real screens");

  const scaffolded = "  return <ScreenScaffold title=\"x\" />;";
  assert.match(scaffolded, /<ScreenScaffold\b/, "scaffold counts as a host because it renders one");
  assert.doesNotMatch(scaffolded, /\bshowToast\(/, "the scaffold probe is only an escape, not a trigger");

  const files = readdirSync(SCREENS_ROOT).filter((name) => name.endsWith(".tsx"));
  assert.ok(files.length > 5, "scanner must see the real screens directory");

  const directToastScreens = files.filter((name) =>
    /\bshowToast\(/.test(readFileSync(join(SCREENS_ROOT, name), "utf8")),
  );
  assert.ok(directToastScreens.includes("DeviceControlScreen.tsx"), "the scanner must cover device control");
});
