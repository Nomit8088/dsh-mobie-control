import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { pendingBotOperation } from "../src/personal/bot/bot.ts";

// Render the actual component against either a test double or the real Bot view model.
const source = readFileSync(new URL("../src/personal/bot/PersonalBotView.tsx", import.meta.url), "utf8");
const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
} }).outputText, ["exports", "require"]);

export function renderBot(bot) {
  const hooks = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const mocks = { jsx, jsxs: jsx, useEffect(fn, deps) { if (deps) fn(); }, useCodexColors: () => ({}), useCodexFonts: () => ({}), text: () => ({}),
    ActionButton: "button", ListRow: "row", TextInput: "input", ChatBubbleRow: "bubble", AlertSettings: "alerts", RemovalView: "remove",
    useSyncExternalStore: (_, get) => get(), useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], value => { hooks[i] = typeof value === "function" ? value(hooks[i]) : value; }]; },
    useRef(initial) { return hooks[cursor++] ??= { current: initial }; }, pendingBotOperation };
  const exports = {};
  load(exports, () => mocks);
  function render() {
    cursor = 0;
    return exports.PersonalBotView({ bot, onBack() {}, onRemoved() {} });
  }
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children)] : [];
  }
  const field = label => nodes(render()).find(n => (n.props.label ?? n.props.accessibilityLabel) === label)?.props;
  return { render, field };
}
