export interface ParsedRepoUrl {
  normalizedUrl: string;
  owner: string;
  name: string;
  slug: string;
  isLocal: boolean;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const VALID_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const VALID_SSH_HOST_RE = /^[A-Za-z0-9.-]+$/;
const SHELL_METACHAR_RE = /[;&|$`><'"(){}\n\r\t ]/;
const MAX_INTERVAL_MS = 365 * 24 * 3_600_000;
const MAX_CRON_LENGTH = 128;
const MAX_CRON_SEGMENTS = 32;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses a URL and returns it only if its scheme is `http:` or `https:`.
 */
export function toSafeHttpUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeRepoName(rawName: string): string {
  return rawName.endsWith(".git") ? rawName.slice(0, -4) : rawName;
}

function isValidRepoSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") return false;
  if (segment.startsWith("-") || segment.includes("..")) return false;
  return VALID_SEGMENT_RE.test(segment);
}

/**
 * Deterministically extracts (owner, name) from GitHub HTTPS, SSH, file://,
 * or local filesystem repository paths.
 */
export function parseRepoUrl(rawUrl: string): ValidationResult<ParsedRepoUrl> {
  if (hasControlChars(rawUrl)) {
    return { ok: false, error: "Repository URL contains invalid control characters." };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Repository URL cannot be empty." };
  }
  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Repository URL cannot start with '-'." };
  }

  // SSH format: git@github.com:owner/name(.git)
  const sshMatch = /^git@([^:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(trimmed);
  if (sshMatch) {
    const host = sshMatch[1] ?? "";
    const owner = sshMatch[2] ?? "";
    const name = sanitizeRepoName(sshMatch[3] ?? "");
    if (!VALID_SSH_HOST_RE.test(host) || host.startsWith("-") || host.includes("..")) {
      return {
        ok: false,
        error: "Repository SSH URL contains invalid host.",
      };
    }
    if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) {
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
    if (parts.some((part) => part === ".." || part === ".")) {
      return {
        ok: false,
        error: "Local repository path cannot contain '.' or '..' traversal segments.",
      };
    }
    const owner = parts[parts.length - 2] ?? "";
    const rawRepo = parts[parts.length - 1] ?? "";
    const name = sanitizeRepoName(rawRepo);
    if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) {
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
    if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") {
      return {
        ok: false,
        error: "file:// repository URL cannot specify a remote hostname.",
      };
    }
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return {
        ok: false,
        error: "file:// repository URL contains malformed percent-encoding.",
      };
    }
    const pathname = decodedPath.replace(/\/+$/, "");
    if (hasControlChars(pathname) || pathname.startsWith("-")) {
      return {
        ok: false,
        error: "file:// repository URL contains invalid path characters.",
      };
    }
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      return {
        ok: false,
        error: "file:// repository URL must include owner and repository name.",
      };
    }
    if (parts.some((part) => part === ".." || part === ".")) {
      return {
        ok: false,
        error: "file:// repository URL cannot contain '.' or '..' traversal segments.",
      };
    }
    const owner = parts[parts.length - 2] ?? "";
    const name = sanitizeRepoName(parts[parts.length - 1] ?? "");
    if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) {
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

  if (!parsed.hostname || parsed.hostname.startsWith("-")) {
    return { ok: false, error: "Repository URL is missing a valid hostname." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Repository URL must not contain embedded credentials." };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: "Repository URL must not contain query strings or fragments." };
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
  if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) {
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
  if (segments.length > MAX_CRON_SEGMENTS) return false;
  const span = max - min + 1;
  for (const segment of segments) {
    const stepParts = segment.split("/");
    if (stepParts.length > 2) return false;

    const rangePart = stepParts[0] ?? "";
    const stepPart = stepParts[1];

    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return false;
      const stepVal = Number.parseInt(stepPart, 10);
      if (stepVal <= 0 || stepVal > span) return false;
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
  if (trimmed.length > MAX_CRON_LENGTH) {
    return {
      ok: false,
      error: `Schedule expression must be ${MAX_CRON_LENGTH} characters or fewer.`,
    };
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
    const intervalMs = amount * multiplier;
    if (!Number.isFinite(intervalMs) || intervalMs > MAX_INTERVAL_MS) {
      return {
        ok: false,
        error: "Interval duration cannot exceed 365 days.",
      };
    }
    return {
      ok: true,
      value: { kind: "interval", intervalMs },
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
  if (hasControlChars(trimmed) || SHELL_METACHAR_RE.test(trimmed) || trimmed.startsWith("-")) {
    return {
      ok: false,
      error:
        "Custom command must be a single executable path or binary name without spaces, leading '-', or shell metacharacters.",
    };
  }
  return { ok: true, value: trimmed };
}

const INVALID_BRANCH_CHAR_RE = /[~^:?*[\\\s]/;

/**
 * Validates a Git branch/ref name against option injection and invalid ref syntax.
 */
export function validateBranchName(branch: string): ValidationResult<string> {
  const trimmed = branch.trim();
  if (!trimmed) {
    return { ok: false, error: "Branch name cannot be empty." };
  }
  if (trimmed.length > 255) {
    return { ok: false, error: "Branch name must be 255 characters or fewer." };
  }
  if (
    hasControlChars(trimmed) ||
    INVALID_BRANCH_CHAR_RE.test(trimmed) ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    trimmed.includes("@{")
  ) {
    return { ok: false, error: `Invalid Git branch name: '${trimmed}'.` };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validates an optional CLI model identifier (empty string means provider default).
 */
export function validateModelName(model: string): ValidationResult<string> {
  const trimmed = model.trim();
  if (!trimmed) {
    return { ok: true, value: "" };
  }
  if (trimmed.length > 128) {
    return { ok: false, error: "Model name must be 128 characters or fewer." };
  }
  if (hasControlChars(trimmed) || /\s/.test(trimmed) || trimmed.startsWith("-")) {
    return {
      ok: false,
      error: "Model name cannot contain whitespace, control characters, or start with '-'.",
    };
  }
  return { ok: true, value: trimmed };
}
