import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { ExecRunner, evaluateExecPolicy, ComputerError } from "../lib/index.js";

test("exec-policy: hard refuses privilege escalation, TCC/security tampering, and sensitive key paths", () => {
  const daemonDataDir = "/Users/test/.cetus-computer-daemon";
  const deniedCases = [
    { command: "sudo ls /" },
    { bin: "sudo", args: ["ls"] },
    { bin: "/usr/bin/su", args: ["-"] },
    { command: "osascript -e 'do shell script \"id\" with administrator privileges'" },
    { command: "tccutil reset ScreenCapture dev.cetus.computer-helper" },
    { command: "sqlite3 '/Library/Application Support/com.apple.TCC/TCC.db' 'select * from access'" },
    { command: "csrutil status && spctl --master-disable" },
    { command: "pfctl -d" },
    { command: "security find-generic-password -s github -w" },
    { bin: "security", args: ["dump-keychain"] },
    { command: "cat ~/.ssh/id_ed25519" },
    { command: "cat $HOME/.ssh/authorized_keys" },
    { bin: "/bin/cat", args: [join(homedir(), ".ssh", "config")] },
    { command: "ls /Volumes/EXT-1TB/android-toolchain/keys/platform-root" },
    { command: "cat /Volumes/EXT-1TB/docker/bot-runtime/bot.env" },
    { command: "cat /Volumes/EXT-1TB/docker/bot-runtime/config/node-ed25519.pem" },
    { command: "cat ~/Library/Keychains/login.keychain-db" },
    { command: "cat /tmp/release.keystore" },
    { command: `cat ${daemonDataDir}/auth.token` },
    { command: "echo aWQ= | base64 -d | sh" },
    { command: "ls", cwd: "~/.ssh" },
    { command: "ls", cwd: daemonDataDir },
  ];

  for (const req of deniedCases) {
    const decision = evaluateExecPolicy(req, [daemonDataDir]);
    assert.equal(decision.allowed, false, `Expected policy to reject: ${JSON.stringify(req)}`);
  }

  const allowedCases = [
    { bin: "/bin/echo", args: ["hello"] },
    { command: "sw_vers && df -h" },
    { command: "git status -sb", cwd: "/tmp" },
  ];
  for (const req of allowedCases) {
    const decision = evaluateExecPolicy(req, [daemonDataDir]);
    assert.equal(decision.allowed, true, `Expected policy to allow: ${JSON.stringify(req)} (got ${decision.reason})`);
  }
});

test("exec-runner: executes safe commands, redacts tokens, truncates output to 32 KiB, and enforces timeout & abort", async () => {
  const customSecret = "super_secret_daemon_bridge_key_9876543210abcdef";
  const runner = new ExecRunner({
    defaultTimeoutMs: 5_000,
    maxTimeoutMs: 120_000,
    maxOutputBytes: 32_768,
    extraSecrets: () => [customSecret],
  });

  // Denied command rejects with computer/exec-denied before spawning.
  await assert.rejects(
    () => runner.run({ command: "sudo id" }),
    (err) => err instanceof ComputerError && err.code === "computer/exec-denied",
  );

  // Invalid timeout rejected.
  await assert.rejects(
    () => runner.run({ bin: "/bin/echo", args: ["hi"], timeoutMs: -5 }),
    (err) => err instanceof ComputerError && err.code === "computer/invalid-argument",
  );

  // Secret redaction in output.
  const redactRes = await runner.run({
    bin: process.execPath,
    args: [
      "-e",
      `console.log("ghp_1234567890abcdef sk-proj-abcdefghijklmnop Bearer tok_abcdef1234567890 API_KEY=mysecretvalue123 ${customSecret}");`,
    ],
    timeoutMs: 999_999, // clamped to 120_000
  });
  assert.equal(redactRes.ok, true);
  assert.equal(redactRes.effectiveTimeoutMs, 120_000);
  assert.doesNotMatch(redactRes.stdout, /ghp_1234567890abcdef/);
  assert.doesNotMatch(redactRes.stdout, /sk-proj-abcdefghijklmnop/);
  assert.doesNotMatch(redactRes.stdout, /tok_abcdef1234567890/);
  assert.doesNotMatch(redactRes.stdout, /mysecretvalue123/);
  assert.doesNotMatch(redactRes.stdout, new RegExp(customSecret));
  assert.match(redactRes.stdout, /\[REDACTED\]/);

  // 32 KiB combined output truncation.
  const bigRes = await runner.run({
    bin: process.execPath,
    args: ["-e", "process.stdout.write('A'.repeat(40000)); process.stderr.write('B'.repeat(10000));"],
  });
  assert.equal(bigRes.ok, true);
  assert.equal(bigRes.truncated, true);
  assert.ok(Buffer.byteLength(bigRes.stdout, "utf8") + Buffer.byteLength(bigRes.stderr, "utf8") <= 32_768);

  // Timeout kills hung command cleanly.
  const timeoutRes = await runner.run({
    bin: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000);"],
    timeoutMs: 150,
  });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.timedOut, true);

  // abortAll (E-Stop) kills in-flight child process group immediately.
  const pending = runner.run({
    bin: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000);"],
    timeoutMs: 10_000,
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(runner.activeCount, 1);
  const abortedCount = runner.abortAll("estop-test");
  assert.equal(abortedCount, 1);
  const abortedRes = await pending;
  assert.equal(abortedRes.aborted, true);
  assert.equal(abortedRes.ok, false);
  assert.equal(runner.activeCount, 0);
});
