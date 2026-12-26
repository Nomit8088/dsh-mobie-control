import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile, symlink, access, truncate } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { parseMacBrowserEvidence } from "@dsh-mobile/protocol";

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

const issues = "https://gitlab.com/team/sub/project/-/issues";
const projectHash = createHash("sha256").update(new URL(issues).pathname).digest("hex");
test("browser approvals: proof is private, single-use and bound to the exact live action", () => {
  const tab = { id: randomUUID(), thread: "thread", page: { url: () => issues }, revision: 1 };
  const input = { action: "click", ref: "e3" };
  const issue = { ...input, project: "team/sub/project", projectHash, origin: "https://gitlab.com", field: "page",
    kind: "paginate", value: "2", href: issues + "?page=2" };
  const prepare = () => authorize(tab, input, "click", {}, issue).evidence;
  const approve = (proof, patch, plan = issue) => authorize(tab, { ...input, approved: true, approvalToken: proof.token, ...patch }, "click", {}, plan);
  const first = prepare();
  assert.deepEqual(parseMacBrowserEvidence(first), first);
  assert.ok(!("href" in first));
  assert.throws(() => approve(first, { approvalToken: randomUUID() }));
  assert.throws(() => approve(first));
  const stale = prepare();
  assert.notEqual(stale.token, prepare().token);
  assert.throws(() => approve(stale));
  const expired = prepare();
  tab.pending.until = Date.now();
  assert.throws(() => approve(expired));
  assert.throws(() => approve(prepare(), { ref: "e4" }));
  assert.throws(() => approve(prepare(), { approved: false }));
  assert.throws(() => approve(prepare(), {}, { ...issue, href: issues + "?page=3" }));
  assert.throws(() => approve(prepare(), {}, null));
  const valid = prepare();
  assert.equal(approve(valid), undefined);
  assert.throws(() => approve(valid));
  const manual = prepare();
  assert.equal(authorize(tab, { ...input, approved: true }, "click", {}, issue), undefined, "legacy human confirmation");
  assert.throws(() => approve(manual));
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

test("browser review: offline Chrome follows bounded issue queries without activating page scripts", {
  skip: process.env.CETUS_TEST_REAL_CHROME !== "1", timeout: 120_000,
}, async t => {
  const launch = chromium.launchPersistentContext.bind(chromium);
  const requests = [];
  const observed = [];
  let page;
  let redirect = false;
  t.mock.method(chromium, "launchPersistentContext", async (...args) => {
    const context = await launch(...args);
    await context.setOffline(true);
    context.on("request", request => observed.push(request.url()));
    await context.route("**/*", route => {
      const req = route.request();
      page ??= req.frame().page();
      requests.push([req.method(), req.url()]);
      if (redirect) return route.fulfill({ status: 302, headers: { location: "https://example.com/unexpected" } });
      const url = new URL(req.url());
      url.searchParams.set("page", String(Number(url.searchParams.get("page") ?? 1) + 1));
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><body>
        <button type="button" data-href="${url.search}">Next</button>
        <a role="button" href="${url.search}">Next page</a>
        <select name="state"><option value="opened">Open</option><option value="closed">Closed</option></select>
        <select name="sort"><option value="created_date">Created</option><option value="updated_desc">Updated</option></select>
        <select name="scope"><option value="all">All</option><option value="assigned_to_me">Mine</option></select>
        <script>for (const event of ['change','click']) document.addEventListener(event, () => {
          localStorage.activated = 'yes'; fetch('/comment',{method:'POST'});
        })</script>` });
    });
    return context;
  });
  const { manager } = await setup(t);
  const run = input => manager.run(owner, input);
  const { tabId } = await run({ action: "open", url: issues });
  const snapshot = () => run({ action: "snapshot" });
  const prepare = async (i, text) => {
    const { elements } = await snapshot();
    assert.equal(JSON.stringify(elements).includes("data-href"), false);
    const input = { action: text ? "select" : "click", ref: elements[i].ref, ...(text ? { text } : {}) };
    const result = await run(input);
    assert.equal(result.approvalRequired, true);
    assert.ok(parseMacBrowserEvidence(result.evidence), JSON.stringify(result));
    assert.equal(result.evidence.tabId, tabId);
    assert.equal(result.evidence.project, "team/sub/project");
    assert.equal(result.evidence.projectHash, projectHash);
    return { input, evidence: result.evidence, confirm: { ...input, approved: true, approvalToken: result.evidence.token } };
  };
  const expected = new URL(issues);
  for (const [i, field, value, kind] of [[0, "page", "2", "paginate"], [1, "page", "3", "paginate"], [2, "state", "closed", "filter"],
    [3, "sort", "updated_desc", "filter"], [4, "scope", "assigned_to_me", "query"]]) {
    const { evidence, confirm } = await prepare(i, i > 1 ? value : undefined);
    assert.deepEqual([evidence.field, evidence.value, evidence.kind], [field, value, kind]);
    expected.searchParams.set(field, value);
    const count = requests.length;
    assert.equal((await run(confirm)).url, expected.href);
    assert.deepEqual(requests.slice(count), [["GET", expected.href]]);
    await assert.rejects(run(confirm));
    assert.equal(await page.evaluate(() => localStorage.activated), undefined);
  }

  const before = requests.length;
  const revoked = await prepare(0);
  manager.invalidateApprovals();
  await assert.rejects(run(revoked.confirm));
  const spoofed = await prepare(0);
  await assert.rejects(manager.run(other, spoofed.confirm));
  assert.deepEqual((await manager.run(other, { action: "tabs" })).tabs, []);
  await assert.rejects(run({ ...spoofed.confirm, approvalToken: randomUUID() }));
  await assert.rejects(run(spoofed.confirm));
  const changed = await prepare(2, "opened");
  await page.locator('select[name="state"] option').first().evaluate(el => el.value = "all");
  await assert.rejects(run(changed.confirm));
  const overwritten = await prepare(0);
  await page.locator("button").evaluate(el => el.dataset.href = "?page=9");
  await assert.rejects(run(overwritten.confirm));
  const switched = await prepare(1);
  await run({ action: "new_tab" });
  await run({ action: "switch_tab", tabId });
  await assert.rejects(run(switched.confirm));
  const refreshed = await prepare(1);
  await snapshot();
  await assert.rejects(run(refreshed.confirm));
  assert.equal(requests.length, before);

  for (const url of [issues.replace("gitlab.com", "gitlab.com.example.org"), issues + "?api_key=hidden"]) {
    await run({ action: "open", url });
    const { elements } = await snapshot();
    assert.equal((await run({ action: "click", ref: elements[0].ref })).evidence, undefined);
  }

  await run({ action: "open", url: issues });
  const rejects = [
    '<button>Next</button>', '<button type="submit" data-href="?page=2">Next</button>',
    '<form><button type="button" data-href="?page=2">Next</button></form>',
    '<button type="button" data-href="?page=2" onclick="bad()">Next</button>',
    '<button type="button" data-href="?page=2">删除</button>',
    '<button type="button" data-href="?page=2">Confirm payment</button>',
    '<button type="button" data-href="?page=2" data-method="POST">Next</button>',
    '<a href="?page=2" onclick="bad()">Next</a>', '<a href="?page=2" data-method="POST">Next</a>',
    ...["https://gitlab.com.evil.org/team/sub/project/-/issues?page=2", "/team/sub/other/-/issues?page=2", "?page=3",
      "?page=2&token=abc", "?page=2&page=2", "?state=opened&page=2", "?page=2#x", "?page=2&action=delete",
      "?sort=unsafe", "javascript:void(0)", "/team/sub/project/-/issues/new?page=2"].map(href => `<a role="button" href="${href}">Next</a>`),
    '<select name="permission"><option value="closed">Closed</option></select>',
    '<select name="state" onchange="bad()"><option value="closed">Closed</option></select>',
  ];
  await page.setContent(rejects.join("\n"));
  const { elements } = await snapshot();
  assert.equal(elements.length, rejects.length);
  for (const { tag, ref } of elements) {
    const result = await run(tag === "select" ? { action: "select", ref, text: "closed" } : { action: "click", ref });
    assert.equal(result.approvalRequired, true);
    assert.equal(result.evidence, undefined, ref);
  }
  assert.equal((await run({ action: "click", x: 1, y: 1 })).evidence, undefined);
  await run({ action: "open", url: issues });
  const { input } = await prepare(0);
  assert.equal((await run({ ...input, url: issues + "?page=2" })).evidence, undefined);
  await page.locator("button").evaluate(el => {
    el.dataset.href = "?page=2&destroy=1";
    el.getAttribute = name => name === "data-href" ? "?page=2" : null;
    Object.defineProperty(el, "outerHTML", { value: '<button type="button" data-href="?page=2">Next</button>' });
  });
  assert.equal((await run(input)).evidence, undefined, "the page cannot overwrite trusted target reads");
  await run({ action: "open", url: issues });
  const final = await prepare(0);
  redirect = true;
  await assert.rejects(run(final.confirm), /Unexpected browser navigation/);
  assert.ok(!observed.some(url => url.includes("unexpected")));
});
