import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildBotComputerViewerHtml } from "../src/computer/viewer.ts";
import { buildViewerCommandScript } from "../src/computer/policy.ts";
import { buildViewerDocument } from "../src/preview/viewer/document.ts";
import { diagramDocument } from "../src/preview/viewer/diagram.ts";

const chrome = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const temp = await mkdtemp(path.join(os.tmpdir(), "dsh-viewer-smoke-"));
const documents = new Map();
const server = createServer((req, res) => {
  const html = documents.get(req.url);
  if (!html) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const processHandle = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-features=Translate,MediaRouter", "--remote-debugging-port=0", `--user-data-dir=${temp}`, "about:blank"], { stdio: "ignore" });
let ws;
let activeError;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const contexts = new Map();
let nextId = 1;
const calls = new Map();
const events = [];
const network = [];
const responses = [];
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timeout = setTimeout(() => { calls.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20_000);
    calls.set(id, { resolve, reject, timeout });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function evaluate(expression, context) {
  const contextId = typeof context === "number" ? context : context?.id;
  const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, context?.sessionId);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ": " + result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function until(expression, expected = (value) => !!value, timeout = 15_000) {
  const start = Date.now();
  for (;;) {
    const value = await evaluate(expression);
    if (expected(value)) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${expression}\n${JSON.stringify(events.slice(-8))}`);
    await delay(50);
  }
}
const nonce = "8c49215b-8e76-4882-a2e2-369cd290dcf1";
async function open(name, input) {
  contexts.clear(); events.length = 0; network.length = 0;
  const route = "/" + name;
  documents.set(route, buildViewerDocument({ nonce, name, ...input }));
  await call("Page.navigate", { url: base + route });
  await until("document.readyState === 'complete'");
}
function tinyPdf() {
  const stream = "BT /F1 24 Tf 30 120 Td (Offline PDF text) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let text = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((value, index) => { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${value}\nendobj\n`; });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text).toString("base64");
}
try {
  let port;
  for (let i = 0; i < 100; i += 1) {
    try { port = Number((await readFile(path.join(temp, "DevToolsActivePort"), "utf8")).split("\n")[0]); break; } catch { await delay(100); }
  }
  if (!port) throw new Error("Chrome did not start; set CHROME_PATH to a Chromium browser");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find((value) => value.type === "page");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  ws.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(String(data));
    if (frame.id) {
      const entry = calls.get(frame.id); if (!entry) return;
      clearTimeout(entry.timeout); calls.delete(frame.id);
      frame.error ? entry.reject(new Error(JSON.stringify(frame.error))) : entry.resolve(frame.result);
    } else {
      if (frame.method === "Target.attachedToTarget") {
        void call("Runtime.enable", {}, frame.params.sessionId).catch(() => undefined);
        void call("Network.enable", {}, frame.params.sessionId).catch(() => undefined);
        void call("Log.enable", {}, frame.params.sessionId).catch(() => undefined);
        void call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, frame.params.sessionId).catch(() => undefined);
      }
      if (frame.method === "Runtime.executionContextCreated") contexts.set(`${frame.sessionId ?? "root"}:${frame.params.context.id}`, { ...frame.params.context, sessionId: frame.sessionId });
      if (frame.method === "Runtime.executionContextDestroyed") contexts.delete(`${frame.sessionId ?? "root"}:${frame.params.executionContextId}`);
      if (frame.method === "Runtime.exceptionThrown" || frame.method === "Log.entryAdded") events.push(frame);
      if (frame.method === "Network.requestWillBeSent") network.push(frame.params.request.url);
      if (frame.method === "Network.responseReceived") responses.push(frame.params.response.url);
    }
  });
  await call("Page.enable"); await call("Runtime.enable"); await call("Log.enable"); await call("Network.enable");
  await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await call("Page.addScriptToEvaluateOnNewDocument", { source: "if(window===window.top){window.__messages=[];window.ReactNativeWebView={postMessage:s=>window.__messages.push(JSON.parse(s))}}" });

  await open("static.html", { mode: "html", content: '<h1>Static HTML</h1><script>parent.document.body.dataset.escaped="bad"</script><img src="https://example.invalid/leak"><a href="https://example.invalid/nav">link</a>' });
  await until("!!document.querySelector('iframe')");
  assert.equal(await evaluate("document.querySelector('iframe').getAttribute('sandbox')"), "");
  assert.equal(await evaluate("document.querySelector('iframe').srcdoc.includes('<script>')"), false);
  assert.equal(await evaluate("document.body.dataset.escaped"), undefined);
  assert.deepEqual(await evaluate("window.__messages"), []);
  console.log("PASS static HTML sanitization / sandbox / no resource requests");

  await open("text-only.html", { mode: "html", interactive: true, textOnly: true,
    content: '<h1>本次变更</h1><p>选中 &lt;文字&gt;</p><script src="./app.js"></script><script>alert(1)</script><span hidden>hidden</span><img src="https://example.invalid/leak">' });
  await until("!!document.querySelector('article')");
  assert.equal(await evaluate("document.querySelector('article').childElementCount"), 0);
  assert.equal(await evaluate("window.getSelection().selectAllChildren(document.querySelector('article')); window.getSelection().toString()"), "本次变更\n选中 <文字>");
  assert.deepEqual(await evaluate("window.__messages"), []);
  assert.ok(!network.some(url => url.includes("example.invalid")));
  console.log("PASS HTML text selection / no untrusted elements / no resource discovery");

  const html = '<h1>Interactive HTML</h1><script src="./assets/app.js?x=1"></script><link rel="stylesheet" href="./assets/app.css">';
  await open("discover.html", { mode: "html", content: html, interactive: true });
  const messages = await until("window.__messages", (value) => value?.length);
  assert.deepEqual(messages, [{ type: "resource-list", nonce, paths: ["assets/app.js", "assets/app.css"] }]);
  assert.equal(await evaluate("document.querySelectorAll('iframe').length"), 0);
  console.log("PASS nonce-authenticated one-shot resource discovery without untrusted frame");

  const script = 'document.body.dataset.ran="yes";try{parent.document.body.dataset.escaped="bad"}catch{document.body.dataset.blocked="yes"}window.parent.postMessage({type:"resource-list",paths:["secret"]},"*");';
  await open("interactive.html", { mode: "html", content: html, interactive: true, resources: { "assets/app.js": { base64: Buffer.from(script).toString("base64"), mime: "text/javascript" }, "assets/app.css": { base64: Buffer.from("h1{color:rgb(1,2,3)}").toString("base64"), mime: "text/css" } } });
  await until("!!document.querySelector('iframe')");
  assert.equal(await evaluate("document.querySelector('iframe').getAttribute('sandbox')"), "allow-scripts");
  let child;
  for (let i = 0; i < 100; i += 1) {
    const tree = await call("Page.getFrameTree");
    const rootId = tree.frameTree.frame.id;
    child = [...contexts.values()].find((context) => context.auxData?.frameId !== rootId && context.auxData?.isDefault);
    if (child && await evaluate("document.body?.dataset.ran", child) === "yes") break;
    await delay(50);
  }
  assert.ok(child, "iframe execution context created");
  assert.equal(await evaluate("document.body.dataset.ran", child), "yes");
  assert.equal(await evaluate("document.body.dataset.blocked", child), "yes");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('h1')).color", child), "rgb(1, 2, 3)");
  assert.equal(await evaluate("typeof window.ReactNativeWebView", child), "undefined");
  assert.equal(await evaluate("document.documentElement.outerHTML.includes('" + nonce + "')", child), false);
  assert.equal(await evaluate("document.body.dataset.escaped"), undefined);
  assert.deepEqual(await evaluate("window.__messages"), []);
  console.log("PASS interactive local JS/CSS / opaque origin / no nonce or native bridge / ignored iframe messages");

  await open("readme.md", { mode: "markdown", content: '# Title\n\n**bold**\n\n![local](images/test.svg)\n\n<script>alert(1)</script>', resources: { "images/test.svg": { base64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="green"/></svg>').toString("base64"), mime: "image/svg+xml" } } });
  await until("document.querySelector('.markdown img')?.naturalWidth > 0");
  assert.equal(await evaluate("document.querySelector('.markdown h1').textContent"), "Title");
  assert.equal(await evaluate("document.querySelector('.markdown strong').textContent"), "bold");
  assert.equal(await evaluate("document.querySelector('.markdown script')"), null);
  console.log("PASS Markdown formatting / local SVG image / script sanitization");

  await open("missing.md", { mode: "markdown", content: "# Kept\n\n![diagram](images/missing.png)", resources: {} });
  await until("document.querySelector('.markdown .image-alt')?.textContent === 'diagram'");
  assert.equal(await evaluate("document.querySelector('.markdown h1').textContent"), "Kept");
  assert.equal(await evaluate("document.querySelector('.error')"), null);
  console.log("PASS Markdown keeps the document when a local image is missing");

  await open("sample.ts", { mode: "code", content: 'const x: string = "<script>unsafe</script>";\nconsole.log(x);' });
  await until("!!document.querySelector('.token.keyword')");
  assert.equal(await evaluate("document.querySelector('.line-numbers').textContent"), "1\n2");
  assert.equal(await evaluate("document.querySelector('.source-code code').textContent"), 'const x: string = "<script>unsafe</script>";\nconsole.log(x);');
  console.log("PASS Prism code highlighting / line numbers / literal source");

  await open("image.svg", { mode: "image", content: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><script>parent.document.body.dataset.escaped="bad"</script><rect width="40" height="30" fill="green"/></svg>' });
  await until("document.querySelector('.preview-image')?.naturalWidth === 40");
  assert.equal(await evaluate("document.body.dataset.escaped"), undefined);
  await evaluate("document.querySelectorAll('.zoom button')[1].click()");
  assert.equal(await evaluate("document.querySelector('.preview-image').style.width"), "50px");
  console.log("PASS SVG image context / inert scripts / zoom");

  await call("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await open("wide.svg", { mode: "image", content: '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1200"/>' });
  await until("document.querySelector('.zoom output')?.textContent === '15%'");
  const clickZoom = name => evaluate(`document.querySelector('.zoom button[aria-label="${name}"]').click()`);
  const imageWidth = () => evaluate("document.querySelector('.preview-image').getBoundingClientRect().width");
  const fitted = await imageWidth();
  await clickZoom("缩小");
  assert.ok(Math.abs(await imageWidth() - fitted * .8) < 1);
  await clickZoom("适应宽度");
  assert.equal(await imageWidth(), fitted);
  for (let i = 0; i < 8; ++i) await clickZoom("放大");
  await evaluate("document.querySelector('.image-view').scrollTo(150,225)");
  const imageFocus = () => evaluate(`(() => {
    const box = document.querySelector('.image-view'), rect = document.querySelector('.preview-image').getBoundingClientRect();
    return [(box.clientWidth / 2 - rect.left) / rect.width, (box.clientHeight / 2 - rect.top) / rect.height];
  })()`);
  const focus = await imageFocus();
  await clickZoom("放大");
  assert.ok((await imageFocus()).every((coord, index) => Math.abs(focus[index] - coord) < .002));
  assert.equal(await evaluate("document.querySelector('.zoom').scrollWidth <= innerWidth && [...document.querySelectorAll('.zoom button')].every(b=>b.clientHeight>=44 && b.clientWidth>=44)"), true);
  console.log("PASS narrow image / zoom out below fit / preserve panned focus / accessible controls");

  const stripModern = "delete Promise.withResolvers;delete Promise.try;delete Map.prototype.getOrInsertComputed;delete Map.prototype.getOrInsert;delete WeakMap.prototype.getOrInsertComputed;delete WeakMap.prototype.getOrInsert;delete Uint8Array.fromBase64;delete Uint8Array.prototype.setFromBase64;delete Uint8Array.prototype.toBase64;";
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `if(location.pathname==='/document.pdf'){${stripModern}window.__legacyTest=true;const NativeWorker=window.Worker;window.Worker=class extends NativeWorker{constructor(url,options){const source=${JSON.stringify(stripModern)}+window.__DSH_PDF_WORKER__;super(URL.createObjectURL(new Blob([source],{type:'text/javascript'})),options)}}}` });
  await open("document.pdf", { mode: "pdf", base64: tinyPdf() });
  await until("document.querySelector('.pdf-page canvas')?.width > 0", undefined, 20_000);
  await until("document.querySelector('.textLayer')?.textContent.includes('Offline PDF text')", undefined, 20_000);
  assert.equal(await evaluate("document.querySelectorAll('.pdf-page').length"), 1);
  assert.equal(await evaluate("window.__legacyTest"), true);
  assert.equal(await evaluate("typeof Promise.withResolvers"), "function");
  assert.equal(await evaluate("typeof Map.prototype.getOrInsertComputed"), "function");
  const pageWidth = await evaluate("document.querySelector('.pdf-page').getBoundingClientRect().width");
  assert.equal(await evaluate("document.querySelector('.zoom output').textContent"), `${Math.round(pageWidth / 4)}%`);
  await clickZoom("缩小");
  await until(`Math.abs(document.querySelector('.pdf-page')?.getBoundingClientRect().width - ${pageWidth * .8}) < 1`);
  await clickZoom("适应宽度");
  await clickZoom("放大");
  await until(`Math.abs(document.querySelector('.pdf-page')?.getBoundingClientRect().width - ${pageWidth * 1.25}) < 1`);
  await evaluate("document.querySelector('.pdf-pages').scrollLeft = 0");
  assert.ok(await evaluate("document.querySelector('.pdf-page').getBoundingClientRect().left >= 0"));
  await call("Emulation.clearDeviceMetricsOverride");
  console.log("PASS PDF.js legacy worker / missing modern APIs restored / offline fonts / canvas / selectable text / zoom");

  await open("data.csv", { mode: "spreadsheet", content: '001,"=SUM(A1:A2)","a,b"\n2,3,4' });
  await until("document.querySelectorAll('.sheet-table td').length === 6");
  assert.equal(await evaluate("document.querySelector('.sheet-table td').textContent"), "001");
  await evaluate("document.querySelectorAll('.sheet-table td')[1].click()");
  assert.match(await evaluate("document.querySelector('.formula').textContent"), /=SUM\(A1:A2\)/);
  console.log("PASS CSV worker / literal leading zero and formula-like values / source value bar");

  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[7, "001"]]); sheet.C1 = { t: "n", v: 14, f: "A1*2" }; sheet["!ref"] = "A1:C1";
  XLSX.utils.book_append_sheet(book, sheet, "Sheet one"); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["second"]]), "Sheet two");
  await open("workbook.xlsx", { mode: "spreadsheet", base64: XLSX.write(book, { type: "buffer", bookType: "xlsx" }).toString("base64") });
  await until("document.querySelectorAll('.sheet-tabs button').length === 2");
  await until("document.querySelectorAll('.sheet-table td').length === 3");
  await evaluate("document.querySelectorAll('.sheet-table td')[2].click()");
  assert.match(await evaluate("document.querySelector('.formula').textContent"), /源值: 14.*公式: =A1\*2/);
  await evaluate("document.querySelectorAll('.sheet-tabs button')[1].click()");
  await until("document.querySelector('.sheet-table td')?.textContent === 'second'");
  console.log("PASS XLSX saved formulas / worksheet switching / read-only cell values");

  await call("Page.addScriptToEvaluateOnNewDocument", { source: "if(location.pathname==='/timeout.csv'){window.Worker=class{postMessage(){}terminate(){window.__workerTerminated=true}}}" });
  await open("timeout.csv", { mode: "spreadsheet", content: "a,b" });
  await until("document.querySelector('.error')?.textContent.includes('15 秒')", undefined, 20_000);
  assert.equal(await evaluate("window.__workerTerminated"), true);
  console.log("PASS spreadsheet worker deadline / worker termination / visible failure");

  for (const [name, code] of Object.entries({
    flow: 'graph TD\n A[你好] --> B', sequence: 'sequenceDiagram\n A->>B: </script><script>window.bad=1</script>',
    chart: 'xychart-beta\n x-axis [A,B]\n y-axis 0 --> 10\n bar [3,8]',
  })) {
    documents.set('/' + name, diagramDocument(code, nonce));
    await call('Page.navigate', { url: base + '/' + name });
    await until(`location.pathname === '/${name}' && document.images[0]?.naturalWidth > 0`);
    assert.equal(await evaluate('!!window.bad || !!document.querySelector("svg")'), false);
    assert.equal(await evaluate('document.images[0].clientWidth === innerWidth'), true);
    await evaluate(`window.originalDiagram = document.images[0];
      const touch = (type, x) => document.dispatchEvent(Object.assign(new Event(type), { touches: [{clientX:10,clientY:30}, {clientX:x,clientY:30}] }));
      touch('touchstart', 110); touch('touchmove', 210);`);
    assert.equal(await evaluate('document.images[0].clientWidth === innerWidth * 2'), true);
    await evaluate('window.fitDiagram()');
    assert.equal(await evaluate('document.images[0] === window.originalDiagram && document.images[0].clientWidth === innerWidth'), true);
  }
  console.log('PASS isolated Mermaid flow, sequence and chart images');
  // The real desktop viewer decodes one synthetic frame. No socket or native bridge leaves the fixture.
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `if (location.pathname === '/control') {
    window.sent = [];
    window.WebSocket = class { constructor() { window.stream = this; this.readyState = 1; } send(data) { sent.push(JSON.parse(data)); } };
  }` });
  await call("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  documents.set('/control', buildBotComputerViewerHtml({ width: 1280, height: 800, initialControlMode: "idle", initialInputMode: "direct", initialInputLocked: true }));
  await call('Page.navigate', { url: base + '/control' });
  await until("location.pathname === '/control' && !!window.stream?.onmessage");
  await evaluate(`(async () => {
    window.touch = (type, ...points) => document.getElementById('stage').dispatchEvent(Object.assign(new Event(type), {
      touches: points.map(([clientX,clientY]) => ({clientX, clientY})) }));
    window.tap = point => { touch('touchstart', point); touch('touchend'); };
    stream.onmessage({data:JSON.stringify({t:'ready',mode:'human_takeover'})});
    const frame = document.createElement('canvas'); frame.width = 1280; frame.height = 800;
    const jpeg = await new Promise(resolve => frame.toBlob(resolve,'image/jpeg'));
    const header = new DataView(new ArrayBuffer(17)); header.setUint8(0,1); header.setUint16(13,1280); header.setUint16(15,800);
    stream.onmessage({data: await new Blob([header,jpeg]).arrayBuffer()});
  })()`);
  await until("document.getElementById('hint').classList.contains('hidden')");
  await evaluate('tap([80,300])');
  assert.deepEqual(await evaluate('sent'), []);
  await evaluate(buildViewerCommandScript({ t: "setInputLocked", locked: false }));
  await evaluate('tap([80,50]);tap([80,300])');
  assert.deepEqual(await evaluate('sent'), [{ t: "mouse", action: "click", x: 320, y: 320, button: "left" }]);
  const cursorCenter = `(() => {const r=document.getElementById('cursor').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`;
  assert.deepEqual(await evaluate(cursorCenter), [80, 300]);
  await evaluate("touch('touchstart',[70,320],[170,320]);touch('touchmove',[20,320],[220,320]);touch('touchend');tap([200,360])");
  assert.deepEqual(await evaluate(cursorCenter), [200, 360]);
  assert.deepEqual(await evaluate('sent.at(-1)'), { t: "mouse", action: "click", x: 640, y: 480, button: "left" });
  await evaluate("touch('touchstart',[210,355])");
  await evaluate(buildViewerCommandScript({ t: "setInputLocked", locked: true }));
  await evaluate("stream.onmessage({data:JSON.stringify({t:'state',mode:'human_takeover'})});touch('touchend');tap([200,360])");
  assert.equal(await evaluate('sent.length'), 2);
  assert.equal(await evaluate("document.getElementById('cursor').style.display"), "none");
  await evaluate(buildViewerCommandScript({ t: "resetView" }));
  await evaluate(buildViewerCommandScript({ t: "setInputLocked", locked: false }));
  for (const [width, height] of [[360,640], [640,360]]) {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    await until(`document.getElementById('screen').clientWidth === ${Math.min(width, height * 1.6)}`);
    for (const [u,v] of [[0,0],[.999,0],[.999,.999],[0,.999],[.5,.5]]) {
      const point = await evaluate(`(() => { const r = document.getElementById('screen').getBoundingClientRect();
        const p = [r.left + r.width * ${u}, r.top + r.height * ${v}]; tap(p); return p; })()`);
      const actual = await evaluate(cursorCenter);
      assert.ok(actual.every((n,index) => Math.abs(n-point[index]) < 0.6));
      assert.equal(await evaluate("sent.at(-1).x"), Math.round(1280 * u));
      assert.equal(await evaluate("sent.at(-1).y"), Math.round(800 * v));
    }
  }
  await evaluate(buildViewerCommandScript({ t: "setInputMode", inputMode: "trackpad" }));
  await evaluate("touch('touchstart',[150,170]);touch('touchmove',[180,200]);touch('touchend')");
  assert.equal(await evaluate("sent.at(-1).action"), "move");
  assert.ok(await evaluate(`(() => { const r = document.getElementById('screen').getBoundingClientRect();
    const [x,y] = ${cursorCenter}; const packet = sent.at(-1);
    return Math.abs(x - r.left - packet.x / 1280 * r.width) < .1 && Math.abs(y - r.top - packet.y / 800 * r.height) < .1;
  })()`));
  console.log('PASS offline simulated stream / letterbox rejection / direct tap and pinched cursor / handover lock');
  assert.equal(responses.some((url) => /^https?:/.test(url) && !url.startsWith(base)), false, "viewer loaded an external HTTP response");
  console.log("All offline viewer browser smoke scenarios passed.");
} catch (error) {
  activeError = error;
  console.error("Viewer smoke failed:", error);
  if (ws?.readyState === WebSocket.OPEN) {
    try { console.error("Viewer error:", await evaluate("document.querySelector('.error')?.textContent")); console.error("Browser events:", JSON.stringify(events.slice(-8))); } catch {}
  }
  process.exitCode = 1;
} finally {
  if (ws?.readyState === WebSocket.OPEN) { try { await call("Browser.close"); } catch {} }
  ws?.close();
  processHandle.kill();
  for (const entry of calls.values()) { clearTimeout(entry.timeout); entry.reject(new Error("browser closed")); }
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
  // Only remove the exact mkdtemp directory created by this script.
  if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith("dsh-viewer-smoke-")) await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
}
