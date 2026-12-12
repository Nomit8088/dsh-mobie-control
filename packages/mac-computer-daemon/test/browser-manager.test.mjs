import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile, symlink, access, truncate } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { chromium } from "playwright-core";

const modulePath = name => process.env.CETUS_BROWSER_TEST_SRC === "1" ? `../src/browser-${name}.ts` : `../lib/browser-${name}.js`;
const { BrowserManager } = await import(modulePath("manager"));
const { browserUrl, publicAddress, pinnedAddress, startBrowserProxy } = await import(modulePath("egress"));
const { ownerKey, prepareFiles } = await import(modulePath("files"));
const { authorize, approvalReason } = await import(modulePath("page"));
const human = { accountId: "user", botId: "bot" };
const owner = { ...human, threadId: "one" };
const other = { ...human, threadId: "two" };

async function setup(t) {
  const rootDir = await mkdtemp(join(tmpdir(), "cetus-browser-test-"));
  const manager = new BrowserManager({ rootDir, width: 1280, height: 800 });
  t.after(async () => {
    await manager.close();
    assert.equal(dirname(rootDir), dirname(join(tmpdir(), "test")));
    assert.ok(rootDir.startsWith(join(tmpdir(), "cetus-browser-test-")));
    await rm(rootDir, { recursive: true, force: true });
  });
  return { manager, rootDir };
}

test("browser egress: reject internal schemes, LAN, mixed DNS and nonstandard ports", async () => {
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/plain,hi", "chrome://settings", "http://127.1/",
    "http://localhost", "http://foo.local/", "https://user:pw@example.com", "https://host.ts.net/", "https://example.com:8443/"]) {
    assert.equal(browserUrl(url), null, url);
  }
  for (const ip of ["0.0.0.0", "192.168.1.1", "10.0.0.2", "172.16.1.1", "100.80.0.1", "169.254.169.254", "::1", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1", "2002:7f00::1"]) {
    assert.equal(publicAddress(ip), false, ip);
  }
  assert.ok(publicAddress("2606:4700:4700::1111"));
  assert.equal(await pinnedAddress("example.com", async () => [{ address: "1.1.1.1" }]), "1.1.1.1");
  await assert.rejects(pinnedAddress("example.com", async () => [{ address: "1.1.1.1" }, { address: "::1" }]));
});

test("browser proxy: authenticates HTTP and CONNECT before DNS; refuses private answers", async t => {
  let resolutions = 0;
  const server = await startBrowserProxy(async () => { resolutions++; return [{ address: "127.0.0.1" }]; });
  t.after(() => server.close());
  const { username, password } = server.proxy;
  function probe(method, auth) {
    return new Promise((ok, fail) => {
      const req = request(server.proxy.server, { method, agent: false,
        path: method === "CONNECT" ? "example.com:443" : "http://example.com/",
        headers: auth ? { "Proxy-Authorization": `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` } : {},
      });
      req.on("response", res => { res.resume(); ok(res.statusCode); });
      req.on("connect", (res, socket) => { socket.destroy(); ok(res.statusCode); });
      req.on("error", fail).end();
    });
  }
  for (const method of ["GET", "CONNECT"]) assert.equal(await probe(method, false), 407);
  assert.equal(resolutions, 0);
  for (const method of ["GET", "CONNECT"]) assert.equal(await probe(method, true), 403);
  assert.equal(resolutions, 2);
});

test("browser files: persistent settings, confinement, quota and scoped clear", async t => {
  const { rootDir } = await setup(t);
  const key = ownerKey(owner);
  assert.notEqual(key, ownerKey({ ...owner, accountId: "../else" }));
  const files = await prepareFiles(rootDir, key);
  assert.equal(files.autoDownload, true);
  await files.configure(false, 15);
  assert.equal((await prepareFiles(rootDir, key)).autoDownload, false);
  await assert.rejects(files.configure(true, 121));
  await writeFile(join(files.uploadsDir, "ok.txt"), "ok");
  assert.equal((await files.upload("ok.txt")).buffer.toString(), "ok");
  await symlink(join(files.uploadsDir, "ok.txt"), join(files.uploadsDir, "link.txt"));
  for (const path of ["../ok.txt", "link.txt", "/tmp/x.txt", "bad.sh", ".private.txt"]) await assert.rejects(files.upload(path));
  await writeFile(join(files.profile, "cookie"), "ok");
  await files.clear();
  await assert.rejects(access(join(files.profile, "cookie")));
  await access(join(files.uploadsDir, "ok.txt"));
  const large = join(files.downloadsDir, "large.txt");
  await writeFile(large, "");
  await truncate(large, 512 * 1024 * 1024);
  await assert.rejects(files.download("https://example.com/test.txt", "test.txt", ""), /quota/);
});

test("browser approvals: bind target, page revision and exact input, consume once", () => {
  const tab = { page: { url: () => "https://example.com/login" }, revision: 1 };
  const input = { action: "click", ref: "e2" };
  const target = { tag: "button", name: "提交" };
  const reason = approvalReason(input, target, true);
  const approved = { ...input, approved: true };
  assert.equal(authorize(tab, input, reason, target).approvalRequired, true);
  assert.throws(() => authorize(tab, approved, reason, { ...target, name: "付款" }));
  authorize(tab, input, reason, target);
  tab.revision++;
  assert.throws(() => authorize(tab, approved, reason, target));
  authorize(tab, input, reason, target);
  assert.equal(authorize(tab, approved, reason, target), undefined);
  assert.throws(() => authorize(tab, approved, reason, target));
  assert.ok(approvalReason({ action: "upload" }, undefined, true));
  assert.ok(approvalReason({ action: "download" }, undefined, false));
});

function mockChrome(t) {
  const events = [];
  t.mock.method(chromium, "launchPersistentContext", async (profile, options) => {
    assert.ok(options.headless && options.chromiumSandbox && !options.acceptDownloads);
    assert.equal(options.channel, "chrome");
    const context = new EventEmitter();
    const live = new Set();
    Object.assign(context, {
      setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, route() {}, pages: () => [...live],
      newCDPSession: () => ({ send() {}, detach() {} }),
      newPage() {
        const page = new EventEmitter();
        live.add(page);
        Object.assign(page, {
          url: () => "about:blank", title: () => Promise.resolve(""), isClosed: () => !live.has(page),
          screenshot: () => Buffer.from("fake"), keyboard: { insertText: text => events.push(text) },
          close() { live.delete(page); page.emit("close"); },
        });
        return page;
      },
      close() { for (const page of live) page.close(); context.emit("close"); },
    });
    return context;
  });
  return events;
}

test("browser manager: thread ownership, takeover cancellation, revocation and stale phone input", async t => {
  const events = mockChrome(t);
  const { manager } = await setup(t);
  const a = await manager.run(owner, { action: "new_tab" });
  const b = await manager.run(other, { action: "new_tab" });
  assert.notEqual(a.tabId, b.tabId);
  assert.equal((await manager.run(owner, { action: "tabs" })).tabs.length, 1);
  assert.equal((await manager.run(human, { action: "status" })).tabs.length, 2);
  await assert.rejects(manager.run(owner, { action: "switch_tab", tabId: b.tabId }));
  await assert.rejects(manager.run(owner, { action: "open", url: "file:///etc/passwd" }));
  const controller = new AbortController();
  const task = manager.run(owner, { action: "wait", waitMs: 20_000 }, controller.signal);
  await new Promise(ok => setImmediate(ok));
  const stale = new AbortController();
  const key = manager.keyboard(human, { action: "type", text: "stale" }, stale.signal);
  stale.abort();
  controller.abort("takeover");
  await Promise.all([assert.rejects(task), assert.rejects(key)]);
  assert.equal((await manager.run(human, { action: "status" })).activeTabId, a.tabId);
  await manager.keyboard(human, { action: "type", text: "user" });
  assert.deepEqual(events, ["user"]);
  assert.equal((await manager.frame(human)).width, 1280);
  await manager.close(human);
  assert.equal((await manager.run(human, { action: "status" })).tabs.length, 0);
});

test("browser manager: offline real headless Chrome with isolated persistent profile", {
  skip: process.env.CETUS_TEST_REAL_CHROME !== "1", timeout: 60_000,
}, async t => {
  const launch = chromium.launchPersistentContext.bind(chromium);
  t.mock.method(chromium, "launchPersistentContext", async (...args) => {
    const context = await launch(...args);
    await context.route("**/*", route => route.request().url() === "https://example.com/fixture"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: `<html><body><input placeholder="query"><button onclick="document.title='sent'">Submit</button><span id="state"></span><script>document.getElementById('state').textContent = localStorage.visits || 'new'; localStorage.visits='returning';</script></body></html>` })
      : route.abort());
    return context;
  });
  const { manager } = await setup(t);
  const open = { action: "open", url: "https://example.com/fixture" };
  const a = await manager.run(owner, open);
  const snap = await manager.run(owner, { action: "snapshot" });
  assert.match(snap.text, /new/);
  await manager.run(owner, { action: "fill", ref: snap.elements[0].ref, text: "hello" });
  const click = { action: "click", ref: snap.elements[1].ref };
  assert.equal((await manager.run(owner, click)).label, "Submit");
  assert.equal((await manager.run(owner, { ...click, approved: true })).title, "sent");
  assert.equal((await manager.frame(human)).jpeg.readUInt16BE(0), 0xffd8);
  await manager.run(owner, { action: "close_tab", tabId: a.tabId });
  await manager.run(owner, open);
  await manager.run(human, { action: "restart" });
  await manager.run(owner, open);
  assert.match((await manager.run(owner, { action: "snapshot" })).text, /returning/);
  await manager.run(human, { action: "clear" });
  await manager.run(owner, open);
  assert.match((await manager.run(owner, { action: "snapshot" })).text, /new/);
});
