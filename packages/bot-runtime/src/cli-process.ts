import { spawn } from "node:child_process";

export interface CliSpawnSpec {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdinText?: string;
  readonly signal?: AbortSignal;
  readonly onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
}

export interface CliChildResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export interface CliChild {
  readonly done: Promise<CliChildResult>;
  kill(): void;
}

const MAX_STREAM_BYTES = 262_144;

/** Spawn a pinned CLI binary with `shell: false`. Captures bounded stdout and stderr. */
export function spawnCli(spec: CliSpawnSpec): CliChild {
  const child = spawn(spec.bin, [...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    shell: false,
    stdio: [spec.stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  if (spec.stdinText !== undefined && child.stdin) {
    child.stdin.on("error", () => {});
    child.stdin.end(spec.stdinText, "utf8");
  }

  let stdout = "";
  let stderr = "";
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let killed = false;

  const kill = () => {
    killed = true;
    try {
      child.kill("SIGKILL");
    } catch { /* process already exited */ }
  };

  const done = new Promise<CliChildResult>(resolve => {
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      spec.onOutput?.(chunk, "stdout");
      if (stdout.length < MAX_STREAM_BYTES) {
        const room = MAX_STREAM_BYTES - stdout.length;
        stdout += chunk.slice(0, room);
        if (chunk.length > room) stdoutTruncated = true;
      } else {
        stdoutTruncated = true;
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      spec.onOutput?.(chunk, "stderr");
      if (stderr.length < MAX_STREAM_BYTES) {
        const room = MAX_STREAM_BYTES - stderr.length;
        stderr += chunk.slice(0, room);
        if (chunk.length > room) stderrTruncated = true;
      } else {
        stderrTruncated = true;
      }
    });

    child.on("error", () => resolve({ code: 1, stdout: "", stderr: "", truncated: false }));
    child.on("close", code => {
      resolve({
        code: killed ? 1 : (code ?? 1),
        stdout,
        stderr,
        truncated: stdoutTruncated || stderrTruncated,
      });
    });
  });

  if (spec.signal) {
    if (spec.signal.aborted) kill();
    else spec.signal.addEventListener("abort", kill, { once: true });
  }

  return { done, kill };
}
