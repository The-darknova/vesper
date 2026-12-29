export interface ParsedRepoUrl {
  normalizedUrl: string;
  owner: string;
  name: string;
  slug: string;
  isLocal: boolean;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const VALID_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SHELL_METACHAR_RE = /[;&|$`><\n\r\t ]/;

function sanitizeRepoName(rawName: string): string {
  return rawName.endsWith(".git") ? rawName.slice(0, -4) : rawName;
}

/**
 * Deterministically extracts (owner, name) from GitHub HTTPS, SSH, file://,
 * or local filesystem repository paths.
 */
export function parseRepoUrl(rawUrl: string): ValidationResult<ParsedRepoUrl> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Repository URL cannot be empty." };
  }

  // SSH format: git@github.com:owner/name(.git)
  const sshMatch = /^git@([^:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(trimmed);
  if (sshMatch) {
    const owner = sshMatch[2] ?? "";
    const name = sanitizeRepoName(sshMatch[3] ?? "");
    if (!VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(name)) {
      return {
        ok: false,
        error: "Repository SSH URL contains invalid owner or repository name.",
      };
    }
    return {
      ok: true,
      value: {
        normalizedUrl: trimmed,
        owner,
        name,
        slug: `${owner}/${name}`,
        isLocal: false,
      },
    };
  }

  // Local absolute path: /path/to/owner/name(.git)
  if (trimmed.startsWith("/")) {
    const cleanPath = trimmed.replace(/\/+$/, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length < 2) {
      return {
        ok: false,
        error: "Local repository path must include at least parent/owner and repository name.",
      };
    }
    const owner = parts[parts.length - 2] ?? "";
    const rawRepo = parts[parts.length - 1] ?? "";
    const name = sanitizeRepoName(rawRepo);
    if (!owner || !name || !VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(name)) {
      return {
        ok: false,
        error: "Local repository path contains invalid owner or repository name.",
      };
    }
    return {
      ok: true,
      value: {
        normalizedUrl: cleanPath,
        owner,
        name,
        slug: `${owner}/${name}`,
        isLocal: true,
      },
    };
  }

  // URL format: https://github.com/owner/name(.git) or file:///.../owner/name(.git)
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Invalid repository URL. Expected HTTPS, SSH, file://, or absolute local path.",
    };
  }

  if (parsed.protocol === "file:") {
    const pathname = decodeURIComponent(parsed.pathname).replace(/\/+$/, "");
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      return {
        ok: false,
        error: "file:// repository URL must include owner and repository name.",
      };
    }
    const owner = parts[parts.length - 2] ?? "";
    const name = sanitizeRepoName(parts[parts.length - 1] ?? "");
    if (!owner || !name || !VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(name)) {
      return {
        ok: false,
        error: "file:// repository URL contains invalid segments.",
      };
    }
    return {
      ok: true,
      value: {
        normalizedUrl: trimmed,
        owner,
        name,
        slug: `${owner}/${name}`,
        isLocal: true,
      },
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: `Unsupported repository protocol: ${parsed.protocol}`,
    };
  }

  if (!parsed.hostname) {
    return { ok: false, error: "Repository URL is missing hostname." };
  }

  const pathParts = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (pathParts.length !== 2) {
    return {
      ok: false,
      error: "HTTP(S) repository URL must specify exactly <owner>/<name> in the path.",
    };
  }

  const owner = pathParts[0] ?? "";
  const name = sanitizeRepoName(pathParts[1] ?? "");
  if (!owner || !name || !VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(name)) {
    return {
      ok: false,
      error: "Repository URL contains invalid owner or repository name.",
    };
  }

  return {
    ok: true,
    value: {
      normalizedUrl: trimmed,
      owner,
      name,
      slug: `${owner}/${name}`,
      isLocal: false,
    },
  };
}

function validateCronField(field: string, min: number, max: number): boolean {
  if (!field) return false;
  const segments = field.split(",");
  for (const segment of segments) {
    const stepParts = segment.split("/");
    if (stepParts.length > 2) return false;

    const rangePart = stepParts[0] ?? "";
    const stepPart = stepParts[1];

    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return false;
      const stepVal = Number.parseInt(stepPart, 10);
      if (stepVal <= 0) return false;
    }

    if (rangePart === "*") {
      continue;
    }

    if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2) return false;
      const startStr = bounds[0] ?? "";
      const endStr = bounds[1] ?? "";
      if (!/^\d+$/.test(startStr) || !/^\d+$/.test(endStr)) return false;
      const start = Number.parseInt(startStr, 10);
      const end = Number.parseInt(endStr, 10);
      if (start < min || end > max || start > end) return false;
      continue;
    }

    if (!/^\d+$/.test(rangePart)) return false;
    const val = Number.parseInt(rangePart, 10);
    if (val < min || val > max) return false;
  }
  return true;
}

export type ParsedSchedule =
  | { kind: "interval"; intervalMs: number }
  | { kind: "cron"; fields: [string, string, string, string, string] };

/**
 * Validates either 5-field cron syntax (minute 0-59, hour 0-23, dom 1-31,
 * month 1-12, dow 0-7) or interval syntax `every:<positiveInt>(s|m|h)`.
 */
export function validateCronExpression(expression: string): ValidationResult<ParsedSchedule> {
  const trimmed = expression.trim();
  if (!trimmed) {
    return { ok: false, error: "Schedule expression cannot be empty." };
  }

  const intervalMatch = /^every:(\d+)(s|m|h)$/.exec(trimmed);
  if (intervalMatch) {
    const amount = Number.parseInt(intervalMatch[1] ?? "0", 10);
    const unit = intervalMatch[2];
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        ok: false,
        error: "Interval duration must be a positive integer.",
      };
    }
    const multiplier = unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
    return {
      ok: true,
      value: { kind: "interval", intervalMs: amount * multiplier },
    };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return {
      ok: false,
      error: "Cron expression must have 5 whitespace-separated fields or use every:<N>(s|m|h).",
    };
  }

  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const ranges: Array<[string, number, number, string]> = [
    [minute, 0, 59, "minute"],
    [hour, 0, 23, "hour"],
    [dom, 1, 31, "day-of-month"],
    [month, 1, 12, "month"],
    [dow, 0, 7, "day-of-week"],
  ];

  for (const [field, min, max, label] of ranges) {
    if (!validateCronField(field, min, max)) {
      return {
        ok: false,
        error: `Invalid ${label} field '${field}' in cron expression (expected ${min}-${max}).`,
      };
    }
  }

  return {
    ok: true,
    value: { kind: "cron", fields: [minute, hour, dom, month, dow] },
  };
}

/**
 * Validates an optional bot custom command as a single executable path/name
 * containing no whitespace or shell metacharacters.
 */
export function validateCustomCommand(
  command: string | null | undefined,
): ValidationResult<string | null> {
  if (command === null || command === undefined) {
    return { ok: true, value: null };
  }
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Custom command cannot be an empty string.",
    };
  }
  if (SHELL_METACHAR_RE.test(trimmed)) {
    return {
      ok: false,
      error:
        "Custom command must be a single executable path or binary name without spaces or shell metacharacters.",
    };
  }
  return { ok: true, value: trimmed };
}
