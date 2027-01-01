import path from "node:path";
import type {
  AgentCliRunner,
  AgentCliRunRequest,
  AgentCliRunResult,
  SubprocessRunner,
} from "../../shared/contracts.js";
import type { CliProvider } from "../../shared/types.js";
import { validateCustomCommand } from "../../shared/validation.js";
import { NodeSubprocessRunner } from "./process.js";

const DEFAULT_AGENT_TIMEOUT_MS = 300_000;
const MIN_AGENT_TIMEOUT_MS = 10_000;
const MAX_AGENT_TIMEOUT_MS = 1_800_000;

export const KNOWN_PROVIDER_BINS = new Set(["claude", "codex", "agy", "opencode"]);

export function resolveAgentTimeoutMs(): number {
  const raw = process.env.VESPER_AGENT_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_AGENT_TIMEOUT_MS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_AGENT_TIMEOUT_MS;
  return Math.max(MIN_AGENT_TIMEOUT_MS, Math.min(MAX_AGENT_TIMEOUT_MS, parsed));
}

export function shouldUseAgentBinOverride(
  overrideBin: string | undefined,
  targetBin: string,
): boolean {
  const trimmed = overrideBin?.trim();
  if (!trimmed) return false;
  const overrideBase = path.basename(trimmed).toLowerCase();
  const targetBase = path.basename(targetBin).toLowerCase();
  if (overrideBase === targetBase) return true;
  // Do not redirect e.g. `claude` flags to `agy` when VESPER_AGENT_BIN names a real provider CLI.
  return !KNOWN_PROVIDER_BINS.has(overrideBase);
}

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

function hasDomainKeys(obj: Record<string, unknown>): boolean {
  return Object.keys(obj).some((key) => DOMAIN_JSON_KEYS.has(key));
}

function isErrorEnvelope(obj: Record<string, unknown>): boolean {
  return (
    obj.is_error === true ||
    (typeof obj.status === "string" && obj.status.toUpperCase() === "ERROR")
  );
}

function extractEnvelopeErrorText(obj: Record<string, unknown>): string | null {
  for (const key of ["error", "result", "message", "response", "detail"] as const) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
    if (isPlainObject(val)) {
      const nested = extractEnvelopeErrorText(val);
      if (nested) return nested;
    }
  }
  return null;
}

function extractNestedEnvelopeText(obj: Record<string, unknown>): string | null {
  for (const key of ENVELOPE_TEXT_KEYS) {
    const inner = obj[key];
    if (typeof inner === "string" && inner.trim().length > 0) {
      return inner.trim();
    }
  }
  if (
    isPlainObject(obj.part) &&
    typeof obj.part.text === "string" &&
    obj.part.text.trim().length > 0
  ) {
    return obj.part.text.trim();
  }
  if (isPlainObject(obj.message)) {
    const msgContent = obj.message.content;
    if (typeof msgContent === "string" && msgContent.trim().length > 0) {
      return msgContent.trim();
    }
    if (Array.isArray(msgContent)) {
      const joined = msgContent
        .map((item) =>
          isPlainObject(item) && typeof item.text === "string" ? item.text.trim() : "",
        )
        .filter((s) => s.length > 0)
        .join("\n");
      if (joined.length > 0) return joined;
    }
  }
  return null;
}

function unwrapCliEnvelope(obj: Record<string, unknown>, depth: number): Record<string, unknown> {
  if (depth >= 2) return obj;
  if (hasDomainKeys(obj)) {
    return obj;
  }
  const innerText = extractNestedEnvelopeText(obj);
  if (innerText) {
    const extracted = extractStructuredJsonInternal(innerText, depth + 1);
    if (extracted) {
      if (typeof extracted.summary === "string" && extracted.summary.trim().length > 0) {
        return extracted;
      }
      const strippedProse = innerText.replace(/```[\s\S]*?```/g, "").trim();
      const derivedSummary = strippedProse || innerText;
      return { ...extracted, summary: derivedSummary };
    }
    return { summary: innerText };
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

  const rawCandidates = extractBalancedJsonObjects(trimmed);
  let lastDomainObj: Record<string, unknown> | null = null;
  let lastTextSummary: Record<string, unknown> | null = null;
  let firstParsed: Record<string, unknown> | null = null;

  for (const candidate of rawCandidates) {
    const parsed = tryParseJsonObject(candidate);
    if (!parsed) continue;
    if (!firstParsed) firstParsed = parsed;

    const unwrapped = unwrapCliEnvelope(parsed, depth);
    if (hasDomainKeys(unwrapped)) {
      lastDomainObj = unwrapped;
    } else if (extractNestedEnvelopeText(parsed)) {
      lastTextSummary = unwrapped;
    }
  }

  if (lastDomainObj) return lastDomainObj;
  if (lastTextSummary) return lastTextSummary;
  return firstParsed ? unwrapCliEnvelope(firstParsed, depth) : null;
}

export function extractStructuredJson(stdout: string): Record<string, unknown> | null {
  return extractStructuredJsonInternal(stdout, 0);
}

/**
 * Unwraps raw JSON CLI envelopes (such as `{"conversation_id":...,"response":"..."}`)
 * into clean human-readable prose suitable for UI turn summaries.
 */
export function cleanAgentSummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    const parsed = tryParseJsonObject(trimmed);
    if (parsed) {
      const unwrapped = unwrapCliEnvelope(parsed, 0);
      if (typeof unwrapped.summary === "string" && unwrapped.summary.trim()) {
        return unwrapped.summary.trim();
      }
      const nested = extractNestedEnvelopeText(parsed);
      if (nested) return nested;
    }
  }
  return trimmed;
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
      const args = ["--output-format", "json", "--no-server", "--disable-slash-commands"];
      if (cleanModel) args.push("--model", cleanModel);
      args.push(`--print=${prompt}`);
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
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? resolveAgentTimeoutMs();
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
    const bin =
      overrideBin && shouldUseAgentBinOverride(overrideBin, built.bin) ? overrideBin : built.bin;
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

    const rawDirect = tryParseJsonObject(res.stdout.trim());
    const outerErrorEnvelope = rawDirect && isErrorEnvelope(rawDirect) ? rawDirect : null;
    const extracted = extractStructuredJson(res.stdout);
    let parsedJson = outerErrorEnvelope ? null : extracted;
    if (
      !outerErrorEnvelope &&
      !parsedJson &&
      res.exitCode === 0 &&
      !res.timedOut &&
      res.stdout.trim().length > 0
    ) {
      parsedJson = { summary: res.stdout.trim() };
    }

    let exitCode = res.exitCode;
    let errorMessage: string | null = null;
    if (res.timedOut) {
      errorMessage = `Agent CLI '${bin}' timed out after ${timeoutMs}ms.`;
    } else if (res.exitCode !== 0) {
      const envelopeErr = outerErrorEnvelope ? extractEnvelopeErrorText(outerErrorEnvelope) : null;
      const detail =
        res.stderr.trim() || envelopeErr || res.stdout.trim() || `exit code ${res.exitCode}`;
      errorMessage = `Agent CLI '${bin}' failed (${res.exitCode}): ${detail}`;
    } else if (outerErrorEnvelope) {
      exitCode = 1;
      const detail = extractEnvelopeErrorText(outerErrorEnvelope) || "Agent CLI reported an error.";
      errorMessage = `Agent CLI '${bin}' failed: ${detail}`;
    }

    return {
      provider: request.provider,
      command: bin,
      args: built.args,
      exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: res.durationMs,
      timedOut: res.timedOut,
      parsedJson,
      errorMessage,
    };
  }
}
