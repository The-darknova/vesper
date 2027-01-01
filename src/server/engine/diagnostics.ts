import type { DiagnosticsResponse, DiagnosticToolStatus } from "../../shared/api.js";
import type { SubprocessRunner } from "../../shared/contracts.js";
import type { CliProvider } from "../../shared/types.js";
import { validateCustomCommand } from "../../shared/validation.js";
import { shouldUseAgentBinOverride } from "../adapters/agent-cli.js";
import { NodeSubprocessRunner } from "../adapters/process.js";
import type { DbRepositories } from "../db/repositories.js";

export interface DiagnosticsOptions {
  repos: DbRepositories;
  reposDir: string;
  dbPath: string;
  runner?: SubprocessRunner;
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}

async function probeBinary(
  runner: SubprocessRunner,
  name: string,
  bin: string,
  args: string[],
  provider?: CliProvider,
): Promise<DiagnosticToolStatus> {
  const res = await runner.runCommand(bin, args, { timeoutMs: 2_500 });
  if (res.exitCode === 0 && !res.timedOut) {
    return {
      name,
      bin,
      available: true,
      detail: firstLine(res.stdout) || firstLine(res.stderr) || "Available",
      ...(provider ? { provider } : {}),
    };
  }
  const detail = res.timedOut
    ? "Timed out"
    : res.exitCode === 127
      ? `Binary '${bin}' not found in PATH`
      : firstLine(res.stderr) || firstLine(res.stdout) || `Exited with code ${res.exitCode}`;
  return {
    name,
    bin,
    available: false,
    detail,
    ...(provider ? { provider } : {}),
  };
}

export async function collectDiagnostics(
  options: DiagnosticsOptions,
): Promise<DiagnosticsResponse> {
  const runner = options.runner ?? new NodeSubprocessRunner();
  const gitBin = process.env.GIT_BIN?.trim() || "git";
  const ghBin = process.env.VESPER_GH_BIN?.trim() || "gh";
  const agentOverride = process.env.VESPER_AGENT_BIN?.trim();

  const [git, gh, ghAuth] = await Promise.all([
    probeBinary(runner, "git", gitBin, ["--version"]),
    probeBinary(runner, "gh", ghBin, ["--version"]),
    probeBinary(runner, "gh auth", ghBin, ["auth", "status"]),
  ]);

  const bots = options.repos.bots.list();
  const seenTargets = new Set<string>();
  const providerProbes: Array<Promise<DiagnosticToolStatus>> = [];

  for (const bot of bots) {
    let bin = "";
    if (bot.cliProvider === "custom") {
      const validated = validateCustomCommand(bot.customCommand);
      if (!validated.ok) {
        const key = `${bot.cliProvider}:invalid:${bot.customCommand ?? ""}`;
        if (!seenTargets.has(key)) {
          seenTargets.add(key);
          providerProbes.push(
            Promise.resolve({
              name: bot.cliProvider,
              bin: "(invalid)",
              available: false,
              detail: validated.error,
              provider: bot.cliProvider,
            }),
          );
        }
        continue;
      }
      bin = validated.value ?? "";
    } else {
      bin = bot.cliProvider;
    }
    if (agentOverride && shouldUseAgentBinOverride(agentOverride, bin)) {
      bin = agentOverride;
    }
    const key = `${bot.cliProvider}:${bin}`;
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);

    if (!bin) {
      providerProbes.push(
        Promise.resolve({
          name: bot.cliProvider,
          bin: "(unset)",
          available: false,
          detail: "Custom command is not configured",
          provider: bot.cliProvider,
        }),
      );
      continue;
    }

    providerProbes.push(probeBinary(runner, bot.cliProvider, bin, ["--version"], bot.cliProvider));
  }

  const providers = await Promise.all(providerProbes);

  return {
    git,
    gh,
    ghAuth,
    providers,
    reposDir: options.reposDir,
    dbPath: options.dbPath,
    timestamp: new Date().toISOString(),
  };
}
