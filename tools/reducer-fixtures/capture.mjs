#!/usr/bin/env node
/**
 * Capture/convert tool for S29 reducer fixtures.
 *
 * Does NOT start or connect to DSH (the Lead runs real sessions / e2e); it only
 * converts already-recorded `mobile/v1` frames into the fixture schema, or
 * validates an existing fixture. Sources:
 * - JSON array of frames, or JSONL where each line is one frame;
 * - frames may be `{t:'chunk'...}` raw or already fixture steps;
 * - a `{"t":"snapshot","sessionId","snapshot"}` marker records the subscribe
 *   snapshot (also accepted as `{kind:'snapshot',...}`).
 *
 * Usage:
 *   node tools/reducer-fixtures/capture.mjs --frames recorded-frames.jsonl \
 *        --scenario r1-reconnect --session s_xxx --out tools/reducer-fixtures/real/r1.json
 *   node tools/reducer-fixtures/capture.mjs --check tools/reducer-fixtures/samples/foo.json
 *
 * Real fixtures live in `tools/reducer-fixtures/real/` and are written by
 * e2e-dev; this tool never writes into that directory unless asked explicitly.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const SCHEMA = "dsh-mobile/reducer-fixture@1";

function usage() {
  console.error([
    "usage:",
    "  node tools/reducer-fixtures/capture.mjs --frames <frames.json|jsonl> [--scenario name] [--session id] [--out file]",
    "  node tools/reducer-fixtures/capture.mjs --check <fixture.json>",
  ].join("\n"));
}

function parseArgs(argv) {
  const args = { frames: undefined, scenario: undefined, session: undefined, out: undefined, check: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      const value = argv[index];
      if (value === undefined) throw new Error("missing value for " + arg);
      return value;
    };
    if (arg === "--frames") args.frames = next();
    else if (arg === "--scenario") args.scenario = next();
    else if (arg === "--session") args.session = next();
    else if (arg === "--out") args.out = next();
    else if (arg === "--check") args.check = next();
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error("unknown argument " + arg);
  }
  return args;
}

/** Parse a single JSON array or a JSONL frame dump. */
function parseFrames(text) {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error("frames file root must be an array or JSONL");
    return parsed;
  }
  const frames = [];
  for (const [lineNumber, line] of trimmed.split(/\r?\n/).entries()) {
    const entry = line.trim();
    if (entry === "" || entry.startsWith("//")) continue;
    try {
      frames.push(JSON.parse(entry));
    } catch (error) {
      throw new Error("frames line " + (lineNumber + 1) + " is not JSON: " + String(error));
    }
  }
  return frames;
}

/**
 * Convert wire frames into fixture steps.
 * @returns {{sessionId?: string, steps: object[], counters: object}}
 */
export function framesToSteps(frames, options = {}) {
  const steps = [];
  const counters = { snapshot: 0, event: 0, assistant: 0, skipped: 0 };
  let sessionId = options.sessionId;
  for (const entry of frames) {
    if (entry === null || typeof entry !== "object") {
      counters.skipped += 1;
      continue;
    }
    const kind = entry.kind ?? entry.t;
    if (kind === "snapshot") {
      if (typeof entry.sessionId === "string") sessionId = entry.sessionId;
      const snapshot = entry.snapshot;
      if (snapshot === null || typeof snapshot !== "object") throw new Error("snapshot frame missing snapshot value");
      steps.push({ kind: "snapshot", ...(sessionId === undefined ? {} : { sessionId }), snapshot });
      counters.snapshot += 1;
      continue;
    }
    if (kind === "assistant") {
      if (entry.frame === null || typeof entry.frame !== "object") throw new Error("assistant frame missing frame value");
      steps.push({ kind: "assistant", frame: entry.frame });
      counters.assistant += 1;
      continue;
    }
    if (kind === "event") {
      const event = entry.event ?? entry;
      if (event === null || typeof event !== "object" || typeof event.type !== "string" || typeof event.seq !== "number") {
        counters.skipped += 1;
        continue;
      }
      const step = { kind: "event", event };
      if (entry.truncated === true) step.truncated = true;
      if (typeof entry.originalBytes === "number") step.originalBytes = entry.originalBytes;
      steps.push(step);
      counters.event += 1;
      continue;
    }
    if (kind === "history") {
      if (entry.page === null || typeof entry.page !== "object") throw new Error("history frame missing page value");
      steps.push({ kind: "history", page: entry.page });
      continue;
    }
    counters.skipped += 1;
  }
  return { sessionId, steps, counters };
}

/** Validate one fixture object (structure only; replay does semantic checks). */
export function validateFixture(fixture) {
  if (fixture === null || typeof fixture !== "object" || Array.isArray(fixture)) return ["root must be an object"];
  const errors = [];
  if (fixture.schema !== SCHEMA) errors.push("schema must be " + JSON.stringify(SCHEMA));
  if (!Array.isArray(fixture.steps)) errors.push("steps must be an array");
  else {
    for (const [index, step] of fixture.steps.entries()) {
      if (step === null || typeof step !== "object") {
        errors.push("step " + index + " must be an object");
        continue;
      }
      if (!["snapshot", "event", "assistant", "history"].includes(step.kind)) {
        errors.push("step " + index + " has unsupported kind " + JSON.stringify(step.kind));
      }
      if (step.kind === "event" && (step.event === null || typeof step.event !== "object")) {
        errors.push("step " + index + " event must be an object");
      }
      if (step.kind === "snapshot" && (step.snapshot === null || typeof step.snapshot !== "object")) {
        errors.push("step " + index + " snapshot must be an object");
      }
      if (step.kind === "assistant" && (step.frame === null || typeof step.frame !== "object")) {
        errors.push("step " + index + " frame must be an object");
      }
      if (step.kind === "history" && (step.page === null || typeof step.page !== "object")) {
        errors.push("step " + index + " page must be an object");
      }
    }
  }
  return errors;
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(String(error));
    usage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    usage();
    return;
  }
  if (args.check !== undefined) {
    const fixture = JSON.parse(await readFile(args.check, "utf8"));
    const errors = validateFixture(fixture);
    if (errors.length > 0) {
      console.error("invalid fixture " + args.check + ":\n- " + errors.join("\n- "));
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: true, file: args.check, steps: fixture.steps.length }));
    return;
  }
  if (args.frames === undefined) {
    usage();
    process.exitCode = 2;
    return;
  }
  const text = await readFile(args.frames, "utf8");
  const frames = parseFrames(text);
  const converted = framesToSteps(frames, { sessionId: args.session });
  const fixture = {
    schema: SCHEMA,
    scenario: args.scenario ?? "captured",
    ...(converted.sessionId === undefined ? {} : { sessionId: converted.sessionId }),
    capturedAt: new Date().toISOString(),
    source: { kind: "capture.mjs", frames: args.frames.replaceAll("\\", "/") },
    steps: converted.steps,
  };
  const errors = validateFixture(fixture);
  if (errors.length > 0) throw new Error("produced invalid fixture: " + errors.join("; "));
  const output = JSON.stringify(fixture, null, 2) + "\n";
  if (args.out === undefined) {
    process.stdout.write(output);
  } else {
    await mkdir(dirname(args.out), { recursive: true });
    await writeFile(args.out, output, "utf8");
    console.log(JSON.stringify({ ok: true, out: args.out, counters: converted.counters, steps: converted.steps.length }));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv.slice(2));
}
