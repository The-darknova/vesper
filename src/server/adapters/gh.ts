import type {
  GhAdapter,
  GhIssue,
  GhIssueComment,
  GhIssueDetail,
  GhMergeMethod,
  GhPullRequest,
  GhPullRequestDetail,
  GhReviewEvent,
  SubprocessRunner,
} from "../../shared/contracts.js";
import { toSafeHttpUrl } from "../../shared/validation.js";
import { NodeSubprocessRunner } from "./process.js";

export interface NodeGhAdapterOptions {
  runner?: SubprocessRunner;
  ghBin?: string;
  timeoutMs?: number;
}

export class GhAdapterError extends Error {
  readonly exitCode: number;
  readonly stderr: string;
  readonly command: string;
  readonly args: string[];

  constructor(
    message: string,
    details: { exitCode: number; stderr: string; command: string; args: string[] },
  ) {
    super(message);
    this.name = "GhAdapterError";
    this.exitCode = details.exitCode;
    this.stderr = details.stderr;
    this.command = details.command;
    this.args = details.args;
  }
}

const VALID_REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

function assertValidRepoSlug(repoSlug: string): void {
  const trimmed = repoSlug.trim();
  if (!VALID_REPO_SLUG_RE.test(trimmed) || trimmed.startsWith("-") || trimmed.includes("..")) {
    throw new GhAdapterError(`Invalid repository slug: '${repoSlug}'`, {
      exitCode: 1,
      stderr: `Invalid repository slug: '${repoSlug}'`,
      command: "gh",
      args: [],
    });
  }
}

function sanitizeGhArgList(items: string[]): string[] {
  return items
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && !item.startsWith("-"));
}

type RawRecord = Record<string, unknown>;

function extractAuthor(val: unknown): string {
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "login" in val) {
    const login = (val as { login?: unknown }).login;
    if (typeof login === "string") return login;
  }
  return "unknown";
}

function extractLabels(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === "string") {
      out.push(item);
    } else if (item && typeof item === "object" && "name" in item) {
      const name = (item as { name?: unknown }).name;
      if (typeof name === "string") out.push(name);
    }
  }
  return out;
}

function extractAssignees(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === "string") {
      out.push(item);
    } else if (item && typeof item === "object" && "login" in item) {
      const login = (item as { login?: unknown }).login;
      if (typeof login === "string") out.push(login);
    }
  }
  return out;
}

function normalizeComments(val: unknown): GhIssueComment[] {
  if (!Array.isArray(val)) return [];
  return val.map((item, idx) => {
    const rec = (item && typeof item === "object" ? item : {}) as RawRecord;
    return {
      id: typeof rec.id === "string" ? rec.id : String(rec.id ?? `comment-${idx + 1}`),
      author: extractAuthor(rec.author),
      ...(typeof rec.authorAssociation === "string"
        ? { authorAssociation: rec.authorAssociation.toUpperCase() }
        : {}),
      body: typeof rec.body === "string" ? rec.body : "",
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date(0).toISOString(),
    };
  });
}

function normalizeIssue(raw: RawRecord): GhIssue {
  const state = raw.state === "CLOSED" ? "CLOSED" : "OPEN";
  return {
    number: Number(raw.number ?? 0),
    title: typeof raw.title === "string" ? raw.title : "",
    state,
    author: extractAuthor(raw.author),
    labels: extractLabels(raw.labels),
    assignees: extractAssignees(raw.assignees),
    url: typeof raw.url === "string" ? raw.url : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
}

function normalizePr(raw: RawRecord): GhPullRequest {
  const state = raw.state === "MERGED" ? "MERGED" : raw.state === "CLOSED" ? "CLOSED" : "OPEN";
  const mergeable =
    raw.mergeable === "MERGEABLE" || raw.mergeable === "CONFLICTING" ? raw.mergeable : "UNKNOWN";
  const reviewDecision =
    raw.reviewDecision === "APPROVED" ||
    raw.reviewDecision === "CHANGES_REQUESTED" ||
    raw.reviewDecision === "REVIEW_REQUIRED"
      ? raw.reviewDecision
      : null;

  return {
    number: Number(raw.number ?? 0),
    title: typeof raw.title === "string" ? raw.title : "",
    state,
    author: extractAuthor(raw.author),
    headRefName: typeof raw.headRefName === "string" ? raw.headRefName : "",
    baseRefName: typeof raw.baseRefName === "string" ? raw.baseRefName : "main",
    mergeable,
    reviewDecision,
    labels: extractLabels(raw.labels),
    url: typeof raw.url === "string" ? raw.url : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
}

function computeChecksPassing(raw: RawRecord): boolean {
  if (typeof raw.checksPassing === "boolean") {
    return raw.checksPassing;
  }
  const rollup = raw.statusCheckRollup;
  if (!Array.isArray(rollup) || rollup.length === 0) {
    return true;
  }
  for (const check of rollup) {
    if (!check || typeof check !== "object") continue;
    const rec = check as RawRecord;
    const conclusion = typeof rec.conclusion === "string" ? rec.conclusion.toUpperCase() : "";
    const state = typeof rec.state === "string" ? rec.state.toUpperCase() : "";
    const status = typeof rec.status === "string" ? rec.status.toUpperCase() : "";
    if (
      conclusion === "FAILURE" ||
      conclusion === "CANCELLED" ||
      conclusion === "TIMED_OUT" ||
      conclusion === "ACTION_REQUIRED" ||
      conclusion === "STARTUP_FAILURE" ||
      conclusion === "STALE" ||
      state === "FAILURE" ||
      state === "ERROR"
    ) {
      return false;
    }
    const isPassingConclusion =
      conclusion === "SUCCESS" || conclusion === "NEUTRAL" || conclusion === "SKIPPED";
    if (
      !isPassingConclusion &&
      (status === "IN_PROGRESS" ||
        status === "QUEUED" ||
        status === "WAITING" ||
        status === "REQUESTED" ||
        status === "PENDING" ||
        state === "PENDING" ||
        state === "EXPECTED")
    ) {
      return false;
    }
  }
  return true;
}

export class NodeGhAdapter implements GhAdapter {
  private readonly runner: SubprocessRunner;
  private readonly explicitGhBin?: string;
  private readonly timeoutMs: number;

  constructor(options: NodeGhAdapterOptions = {}) {
    this.runner = options.runner ?? new NodeSubprocessRunner();
    this.explicitGhBin = options.ghBin;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private getGhBin(): string {
    return this.explicitGhBin ?? (process.env.VESPER_GH_BIN || "gh");
  }

  private async execGh(args: string[]): Promise<string> {
    const bin = this.getGhBin();
    const res = await this.runner.runCommand(bin, args, {
      timeoutMs: this.timeoutMs,
      env: {
        GH_PROMPT_DISABLED: "1",
      },
    });

    if (res.timedOut) {
      throw new GhAdapterError(`gh command timed out after ${this.timeoutMs}ms`, {
        exitCode: res.exitCode || 124,
        stderr: res.stderr,
        command: bin,
        args,
      });
    }

    if (res.exitCode !== 0) {
      const detail = res.stderr.trim() || res.stdout.trim() || `exit code ${res.exitCode}`;
      throw new GhAdapterError(`gh ${args.slice(0, 2).join(" ")} failed: ${detail}`, {
        exitCode: res.exitCode,
        stderr: res.stderr,
        command: bin,
        args,
      });
    }

    return res.stdout;
  }

  private parseJson<T>(stdout: string, args: string[]): T {
    try {
      return JSON.parse(stdout) as T;
    } catch (error) {
      throw new GhAdapterError(
        `Failed to parse JSON output from gh ${args.slice(0, 2).join(" ")}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        {
          exitCode: 0,
          stderr: stdout,
          command: this.getGhBin(),
          args,
        },
      );
    }
  }

  async listIssues(repoSlug: string): Promise<GhIssue[]> {
    assertValidRepoSlug(repoSlug);
    const args = [
      "issue",
      "list",
      "--repo",
      repoSlug,
      "--state",
      "open",
      "--json",
      "number,title,state,author,labels,assignees,url,updatedAt",
    ];
    const stdout = await this.execGh(args);
    const items = this.parseJson<RawRecord[]>(stdout, args);
    return items.map(normalizeIssue);
  }

  async viewIssue(repoSlug: string, number: number): Promise<GhIssueDetail> {
    assertValidRepoSlug(repoSlug);
    const args = [
      "issue",
      "view",
      String(number),
      "--repo",
      repoSlug,
      "--json",
      "number,title,state,author,labels,assignees,url,updatedAt,body,comments",
    ];
    const stdout = await this.execGh(args);
    const raw = this.parseJson<RawRecord>(stdout, args);
    return {
      ...normalizeIssue(raw),
      body: typeof raw.body === "string" ? raw.body : "",
      comments: normalizeComments(raw.comments),
    };
  }

  async commentIssue(repoSlug: string, number: number, body: string): Promise<{ url: string }> {
    assertValidRepoSlug(repoSlug);
    const args = ["issue", "comment", String(number), "--repo", repoSlug, "--body", body];
    const stdout = (await this.execGh(args)).trim();
    const fallbackUrl = `https://github.com/${repoSlug}/issues/${number}`;
    if (stdout.startsWith("{")) {
      const parsed = this.parseJson<{ url?: string }>(stdout, args);
      const safe = toSafeHttpUrl(parsed.url);
      if (safe) return { url: safe };
    }
    const urlMatch = /https?:\/\/\S+/.exec(stdout);
    return {
      url: toSafeHttpUrl(urlMatch?.[0]) ?? fallbackUrl,
    };
  }

  async labelIssue(repoSlug: string, number: number, labels: string[]): Promise<{ ok: boolean }> {
    assertValidRepoSlug(repoSlug);
    const safeLabels = sanitizeGhArgList(labels);
    if (safeLabels.length === 0) return { ok: true };
    const args = [
      "issue",
      "edit",
      String(number),
      "--repo",
      repoSlug,
      "--add-label",
      safeLabels.join(","),
    ];
    await this.execGh(args);
    return { ok: true };
  }

  async assignIssue(
    repoSlug: string,
    number: number,
    assignees: string[],
  ): Promise<{ ok: boolean }> {
    assertValidRepoSlug(repoSlug);
    const safeAssignees = sanitizeGhArgList(assignees);
    if (safeAssignees.length === 0) return { ok: true };
    const args = [
      "issue",
      "edit",
      String(number),
      "--repo",
      repoSlug,
      "--add-assignee",
      safeAssignees.join(","),
    ];
    await this.execGh(args);
    return { ok: true };
  }

  async listPrs(repoSlug: string): Promise<GhPullRequest[]> {
    assertValidRepoSlug(repoSlug);
    const args = [
      "pr",
      "list",
      "--repo",
      repoSlug,
      "--state",
      "open",
      "--json",
      "number,title,state,author,headRefName,baseRefName,mergeable,reviewDecision,labels,url,updatedAt",
    ];
    const stdout = await this.execGh(args);
    const items = this.parseJson<RawRecord[]>(stdout, args);
    return items.map(normalizePr);
  }

  async viewPr(repoSlug: string, number: number): Promise<GhPullRequestDetail> {
    assertValidRepoSlug(repoSlug);
    const args = [
      "pr",
      "view",
      String(number),
      "--repo",
      repoSlug,
      "--json",
      "number,title,state,author,headRefName,baseRefName,mergeable,reviewDecision,labels,url,updatedAt,body,comments,statusCheckRollup",
    ];
    const stdout = await this.execGh(args);
    const raw = this.parseJson<RawRecord>(stdout, args);
    return {
      ...normalizePr(raw),
      body: typeof raw.body === "string" ? raw.body : "",
      comments: normalizeComments(raw.comments),
      checksPassing: computeChecksPassing(raw),
    };
  }

  async commentPr(repoSlug: string, number: number, body: string): Promise<{ url: string }> {
    assertValidRepoSlug(repoSlug);
    const args = ["pr", "comment", String(number), "--repo", repoSlug, "--body", body];
    const stdout = (await this.execGh(args)).trim();
    const fallbackUrl = `https://github.com/${repoSlug}/pull/${number}`;
    if (stdout.startsWith("{")) {
      const parsed = this.parseJson<{ url?: string }>(stdout, args);
      const safe = toSafeHttpUrl(parsed.url);
      if (safe) return { url: safe };
    }
    const urlMatch = /https?:\/\/\S+/.exec(stdout);
    return {
      url: toSafeHttpUrl(urlMatch?.[0]) ?? fallbackUrl,
    };
  }

  async reviewPr(
    repoSlug: string,
    number: number,
    event: GhReviewEvent,
    body: string,
  ): Promise<{ ok: boolean }> {
    assertValidRepoSlug(repoSlug);
    const flag =
      event === "APPROVE"
        ? "--approve"
        : event === "REQUEST_CHANGES"
          ? "--request-changes"
          : "--comment";
    const args = ["pr", "review", String(number), "--repo", repoSlug, flag, "--body", body];
    await this.execGh(args);
    return { ok: true };
  }

  async closePr(repoSlug: string, number: number, comment?: string): Promise<{ ok: boolean }> {
    assertValidRepoSlug(repoSlug);
    const args = ["pr", "close", String(number), "--repo", repoSlug];
    if (comment && comment.trim().length > 0) {
      args.push("--comment", comment);
    }
    await this.execGh(args);
    return { ok: true };
  }

  async mergePr(
    repoSlug: string,
    number: number,
    method: GhMergeMethod,
  ): Promise<{ merged: boolean; message: string }> {
    assertValidRepoSlug(repoSlug);
    const flag = method === "squash" ? "--squash" : method === "rebase" ? "--rebase" : "--merge";
    const args = ["pr", "merge", String(number), "--repo", repoSlug, flag];
    const stdout = (await this.execGh(args)).trim();
    if (stdout.startsWith("{")) {
      const parsed = this.parseJson<{ merged?: boolean; message?: string }>(stdout, args);
      return {
        merged: parsed.merged ?? true,
        message: parsed.message ?? `Merged PR #${number} via ${method}.`,
      };
    }
    return {
      merged: true,
      message: stdout || `Merged PR #${number} via ${method}.`,
    };
  }

  async createIssue(
    repoSlug: string,
    title: string,
    body: string,
    labels: string[] = [],
  ): Promise<{ number: number; url: string }> {
    assertValidRepoSlug(repoSlug);
    const safeLabels = sanitizeGhArgList(labels);
    const args = ["issue", "create", "--repo", repoSlug, "--title", title, "--body", body];
    if (safeLabels.length > 0) {
      args.push("--label", safeLabels.join(","));
    }
    const stdout = (await this.execGh(args)).trim();
    if (stdout.startsWith("{")) {
      const parsed = this.parseJson<{ number?: number; url?: string }>(stdout, args);
      const num = Number(parsed.number ?? 0);
      return {
        number: num,
        url: toSafeHttpUrl(parsed.url) ?? `https://github.com/${repoSlug}/issues/${num}`,
      };
    }
    const numMatch = /\/issues\/(\d+)/.exec(stdout);
    const number = numMatch?.[1] ? Number.parseInt(numMatch[1], 10) : 0;
    const urlMatch = /https?:\/\/\S+/.exec(stdout);
    return {
      number,
      url: toSafeHttpUrl(urlMatch?.[0]) ?? `https://github.com/${repoSlug}/issues/${number}`,
    };
  }

  async createPr(
    repoSlug: string,
    title: string,
    body: string,
    head: string,
    base: string,
  ): Promise<{ number: number; url: string }> {
    assertValidRepoSlug(repoSlug);
    const args = [
      "pr",
      "create",
      "--repo",
      repoSlug,
      "--title",
      title,
      "--body",
      body,
      "--head",
      head,
      "--base",
      base,
    ];
    const stdout = (await this.execGh(args)).trim();
    if (stdout.startsWith("{")) {
      const parsed = this.parseJson<{ number?: number; url?: string }>(stdout, args);
      const num = Number(parsed.number ?? 0);
      return {
        number: num,
        url: toSafeHttpUrl(parsed.url) ?? `https://github.com/${repoSlug}/pull/${num}`,
      };
    }
    const numMatch = /\/pull\/(\d+)/.exec(stdout);
    const number = numMatch?.[1] ? Number.parseInt(numMatch[1], 10) : 0;
    const urlMatch = /https?:\/\/\S+/.exec(stdout);
    return {
      number,
      url: toSafeHttpUrl(urlMatch?.[0]) ?? `https://github.com/${repoSlug}/pull/${number}`,
    };
  }

  async getAuthenticatedUser(): Promise<string | null> {
    try {
      const stdout = (await this.execGh(["api", "user", "--jq", ".login"])).trim();
      return stdout.length > 0 ? stdout : null;
    } catch {
      return null;
    }
  }

  async ensureFork(
    repoSlug: string,
    preferSsh = false,
  ): Promise<{ forkOwner: string; forkSlug: string; cloneUrl: string } | null> {
    assertValidRepoSlug(repoSlug);
    const forkOwner = await this.getAuthenticatedUser();
    if (!forkOwner) return null;
    const repoName = repoSlug.split("/")[1];
    if (!repoName) return null;
    try {
      await this.execGh(["repo", "fork", repoSlug, "--clone=false"]);
    } catch {
      // Fork may already exist; resolve actual coordinates below.
    }
    let forkSlug = `${forkOwner}/${repoName}`;
    let sshUrl = `git@github.com:${forkSlug}.git`;
    let httpsUrl = `https://github.com/${forkSlug}.git`;
    try {
      const viewOut = (
        await this.execGh(["repo", "view", forkSlug, "--json", "nameWithOwner,sshUrl,url"])
      ).trim();
      if (viewOut.startsWith("{")) {
        const parsed = this.parseJson<{
          nameWithOwner?: string;
          sshUrl?: string;
          url?: string;
        }>(viewOut, ["repo", "view"]);
        if (parsed.nameWithOwner?.includes("/")) {
          forkSlug = parsed.nameWithOwner;
        }
        if (typeof parsed.sshUrl === "string" && parsed.sshUrl.trim()) {
          sshUrl = parsed.sshUrl.trim();
        } else {
          sshUrl = `git@github.com:${forkSlug}.git`;
        }
        const safeWebUrl = toSafeHttpUrl(parsed.url);
        if (safeWebUrl) {
          const clean = safeWebUrl.replace(/\/+$/, "");
          httpsUrl = clean.endsWith(".git") ? clean : `${clean}.git`;
        } else {
          httpsUrl = `https://github.com/${forkSlug}.git`;
        }
      }
    } catch {
      // Use default computed fork coordinates when view fails.
    }
    const resolvedOwner = forkSlug.split("/")[0] || forkOwner;
    return {
      forkOwner: resolvedOwner,
      forkSlug,
      cloneUrl: preferSsh ? sshUrl : httpsUrl,
    };
  }
}
