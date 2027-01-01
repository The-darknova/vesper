import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatDurationMs } from "../../src/client/components/Layout.js";
import { NodeAgentCliRunner } from "../../src/server/adapters/agent-cli.js";
import { NodeGitAdapter } from "../../src/server/adapters/git.js";
import { runCommand } from "../../src/server/adapters/process.js";
import { createApp } from "../../src/server/app.js";
import { initializeDatabase, openDatabase } from "../../src/server/db/client.js";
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

  it("pre-prod audit: CLI arg ordering, leading-dash prompt safety, and opencode run", async () => {
    const captured: Array<{ bin: string; args: string[] }> = [];
    const cliRunner = new NodeAgentCliRunner({
      runner: {
        async runCommand(bin, args) {
          captured.push({ bin, args });
          return {
            command: bin,
            args,
            exitCode: 0,
            stdout: '{"summary":"ok"}',
            stderr: "",
            durationMs: 1,
            timedOut: false,
          };
        },
      },
    });
    const dashPrompt = "--dangerously-ignore-prompt";
    await cliRunner.run({ provider: "claude", prompt: dashPrompt, model: "sonnet" });
    await cliRunner.run({ provider: "codex", prompt: dashPrompt, model: "gpt-5" });
    await cliRunner.run({ provider: "agy", prompt: dashPrompt, model: "gemini" });
    await cliRunner.run({ provider: "opencode", prompt: dashPrompt, model: "m1" });

    expect(captured).toEqual([
      {
        bin: "claude",
        args: ["-p", "--output-format", "json", "--model", "sonnet", "--", dashPrompt],
      },
      {
        bin: "codex",
        args: ["exec", "--model", "gpt-5", "--", dashPrompt],
      },
      {
        bin: "agy",
        args: [
          "--output-format",
          "json",
          "--no-server",
          "--disable-slash-commands",
          "--model",
          "gemini",
          `--print=${dashPrompt}`,
        ],
      },
      {
        bin: "opencode",
        args: ["run", "--auto", "--format", "json", "--model", "m1", "--", dashPrompt],
      },
    ]);
  });

  it("pre-prod audit: fork PR conflict detection uses fetched local branch vesper/pr-<N>", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/fork-conflict",
      owner: "org",
      name: "fork-conflict",
      category: "maintainer",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "77",
      title: "Review fork PR #77",
      description: "Check conflicts on fork PR",
      proposedAction: "Review PR #77",
      actionType: "code_review",
      riskTier: "safe_internal",
    });

    const detectedHeads: string[] = [];
    const pipeline = new ExecutionPipeline(
      repos,
      makeGitDouble({
        async fetchPrHead(_repoPath, prNumber, localBranch) {
          expect(prNumber).toBe(77);
          return { ok: true, branch: localBranch, stderr: "" };
        },
        async detectMergeConflicts(_repoPath, _base, headRef) {
          detectedHeads.push(headRef);
          return { hasConflicts: false, conflictFiles: [], summary: "Clean" };
        },
      }),
      makeGhDouble({
        async viewPr(repoSlug, number) {
          return {
            number,
            title: "Fork PR",
            state: "OPEN",
            author: "external",
            headRefName: "fork-only-branch",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            reviewDecision: null,
            labels: [],
            url: `https://github.com/${repoSlug}/pull/${number}`,
            updatedAt: new Date().toISOString(),
            body: "",
            comments: [],
            checksPassing: true,
          };
        },
      }),
      {
        async run(req) {
          return {
            provider: req.provider,
            command: req.provider,
            args: [],
            exitCode: 0,
            stdout: '{"passed":true,"summary":"ok"}',
            stderr: "",
            durationMs: 1,
            timedOut: false,
            parsedJson: { passed: true, summary: "ok" },
            errorMessage: null,
          };
        },
      },
      new DefaultCategoryPolicyEngine(),
      telemetry,
      path.join(tmpDir, "ws"),
    );

    await pipeline.approveAndExecute(task.id);
    expect(detectedHeads).toEqual(["vesper/pr-77"]);
  });

  it("pre-prod audit: remote contributor create_pr commits locally and never pushes to upstream origin", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/upstream/oss-project",
      owner: "upstream",
      name: "oss-project",
      category: "contributor",
      attributionRule: "none",
      guidelinesInspected: true,
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "contributor",
      sourceType: "issue",
      sourceRef: "5",
      title: "Contributor PR",
      description: "Must push to fork only",
      proposedAction: "Open PR",
      actionType: "open_pr",
      riskTier: "external_public_action",
      status: "waiting_for_approval",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    let commitLocalCalled = 0;
    let commitAndPushCalled = 0;
    const pipeline = new ExecutionPipeline(
      repos,
      makeGitDouble({
        async commitLocal() {
          commitLocalCalled += 1;
          return { committed: true, commitSha: "deadbeef", message: "Committed locally" };
        },
        async commitAndPush() {
          commitAndPushCalled += 1;
          return { committed: true, pushed: true, commitSha: "deadbeef", message: "pushed" };
        },
      }),
      makeGhDouble({
        async ensureFork() {
          return null;
        },
      }),
      {
        async run(req) {
          return {
            provider: req.provider,
            command: req.provider,
            args: [],
            exitCode: 0,
            stdout: "{}",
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

    const updated = await pipeline.approveFinalExecution(task.id);
    expect(commitLocalCalled).toBe(1);
    expect(commitAndPushCalled).toBe(0);
    expect(updated.status).toBe("waiting_for_approval");
    expect(updated.blockingReasons.some((r) => r.includes("personal fork"))).toBe(true);
  });

  it("pre-prod audit: contributor guard fails closed on gh.viewIssue error even with stale attributionVerified", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/upstream/fail-closed",
      owner: "upstream",
      name: "fail-closed",
      category: "contributor",
      attributionRule: "require_claim_comment",
      guidelinesInspected: true,
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "contributor",
      sourceType: "issue",
      sourceRef: "19",
      title: "Open PR #19",
      description: "Live check throws",
      proposedAction: "Open PR",
      actionType: "open_pr",
      riskTier: "external_public_action",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const policy = new DefaultCategoryPolicyEngine();
    const guard = await policy.assertContributorPreImplementationGuard(
      repo,
      task,
      makeGhDouble({
        async viewIssue() {
          throw new Error("network timeout");
        },
      }),
    );
    expect(guard.allowed).toBe(false);
    expect(guard.attributionVerified).toBe(false);
    expect(guard.blockingReason).toContain("CONTRIBUTION_ATTRIBUTION_UNVERIFIED");
  });

  it("pre-prod audit: evaluateCategoryProposal scopes attribution to authenticatedUser", () => {
    const policy = new DefaultCategoryPolicyEngine();
    const repo = repos.repos.create({
      url: "https://github.com/upstream/auth-user-prop",
      owner: "upstream",
      name: "auth-user-prop",
      category: "contributor",
      attributionRule: "require_claim_comment",
      guidelinesInspected: true,
    });

    const proposal = policy.evaluateCategoryProposal(repo, {
      sourceType: "issue",
      sourceRef: "8",
      guidelinesInspected: true,
      authenticatedUser: "alice",
      issue: {
        number: 8,
        title: "Someone else claimed it",
        state: "OPEN",
        author: "maintainer",
        labels: [],
        assignees: ["bob"],
        url: "https://github.com/upstream/auth-user-prop/issues/8",
        updatedAt: new Date().toISOString(),
        body: "",
        comments: [
          {
            id: "c1",
            author: "bob",
            body: "Claiming this issue",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    });
    expect(proposal.actionType).toBe("claim_or_attribution");
    expect(proposal.attributionVerified).toBe(false);
  });

  it("pre-prod audit: evaluateRiskGate blocks draftPayload.issueNumber mismatch", () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/issue-target",
      owner: "org",
      name: "issue-target",
      category: "collaborator",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "14",
      title: "Comment on #14",
      description: "Verify target pinning",
      proposedAction: "Post comment",
      actionType: "public_comment",
      riskTier: "external_public_action",
    });

    const decision = evaluateRiskGate(
      task,
      makeWorkerResult({
        draftPayload: {
          kind: "comment_issue",
          repoSlug: "org/issue-target",
          issueNumber: 99,
          body: "hijacked",
        },
      }),
      {
        auditorBotId: "a1",
        auditorBotName: "Sentinel-Auditor",
        passed: true,
        summary: "ok",
        checksVerified: true,
        policyCompliant: true,
        findings: [],
        durationMs: 1,
        auditedAt: new Date().toISOString(),
      },
      "collaborator",
    );

    expect(decision.nextStatus).toBe("waiting_for_approval");
    expect(decision.blockingReasons.some((r) => r.includes("TARGET_MISMATCH"))).toBe(true);
  });

  it("pre-prod audit: HTTP security headers, Referer CSRF, VESPER_ALLOWED_HOSTS, routine PATCH, and task pagination", async () => {
    const prevAllowed = process.env.VESPER_ALLOWED_HOSTS;
    process.env.VESPER_ALLOWED_HOSTS = "vesper.internal";
    const { app, close } = createApp({
      dbPath: path.join(tmpDir, "preprod-http.db"),
      reposDir: path.join(tmpDir, "preprod-repos"),
      startScheduler: false,
    });
    try {
      const health = await app.request("/api/health", {
        headers: { host: "vesper.internal:3001" },
      });
      expect(health.status).toBe(200);
      const csp = health.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(health.headers.get("permissions-policy")).toBe(
        "camera=(), microphone=(), geolocation=()",
      );

      // Referer CSRF blocked when Origin is absent
      const badReferer = await app.request("/api/repos", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          referer: "https://evil.example/attack",
        },
        body: JSON.stringify({ url: "https://github.com/org/x", category: "maintainer" }),
      });
      expect(badReferer.status).toBe(403);

      // Invalid pagination params return 400
      expect((await app.request("/api/tasks?limit=0")).status).toBe(400);
      expect((await app.request("/api/tasks?limit=abc")).status).toBe(400);
      expect((await app.request("/api/tasks?offset=-1")).status).toBe(400);

      // PATCH /api/routines/:id rejects unsatisfiable cron even when disabled
      const createdRoutine = await app.request("/api/routines", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Weekly",
          cronExpression: "every:1h",
          categoryFilter: "all",
          enabled: true,
        }),
      });
      expect(createdRoutine.status).toBe(201);
      const routine = (await createdRoutine.json()) as { id: string };
      const badPatch = await app.request(`/api/routines/${routine.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cronExpression: "0 0 31 2 *", enabled: false }),
      });
      expect(badPatch.status).toBe(400);
    } finally {
      close();
      if (prevAllowed === undefined) delete process.env.VESPER_ALLOWED_HOSTS;
      else process.env.VESPER_ALLOWED_HOSTS = prevAllowed;
    }
  });

  it("pre-prod audit: replanTask does not clobber already-running checker bot and closeStreams fires handlers", async () => {
    const checkerBot = repos.bots.getByRole("checker");
    expect(checkerBot).not.toBeNull();
    if (!checkerBot) return;
    repos.bots.setRunning(checkerBot.id, "Active checker scan", null);

    const repo = repos.repos.create({
      url: "https://github.com/org/replan-concurrency",
      owner: "org",
      name: "replan-concurrency",
      category: "maintainer",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "3",
      title: "Replan while busy",
      description: "Bot should remain running",
      proposedAction: "Triage",
      actionType: "internal_triage",
      riskTier: "safe_internal",
    });

    const orchestrator = new OrchestratorEngine(
      repos,
      {
        async run(req) {
          return {
            provider: req.provider,
            command: req.provider,
            args: [],
            exitCode: 0,
            stdout: "{}",
            stderr: "",
            durationMs: 1,
            timedOut: false,
            parsedJson: { orchestratorReply: "Updated" },
            errorMessage: null,
          };
        },
      },
      new DefaultCategoryPolicyEngine(),
      telemetry,
    );

    await orchestrator.replanTask(task.id, "Keep it concise");
    const after = repos.bots.getById(checkerBot.id);
    expect(after?.status).toBe("running");
    expect(after?.currentActivity).toBe("Active checker scan");

    let closedCount = 0;
    telemetry.onShutdown(() => {
      closedCount += 1;
    });
    telemetry.closeStreams();
    telemetry.closeStreams();
    expect(closedCount).toBe(1);
  });

  it("pre-prod audit: IPv6 VESPER_ALLOWED_HOSTS normalization and SQLite WAL/SHM 0600 permissions", async () => {
    const dbFile = path.join(tmpDir, "wal-perms.db");
    const testDb = openDatabase(dbFile);
    try {
      expect(fs.statSync(dbFile).mode & 0o777).toBe(0o600);
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${dbFile}${suffix}`;
        if (fs.existsSync(sidecar)) {
          expect(fs.statSync(sidecar).mode & 0o777).toBe(0o600);
        }
      }
    } finally {
      testDb.close();
    }

    const prevAllowed = process.env.VESPER_ALLOWED_HOSTS;
    process.env.VESPER_ALLOWED_HOSTS = "vesper.internal,2001:db8::1";
    const { app, close } = createApp({
      dbPath: path.join(tmpDir, "ipv6-http.db"),
      reposDir: path.join(tmpDir, "ipv6-repos"),
      startScheduler: false,
    });
    try {
      const ipv6Health = await app.request("/api/health", {
        headers: { host: "[2001:db8::1]:3001" },
      });
      expect(ipv6Health.status).toBe(200);

      const allowedIpv6Origin = await app.request("/api/repos", {
        method: "POST",
        headers: {
          host: "[2001:db8::1]:3001",
          origin: "http://[2001:db8::1]:3001",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      // Passes origin check and fails validation (400), not 403 ORIGIN_FORBIDDEN.
      expect(allowedIpv6Origin.status).toBe(400);

      const blockedIpv6Origin = await app.request("/api/repos", {
        method: "POST",
        headers: {
          host: "[2001:db8::1]:3001",
          origin: "http://[2001:db8::2]:3001",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(blockedIpv6Origin.status).toBe(403);
    } finally {
      close();
      if (prevAllowed === undefined) delete process.env.VESPER_ALLOWED_HOSTS;
      else process.env.VESPER_ALLOWED_HOSTS = prevAllowed;
    }
  });

  it("audit fix: NDJSON envelope extraction and explicit error envelope handling", async () => {
    const cliRunner = new NodeAgentCliRunner({
      runner: {
        async runCommand(bin, args) {
          const isError = args.some((a) => a.includes("TRIGGER_ERROR"));
          if (isError) {
            return {
              command: bin,
              args,
              exitCode: 0,
              stdout: JSON.stringify({
                type: "result",
                is_error: true,
                result: "Not logged in",
              }),
              stderr: "",
              durationMs: 1,
              timedOut: false,
            };
          }
          const isStatusErr = args.some((a) => a.includes("TRIGGER_STATUS_ERROR"));
          if (isStatusErr) {
            return {
              command: bin,
              args,
              exitCode: 0,
              stdout: JSON.stringify({
                status: "ERROR",
                error: "Quota exhausted",
              }),
              stderr: "",
              durationMs: 1,
              timedOut: false,
            };
          }
          return {
            command: bin,
            args,
            exitCode: 0,
            stdout: [
              JSON.stringify({ type: "step_start", timestamp: 1 }),
              JSON.stringify({
                type: "text",
                part: { text: 'Done.\n```json\n{"passed":true,"summary":"NDJSON ok"}\n```' },
              }),
              JSON.stringify({ type: "step_finish", reason: "stop" }),
            ].join("\n"),
            stderr: "",
            durationMs: 1,
            timedOut: false,
          };
        },
      },
    });

    const okRes = await cliRunner.run({ provider: "opencode", prompt: "Inspect PR" });
    expect(okRes.exitCode).toBe(0);
    expect(okRes.parsedJson).toEqual({ passed: true, summary: "NDJSON ok" });

    const errRes = await cliRunner.run({ provider: "claude", prompt: "TRIGGER_ERROR" });
    expect(errRes.exitCode).toBe(1);
    expect(errRes.parsedJson).toBeNull();
    expect(errRes.errorMessage).toContain("Not logged in");

    const statusErrRes = await cliRunner.run({ provider: "agy", prompt: "TRIGGER_STATUS_ERROR" });
    expect(statusErrRes.exitCode).toBe(1);
    expect(statusErrRes.parsedJson).toBeNull();
    expect(statusErrRes.errorMessage).toContain("Quota exhausted");
  });

  it("audit fix: agy envelope unwrapping preserves prose summary when fenced JSON omits summary", async () => {
    const cliRunner = new NodeAgentCliRunner({
      runner: {
        async runCommand(bin, args) {
          return {
            command: bin,
            args,
            exitCode: 0,
            stdout: JSON.stringify({
              conversation_id: "conv-123",
              status: "SUCCESS",
              response: 'Assessment text.\n```json\n{"draftPayload":{"body":"hello"}}\n```',
            }),
            stderr: "",
            durationMs: 1,
            timedOut: false,
          };
        },
      },
    });

    const res = await cliRunner.run({ provider: "agy", prompt: "Assess issue" });
    expect(res.exitCode).toBe(0);
    expect(res.parsedJson).toEqual({
      draftPayload: { body: "hello" },
      summary: "Assessment text.",
    });
  });

  it("audit fix: worker failure skips auditor CLI, deduplicates findings, emits error telemetry, blocks publish, and supports retry", async () => {
    const {
      app,
      repos: appRepos,
      close,
    } = createApp({
      dbPath: path.join(tmpDir, "retry-pipeline.db"),
      reposDir: path.join(tmpDir, "retry-repos"),
      startScheduler: false,
      git: makeGitDouble(),
      gh: makeGhDouble(),
      agentCli: (() => {
        let calls = 0;
        return {
          async run(req: AgentCliRunRequest): Promise<AgentCliRunResult> {
            calls += 1;
            if (calls === 1) {
              return {
                provider: req.provider,
                command: req.provider,
                args: [],
                exitCode: 2,
                stdout: "",
                stderr: "Simulated CLI exit 2",
                durationMs: 5,
                timedOut: false,
                parsedJson: null,
                errorMessage: "Agent CLI 'agy' failed (2): Simulated CLI exit 2",
              };
            }
            return {
              provider: req.provider,
              command: req.provider,
              args: [],
              exitCode: 0,
              stdout: '{"summary":"Retried ok","passed":true}',
              stderr: "",
              durationMs: 5,
              timedOut: false,
              parsedJson: { summary: "Retried ok", passed: true },
              errorMessage: null,
            };
          },
        };
      })(),
    });

    try {
      const repo = appRepos.repos.create({
        url: "https://github.com/org/retry-test",
        owner: "org",
        name: "retry-test",
        category: "maintainer",
        guidelinesInspected: true,
      });
      const task = appRepos.tasks.create({
        repoId: repo.id,
        category: "maintainer",
        sourceType: "issue",
        sourceRef: "42",
        title: "Attribute issue #42",
        description: "Test retry flow",
        proposedAction: "Post attribution note",
        actionType: "claim_or_attribution",
        riskTier: "external_public_action",
        guidelinesChecked: true,
        attributionVerified: false,
      });

      const failApprove = await app.request(`/api/tasks/${task.id}/approve`, { method: "POST" });
      expect(failApprove.status).toBe(200);
      const failedTask = (await failApprove.json()) as KanbanTask;
      expect(failedTask.status).toBe("waiting_for_approval");
      expect(failedTask.workerResult?.success).toBe(false);
      expect(failedTask.auditorResult?.passed).toBe(false);
      // Auditor CLI was skipped on worker failure so findings are not duplicated.
      expect(failedTask.auditorResult?.findings).toHaveLength(1);
      expect(failedTask.blockingReasons).toHaveLength(1);
      expect(failedTask.workerResult?.draftPayload?.body).toContain("Maintainer attribution note");

      // worker_completed emitted with status: "error" so overview blockedOrError counts it.
      const overviewRes = await app.request("/api/overview");
      const overview = (await overviewRes.json()) as {
        timeSeries: Array<{ blockedOrError: number }>;
      };
      expect(overview.timeSeries.some((p) => p.blockedOrError >= 1)).toBe(true);

      // approve-final must refuse publishing a crashed worker's fallback draft.
      const blockedPublish = await app.request(`/api/tasks/${task.id}/approve-final`, {
        method: "POST",
      });
      expect(blockedPublish.status).toBe(409);

      // Retry clears stale failure state and runs worker + auditor cleanly.
      const retryRes = await app.request(`/api/tasks/${task.id}/retry`, { method: "POST" });
      expect(retryRes.status).toBe(200);
      const retriedTask = (await retryRes.json()) as KanbanTask;
      expect(retriedTask.status).toBe("waiting_for_approval");
      expect(retriedTask.workerResult?.success).toBe(true);
      expect(retriedTask.auditorResult?.passed).toBe(true);
      expect(retriedTask.blockingReasons).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("audit fix: checker sub-agent failure emits warning event without polluting task descriptions", async () => {
    const {
      app,
      repos: appRepos,
      close,
    } = createApp({
      dbPath: path.join(tmpDir, "checker-warn.db"),
      reposDir: path.join(tmpDir, "checker-warn-repos"),
      startScheduler: false,
      git: makeGitDouble(),
      gh: makeGhDouble({
        async listIssues(repoSlug) {
          return [
            {
              number: 5,
              title: "Clean issue",
              state: "OPEN",
              author: "alice",
              labels: ["bug"],
              assignees: [],
              url: `https://github.com/${repoSlug}/issues/5`,
              updatedAt: new Date().toISOString(),
            },
          ];
        },
        async viewIssue(repoSlug, number) {
          return {
            number,
            title: "Clean issue",
            state: "OPEN",
            author: "alice",
            labels: ["bug"],
            assignees: [],
            url: `https://github.com/${repoSlug}/issues/${number}`,
            updatedAt: new Date().toISOString(),
            body: "Repro steps",
            comments: [],
          };
        },
      }),
      agentCli: {
        async run(req) {
          return {
            provider: req.provider,
            command: req.provider,
            args: [],
            exitCode: 2,
            stdout: "",
            stderr: "boom",
            durationMs: 2,
            timedOut: false,
            parsedJson: null,
            errorMessage: "Agent CLI 'agy' failed (2): boom",
          };
        },
      },
    });

    try {
      appRepos.repos.create({
        url: "https://github.com/org/clean-desc",
        owner: "org",
        name: "clean-desc",
        category: "maintainer",
        guidelinesInspected: true,
      });

      const runRes = await app.request("/api/checker/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(runRes.status).toBe(201);

      const tasks = appRepos.tasks.list();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.description).not.toContain("Sub-agent CLI exited");

      const events = appRepos.events.listRecent(50);
      expect(events.some((ev) => ev.eventType === "checker_subagent_warning")).toBe(true);
    } finally {
      close();
    }
  });
});
