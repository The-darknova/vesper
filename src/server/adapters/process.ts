import { spawn } from "node:child_process";
import type {
  SubprocessOptions,
  SubprocessResult,
  SubprocessRunner,
} from "../../shared/contracts.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

function isNodeScript(bin: string): boolean {
  return bin.endsWith(".mjs") || bin.endsWith(".js");
}

function buildSpawnTarget(
  bin: string,
  args: string[],
): { executable: string; spawnArgs: string[] } {
  if (isNodeScript(bin)) {
    return {
      executable: process.execPath,
      spawnArgs: [bin, ...args],
    };
  }
  return {
    executable: bin,
    spawnArgs: args,
  };
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform !== "win32") {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
  } catch {
    // Process may already have exited.
  }
}

export async function runCommand(
  bin: string,
  args: string[],
  options: SubprocessOptions = {},
): Promise<SubprocessResult> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    return {
      command: bin,
      args,
      exitCode: 130,
      stdout: "",
      stderr: "Command aborted before execution.",
      durationMs: 0,
      timedOut: false,
    };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { executable, spawnArgs } = buildSpawnTarget(bin, args);

  const mergedEnv: NodeJS.ProcessEnv = options.env
    ? { ...process.env, ...options.env }
    : { ...process.env };

  return await new Promise<SubprocessResult>((resolve) => {
    let timedOut = false;
    let aborted = false;
    let bufferOverflow = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(executable, spawnArgs, {
      cwd: options.cwd,
      env: mergedEnv,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = undefined;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const terminate = (): void => {
      killProcessGroup(child.pid, "SIGTERM");
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          if (!settled) {
            killProcessGroup(child.pid, "SIGKILL");
          }
        }, 1_000);
        forceKillTimer.unref();
      }
    };

    const finish = (exitCode: number, fallbackMessage?: string): void => {
      if (settled) return;
      settled = true;
      cleanup();

      const outStr = Buffer.concat(stdoutChunks).toString("utf8");
      const errStr = Buffer.concat(stderrChunks).toString("utf8");
      const stderrText =
        errStr.trim().length > 0
          ? errStr
          : timedOut
            ? `Command timed out after ${timeoutMs}ms`
            : aborted
              ? "Command aborted by cancellation signal"
              : bufferOverflow
                ? `Command output exceeded ${MAX_BUFFER_BYTES} bytes`
                : fallbackMessage || "Subprocess execution failed";

      resolve({
        command: bin,
        args,
        exitCode,
        stdout: outStr,
        stderr: exitCode === 0 ? errStr : stderrText,
        durationMs: Date.now() - startedAt,
        timedOut,
      });
    };

    const onAbort = (): void => {
      if (settled) return;
      aborted = true;
      terminate();
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_BUFFER_BYTES) {
        stdoutChunks.push(chunk);
      } else if (!bufferOverflow) {
        bufferOverflow = true;
        terminate();
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_BUFFER_BYTES) {
        stderrChunks.push(chunk);
      } else if (!bufferOverflow) {
        bufferOverflow = true;
        terminate();
      }
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      const code = error.code === "ENOENT" ? 127 : 1;
      finish(code, error.message);
    });

    child.on("close", (code) => {
      if (aborted) {
        finish(130);
      } else if (timedOut) {
        finish(typeof code === "number" && code !== 0 ? code : 124);
      } else if (bufferOverflow) {
        finish(1);
      } else {
        finish(typeof code === "number" ? code : 1);
      }
    });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminate();
      }, timeoutMs);
      timer.unref();
    }

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when child exits before reading stdin.
      });
      child.stdin.write(options.stdin);
      child.stdin.end();
    } else if (child.stdin) {
      child.stdin.end();
    }
  });
}

export class NodeSubprocessRunner implements SubprocessRunner {
  async runCommand(
    bin: string,
    args: string[],
    options?: SubprocessOptions,
  ): Promise<SubprocessResult> {
    return runCommand(bin, args, options);
  }
}
