// N3 concurrency worker: an independent SQLite connection to the same ledger file races one operation.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { TaskService } from "../lib/task-service.js";
import { TaskFileStore } from "../lib/task-files.js";
import { TaskFileReferenceStore } from "../lib/task-file-refs.js";

const { dbPath, dataDir, now, key, scope, hostId, grant, op, args, barrier } = workerData;
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 10000;");
const clock = () => now;
const tasks = new TaskService({ db, now: clock });
const files = new TaskFileStore({ db, tasks, dataDir, now: clock });
const refs = new TaskFileReferenceStore({ db, tasks, files, now: clock, confirmationKey: Buffer.from(key, "hex") });
const ctx = {
  scope,
  assertAccess() {},
  resolveHost: id => id === hostId ? { grantEpoch: grant.grantEpoch, switchRevision: grant.switchRevision, online: true } : null,
};
const gate = new Int32Array(barrier);
Atomics.add(gate, 1, 1);
Atomics.wait(gate, 0, 0);
let result;
try {
  if (op === "attach") result = { ok: true, referenceId: refs.attach(ctx, args).reference.referenceId };
  else if (op === "associate") result = { ok: true, ids: refs.associate(ctx, args.plan, args.command).map(v => v.referenceId) };
  else throw new Error(`unknown op ${op}`);
} catch (error) {
  result = { ok: false, code: error?.code ?? String(error) };
}
db.close();
parentPort.postMessage(result);
