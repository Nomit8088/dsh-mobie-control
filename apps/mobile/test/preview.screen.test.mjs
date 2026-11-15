/** Exercise the real preview screen with native stubs and asynchronous hook state. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { parseViewerMessage, viewerNeedsResourceDiscovery } from "../src/preview/viewer/model.ts";

const screenUrl = new URL("../src/screens/FilePreviewScreen.tsx", import.meta.url).href;
const stubUrl = "preview-screen:test";
globalThis.__previewNonce = 0;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === screenUrl && ["react", "react-native", "react-native-webview", "expo-crypto", "expo-file-system", "../theme/ThemeProvider.tsx", "../store/AppStoreProvider.tsx", "../ui/codex/Primitives.tsx", "../ui/codex/icons.tsx", "../ui/codex/tokens.ts", "../preview/viewer/document.ts"].includes(specifier)) return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View="View",Text="Text",ScrollView="ScrollView",Pressable="Pressable",WebView="WebView",ActionButton="ActionButton";
      export const ChevronLeftIcon=()=>null, RefreshIcon=()=>null, FileIcon=()=>null;
      export const useState=value=>globalThis.__previewHooks.state(value);
      export const useRef=value=>globalThis.__previewHooks.ref(value);
      export const useMemo=(fn,deps)=>globalThis.__previewHooks.memo(fn,deps);
      export const useCallback=(fn,deps)=>globalThis.__previewHooks.memo(()=>fn,deps);
      export const useEffect=(effect,deps)=>globalThis.__previewHooks.effect(effect,deps);
      export const useAppStore=selector=>selector(globalThis.__previewState);
      export const useTheme=()=>({tokens:{scheme:"dark"}});
      export const useCodexColors=()=>globalThis.__previewColors;
      export const text=(size,options)=>({fontSize:size,...options});
      export const randomUUID=()=>"preview-nonce-00000000-"+(++globalThis.__previewNonce);
      export const Alert={alert:(...args)=>globalThis.__previewAlerts.push(args)};
      export const Paths={cache:"cache"};export class Directory {constructor(){}};export class File {exists=true;static async canPreview(){return true}static async preview(){}};
      export const buildViewerDocument=input=>JSON.stringify(input);
      export const viewerNeedsResourceDiscovery=input=>globalThis.__previewDiscovery(input);
      export const parseViewerResourceMessage=(raw,nonce)=>globalThis.__previewParse(raw,nonce);
      export {metrics} from ${JSON.stringify(new URL("../src/ui/codex/palette.ts", import.meta.url).href)};
    ` };
    if (url === screenUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true } }).outputText };
    return next(url, context);
  },
});
const { FilePreviewScreen } = await import(screenUrl);
hooks.deregister();
globalThis.__previewColors = codexColors("dark");
globalThis.__previewDiscovery = viewerNeedsResourceDiscovery;
globalThis.__previewParse = parseViewerMessage;
function nodes(tree) { if (!tree || typeof tree !== "object") return []; if (Array.isArray(tree)) return tree.flatMap(nodes); return [tree, ...nodes(tree.props?.children)]; }
const button = (tree, name) => nodes(tree).find(n => (n.type === "ActionButton" && n.props.label === name) || (n.type === "Pressable" && n.props.accessibilityLabel === name));
const web = tree => nodes(tree).find(n => n.type === "WebView");
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };

function harness({ name = "page.html", content = "<h1>Hello</h1>", inWorkspace = true, caps = ["file"], stat } = {}) {
  const values = []; const effects = []; let cursor = 0; let tree; let fetches = 0;
  const same = (a, b) => a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const runtime = {
    state(initial) { const i = cursor++; if (!(i in values)) values[i] = typeof initial === "function" ? initial() : initial; return [values[i], value => values[i] = typeof value === "function" ? value(values[i]) : value]; },
    ref(initial) { const i = cursor++; return values[i] ??= { current: initial }; },
    memo(fn, deps) { const i = cursor++; if (!values[i] || !same(values[i].deps, deps)) values[i] = { deps, value: fn() }; return values[i].value; },
    effect(fn, deps) { const i = cursor++; if (!values[i] || !same(values[i].deps, deps)) { values[i]?.cleanup?.(); const record = { deps }; values[i] = record; effects.push(() => record.cleanup = fn()); } },
  };
  const client = { currentHost: { hostId: "host", bindingId: "binding" }, phase: { kind: "ready", hostBootId: "boot", generation: 1 }, capabilities: caps,
    fileStat: stat ?? (async () => ({ name, path: "/root/" + name, kind: "text", bytes: content.length, version: "v1", previewable: true, inWorkspace })), fileRead: async () => {}, fileReadAbort: async () => {},
  };
  const state = { currentHostId: "host", phase: client.phase, back() {}, deps: { client, deliverablePreview: { cacheKey: async () => "key", cache: {
    fetch: async () => { fetches++; return { ext: name.split(".").pop(), bytes: content.length, verified: true }; }, readText: async () => content, readBytes: async () => new TextEncoder().encode(content),
  } } } };
  globalThis.__previewAlerts = [];
  return {
    client, state, get fetches() { return fetches; },
    render() { cursor = 0; globalThis.__previewHooks = runtime; globalThis.__previewState = state; tree = FilePreviewScreen({ sessionId: "s", seq: 1, index: 0 }); effects.splice(0).forEach(fn => fn()); return tree; },
    async settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); this.render(); } return tree; },
    dispose() { values.forEach(v => v?.cleanup?.()); },
  };
}

test("only non-rendering resource discovery enables native messages; nonce and remount protect interaction", async () => {
  const h = harness(); h.render(); let tree = await h.settle();
  assert.equal(web(tree).props.onMessage, undefined);
  assert.equal(web(tree).props.allowFileAccess, false);
  button(tree, "交互预览").props.onPress(); tree = h.render();
  const discovery = web(tree); assert.equal(typeof discovery.props.onMessage, "function");
  const input = JSON.parse(discovery.props.source.html);
  discovery.props.onMessage({ nativeEvent: { data: JSON.stringify({ type: "resource-list", nonce: "wrong", paths: [] }) } });
  assert.equal(web(h.render()).key, discovery.key);
  discovery.props.onMessage({ nativeEvent: { data: JSON.stringify({ type: "resource-list", nonce: input.nonce, paths: [] }) } });
  tree = await h.settle(); assert.equal(web(tree).props.onMessage, undefined); assert.notEqual(web(tree).key, discovery.key);
  assert.deepEqual(JSON.parse(web(tree).props.source.html).resources, {});
  h.dispose();
});

test("outside-workspace confirmation occurs before any cached or raw bytes are used", async () => {
  const h = harness({ inWorkspace: false }); h.render(); await h.settle();
  assert.equal(h.fetches, 0); assert.equal(globalThis.__previewAlerts.length, 1);
  assert.match(globalThis.__previewAlerts[0][1], /\/root\/page.html/);
  globalThis.__previewAlerts[0][2][1].onPress(); await h.settle(); assert.equal(h.fetches, 1); h.dispose();
});

test("CSV source uses cached original text and missing Office capability keeps external open", async () => {
  const h = harness({ name: "a.csv", content: "001,=literal" }); h.render(); let tree = await h.settle();
  // Complete discovery is not needed for CSV.
  button(tree, "源码").props.onPress(); tree = h.render();
  assert.ok(nodes(tree).some(n => n.type === "Text" && n.props.children === "001,=literal")); h.dispose();
  const office = harness({ name: "a.docx" }); office.render(); tree = await office.settle();
  assert.ok(button(tree, "系统应用打开")); assert.equal(web(tree), undefined); office.dispose();
});

test("switching computers never reinterprets an existing route's file coordinates", async () => {
  const h = harness(); h.render(); await h.settle();
  let attempted = 0; h.client.fileStat = async () => { attempted++; throw new Error("wrong host"); };
  h.client.currentHost = { hostId: "other", bindingId: "other-binding" };
  h.client.phase = { kind: "ready", generation: 2, hostBootId: "other-boot" };
  h.state.currentHostId = "other"; h.state.phase = h.client.phase;
  h.render(); const tree = await h.settle();
  assert.equal(attempted, 0); assert.equal(web(tree), undefined);
  assert.ok(nodes(tree).some(n => n.type === "Text" && String(n.props.children).includes("另一台电脑")));
  h.dispose();
});

test("changing HTML mode discards a late dependency response", async () => {
  const pending = deferred(); const h = harness({ caps: ["file", "file/resource"] });
  h.client.fileResourceStat = () => pending.promise;
  h.client.fileResourceRead = async () => { throw new Error("must not read stale dependency"); };
  h.client.fileResourceAbort = async () => {};
  h.render(); let tree = await h.settle(); button(tree, "交互预览").props.onPress(); tree = h.render();
  const input = JSON.parse(web(tree).props.source.html);
  web(tree).props.onMessage({ nativeEvent: { data: JSON.stringify({ type: "resource-list", nonce: input.nonce, paths: ["app.js"] }) } });
  button(h.render(), "静态预览").props.onPress(); h.render();
  pending.resolve({ bytes: 2, version: "resource", sourceVersion: "v1" });
  tree = await h.settle();
  const staticInput = JSON.parse(web(tree).props.source.html);
  assert.equal(staticInput.interactive, false); assert.equal(staticInput.resources, undefined);
  assert.equal(web(tree).props.onMessage, undefined); h.dispose();
});

test("Office conversion failure retains the downloaded original and system-open action", async () => {
  const h = harness({ name: "a.docx", caps: ["file", "file/preview"] });
  h.client.filePreviewStat = async () => { throw new Error("conversion failed"); };
  h.client.filePreviewRead = async () => {};
  h.render(); const tree = await h.settle();
  assert.ok(button(tree, "系统应用打开")); assert.equal(web(tree), undefined);
  assert.ok(nodes(tree).some(n => n.type === "Text" && String(n.props.children).includes("conversion failed"))); h.dispose();
});

test("unmounted or replaced connection cannot publish a late stat or download", async () => {
  const pending = deferred(); const h = harness({ stat: () => pending.promise }); h.render(); h.dispose();
  pending.resolve({ name: "a.html", path: "/root/a.html", kind: "text", bytes: 10, version: "v", inWorkspace: true });
  await Promise.resolve(); await Promise.resolve(); assert.equal(h.fetches, 0);
});
