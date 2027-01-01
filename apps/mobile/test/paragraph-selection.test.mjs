import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { selectedFragment, selectionDocument, selectionText } from '../src/ui/codex/paragraph-selection.ts';

test('selection uses visible Markdown labels, table cells and literal code; plain messages stay plain', () => {
  const value = '# **标题**\n\n> [资料](https://example.com) 与 `x`\n\n- **一**\n- 二\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\n**code**\n```';
  assert.equal(selectionText(value), '标题\n\n资料 与 x\n\n一\n二\n\nA\tB\n1\t2\n\n**code**');
  assert.equal(selectionText(value, true), value);
  assert.equal(selectionText('a\r\nb\rc\0', true), 'a\nb\nc�');
});

test('selection document treats hostile HTML as literal text and only reports positions', () => {
  const html = selectionDocument('</div><script>steal()</script><img src="https://example.com">&lt;', 'n', 16, '#222');
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('&lt;/div&gt;&lt;script&gt;steal()&lt;/script&gt;'));
  assert.ok(html.includes('&amp;lt;'));
  assert.ok(!html.includes('<img'));
  assert.equal(html.match(/<script/g)?.length, 1);
});

test('both directions are sliced from the fixed native snapshot with valid UTF-16 boundaries', () => {
  const snapshot = '甲🐋 abc\n乙';
  assert.equal(selectedFragment(snapshot, '1,4'), '🐋 ');
  assert.equal(selectedFragment(snapshot, '4,1'), '🐋 ');
  assert.equal(selectedFragment(snapshot, '4,9'), 'abc\n乙');
  for (const data of ['', '2,3', '1,2', '5,5', '0,-1', '0,10', 'abc', 'x,2', '[0,2]', '1,3,5', '0,1.2']) {
    assert.equal(selectedFragment(snapshot, data), '', data);
  }
});

test('pinch cancels the menu; streaming updates cannot replace a long-pressed snapshot', async () => {
  const url = new URL('../src/ui/codex/ParagraphActions.tsx', import.meta.url).href;
  const stubs = {
    react: `let i = 0; const slots = [];
      export function reset() { i = 0; }
      export const useMemo = fn => fn(), useLayoutEffect = fn => fn(), useRef = x => slots[i++] ??= {current:x};
      export function useState(x) { const index = i++; if (!(index in slots)) slots[index] = x; return [slots[index], v => slots[index] = v]; }`,
    'react/jsx-runtime': 'export const Fragment = Symbol(), jsx = (type, props) => ({type, props}), jsxs = jsx;',
    'react-native': `export const View='View', Modal='Modal', Pressable='Pressable', Text='Text', StyleSheet={}, useWindowDimensions=()=>({width:320,height:480});`,
    'react-native-webview': `export const WebView='WebView';`,
    'expo-crypto': `export const randomUUID=()=>crypto.randomUUID();`,
    '../hooks/useScreenInsets.ts': 'export const useScreenInsets=()=>({left:0, right:0, top:24, bottom:12});',
    './icons.tsx': `export const CopyIcon='CopyIcon', CloseIcon='CloseIcon', QuoteIcon='QuoteIcon', FileIcon='FileIcon';`,
    './Sheet.tsx': `export const CodexSheet='CodexSheet', SheetRow='SheetRow';`,
    './Primitives.tsx': 'export const text=()=>({});',
    './tokens.ts': `export const useCodexColors=()=>({text:'#222'}), useCodexFonts=()=>({body:16});`,
  };
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === url && Object.hasOwn(stubs, name)) return {url:'para:'+name,shortCircuit:true};
      return next(name,context);
    },
    load(name, context, next) {
      if (name.startsWith('para:')) return {format:'module',source:stubs[name.slice(5)],shortCircuit:true};
      if (name !== url) return next(name,context);
      return {format:'module', shortCircuit:true, source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{
        compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},
      }).outputText};
    },
  });
  try {
    const { ParagraphActions } = await import(url);
    const { reset } = await import('para:react');
    const copied = [], quoted = [];
    function render(text = '**标题**正文') {
      reset();
      return ParagraphActions({text,children:'body',onCopy:v=>copied.push(v),onQuote:v=>quoted.push(v)}).props.children;
    }
    const all = n => [n, ...[n?.props?.children].flat(4).filter(Boolean).flatMap(all)];
    function menu() {
      const child = render('**标题**正文新内容')[1];
      return all(child.type(child.props));
    }
    const press = label => menu().find(n => n?.props?.accessibilityLabel === label).props.onPress();
    const event = n => ({nativeEvent:{pageX:35,pageY:16,touches:Array(n)}});
    const [button] = render();
    button.props.onTouchStart(event(2));
    button.props.onLongPress(event(1));
    assert.equal(render()[1], undefined);
    button.props.onTouchStart(event(1));
    button.props.onLongPress(event(1));
    press('复制整段');
    assert.deepEqual(copied, ['**标题**正文']);
    button.props.onLongPress(event(1));
    press('选择文字');
    assert.ok(menu().find(n=>n?.props?.accessibilityLabel==='引用所选文字').props.disabled);
    menu().find(n=>n.type==='WebView').props.onMessage({nativeEvent:{data:'2,4'}});
    press('引用所选文字');
    assert.deepEqual(quoted, ['正文']);
    assert.equal(render()[1], undefined);
  } finally { hooks.deregister(); }
});
