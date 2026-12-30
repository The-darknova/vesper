import type {
  AgentCliRunner,
  AgentCliRunRequest,
  AgentCliRunResult,
  SubprocessRunner,
} from "../../shared/contracts.js";
import type { CliProvider } from "../../shared/types.js";
import { validateCustomCommand } from "../../shared/validation.js";
import { NodeSubprocessRunner } from "./process.js";

const DEFAULT_AGENT_TIMEOUT_MS = 120_000;

export interface NodeAgentCliRunnerOptions {
  runner?: SubprocessRunner;
  defaultTimeoutMs?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isPlainObject(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore parse errors and try fallbacks.
  }
  return null;
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\" && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

const DOMAIN_JSON_KEYS = new Set([
  "summary",
  "passed",
  "draftPayload",
  "title",
  "proposedAction",
  "orchestratorReply",
  "provider",
]);

const ENVELOPE_TEXT_KEYS = ["result", "response", "output", "text", "content"] as const;

function unwrapCliEnvelope(obj: Record<string, unknown>, depth: number): Record<string, unknown> {
  if (depth >= 2) return obj;
  if (Object.keys(obj).some((key) => DOMAIN_JSON_KEYS.has(key))) {
    return obj;
  }
  for (const key of ENVELOPE_TEXT_KEYS) {
    const inner = obj[key];
    if (typeof inner === "string" && inner.trim().length > 0) {
      const extracted = extractStructuredJsonInternal(inner, depth + 1);
      if (extracted) {
        return extracted;
      }
      return { summary: inner.trim() };
    }
  }
  return obj;
}

function extractStructuredJsonInternal(
  stdout: string,
  depth: number,
): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;

  const direct = tryParseJsonObject(trimmed);
  if (direct) return unwrapCliEnvelope(direct, depth);

  const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const match of fencedMatches) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    const parsed = tryParseJsonObject(inner);
    if (parsed) return unwrapCliEnvelope(parsed, depth);
  }

  for (const candidate of extractBalancedJsonObjects(trimmed)) {
    const parsed = tryParseJsonObject(candidate);
    if (parsed) return unwrapCliEnvelope(parsed, depth);
  }

  return null;
}

export function extractStructuredJson(stdout: string): Record<string, unknown> | null {
  return extractStructuredJsonInternal(stdout, 0);
}

function buildProviderCommand(
  provider: CliProvider,
  prompt: string,
  model?: string,
  customCommand?: string | null,
): { ok: true; bin: string; args: string[] } | { ok: false; error: string } {
  const cleanModel = model?.trim();

  switch (provider) {
    case "claude": {
      const args = ["-p", "--output-format", "json"];
      if (cleanModel) args.push("--model", cleanModel);
      args.push("--", prompt);
      return { ok: true, bin: "claude", args };
    }
    case "codex": {
      const args = ["exec"];
      if (cleanModel) args.push("--model", cleanModel);
      args.push("--", prompt);
      return { ok: true, bin: "codex", args };
    }
    case "agy": {
      const args = ["-p", "--output-format", "json", "--no-server"];
      if (cleanModel) args.push("--model", cleanModel);
      args.push("--", prompt);
      return { ok: true, bin: "agy", args };
    }
    case "opencode": {
      const args = ["run", "--auto", "--format", "json"];
      if (cleanModel) args.push("--model", cleanModel);
      args.push("--", prompt);
      return { ok: true, bin: "opencode", args };
    }
    case "custom": {
      const validated = validateCustomCommand(customCommand);
      if (!validated.ok) {
        return { ok: false, error: validated.error };
      }
      if (!validated.value) {
        return {
          ok: false,
          error: "Custom CLI provider requires a non-empty customCommand executable.",
        };
      }
      const args = prompt.startsWith("-") ? ["--", prompt] : [prompt];
      return { ok: true, bin: validated.value, args };
    }
  }
}

export class NodeAgentCliRunner implements AgentCliRunner {
  private readonly runner: SubprocessRunner;
  private readonly defaultTimeoutMs: number;

  constructor(options: NodeAgentCliRunnerOptions = {}) {
    this.runner = options.runner ?? new NodeSubprocessRunner();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  }

  async run(request: AgentCliRunRequest): Promise<AgentCliRunResult> {
    const built = buildProviderCommand(
      request.provider,
      request.prompt,
      request.model,
      request.customCommand,
    );

    if (!built.ok) {
      return {
        provider: request.provider,
        command: request.customCommand ?? request.provider,
        args: [],
        exitCode: 1,
        stdout: "",
        stderr: built.error,
        durationMs: 0,
        timedOut: false,
        parsedJson: null,
        errorMessage: built.error,
      };
    }

    const overrideBin = process.env.VESPER_AGENT_BIN?.trim();
    const bin = overrideBin && overrideBin.length > 0 ? overrideBin : built.bin;
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;

    const env: Record<string, string> = {
      ...(request.env ?? {}),
      VESPER_PROVIDER: request.provider,
    };
    if (request.model?.trim()) {
      env.VESPER_MODEL = request.model.trim();
    }

    const res = await this.runner.runCommand(bin, built.args, {
      cwd: request.cwd,
      env,
      timeoutMs,
      signal: request.signal,
    });

    const extracted = extractStructuredJson(res.stdout);
    let parsedJson = extracted;
    if (!parsedJson && res.exitCode === 0 && !res.timedOut && res.stdout.trim().length > 0) {
      parsedJson = { summary: res.stdout.trim() };
    }

    let errorMessage: string | null = null;
    if (res.timedOut) {
      errorMessage = `Agent CLI '${bin}' timed out after ${timeoutMs}ms.`;
    } else if (res.exitCode !== 0) {
      const detail = res.stderr.trim() || res.stdout.trim() || `exit code ${res.exitCode}`;
      errorMessage = `Agent CLI '${bin}' failed (${res.exitCode}): ${detail}`;
    }

    return {
      provider: request.provider,
      command: bin,
      args: built.args,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: res.durationMs,
      timedOut: res.timedOut,
      parsedJson,
      errorMessage,
    };
  }
}
