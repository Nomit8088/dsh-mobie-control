import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, createReadStream, renameSync, unlinkSync } from "node:fs";
import { open } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { checkOllama } from "../review-proxy.mjs";
import { ensure, exists, privateDirectory, ReviewError } from "./state.mjs";

const run = promisify(execFile);
const LOOPBACK = "127.0.0.1";
const MAX_BYTES = 16 * 1024 ** 3;
const fileStream = path => createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK });

export function environment(home) {
  return { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...(process.platform === "linux" && process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) };
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of fileStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyBinary(state) {
  if (state.reusePort) return;
  const binary = exists(state.binary);
  ensure(binary?.isFile() && [0, process.getuid()].includes(binary.uid) && !(binary.mode & 0o022)
    && binary.mode & 0o111, "unsafe-binary");
  const sha256 = await digest(state.binary);
  ensure(state.binaryHash === undefined || state.binaryHash === sha256, "binary-changed");
  state.binaryHash = sha256;
}

export async function gguf(stateDir, sha256, source) {
  const path = join(stateDir, `${sha256}.gguf`);
  const file = exists(path);
  if (file) {
    ensure(file.isFile() && file.nlink === 1 && file.uid === process.getuid() && !(file.mode & 0o077)
      && file.size > 0 && file.size <= MAX_BYTES && await digest(path) === sha256, "gguf-verification-failed");
    return path;
  }
  ensure(source, "missing-gguf-source");
  const temp = `${path}.${randomBytes(12).toString("hex")}`;
  const output = await open(temp, "wx", 0o600);
  try {
    let input;
    if (isAbsolute(source)) {
      ensure(exists(source)?.isFile(), "invalid-gguf-source");
      input = fileStream(source);
    } else {
      const url = new URL(source);
      ensure(url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search, "invalid-gguf-source");
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30 * 60_000) });
      ensure(res.status === 200 && res.body, "download-failed");
      input = res.body;
    }
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of input) {
      size += chunk.length;
      ensure(size <= MAX_BYTES, "gguf-too-large");
      hash.update(chunk);
      await output.writeFile(chunk);
    }
    ensure(size && hash.digest("hex") === sha256, "gguf-verification-failed");
    await output.sync();
    await output.close();
    renameSync(temp, path);
    return path;
  } catch (error) {
    await output.close();
    unlinkSync(temp);
    throw error instanceof ReviewError ? error : new ReviewError("download-failed");
  }
}

async function freePort(excluded) {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once("error", reject).listen(0, LOOPBACK, resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  ensure(!excluded.has(port), "chat-endpoint-overlap");
  return port;
}

export const alive = child => child.pid && child.exitCode === null && child.signalCode === null;

// An unused port can be claimed between the probe and spawn. Never pull or change residency on a stranger's server.
async function owned({ child, port }) {
  ensure(alive(child), "engine-exited");
  const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";
  const result = await run(lsof, ["-nP", "-a", "-p", String(child.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeout: 3000 }).catch(() => null);
  const bindings = result?.stdout.split("\n").filter(line => line.startsWith("n"));
  ensure(alive(child) && bindings?.length === 1 && bindings[0] === `n${LOOPBACK}:${port}`, "cannot-prove-engine-owner");
}

export async function terminate(engine) {
  const child = engine?.child;
  if (!child || !alive(child)) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => { if (alive(child)) child.kill("SIGKILL"); }, 5_000);
  await exited;
  clearTimeout(timer);
}

async function local(port, path, body, timeout = 2000) {
  const response = await fetch(`http://${LOOPBACK}:${port}${path}`, {
    redirect: "error", signal: AbortSignal.timeout(timeout),
    ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  ensure(response.status === 200, "engine-unavailable");
  return response.json();
}

export async function prepareEngine({ state, dir, model, source, excluded, download }) {
  if (state.reusePort) {
    ensure(await checkOllama({ port: state.reusePort, ...model }), "missing-or-unverified-shared-model");
    return { port: state.reusePort };
  }
  const ollama = state.config.engine === "ollama";
  const home = privateDirectory(join(dir, model.key), true);
  const modelPath = ollama ? undefined : await gguf(dir, model.sha256, source);
  const port = await freePort(excluded);
  const env = environment(home);
  if (ollama) Object.assign(env, {
    OLLAMA_HOST: `${LOOPBACK}:${port}`, OLLAMA_MODELS: privateDirectory(join(home, "models"), true), OLLAMA_NO_CLOUD: "1",
  });
  const args = ollama ? ["serve"] : ["--host", LOOPBACK, "--port", String(port), "--model", modelPath, "--alias", model.model];
  const child = spawn(state.binary, args, { cwd: home, stdio: "ignore", env });
  child.on("error", () => {});
  const engine = { child, port, modelPath };
  try {
    const deadline = Date.now() + 120_000;
    let ready;
    do {
      ensure(alive(child), "engine-exited");
      ready = await local(port, ollama ? "/api/tags" : "/health").catch(() => null);
      if (ready) break;
      await wait(150);
    } while (Date.now() < deadline);
    ensure(ready, "engine-unavailable");
    await owned(engine);
    if (ollama) {
      ensure(Array.isArray(ready.models), "invalid-ollama-inventory");
      if (download && !ready.models.some(item => item.model === model.model || item.name === model.model)) {
        const pull = await local(port, "/api/pull", { model: model.model, stream: false }, 30 * 60_000);
        ensure(pull.status === "success", "download-failed");
      }
      ensure(await checkOllama({ port, ...model }), "ollama-verification-failed");
    }
    return engine;
  } catch (error) {
    await terminate(engine);
    throw error;
  }
}

export async function setResidency(engine, model, seconds) {
  await owned(engine);
  ensure(await checkOllama({ port: engine.port, ...model }), "ollama-verification-failed");
  const result = await local(engine.port, "/api/generate", {
    model: model.model, stream: false, keep_alive: `${seconds}s`,
  }, 120_000);
  ensure(result.done && result.model === model.model, "warmup-failed");
}

export async function resources(engines) {
  const pids = [...engines.values()].flatMap(({ child }) => child && alive(child) ? [child.pid] : []);
  const result = await run("/bin/ps", ["-o", "rss=", "-p", [process.pid, ...pids].join(",")], { timeout: 2000 }).catch(() => null);
  const rss = result?.stdout.trim().split(/\s+/).map(Number);
  return { ownedEngines: pids.length, proxyAndEngineRssKiB: rss?.length === pids.length + 1 ? rss.reduce((a, b) => a + b) : null };
}
