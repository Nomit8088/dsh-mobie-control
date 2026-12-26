import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { resumedEdit } from "../src/store/platform-session-recovery.ts";
import { metrics } from "../src/ui/codex/palette.ts";

const source = readFileSync(new URL("../src/screens/PlatformCachedChatScreen.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} });
const noop = () => {};
const stub = new Proxy({}, { get: (_, name) => name });

function mount(draft) {
  const reader = { offset: 0, draft };
  const queued = [];
  const platformOutbox = { getItems: () => [], enqueue: (...args) => { queued.push(args); return { ok: true }; } };
  const props = { reader, scope: { hostId: "H" }, registrationEpoch: 7, sessionId: "S", status: "phoneOffline",
    computer: "Computer", title: "Session", history: null, draftText: "", setDraftText: text => { props.draftText = text; } };
  const values = [];
  let cursor, composer;
  const jsx = (type, props) => { if (type === "CodexComposer") composer = props; return { type, props }; };
  const modules = {
    react: { useEffect: noop, useRef: current => ({ current }), useMemo: f => f(), useSyncExternalStore: (_, read) => read(),
      useState(initial) {
        const i = cursor++;
        if (!(i in values)) values[i] = typeof initial === "function" ? initial() : initial;
        return [values[i], value => { values[i] = value; }];
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "../store/AppStoreProvider.tsx": { useAppStore: select => select({ deps: { platformOutbox }, showToast: noop }) },
    "../store/platform-outbox.ts": { OFFLINE_OUTBOX_LIMITS: { maxTextChars: 4000 } },
    "../theme/ThemeProvider.tsx": { useTheme: () => ({}) },
    "../ui/brand/session-avatar-status.ts": { sessionAvatarRing: noop },
    "../ui/codex/Primitives.tsx": { text: noop },
    "../ui/codex/tokens.ts": { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    "../ui/hooks/useScreenInsets.ts": { useScreenInsets: () => ({ bottom: 14 }), screenEdges: noop },
  };
  const exports = {};
  compileFunction(compiled.outputText, ["require", "exports"])(id => modules[id] ?? stub, exports);
  const render = () => { cursor = 0; exports.PlatformCachedChatScreen(props); return composer; };
  return { props, render, queued, reader };
}

test("an offline plain edit resumes automatically as draft text, or can be explicitly queued once", () => {
  const { render, queued, reader, props } = mount({ text: "saved", saved: "saved", limit: 4000, rich: false });
  assert.equal(render().value, "saved");
  render().onChange("saved, with edits");
  props.status = "syncing";
  assert.equal(render().value, "saved, with edits");
  assert.deepEqual(resumedEdit(reader, "saved"), { text: "saved, with edits", conflict: false });
  assert.deepEqual(queued, []);
  assert.equal(render().sendLabel, "加入离线待发");
  render().onSend();
  assert.deepEqual(queued, [[props.scope, "S", "saved, with edits", 7]]);
  assert.equal(render().canSend, false);
  assert.deepEqual(resumedEdit(reader, "saved"), { text: "", conflict: false });
});

test("quotes, skills and attachments cannot be silently dropped into a text-only outbox", () => {
  const { render, queued, reader } = mount({ text: "", saved: "", limit: 200, rich: true });
  assert.equal(render().maxLength, 200);
  assert.equal(render().disabled, false);
  render().onChange("正文");
  assert.equal(render().canSend, false);
  render().onSend();
  assert.deepEqual(queued, []);
  assert.deepEqual(resumedEdit(reader, ""), { text: "正文", conflict: false });
});

test("a cold offline edit still waits for explicit outbox confirmation on reconnect", () => {
  const { props, queued, render } = mount();
  render().onChange("offline");
  props.status = "draft";
  assert.equal(render().value, "offline");
  assert.equal(queued.length, 0);
  render().onSend();
  assert.equal(render().value, "");
  assert.deepEqual(queued, [[props.scope, "S", "offline", 7]]);
});
