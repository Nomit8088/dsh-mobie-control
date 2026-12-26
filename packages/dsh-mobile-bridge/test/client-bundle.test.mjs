/**
 * Contract test for the hand-authored browser half (`client/index.js`).
 *
 * The file is not bundled, so nothing else would catch a broken
 * `__ModuleLoader__.load` wrapper, a wrong registration key, or an unguarded
 * page registration. This test executes the real file against a mock shell and
 * a mock `ctx`, then asserts the exact contract
 * `@deepseek-ai/dsh-client-modules` + `dsh-client-ui-plugin-manager` rely on:
 *
 *   - `load({ id, factory })` with id === the package name;
 *   - `factory(require)` materialises `apply` / `inject` (lazy CJS model);
 *   - only the frozen platform table is `require`d;
 *   - the page registers into `plugins.bundle.config` keyed by package name;
 *   - registration happens inside `configForms.whileServed([namespace])`, so a
 *     deployment that never serves the namespace shows no page;
 *   - the namespace the client reads equals the id `cordis.patch.yml` declares.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLIENT = path.join(ROOT, "client", "index.js");
const PATCH = path.join(ROOT, "cordis.patch.yml");
const MANIFEST = path.join(ROOT, "package.json");

/** The frozen shared module table of the Web shell (dsh-web-frontend dist). */
const PLATFORM_MODULES = new Set([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "zod",
  "@tanstack/react-virtual",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-primitives",
  "@deepseek-ai/dsh-client-ui-dockkit",
]);

function fakeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
    useId: () => "id",
  };
}

/** Execute client/index.js the way the shell does and hand back the exports. */
function materialize(react = fakeReact()) {
  const registrations = [];
  let loaded;
  globalThis.window = {
    __ModuleLoader__: {
      load: (registration) => {
        loaded = registration;
        registrations.push(registration);
      },
    },
  };
  const requested = [];
  new Function(readFileSync(CLIENT, "utf8"))();
  assert.ok(loaded, "client/index.js must call window.__ModuleLoader__.load");
  const exported = loaded.factory((specifier) => {
    requested.push(specifier);
    assert.ok(PLATFORM_MODULES.has(specifier), `unexpected require("${specifier}") outside the platform table`);
    if (specifier === "react") return react;
    throw new Error(`mock has no module for ${specifier}`);
  });
  return { loaded, exported, requested, registrations };
}

/** Minimal Cordis client context: effect/inject run immediately, slots record. */
function fakeCtx({ language, snapshot = { status: "loading" } } = {}) {
  const effects = [];
  const slotRegistrations = [];
  const whileServedCalls = [];
  const bound = [];
  let dictionaries;
  const ctx = {
    effect: (run, label) => {
      const disposer = run();
      effects.push({ label, disposer });
      return () => {};
    },
    locale: {
      bind: (ns) => {
        bound.push(ns);
        const t = (key) => dictionaries[language]?.[key] ?? key;
        t.ns = ns;
        return t;
      },
      register: (ns, translations) => {
        dictionaries = translations;
        assert.equal(ns, "mobile-bridge");
        return () => {};
      },
    },
    configForms: {
      get: (ns) => {
        assert.equal(ns, "mobile-bridge");
        return {
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
          mutate: async () => true,
          unset: async () => true,
        };
      },
      whileServed: (namespaces, register) => {
        whileServedCalls.push(namespaces.slice());
        return register();
      },
    },
    slots: {
      inject: (name, register) => {
        assert.equal(name, "plugins.bundle.config");
        return register();
      },
      register: (options, component) => {
        slotRegistrations.push({ options, component });
        return () => {};
      },
    },
  };
  return { ctx, effects, slotRegistrations, whileServedCalls, bound };
}

test("client bundle registers under the package name with the expected id", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const { loaded, exported } = materialize();
  assert.equal(loaded.id, manifest.name, "ModuleLoader id must be the package name");
  assert.equal(typeof exported.apply, "function");
  assert.ok(Array.isArray(exported.inject), "inject must be an array");
  for (const service of ["slots", "locale", "configForms"]) {
    assert.ok(exported.inject.includes(service), `inject must declare ${service}`);
  }
  assert.equal(exported.NS, "mobile-bridge");
  assert.equal(manifest.dsh.client.platform, "web");
  assert.equal(manifest.exports["./client"], "./client/index.js");
});

test("client requires only frozen platform modules", () => {
  const { requested } = materialize();
  assert.deepEqual(requested, ["react"]);
});

test("client registers the config page keyed by bundle package name", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const { exported } = materialize();
  const { ctx, slotRegistrations, whileServedCalls, bound } = fakeCtx();
  exported.apply(ctx);

  assert.deepEqual(whileServedCalls, [["mobile-bridge"]], "page must be guarded by whileServed(namespace)");
  assert.equal(slotRegistrations.length, 1);
  const { options, component } = slotRegistrations[0];
  assert.equal(options.name, "plugins.bundle.config");
  assert.equal(options.key, manifest.name, "key must be the bundle package name the page renders");
  assert.equal(options.locale, "mobile-bridge");
  assert.equal(typeof component, "function");
  assert.ok(bound.includes("mobile-bridge"), "locale must be bound to the same namespace");
});

test("client namespace matches the entry id cordis.patch.yml declares", () => {
  const patch = readFileSync(PATCH, "utf8");
  const idMatch = /^\s*-\s*id:\s*(\S+)\s*\r?\n\s*name:\s*'@dsh-mobile\/bridge'\s*$/m.exec(patch);
  assert.ok(idMatch, "cordis.patch.yml must declare an entry id");
  assert.equal(idMatch[1], "mobile-bridge");
  // dsh-settings keys its namespaces by the Loader entry id, so the client must
  // read exactly that id — a rename on either side silently hides the page.
  const { exported } = materialize();
  assert.equal(exported.NS, idMatch[1]);
});

test("summary view returns a localized one-liner, not a form", () => {
  const { exported } = materialize();
  const { ctx, slotRegistrations } = fakeCtx();
  exported.apply(ctx);
  const { component } = slotRegistrations[0];
  const summary = component({ view: "summary", t: (key) => (key === "lang" ? "zh" : key) });
  assert.equal(summary, "summary");
});

test("a blank draft clears a field instead of failing validation", () => {
  const { exported } = materialize();
  const { diff, parseField, FIELDS } = exported.__test;
  const port = FIELDS.find((f) => f.key === "port");
  // A draft seeded from a section that omits the key stays undefined; treating
  // that as "not a number" is what produced the bogus "invalid fields" refusal.
  for (const blank of [undefined, null, ""]) {
    assert.deepEqual(parseField(port, blank), { ok: true, value: undefined });
  }
  const value = { port: 3780, adminPort: 3781, maxMessages: 50 };
  const draft = { hostName: undefined, port: "", adminPort: undefined, maxMessages: undefined };
  const result = diff(FIELDS, value, draft);
  assert.equal(result.invalid, false);
  assert.deepEqual(result.ops, [
    { op: "unset", path: ["port"] },
    { op: "unset", path: ["adminPort"] },
    { op: "unset", path: ["maxMessages"] },
  ]);
});

test("only changed fields produce mutations", () => {
  const { exported } = materialize();
  const { diff, FIELDS } = exported.__test;
  const value = { port: 3780, adminPort: 3781, maxMessages: 50, ensureDefaultWorkspace: false };
  const result = diff(FIELDS, value, {
    port: 3799,
    adminPort: 3781,
    maxMessages: 50,
    ensureDefaultWorkspace: false,
  });
  assert.equal(result.invalid, false);
  assert.deepEqual(result.ops, [{ op: "set", path: ["port"], value: 3799 }]);

  assert.deepEqual(diff(FIELDS, value, { port: 3780, adminPort: 3781, maxMessages: 50, ensureDefaultWorkspace: false }).ops, []);
});

test("every theme token the page uses actually exists in DSH 0.2.1-rc.2", () => {
  // The page styles with `var(--token, fallback)`. A wrong token name does not
  // fail loudly: the fallback applies, which on a dark theme can mean near-white
  // text on a white field. This list was read off the running shell
  // (`getComputedStyle(document.body)`); re-verify it when DSH updates.
  const VERIFIED = new Set([
    "--dsw-alias-label-primary",
    "--dsw-alias-label-secondary",
    "--dsw-alias-label-tertiary",
    "--dsw-alias-label-primary-inverted",
    "--dsw-alias-bg-layer-2",
    "--dsw-alias-bg-layer-3",
    "--dsw-alias-border-l2",
    "--dsw-alias-button-primary-fill",
    "--dsw-alias-state-error-primary",
  ]);
  const source = readFileSync(CLIENT, "utf8");
  const used = new Set([...source.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  assert.ok(used.size > 0, "the page should style with theme tokens");
  for (const token of used) {
    assert.ok(VERIFIED.has(token), `unknown theme token ${token}; fallbacks can hide text on one of the themes`);
  }
});

test("a non-integer number draft is refused, not coerced", () => {
  const { exported } = materialize();
  const { diff, FIELDS } = exported.__test;
  const result = diff(FIELDS, { port: 3780 }, { port: "abc" });
  assert.equal(result.invalid, true);
  assert.deepEqual(result.ops, []);
});

test("bundle page presents independent dispatch defaults and saves both explicit overrides", async () => {
  const react = fakeReact();
  let state;
  react.useState = initial => [state ??= initial, change => { state = change(state); }];
  const { exported } = materialize(react);
  const snapshot = { status: 'ready', value: {}, revision: 3, writable: true };
  const { ctx, slotRegistrations } = fakeCtx({ language: 'zh', snapshot });
  const form = ctx.configForms.get('mobile-bridge');
  let saved;
  form.mutate = async (ops, revision) => { saved = { ops, revision }; return true; };
  ctx.configForms.get = () => form;
  exported.apply(ctx);
  function controls() {
    const page = slotRegistrations[0].component({ view: 'page' });
    const nodes = [];
    function visit(node) {
      if (!node?.children) return;
      nodes.push(node);
      node.children.flat().forEach(visit);
    }
    visit(page);
    const checkbox = label => nodes.find(n => n.props?.['aria-label'] === label).props;
    return { enabled: checkbox('派发前核对模型与思考强度'), mandatory: checkbox('强制使用新版派发'),
      save: nodes.find(n => n.type === 'button' && n.children.includes('保存')).props };
  }
  assert.equal(controls().enabled.checked, true);
  assert.equal(controls().mandatory.checked, false);
  controls().enabled.onChange({ target: { checked: false } });
  controls().mandatory.onChange({ target: { checked: true } });
  controls().save.onClick();
  await Promise.resolve();
  assert.deepEqual(saved, { ops: [
    { op: 'set', path: ['dispatchConfigEnabled'], value: false },
    { op: 'set', path: ['dispatchConfigMandatory'], value: true },
  ], revision: 3 });
  state = undefined;
  snapshot.value = { dispatchConfigEnabled: false, dispatchConfigMandatory: true };
  snapshot.writable = false;
  assert.equal(controls().enabled.checked, false);
  assert.equal(controls().mandatory.checked, true);
  assert.ok(controls().enabled.disabled && controls().mandatory.disabled && controls().save.disabled);
});

test("settings page renders configuration without legacy local bindings or QR pairing links", () => {
  const { exported } = materialize();
  for (const language of ["en", "zh"]) {
    const { ctx, slotRegistrations } = fakeCtx({ language, snapshot: { status: "ready", value: {} } });
    exported.apply(ctx);
    const page = slotRegistrations[0].component({ view: "detail" });
    const rendered = JSON.stringify(page);
    assert.doesNotMatch(rendered, /\/mobile-bridge\/bindings|\/mobile-bridge\/pair|\bQR\b|扫码|token=/i);
  }
});
