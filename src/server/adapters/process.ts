import { execFile } from "node:child_process";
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

export async function runCommand(
  bin: string,
  args: string[],
  options: SubprocessOptions = {},
): Promise<SubprocessResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { executable, spawnArgs } = buildSpawnTarget(bin, args);

  const mergedEnv: NodeJS.ProcessEnv = options.env
    ? { ...process.env, ...options.env }
    : { ...process.env };

  return await new Promise<SubprocessResult>((resolve) => {
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const child = execFile(
      executable,
      spawnArgs,
      {
        cwd: options.cwd,
        env: mergedEnv,
        shell: false,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);

        const durationMs = Date.now() - startedAt;
        const outStr = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const errStr = typeof stderr === "string" ? stderr : String(stderr ?? "");

        if (!error) {
          resolve({
            command: bin,
            args,
            exitCode: 0,
            stdout: outStr,
            stderr: errStr,
            durationMs,
            timedOut: false,
          });
          return;
        }

        const errObj = error as NodeJS.ErrnoException & { status?: number };
        let exitCode = 1;
        if (typeof errObj.code === "number") {
          exitCode = errObj.code;
        } else if (typeof errObj.status === "number") {
          exitCode = errObj.status;
        } else if (errObj.code === "ENOENT") {
          exitCode = 127;
        }

        const stderrText =
          errStr.trim().length > 0
            ? errStr
            : timedOut
              ? `Command timed out after ${timeoutMs}ms`
              : errObj.message || "Subprocess execution failed";

        resolve({
          command: bin,
          args,
          exitCode,
          stdout: outStr,
          stderr: stderrText,
          durationMs,
          timedOut,
        });
      },
    );

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!settled) {
            child.kill("SIGKILL");
          }
        }, 1_000).unref();
      }, timeoutMs);
    }

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.write(options.stdin);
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
