import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
const source = new URL("../src/ui/codex/TailnetCard.tsx", import.meta.url).href;
const stub = "tailnet-ui-test:leaves", jsx = "tailnet-ui-test:jsx", key = "__tailnetUiTest";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source) return { url: specifier === "react/jsx-runtime" ? jsx : stub, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === source) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText };
    if (url === jsx) return { format: "module", shortCircuit: true, source: 'export const jsx=(type,props)=>({type,props:props??{}});export const jsxs=jsx;' };
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      const r=()=>globalThis.${key};
      export const useRef=value=>r().useRef(value),useState=value=>r().useState(value),useEffect=(effect,deps)=>r().useEffect(effect,deps);
      export const useCodexColors=()=>r().colors;
      export const Linking={openURL:url=>{r().urls.push(url);return Promise.resolve();}};
      export const Text="Text",View="View",ActionButton="ActionButton",Card="Card";
      export const text=(font,options)=>({font,...options});
      export {metrics} from ${JSON.stringify(new URL("../src/ui/codex/palette.ts", import.meta.url).href)};
    ` };
    return next(url, context);
  },
});
let TailnetCard, isTailnetLoginUrl;
try { ({ TailnetCard, isTailnetLoginUrl } = await import(source)); } finally { hooks.deregister(); }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const state = (value, generation = 1, extra = {}) => ({ state: value, generation, ...extra });
const loginUrl = "https://login.tailscale.com/a/ephemeral-token";
function nodes(tree, result = []) { if (Array.isArray(tree)) { tree.forEach(child => nodes(child, result)); } else if (tree && typeof tree === "object") { result.push(tree); nodes(tree.props?.children, result); } return result; }
function contents(tree) { if (Array.isArray(tree)) return tree.map(contents).join(""); if (tree && typeof tree === "object") return contents(tree.props?.children); return typeof tree === "string" ? tree : ""; }
function fixture(t, runtime, expanded = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slots = []; let cursor = 0, effects = [], dirty = false, mounted = true, current = runtime;
  const r = { colors: codexColors("dark"), tree: null, urls: [],
    useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i]; },
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = { value }; return [slots[i].value, next => { assert.ok(mounted, "no late state update"); if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useEffect(effect, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((value, n) => !Object.is(value, previous.deps[n]))) { slots[i] = { deps, cleanup: previous?.cleanup }; effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = effect(); }); } },
    render(next = current) { current = next; let passes = 0; do { assert.ok(++passes < 15); cursor = 0; dirty = false; effects = []; globalThis[key] = r; r.tree = TailnetCard({ runtime: current }); effects.forEach(fn => fn()); } while (dirty); },
    async settle() { for (let i = 0; i < 10; i++) { await Promise.resolve(); if (mounted) r.render(); } },
    button(label) { return nodes(r.tree).find(node => node.type === "ActionButton" && node.props.label === label); },
    text() { return contents(r.tree); },
    dispose() { if (!mounted) return; mounted = false; slots.forEach(slot => slot?.cleanup?.()); },
  };
  r.render();
  if (expanded && r.button("网络详情")) { r.button("网络详情").props.onPress(); r.render(); }
  t.after(() => r.dispose()); return r;
}
function fake(patch = {}) { return { status: async () => state("stopped"), start: async () => state("starting"), login: async () => state("needs_login", 1, { authUrl: loginUrl }), stop: async () => state("stopped", 2), logout: async () => state("stopped", 3), ...patch }; }

test("only explicit login opens browser; browser return never asserts readiness", async t => {
  const runtime = fake({ status: async () => state("needs_login", 1, { authUrl: loginUrl }) });
  const r = fixture(t, runtime); await r.settle(); assert.deepEqual(r.urls, []);
  r.button("登录网络").props.onPress(); await r.settle();
  assert.deepEqual(r.urls, [loginUrl]); assert.match(r.text(), /等待网络登录/); assert.doesNotMatch(r.text(), /网络已连接/);
  assert.doesNotMatch(r.text(), /ephemeral-token/);
});

test("login can receive auth URL in a later status poll and opens only once", async t => {
  let snapshot = state("stopped");
  const r = fixture(t, fake({ status: async () => snapshot, login: async () => state("starting") })); await r.settle();
  r.button("登录网络").props.onPress(); await r.settle(); assert.deepEqual(r.urls, []); assert.match(r.text(), /正在准备网络登录/);
  snapshot = state("needs_login", 1, { authUrl: loginUrl }); t.mock.timers.tick(1000); await r.settle();
  assert.deepEqual(r.urls, [loginUrl]); t.mock.timers.tick(1000); await r.settle(); assert.equal(r.urls.length, 1);
  snapshot = state("needs_approval"); t.mock.timers.tick(1000); await r.settle(); assert.match(r.text(), /等待管理员批准设备/);
});

for (const action of ["暂停网络", "退出网络登录"]) test(`${action} invalidates late login/browser intent`, async t => {
  const gate = deferred(); const r = fixture(t, fake({ login: () => gate.promise })); await r.settle();
  r.button("登录网络").props.onPress(); r.render(); r.button(action).props.onPress(); await r.settle();
  gate.resolve(state("needs_login", 1, { authUrl: loginUrl })); await r.settle();
  assert.deepEqual(r.urls, []); assert.match(r.text(), /电脑配对保持不变/); assert.match(r.text(), /手动暂停/);
});

test("pause rejects stale status and unmount rejects pending actions", async t => {
  const status = deferred(), login = deferred(); const r = fixture(t, fake({ status: () => status.promise, login: () => login.promise }));
  r.button("暂停网络").props.onPress(); await r.settle(); status.resolve(state("running", 1)); await r.settle();
  assert.doesNotMatch(r.text(), /网络已连接/);
  r.button("登录网络").props.onPress(); r.dispose(); login.resolve(state("needs_login", 3, { authUrl: loginUrl })); await r.settle(); assert.deepEqual(r.urls, []);
});

test("unsafe login URLs and raw native errors never reach browser or UI", async t => {
  for (const url of ["http://login.tailscale.com/a", "https://login.tailscale.com.evil.test/a", "https://user:pass@login.tailscale.com/a", "javascript:alert(1)", "https://login.tailscale.com:444/a"]) assert.equal(isTailnetLoginUrl(url), false);
  const r = fixture(t, fake({ login: async () => state("needs_login", 1, { authUrl: "https://evil.test/secret" }) })); await r.settle();
  r.button("登录网络").props.onPress(); await r.settle(); assert.deepEqual(r.urls, []); assert.match(r.text(), /安全检查/); assert.doesNotMatch(r.text(), /secret|evil/);
  r.render(fake({ login: async () => { throw Error("secret-url"); } })); await r.settle();
  r.button("登录网络").props.onPress(); await r.settle(); assert.match(r.text(), /网络操作失败/); assert.doesNotMatch(r.text(), /secret/);
});

test("login address wait expires and requires another explicit login action", async t => {
  let now = 0, snapshot = state("starting"); t.mock.method(Date, "now", () => now);
  const r = fixture(t, fake({ status: async () => snapshot, login: async () => snapshot })); await r.settle();
  r.button("登录网络").props.onPress(); await r.settle();
  now = 16_000; snapshot = state("needs_login", 1, { authUrl: loginUrl });
  t.mock.timers.tick(1000); await r.settle();
  assert.deepEqual(r.urls, []); assert.match(r.text(), /登录地址尚未就绪，请重试登录/);
  r.button("登录网络").props.onPress(); await r.settle(); assert.deepEqual(r.urls, [loginUrl]);
});

test("connected network keeps pause and logout inside details", async t => {
  const r = fixture(t, fake({ status: async () => state("running") }), false);
  await r.settle();
  assert.match(r.text(), /网络已连接/);
  assert.ok(!r.button("暂停网络") && !r.button("退出网络登录"));
  r.button("网络详情").props.onPress(); r.render();
  assert.ok(r.button("暂停网络") && r.button("退出网络登录"));
});

test("new runtime ignores old node status and missing runtime hides card", async t => {
  const gate = deferred(); const r = fixture(t, fake({ status: () => gate.promise }));
  r.render(fake({ status: async () => state("needs_approval", 5) })); await r.settle();
  gate.resolve(state("running", 99)); await r.settle(); assert.match(r.text(), /等待管理员批准设备/); assert.doesNotMatch(r.text(), /网络已连接/);
  r.render(null); await r.settle(); assert.equal(r.tree, null);
});
