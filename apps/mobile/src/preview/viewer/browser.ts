/// <reference lib="dom" />
import DOMPurify from "dompurify";
import { marked } from "marked";
import Prism from "prismjs";
import "prismjs/components/prism-markup.js";
import "prismjs/components/prism-css.js";
import "prismjs/components/prism-clike.js";
import "prismjs/components/prism-javascript.js";
import "prismjs/components/prism-typescript.js";
import "prismjs/components/prism-jsx.js";
import "prismjs/components/prism-tsx.js";
import "prismjs/components/prism-json.js";
import "prismjs/components/prism-python.js";
import "prismjs/components/prism-bash.js";
import "prismjs/components/prism-powershell.js";
import "prismjs/components/prism-yaml.js";
import "prismjs/components/prism-sql.js";
import "prismjs/components/prism-java.js";
import "prismjs/components/prism-c.js";
import "prismjs/components/prism-cpp.js";
import "prismjs/components/prism-csharp.js";
import "prismjs/components/prism-go.js";
import "prismjs/components/prism-rust.js";
import "prismjs/components/prism-kotlin.js";
import "prismjs/components/prism-markdown.js";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { inlineJson, normalizeResourcePath, validateViewerInput, viewerNeedsResourceDiscovery, VIEWER_LIMITS, type ViewerInput, type ViewerResource } from "./model.ts";
import type { SheetTable } from "./spreadsheet.ts";

declare global {
  interface Window {
    __DSH_VIEWER_INPUT__: ViewerInput;
    __DSH_PDF_WORKER__: string;
    __DSH_SPREADSHEET_WORKER__: string;
    __DSH_PDF_ASSETS__: Record<string, string>;
    ReactNativeWebView?: { postMessage(message: string): void };
  }
}

const root = document.getElementById("viewer")!;
const input = window.__DSH_VIEWER_INPUT__;
// Remove the payload globals immediately. In particular no iframe receives the root nonce.
delete (window as Partial<Window>).__DSH_VIEWER_INPUT__;
const disposers: Array<() => void> = [];
const bytes = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const utf8 = (base64: string): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes(base64));
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, content?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
};
function blobUrl(data: BlobPart, mime: string): string {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  disposers.push(() => URL.revokeObjectURL(url));
  return url;
}
function fail(error: unknown): void {
  root.replaceChildren(element("div", "error", error instanceof Error ? error.message : "文件预览失败"));
}
function notify(message: Record<string, unknown>): void {
  window.ReactNativeWebView?.postMessage(JSON.stringify({ ...message, nonce: input.nonce }));
}
function resource(path: string): ViewerResource {
  const value = Object.prototype.hasOwnProperty.call(input.resources ?? {}, path) ? input.resources?.[path] : undefined;
  if (!value) throw new Error("缺少关联资源：" + path);
  return value;
}
function sourceText(): string {
  return input.content ?? utf8(input.base64 ?? "");
}
function parseHtml(value: string): Document {
  return new DOMParser().parseFromString(value, "text/html");
}
const CLASSIC_JS = new Set(["", "text/javascript", "application/javascript"]);
function htmlResources(doc: Document): Array<{ node: Element; attribute: string; path: string; mime: string }> {
  if (doc.querySelector("base[href]")) throw new Error("离线交互预览不支持 base 路径，请使用直接相对引用");
  const result: Array<{ node: Element; attribute: string; path: string; mime: string }> = [];
  for (const node of doc.querySelectorAll("script[src],link[href]")) {
    const script = node.tagName.toLowerCase() === "script";
    if (script && !CLASSIC_JS.has((node.getAttribute("type") ?? "").trim().toLowerCase())) throw new Error("离线预览仅支持经典 JavaScript 脚本");
    if (!script && !(node.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet")) continue;
    const attribute = script ? "src" : "href";
    const path = normalizeResourcePath(node.getAttribute(attribute) ?? "");
    if (!path || !(script ? /\.js$/i : /\.css$/i).test(path)) throw new Error("离线预览仅支持直接引用的相对 .js / .css 文件");
    result.push({ node, attribute, path, mime: script ? "text/javascript" : "text/css" });
  }
  return result;
}
function discoverResources(): void {
  const doc = parseHtml(input.mode === "markdown" ? marked.parse(sourceText(), { async: false }) as string : sourceText());
  let paths: string[];
  if (input.mode === "html") paths = htmlResources(doc).map((item) => item.path);
  else paths = [...doc.querySelectorAll("img[src]")].map((img) => normalizeResourcePath(img.getAttribute("src") ?? "")).filter((path): path is string => path !== null);
  paths = [...new Set(paths)];
  if (paths.length > VIEWER_LIMITS.resources) throw new Error("关联资源超过 64 个");
  root.replaceChildren(element("div", "status", "正在准备关联资源…"));
  // Discovery performs no untrusted rendering; the App remounts without an RN bridge afterwards.
  notify({ type: "resource-list", paths });
}
const STATIC_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
const INTERACTIVE_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
function frameDocument(doc: Document, interactive: boolean): string {
  for (const node of doc.querySelectorAll("base,meta[http-equiv],iframe,frame,object,embed")) node.remove();
  // External navigation and local-file URLs are never delegated to the host or another app.
  for (const node of doc.querySelectorAll("[href],[xlink\\:href],[formaction],[action],[target]")) {
    if (node.tagName.toLowerCase() === "link" && interactive && node.getAttribute("href")?.startsWith("dsh-viewer-resource-")) continue;
    for (const name of ["href", "xlink:href", "formaction", "action", "target"]) node.removeAttribute(name);
  }
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = interactive ? INTERACTIVE_CSP : STATIC_CSP;
  doc.head.prepend(meta);
  const viewport = doc.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.append(viewport);
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}
function renderHtml(): void {
  // Android can only select text in the root window. Keep all untrusted elements in an inert document.
  if (input.textOnly) {
    const { body } = parseHtml(sourceText());
    for (const node of body.querySelectorAll("script,style,template,iframe,object,embed,svg,noscript,[hidden],[aria-hidden=true]")) node.remove();
    for (const node of body.querySelectorAll("br,p,div,section,article,h1,h2,h3,h4,h5,h6,li,tr,pre,blockquote")) node.after("\n");
    for (const node of body.querySelectorAll("td,th")) node.after("\t");
    const content = body.textContent?.replace(/\n{3,}/gu, "\n\n").trim();
    const article = element("article", "markdown", content || "文件中没有可选取的静态正文");
    article.style.whiteSpace = "pre-wrap";
    root.replaceChildren(article);
    return;
  }
  const interactive = input.interactive === true;
  let doc: Document;
  const packed: Array<{ token: string; base64: string; mime: string }> = [];
  if (interactive) {
    doc = parseHtml(sourceText());
    for (const item of htmlResources(doc)) {
      const value = resource(item.path);
      // Fatal decoding prevents a partially valid resource package from running.
      utf8(value.base64);
      const token = "dsh-viewer-resource-" + packed.length + "-offline";
      item.node.setAttribute(item.attribute, token);
      packed.push({ token, base64: value.base64, mime: item.mime });
    }
  } else {
    const clean = DOMPurify.sanitize(sourceText(), {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ["script", "base", "link", "meta", "iframe", "frame", "object", "embed", "animate", "animatemotion", "animatetransform", "set"],
      FORBID_ATTR: ["href", "xlink:href", "shadowrootmode", "shadowrootdelegatesfocus"],
    });
    doc = parseHtml(clean);
  }
  const iframe = element("iframe", "html-frame");
  iframe.title = input.name;
  iframe.setAttribute("sandbox", interactive ? "allow-scripts" : "");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  const documentHtml = frameDocument(doc, interactive);
  if (interactive) {
    // Blob resources must be created INSIDE the opaque iframe, not in the parent's origin.
    // This bootstrap receives document bytes only: no nonce, RPC function or native capability.
    const bootstrap = `setTimeout(()=>{let html=${inlineJson(documentHtml)};const assets=${inlineJson(packed)};for(const asset of assets){const data=Uint8Array.from(atob(asset.base64),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([data],{type:asset.mime}));html=html.split(asset.token).join(url)}document.open();document.write(html);document.close()},0)`;
    iframe.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + INTERACTIVE_CSP + '"></head><body><script>' + bootstrap + '<' + '/script></body></html>';
  } else iframe.srcdoc = documentHtml;
  root.replaceChildren(iframe);
  // Do not attach any message listener: iframe messages can never become native messages.
}
function renderMarkdown(): void {
  const clean = DOMPurify.sanitize(marked.parse(sourceText(), { async: false }) as string, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "video", "audio", "svg", "math"],
    FORBID_ATTR: ["srcset", "style", "target"],
  });
  const article = element("article", "markdown");
  article.innerHTML = clean;
  for (const img of article.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    const path = normalizeResourcePath(src);
    if (path) {
      // A missing local image must not discard the rest of the document.
      const value = Object.prototype.hasOwnProperty.call(input.resources ?? {}, path) ? input.resources?.[path] : undefined;
      if (!value) {
        img.replaceWith(element("span", "image-alt", img.alt || "图片未加载"));
        continue;
      }
      if (!/^image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i.test(value.mime)) throw new Error("Markdown 图片类型不受支持");
      img.src = blobUrl(bytes(value.base64), value.mime);
    } else if (!/^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[a-z\d+/=\s]+$/i.test(src)) {
      img.replaceWith(element("span", "image-alt", img.alt || "外部图片未加载"));
    }
  }
  for (const link of article.querySelectorAll("a")) { link.removeAttribute("href"); link.removeAttribute("target"); }
  for (const code of article.querySelectorAll("pre code")) {
    const language = /language-([\w-]+)/.exec(code.className)?.[1];
    const grammar = language ? Prism.languages[language] : undefined;
    if (grammar) code.innerHTML = Prism.highlight(code.textContent ?? "", grammar, language!);
  }
  root.replaceChildren(article);
}
const CODE_LANGUAGES: Record<string, string> = {
  html: "markup", htm: "markup", xml: "markup", svg: "markup", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx", json: "json", css: "css", py: "python", sh: "bash", bash: "bash", ps1: "powershell", yaml: "yaml", yml: "yaml", sql: "sql", java: "java", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", go: "go", rs: "rust", kt: "kotlin", md: "markdown",
};
function renderCode(): void {
  const content = sourceText();
  const language = CODE_LANGUAGES[input.name.split(".").pop()?.toLowerCase() ?? ""] ?? "plain";
  const grammar = Prism.languages[language];
  const toolbar = element("div", "toolbar");
  toolbar.append(element("span", "", language.toUpperCase()));
  const toggle = element("button", "", "自动换行");
  toolbar.append(toggle);
  const view = element("div", "code-view");
  const numbers = element("pre", "line-numbers");
  numbers.setAttribute("aria-hidden", "true");
  numbers.textContent = Array.from({ length: content.split("\n").length }, (_, index) => String(index + 1)).join("\n");
  const pre = element("pre", "source-code");
  const code = element("code");
  if (grammar) code.innerHTML = Prism.highlight(content, grammar, language); else code.textContent = content;
  pre.append(code);
  view.append(numbers, pre);
  toggle.onclick = () => { pre.classList.toggle("wrap"); numbers.hidden = pre.classList.contains("wrap"); toggle.textContent = numbers.hidden ? "不换行" : "自动换行"; };
  root.replaceChildren(toolbar, view);
}
function zoomControls(
  viewport: HTMLElement,
  target: () => { node: HTMLElement; width: number } | undefined,
  onChange: (scale: number | null) => void,
) {
  root.classList.add("zoomable");
  const toolbar = element("div", "toolbar zoom");
  const label = element("output", "", "—");
  label.setAttribute("aria-live", "polite");
  const button = (name: string, path: string) => {
    const node = element("button");
    node.setAttribute("aria-label", name);
    node.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    return node;
  };
  const minus = button("缩小", "M5 12h14");
  const plus = button("放大", "M5 12h14M12 5v14");
  const fit = button("适应宽度", "M4 8V5h5m6 0h5v3M4 16v3h5m6 0h5v-3M3 12h18");
  fit.append("适宽");
  const refresh = () => {
    const item = target();
    const scale = item?.width ? item.node.getBoundingClientRect().width / item.width : 0;
    const percent = scale * 100;
    label.textContent = scale ? `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%` : "—";
    minus.disabled = !scale || scale <= 0.0101;
    plus.disabled = !scale || scale >= 3.999;
    fit.disabled = !scale;
  };
  const update = (factor: number | null) => {
    const item = target();
    if (!item?.width) return;
    const before = item.node.getBoundingClientRect();
    if (!before.width || !before.height) return;
    const bounds = viewport.getBoundingClientRect();
    const x = bounds.left + viewport.clientWidth / 2;
    const y = bounds.top + viewport.clientHeight / 2;
    // Anchor the same part of the image or current PDF page across layout and redraw.
    const scale = before.width / item.width;
    onChange(factor === null ? null : factor > 1 ? Math.min(4, scale * factor) : Math.max(0.01, scale * factor));
    const after = item.node.getBoundingClientRect();
    viewport.scrollLeft += after.left + (x - before.left) * after.width / before.width - x;
    viewport.scrollTop += after.top + (y - before.top) * after.height / before.height - y;
    refresh();
  };
  fit.onclick = () => update(null);
  minus.onclick = () => update(0.8);
  plus.onclick = () => update(1.25);
  toolbar.append(minus, label, plus, fit);
  root.replaceChildren(viewport, toolbar);
  refresh();
  return refresh;
}
const IMAGE_MIMES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml" };
function renderImage(): void {
  const mime = IMAGE_MIMES[input.name.split(".").pop()?.toLowerCase() ?? ""];
  if (!mime) throw new Error("图片类型不受支持");
  const img = element("img", "preview-image");
  img.alt = input.name;
  img.onerror = () => fail(new Error("图片内容无效或此系统不支持该格式"));
  const viewport = element("div", "image-view");
  viewport.append(img);
  const refresh = zoomControls(viewport, () => ({ node: img, width: img.naturalWidth }), (scale) => {
    img.style.maxWidth = scale === null ? "100%" : "none";
    img.style.width = scale === null ? "auto" : img.naturalWidth * scale + "px";
  });
  const resize = new ResizeObserver(refresh);
  resize.observe(img);
  disposers.push(() => resize.disconnect());
  img.onload = refresh;
  img.src = blobUrl(input.base64 !== undefined ? bytes(input.base64) : sourceText(), mime);
}
async function renderPdf(): Promise<void> {
  const workerURL = blobUrl(window.__DSH_PDF_WORKER__, "text/javascript");
  pdfjs.GlobalWorkerOptions.workerSrc = workerURL;
  const assets = window.__DSH_PDF_ASSETS__;
  class OfflineBinaryDataFactory {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      const category = kind === "cMapUrl" ? "cmaps" : kind === "standardFontDataUrl" ? "standard_fonts" : kind === "wasmUrl" ? "wasm" : "";
      const encoded = assets?.[category + "/" + filename];
      if (!encoded) throw new Error("缺少离线 PDF 支持数据：" + filename);
      return bytes(encoded);
    }
  }
  const loading = pdfjs.getDocument({ data: bytes(input.base64 ?? ""), useSystemFonts: true, disableAutoFetch: true, disableStream: true, useWorkerFetch: false, BinaryDataFactory: OfflineBinaryDataFactory, cMapUrl: "offline:cmaps/", standardFontDataUrl: "offline:standard_fonts/", wasmUrl: "offline:wasm/", maxImageSize: VIEWER_LIMITS.pdfPagePixels });
  disposers.push(() => { void loading.destroy(); });
  const pdf = await loading.promise;
  const pages = element("div", "pdf-pages");
  let scale: number | null = null;
  let revision = 0;
  const visible = new Set<number>();
  const rendered = new Map<number, number>();
  const pending = new Map<number, { cancel(): void }>();
  const placeholders: HTMLElement[] = [];
  const sizes = new Map<number, { width: number; height: number }>();
  const fitWidth = () => Math.max(1, pages.clientWidth - 24);
  const currentPage = () => {
    const center = pages.getBoundingClientRect().top + pages.clientHeight / 2;
    let closest, distance = Infinity;
    for (const number of visible) {
      const node = placeholders[number - 1];
      const size = sizes.get(number);
      if (!node || !size) continue;
      const rect = node.getBoundingClientRect();
      const gap = Math.max(rect.top - center, center - rect.bottom, 0);
      if (gap < distance) { closest = { node, width: size.width }; distance = gap; }
    }
    return closest;
  };
  const layout = (next: number | null) => {
    scale = next;
    revision += 1;
    for (const task of pending.values()) task.cancel();
    const width = fitWidth();
    for (const [number, size] of sizes) {
      const placeholder = placeholders[number - 1]!;
      const factor = scale ?? width / size.width;
      placeholder.style.width = size.width * factor + "px";
      placeholder.style.height = size.height * factor + "px";
    }
    for (const page of visible) void draw(page);
  };
  const refresh = zoomControls(pages, currentPage, layout);
  pages.addEventListener("scroll", refresh, { passive: true });
  let renderQueue = Promise.resolve();
  const draw = (number: number): Promise<void> => {
    renderQueue = renderQueue.catch(() => undefined).then(async () => {
      if (rendered.get(number) === revision || !visible.has(number)) return;
      const ticket = revision;
      const page = await pdf.getPage(number);
      if (ticket !== revision || !visible.has(number)) return;
      const unit = page.getViewport({ scale: 96 / 72 });
      const viewport = page.getViewport({ scale: unit.scale * (scale ?? fitWidth() / unit.width) });
      const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(VIEWER_LIMITS.pdfPagePixels / (viewport.width * viewport.height)));
      const container = element("div", "pdf-page");
      container.style.width = viewport.width + "px";
      container.style.height = viewport.height + "px";
      container.style.setProperty("--total-scale-factor", String(viewport.scale));
      container.style.setProperty("--scale-round-x", "1px");
      container.style.setProperty("--scale-round-y", "1px");
      const canvas = element("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = viewport.width + "px";
      canvas.style.height = viewport.height + "px";
      container.append(canvas);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法创建 PDF 画布");
      const task = page.render({ canvas, canvasContext: context, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      pending.set(number, task);
      try {
        await task.promise;
        if (ticket !== revision) return;
        const text = element("div", "textLayer");
        container.append(text);
        try {
          const layer = new pdfjs.TextLayer({ textContentSource: await page.getTextContent(), container: text, viewport });
          await layer.render();
        } catch { text.remove(); }
        if (ticket !== revision || !visible.has(number)) return;
        const placeholder = placeholders[number - 1];
        if (placeholder) {
          sizes.set(number, { width: unit.width, height: unit.height });
          placeholder.style.width = viewport.width + "px";
          placeholder.style.height = viewport.height + "px";
          placeholder.replaceChildren(container);
          refresh();
        }
        rendered.set(number, ticket);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "RenderingCancelledException") throw error;
      } finally { pending.delete(number); }
    }).catch((error) => fail(error));
    return renderQueue;
  };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const number = Number((entry.target as HTMLElement).dataset.page);
      if (entry.isIntersecting) { visible.add(number); void draw(number); }
      else {
        visible.delete(number);
        pending.get(number)?.cancel();
        const placeholder = placeholders[number - 1];
        // Keep layout dimensions but release offscreen canvases and text DOM.
        const canvas = placeholder?.querySelector("canvas");
        if (canvas) {
          canvas.width = 1; canvas.height = 1;
          placeholder?.replaceChildren(element("div", "page-label", "第 " + number + " 页"));
          rendered.delete(number);
        }
      }
    }
  }, { rootMargin: "800px" });
  disposers.push(() => { observer.disconnect(); for (const task of pending.values()) task.cancel(); });
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const placeholder = element("section", "pdf-placeholder");
    placeholder.dataset.page = String(number);
    placeholder.setAttribute("aria-label", "第 " + number + " 页");
    placeholder.append(element("div", "page-label", "第 " + number + " / " + pdf.numPages + " 页"));
    placeholders.push(placeholder);
    pages.append(placeholder);
    observer.observe(placeholder);
  }
  let lastWidth = fitWidth();
  const resize = new ResizeObserver(() => {
    const width = fitWidth();
    if (scale === null && width !== lastWidth) layout(null);
    lastWidth = width;
    refresh();
  });
  resize.observe(pages);
  disposers.push(() => resize.disconnect());
}
function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value) { value -= 1; name = String.fromCharCode(65 + value % 26) + name; value = Math.floor(value / 26); }
  return name;
}
async function renderSpreadsheet(): Promise<void> {
  const worker = new Worker(blobUrl(window.__DSH_SPREADSHEET_WORKER__, "text/javascript"));
  disposers.push(() => worker.terminate());
  const result = await new Promise<{ sheets: SheetTable[]; formulaCount: number; missingResults: number }>((resolve, reject) => {
    const timeout = setTimeout(() => { worker.terminate(); reject(new Error("表格解析超过 15 秒，请用系统应用打开")); }, 15_000);
    worker.onmessage = (event) => { clearTimeout(timeout); worker.terminate(); event.data.ok ? resolve(event.data.value) : reject(new Error(event.data.message)); };
    worker.onerror = () => { clearTimeout(timeout); worker.terminate(); reject(new Error("表格解析失败")); };
    worker.postMessage({ data: input.base64 !== undefined ? bytes(input.base64) : new TextEncoder().encode(sourceText()), name: input.name });
  });
  const tabs = element("div", "sheet-tabs");
  const formula = element("div", "formula", "点击单元格查看源值与公式");
  const content = element("div", "sheet-content");
  const note = element("div", "sheet-note", "只读预览 · 图表、图片、条件格式及部分样式未显示。" + (result.formulaCount ? " 公式不重新计算，显示文件中已保存的结果。" : "") + (result.missingResults ? ` ${result.missingResults} 个公式没有保存结果。` : ""));
  const select = (sheet: SheetTable): void => {
    formula.textContent = "点击单元格查看源值与公式";
    const table = element("table", "sheet-table");
    const head = element("thead");
    const headers = element("tr");
    headers.append(element("th", "", ""));
    for (let col = 0; col < sheet.columns; col += 1) headers.append(element("th", "", columnName(col)));
    head.append(headers); table.append(head);
    const body = element("tbody");
    // Incremental rows keep large admitted workbooks from monopolizing the UI thread.
    let row = 0;
    const fill = (): void => {
      if (!table.isConnected && row > 0) return;
      const end = Math.min(sheet.rows, row + 100);
      const fragment = document.createDocumentFragment();
      for (; row < end; row += 1) {
        const tr = element("tr");
        tr.append(element("th", "", String(row + 1)));
        for (let col = 0; col < sheet.columns; col += 1) {
          const address = columnName(col) + (row + 1);
          const value = sheet.cells[address];
          const cell = element("td", "", value?.text ?? "");
          cell.tabIndex = 0;
          const pick = (): void => { content.querySelector("td.selected")?.classList.remove("selected"); cell.classList.add("selected"); formula.textContent = address + "  源值: " + (value?.value ?? "") + (value?.formula !== undefined ? "  公式: =" + value.formula : ""); };
          cell.onclick = pick; cell.onfocus = pick;
          tr.append(cell);
        }
        fragment.append(tr);
      }
      body.append(fragment);
      if (row < sheet.rows) requestAnimationFrame(fill);
    };
    table.append(body); content.replaceChildren(table); content.scrollTop = 0; content.scrollLeft = 0; fill();
    for (const tab of tabs.children) tab.classList.toggle("selected", tab.textContent === sheet.name);
  };
  for (const sheet of result.sheets) { const tab = element("button", "", sheet.name); tab.onclick = () => select(sheet); tabs.append(tab); }
  root.replaceChildren(tabs, formula, note, content);
  if (result.sheets[0]) select(result.sheets[0]); else throw new Error("工作簿没有工作表");
}

// Block default document navigation. Scripts execute only inside the sandboxed HTML frame.
document.addEventListener("click", (event) => { if ((event.target as Element | null)?.closest?.("a")) event.preventDefault(); }, true);
document.addEventListener("submit", (event) => event.preventDefault(), true);
window.addEventListener("pagehide", () => { for (const dispose of disposers.splice(0)) dispose(); }, { once: true });
async function start(): Promise<void> {
  validateViewerInput(input);
  if (viewerNeedsResourceDiscovery(input)) { discoverResources(); return; }
  switch (input.mode) {
    case "html": renderHtml(); break;
    case "markdown": renderMarkdown(); break;
    case "code": renderCode(); break;
    case "image": renderImage(); break;
    case "pdf": await renderPdf(); break;
    case "spreadsheet": await renderSpreadsheet(); break;
  }
}
void start().catch((error) => { fail(error); if (viewerNeedsResourceDiscovery(input)) notify({ type: "error", message: error instanceof Error ? error.message.slice(0, 2000) : "预览失败" }); });
