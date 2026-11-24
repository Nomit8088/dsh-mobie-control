/** Real DiagnosticsCard render/hooks; only React hooks and native display leaves are stubbed. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
const cardUrl = new URL("../src/ui/codex/DiagnosticsCard.tsx", import.meta.url).href;
const stub = "diagnostics-ui-test:leaves", jsx = "diagnostics-ui-test:jsx", key = "__diagnosticsUiTest";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "../../version.ts") return next(specifier, context);
    if (context.parentURL === cardUrl) return { url: specifier === "react/jsx-runtime" ? jsx : stub, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === cardUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText };
    if (url === jsx) return { format: "module", shortCircuit: true, source: 'export const jsx=(type,props)=>({type,props:props??{}});export const jsxs=jsx;export const Fragment="Fragment";' };
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      import {metrics} from ${JSON.stringify(new URL("../src/ui/codex/palette.ts", import.meta.url).href)};
      export {metrics};
      const runtime=()=>globalThis.${key};
      export const useRef=value=>runtime().useRef(value),useState=value=>runtime().useState(value),useEffect=(effect,deps)=>runtime().useEffect(effect,deps);
      export const useCodexColors=()=>runtime().colors;
      export const useCodexFonts=()=>metrics.font;
      export const useCodexFontScale=()=>1;
      export const Text="Text",View="View",ActionButton="ActionButton",Card="Card";
      export const text=(font,options)=>({font,...options});
    ` };
    return next(url, context);
  },
});
let DiagnosticsCard;
try { ({ DiagnosticsCard } = await import(cardUrl)); } finally { hooks.deregister(); }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const preview = { json: '{"schemaVersion":2}', summary: { bytes: 2048, eventCount: 7, droppedEvents: 2, availableSources: 3, totalSources: 4, degradedSources: 1 } };
function nodes(tree, result = []) {
  if (Array.isArray(tree)) { tree.forEach(child => nodes(child, result)); return result; }
  if (tree && typeof tree === "object") { result.push(tree); nodes(tree.props?.children, result); }
  return result;
}
function contents(tree) {
  if (Array.isArray(tree)) return tree.map(contents).join("");
  if (tree && typeof tree === "object") return contents(tree.props?.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}
function fixture(t, runtime) {
  const slots = []; let cursor = 0, effects = [], dirty = false, mounted = true, current = runtime;
  const r = {
    colors: codexColors("dark"), tree: null,
    useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i]; },
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { value };
      return [slots[i].value, next => { assert.ok(mounted, "late promise must not update an unmounted card"); if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }];
    },
    useEffect(effect, deps) {
      const i = cursor++, previous = slots[i];
      if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
        slots[i] = { deps, cleanup: previous?.cleanup };
        effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect(); });
      }
    },
    render(next = current) {
      assert.ok(mounted); current = next;
      let passes = 0;
      do {
        assert.ok(++passes < 15, "effects settle"); cursor = 0; dirty = false; effects = []; globalThis[key] = r;
        r.tree = DiagnosticsCard({ runtime: current }); effects.forEach(commit => commit());
      } while (dirty);
    },
    async settle() { for (let i = 0; i < 10; i++) { await Promise.resolve(); if (mounted) r.render(); } },
    button(label) { return nodes(r.tree).find(node => node.type === "ActionButton" && node.props.label === label); },
    text() { return contents(r.tree); },
    dispose() { if (!mounted) return; mounted = false; slots.forEach(slot => slot?.cleanup?.()); },
  };
  r.render(); t.after(() => r.dispose()); return r;
}
function fake(patch = {}) {
  const exports = [], collections = [];
  return { exports, collections, async availability() { return { supported: true, reason: "ready" }; }, async collect() { collections.push(true); return preview; }, async export(value) { exports.push(value); return { status: "saved" }; }, ...patch };
}

test("preview shows the bounded summary and saving requires a separate explicit click", async t => {
  const collected = deferred(), saved = deferred();
  const runtime = fake({ collect() { return collected.promise; }, export(value) { runtime.exports.push(value); return saved.promise; } });
  const r = fixture(t, runtime); await r.settle();
  assert.equal(r.button("选择位置并保存 JSON"), undefined); assert.equal(runtime.exports.length, 0);
  r.button("生成诊断预览").props.onPress(); r.render();
  assert.equal(r.button("处理中…").props.disabled, true);
  collected.resolve(preview); await r.settle();
  assert.match(r.text(), /2 KB.*7 条事件.*3\/4/); assert.match(r.text(), /省略 2 条/); assert.match(r.text(), /部分来源不可用或超时/);
  assert.equal(runtime.exports.length, 0);
  r.button("选择位置并保存 JSON").props.onPress(); r.render();
  assert.deepEqual(runtime.exports, [preview]);
  assert.equal(r.button("选择位置并保存 JSON").props.disabled, true);
  saved.resolve({ status: "saved" }); await r.settle();
  assert.match(r.text(), /已保存到你选择的位置/);
});

test("connection preview labels measured path, timings and system network as a collection snapshot", async t => {
  const measured = { ...preview, summary: { ...preview.summary,
    connection: { transport: "tailnet", connectDurationMs: 0, roundTripMs: 35 },
    network: { networkAvailable: true, networkBlocked: false } } };
  const r = fixture(t, fake({ async collect() { return measured; } })); await r.settle();
  r.button("生成诊断预览").props.onPress(); await r.settle();
  assert.match(r.text(), /采集时连接路径：Tailscale/);
  assert.match(r.text(), /连接耗时：0 ms/);
  assert.match(r.text(), /心跳往返：35 ms/);
  assert.doesNotMatch(r.text(), /回退原因|网关中继/);
  assert.match(r.text(), /系统网络可用：是/);
  assert.match(r.text(), /系统阻断本应用网络：否/);
  assert.match(r.text(), /生成预览时的快照/);
});

test("missing native network facts remain unknown instead of claiming no blocking", async t => {
  const r = fixture(t, fake()); await r.settle();
  r.button("生成诊断预览").props.onPress(); await r.settle();
  assert.match(r.text(), /采集时连接路径：未知/);
  assert.match(r.text(), /心跳往返：尚无测量/);
  assert.match(r.text(), /系统阻断本应用网络：未知/);
});

test("cancelling save is visible and never becomes a success message", async t => {
  const runtime = fake({ async export(value) { runtime.exports.push(value); return { status: "cancelled" }; } });
  const r = fixture(t, runtime); await r.settle();
  r.button("生成诊断预览").props.onPress(); await r.settle();
  r.button("选择位置并保存 JSON").props.onPress(); await r.settle();
  assert.match(r.text(), /已取消保存/); assert.doesNotMatch(r.text(), /已保存到/);
  assert.equal(r.button("选择位置并保存 JSON").props.disabled, false);
});

test("old APK allows a local summary but explicitly disables native export", async t => {
  const runtime = fake({ async availability() { return { supported: false, reason: "unavailable" }; } });
  const r = fixture(t, runtime); await r.settle();
  assert.match(r.text(), /诊断导出能力不可用/);
  r.button("生成诊断预览").props.onPress(); await r.settle();
  const save = r.button("选择位置并保存 JSON");
  assert.equal(save.props.disabled, true);
  save.props.onPress(); await r.settle();
  assert.equal(runtime.exports.length, 0); assert.match(r.text(), /3\/4/);
});

test("replacing the runtime discards stale collection results and the previous preview", async t => {
  const collected = deferred(); const first = fake({ collect: () => collected.promise });
  const second = fake(); const r = fixture(t, first); await r.settle();
  r.button("生成诊断预览").props.onPress(); r.render();
  r.render(second); await r.settle();
  collected.resolve({ ...preview, summary: { ...preview.summary, eventCount: 999 } }); await r.settle();
  assert.doesNotMatch(r.text(), /999 条/); assert.equal(r.button("选择位置并保存 JSON"), undefined);
  r.button("生成诊断预览").props.onPress(); await r.settle();
  r.button("选择位置并保存 JSON").props.onPress(); await r.settle();
  assert.equal(first.exports.length, 0); assert.deepEqual(second.exports, [preview]);
});

for (const phase of ["availability", "collect", "export"]) test(`unmounted card ignores a late ${phase} callback`, async t => {
  const gate = deferred(); const runtime = fake({ [phase]: () => gate.promise });
  const r = fixture(t, runtime);
  if (phase !== "availability") { await r.settle(); r.button("生成诊断预览").props.onPress(); if (phase === "export") { await r.settle(); r.button("选择位置并保存 JSON").props.onPress(); } }
  r.dispose();
  gate.resolve(phase === "availability" ? { supported: true } : phase === "collect" ? preview : { status: "saved" });
  await r.settle();
});

test("missing runtime and failures show bounded messages without raw error text", async t => {
  const absent = fixture(t, undefined); assert.match(absent.text(), /未提供诊断运行时/);
  const r = fixture(t, fake({ async collect() { throw Error("PRIVATE-token-url"); } })); await r.settle();
  r.button("生成诊断预览").props.onPress(); await r.settle();
  assert.match(r.text(), /诊断预览失败/); assert.doesNotMatch(r.text(), /PRIVATE/);
});
