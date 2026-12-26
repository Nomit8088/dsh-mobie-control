import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { checkReviewProxy, startReviewProxy } from "../review-proxy.mjs";
import { alive, prepareEngine, resources, setResidency, terminate, verifyBinary } from "./engines.mjs";
import { checkIsolation, current, describe, ensure, locations, plan, publish, reason, ReviewError } from "./state.mjs";

process.umask(0o077);
const paths = locations(process.argv[2], process.cwd(), false);
let active;
let candidate;
let busy = false;
let shutdown = false;

async function close() {
  control.close();
  await active?.proxy.close();
  if (active) await Promise.all([...active.engines.values()].map(terminate));
  active = undefined;
}

async function health(options, sample) {
  try { await checkReviewProxy(options, sample); }
  catch { throw new ReviewError(sample?.warmup ? "sample-failed" : "health-check-failed"); }
}

function checkProcesses(engines) {
  ensure(!shutdown, "shutting-down");
  for (const { child } of engines.values()) ensure(!child || alive(child), "engine-exited");
}

async function apply(action, args, installed) {
  const previous = installed?.state;
  const token = installed?.token ?? randomBytes(32);
  const state = plan(paths, previous, token, action, args);
  const { config, bind, allowedSources, keepAlive } = state;
  const excluded = checkIsolation(state).add(config.port);
  await verifyBinary(state);
  const engines = new Map();
  const upstreams = {};
  const created = [];
  const changedResidency = [];
  const samples = [];
  let proxy = active?.proxy;
  let replaced = false;
  try {
    for (const model of config.models) {
      ensure(!shutdown, "shutting-down");
      const { key } = model;
      let engine = active?.engines.get(key);
      if (!engine || engine.child && !alive(engine.child)) {
        engine = await prepareEngine({ state, dir: paths.state, model, excluded,
          source: args.model === model.model ? args.source : undefined, download: action !== "start" && args.model === model.model });
        created.push(engine);
        engine.child?.once("exit", () => {
          for (const generation of [active, candidate]) {
            if (generation?.engines.get(key) === engine) generation.proxy.invalidate(key);
          }
        });
      }
      ensure(!excluded.has(engine.port), "chat-endpoint-overlap");
      engines.set(key, engine);
      const { port, modelPath } = engine;
      upstreams[key] = modelPath ? { port, modelPath } : keepAlive === null ? { port } : { port, keepAlive };
      const sample = args.warmup || !previous?.config.models.some(m => m.key === key);
      if (sample) samples.push(key);
      if (keepAlive !== null && ((sample && keepAlive !== 0) || previous && keepAlive !== previous.keepAlive)) {
        if (active?.engines.get(key) === engine && keepAlive !== previous.keepAlive) changedResidency.push([engine, model]);
        await setResidency(engine, model, keepAlive);
      }
    }
    const options = { config, token, bind, allowedSources, upstreams };
    checkProcesses(engines);
    if (!proxy) proxy = await startReviewProxy(options);
    else if (created.length || !isDeepStrictEqual(options, active.options)) {
      await proxy.replace(options);
      replaced = true;
    }
    candidate = { proxy, engines };
    checkProcesses(engines);
    await health(options);
    for (const key of samples) await health(options, { key, warmup: true });
    // Recheck node, static aliases and discovery endpoints after possibly long downloads.
    const latest = checkIsolation(state);
    ensure([...engines.values()].every(e => !latest.has(e.port)), "chat-endpoint-overlap");
    checkProcesses(engines);
    publish(paths, previous, state, token);
    const removed = [...(active?.engines ?? [])].filter(([key]) => !engines.has(key));
    const sampledAt = samples.length ? Date.now() : active?.sampledAt ?? null;
    active = { proxy, options, state, engines, sampledAt };
    await Promise.all(removed.map(([, engine]) => terminate(engine)));
  } catch (error) {
    try {
      if (replaced) {
        await proxy.replace(active.options);
        for (const [key, engine] of active.engines) if (engine.child && !alive(engine.child)) proxy.invalidate(key);
      } else if (!active) await proxy?.close();
      for (const [engine, model] of changedResidency) await setResidency(engine, model, previous.keepAlive);
    } finally { await Promise.all(created.map(terminate)); }
    throw error;
  } finally { candidate = undefined; }
}

async function dispatch({ bot, action, args }) {
  ensure(bot === paths.bot, "different-installation");
  if (action === "stop") {
    await close();
    return { state: "stopped" };
  }
  const installed = current(paths);
  ensure(!active || isDeepStrictEqual(installed?.state, active.state), "installation-changed");
  if (action === "status") {
    ensure(active, "not-running");
    const ports = checkIsolation(active.state);
    ensure([...active.engines.values()].every(e => !ports.has(e.port)), "chat-endpoint-overlap");
    await health(active.options);
  } else {
    ensure(["start", "install", "model"].includes(action));
    await apply(action, args, installed);
  }
  const { state, engines, sampledAt } = active;
  return { state: "ready", ...describe(state), sampledAt, checkedAt: Date.now(), ...await resources(engines) };
}

// Management is available only inside the owner's 0700 directory. Never signal a PID read from disk.
const control = createServer({ allowHalfOpen: true }, async socket => {
  socket.on("error", () => {});
  if (busy) return socket.end(JSON.stringify({ error: "busy" }));
  busy = true;
  try {
    let data = "";
    socket.setEncoding("utf8").setTimeout(5_000, () => socket.destroy(new ReviewError("invalid-request")));
    socket.on("data", chunk => {
      data += chunk;
      if (data.length > 32 * 1024) socket.destroy(new ReviewError("invalid-request"));
    });
    await once(socket, "end");
    socket.setTimeout(0);
    socket.end(JSON.stringify(await dispatch(JSON.parse(data))));
  } catch (error) {
    if (!active) await close();
    socket.end(JSON.stringify({ error: reason(error) }));
  } finally {
    busy = false;
    if (shutdown && active) await close();
  }
});
control.listen(paths.socket, () => {
  process.send("ready");
  process.disconnect();
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {
  shutdown = true;
  if (!busy) void close();
});
