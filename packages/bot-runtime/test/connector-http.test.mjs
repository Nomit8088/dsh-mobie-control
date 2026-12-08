import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { requestConnectorJson, resolveConnectorDestination } from "../lib/connector-http.js";

const testHost = "forge.example.test";
const publicIp = "93.184.215.14";
const privateIp = "10.0.0.3";
const privateUrl = `https://${testHost}`;
const allowlist = [{ host: testHost, ports: [443, 8080], allowHttp: true, allowedConnectors: ["gitlab"] }];
const neverAbort = new AbortController().signal;

function resolve(url, addresses, kind = "gitlab", allowed = false, rules = allowlist) {
  return resolveConnectorDestination(url, kind, allowed, {
    allowlist: rules,
    resolve: async () => addresses.map(address => ({ address, family: address.includes(":") ? 6 : 4 })),
  }, neverAbort);
}

const blocked = { code: "connector/target-blocked" };

test("connector egress requires both exact node allowlisting and account permission", async () => {
  assert.equal((await resolve(privateUrl, [privateIp], "gitlab", true)).pinnedIp, privateIp);
  assert.equal((await resolve(`${privateUrl}/vault.git`, ["fd12::1"], "obsidian", true)).intranet, true);
  await assert.rejects(resolve(privateUrl, [privateIp]), blocked);
  await assert.rejects(resolve(privateUrl, [privateIp], "cteam", true), blocked);
  await assert.rejects(resolve(`${privateUrl}:444`, [privateIp], "gitlab", true), blocked);
  await assert.rejects(resolve(`https://other.${testHost}`, [privateIp], "gitlab", true), blocked);
  await assert.rejects(resolve(`http://${testHost}:8080`, [privateIp], "obsidian", true), blocked);
  await assert.rejects(resolve("http://public.example.test", [publicIp]), blocked);
  assert.equal((await resolve(`http://${testHost}:8080`, [privateIp], "gitlab", true)).port, 8080);
  assert.equal((await resolve("https://public.example.test", [publicIp])).intranet, false);
  await assert.rejects(resolve("https://public.example.test", [publicIp, privateIp]), blocked);
  await assert.rejects(resolve("https://public.example.test", [privateIp], "gitlab", true), blocked);
});

test("connector egress rejects all DNS answers when one address is blocked even on intranet", async () => {
  for (const address of ["127.42.0.1", "::1", "169.254.0.1", "100.100.0.1", "fd7a:115c:a1e0::1", "ff02::1", "::ffff:127.0.0.1", "fe80::1", "0.0.0.0"]) {
    await assert.rejects(resolve(privateUrl, [privateIp, address], "gitlab", true), blocked);
  }
  await assert.rejects(resolve(`${privateUrl}/%2e%2e/`, [privateIp], "gitlab", true), blocked);
  await assert.rejects(resolve("https://user:token@forge.example.test", [privateIp], "gitlab", true), blocked);
});

test("HTTP connector uses pinned lookup, encodes path parameters and refuses any redirect", async t => {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    assert.equal(req.headers["private-token"], "fixture-token");
    if (req.url.startsWith("/redirect")) {
      res.writeHead(302, { location: "https://other.example.test/collect" }).end();
    } else {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const network = {
    allowlist,
    resolve: async () => [{ address: privateIp, family: 4 }],
    dial(url, opts, onResponse) {
      assert.equal(url.hostname, testHost);
      assert.equal(opts.servername, testHost);
      assert.equal(opts.rejectUnauthorized, true);
      opts.lookup(url.hostname, {}, (err, address, family) => {
        assert.equal(err, null);
        assert.equal(address, privateIp);
        assert.equal(family, 4);
      });
      return request({ hostname: "127.0.0.1", port: server.address().port, path: url.pathname + url.search,
        method: opts.method, headers: opts.headers, signal: opts.signal }, onResponse);
    },
  };
  const send = segments => requestConnectorJson({
    baseUrl: privateUrl, kind: "gitlab", network, access: () => ({ intranetAllowed: true }), signal: neverAbort,
    input: { segments, query: { search: "a/?" }, headers: { "PRIVATE-TOKEN": "fixture-token" } },
  });
  assert.deepEqual(await send(["projects", "owner/project"]), { ok: true });
  await assert.rejects(send(["redirect"]), blocked);
  assert.deepEqual(paths, ["/projects/owner%2Fproject?search=a%2F%3F", "/redirect?search=a%2F%3F"]);
});

test("request rechecks the intranet grant after async DNS and before dial", async () => {
  let intranetAllowed = true;
  let release;
  const request = requestConnectorJson({
    baseUrl: privateUrl, kind: "gitlab", access: () => ({ intranetAllowed }),
    network: { allowlist, resolve: () => new Promise(resolve => { release = resolve; }), dial: () => assert.fail("unexpected dial") },
    input: { segments: ["api"], headers: {} }, signal: neverAbort,
  });
  intranetAllowed = false;
  release([{ address: privateIp, family: 4 }]);
  await assert.rejects(request, blocked);
});
