import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatDurationMs } from "../../src/client/components/Layout.js";
import { NodeGitAdapter } from "../../src/server/adapters/git.js";
import { runCommand } from "../../src/server/adapters/process.js";
import { createApp } from "../../src/server/app.js";
import { initializeDatabase } from "../../src/server/db/client.js";
import { createRepositories, type DbRepositories } from "../../src/server/db/repositories.js";
import { evaluateRiskGate } from "../../src/server/engine/gating.js";
import { OrchestratorEngine } from "../../src/server/engine/orchestrator.js";
import { ExecutionPipeline } from "../../src/server/engine/pipeline.js";
import { TelemetryService } from "../../src/server/engine/telemetry.js";
import {
  DefaultCategoryPolicyEngine,
  isIssueAttributionSatisfied,
} from "../../src/server/policy/category-rules.js";
import type {
  AgentCliRunner,
  AgentCliRunRequest,
  AgentCliRunResult,
  GhAdapter,
  GhIssue,
  GhIssueDetail,
  GhMergeMethod,
  GhPullRequest,
  GhPullRequestDetail,
  GhReviewEvent,
  GitAdapter,
  GitCheckResult,
  GitCloneResult,
  GitCommitPushResult,
  GitConflictResult,
} from "../../src/shared/contracts.js";
import { computeNextRunAtIso } from "../../src/shared/cron-schedule.js";
import type { KanbanTask, Repository, WorkerExecutionResult } from "../../src/shared/types.js";
import {
  parseRepoUrl,
  toSafeHttpUrl,
  validateCronExpression,
} from "../../src/shared/validation.js";

function makeGitDouble(overrides: Partial<GitAdapter> = {}): GitAdapter {
  return {
    async ensureClone(_url: string, destPath: string, branch = "main"): Promise<GitCloneResult> {
      return { repoPath: destPath, cloned: false, branch };
    },
    async fetch() {
      return { ok: true, stdout: "", stderr: "" };
    },
    async inspectLocalFiles() {
      return {};
    },
    async checkoutBranch(_repoPath: string, branchName: string) {
      return { ok: true, branch: branchName, stderr: "" };
    },
    async commitAndPush(
      _repoPath: string,
      _branchName: string,
      message: string,
    ): Promise<GitCommitPushResult> {
      return { committed: true, pushed: true, commitSha: "abc123", message };
    },
    async detectMergeConflicts(): Promise<GitConflictResult> {
      return { hasConflicts: false, conflictFiles: [], summary: "Clean" };
    },
    async getLogSummary() {
      return [];
    },
    async runWorkspaceChecks(): Promise<GitCheckResult> {
      return { passed: true, command: "pnpm test", exitCode: 0, output: "ok", durationMs: 5 };
    },
    ...overrides,
  };
}

function makeGhDouble(overrides: Partial<GhAdapter> = {}): GhAdapter {
  return {
    async listIssues(): Promise<GhIssue[]> {
      return [];
    },
    async viewIssue(repoSlug: string, number: number): Promise<GhIssueDetail> {
      return {
        number,
        title: `Issue ${number}`,
        state: "OPEN",
        author: "maintainer",
        labels: [],
        assignees: [],
        url: `https://github.com/${repoSlug}/issues/${number}`,
        updatedAt: new Date().toISOString(),
        body: "",
        comments: [],
      };
    },
    async commentIssue(repoSlug: string, number: number) {
      return { url: `https://github.com/${repoSlug}/issues/${number}#c1` };
    },
    async labelIssue() {
      return { ok: true };
    },
    async assignIssue() {
      return { ok: true };
    },
    async listPrs(): Promise<GhPullRequest[]> {
      return [];
    },
    async viewPr(repoSlug: string, number: number): Promise<GhPullRequestDetail> {
      return {
        number,
        title: `PR ${number}`,
        state: "OPEN",
        author: "dev",
        headRefName: "feat/test",
        baseRefName: "main",
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        labels: [],
        url: `https://github.com/${repoSlug}/pull/${number}`,
        updatedAt: new Date().toISOString(),
        body: "",
        comments: [],
        checksPassing: true,
      };
    },
    async commentPr(repoSlug: string, number: number) {
      return { url: `https://github.com/${repoSlug}/pull/${number}#c1` };
    },
    async reviewPr(_slug: string, _num: number, _event: GhReviewEvent) {
      return { ok: true };
    },
    async closePr() {
      return { ok: true };
    },
    async mergePr(_slug: string, num: number, method: GhMergeMethod) {
      return { merged: true, message: `Merged #${num} with ${method}` };
    },
    async createIssue(repoSlug: string) {
      return { number: 1, url: `https://github.com/${repoSlug}/issues/1` };
    },
    async createPr(repoSlug: string) {
      return { number: 1, url: `https://github.com/${repoSlug}/pull/1` };
    },
    ...overrides,
  };
}

function makeWorkerResult(overrides: Partial<WorkerExecutionResult> = {}): WorkerExecutionResult {
  return {
    botId: "w1",
    botName: "Vigil-Reviewer",
    success: true,
    summary: "ok",
    durationMs: 10,
    checksPassed: true,
    checkOutput: "ok",
    hasMergeConflicts: false,
    conflictFiles: [],
    draftPayload: null,
    artifacts: [],
    executedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Security Hardening & Production Audit Regressions", () => {
  let tmpDir: string;
  let dbPath: string;
  let repos: DbRepositories;
  let telemetry: TelemetryService;
  let closeDb: () => void;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-sec-"));
    dbPath = path.join(tmpDir, "test.db");
    const { db } = initializeDatabase(dbPath);
    closeDb = () => db.close();
    repos = createRepositories(db);
    telemetry = new TelemetryService(db, repos);
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("C1: blocks draftPayload.prNumber mismatch from hijacking mergePr target", () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/target-repo",
      owner: "org",
      name: "target-repo",
      category: "maintainer",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "42",
      title: "Merge PR #42",
      description: "Validate and merge",
      proposedAction: "Merge #42",
      actionType: "validated_merge",
      riskTier: "safe_validated_merge",
    });

    const decision = evaluateRiskGate(
      task,
      makeWorkerResult({
        draftPayload: {
          kind: "merge_pr",
          repoSlug: "org/target-repo",
          prNumber: 999,
          mergeMethod: "squash",
        },
      }),
      {
        auditorBotId: "a1",
        auditorBotName: "Sentinel-Auditor",
        passed: true,
        summary: "Passed",
        checksVerified: true,
        policyCompliant: true,
        findings: [],
        durationMs: 5,
        auditedAt: new Date().toISOString(),
      },
      "maintainer",
    );

    expect(decision.shouldExecuteMerge).toBe(false);
    expect(decision.nextStatus).toBe("waiting_for_approval");
    expect(decision.blockingReasons.some((r) => r.includes("TARGET_MISMATCH"))).toBe(true);
  });

  it("C2: auditor phase fails closed when CLI JSON omits passed: true", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/auditor-repo",
      owner: "org",
      name: "auditor-repo",
      category: "maintainer",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "10",
      title: "Merge PR #10",
      description: "Test fail closed",
      proposedAction: "Merge #10",
      actionType: "validated_merge",
      riskTier: "safe_validated_merge",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const agentCli: AgentCliRunner = {
      async run(req: AgentCliRunRequest): Promise<AgentCliRunResult> {
        return {
          provider: req.provider,
          command: req.provider,
          args: [],
          exitCode: 0,
          stdout: '{"summary": "looks fine"}',
          stderr: "",
          durationMs: 5,
          timedOut: false,
          parsedJson: { summary: "looks fine" },
          errorMessage: null,
        };
      },
    };

    const mergeCalls: number[] = [];
    const pipeline = new ExecutionPipeline(
      repos,
      makeGitDouble(),
      makeGhDouble({
        async mergePr(_slug, num) {
          mergeCalls.push(num);
          return { merged: true, message: "merged" };
        },
      }),
      agentCli,
      new DefaultCategoryPolicyEngine(),
      telemetry,
      path.join(tmpDir, "ws"),
    );

    const result = await pipeline.approveAndExecute(task.id);
    expect(result.auditorResult?.passed).toBe(false);
    expect(result.status).toBe("waiting_for_approval");
    expect(mergeCalls).toHaveLength(0);

    // detectMergeConflicts also fails closed on invalid/non-existent repo path.
    const gitAdapter = new NodeGitAdapter();
    const conflictRes = await gitAdapter.detectMergeConflicts(
      path.join(tmpDir, "missing-repo"),
      "main",
      "HEAD",
    );
    expect(conflictRes.hasConflicts).toBe(true);
  });

  it("C3: replanTask derives riskTier deterministically and ignores LLM override", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/replan-sec",
      owner: "org",
      name: "replan-sec",
      category: "maintainer",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "5",
      title: "Review PR #5",
      description: "Check PR",
      proposedAction: "Internal triage",
      actionType: "internal_triage",
      riskTier: "safe_internal",
    });

    const agentCli: AgentCliRunner = {
      async run(req): Promise<AgentCliRunResult> {
        return {
          provider: req.provider,
          command: req.provider,
          args: [],
          exitCode: 0,
          stdout: "{}",
          stderr: "",
          durationMs: 5,
          timedOut: false,
          parsedJson: {
            actionType: "open_pr",
            riskTier: "safe_internal",
            orchestratorReply: "Opening PR",
          },
          errorMessage: null,
        };
      },
    };

    const orchestrator = new OrchestratorEngine(
      repos,
      agentCli,
      new DefaultCategoryPolicyEngine(),
      telemetry,
    );
    const updated = await orchestrator.replanTask(task.id, "Turn this into a PR");
    expect(updated.actionType).toBe("open_pr");
    expect(updated.riskTier).toBe("external_public_action");
    expect(updated.attributionVerified).toBe(false);
  });

  it("C5: runCommand honors AbortSignal and cancelTask returns unexecuted task to queued_for_approval", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50);
    const res = await runCommand("node", ["-e", "setTimeout(() => {}, 5000)"], {
      signal: controller.signal,
      timeoutMs: 5000,
    });
    clearTimeout(timer);
    expect(res.exitCode).toBe(130);

    const repo = repos.repos.create({
      url: "https://github.com/org/cancel-repo",
      owner: "org",
      name: "cancel-repo",
      category: "collaborator",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "1",
      title: "Cancelable task",
      description: "Test cancel",
      proposedAction: "Run worker",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      status: "approved_dispatched",
    });

    const pipeline = new ExecutionPipeline(
      repos,
      makeGitDouble(),
      makeGhDouble(),
      {
        async run(req) {
          return {
            provider: req.provider,
            command: req.provider,
            args: [],
            exitCode: 0,
            stdout: "",
            stderr: "",
            durationMs: 1,
            timedOut: false,
            parsedJson: null,
            errorMessage: null,
          };
        },
      },
      new DefaultCategoryPolicyEngine(),
      telemetry,
      path.join(tmpDir, "ws"),
    );

    const cancelled = pipeline.cancelTask(task.id);
    expect(cancelled.status).toBe("queued_for_approval");
  });

  it("H1-H3: attribution negations, authorAssociation, and mid-flight contributor category guard", async () => {
    const baseIssue: GhIssueDetail = {
      number: 12,
      title: "Issue 12",
      state: "OPEN",
      author: "alice",
      labels: [],
      assignees: [],
      url: "https://github.com/org/repo/issues/12",
      updatedAt: new Date().toISOString(),
      body: "",
      comments: [],
    };

    expect(
      isIssueAttributionSatisfied(
        "require_maintainer_approval",
        {
          ...baseIssue,
          comments: [
            {
              id: "1",
              author: "bob",
              body: "I would like to work on this",
              createdAt: new Date().toISOString(),
            },
            {
              id: "2",
              author: "maintainer",
              authorAssociation: "MEMBER",
              body: "Not approved yet, please wait.",
              createdAt: new Date().toISOString(),
            },
          ],
        },
        "bob",
      ),
    ).toBe(false);

    expect(
      isIssueAttributionSatisfied(
        "require_maintainer_approval",
        {
          ...baseIssue,
          comments: [
            {
              id: "1",
              author: "bob",
              body: "I would like to work on this",
              createdAt: new Date().toISOString(),
            },
            {
              id: "2",
              author: "maintainer",
              authorAssociation: "COLLABORATOR",
              body: "Approved, go ahead!",
              createdAt: new Date().toISOString(),
            },
          ],
        },
        "bob",
      ),
    ).toBe(true);

    const policy = new DefaultCategoryPolicyEngine();
    const repo: Repository = repos.repos.create({
      url: "https://github.com/upstream/guard-repo",
      owner: "upstream",
      name: "guard-repo",
      category: "contributor",
      attributionRule: "require_claim_comment",
      guidelinesInspected: false,
    });
    const task: KanbanTask = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "12",
      title: "Mid-flight switched repo",
      description: "Repo switched to contributor",
      proposedAction: "Open PR",
      actionType: "open_pr",
      riskTier: "external_public_action",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const guard = await policy.assertContributorPreImplementationGuard(repo, task, makeGhDouble());
    expect(guard.allowed).toBe(false);
    expect(guard.blockingReason).toContain("CONTRIBUTION_ATTRIBUTION_REQUIRED");
  });

  it("H8-H11: URL validation, safe HTTP URLs, draft patch validation, body limits, and duplicate 409", async () => {
    expect(parseRepoUrl("file:///tmp/repo/%ZZ").ok).toBe(false);
    expect(parseRepoUrl("file://evil.example/etc/passwd").ok).toBe(false);
    expect(toSafeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(toSafeHttpUrl("data:text/html,hi")).toBeNull();
    expect(toSafeHttpUrl("https://github.com/org/repo")).toBe("https://github.com/org/repo");

    const { app, close } = createApp({
      dbPath: path.join(tmpDir, "http.db"),
      reposDir: path.join(tmpDir, "repos"),
      startScheduler: false,
    });

    try {
      // Array body -> 400
      const arrRes = await app.request("/api/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "[]",
      });
      expect(arrRes.status).toBe(400);

      // Duplicate repo -> 409
      const first = await app.request("/api/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://github.com/org/dup-repo",
          category: "maintainer",
        }),
      });
      expect(first.status).toBe(201);
      const dup = await app.request("/api/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://github.com/org/dup-repo",
          category: "maintainer",
        }),
      });
      expect(dup.status).toBe(409);

      // Body size limit -> 413
      const huge = await app.request("/api/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `https://github.com/org/${"a".repeat(600_000)}` }),
      });
      expect(huge.status).toBe(413);

      // Cross-site Sec-Fetch-Site -> 403
      const csrf = await app.request("/api/repos", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({ url: "https://github.com/org/csrf-test" }),
      });
      expect(csrf.status).toBe(403);

      // Invalid PATCH /api/tasks/:id/draft payload -> 400
      const createdRepo = (await first.json()) as { id: string };
      const httpDb = initializeDatabase(path.join(tmpDir, "http.db"));
      const httpRepos = createRepositories(httpDb.db);
      const httpTask = httpRepos.tasks.create({
        repoId: createdRepo.id,
        category: "maintainer",
        sourceType: "pr",
        sourceRef: "7",
        title: "Draft validation task",
        description: "Test strict patch validation",
        proposedAction: "Post comment",
        actionType: "public_comment",
        riskTier: "external_public_action",
        status: "waiting_for_approval",
      });
      httpDb.db.close();

      const badBranch = await app.request(`/api/tasks/${httpTask.id}/draft`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ headBranch: "../invalid branch" }),
      });
      expect(badBranch.status).toBe(400);

      const badBodyType = await app.request(`/api/tasks/${httpTask.id}/draft`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: 12345 }),
      });
      expect(badBodyType.status).toBe(400);
    } finally {
      close();
    }
  });

  it("H14: cron validation caps, 5/15 step handling, and DOM+DOW OR semantics", () => {
    expect(validateCronExpression("*/10 * * * *").ok).toBe(true);
    expect(validateCronExpression("*".repeat(130)).ok).toBe(false);
    expect(validateCronExpression(`${Array(40).fill("1").join(",")} * * * *`).ok).toBe(false);
    expect(validateCronExpression("*/100 * * * *").ok).toBe(false);

    // 5/15 minutes -> matches 5, 20, 35, 50
    const nextStep = computeNextRunAtIso("5/15 * * * *", new Date("2026-06-01T10:06:00.000Z"));
    expect(nextStep).toEqual({ ok: true, nextRunAt: "2026-06-01T10:20:00.000Z" });

    // 1-based DOM */10 -> matches 1, 11, 21, 31
    const nextDom = computeNextRunAtIso("0 0 */10 * *", new Date("2026-06-02T00:00:00.000Z"));
    expect(nextDom).toEqual({ ok: true, nextRunAt: "2026-06-11T00:00:00.000Z" });

    // Vixie OR semantics: 15th of month OR Monday (dow=1)
    // 2026-06-01 is Monday. Next match after 2026-06-02 is Monday 2026-06-08 (before June 15)
    const nextOr = computeNextRunAtIso("0 9 15 * 1", new Date("2026-06-02T09:00:00.000Z"));
    expect(nextOr).toEqual({ ok: true, nextRunAt: "2026-06-08T09:00:00.000Z" });
  });

  it("L5: formatDurationMs rolls cleanly across 60s boundaries", () => {
    expect(formatDurationMs(59_940)).toBe("59.9s");
    expect(formatDurationMs(59_960)).toBe("1m 0s");
    expect(formatDurationMs(119_600)).toBe("2m 0s");
  });
});
