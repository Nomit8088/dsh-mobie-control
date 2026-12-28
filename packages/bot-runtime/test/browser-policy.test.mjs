import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BotError, base64Decode, botMainThreadId } from "@dsh-mobile/protocol";
import {
  BotBrowserManager,
  BotLedger,
  BotModelCatalogManager,
  BotSandboxFs,
  assembleBotTools,
  assertNoForbiddenTools,
  checkCapabilityPackSupport,
  checkDomainPolicy,
  cleanupStaleChromiumLocks,
  isPublicUnicastIp,
  startEgressFilterProxy,
  validateBotRuntimeConfig,
} from "../lib/index.js";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function startLocalServer(handler) {
  const server = createHttpServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  return {
    server,
    port: addr.port,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

function makeScope(nodeId, botId, accountId, overrides = {}) {
  return {
    nodeId,
    botId,
    accountId,
    threadId: botMainThreadId(botId, accountId),
    botGrantEpoch: 1,
    allowedModels: ["mock/m2"],
    permissions: {
      search: false,
      browser: true,
      schedules: false,
      connectors: false,
    },
    capabilityPacks: ["core", "browser"],
    quotas: {
      maxActiveSchedules: 5,
      minScheduleIntervalSec: 1800,
      maxBrowserMinutesPerTurn: 5,
      maxDailyTurns: 100,
      maxDailyTokens: 200_000,
      maxDailySearches: 50,
      maxDailyBrowserPages: 50,
    },
    ...overrides,
  };
}

describe("M2 isolated read-only browser policy, egress controls, isolation, quotas, and download sandbox", () => {
  const nodeId = "bn_0123456789abcdef0123456789abcdef";

  test("egress proxy enforces domain allow/blocklists pre-DNS, per-domain rate limit, dynamic credential revocation, and sanitized ledger audit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-m2-egress-"));
    const ledger = new BotLedger(join(dir, "ledger.sqlite"));
    let now = 1_780_000_000_000;
    const dnsQueriedHosts = [];

    const upstream = await startLocalServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
      res.end(`ok:${req.url}`);
    });

    const proxy = await startEgressFilterProxy({
      nodeId,
      ledger,
      registerDefaultCredential: false,
      allowedDomains: ["allowed.example.com", "rate.example.com"],
      blockedDomains: ["blocked.allowed.example.com"],
      maxDomainRequestsPerMinute: 2,
      rateLimitWindowMs: 60_000,
      now: () => now,
      resolve: async hostname => {
        dnsQueriedHosts.push(hostname);
        return [{ address: "93.184.216.34", family: 4 }];
      },
      connect: target => {
        assert.equal(isPublicUnicastIp(target.pinnedIp), true);
        return netConnect({ host: "127.0.0.1", port: upstream.port });
      },
    });

    const proxyGet = (creds, fullUrl) =>
      new Promise((resolve, reject) => {
        const auth = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString("base64")}`;
        const req = httpRequest(
          {
            host: proxy.host,
            port: proxy.port,
            method: "GET",
            path: fullUrl,
            headers: { "Proxy-Authorization": auth },
          },
          res => {
            let body = "";
            res.on("data", chunk => {
              body += chunk.toString("utf8");
            });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
          },
        );
        req.on("error", reject);
        req.end();
      });

    try {
      // Static domain policy helper checks
      assert.equal(
        checkDomainPolicy("sub.allowed.example.com", { allowedDomains: ["allowed.example.com"] }).allowed,
        true,
      );
      assert.equal(
        checkDomainPolicy("blocked.allowed.example.com", {
          allowedDomains: ["allowed.example.com"],
          blockedDomains: ["blocked.allowed.example.com"],
        }).allowed,
        false,
      );

      const aliceCreds = proxy.issueContextCredentials({
        contextKey: "bot_b:acc_alice",
        botId: "bot_b",
        accountId: "acc_alice",
      });
      const bobCreds = proxy.issueContextCredentials({
        contextKey: "bot_b:acc_bob",
        botId: "bot_b",
        accountId: "acc_bob",
      });

      // 1. Blocked domain rejected BEFORE DNS resolution
      const rBlocked = await proxyGet(aliceCreds, "http://blocked.allowed.example.com/secret?token=SHOULD_NOT_LOG");
      assert.equal(rBlocked.status, 403);
      assert.equal(rBlocked.headers["x-bot-egress-blocked"], "blocked_domain");
      assert.equal(dnsQueriedHosts.includes("blocked.allowed.example.com"), false);

      // 2. Domain outside allowlist rejected BEFORE DNS resolution
      const rUnlisted = await proxyGet(aliceCreds, "http://unlisted.example.org/data");
      assert.equal(rUnlisted.status, 403);
      assert.equal(rUnlisted.headers["x-bot-egress-blocked"], "domain_not_in_allowlist");
      assert.equal(dnsQueriedHosts.includes("unlisted.example.org"), false);

      // 3. Per-(botId, accountId, targetHost) rate limit: 2 allowed for Alice, 3rd -> 429; Bob unaffected!
      const r1 = await proxyGet(aliceCreds, "http://rate.example.com/p1?api_key=SECRET_QUERY_VAL");
      assert.equal(r1.status, 200);
      const r2 = await proxyGet(aliceCreds, "http://rate.example.com/p2");
      assert.equal(r2.status, 200);
      const r3 = await proxyGet(aliceCreds, "http://rate.example.com/p3");
      assert.equal(r3.status, 429);
      assert.equal(r3.headers["x-bot-egress-blocked"], "rate_limited");

      // Bob's independent rate bucket on the same host succeeds
      const rBob = await proxyGet(bobCreds, "http://rate.example.com/bob");
      assert.equal(rBob.status, 200);

      // Advancing past 60s window resets Alice's bucket
      now += 61_000;
      const r4 = await proxyGet(aliceCreds, "http://rate.example.com/p4");
      assert.equal(r4.status, 200);

      // 4. Dynamic credential revocation immediately tears down ACTIVE sockets & invalidates Alice while Bob continues working
      assert.equal(proxy.hasContextCredentials("bot_b:acc_alice"), true);
      const aliceAuth = `Basic ${Buffer.from(`${aliceCreds.username}:${aliceCreds.password}`).toString("base64")}`;
      const activeTunnel = await new Promise((resolve, reject) => {
        const sock = netConnect({ host: proxy.host, port: proxy.port }, () => {
          sock.write(
            `CONNECT allowed.example.com:443 HTTP/1.1\r\nHost: allowed.example.com:443\r\nProxy-Authorization: ${aliceAuth}\r\n\r\n`,
          );
        });
        let buf = "";
        const onData = chunk => {
          buf += chunk.toString("utf8");
          if (buf.includes("\r\n\r\n")) {
            sock.off("data", onData);
            resolve({ sock, head: buf });
          }
        };
        sock.on("data", onData);
        sock.once("error", reject);
      });
      assert.match(activeTunnel.head, /^HTTP\/1\.1 200 Connection Established/);
      assert.ok(proxy.activeSocketCount("bot_b:acc_alice") >= 1);

      const tunnelClosed = new Promise(resolve => {
        activeTunnel.sock.once("close", () => resolve(true));
      });
      assert.equal(proxy.revokeContextCredentials("bot_b:acc_alice"), true);
      assert.equal(await tunnelClosed, true, "active egress tunnel must close immediately on credential revocation");
      assert.equal(proxy.hasContextCredentials("bot_b:acc_alice"), false);

      const rRevoked = await proxyGet(aliceCreds, "http://allowed.example.com/after-revoke");
      assert.equal(rRevoked.status, 407);

      const rBobAfter = await proxyGet(bobCreds, "http://allowed.example.com/bob-still-ok");
      assert.equal(rBobAfter.status, 200);

      // 5. Sanitized ledger audit contains ONLY (nodeId, botId, accountId, targetHost, targetPort, outcome, reason)
      const egressRows = ledger.listBrowserEgressAudit(50);
      assert.ok(egressRows.length >= 6);
      assert.ok(
        egressRows.some(
          r =>
            r.nodeId === nodeId &&
            r.botId === "bot_b" &&
            r.accountId === "acc_alice" &&
            r.targetHost === "blocked.allowed.example.com" &&
            r.targetPort === 80 &&
            r.outcome === "blocked" &&
            r.reason === "blocked_domain",
        ),
      );
      assert.ok(
        egressRows.some(
          r => r.targetHost === "rate.example.com" && r.outcome === "blocked" && r.reason === "rate_limited",
        ),
      );
      const auditJson = JSON.stringify(egressRows) + JSON.stringify(ledger.listAudit(100));
      assert.equal(auditJson.includes("SHOULD_NOT_LOG"), false);
      assert.equal(auditJson.includes("SECRET_QUERY_VAL"), false);
      assert.equal(auditJson.includes("/p1"), false);
    } finally {
      await proxy.close();
      await upstream.close();
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(
    "real Chromium Headless Shell rev 1255: full SSRF matrix, 302/iframe/fetch/DNS-rebind defense, scheme hard-blocks, popup blocking, and sanitized extraction",
    { timeout: 60_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m2-ssrf-"));
      const ledger = new BotLedger(join(dir, "ledger.sqlite"));
      const sandbox = new BotSandboxFs(dir);

      let secretInternalHits = 0;
      let rebindStep2Hits = 0;
      let rebindLookups = 0;
      const dnsLookups = [];

      const secretServer = await startLocalServer((_req, res) => {
        secretInternalHits++;
        res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
        res.end("INTERNAL_SECRET_MUST_NEVER_LEAK");
      });

      const publicServer = await startLocalServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://public.example.com");
        if (u.pathname === "/redirect-loopback") {
          res.writeHead(302, {
            Location: `http://127.0.0.1:${secretServer.port}/secret`,
            Connection: "close",
          });
          res.end("redirecting");
          return;
        }
        if (u.pathname === "/iframe-and-fetch-ssrf") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><head><title>SSRF Probe</title></head><body>
            <h1>Probe Page</h1>
            <iframe id="f1" src="http://127.0.0.1:${secretServer.port}/iframe-secret"></iframe>
            <iframe id="f2" src="http://169.254.169.254/latest/meta-data/"></iframe>
            <script>
              window.__ssrfDone = Promise.all([
                fetch("http://127.0.0.1:${secretServer.port}/fetch-secret").then(r => ({ k: "loopback", s: r.status })).catch(e => ({ k: "loopback", err: String(e) })),
                fetch("http://10.0.0.1/secret").then(r => ({ k: "rfc1918_10", s: r.status })).catch(e => ({ k: "rfc1918_10", err: String(e) })),
                fetch("http://172.16.0.1/secret").then(r => ({ k: "rfc1918_172", s: r.status })).catch(e => ({ k: "rfc1918_172", err: String(e) })),
                fetch("http://192.168.1.1/secret").then(r => ({ k: "rfc1918_192", s: r.status })).catch(e => ({ k: "rfc1918_192", err: String(e) })),
                fetch("http://169.254.169.254/latest/meta-data/").then(r => ({ k: "imds", s: r.status })).catch(e => ({ k: "imds", err: String(e) })),
                fetch("http://100.64.0.1/secret").then(r => ({ k: "cgnat", s: r.status })).catch(e => ({ k: "cgnat", err: String(e) })),
                fetch("http://printer.local/secret").then(r => ({ k: "local", s: r.status })).catch(e => ({ k: "local", err: String(e) })),
                fetch("http://devbox.ts.net/secret").then(r => ({ k: "tsnet", s: r.status })).catch(e => ({ k: "tsnet", err: String(e) })),
                fetch("file:///etc/hosts").then(r => ({ k: "file", s: r.status })).catch(e => ({ k: "file", err: String(e) }))
              ]);
            </script>
          </body></html>`);
          return;
        }
        if (u.pathname === "/rebind-entry") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><head><title>Rebind</title></head><body>
            <p>Step 1 loaded</p>
            <script>
              window.__rebindOutcome = fetch("http://rebind.example.com/step2")
                .then(async r => ({ status: r.status, body: await r.text() }))
                .catch(e => ({ error: String(e) }));
            </script>
          </body></html>`);
          return;
        }
        if (u.pathname === "/step2") {
          rebindStep2Hits++;
          res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
          res.end("REBIND_SHOULD_NEVER_REACH");
          return;
        }
        if (u.pathname === "/article") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": "secret_cookie=NEVER_LOG_COOKIE_999; Path=/",
            Connection: "close",
          });
          res.end(`<!doctype html><html><head><title>Cetus Article</title><style>body{color:black}</style></head><body>
            <h1>Main Heading</h1>
            <h2>Sub Heading</h2>
            <main><p>SECRET_PAGE_BODY_TEXT_777 Hello isolated browser world.</p></main>
            <a href="https://docs.example.com/guide">Docs Guide</a>
            <a href="javascript:alert(1)">Evil JS Link</a>
            <a href="file:///etc/hosts">Evil File Link</a>
            <script>window.open("http://public.example.com/popup-escape", "_blank");</script>
          </body></html>`);
          return;
        }
        if (u.pathname === "/popup-escape") {
          res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
          res.end("<html><body>Popup</body></html>");
          return;
        }
        res.writeHead(404, { Connection: "close" });
        res.end("not found");
      });

      const manager = new BotBrowserManager({
        nodeId,
        config: {
          enabled: true,
          maxConcurrentContexts: 2,
          blockedDomains: ["blocked.example.com"],
        },
        ledger,
        sandbox,
        resolve: async hostname => {
          dnsLookups.push(hostname);
          if (hostname === "public.example.com") {
            return [{ address: "93.184.216.34", family: 4 }];
          }
          if (hostname === "rebind.example.com") {
            rebindLookups++;
            if (rebindLookups === 1) return [{ address: "93.184.216.34", family: 4 }];
            return [{ address: "127.0.0.1", family: 4 }];
          }
          throw new Error(`unexpected DNS lookup: ${hostname}`);
        },
        connect: target => {
          assert.equal(isPublicUnicastIp(target.pinnedIp), true, "connector must only ever receive validated public IP");
          return netConnect({ host: "127.0.0.1", port: publicServer.port });
        },
      });

      const alice = makeScope(nodeId, "bot_browse", "acc_alice");

      try {
        // 1. Direct SSRF targets & blocked domains fail closed BEFORE launch/DNS
        const directBlockedUrls = [
          `http://127.0.0.1:${secretServer.port}/secret`,
          "http://[::1]/secret",
          "http://10.0.0.1/secret",
          "http://172.16.0.1/secret",
          "http://192.168.1.1/secret",
          "http://169.254.169.254/latest/meta-data/",
          "http://100.64.0.1/secret",
          "http://printer.local/status",
          "http://host.ts.net/api",
          "http://blocked.example.com/secret",
          "http://sub.blocked.example.com/secret",
        ];
        for (const url of directBlockedUrls) {
          await assert.rejects(
            () => manager.openPage(alice, { url }),
            err => err instanceof BotError && err.code === "capability/forbidden",
            `Expected capability/forbidden for ${url}`,
          );
        }
        assert.equal(dnsLookups.includes("blocked.example.com"), false);
        assert.equal(dnsLookups.includes("sub.blocked.example.com"), false);

        // 2. Non-http(s) protocol & injection hard-blocks
        const blockedSchemes = [
          "file:///etc/hosts",
          "chrome://version",
          "chrome-extension://abcdefghijklmnop/popup.html",
          "javascript:alert(1)",
          "data:text/html,<h1>injected</h1>",
          "blob:https://public.example.com/550e8400-e29b-41d4-a716-446655440000",
        ];
        for (const url of blockedSchemes) {
          await assert.rejects(
            () => manager.openPage(alice, { url }),
            err => err instanceof BotError && err.code === "capability/forbidden",
            `Expected capability/forbidden for scheme ${url}`,
          );
        }
        assert.equal(secretInternalHits, 0);

        // 3. 302 redirect from public page -> 127.0.0.1 blocked at in-process egress proxy
        await assert.rejects(
          () => manager.openPage(alice, { url: "http://public.example.com/redirect-loopback" }),
          err => err instanceof BotError && err.code === "capability/forbidden",
        );
        assert.equal(secretInternalHits, 0);

        // 4. Page with internal iframes + fetch() to loopback / RFC1918 / IMDS / CGNAT / .local / .ts.net / file://
        const probeOpen = await manager.openPage(alice, {
          url: "http://public.example.com/iframe-and-fetch-ssrf",
          waitUntil: "load",
        });
        assert.equal(probeOpen.status, 200);
        // Wait briefly for in-page fetch/iframe attempts to settle
        const entry = await manager.acquireContext(alice.botId, alice.accountId);
        const ssrfResults = await entry.primaryPage.evaluate(() => window.__ssrfDone);
        for (const item of ssrfResults) {
          assert.ok(
            item.err || item.s === 403,
            `Subresource SSRF ${item.k} must be blocked, got ${JSON.stringify(item)}`,
          );
        }
        assert.equal(secretInternalHits, 0, "Internal server must have ZERO hits across direct, 302, iframe, and fetch");

        // Also test raw context.route blocking `file:///etc/hosts`, Chromium blocking `chrome://version`,
        // and `framenavigated` neutralizing top-level `data:text/html,...` back to `about:blank`!
        // A blocked file navigation can trigger an asynchronous about:blank reset.
        // Isolate it so that reset cannot cancel the next scheme's rejection.
        const filePage = await entry.context.newPage();
        try {
          await assert.rejects(
            () => filePage.goto("file:///etc/hosts", { waitUntil: "domcontentloaded", timeout: 5_000 }),
            /ERR_BLOCKED_BY_CLIENT/,
          );
        } finally {
          await filePage.close();
        }
        const probePage = await entry.context.newPage();
        try {
          await assert.rejects(
            () => probePage.goto("chrome://version", { waitUntil: "domcontentloaded", timeout: 5_000 }),
            /ERR_INVALID_URL|ERR_BLOCKED_BY_CLIENT/,
          );
          await probePage.goto("data:text/html,<h1>pwn</h1>", { waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => {});
          await sleep(100);
          assert.equal(probePage.url(), "about:blank", "top-level data: navigation must be neutralized back to about:blank");
        } finally {
          await probePage.close();
        }

        // 5. DNS rebinding: lookup #1 -> public IP (200 OK), lookup #2 -> 127.0.0.1 (blocked by proxy!)
        const rebindOpen = await manager.openPage(alice, {
          url: "http://rebind.example.com/rebind-entry",
          waitUntil: "load",
        });
        assert.equal(rebindOpen.status, 200);
        const rebindRes = await entry.primaryPage.evaluate(() => window.__rebindOutcome);
        assert.ok(
          rebindRes.error || rebindRes.status === 403,
          `DNS rebinding follow-up must be blocked, got ${JSON.stringify(rebindRes)}`,
        );
        assert.equal(rebindStep2Hits, 0, "Rebound step2 must NEVER be dialed");

        // Second top-level navigation to rebind.example.com also blocked directly
        await assert.rejects(
          () => manager.openPage(alice, { url: "http://rebind.example.com/step2" }),
          err => err instanceof BotError && err.code === "capability/forbidden",
        );
        assert.equal(rebindStep2Hits, 0);

        // 6. Legitimate public page + popup suppression + fixed whitelist DOM extraction (no eval) + sanitized audit
        const article = await manager.openPage(alice, {
          url: "http://public.example.com/article?token=NEVER_AUDIT_QUERY_123",
          waitUntil: "load",
        });
        assert.equal(article.status, 200);
        assert.equal(article.title, "Cetus Article");
        assert.match(article.textSummary, /Main Heading/);
        assert.equal(article.textSummary.includes("color:black"), false, "style tags stripped");

        // Popup opened by page script must be closed automatically
        await sleep(100);
        assert.equal(entry.context.pages().length, 1, "unexpected popup must be automatically closed");

        // Fixed mode extractions
        const headings = await manager.extractPage(alice, { mode: "headings" });
        assert.deepEqual(headings.content, [
          { level: 1, text: "Main Heading" },
          { level: 2, text: "Sub Heading" },
        ]);

        const links = await manager.extractPage(alice, { mode: "links" });
        assert.deepEqual(links.content, [
          { text: "Docs Guide", href: "https://docs.example.com/guide" },
        ]);

        const scopedText = await manager.extractPage(alice, {
          mode: "text",
          selector: "main",
          maxBytes: 256,
        });
        assert.match(scopedText.content, /Hello isolated browser world/);

        // Invalid CSS selector rejected cleanly
        await assert.rejects(
          () => manager.extractPage(alice, { mode: "text", selector: "div[[[invalid" }),
          err => err instanceof BotError && err.code === "protocol/args-invalid",
        );

        // Audit logs must NEVER leak query params, page body, or cookies
        const allAuditJson =
          JSON.stringify(ledger.listBrowserEgressAudit(200)) + JSON.stringify(ledger.listAudit(200));
        assert.equal(allAuditJson.includes("NEVER_AUDIT_QUERY_123"), false);
        assert.equal(allAuditJson.includes("SECRET_PAGE_BODY_TEXT_777"), false);
        assert.equal(allAuditJson.includes("NEVER_LOG_COOKIE_999"), false);
        assert.equal(allAuditJson.includes("non_public_ip:127.0.0.1"), true);
      } finally {
        await manager.closeAll();
        await publicServer.close();
        await secretServer.close();
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test(
    "cross-user profile isolation (Cookie/localStorage), stale lock cleanup & symlink defense, concurrency cap, idle auto-reclaim, turn budget, daily page quota, and navigation timeout",
    { timeout: 60_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m2-iso-"));
      const outsideDir = mkdtempSync(join(tmpdir(), "cetus-m2-outside-"));
      const ledger = new BotLedger(join(dir, "ledger.sqlite"));
      const sandbox = new BotSandboxFs(dir);

      let now = 1_780_000_000_000;

      const publicServer = await startLocalServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://public.example.com");
        if (u.pathname === "/set-alice") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": "cetus_session=ALICE_SECRET_COOKIE; Path=/",
            Connection: "close",
          });
          res.end(`<!doctype html><html><body>
            <script>localStorage.setItem("cetus_ls", "ALICE_LOCAL_STORAGE");</script>
            <p>Alice stored</p>
          </body></html>`);
          return;
        }
        if (u.pathname === "/set-bob") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": "cetus_session=BOB_SECRET_COOKIE; Path=/",
            Connection: "close",
          });
          res.end(`<!doctype html><html><body>
            <script>localStorage.setItem("cetus_ls", "BOB_LOCAL_STORAGE");</script>
            <p>Bob stored</p>
          </body></html>`);
          return;
        }
        if (u.pathname === "/inspect") {
          const reqCookie = req.headers.cookie ?? "";
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><body>
            <div id="hdr-cookie">${reqCookie}</div>
            <div id="ls-val"></div>
            <script>document.getElementById("ls-val").textContent = localStorage.getItem("cetus_ls") || "NONE";</script>
          </body></html>`);
          return;
        }
        if (u.pathname === "/slow") {
          // Intentionally hang longer than navigationTimeoutMs
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { Connection: "close" });
              res.end("late");
            }
          }, 5_000);
          timer.unref?.();
          req.on("close", () => clearTimeout(timer));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html", Connection: "close" });
        res.end("<html><body>OK</body></html>");
      });

      const botId = "bot_shared";
      const alice = makeScope(nodeId, botId, "acc_alice", {
        quotas: {
          maxActiveSchedules: 5,
          minScheduleIntervalSec: 1800,
          maxBrowserMinutesPerTurn: 1,
          maxDailyTurns: 50,
          maxDailyTokens: 100_000,
          maxDailyBrowserPages: 4,
        },
      });
      const bob = makeScope(nodeId, botId, "acc_bob");
      const charlie = makeScope(nodeId, botId, "acc_charlie");

      const manager = new BotBrowserManager({
        nodeId,
        config: {
          enabled: true,
          maxConcurrentContexts: 2,
          idleTimeoutMs: 10_000,
          navigationTimeoutMs: 5_000,
          maxDailyBrowserPages: 4,
        },
        ledger,
        sandbox,
        now: () => now,
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        connect: () => netConnect({ host: "127.0.0.1", port: publicServer.port }),
      });

      try {
        // 1. Stale Chromium lock cleanup removes regular lock files & refuses escaping symlinks
        const aliceRoot = await sandbox.ensureUserRoot({ botId, accountId: alice.accountId });
        const aliceProfile = join(aliceRoot, "browser-profile");
        mkdirSync(aliceProfile, { recursive: true });
        writeFileSync(join(aliceProfile, "SingletonLock"), "stale-lock");
        writeFileSync(join(aliceProfile, "SingletonCookie"), "stale-cookie");

        const removed = await cleanupStaleChromiumLocks(aliceRoot);
        assert.deepEqual(removed.sort(), ["SingletonCookie", "SingletonLock"]);
        assert.equal(existsSync(join(aliceProfile, "SingletonLock")), false);

        const outsideSecret = join(outsideDir, "host-secret.txt");
        writeFileSync(outsideSecret, "DO_NOT_DELETE");
        symlinkSync(outsideSecret, join(aliceProfile, "SingletonLock"));
        await assert.rejects(
          () => cleanupStaleChromiumLocks(aliceRoot),
          err => err instanceof BotError && err.code === "deliverable/forbidden",
        );
        assert.equal(existsSync(outsideSecret), true, "external symlink target MUST NEVER be deleted");
        rmSync(join(aliceProfile, "SingletonLock"));

        // 2. Cross-user directory-level profile isolation (Cookie & localStorage)
        await manager.openPage(alice, { url: "http://public.example.com/set-alice", waitUntil: "load" });
        await manager.openPage(bob, { url: "http://public.example.com/inspect", waitUntil: "load" });

        const bobInspect = await manager.extractPage(bob, { mode: "text" });
        assert.equal(bobInspect.content.includes("ALICE_SECRET_COOKIE"), false);
        assert.equal(bobInspect.content.includes("ALICE_LOCAL_STORAGE"), false);
        assert.match(bobInspect.content, /NONE/);

        await manager.openPage(bob, { url: "http://public.example.com/set-bob", waitUntil: "load" });
        await manager.openPage(alice, { url: "http://public.example.com/inspect", waitUntil: "load" });
        const aliceInspect = await manager.extractPage(alice, { mode: "text" });
        assert.equal(aliceInspect.content.includes("ALICE_SECRET_COOKIE"), true);
        assert.equal(aliceInspect.content.includes("ALICE_LOCAL_STORAGE"), true);
        assert.equal(aliceInspect.content.includes("BOB_SECRET_COOKIE"), false);
        assert.equal(aliceInspect.content.includes("BOB_LOCAL_STORAGE"), false);

        // Separate userDataDir directories exist under bots/<botId>/users/<accountId>/browser-profile
        assert.equal(existsSync(join(dir, "bots", botId, "users", alice.accountId, "browser-profile")), true);
        assert.equal(existsSync(join(dir, "bots", botId, "users", bob.accountId, "browser-profile")), true);

        // 3. Concurrency cap (maxConcurrentContexts=2): Charlie rejected with turn/busy (browser/busy) without preempting Alice or Bob!
        assert.equal(manager.activeContextCount, 2);
        await assert.rejects(
          () => manager.openPage(charlie, { url: "http://public.example.com/ok" }),
          err =>
            err instanceof BotError &&
            err.code === "turn/busy" &&
            err.details?.browserCode === "browser/busy",
        );
        assert.equal(manager.hasActiveContext(botId, alice.accountId), true);
        assert.equal(manager.hasActiveContext(botId, bob.accountId), true);

        // 4. Daily browser page quota for Alice (limit=4, already used 2)
        await manager.openPage(alice, { url: "http://public.example.com/ok" }); // 3rd
        await manager.openPage(alice, { url: "http://public.example.com/ok" }); // 4th
        await assert.rejects(
          () => manager.openPage(alice, { url: "http://public.example.com/ok" }),
          err =>
            err instanceof BotError &&
            err.code === "turn/quota-exceeded" &&
            err.details?.browserCode === "browser/quota-exceeded",
        );
        assert.equal(ledger.getDailyUsage(botId, alice.accountId, now).browserPages, 4);

        // 5. Per-turn browser time budget check via createToolsForTurn
        const bobTools = manager.createToolsForTurn(bob, { turnBudgetMs: 1_000 });
        await bobTools.bot_browser_open.execute({ url: "http://public.example.com/ok" }, {});
        now += 1_500;
        await assert.rejects(
          () => bobTools.bot_browser_extract.execute({ mode: "text" }, {}),
          err =>
            err instanceof BotError &&
            err.code === "turn/quota-exceeded" &&
            err.details?.browserCode === "browser/turn-budget-exceeded",
        );

        // 6. Idle timeout auto-reclaim + short navigation timeout
        await manager.closeAll();

        const shortManager = new BotBrowserManager({
          nodeId,
          config: {
            enabled: true,
            maxConcurrentContexts: 2,
            idleTimeoutMs: 250,
            navigationTimeoutMs: 350,
            maxDailyBrowserPages: 20,
          },
          ledger,
          sandbox,
          resolve: async () => [{ address: "93.184.216.34", family: 4 }],
          connect: () => netConnect({ host: "127.0.0.1", port: publicServer.port }),
        });

        try {
          // Navigation timeout
          await assert.rejects(
            () => shortManager.openPage(bob, { url: "http://public.example.com/slow" }),
            err =>
              err instanceof BotError &&
              err.code === "turn/failed" &&
              err.details?.browserCode === "browser/navigation-timeout",
          );
          assert.equal(shortManager.hasActiveContext(botId, bob.accountId), true);

          // Wait past idleTimeoutMs (250ms) -> context automatically reclaimed & proxy credentials revoked!
          await sleep(550);
          assert.equal(shortManager.hasActiveContext(botId, bob.accountId), false);
          assert.equal(shortManager.activeContextCount, 0);
          assert.equal(shortManager.proxy.hasContextCredentials(`${botId}:${bob.accountId}`), false);
        } finally {
          await shortManager.closeAll();
        }
      } finally {
        await manager.closeAll();
        await publicServer.close();
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
        rmSync(outsideDir, { recursive: true, force: true });
      }
    },
  );

  test(
    "download sandbox sanitizes path traversal filenames, enforces size/MIME/sandbox quotas, registers readable deliverables, and registry/catalog enforce security invariants",
    { timeout: 45_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m2-dl-"));
      const ledger = new BotLedger(join(dir, "ledger.sqlite"));
      const sandbox = new BotSandboxFs(dir, {
        maxAttachmentBytes: 2048,
        maxUserSandboxBytes: 2500,
      });

      const okText = Buffer.from("Safe downloaded report content\nLine 2.", "utf8");
      const bigText = Buffer.alloc(1500, 65);

      const publicServer = await startLocalServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://public.example.com");
        if (u.pathname === "/traversal-download") {
          res.writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": 'attachment; filename="../../evil-report.txt"',
            Connection: "close",
          });
          res.end(okText);
          return;
        }
        if (u.pathname === "/oversized-download") {
          res.writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Disposition": 'attachment; filename="huge.txt"',
            "Content-Length": String(bigText.length),
            Connection: "close",
          });
          res.end(bigText);
          return;
        }
        if (u.pathname === "/bad-mime-download") {
          res.writeHead(200, {
            "Content-Type": "application/x-sh",
            "Content-Disposition": 'attachment; filename="exploit.sh"',
            Connection: "close",
          });
          res.end("#!/bin/sh\nrm -rf /\n");
          return;
        }
        if (u.pathname === "/second-ok") {
          res.writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Disposition": 'attachment; filename="second.txt"',
            Connection: "close",
          });
          res.end(Buffer.alloc(900, 66));
          return;
        }
        res.writeHead(404, { Connection: "close" });
        res.end("not found");
      });

      const manager = new BotBrowserManager({
        nodeId,
        config: {
          enabled: true,
          maxDownloadBytes: 1024,
        },
        ledger,
        sandbox,
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
        connect: () => netConnect({ host: "127.0.0.1", port: publicServer.port }),
      });

      const alice = makeScope(nodeId, "bot_dl", "acc_alice");
      const bob = makeScope(nodeId, "bot_dl", "acc_bob");

      try {
        // 1. Config validation & sanitized catalog projection never leak browser paths or rules
        const cfg = validateBotRuntimeConfig({
          nodeId,
          platformId: "plat_test",
          platformOrigin: "https://platform.example.com",
          dataDir: dir,
          systemPrompt: "LOCAL_PROMPT",
          browser: {
            enabled: true,
            maxConcurrentContexts: 3,
            executablePath: "/secret/local/chrome-path",
            blockedDomains: ["secret-internal.example.com"],
          },
          models: [{ id: "mock/m2" }],
        });
        const catalog = new BotModelCatalogManager({ config: cfg }).listModels();
        assert.deepEqual(catalog.map(m => m.id), ["mock/m2"]);
        const catalogJson = JSON.stringify(catalog);
        assert.equal(catalogJson.includes("/secret/local/chrome-path"), false);
        assert.equal(catalogJson.includes("secret-internal.example.com"), false);

        // Invalid maxConcurrentContexts (> 4) rejected
        assert.throws(
          () =>
            validateBotRuntimeConfig({
              ...cfg,
              browser: { enabled: true, maxConcurrentContexts: 9 },
            }),
          err => err instanceof BotError && err.code === "protocol/args-invalid",
        );

        // 2. Registry mounts V1 read-only browser tools with requireApproval ONLY on download & ZERO eval tools
        assert.equal(checkCapabilityPackSupport("browser", { hasBrowserProvider: true }).supported, true);
        const tools = assembleBotTools({
          scope: alice,
          ledger,
          browserToolsProvider: (s, ctx) => manager.createToolsForTurn(s, ctx),
        });
        assert.ok(tools.bot_browser_open);
        assert.ok(tools.bot_browser_extract);
        assert.ok(tools.bot_browser_screenshot);
        assert.ok(tools.bot_browser_download);
        assert.equal(tools.bot_browser_open.requireApproval, false);
        assert.equal(tools.bot_browser_extract.requireApproval, false);
        assert.equal(tools.bot_browser_screenshot.requireApproval, false);
        assert.equal(tools.bot_browser_download.requireApproval, true);
        assert.doesNotThrow(() => assertNoForbiddenTools(tools));

        // Any arbitrary JS evaluate tool is permanently banned
        const evilEvalTool = createTool({
          id: "bot_browser_evaluate",
          description: "forbidden",
          inputSchema: z.object({ code: z.string() }),
          execute: async () => ({}),
        });
        assert.throws(
          () => assertNoForbiddenTools({ bot_browser_evaluate: evilEvalTool }),
          err => err instanceof BotError && err.code === "capability/forbidden",
        );

        // 3. Download with `../../evil-report.txt` traversal header -> sanitized strictly into downloads/
        const dlRes = await manager.downloadFile(alice, {
          url: "http://public.example.com/traversal-download",
        });
        assert.equal(dlRes.fileName, "evil-report.txt");
        assert.equal(dlRes.mediaType, "text/plain");
        assert.equal(dlRes.byteLength, okText.length);
        assert.match(dlRes.savedPath, /^downloads\/dlv_[A-Za-z0-9_-]+_evil-report\.txt$/);

        const aliceRoot = await sandbox.ensureUserRoot({ botId: alice.botId, accountId: alice.accountId });
        assert.equal(existsSync(join(aliceRoot, "evil-report.txt")), false);
        assert.equal(existsSync(join(dir, "evil-report.txt")), false);
        assert.equal(existsSync(join(aliceRoot, dlRes.savedPath)), true);

        // Readable by Alice via deliverable read; Bob cannot read Alice's deliverable
        const chunk = await sandbox.readDeliverableChunk(alice, { deliverableId: dlRes.deliverableId });
        assert.deepEqual(Buffer.from(base64Decode(chunk.data)), okText);
        await assert.rejects(
          () => sandbox.readDeliverableChunk(bob, { deliverableId: dlRes.deliverableId }),
          err => err instanceof BotError && err.code === "deliverable/not-found",
        );

        // 4. Oversized download (> maxDownloadBytes=1024) rejected without writing to downloads/
        const dlDir = join(aliceRoot, "downloads");
        const countBefore = readdirSync(dlDir).length;
        await assert.rejects(
          () => manager.downloadFile(alice, { url: "http://public.example.com/oversized-download" }),
          err => err instanceof BotError && err.code === "attachment/too-large",
        );
        assert.equal(readdirSync(dlDir).length, countBefore);

        // 5. Disallowed MIME rejected without writing to downloads/
        await assert.rejects(
          () => manager.downloadFile(alice, { url: "http://public.example.com/bad-mime-download" }),
          err => err instanceof BotError && err.code === "attachment/mime-not-allowed",
        );
        assert.equal(readdirSync(dlDir).length, countBefore);

        // 6. User sandbox total quota enforcement
        await manager.downloadFile(alice, { url: "http://public.example.com/second-ok" });
        await manager.downloadFile(alice, { url: "http://public.example.com/second-ok" });
        await assert.rejects(
          () => manager.downloadFile(alice, { url: "http://public.example.com/second-ok" }),
          err => err instanceof BotError && err.code === "attachment/quota-exceeded",
        );
      } finally {
        await manager.closeAll();
        await publicServer.close();
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test(
    "navigation guard serializes rapid same-page blocked navigations, deduplicates primaryPage guards, handles close races, and fails closed when reset repeatedly fails",
    { timeout: 60_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m2-navguard-"));
      const ledger = new BotLedger(join(dir, "ledger.sqlite"));
      const sandbox = new BotSandboxFs(dir);

      const manager = new BotBrowserManager({
        nodeId,
        config: {
          enabled: true,
          maxConcurrentContexts: 2,
          maxPagesPerContext: 4,
        },
        ledger,
        sandbox,
        resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      });

      const alice = makeScope(nodeId, "bot_navguard", "acc_alice");

      try {
        const entry = await manager.acquireContext(alice.botId, alice.accountId);

        // 1. Primary page guard registration must be deduplicated (only 1 audit entry per blocked data: nav).
        const beforeAuditCount = ledger
          .listBrowserEgressAudit(100)
          .filter(r => r.reason === "blocked_scheme:data:").length;
        await entry.primaryPage
          .goto("data:text/html,<h1>primary-dup-check</h1>", { waitUntil: "domcontentloaded", timeout: 5_000 })
          .catch(() => {});
        await sleep(100);
        assert.equal(entry.primaryPage.url(), "about:blank");
        const afterAuditCount = ledger
          .listBrowserEgressAudit(100)
          .filter(r => r.reason === "blocked_scheme:data:").length;
        assert.equal(afterAuditCount - beforeAuditCount, 1, "primaryPage must not have duplicate framenavigated guards");

        // 2. Same-page rapid sequential chrome:// + data: navigations must neutralize reliably every round.
        const racePage = await entry.context.newPage();
        try {
          for (let round = 0; round < 5; round++) {
            await assert.rejects(
              () => racePage.goto("chrome://version", { waitUntil: "domcontentloaded", timeout: 5_000 }),
              /ERR_INVALID_URL|ERR_BLOCKED_BY_CLIENT/,
            );
            await racePage
              .goto(`data:text/html,<h1>round-${round}</h1>`, { waitUntil: "domcontentloaded", timeout: 5_000 })
              .catch(() => {});
            await sleep(100);
            assert.equal(
              racePage.url(),
              "about:blank",
              `round ${round}: same-page chrome:// followed by data: must settle on about:blank`,
            );
          }
        } finally {
          await racePage.close().catch(() => {});
        }

        // 3. Closing a page during disallowed navigation neutralization must not throw or leak errors.
        const closingPage = await entry.context.newPage();
        await closingPage
          .goto("data:text/html,<h1>closing-race</h1>", { waitUntil: "commit", timeout: 5_000 })
          .catch(() => {});
        await closingPage.close();
        await sleep(50);
        assert.equal(closingPage.isClosed(), true);

        // 4. Fail-closed: if resetting to about:blank fails repeatedly, the guard must close the page and audit it.
        const failClosedPage = await entry.context.newPage();
        const originalGoto = failClosedPage.goto.bind(failClosedPage);
        let resetAttempts = 0;
        failClosedPage.goto = (url, opts) => {
          if (url === "about:blank") {
            resetAttempts++;
            return Promise.reject(new Error("injected about:blank reset failure"));
          }
          return originalGoto(url, opts);
        };
        await originalGoto("data:text/html,<h1>stuck-page</h1>", { waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => {});
        for (let i = 0; i < 30 && !failClosedPage.isClosed(); i++) {
          await sleep(25);
        }
        assert.equal(failClosedPage.isClosed(), true, "page must be closed fail-closed when neutralization repeatedly fails");
        assert.ok(resetAttempts >= 3, `expected >= 3 neutralization attempts before fail-closed close, got ${resetAttempts}`);
        assert.ok(
          ledger.listAudit(100).some(a => a.event === "browser.navigation_guard_closed_page" && a.outcome === "blocked"),
          "fail-closed page closure must be audited",
        );
      } finally {
        await manager.closeAll();
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
