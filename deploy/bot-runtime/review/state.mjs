import { createHash, randomBytes } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isIPv4 } from "node:net";
import { basename, dirname, isAbsolute, join, sep } from "node:path";

export class ReviewError extends Error {}
export function ensure(ok, reason = "invalid-options") {
  if (!ok) throw new ReviewError(reason);
}
export const reason = error => error instanceof ReviewError ? error.message : "operation-failed";
export const hash = data => createHash("sha256").update(data).digest("hex");
export const exists = path => lstatSync(path, { throwIfNoEntry: false });
const encode = value => JSON.stringify(value) + "\n";

export function privateDirectory(path, create = false) {
  if (create && !exists(path)) mkdirSync(path, { mode: 0o700 });
  const stat = exists(path);
  ensure(stat?.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o700, "unsafe-state-directory");
  return realpathSync(path);
}

export function locations(botPath, stateDir, install) {
  ensure(process.getuid && isAbsolute(botPath) && isAbsolute(stateDir), "requires-posix-and-absolute-paths");
  const dir = dirname(botPath);
  const parent = exists(dir);
  ensure(parent?.isDirectory() && parent.uid === process.getuid() && !(parent.mode & 0o022), "unsafe-config-directory");
  const cfg = realpathSync(dir);
  const state = exists(stateDir) ? privateDirectory(stateDir) : join(realpathSync(dirname(stateDir)), basename(stateDir));
  ensure(!(cfg + sep).startsWith(state + sep) && !(state + sep).startsWith(cfg + sep), "overlapping-directories");
  const socket = join(state, "host.sock");
  ensure(Buffer.byteLength(socket) < 103, "state-path-too-long");
  if (install) privateDirectory(state, true);
  return { state, socket, bot: join(cfg, basename(botPath)), config: join(cfg, "review.json"),
    secret: join(cfg, "review.token"), manifest: join(state, "current.json") };
}

export function lock(paths) {
  const held = [];
  function release() {
    for (const path of held.reverse()) rmdirSync(path);
  }
  try {
    for (const dir of [paths.state, dirname(paths.config)]) {
      const lock = join(dir, ".review.lock");
      mkdirSync(lock, { mode: 0o700 });
      held.push(lock);
    }
    return release;
  } catch {
    release();
    throw new ReviewError("busy-or-lock-unavailable");
  }
}

function read(path, limit, privateFile = true) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    ensure(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= limit && (s.uid === process.getuid() || s.uid === 0)
      && (privateFile ? (s.mode & 0o7777) === 0o600 : !(s.mode & 0o022)), "unsafe-file");
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

export function current(paths) {
  if (!exists(paths.manifest)) {
    ensure(!exists(paths.config) && !exists(paths.secret), "unowned-installation");
    return null;
  }
  const raw = read(paths.manifest, 32 * 1024);
  const state = JSON.parse(raw);
  ensure(state.bot === paths.bot, "different-installation");
  ensure(encode(state) === raw && (state.reusePort ? state.binaryHash === undefined : /^[0-9a-f]{64}$/.test(state.binaryHash)),
    "invalid-manifest");
  const token = read(paths.secret, 65);
  ensure(/^[0-9a-f]{64}\n$/.test(token) && state.tokenHash === hash(token)
    && encode(state.config) === read(paths.config, 16 * 1024), "installation-changed");
  return { state, token: Buffer.from(token, "hex") };
}

function atomic(path, bytes) {
  const temp = `${path}.${randomBytes(12).toString("hex")}`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try { writeFileSync(fd, bytes, { flush: true }); } finally { closeSync(fd); }
    renameSync(temp, path);
  } catch (error) { unlinkSync(temp); throw error; }
}

export function publish(paths, previous, state, token) {
  ensure(encode(current(paths)?.state) === encode(previous), "installation-changed");
  if (encode(previous) === encode(state)) return;
  if (!previous) atomic(paths.secret, token.toString("hex") + "\n");
  try {
    atomic(paths.manifest, encode(state));
    if (encode(previous?.config) !== encode(state.config)) atomic(paths.config, encode(state.config));
  } catch (error) {
    if (previous) atomic(paths.manifest, encode(previous));
    else {
      unlinkSync(paths.secret);
      if (exists(paths.manifest)) unlinkSync(paths.manifest);
    }
    throw error;
  }
}

const label = s => typeof s === "string" && s.length <= 64 && s === s.trim() && /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u.test(s);
const privateIp = s => typeof s === "string" && isIPv4(s) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(s);
const port = n => Number.isInteger(n) && n > 0 && n <= 65535;
const normalize = s => s.toLowerCase().replace(/@\d+k$/, "").replace(/:latest$/, "");

// Read only local configuration metadata. Runtime discovery caches are checked again by LocalReviewClient.
export function checkIsolation(state) {
  const { config, reusePort, bind, allowedSources, binary, keepAlive } = state;
  const { nodeId, engine, target, models } = config;
  const bot = JSON.parse(read(state.bot, 4 * 1024 * 1024, false));
  ensure(/^bn_[0-9a-f]{32}$/.test(nodeId) && nodeId === bot.nodeId, "node-mismatch");
  ensure(config.schemaVersion === 1 && ["ollama", "llama.cpp"].includes(engine)
    && ["host", "loopback"].includes(target) && port(config.port) && models.length > 0 && models.length <= 8);
  ensure(bind === "127.0.0.1" ? !allowedSources.length : target === "host" && privateIp(bind)
    && allowedSources.length > 0 && allowedSources.every(privateIp), "unsafe-listener");
  ensure(reusePort === null ? typeof binary === "string" && isAbsolute(binary)
    : engine === "ollama" && port(reusePort) && binary === null && reusePort !== config.port);
  ensure(keepAlive === null ? engine === "llama.cpp" || reusePort !== null
    : engine === "ollama" && reusePort === null && Number.isInteger(keepAlive) && keepAlive >= -1 && keepAlive <= 86400);
  const providerPorts = new Set();
  for (const [id, provider] of Object.entries(bot.providers ?? {})) {
    if (!provider.baseUrl && (id === "ollama" || provider.providerId === "ollama")) providerPorts.add(11434);
    for (const url of [provider.baseUrl, provider.modelsUrl]) if (url) {
      const parsed = new URL(url);
      providerPorts.add(Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)));
    }
  }
  ensure(!providerPorts.has(config.port) && !providerPorts.has(reusePort), "chat-endpoint-overlap");
  for (const { key, model, name, version, sha256 } of models) {
    ensure(label(name) && label(version) && typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256) && typeof model === "string"
      && /^[a-zA-Z0-9][a-zA-Z0-9_./:+-]{0,159}$/.test(model) && !model.includes("..") && !model.includes("//"));
    if (engine === "ollama") ensure(/^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)
      && !/(?:-|:)cloud(?:$|:)/i.test(model), "requires-local-tag");
    ensure(key === reviewerKey(config, { model, version, sha256 }), "invalid-identity");
    const alias = normalize(model).replace(/^(?:registry\.ollama\.ai\/)?library\//, "");
    ensure(!(bot.models ?? []).some(entry => {
      const id = normalize(entry.id);
      return id === alias || id.endsWith(`/${alias}`);
    }), "chat-model-overlap");
  }
  return providerPorts;
}

function reviewerKey({ nodeId, engine, target, port }, { model, version, sha256 }) {
  return "lr_" + hash(JSON.stringify([nodeId, engine, target, port, model, version, sha256])).slice(0, 32);
}

export function plan(paths, previous, token, action, args) {
  ensure(previous || action === "install", "not-installed");
  const state = previous ? structuredClone(previous) : {
    bot: paths.bot, tokenHash: hash(token.toString("hex") + "\n"),
    config: { schemaVersion: 1, nodeId: JSON.parse(read(paths.bot, 4 * 1024 * 1024, false)).nodeId,
      engine: args.engine, target: args.target ?? "host", port: Number(args.port ?? 17992), models: [] },
    bind: args.bind ?? "127.0.0.1", allowedSources: args["allow-source"] ?? [], binary: args.binary ?? null,
    reusePort: args["reuse-port"] === undefined ? null : Number(args["reuse-port"]),
    keepAlive: args.engine === "ollama" && args.binary ? 300 : null,
  };
  const { config } = state;
  if (action === "install") {
    ensure(args.engine === config.engine && (args.binary ?? null) === state.binary
      && (args["reuse-port"] === undefined ? null : Number(args["reuse-port"])) === state.reusePort
      && (args.target ?? "host") === config.target && Number(args.port ?? 17992) === config.port
      && (args.bind ?? "127.0.0.1") === state.bind && encode(args["allow-source"] ?? []) === encode(state.allowedSources), "different-installation");
    ensure(!!args.isolated === (state.reusePort !== null), "confirm-isolated-reuse");
  }
  if (args["keep-alive"] !== undefined) state.keepAlive = Number(args["keep-alive"]);
  if (args.remove) {
    ensure(/^lr_[0-9a-f]{32}$/.test(args.remove) && !["model", "sha256", "name", "version", "source"].some(k => k in args));
    config.models = config.models.filter(m => m.key !== args.remove);
  } else if (action !== "start") {
    const { model, name, version, sha256 } = args;
    const key = reviewerKey(config, args);
    const existing = config.models.find(m => m.key === key);
    ensure(!existing || existing.name === name, "different-label");
    if (!existing) config.models.push({ key, model, name, version, sha256 });
    ensure(!args.source || config.engine === "llama.cpp");
  }
  return state;
}

export function describe(state) {
  return { engine: state.config.engine, ownership: state.reusePort ? "shared" : "managed", keepAlive: state.keepAlive,
    models: state.config.models.map(({ key, name, version, sha256 }) => ({ key, name, version, sha256 })) };
}
