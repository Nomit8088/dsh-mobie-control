import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { Agent as HttpsAgent } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { WebSocket } from "ws";
import {
  AuditLogger,
  ControlStateMachine,
  SensitiveAppPolicy,
  StreamServer,
  collectMacHostProfile,
  ensureAuthTokenFile,
  isTailnetIpv4,
  loadOrGenerateTlsMaterial,
  localTailnetIpv4Addresses,
  parseDfOutput,
  parseVmStatFreeGb,
  pickTailnetIpv4,
  redactSecrets,
  resolveDaemonConfig,
} from "../lib/index.js";

test("config & tls: validates Tailscale IPv4, auth token entropy, socket path length, and loopback bridge URL", async () => {
  assert.equal(isTailnetIpv4("100.102.47.126"), true);
  assert.equal(isTailnetIpv4("100.64.0.1"), true);
  assert.equal(isTailnetIpv4("100.127.255.254"), true);
  assert.equal(isTailnetIpv4("100.63.0.1"), false);
  assert.equal(isTailnetIpv4("100.128.0.1"), false);
  assert.equal(isTailnetIpv4("0.0.0.0"), false);
  assert.equal(isTailnetIpv4("127.0.0.1"), false);
  assert.equal(isTailnetIpv4("192.168.1.10"), false);

  assert.equal(pickTailnetIpv4("100.102.47.126", ["100.102.47.126"]), "100.102.47.126");
  assert.throws(() => pickTailnetIpv4("0.0.0.0", ["100.102.47.126"]), /Tailscale IPv4/);
  assert.throws(() => pickTailnetIpv4("100.100.1.2", ["100.102.47.126"]), /not assigned/);
  assert.throws(() => pickTailnetIpv4(undefined, []), /no local Tailscale IPv4/);

  const dir = await mkdtemp(join(tmpdir(), "cetus-cfg-"));
  try {
    const tokenFile = join(dir, "auth.token");
    const token = await ensureAuthTokenFile(tokenFile);
    assert.equal(token.length, 64);
    const st = await stat(tokenFile);
    assert.equal(st.mode & 0o777, 0o600);

    // Reject weak secret.
    await assert.rejects(
      () =>
        resolveDaemonConfig({
          dataDir: dir,
          authToken: "short-weak-token",
          availableTailnetIpv4: ["100.102.47.126"],
        }),
      /256-bit entropy/,
    );

    // Reject overly long Unix socket path (>100 UTF-8 bytes).
    await assert.rejects(
      () =>
        resolveDaemonConfig({
          dataDir: dir,
          authTokenFile: tokenFile,
          socketPath: "/" + "a".repeat(105) + ".sock",
          availableTailnetIpv4: ["100.102.47.126"],
        }),
      /sun_path limit/,
    );

    // Reject non-loopback reverse bridge URL.
    await assert.rejects(
      () =>
        resolveDaemonConfig({
          dataDir: dir,
          authTokenFile: tokenFile,
          reverseBridgeUrl: "ws://100.102.47.126:8789/internal/computer/v1",
          availableTailnetIpv4: ["100.102.47.126"],
        }),
      /loopback/,
    );

    const valid = await resolveDaemonConfig({
      dataDir: dir,
      authTokenFile: tokenFile,
      availableTailnetIpv4: ["100.102.47.126"],
    });
    assert.equal(valid.streamBindHost, "100.102.47.126");
    assert.equal(valid.authToken, token);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("audit: redacts secrets and persists 0600 JSONL without leaking raw tokens or typed text", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cetus-audit-"));
  try {
    const logPath = join(dir, "audit.jsonl");
    const secret = randomBytes(32).toString("hex");
    const audit = new AuditLogger({ filePath: logPath, secrets: [secret] });
    audit.log({
      event: "test.event",
      outcome: "ok",
      summary: `token=${secret} Bearer abcdef1234567890 ghp_secret12345678`,
      details: {
        ticket: "raw-ticket-value",
        text: "my-secret-password",
        safeField: "visible-ok",
      },
    });
    await audit.flush();

    const st = await stat(logPath);
    assert.equal(st.mode & 0o777, 0o600);
    const content = await readFile(logPath, "utf8");
    assert.doesNotMatch(content, new RegExp(secret));
    assert.doesNotMatch(content, /raw-ticket-value/);
    assert.doesNotMatch(content, /my-secret-password/);
    assert.doesNotMatch(content, /ghp_secret12345678/);
    assert.match(content, /visible-ok/);
    assert.equal(redactSecrets("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"), "[REDACTED]");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("host-profile: parses df/vm_stat cleanly and collects real MacHostProfile without exposing system snapshots", async () => {
  const dfSample = [
    "Filesystem 1024-blocks Used Available Capacity Mounted on",
    "/dev/disk3s1s1 482797652 10485760 209715200 5% /",
    "devfs 200 200 0 100% /dev",
    "/dev/disk3s6 482797652 2097152 209715200 1% /System/Volumes/VM",
    "/dev/disk6s1 976762584 209715200 767047384 22% /Volumes/EXT-1TB",
    "/dev/disk7s1 100000 50000 50000 50% /Volumes/.timemachine/local",
  ].join("\n");
  const disks = parseDfOutput(dfSample);
  assert.deepEqual(
    disks.map((d) => d.mountPoint),
    ["/", "/Volumes/EXT-1TB"],
  );

  const vmSample = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               100000.",
    "Pages active:                             200000.",
    "Pages inactive:                           150000.",
    "Pages speculative:                         12144.",
    "Pages purgeable:                               0.",
  ].join("\n");
  const freeGb = parseVmStatFreeGb(vmSample);
  assert.ok(freeGb !== null && freeGb > 3.5 && freeGb < 4.5);

  const profile = await collectMacHostProfile({
    helperStatus: null,
    sensitiveAppPolicy: new SensitiveAppPolicy(),
  });
  assert.ok(profile.osVersion.includes("macOS"));
  assert.ok(profile.cpuCores >= 1);
  assert.ok(profile.memoryGb >= 1);
  assert.ok(profile.disks.some((d) => d.mountPoint === "/"));
  assert.ok(profile.disks.every((d) => d.mountPoint === "/" || /^\/Volumes\/[^/]+$/.test(d.mountPoint)));
  assert.ok(profile.installedApps.length <= 80);
});

test("stream-auth: real local Tailscale utun IPv4 bind and TLS SPKI verification", async (t) => {
  const tailnetIps = localTailnetIpv4Addresses();
  if (tailnetIps.length === 0) {
    t.skip("No local Tailscale IPv4 interface present");
    return;
  }
  const bindIp = tailnetIps[0];
  const dir = await mkdtemp(join(tmpdir(), "cetus-utun-"));
  const sm = new ControlStateMachine();
  const helper = {
    isConnected: false,
    async start() {},
    async stop() {},
    onFrame() {
      return () => {};
    },
    async getStatus() {
      throw new Error("not used");
    },
    async captureFrame() {
      throw new Error("not used");
    },
    async startStream() {
      return { ok: true, fps: 4, width: 1280, height: 800 };
    },
    async updateStream() {
      return { ok: true, fps: 4, width: 1280, height: 800 };
    },
    async requestKeyframe() {
      return { ok: true, byteLength: 0 };
    },
    async stopStream() {
      return { ok: true };
    },
    async mouse() {
      return { ok: true };
    },
    async keyboard() {
      return { ok: true };
    },
    async releaseModifiers() {
      return { ok: true, releasedModifiers: 8 };
    },
    async openApp() {
      return { ok: true };
    },
  };

  let server;
  try {
    const tls = await loadOrGenerateTlsMaterial({
      certPath: join(dir, "cert.pem"),
      keyPath: join(dir, "key.pem"),
      metaPath: join(dir, "meta.json"),
      tailnetAddresses: [bindIp],
    });
    server = new StreamServer({
      bindHost: bindIp,
      port: 0,
      tls,
      controlState: sm,
      helper,
      displayWidth: 1280,
      displayHeight: 800,
    });
    const bound = await server.start();
    assert.equal(bound.host, bindIp);

    const ticket = sm.issueStreamTicket({
      accountId: "acc_admin",
      deviceId: "dev_utun",
      registrationId: "reg_utun",
      authEpoch: "1",
    });

    const parsed = new URL(bound.tailnetUrl);
    let verifiedSpki = "";
    const agent = new HttpsAgent({ rejectUnauthorized: false });
    agent.createConnection = () => {
      const sock = tlsConnect({ host: parsed.hostname, port: Number(parsed.port), rejectUnauthorized: false });
      sock.once("secureConnect", () => {
        const x509 = sock.getPeerX509Certificate();
        const der = x509.publicKey.export({ type: "spki", format: "der" });
        verifiedSpki = createHash("sha256").update(der).digest().toString("base64url");
        if (verifiedSpki !== tls.spkiFingerprint) {
          sock.destroy(new Error("SPKI mismatch"));
        }
      });
      return sock;
    };

    const ws = new WebSocket(bound.tailnetUrl, { agent });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    assert.equal(verifiedSpki, tls.spkiFingerprint);

    const ready = await new Promise((resolve, reject) => {
      ws.once("message", (d) => resolve(JSON.parse(d.toString("utf8"))));
      ws.once("error", reject);
      ws.send(JSON.stringify({ t: "auth", sessionId: ticket.sessionId, ticket: ticket.ticket }));
    });
    assert.equal(ready.t, "ready");
    ws.close();
  } finally {
    if (server) await server.stop();
    sm.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
