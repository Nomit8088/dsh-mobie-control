import { fork } from "node:child_process";
import { unlinkSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { environment } from "./review/engines.mjs";
import { checkIsolation, current, describe, ensure, exists, locations, lock, reason, ReviewError } from "./review/state.mjs";

const model = ["model", "sha256", "name", "version", "source"];
const commands = {
  install: [...model, "engine", "binary", "reuse-port", "isolated", "target", "port", "bind", "allow-source", "keep-alive", "warmup"],
  model: [...model, "remove"], start: ["keep-alive", "warmup"], status: [], stop: [], uninstall: [],
};

function parse(action, argv) {
  ensure(Object.hasOwn(commands, action));
  const options = Object.fromEntries(commands[action].map(name => [name, {
    type: ["isolated", "warmup"].includes(name) ? "boolean" : "string", multiple: name === "allow-source",
  }]));
  try {
    const { values, tokens } = parseArgs({ args: argv, options, tokens: true });
    const names = tokens.map(t => t.name).filter(n => n !== "allow-source");
    ensure(names.length === new Set(names).size);
    for (const key of ["port", "reuse-port", "keep-alive"]) if (key in values) ensure(/^(?:-1|0|[1-9]\d{0,4})$/.test(values[key]));
    return values;
  } catch { throw new ReviewError("invalid-options"); }
}

async function contact(paths, action, args) {
  const file = exists(paths.socket);
  if (!file) return null;
  ensure(file.isSocket() && file.uid === process.getuid() && !(file.mode & 0o077), "unsafe-control-socket");
  const socket = connect(paths.socket);
  let connected = false;
  socket.once("connect", () => {
    connected = true;
    socket.end(JSON.stringify({ bot: paths.bot, action, args }));
  });
  try {
    let result = "";
    socket.setEncoding("utf8");
    for await (const chunk of socket) result += chunk;
    const reply = JSON.parse(result);
    if (reply.error) throw new ReviewError(reply.error);
    return reply;
  } catch (error) {
    if (!connected && error.code === "ECONNREFUSED") return null;
    throw error;
  }
}

async function launch(paths) {
  if (exists(paths.socket)) unlinkSync(paths.socket);
  const child = fork(new URL("./review/host.mjs", import.meta.url), [paths.bot], {
    cwd: paths.state, detached: true, execArgv: [], env: environment(paths.state), stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  await new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("exit", () => reject(new ReviewError("supervisor-start-failed")));
  });
  child.unref();
}

async function main([action, ...argv]) {
  const args = parse(action, argv);
  const bot = process.env.BOT_CONFIG_PATH ?? join(process.env.BOT_CONFIG_DIR ?? "/etc/cetus-bot", "bots.json");
  const paths = locations(bot, process.env.CETUS_REVIEW_DIR ?? join(homedir(), ".cetus-review"), action === "install");
  const release = action !== "status" && exists(paths.state) ? lock(paths) : () => {};
  try {
    if (action === "stop" && await contact(paths, "stop")) return { state: "stopped" };
    const installed = current(paths);
    if (action === "stop") return { state: "stopped" };
    if (action === "uninstall") {
      if (installed) {
        await contact(paths, "stop");
        ensure(isDeepStrictEqual(current(paths), installed), "installation-changed");
        for (const path of [paths.config, paths.secret, paths.manifest]) unlinkSync(path);
      }
      return { state: "absent" };
    }
    if (action === "status" && !installed) return { state: "absent" };
    ensure(action === "install" || installed, "not-installed");
    const result = await contact(paths, action, args);
    if (result) return result;
    if (action === "status") {
      checkIsolation(installed.state);
      return { state: "stopped", ...describe(installed.state) };
    }
    await launch(paths);
    const started = await contact(paths, action, args);
    ensure(started, "supervisor-start-failed");
    return started;
  } finally { release(); }
}

process.umask(0o077);
try { console.log(JSON.stringify(await main(process.argv.slice(2)))); }
catch (error) {
  console.error(JSON.stringify({ state: "unavailable", error: reason(error) }));
  process.exitCode = 1;
}
