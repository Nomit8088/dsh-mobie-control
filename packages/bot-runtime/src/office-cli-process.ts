import { spawn } from "node:child_process";

export interface OfficeCliSpawnSpec {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
}

export interface OfficeCliChild {
  readonly done: Promise<{ code: number; stdout: string }>;
  kill(): void;
}

const MAX_STDOUT = 262_144;

/** Spawn a pinned CLI with no shell. Stderr is discarded. Oversized stdout kills the process. */
export function spawnOfficeCli(spec: OfficeCliSpawnSpec): OfficeCliChild {
  const child = spawn(spec.bin, [...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    shell: false,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  let stdout = "";
  let overflow = false;
  const kill = () => {
    overflow = true;
    child.kill("SIGKILL");
  };
  const done = new Promise<{ code: number; stdout: string }>(resolve => {
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length <= MAX_STDOUT) stdout += chunk;
      if (stdout.length > MAX_STDOUT) kill();
    });
    child.on("error", () => resolve({ code: 1, stdout: "" }));
    child.on("close", code => resolve({ code: code ?? 1, stdout: overflow ? "" : stdout.slice(0, MAX_STDOUT) }));
  });
  if (spec.signal) {
    if (spec.signal.aborted) kill();
    else spec.signal.addEventListener("abort", kill, { once: true });
  }
  return { done, kill };
}
