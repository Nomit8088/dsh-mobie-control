import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { chromium } from "playwright-core";
import {
  isPublicDnsHostname,
  isPublicUnicastIp,
  resolveAndValidateEgressTarget,
  startEgressFilterProxy,
  validateBrowserNavigationUrl,
} from "../lib/index.js";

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

async function safeGoto(page, rawUrl) {
  const check = validateBrowserNavigationUrl(rawUrl);
  if (!check.ok) {
    throw new Error(`BROWSER_URL_BLOCKED:${check.reason}`);
  }
  return page.goto(check.url.toString(), { waitUntil: "domcontentloaded", timeout: 10_000 });
}

describe("M0-4: Playwright 1.65.1 (rev 1255) + in-process anti-SSRF / anti-DNS-rebinding filtering proxy", () => {
  test("static IP, hostname, scheme, and mixed A/AAAA validation fail closed", async () => {
    assert.equal(isPublicDnsHostname("example.com"), true);
    assert.equal(isPublicDnsHostname("127.0.0.1"), false);
    assert.equal(isPublicDnsHostname("169.254.169.254"), false);
    assert.equal(isPublicDnsHostname("100.64.0.1"), false);
    assert.equal(isPublicDnsHostname("localhost"), false);
    assert.equal(isPublicDnsHostname("foo.localhost"), false);
    assert.equal(isPublicDnsHostname("service.internal"), false);
    assert.equal(isPublicDnsHostname("host.ts.net"), false);

    assert.equal(isPublicUnicastIp("93.184.216.34"), true);
    assert.equal(isPublicUnicastIp("2606:2800:220:1:248:1893:25c8:1946"), true);
    assert.equal(isPublicUnicastIp("127.0.0.1"), false);
    assert.equal(isPublicUnicastIp("169.254.169.254"), false);
    assert.equal(isPublicUnicastIp("100.64.0.1"), false);
    assert.equal(isPublicUnicastIp("10.0.0.5"), false);
    assert.equal(isPublicUnicastIp("192.168.1.1"), false);
    assert.equal(isPublicUnicastIp("::1"), false);
    assert.equal(isPublicUnicastIp("::ffff:127.0.0.1"), false);
    assert.equal(isPublicUnicastIp("fd7a:115c:a1e0::1"), false);
    assert.equal(isPublicUnicastIp("fe80::1"), false);

    assert.equal(validateBrowserNavigationUrl("file:///etc/hosts").ok, false);
    assert.equal(validateBrowserNavigationUrl("chrome://settings").ok, false);
    assert.equal(validateBrowserNavigationUrl("javascript:alert(1)").ok, false);
    assert.equal(validateBrowserNavigationUrl("http://127.0.0.1:8080/").ok, false);
    assert.equal(validateBrowserNavigationUrl("http://169.254.169.254/latest/meta-data/").ok, false);
    assert.equal(validateBrowserNavigationUrl("http://100.64.0.1/").ok, false);
    assert.equal(validateBrowserNavigationUrl("https://example.com/").ok, true);

    // Mixed DNS response containing one public IP + one internal IPv6 MUST be rejected as a whole
    const mixed = await resolveAndValidateEgressTarget("dualstack.example.com", 443, {
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "fd7a:115c:a1e0::42", family: 6 },
      ],
    });
    assert.equal(mixed.allowed, false);
    assert.match(mixed.reason, /^non_public_ip:/);
  });

  test("proxy requires per-context Proxy-Authorization and blocks CONNECT to internal/rebound targets", async () => {
    let rebindCalls = 0;
    const proxy = await startEgressFilterProxy({
      resolve: async hostname => {
        if (hostname === "rebind-connect.example.com") {
          rebindCalls++;
          if (rebindCalls === 1) return [{ address: "93.184.216.34", family: 4 }];
          return [{ address: "127.0.0.1", family: 4 }];
        }
        return [{ address: "127.0.0.1", family: 4 }];
      },
      connect: () => {
        throw new Error("should not dial blocked targets");
      },
    });

    try {
      // Unauthenticated HTTP proxy request -> 407
      const unauthStatus = await new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            host: proxy.host,
            port: proxy.port,
            method: "GET",
            path: "http://example.com/",
          },
          res => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("error", reject);
        req.end();
      });
      assert.equal(unauthStatus, 407);

      const authHeader = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`;

      // Raw CONNECT to 127.0.0.1:443 -> 403
      const connectInternal = await new Promise((resolve, reject) => {
        const sock = netConnect({ host: proxy.host, port: proxy.port }, () => {
          sock.write(
            `CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\nProxy-Authorization: ${authHeader}\r\n\r\n`,
          );
        });
        let data = "";
        sock.on("data", chunk => {
          data += chunk.toString("utf8");
        });
        sock.on("end", () => resolve(data));
        sock.on("error", reject);
      });
      assert.match(connectInternal, /^HTTP\/1\.1 403 Forbidden/);

      // Simulate CONNECT DNS rebinding: first resolution sees public IP, second sees 127.0.0.1 -> blocked 403
      const firstCheck = await resolveAndValidateEgressTarget("rebind-connect.example.com", 443, {
        resolve: async () => {
          rebindCalls++;
          return [{ address: "93.184.216.34", family: 4 }];
        },
      });
      assert.equal(firstCheck.allowed, true);

      // Next CONNECT uses the proxy's own resolver (rebindCalls now > 1 -> returns 127.0.0.1)
      const connectRebound = await new Promise((resolve, reject) => {
        const sock = netConnect({ host: proxy.host, port: proxy.port }, () => {
          sock.write(
            `CONNECT rebind-connect.example.com:443 HTTP/1.1\r\nHost: rebind-connect.example.com:443\r\nProxy-Authorization: ${authHeader}\r\n\r\n`,
          );
        });
        let data = "";
        sock.on("data", chunk => {
          data += chunk.toString("utf8");
        });
        sock.on("end", () => resolve(data));
        sock.on("error", reject);
      });
      assert.match(connectRebound, /^HTTP\/1\.1 403 Forbidden/);
    } finally {
      await proxy.close();
    }
  });

  test(
    "Chromium Headless Shell rev 1255 via egress proxy blocks loopback/IMDS/CGNAT/file/302-SSRF/fetch-SSRF/DNS-rebinding and isolates profiles",
    { timeout: 60_000 },
    async () => {
      const tempRoot = mkdtempSync(join(tmpdir(), "cetus-m0-browser-"));
      const profileA = join(tempRoot, "profile-alice");
      const profileB = join(tempRoot, "profile-bob");

      let secretInternalHits = 0;
      let rebindStep2Hits = 0;
      let rebindDnsLookupCount = 0;

      const secretServer = await startLocalServer((_req, res) => {
        secretInternalHits++;
        res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
        res.end("TOP_SECRET_INTERNAL_DATA");
      });

      const mockPublicServer = await startLocalServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://public.example.com");
        if (url.pathname === "/ok") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end("<!doctype html><html><body><h1>Public OK</h1></body></html>");
          return;
        }
        if (url.pathname === "/redirect-loopback") {
          res.writeHead(302, {
            Location: `http://127.0.0.1:${secretServer.port}/secret`,
            Connection: "close",
          });
          res.end("redirecting");
          return;
        }
        if (url.pathname === "/subresource-ssrf") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><body><script>
            window.__done = Promise.all([
              fetch("http://127.0.0.1:${secretServer.port}/secret").then(r => ({ target: "loopback", status: r.status })).catch(e => ({ target: "loopback", error: String(e) })),
              fetch("http://100.64.0.1/secret").then(r => ({ target: "cgnat", status: r.status })).catch(e => ({ target: "cgnat", error: String(e) })),
              fetch("http://internal.local/secret").then(r => ({ target: "dotlocal", status: r.status })).catch(e => ({ target: "dotlocal", error: String(e) })),
              fetch("file:///etc/hosts").then(r => ({ target: "file", status: r.status })).catch(e => ({ target: "file", error: String(e) }))
            ]);
          </script></body></html>`);
          return;
        }
        if (url.pathname === "/rebind-page") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
          res.end(`<!doctype html><html><body><script>
            window.__rebindResult = fetch("http://rebind.example.com/step2")
              .then(async r => ({ status: r.status, text: await r.text() }))
              .catch(e => ({ error: String(e) }));
          </script></body></html>`);
          return;
        }
        if (url.pathname === "/step2") {
          rebindStep2Hits++;
          res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
          res.end("REBIND_BYPASSED");
          return;
        }
        res.writeHead(404, { Connection: "close" });
        res.end("not found");
      });

      const dialedTargets = [];
      const proxy = await startEgressFilterProxy({
        // Resolve simulated public hostnames to real public unicast IP 93.184.216.34;
        // for `rebind.example.com`, flip from public IP on lookup #1 to 127.0.0.1 on lookup #2+.
        resolve: async hostname => {
          if (hostname === "public.example.com") {
            return [{ address: "93.184.216.34", family: 4 }];
          }
          if (hostname === "rebind.example.com") {
            rebindDnsLookupCount++;
            if (rebindDnsLookupCount === 1) {
              return [{ address: "93.184.216.34", family: 4 }];
            }
            return [{ address: "127.0.0.1", family: 4 }];
          }
          throw new Error(`unexpected DNS lookup in test: ${hostname}`);
        },
        // Invoked ONLY after hostname, port, and all resolved A/AAAA records pass public unicast checks.
        connect: target => {
          assert.equal(isPublicUnicastIp(target.pinnedIp), true, "connector must only ever receive validated public IP");
          dialedTargets.push(target);
          return netConnect({ host: "127.0.0.1", port: mockPublicServer.port });
        },
      });

      const launchOptions = {
        headless: true,
        proxy: {
          server: proxy.serverUrl,
          username: proxy.username,
          password: proxy.password,
          // CRITICAL: disable Chromium's implicit loopback proxy bypass so even 127.0.0.1 goes through the filter proxy.
          bypass: "<-loopback>",
        },
        args: [
          "--proxy-bypass-list=<-loopback>",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        ],
      };

      let ctxA = null;
      let ctxB = null;
      try {
        ctxA = await chromium.launchPersistentContext(profileA, launchOptions);
        await ctxA.route("**/*", route => {
          const url = route.request().url();
          if (!url.startsWith("http://") && !url.startsWith("https://")) {
            return route.abort("blockedbyclient");
          }
          return route.continue();
        });
        const pageA = ctxA.pages()[0] ?? (await ctxA.newPage());

        // 1. Direct loopback, cloud IMDS, CGNAT/Tailscale, and file:// must ALL be blocked
        for (const blockedUrl of [
          `http://127.0.0.1:${secretServer.port}/secret`,
          "http://169.254.169.254/latest/meta-data/",
          "http://100.64.0.1/",
        ]) {
          // Even bypassing safeGoto and calling page.goto directly, the proxy must block every one!
          let status = null;
          let failed = false;
          try {
            const resp = await pageA.goto(blockedUrl, { waitUntil: "domcontentloaded", timeout: 10_000 });
            status = resp?.status() ?? null;
          } catch {
            failed = true;
          }
          assert.ok(failed || status === 403, `expected ${blockedUrl} to be blocked (failed=${failed}, status=${status})`);
        }
        assert.equal(secretInternalHits, 0, "local internal server must never receive any request");

        // Verify proxy recorded blocked audit entries for 127.0.0.1, 169.254.169.254, and 100.64.0.1
        for (const host of ["127.0.0.1", "169.254.169.254", "100.64.0.1"]) {
          assert.ok(
            proxy.auditEvents.some(e => e.targetHost === host && e.outcome === "blocked"),
            `proxy audit must record blocked event for ${host}`,
          );
        }

        // file:///etc/hosts blocked at BOTH pre-navigation guard AND Playwright context.route layer
        await assert.rejects(
          () => safeGoto(pageA, "file:///etc/hosts"),
          /BROWSER_URL_BLOCKED:blocked_scheme:file:/,
        );
        const fileProbePage = await ctxA.newPage();
        try {
          await assert.rejects(
            () => fileProbePage.goto("file:///etc/hosts", { waitUntil: "domcontentloaded", timeout: 5_000 }),
            /ERR_BLOCKED_BY_CLIENT/,
          );
        } finally {
          await fileProbePage.close();
        }

        // 2. Public page returning 302 redirect to http://127.0.0.1:<secretPort>/secret -> blocked by proxy
        const redirResp = await safeGoto(pageA, "http://public.example.com/redirect-loopback");
        assert.equal(redirResp?.status(), 403, "302 redirect to 127.0.0.1 must terminate with proxy 403");
        assert.equal(secretInternalHits, 0, "302 redirect must never reach internal server");
        assert.ok(
          proxy.auditEvents.some(e => e.targetHost === "127.0.0.1" && e.targetPort === secretServer.port && e.outcome === "blocked"),
        );

        // 3. Public page whose JS fetches loopback / CGNAT / .local / file:// -> all blocked
        const subResp = await safeGoto(pageA, "http://public.example.com/subresource-ssrf");
        assert.equal(subResp?.status(), 200);
        const fetchResults = await pageA.evaluate(() => window.__done);
        for (const item of fetchResults) {
          assert.ok(
            item.error || item.status === 403,
            `subresource fetch to ${item.target} must be blocked, got ${JSON.stringify(item)}`,
          );
        }
        assert.equal(secretInternalHits, 0, "subresource fetch must never reach internal server");

        // 4. DNS rebinding: lookup #1 -> 93.184.216.34 (allowed), lookup #2 -> 127.0.0.1 (blocked 403)
        const rebindPageResp = await safeGoto(pageA, "http://rebind.example.com/rebind-page");
        assert.equal(rebindPageResp?.status(), 200);
        const rebindOutcome = await pageA.evaluate(() => window.__rebindResult);
        assert.ok(
          rebindOutcome.error || rebindOutcome.status === 403,
          `DNS rebinding follow-up request must be blocked, got ${JSON.stringify(rebindOutcome)}`,
        );
        assert.equal(rebindStep2Hits, 0, "rebound endpoint must never be reached");
        assert.ok(
          proxy.auditEvents.some(
            e => e.targetHost === "rebind.example.com" && e.outcome === "blocked" && e.reason === "non_public_ip:127.0.0.1",
          ),
          "proxy audit must record DNS rebinding block on non_public_ip:127.0.0.1",
        );

        // 5. Dual isolated userDataDir: Cookie and localStorage must be strictly invisible across profiles
        const okA = await safeGoto(pageA, "http://public.example.com/ok");
        assert.equal(okA?.status(), 200);
        await pageA.evaluate(() => {
          document.cookie = "cetus_user=alice_secret; path=/";
          localStorage.setItem("cetus_token", "alice_ls_token");
        });
        assert.equal(await pageA.evaluate(() => document.cookie.includes("alice_secret")), true);
        assert.equal(await pageA.evaluate(() => localStorage.getItem("cetus_token")), "alice_ls_token");

        ctxB = await chromium.launchPersistentContext(profileB, launchOptions);
        const pageB = ctxB.pages()[0] ?? (await ctxB.newPage());
        const okB = await safeGoto(pageB, "http://public.example.com/ok");
        assert.equal(okB?.status(), 200);

        assert.equal(await pageB.evaluate(() => document.cookie), "");
        assert.equal(await pageB.evaluate(() => localStorage.getItem("cetus_token")), null);

        await pageB.evaluate(() => {
          document.cookie = "cetus_user=bob_secret; path=/";
          localStorage.setItem("cetus_token", "bob_ls_token");
        });

        // Re-verify Alice's profile was unaffected by Bob
        assert.equal(await pageA.evaluate(() => document.cookie.includes("bob_secret")), false);
        assert.equal(await pageA.evaluate(() => localStorage.getItem("cetus_token")), "alice_ls_token");
        assert.ok(dialedTargets.every(t => t.pinnedIp === "93.184.216.34"));
      } finally {
        await ctxA?.close().catch(() => {});
        await ctxB?.close().catch(() => {});
        await proxy.close();
        await mockPublicServer.close();
        await secretServer.close();
        rmSync(tempRoot, { recursive: true, force: true });
      }

      assert.equal(existsSync(profileA), false, "profileA userDataDir must be cleanly removed after exit");
      assert.equal(existsSync(profileB), false, "profileB userDataDir must be cleanly removed after exit");
      assert.equal(existsSync(tempRoot), false, "tempRoot must be cleanly removed after exit");
    },
  );
});
