import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";

import {
  buildImageDataUri,
  isSafeThumbnailImageMimeType,
  ThumbnailLoadQueue,
  VolatileImageThumbnailCache,
} from "../src/attachments/image-thumbnail-cache.ts";

const messageAttachmentsUrl = new URL("../src/ui/codex/MessageAttachments.tsx", import.meta.url).href;
const chatRowsUrl = new URL("../src/ui/codex/ChatRows.tsx", import.meta.url).href;
const prefix = "msg-att-test:";
const stubs = {
  react: `export const useEffect = fn => {};
    export const useRef = v => ({ current: v });
    export const useState = v => [v, () => {}];
    export const useSyncExternalStore = (_sub, get) => get();`,
  "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = 'Fragment';",
  "react-native": `export const ActivityIndicator = 'ActivityIndicator', Animated = { Value: class { constructor(v) { this.v = v; } }, timing: () => ({ start() {}, stop() {} }), loop: x => x, Text: 'Animated.Text' },
    Easing = { linear: x => x }, Image = 'Image', Pressable = 'Pressable', Text = 'Text', View = 'View';`,
  "./FileTypeBadge.tsx": "export const CardIconTile = 'CardIconTile', FileTypeBadge = 'FileTypeBadge';",
  "./icons.tsx": "export const ChevronRightIcon = 'ChevronRightIcon', CopyIcon = 'CopyIcon', ForkIcon = 'ForkIcon', GalleryIcon = 'GalleryIcon', QuoteIcon = 'QuoteIcon', SlashIcon = 'SlashIcon', ThinkIcon = 'ThinkIcon';",
  "./preview-origin.ts": "export const measurePreviewSource = () => {};",
  "./Primitives.tsx": "export const text = (fontSize, style) => ({ fontSize, ...style });",
  "./session-progress.ts": "export const formatByteSize = n => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);",
  "./tokens.ts": `export const metrics = { radius: { card: 16 }, space: { xs: 4, sm: 8, md: 12, lg: 16 } };
    export const useCodexColors = () => ({ bg: '#fff', bgElevated: '#f7f7f8', bgRow: '#f4f4f5', bgPill: '#ededee',
      border: '#e4e4e7', borderStrong: '#d4d4d8', hairline: '#f0f0f1', text: '#0d0d0d', textSecondary: '#52525b',
      textTertiary: '#6b6b74', warn: '#92400e', danger: '#b91c1c', accent: '#0d0d0d', accentSoft: '#ededee' });
    export const useCodexFonts = () => ({ micro: 11, tiny: 12, small: 13, body: 15 });`,
  "./ChatEffects.tsx": "export const ChatReveal = ({ children }) => children;",
  "./QuoteCards.tsx": "export const QuoteCards = 'QuoteCards';",
  "./ParagraphActions.tsx": "export const ParagraphActions = ({ children }) => children;",
  "./MarkdownBlock.tsx": "export const MarkdownBlock = 'MarkdownBlock';",
  "./Motion.tsx": "export const BusyIndicator = 'ActivityIndicator', PulseView = 'PulseView', RotatingChevron = 'RotatingChevron';",
  "./ToolCallViews.tsx": "export const ToolCallGroup = 'ToolCallGroup';",
  "../brand/SessionAvatar.tsx": "export const SessionAvatar = 'SessionAvatar';",
  "../../theme/appearance-identity.ts": "export const resolveAssistantDisplayName = n => n || 'Cetus';",
  "../../theme/ThemeProvider.tsx": "export const useTheme = () => ({ settings: { assistantName: 'Cetus' }, reduceMotion: false });",
  "./MessageAttachments.tsx": "export const MessageAttachmentGroup = 'MessageAttachmentGroup';",
};

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if ((context.parentURL === messageAttachmentsUrl || context.parentURL === chatRowsUrl) && Object.hasOwn(stubs, specifier)) {
      return { url: prefix + specifier, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", source: stubs[url.slice(prefix.length)], shortCircuit: true };
    if (url !== messageAttachmentsUrl && url !== chatRowsUrl) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
  },
});

const { attachmentMetaLine, imageTileDimensions, MessageAttachmentGroup } = await import(messageAttachmentsUrl);
const { ChatMessageRow } = await import(chatRowsUrl);
hooks.deregister();

function collect(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, predicate, out);
  return out;
}

function renderTree(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(renderTree);
  if (typeof node.type === "function") return renderTree(node.type(node.props));
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: renderTree(node.props.children) } };
  }
  return node;
}

test("VolatileImageThumbnailCache validates MIME, isolates scopes, and evicts by count/bytes LRU", () => {
  assert.equal(isSafeThumbnailImageMimeType("image/png"), true);
  assert.equal(isSafeThumbnailImageMimeType("image/jpeg"), true);
  assert.equal(isSafeThumbnailImageMimeType("image/svg+xml"), false);
  assert.equal(buildImageDataUri("image/svg+xml", new Uint8Array([1, 2, 3])), null);

  const cache = new VolatileImageThumbnailCache({ maxEntries: 2, maxBytes: 10, maxSingleBytes: 8 });
  let notifications = 0;
  const unsub = cache.subscribe(() => { notifications += 1; });

  assert.equal(cache.set("scope-a", "svg", { mediaType: "image/svg+xml", bytes: new Uint8Array([1]) }), null);
  assert.equal(cache.set("scope-a", "huge", { mediaType: "image/png", bytes: new Uint8Array(9) }), null);

  const { width, height } = { width: 100, height: 200 };
  cache.set("scope-a", "a1", { mediaType: "image/png", bytes: new Uint8Array([1, 2, 3, 4]), width, height });
  const a1Entry = cache.get("scope-a", "a1");
  assert.equal(a1Entry?.width, 100);
  // Referential stability for React useSyncExternalStore.
  assert.equal(Object.is(a1Entry?.readyState, cache.get("scope-a", "a1")?.readyState), true);
  cache.set("scope-a", "a2", { mediaType: "image/jpeg", bytes: new Uint8Array([5, 6, 7, 8]) });
  // Touch a1 so a2 becomes oldest.
  assert.equal(cache.get("scope-a", "a1")?.width, 100);
  // Adding 4 bytes pushes total to 12 > 10, evicting a2.
  const evictedIds = [];
  const detachEvict = cache.onEvict((scope, id) => evictedIds.push(`${scope}:${id}`));
  cache.set("scope-b", "b1", { mediaType: "image/webp", bytes: new Uint8Array([9, 10, 11, 12]) });
  assert.deepEqual(evictedIds, ["scope-a:a2"]);
  detachEvict();
  assert.equal(cache.get("scope-a", "a2"), null);
  assert.ok(cache.get("scope-a", "a1"));
  assert.ok(cache.get("scope-b", "b1"));
  assert.equal(cache.get("scope-b", "a1"), null, "scope isolation must prevent cross-scope reads");

  cache.clearScope("scope-a");
  assert.equal(cache.get("scope-a", "a1"), null);
  assert.ok(cache.get("scope-b", "b1"));
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
  assert.ok(notifications >= 4);
  unsub();
});

test("ThumbnailLoadQueue caps concurrency at 2, deduplicates, cools down errors, retries, and cancels on dispose", async () => {
  let active = 0;
  let maxActive = 0;
  const calls = [];
  const resolvers = new Map();
  let clock = 1_000;

  const queue = new ThumbnailLoadQueue({
    scopeKey: "s1",
    maxConcurrency: 2,
    errorCooldownMs: 30_000,
    now: () => clock,
    loader: (id, signal) => new Promise((resolve, reject) => {
      calls.push(id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      signal.addEventListener("abort", () => {
        active -= 1;
        reject(new Error("aborted"));
      });
      resolvers.set(id, {
        resolve: val => { active -= 1; resolve(val); },
        reject: err => { active -= 1; reject(err); },
      });
    }),
  });

  queue.request("img1");
  queue.request("img1"); // duplicate
  queue.request("img2");
  queue.request("img3");
  assert.deepEqual(calls, ["img1", "img2"]);
  assert.equal(maxActive, 2);
  assert.equal(queue.get("img1").status, "loading");
  assert.equal(queue.get("img3").status, "loading");

  resolvers.get("img1").resolve({ mediaType: "image/png", bytes: new Uint8Array([1, 2, 3]), width: 320, height: 180 });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(queue.get("img1").status, "ready");
  assert.equal(calls.length, 3);
  assert.equal(calls[2], "img3");

  // Error enters cooldown and ignores request() until explicit retry().
  resolvers.get("img2").reject(new Error("boom"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(queue.get("img2").status, "error");
  queue.request("img2");
  assert.equal(calls.length, 3);
  queue.retry("img2");
  assert.equal(calls.length, 4);
  assert.equal(calls[3], "img2");

  // Dispose aborts in-flight loads and clears state so late resolves never stick.
  queue.dispose();
  assert.equal(queue.get("img1").status, "idle");
  resolvers.get("img3").resolve({ mediaType: "image/png", bytes: new Uint8Array([4]) });
  await Promise.resolve();
  assert.equal(queue.get("img3").status, "idle");

  // StrictMode remount re-arms the queue cleanly.
  queue.mount();
  queue.request("img4");
  assert.equal(queue.get("img4").status, "loading");
  assert.equal(calls.at(-1), "img4");
  queue.dispose();
});

test("ThumbnailLoadQueue drops evicted ready states and keeps get() snapshots referentially stable", async () => {
  const sharedCache = new VolatileImageThumbnailCache({ maxEntries: 1, maxBytes: 100 });
  const queue = new ThumbnailLoadQueue({
    scopeKey: "s-evict",
    cache: sharedCache,
    loader: async id => ({ mediaType: "image/png", bytes: new Uint8Array([id.length, 2, 3]), width: 10, height: 10 }),
  });
  const idle1 = queue.get("missing");
  const idle2 = queue.get("missing");
  assert.equal(Object.is(idle1, idle2), true);

  queue.request("first");
  await Promise.resolve();
  await Promise.resolve();
  const ready1 = queue.get("first");
  const ready2 = queue.get("first");
  assert.equal(ready1.status, "ready");
  assert.equal(Object.is(ready1, ready2), true);

  // Evicting "first" via cache limit must flip queue.get("first") back to stable idle (no leaked base64 URI).
  queue.request("second");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(queue.get("second").status, "ready");
  assert.equal(queue.get("first").status, "idle");
  assert.equal(Object.is(queue.get("first"), idle1), true);
  queue.dispose();
});

test("attachmentMetaLine stays honest about preview capability and imageTileDimensions clamps ratios", () => {
  assert.deepEqual(imageTileDimensions(920, 2048, false), { width: 148, height: 240 });
  assert.deepEqual(imageTileDimensions(2000, 1000, false), { width: 220, height: 120 });
  assert.deepEqual(imageTileDimensions(undefined, undefined, false), { width: 176, height: 128 });
  assert.deepEqual(imageTileDimensions(920, 2048, true), { width: 104, height: 104 });

  const previewable = { key: "1", kind: "image", name: "a.png", bytes: 1024, width: 920, height: 2048, canPreview: true };
  assert.equal(attachmentMetaLine(previewable, { status: "ready", uri: "data:image/png;base64,AA==" }), "920×2048 · 1.0 KB · 点击预览");
  assert.equal(attachmentMetaLine(previewable, { status: "loading" }), "920×2048 · 1.0 KB · 正在加载缩略图");
  assert.equal(attachmentMetaLine(previewable, { status: "error" }), "920×2048 · 1.0 KB · 加载失败 · 点按重试");

  const nonPreviewable = { key: "2", kind: "image", name: "history.jpg", bytes: 2048, canPreview: false };
  assert.equal(attachmentMetaLine(nonPreviewable, { status: "idle" }), "2.0 KB");
  assert.equal(attachmentMetaLine({ key: "3", kind: "file", name: "doc.pdf", bytes: 512 }, { status: "idle" }, { isImage: false, typeLabel: "PDF" }), "PDF · 512 B");
});

test("MessageAttachmentGroup renders single thumbnail, 2-col multi-image grid, error retry fallback, and typed file cards", () => {
  // Single ready image
  const single = renderTree(MessageAttachmentGroup({
    items: [{
      key: "img1",
      kind: "image",
      name: "screen.png",
      bytes: 2048,
      width: 1000,
      height: 500,
      canPreview: true,
      thumbnail: { status: "ready", uri: "data:image/png;base64,AQID" },
    }],
    onPressItem: () => {},
  }));
  assert.equal(collect(single, n => n.type === "Image").length, 1);
  const singleBtn = collect(single, n => n.type === "Pressable")[0];
  assert.equal(singleBtn.props.accessibilityRole, "button");
  assert.ok(singleBtn.props.style({ pressed: false }).minHeight >= 44);

  // Two images form a wrapping 2-column grid
  const grid = renderTree(MessageAttachmentGroup({
    items: [
      { key: "g1", kind: "image", name: "1.png", bytes: 1024, canPreview: true, thumbnail: { status: "ready", uri: "data:image/png;base64,AQ==" } },
      { key: "g2", kind: "image", name: "2.jpg", bytes: 2048, canPreview: true, thumbnail: { status: "loading" } },
    ],
    onPressItem: () => {},
  }));
  assert.equal(collect(grid, n => n.type === "Image").length, 1);
  assert.equal(collect(grid, n => n.type === "ActivityIndicator").length, 1);
  const gridContainer = grid.props.children.find(Boolean);
  assert.equal(gridContainer.props.style.flexWrap, "wrap");

  // Failed previewable image falls back to FileTypeBadge card and retries on press
  let retried = "";
  const reader = {
    canFetch: true,
    get: () => ({ status: "error" }),
    subscribe: () => () => {},
    request: () => {},
    retry: id => { retried = id; },
  };
  const failed = renderTree(MessageAttachmentGroup({
    items: [{ key: "e1", kind: "image", name: "broken.png", attachmentId: "sha256:" + "a".repeat(64), bytes: 1024, canPreview: true }],
    thumbnailReader: reader,
    onPressItem: () => {},
  }));
  assert.equal(collect(failed, n => n.type === "FileTypeBadge").length, 1);
  collect(failed, n => n.type === "Pressable")[0].props.onPress();
  assert.equal(retried, "sha256:" + "a".repeat(64));

  // Non-previewable historical image & PDF file render static typed cards without "点击预览"
  const staticCards = renderTree(MessageAttachmentGroup({
    items: [
      { key: "h1", kind: "image", name: "old.png", mimeType: "image/png", bytes: 1024, canPreview: false, thumbnail: { status: "idle" } },
      { key: "f1", kind: "file", name: "spec.pdf", mimeType: "application/pdf", bytes: 4096, canPreview: false },
    ],
  }));
  assert.equal(collect(staticCards, n => n.type === "Pressable").length, 0);
  const badges = collect(staticCards, n => n.type === "FileTypeBadge");
  assert.equal(badges.length, 2);
  assert.equal(badges[0].props.kind, "image");
  assert.equal(badges[1].props.mimeType, "application/pdf");
  assert.doesNotMatch(JSON.stringify(staticCards), /点击预览/);

  // Read-only RAM cache reader (Bot): evicted/idle image hides "点击预览" and is not pressable; cached image is pressable.
  const readOnlyCacheReader = {
    canFetch: false,
    get: id => (id === "cached" ? { status: "ready", uri: "data:image/png;base64,AQ==" } : { status: "idle" }),
    subscribe: () => () => {},
    request: () => {},
    retry: () => {},
  };
  const botEvicted = renderTree(MessageAttachmentGroup({
    items: [
      { key: "cached", kind: "image", name: "fresh.png", attachmentId: "cached", mimeType: "image/png", bytes: 1024, canPreview: true },
      { key: "evicted", kind: "image", name: "old.png", attachmentId: "evicted", mimeType: "image/png", bytes: 1024, canPreview: true },
    ],
    thumbnailReader: readOnlyCacheReader,
    onPressItem: () => {},
  }));
  assert.equal(collect(botEvicted, n => n.type === "Image").length, 1);
  assert.equal(collect(botEvicted, n => n.type === "Pressable").length, 1);
  assert.equal(collect(botEvicted, n => n.type === "FileTypeBadge").length, 1);
  assert.doesNotMatch(JSON.stringify(collect(botEvicted, n => n.type === "FileTypeBadge" || n.type === "Text").filter(Boolean)), /old\.png.*点击预览/);

  // Fetchable reader (DSH): idle eligible image immediately renders loading tile; ineligible MIME/oversized falls back to previewable card.
  const requestedIds = [];
  const fetchReader = {
    canFetch: true,
    get: () => ({ status: "idle" }),
    subscribe: () => () => {},
    request: id => requestedIds.push(id),
    retry: () => {},
  };
  const dshInitial = renderTree(MessageAttachmentGroup({
    items: [
      { key: "p1", kind: "image", name: "ok.png", attachmentId: "ok", mimeType: "image/png", bytes: 1024, canPreview: true },
      { key: "p2", kind: "image", name: "huge.png", attachmentId: "huge", mimeType: "image/png", bytes: 9 * 1024 * 1024, canPreview: true },
      { key: "p3", kind: "image", name: "vec.svg", attachmentId: "vec", mimeType: "image/svg+xml", bytes: 512, canPreview: true },
    ],
    thumbnailReader: fetchReader,
    onPressItem: () => {},
  }));
  assert.equal(collect(dshInitial, n => n.type === "ActivityIndicator").length, 1);
  assert.equal(collect(dshInitial, n => n.type === "FileTypeBadge").length, 2);
  assert.equal(collect(dshInitial, n => n.type === "Pressable").length, 3);
  assert.doesNotMatch(JSON.stringify(dshInitial), /加载失败/);
});

test("DSH UserBubble uses unified MessageAttachmentGroup above text bubble and forwards thumbnailReader", () => {
  const shaId = "sha256:" + "b".repeat(64);
  const reader = { get: () => ({ status: "idle" }), subscribe: () => () => {}, request: () => {}, retry: () => {} };
  const opened = [];
  const tree = renderTree(ChatMessageRow({
    item: {
      kind: "user",
      id: "u1",
      seq: 1,
      time: 1000,
      text: "请看附件",
      attachments: [
        { kind: "image", name: "shot.png", attachmentId: shaId, mediaType: "image/png", bytes: 1024, width: 920, height: 2048 },
        { kind: "file", name: "report.xlsx", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: 2048 },
      ],
    },
    onOpenImageAttachment: att => opened.push(att.name),
    imageThumbnailReader: reader,
  }));
  const group = collect(tree, n => n.type === "MessageAttachmentGroup")[0];
  assert.ok(group, "expected UserBubble to render MessageAttachmentGroup");
  assert.equal(group.props.align, "end");
  assert.equal(group.props.thumbnailReader, reader);
  assert.equal(group.props.items[0].canPreview, true);
  assert.equal(group.props.items[1].canPreview, false);
  group.props.onPressItem(group.props.items[0]);
  assert.deepEqual(opened, ["shot.png"]);
});
