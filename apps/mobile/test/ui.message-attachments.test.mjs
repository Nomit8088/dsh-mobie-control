/** Actual attachment components/hooks and UserBubble; native leaves are observable stubs. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { attachmentPresentation, attachmentIdentity, thumbnailAspectRatio, thumbnailSize, isImageDataUri } from "../src/attachments/presentation.ts";
const root = new URL("../src/", import.meta.url);
const attachmentsUrl = new URL("ui/codex/MessageAttachments.tsx", root).href;
const bubblesUrl = new URL("ui/codex/ChatMessageViews.tsx", root).href;
const stub = "message-attachments-test:leaves", jsx = "message-attachments-test:jsx", key = "__messageAttachmentsTest";
const realImports = new Set(["./MessageAttachments.tsx", "../../attachments/presentation.ts", "../../store/logic.ts", "./chat-presentation.ts"]);
registerHooks({
  resolve(specifier, context, next) {
    if ([attachmentsUrl, bubblesUrl].includes(context.parentURL)) {
      if (specifier === "react/jsx-runtime") return { url: jsx, shortCircuit: true };
      if (!realImports.has(specifier)) return { url: stub, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if ([attachmentsUrl, bubblesUrl].includes(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: new URL(url).pathname, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText };
    if (url === jsx) return { format: "module", shortCircuit: true, source: 'export const jsx=(type,props,key)=>({type,props:props??{},key});export const jsxs=jsx;export const Fragment="Fragment";' };
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      const r=()=>globalThis.${key};
      export const useRef=value=>r().useRef(value),useState=value=>r().useState(value),useEffect=(effect,deps)=>r().useEffect(effect,deps);
      export const useCodexColors=()=>r().colors,useWindowDimensions=()=>r().dimensions;
      export const ActivityIndicator="ActivityIndicator",Image="Image",Modal="Modal",Pressable="Pressable",Text="Text",View="View",ScrollView="ScrollView";
      export const CloseIcon="CloseIcon",FileIcon="FileIcon",GalleryIcon="GalleryIcon",RefreshIcon="RefreshIcon",ChevronRightIcon="ChevronRightIcon",GearIcon="GearIcon",StopIcon="StopIcon";
      export const Animated={View:"Animated.View",Value:class{constructor(value){this.value=value}}},Easing={linear:value=>value};
      export const ReplySignature="ReplySignature",MarkdownContent="MarkdownContent",CodexSheet="CodexSheet",ActionButton="ActionButton",Badge="Badge",Card="Card";
      export const summarizeToolArgs=()=>"args";
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics} from ${JSON.stringify(new URL("ui/codex/palette.ts", root).href)};
    ` };
    return next(url, context);
  },
});
const { MessageAttachments } = await import(attachmentsUrl);
const { UserBubble } = await import(bubblesUrl);
const image = (patch = {}) => ({ kind: "image", attachmentId: "sha256:first", name: "photo.jpg", mediaType: "image/jpeg", bytes: 2048, width: 1200, height: 800, ...patch });
const file = (name, patch = {}) => ({ kind: "file", name, ...patch });
const data = "data:image/jpeg;base64,AQID";
const dataB = "data:image/png;base64,BAUG";
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
function nodes(tree, predicate, out = []) {
  if (Array.isArray(tree)) { tree.forEach(child => nodes(child, predicate, out)); return out; }
  if (tree === null || tree === undefined || typeof tree !== "object") return out;
  if (predicate(tree)) out.push(tree);
  nodes(tree.props?.children, predicate, out); return out;
}
function contents(tree) {
  if (Array.isArray(tree)) return tree.map(contents).join(" ");
  if (tree !== null && typeof tree === "object") return contents(tree.props?.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}
function fixture(t, props = {}, { bubble = false, theme = "dark", width = 390 } = {}) {
  const components = new Map(), effects = []; let current, dirty = false, disposed = false;
  let input = { attachments: [image()], attachmentScope: "host:binding:session", ...props };
  const runtime = {
    colors: codexColors(theme), dimensions: { width, height: 800, scale: 1, fontScale: 1 }, tree: null,
    enter(id, render) {
      const previous = current;
      if (!components.has(id)) components.set(id, { slots: [], cursor: 0, alive: true, seen: true });
      current = components.get(id); current.seen = true; current.cursor = 0;
      const result = render(); current = previous; return result;
    },
    useRef(value) { const index = current.cursor++; if (!(index in current.slots)) current.slots[index] = { current: value }; return current.slots[index]; },
    useState(initial) {
      const target = current, index = target.cursor++;
      if (!(index in target.slots)) target.slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [target.slots[index].value, next => { assert.equal(target.alive, true, "no state update after image unmount");
        const value = typeof next === "function" ? next(target.slots[index].value) : next;
        if (!Object.is(value, target.slots[index].value)) { target.slots[index].value = value; dirty = true; } }];
    },
    useEffect(effect, deps) {
      const target = current, index = target.cursor++;
      if (!(index in target.slots) || !sameDeps(target.slots[index].deps, deps)) {
        const previous = target.slots[index]; target.slots[index] = { deps, cleanup: previous?.cleanup };
        effects.push(() => { target.slots[index].cleanup?.(); target.slots[index].cleanup = effect(); });
      }
    },
    expand(node, path = "root") {
      if (Array.isArray(node)) return node.map((child, index) => runtime.expand(child, `${path}:${child?.key ?? index}`));
      if (node === null || node === undefined || typeof node !== "object") return node;
      if (typeof node.type === "function") return runtime.enter(`${path}:${node.type.name}:${node.key ?? ""}`, () => runtime.expand(node.type(node.props), `${path}:output`));
      return { ...node, props: { ...node.props, children: runtime.expand(node.props?.children, `${path}:children`) } };
    },
    render(patch = {}, commit = true) {
      input = { ...input, ...patch }; dirty = false; globalThis[key] = runtime;
      for (const target of components.values()) target.seen = false;
      runtime.tree = runtime.enter("screen", () => runtime.expand(bubble ? UserBubble({ text: "", ...input }) : MessageAttachments(input)));
      if (commit) runtime.commit();
    },
    commit() {
      for (const [id, target] of components) if (!target.seen) { target.alive = false; target.slots.forEach(slot => slot?.cleanup?.()); components.delete(id); }
      while (effects.length) effects.shift()();
    },
    flush() { let count = 0; do { runtime.render(); assert.ok(++count < 25, "attachment effects settle"); } while (dirty && !disposed); },
    async settle() { for (let index = 0; index < 8; index++) { await Promise.resolve(); if (!disposed) runtime.flush(); } },
    find(type, predicate = () => true) { return nodes(runtime.tree, node => node.type === type && predicate(node.props))[0]; },
    all(type) { return nodes(runtime.tree, node => node.type === type); },
    dispose() { if (disposed) return; disposed = true; for (const target of components.values()) { target.alive = false; target.slots.forEach(slot => slot?.cleanup?.()); } },
  };
  runtime.flush(); t.after(() => runtime.dispose()); return runtime;
}

for (const [name, mime, family, badge] of [
  ["Report.PDF", undefined, "pdf", "PDF"], ["budget.xlsx", undefined, "spreadsheet", "XLSX"], ["deck.pptx", undefined, "slides", "PPTX"],
  ["report.docx", undefined, "document", "DOCX"], ["main.ts", undefined, "code", "</>"], ["README.md", undefined, "text", "MD"],
  ["backup.tar.gz", undefined, "archive", "GZ"], ["notes", "text/plain", "text", "TXT"], ["blob", "application/pdf", "pdf", "PDF"],
  ["track.ogg", undefined, "audio", "OGG"], ["clip.mp4", undefined, "video", "MP4"], ["unknown", undefined, "file", "FILE"],
]) {
  test(`type metadata presents ${name} as ${family} without a file-open action`, t => {
    const attachment = file(name, { mediaType: mime, bytes: 2048 });
    assert.equal(attachmentPresentation(attachment).family, family);
    assert.equal(attachmentPresentation(attachment).badge, badge);
    const r = fixture(t, { attachments: [attachment] });
    assert.match(contents(r.tree), /2 KB/); assert.ok(contents(r.tree).includes(name));
    assert.equal(r.all("Pressable").length, 0);
    assert.equal(r.all("Image").length, 0);
  });
}

test("file families have distinct monochrome glyphs rather than one generic file icon", t => {
  const names = ["report.pdf", "report.docx", "sheet.xlsx", "deck.pptx", "code.ts", "archive.zip", "track.mp3", "video.mp4", "notes.txt"];
  const glyphs = names.map(name => {
    const r = fixture(t, { attachments: [file(name)] });
    const mark = nodes(r.tree, node => node.type === "View" && node.props.accessibilityElementsHidden)[0];
    assert.ok(mark);
    assert.equal(nodes(mark, node => node.type === "FileIcon").length, 0, `${name} has a type-specific glyph`);
    return JSON.stringify(mark.props.children[0]);
  });
  assert.equal(new Set(glyphs).size, names.length);
});

test("a single image respects natural dimensions and a 240px long-edge budget; mixed images use compact covers", async t => {
  assert.deepEqual(thumbnailSize(image({ width: 32, height: 24 })), { width: 32, height: 24 });
  const portrait = thumbnailSize(image({ width: 1200, height: 2670 }));
  assert.equal(portrait.height, 240); assert.ok(portrait.width < 120);
  const small = fixture(t, { attachments: [image({ width: 32, height: 24 })], loadImage: async () => data }); await small.settle();
  assert.equal(small.find("Image").props.style.width, 32); assert.equal(small.find("Image").props.style.height, 24);
  const mixed = fixture(t, { attachments: [image(), file("readme.txt")], loadImage: async () => data }); await mixed.settle();
  assert.equal(mixed.find("Image").props.resizeMode, "cover"); assert.equal(mixed.find("Image").props.style.width, 96);
});

test("metadata tolerates old records, zero bytes and broken dimensions without inventing sizes", () => {
  assert.equal(attachmentPresentation(file("old-file")).metadata, "文件");
  assert.match(attachmentPresentation(file("empty.txt", { bytes: 0 })).metadata, /0 B/);
  assert.ok(!/NaN|Infinity/.test(attachmentPresentation(image({ bytes: NaN, width: Infinity, height: -1 })).metadata));
  assert.equal(thumbnailAspectRatio(image({ width: 1, height: 0 })), 4 / 3);
  assert.equal(attachmentIdentity(image(), "binding-a"), attachmentIdentity({ ...image() }, "binding-a"));
  assert.notEqual(attachmentIdentity(image(), "binding-a"), attachmentIdentity(image(), "binding-b"));
});

test("only bounded raster data URIs can reach an Image source", () => {
  assert.equal(isImageDataUri(data), true);
  for (const value of ["https://other.test/a.jpg", "file:///private/a.jpg", "data:image/svg+xml;base64,AQID", "data:image/png;base64,", "data:text/html;base64,AQID", null]) assert.equal(isImageDataUri(value), false);
});

test("an attachment-only UserBubble has no empty text bubble and mixed file cards remain above the body", t => {
  const r = fixture(t, { attachments: [file("report.pdf", { bytes: 2048 })] }, { bubble: true });
  assert.equal(nodes(r.tree, node => node.type === "View" && node.props.style?.borderRadius === 22).length, 0);
  r.render({ text: "please read this" }); r.flush();
  assert.equal(nodes(r.tree, node => node.type === "View" && node.props.style?.borderRadius === 22).length, 1);
  assert.ok(contents(r.tree).indexOf("report.pdf") < contents(r.tree).indexOf("please read this"));
});

test("scoped images load a real thumbnail, open a contain modal and close by button or Android back", async t => {
  const gate = deferred(), calls = [];
  const r = fixture(t, { loadImage: async attachment => { calls.push(attachment.attachmentId); return gate.promise; } });
  await r.settle(); assert.deepEqual(calls, ["sha256:first"]);
  assert.ok(r.find("ActivityIndicator")); assert.equal(r.all("Image").length, 0);
  gate.resolve(data); await r.settle();
  assert.equal(r.find("Image").props.source.uri, data);
  assert.equal(r.find("Image").props.resizeMode, "contain");
  r.find("Pressable", props => props.accessibilityLabel.startsWith("查看大图")).props.onPress(); r.flush();
  assert.equal(r.find("Modal").props.visible, true);
  assert.ok(r.all("Image").some(node => node.props.resizeMode === "contain"));
  r.find("Pressable", props => props.accessibilityLabel === "关闭图片预览").props.onPress(); r.flush(); assert.equal(r.find("Modal"), undefined);
  r.find("Pressable", props => props.accessibilityLabel.startsWith("查看大图")).props.onPress(); r.flush();
  r.find("Modal").props.onRequestClose(); r.flush(); assert.equal(r.find("Modal"), undefined);
});

test("full-screen decode errors close the viewer and stale modal callbacks do not touch the replacement image", async t => {
  const loadImage = async () => data;
  const r = fixture(t, { loadImage }); await r.settle();
  r.find("Pressable", props => props.accessibilityLabel.startsWith("查看大图")).props.onPress(); r.flush();
  const staleClose = r.find("Modal").props.onRequestClose;
  r.all("Image").find(node => node.props.resizeMode === "contain" && node.props.accessibilityLabel.startsWith("大图")).props.onError({}); r.flush();
  assert.equal(r.find("Modal"), undefined); assert.match(contents(r.tree), /图片加载失败/);
  r.render({ attachmentScope: "new-binding" }); r.flush(); await r.settle();
  r.find("Pressable", props => props.accessibilityLabel.startsWith("查看大图")).props.onPress(); r.flush();
  staleClose(); r.flush(); assert.equal(r.find("Modal").props.visible, true);
});

test("network and native decode failures show metadata and an explicit retry without exposing transport details", async t => {
  let calls = 0;
  const r = fixture(t, { loadImage: async () => { if (++calls === 1) throw new Error("secret/token=private"); return data; } });
  await r.settle(); assert.match(contents(r.tree), /图片加载失败/); assert.ok(!contents(r.tree).includes("secret"));
  assert.match(contents(r.tree), /photo.jpg/); assert.match(contents(r.tree), /2 KB/);
  r.find("Pressable", props => props.accessibilityLabel.startsWith("重试加载")).props.onPress(); r.flush(); await r.settle();
  assert.equal(calls, 2); assert.equal(r.find("Image").props.source.uri, data);
  r.find("Image").props.onError({ nativeEvent: { error: "decode failed" } }); r.flush();
  assert.match(contents(r.tree), /图片加载失败/); assert.equal(r.all("Image").length, 0);
  r.find("Pressable", props => props.accessibilityLabel.startsWith("重试加载")).props.onPress(); r.flush(); await r.settle(); assert.equal(calls, 3);
});

test("unsupported loader result remains retryable and is never passed to native image loading", async t => {
  const r = fixture(t, { loadImage: async () => "https://wrong-host.test/private" }); await r.settle();
  assert.match(contents(r.tree), /图片加载失败/); assert.equal(r.all("Image").length, 0); assert.ok(r.find("Pressable", props => props.accessibilityLabel.startsWith("重试加载")));
});

test("missing capability or old metadata-only images have no dead open or retry buttons", async t => {
  for (const props of [{ loadImage: undefined }, { attachments: [image({ attachmentId: undefined })], loadImage: async () => { throw new Error("must not load"); } }]) {
    const r = fixture(t, props); await r.settle(); assert.match(contents(r.tree), /暂无图片预览/); assert.equal(r.all("Pressable").length, 0);
  }
});

test("binding/session identity changes synchronously hide old thumbnails and modals before effects commit", async t => {
  const old = deferred(), newer = deferred();
  const loadImage = async attachment => attachment.attachmentId === "sha256:first" ? old.promise : newer.promise;
  const r = fixture(t, { loadImage }); old.resolve(data); await r.settle();
  const staleError = r.find("Image").props.onError;
  r.find("Pressable", props => props.accessibilityLabel.startsWith("查看大图")).props.onPress(); r.flush();
  r.render({ attachmentScope: "other-host:other-binding:other-session", attachments: [image({ attachmentId: "sha256:second" })] }, false);
  assert.equal(r.all("Image").length, 0); assert.equal(r.find("Modal"), undefined);
  r.commit(); await r.settle(); newer.resolve(dataB); await r.settle();
  staleError(); r.flush(); assert.equal(r.find("Image").props.source.uri, dataB);
});

test("a late old image result cannot populate the new scope or update an unmounted image", async t => {
  const old = deferred(), newer = deferred();
  const r = fixture(t, { loadImage: async () => old.promise }); await r.settle();
  r.render({ attachmentScope: "new-scope", loadImage: async () => newer.promise }); r.flush(); await r.settle();
  old.resolve(data); await r.settle(); assert.equal(r.all("Image").length, 0);
  newer.resolve(dataB); await r.settle(); assert.equal(r.find("Image").props.source.uri, dataB);
  const another = deferred(); r.render({ attachmentScope: "unmount-scope", loadImage: async () => another.promise }); r.flush(); await r.settle();
  r.dispose(); another.resolve(data); await Promise.resolve(); await Promise.resolve();
});

test("a replacement loader cannot flash the previous URI and equal metadata objects do not refetch", async t => {
  let calls = 0; const loadImage = async () => { calls++; return data; };
  const r = fixture(t, { loadImage }); await r.settle(); assert.equal(calls, 1);
  r.render({ attachments: [{ ...image() }] }); r.flush(); await r.settle(); assert.equal(calls, 1);
  const newer = deferred(); r.render({ loadImage: async () => newer.promise }, false);
  assert.equal(r.all("Image").length, 0); r.commit(); await r.settle(); newer.resolve(dataB); await r.settle();
  assert.equal(r.find("Image").props.source.uri, dataB);
});

test("scroll unmount and scope replacement abort image consumers without touching a shared replacement", async t => {
  const signals = [], old = deferred(), newer = deferred();
  const loadImage = async (attachment, signal) => { signals.push(signal); return signals.length === 1 ? old.promise : newer.promise; };
  const r = fixture(t, { loadImage }); await r.settle();
  assert.equal(signals[0].aborted, false);
  r.render({ attachments: [] }); r.flush();
  assert.equal(signals[0].aborted, true);
  r.render({ attachments: [image()] }); r.flush(); await r.settle();
  assert.equal(signals[1].aborted, false);
  old.resolve(data); await r.settle(); assert.equal(r.all("Image").length, 0);
  r.dispose(); assert.equal(signals[1].aborted, true);
  newer.resolve(dataB); await Promise.resolve(); await Promise.resolve();
});

for (const theme of ["dark", "light"]) {
  test(`${theme} narrow-screen attachment metadata wraps and keeps controls labelled`, async t => {
    const r = fixture(t, { attachments: [image({ name: "very-long-image-name-that-needs-to-wrap.jpg" }), file("very-long-document-name-that-needs-to-wrap.docx", { bytes: 1024 })], loadImage: async () => data }, { width: 240, theme });
    await r.settle();
    const cards = nodes(r.tree, node => node.type === "View" && node.props.style?.maxWidth === "100%" && typeof node.props.style?.width === "number");
    assert.ok(cards.length >= 2); assert.ok(cards.every(node => node.props.style.width <= 240 * 0.86 - 60));
    const names = r.all("Text").filter(node => contents(node).includes("very-long"));
    assert.ok(names.every(node => node.props.numberOfLines === 2));
    assert.ok(r.find("Pressable", props => props.accessibilityRole === "button" && props.accessibilityLabel.startsWith("查看大图")));
    const metadata = r.all("Text").find(node => contents(node).includes("DOCX"));
    assert.ok(metadata || contents(r.tree).includes("文档"));
  });
}
