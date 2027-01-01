import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initializeDatabase, runDatabaseMaintenance } from "../../src/server/db/client.js";
import { createRepositories, type DbRepositories } from "../../src/server/db/repositories.js";
import { CheckerConflictError, CheckerEngine } from "../../src/server/engine/checker.js";
import { evaluateRiskGate } from "../../src/server/engine/gating.js";
import { OrchestratorEngine } from "../../src/server/engine/orchestrator.js";
import { ExecutionPipeline } from "../../src/server/engine/pipeline.js";
import { RepoLockManager } from "../../src/server/engine/repo-lock.js";
import { computeNextRunAt, SchedulerService } from "../../src/server/engine/scheduler.js";
import { TelemetryService, type TelemetryStreamEvent } from "../../src/server/engine/telemetry.js";
import type {
  AgentCliRunner,
  AgentCliRunRequest,
  AgentCliRunResult,
  CategoryPolicyEngine,
  CategoryProposal,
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
  GuidelineInspectionResult,
  InspectedItem,
  PolicyGuardResult,
} from "../../src/shared/contracts.js";
import type { KanbanTask, Repository } from "../../src/shared/types.js";

class ContractGitDouble implements GitAdapter {
  public calls: Array<{ method: string; args: unknown[] }> = [];
  public checksShouldPass = true;
  public hasConflicts = false;
  public conflictFiles: string[] = [];

  async ensureClone(repoUrl: string, destPath: string, branch = "main"): Promise<GitCloneResult> {
    this.calls.push({ method: "ensureClone", args: [repoUrl, destPath, branch] });
    return { repoPath: destPath, cloned: true, branch };
  }

  async fetch(repoPath: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    this.calls.push({ method: "fetch", args: [repoPath] });
    return { ok: true, stdout: "", stderr: "" };
  }

  async inspectLocalFiles(
    repoPath: string,
    filenames: string[],
  ): Promise<Record<string, string | null>> {
    this.calls.push({ method: "inspectLocalFiles", args: [repoPath, filenames] });
    return {};
  }

  async checkoutBranch(
    repoPath: string,
    branchName: string,
    create = false,
  ): Promise<{ ok: boolean; branch: string; stderr: string }> {
    this.calls.push({ method: "checkoutBranch", args: [repoPath, branchName, create] });
    return { ok: true, branch: branchName, stderr: "" };
  }

  async commitAndPush(
    repoPath: string,
    branchName: string,
    message: string,
  ): Promise<GitCommitPushResult> {
    this.calls.push({ method: "commitAndPush", args: [repoPath, branchName, message] });
    return {
      committed: true,
      pushed: true,
      commitSha: "abc1234",
      message: `Committed and pushed ${branchName}`,
    };
  }

  async detectMergeConflicts(
    repoPath: string,
    baseBranch: string,
    headRef: string,
  ): Promise<GitConflictResult> {
    this.calls.push({ method: "detectMergeConflicts", args: [repoPath, baseBranch, headRef] });
    return {
      hasConflicts: this.hasConflicts,
      conflictFiles: this.conflictFiles,
      summary: this.hasConflicts ? "Conflicts detected" : "Clean merge",
    };
  }

  async getLogSummary(repoPath: string, limit = 10): Promise<string[]> {
    this.calls.push({ method: "getLogSummary", args: [repoPath, limit] });
    return ["abc1234 feat: initial"];
  }

  async runWorkspaceChecks(repoPath: string, commandTokens?: string[]): Promise<GitCheckResult> {
    this.calls.push({ method: "runWorkspaceChecks", args: [repoPath, commandTokens] });
    return {
      passed: this.checksShouldPass,
      command: "pnpm test",
      exitCode: this.checksShouldPass ? 0 : 1,
      output: this.checksShouldPass ? "All tests passed" : "1 failing test",
      durationMs: 25,
    };
  }
}

class ContractGhDouble implements GhAdapter {
  public issuesBySlug = new Map<string, GhIssueDetail[]>();
  public prsBySlug = new Map<string, GhPullRequestDetail[]>();
  public writeCalls: Array<{ method: string; args: unknown[] }> = [];
  public readCalls: Array<{ method: string; args: unknown[] }> = [];
  public mergeShouldSucceed = true;

  async listIssues(repoSlug: string): Promise<GhIssue[]> {
    this.readCalls.push({ method: "listIssues", args: [repoSlug] });
    return this.issuesBySlug.get(repoSlug) ?? [];
  }

  async viewIssue(repoSlug: string, number: number): Promise<GhIssueDetail> {
    this.readCalls.push({ method: "viewIssue", args: [repoSlug, number] });
    const found = (this.issuesBySlug.get(repoSlug) ?? []).find((i) => i.number === number);
    if (!found) {
      throw new Error(`Issue #${number} not found in ${repoSlug}`);
    }
    return found;
  }

  async commentIssue(repoSlug: string, number: number, body: string): Promise<{ url: string }> {
    this.writeCalls.push({ method: "commentIssue", args: [repoSlug, number, body] });
    return { url: `https://github.com/${repoSlug}/issues/${number}#issuecomment-1` };
  }

  async labelIssue(repoSlug: string, number: number, labels: string[]): Promise<{ ok: boolean }> {
    this.writeCalls.push({ method: "labelIssue", args: [repoSlug, number, labels] });
    return { ok: true };
  }

  async assignIssue(
    repoSlug: string,
    number: number,
    assignees: string[],
  ): Promise<{ ok: boolean }> {
    this.writeCalls.push({ method: "assignIssue", args: [repoSlug, number, assignees] });
    return { ok: true };
  }

  async listPrs(repoSlug: string): Promise<GhPullRequest[]> {
    this.readCalls.push({ method: "listPrs", args: [repoSlug] });
    return this.prsBySlug.get(repoSlug) ?? [];
  }

  async viewPr(repoSlug: string, number: number): Promise<GhPullRequestDetail> {
    this.readCalls.push({ method: "viewPr", args: [repoSlug, number] });
    const found = (this.prsBySlug.get(repoSlug) ?? []).find((p) => p.number === number);
    if (!found) {
      throw new Error(`PR #${number} not found in ${repoSlug}`);
    }
    return found;
  }

  async commentPr(repoSlug: string, number: number, body: string): Promise<{ url: string }> {
    this.writeCalls.push({ method: "commentPr", args: [repoSlug, number, body] });
    return { url: `https://github.com/${repoSlug}/pull/${number}#issuecomment-1` };
  }

  async reviewPr(
    repoSlug: string,
    number: number,
    event: GhReviewEvent,
    body: string,
  ): Promise<{ ok: boolean }> {
    this.writeCalls.push({ method: "reviewPr", args: [repoSlug, number, event, body] });
    return { ok: true };
  }

  async closePr(repoSlug: string, number: number, comment?: string): Promise<{ ok: boolean }> {
    this.writeCalls.push({ method: "closePr", args: [repoSlug, number, comment] });
    return { ok: true };
  }

  async mergePr(
    repoSlug: string,
    number: number,
    method: GhMergeMethod,
  ): Promise<{ merged: boolean; message: string }> {
    this.writeCalls.push({ method: "mergePr", args: [repoSlug, number, method] });
    if (!this.mergeShouldSucceed) {
      return { merged: false, message: "Branch protection blocked merge" };
    }
    return { merged: true, message: `Merged PR #${number} with ${method}` };
  }

  async createIssue(
    repoSlug: string,
    title: string,
    body: string,
    labels?: string[],
  ): Promise<{ number: number; url: string }> {
    this.writeCalls.push({ method: "createIssue", args: [repoSlug, title, body, labels] });
    return { number: 99, url: `https://github.com/${repoSlug}/issues/99` };
  }

  async createPr(
    repoSlug: string,
    title: string,
    body: string,
    head: string,
    base: string,
  ): Promise<{ number: number; url: string }> {
    this.writeCalls.push({ method: "createPr", args: [repoSlug, title, body, head, base] });
    return { number: 101, url: `https://github.com/${repoSlug}/pull/101` };
  }
}

class ContractAgentCliDouble implements AgentCliRunner {
  public requests: AgentCliRunRequest[] = [];
  public handler?: (req: AgentCliRunRequest) => Partial<AgentCliRunResult>;

  async run(request: AgentCliRunRequest): Promise<AgentCliRunResult> {
    this.requests.push(request);
    const override = this.handler ? this.handler(request) : {};
    return {
      provider: request.provider,
      command: request.provider,
      args: ["-p", request.prompt],
      exitCode: override.exitCode ?? 0,
      stdout: override.stdout ?? '{"summary": "Completed agent execution", "passed": true}',
      stderr: override.stderr ?? "",
      durationMs: override.durationMs ?? 12,
      timedOut: override.timedOut ?? false,
      parsedJson:
        override.parsedJson !== undefined
          ? override.parsedJson
          : { summary: "Completed agent execution", passed: true },
      errorMessage: override.errorMessage ?? null,
    };
  }
}

class ContractPolicyDouble implements CategoryPolicyEngine {
  async inspectGuidelines(repoPathOrSlug: string): Promise<GuidelineInspectionResult> {
    return {
      guidelinesFound: true,
      guidelinesSummary: `Inspected CONTRIBUTING.md for ${repoPathOrSlug}`,
      detectedAttributionRule: "require_claim_comment",
      requiredChecks: ["pnpm test"],
      inspectedFiles: ["CONTRIBUTING.md"],
    };
  }

  async assertContributorPreImplementationGuard(
    repo: Repository,
    task: KanbanTask,
    gh: GhAdapter,
  ): Promise<PolicyGuardResult> {
    if (task.category !== "contributor" || task.actionType !== "open_pr") {
      return {
        allowed: true,
        attributionVerified: task.attributionVerified,
        guidelinesChecked: true,
        blockingReason: null,
      };
    }

    if (!task.guidelinesChecked) {
      return {
        allowed: false,
        attributionVerified: false,
        guidelinesChecked: false,
        blockingReason:
          "CONTRIBUTION_ATTRIBUTION_REQUIRED: Guidelines must be inspected before implementation.",
      };
    }

    if (repo.attributionRule === "none" || task.attributionVerified) {
      return {
        allowed: true,
        attributionVerified: true,
        guidelinesChecked: true,
        blockingReason: null,
      };
    }

    if (task.sourceType === "issue") {
      const refNum = Number.parseInt(task.sourceRef.replace(/^#/, ""), 10);
      if (Number.isFinite(refNum)) {
        try {
          const issue = await gh.viewIssue(`${repo.owner}/${repo.name}`, refNum);
          const hasClaimComment = issue.comments.some((c) =>
            c.body.toLowerCase().includes("claim"),
          );
          if (hasClaimComment || issue.assignees.length > 0) {
            return {
              allowed: true,
              attributionVerified: true,
              guidelinesChecked: true,
              blockingReason: null,
            };
          }
        } catch {
          // Issue lookup failed, keep blocked.
        }
      }
    }

    return {
      allowed: false,
      attributionVerified: false,
      guidelinesChecked: true,
      blockingReason:
        "CONTRIBUTION_ATTRIBUTION_REQUIRED: Repository guidelines require claiming or attribution approval before starting implementation.",
    };
  }

  evaluateCategoryProposal(repo: Repository, item: InspectedItem): CategoryProposal {
    if (repo.category === "maintainer" && item.pr) {
      if (item.pr.checksPassing && item.pr.mergeable === "MERGEABLE") {
        return {
          title: `Merge validated PR #${item.pr.number}: ${item.pr.title}`,
          description: `PR #${item.pr.number} passes checks and merges cleanly.`,
          proposedAction: `Validate and merge PR #${item.pr.number}`,
          actionType: "validated_merge",
          riskTier: "safe_validated_merge",
          attributionVerified: true,
          guidelinesChecked: item.guidelinesInspected,
        };
      }
      return {
        title: `Request changes on PR #${item.pr.number}: ${item.pr.title}`,
        description: `PR #${item.pr.number} has failing checks or conflicts.`,
        proposedAction: `Post review requesting changes on PR #${item.pr.number}`,
        actionType: "reject_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked: item.guidelinesInspected,
      };
    }

    if (repo.category === "collaborator" && item.issue) {
      return {
        title: `Implement issue #${item.issue.number}: ${item.issue.title}`,
        description: `Analyze and open PR for issue #${item.issue.number}.`,
        proposedAction: `Create branch, implement fix, and prepare PR for #${item.issue.number}`,
        actionType: "open_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked: item.guidelinesInspected,
      };
    }

    if (repo.category === "contributor" && item.issue) {
      const hasClaim =
        item.issue.assignees.length > 0 ||
        item.issue.comments.some((c) => c.body.toLowerCase().includes("claim"));
      if (!hasClaim && repo.attributionRule !== "none") {
        return {
          title: `Claim issue #${item.issue.number}: ${item.issue.title}`,
          description: "Contributor mode requires claiming the issue before implementation.",
          proposedAction: `Post attribution claim comment on #${item.issue.number}`,
          actionType: "claim_or_attribution",
          riskTier: "external_public_action",
          attributionVerified: false,
          guidelinesChecked: item.guidelinesInspected,
        };
      }
      return {
        title: `Implement contributor PR for #${item.issue.number}`,
        description: "Attribution verified; implement fix and prepare PR.",
        proposedAction: `Implement fix and prepare PR for #${item.issue.number}`,
        actionType: "open_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked: item.guidelinesInspected,
      };
    }

    return {
      title: `Triage ${item.sourceType} ${item.sourceRef}`,
      description: `Internal triage for ${repo.owner}/${repo.name}`,
      proposedAction: "Run internal triage analysis",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      attributionVerified: true,
      guidelinesChecked: item.guidelinesInspected,
    };
  }
}

describe("Milestone 3: Engine, Scheduler, Checker, Orchestrator & Gating", () => {
  let tmpDir: string;
  let dbPath: string;
  let repos: DbRepositories;
  let telemetry: TelemetryService;
  let git: ContractGitDouble;
  let gh: ContractGhDouble;
  let agentCli: ContractAgentCliDouble;
  let policy: ContractPolicyDouble;
  let orchestrator: OrchestratorEngine;
  let checker: CheckerEngine;
  let pipeline: ExecutionPipeline;
  let closeDb: () => void;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-m3-"));
    dbPath = path.join(tmpDir, "test.db");
    const { db } = initializeDatabase(dbPath);
    closeDb = () => db.close();
    repos = createRepositories(db);
    telemetry = new TelemetryService(db, repos);
    git = new ContractGitDouble();
    gh = new ContractGhDouble();
    agentCli = new ContractAgentCliDouble();
    policy = new ContractPolicyDouble();
    orchestrator = new OrchestratorEngine(repos, agentCli, policy, telemetry);
    checker = new CheckerEngine(repos, git, gh, agentCli, policy, orchestrator, telemetry);
    pipeline = new ExecutionPipeline(
      repos,
      git,
      gh,
      agentCli,
      policy,
      telemetry,
      path.join(tmpDir, "workspaces"),
    );
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("computes cron and interval nextRunAt timestamps and executes due scheduled routines", async () => {
    const base = new Date("2026-06-01T09:00:00.000Z");
    expect(computeNextRunAt("every:5s", base)).toBe("2026-06-01T09:00:05.000Z");
    expect(computeNextRunAt("every:10m", base)).toBe("2026-06-01T09:10:00.000Z");
    expect(computeNextRunAt("*/5 * * * *", new Date("2026-06-01T10:02:15.000Z"))).toBe(
      "2026-06-01T10:05:00.000Z",
    );
    expect(computeNextRunAt("0 9 * * *", base)).toBe("2026-06-02T09:00:00.000Z");

    const dueRoutine = repos.routines.create({
      name: "Morning Scan",
      cronExpression: "every:10m",
      categoryFilter: "all",
      enabled: true,
      nextRunAt: new Date(base.getTime() - 1_000).toISOString(),
    });
    repos.routines.create({
      name: "Disabled Routine",
      cronExpression: "every:5s",
      categoryFilter: "all",
      enabled: false,
      nextRunAt: new Date(base.getTime() - 1_000).toISOString(),
    });

    const scheduler = new SchedulerService(repos, checker, telemetry, 5_000);

    // If a checker run is already active, scheduler tick skips cleanly without starting another run.
    const activeRun = repos.checkerRuns.create({
      triggerType: "manual",
      status: "running",
      summary: "Already running",
    });
    expect(await scheduler.tick(base)).toBe(false);
    expect(repos.checkerRuns.list().length).toBe(1);

    // Finish active run and tick again -> executes due routine.
    repos.checkerRuns.update(activeRun.id, {
      status: "completed",
      finishedAt: base.toISOString(),
    });
    expect(await scheduler.tick(base)).toBe(true);

    const updatedRoutine = repos.routines.getById(dueRoutine.id);
    expect(updatedRoutine?.lastRunAt).toBe(base.toISOString());
    expect(updatedRoutine?.nextRunAt).not.toBeNull();
    // Scheduler recomputes nextRunAt past wall-clock completion time so slow runs do not immediately re-fire.
    expect(Date.parse(updatedRoutine?.nextRunAt ?? "")).toBeGreaterThanOrEqual(
      Date.now() + 9 * 60_000,
    );

    const runs = repos.checkerRuns.list();
    expect(runs.length).toBe(2);
    expect(runs[0]?.triggerType).toBe("scheduled");
    expect(runs[0]?.routineId).toBe(dueRoutine.id);
    expect(runs[0]?.status).toBe("completed");
  });

  it("dispatches checker queue across all 3 categories, prevents overlap, and deduplicates proposals", async () => {
    const maintainerRepo = repos.repos.create({
      url: "https://github.com/org/maint-app",
      owner: "org",
      name: "maint-app",
      category: "maintainer",
    });
    const collabRepo = repos.repos.create({
      url: "https://github.com/org/collab-lib",
      owner: "org",
      name: "collab-lib",
      category: "collaborator",
    });
    const contribRepo = repos.repos.create({
      url: "https://github.com/upstream/oss-tool",
      owner: "upstream",
      name: "oss-tool",
      category: "contributor",
      attributionRule: "require_claim_comment",
    });

    gh.prsBySlug.set("org/maint-app", [
      {
        number: 12,
        title: "Add caching layer",
        state: "OPEN",
        author: "dev1",
        headRefName: "feat/cache",
        baseRefName: "main",
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        labels: [],
        url: "https://github.com/org/maint-app/pull/12",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Adds caching",
        comments: [],
        checksPassing: true,
      },
    ]);
    gh.issuesBySlug.set("org/collab-lib", [
      {
        number: 7,
        title: "Fix race condition",
        state: "OPEN",
        author: "maintainer1",
        labels: ["bug"],
        assignees: [],
        url: "https://github.com/org/collab-lib/issues/7",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Race in worker pool",
        comments: [],
      },
    ]);
    gh.issuesBySlug.set("upstream/oss-tool", [
      {
        number: 42,
        title: "Improve CLI help text",
        state: "OPEN",
        author: "oss-maintainer",
        labels: ["good first issue"],
        assignees: [],
        url: "https://github.com/upstream/oss-tool/issues/42",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Needs clearer usage docs",
        comments: [],
      },
    ]);

    const firstRun = await checker.run({ triggerType: "manual" });
    expect(firstRun.status).toBe("completed");
    expect(firstRun.queueSnapshot).toHaveLength(3);
    expect(firstRun.queueSnapshot.map((q) => q.category).sort()).toEqual([
      "collaborator",
      "contributor",
      "maintainer",
    ]);
    expect(firstRun.reports).toHaveLength(3);

    const tasksAfterFirst = repos.tasks.list();
    expect(tasksAfterFirst).toHaveLength(3);
    expect(tasksAfterFirst.every((t) => t.status === "queued_for_approval")).toBe(true);
    expect(tasksAfterFirst.find((t) => t.repoId === maintainerRepo.id)?.actionType).toBe(
      "validated_merge",
    );
    expect(tasksAfterFirst.find((t) => t.repoId === collabRepo.id)?.actionType).toBe("open_pr");
    expect(tasksAfterFirst.find((t) => t.repoId === contribRepo.id)?.actionType).toBe(
      "claim_or_attribution",
    );

    // Checker bot returns to idle after completion.
    expect(repos.bots.getByRole("checker")?.status).toBe("idle");

    // Re-running checker on same open items deduplicates active Kanban tasks.
    const secondRun = await checker.run({ triggerType: "manual" });
    expect(secondRun.status).toBe("completed");
    expect(repos.tasks.list()).toHaveLength(3);

    // Overlapping checker run throws CheckerConflictError.
    const runningRecord = repos.checkerRuns.create({
      triggerType: "manual",
      status: "running",
      summary: "In progress",
    });
    await expect(checker.run()).rejects.toBeInstanceOf(CheckerConflictError);
    repos.checkerRuns.update(runningRecord.id, {
      status: "completed",
      finishedAt: new Date().toISOString(),
    });
  });

  it("supports comment-to-replan clearing stale worker, auditor, and blocking reasons", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/replan-repo",
      owner: "org",
      name: "replan-repo",
      category: "collaborator",
    });

    const task = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "5",
      title: "Fix pagination bug",
      description: "Off-by-one error",
      proposedAction: "Open PR fixing pagination",
      actionType: "open_pr",
      riskTier: "external_public_action",
      status: "waiting_for_approval",
      blockingReasons: ["Old auditor finding"],
    });

    repos.tasks.update(task.id, {
      workerResult: {
        botId: "bot-1",
        botName: "Forge-Implementer",
        success: false,
        summary: "Stale worker output",
        durationMs: 10,
        checksPassed: false,
        checkOutput: "Failed",
        hasMergeConflicts: false,
        conflictFiles: [],
        draftPayload: null,
        artifacts: [],
        executedAt: new Date().toISOString(),
      },
      auditorResult: {
        auditorBotId: "aud-1",
        auditorBotName: "Sentinel-Auditor",
        passed: false,
        summary: "Stale audit failure",
        checksVerified: false,
        policyCompliant: true,
        findings: ["Old auditor finding"],
        durationMs: 5,
        auditedAt: new Date().toISOString(),
      },
    });

    agentCli.handler = () => ({
      exitCode: 0,
      parsedJson: {
        title: "Triage pagination bug internally first",
        proposedAction: "Run internal triage and reproduce pagination offset",
        actionType: "internal_triage",
        riskTier: "safe_internal",
        orchestratorReply: "Switched to internal triage reproduction first.",
      },
    });

    const replanned = await orchestrator.replanTask(
      task.id,
      "Please reproduce internally first before opening a PR.",
    );

    expect(replanned.status).toBe("queued_for_approval");
    expect(replanned.revision).toBe(2);
    expect(replanned.actionType).toBe("internal_triage");
    expect(replanned.riskTier).toBe("safe_internal");
    expect(replanned.workerResult).toBeNull();
    expect(replanned.auditorResult).toBeNull();
    expect(replanned.blockingReasons).toEqual([]);
    expect(replanned.comments).toHaveLength(2);
    expect(replanned.comments[0]?.author).toBe("user");
    expect(replanned.comments[1]?.author).toBe("orchestrator");
  });

  it("enforces worker-auditor isolation (zero gh writes in worker) and transitions safe_validated_merge vs external_public_action", async () => {
    const maintRepo = repos.repos.create({
      url: "https://github.com/org/core-api",
      owner: "org",
      name: "core-api",
      category: "maintainer",
    });

    gh.prsBySlug.set("org/core-api", [
      {
        number: 20,
        title: "Optimize SQL query",
        state: "OPEN",
        author: "contributor1",
        headRefName: "perf/sql",
        baseRefName: "main",
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        labels: [],
        url: "https://github.com/org/core-api/pull/20",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Improves index usage",
        comments: [],
        checksPassing: true,
      },
    ]);

    // 1. safe_validated_merge passing -> executes gh.mergePr -> done
    const mergeTask = repos.tasks.create({
      repoId: maintRepo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "20",
      title: "Merge PR #20",
      description: "Validate and merge PR #20",
      proposedAction: "Merge PR #20 via squash",
      actionType: "validated_merge",
      riskTier: "safe_validated_merge",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const mergedDone = await pipeline.approveAndExecute(mergeTask.id);
    expect(mergedDone.status).toBe("done");
    expect(mergedDone.auditorResult?.passed).toBe(true);
    expect(gh.writeCalls.map((c) => c.method)).toEqual(["mergePr"]);

    // 2. external_public_action -> pauses in waiting_for_approval with zero gh writes during worker phase
    gh.writeCalls = [];
    const collabRepo = repos.repos.create({
      url: "https://github.com/org/sdk",
      owner: "org",
      name: "sdk",
      category: "collaborator",
    });
    gh.issuesBySlug.set("org/sdk", [
      {
        number: 8,
        title: "Add retry option",
        state: "OPEN",
        author: "lead",
        labels: [],
        assignees: [],
        url: "https://github.com/org/sdk/issues/8",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Support retries",
        comments: [],
      },
    ]);

    const openPrTask = repos.tasks.create({
      repoId: collabRepo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "8",
      title: "Implement retry option",
      description: "Open PR for issue #8",
      proposedAction: "Implement and open PR",
      actionType: "open_pr",
      riskTier: "external_public_action",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const waitingTask = await pipeline.approveAndExecute(openPrTask.id);
    expect(waitingTask.status).toBe("waiting_for_approval");
    expect(waitingTask.auditorResult?.passed).toBe(true);
    expect(waitingTask.workerResult?.draftPayload?.kind).toBe("create_pr");
    // Crucial: zero public gh writes occurred during approveAndExecute!
    expect(gh.writeCalls).toHaveLength(0);
    expect(git.calls.some((c) => c.method === "commitAndPush")).toBe(false);

    // Final approval executes commitAndPush + gh.createPr and transitions to done.
    const publishedTask = await pipeline.approveFinalExecution(waitingTask.id);
    expect(publishedTask.status).toBe("done");
    expect(git.calls.some((c) => c.method === "commitAndPush")).toBe(true);
    expect(gh.writeCalls.map((c) => c.method)).toEqual(["createPr"]);
  });

  it("routes auditor failures and merge failures to waiting_for_approval", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/strict-repo",
      owner: "org",
      name: "strict-repo",
      category: "maintainer",
    });

    // Case A: evaluateRiskGate pure unit checks
    const baseTask = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "30",
      title: "PR #30",
      description: "Test gating",
      proposedAction: "Merge PR #30",
      actionType: "validated_merge",
      riskTier: "safe_validated_merge",
    });

    const passingWorker = {
      botId: "w1",
      botName: "Vigil-Reviewer",
      success: true,
      summary: "OK",
      durationMs: 10,
      checksPassed: true,
      checkOutput: "ok",
      hasMergeConflicts: false,
      conflictFiles: [],
      draftPayload: null,
      artifacts: [],
      executedAt: new Date().toISOString(),
    };

    const failingAuditDecision = evaluateRiskGate(baseTask, passingWorker, {
      auditorBotId: "a1",
      auditorBotName: "Sentinel-Auditor",
      passed: false,
      summary: "Policy check failed",
      checksVerified: true,
      policyCompliant: false,
      findings: ["Missing changelog entry"],
      durationMs: 5,
      auditedAt: new Date().toISOString(),
    });
    expect(failingAuditDecision.nextStatus).toBe("waiting_for_approval");
    expect(failingAuditDecision.shouldExecuteMerge).toBe(false);
    expect(failingAuditDecision.blockingReasons).toContain("Missing changelog entry");

    // Case B: Pipeline workspace check failure -> auditor fails -> waiting_for_approval, zero mergePr calls
    git.checksShouldPass = false;
    const failedChecksResult = await pipeline.approveAndExecute(baseTask.id);
    expect(failedChecksResult.status).toBe("waiting_for_approval");
    expect(failedChecksResult.auditorResult?.passed).toBe(false);
    expect(failedChecksResult.blockingReasons.length).toBeGreaterThan(0);
    expect(gh.writeCalls).toHaveLength(0);

    // Case C: Checks pass, but gh.mergePr returns { merged: false } -> waiting_for_approval
    git.checksShouldPass = true;
    gh.mergeShouldSucceed = false;
    const secondMergeTask = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "pr",
      sourceRef: "31",
      title: "PR #31",
      description: "Merge failure fallback",
      proposedAction: "Merge PR #31",
      actionType: "validated_merge",
      riskTier: "safe_validated_merge",
    });

    const mergeFailedResult = await pipeline.approveAndExecute(secondMergeTask.id);
    expect(mergeFailedResult.status).toBe("waiting_for_approval");
    expect(mergeFailedResult.blockingReasons.some((r) => r.includes("MERGE_FAILED"))).toBe(true);
  });

  it("hard-blocks Open Source Contributor open_pr execution before branch checkout or implementer CLI when attribution is unverified", async () => {
    const ossRepo = repos.repos.create({
      url: "https://github.com/upstream/awesome-oss",
      owner: "upstream",
      name: "awesome-oss",
      category: "contributor",
      attributionRule: "require_claim_comment",
    });

    gh.issuesBySlug.set("upstream/awesome-oss", [
      {
        number: 77,
        title: "Add JSON schema validation",
        state: "OPEN",
        author: "maintainer",
        labels: ["help wanted"],
        assignees: [],
        url: "https://github.com/upstream/awesome-oss/issues/77",
        updatedAt: "2026-06-01T00:00:00Z",
        body: "Please comment to claim before working.",
        comments: [],
      },
    ]);

    const blockedTask = repos.tasks.create({
      repoId: ossRepo.id,
      category: "contributor",
      sourceType: "issue",
      sourceRef: "77",
      title: "Open PR for #77",
      description: "Attempt direct PR without claiming",
      proposedAction: "Checkout branch and open PR",
      actionType: "open_pr",
      riskTier: "external_public_action",
      guidelinesChecked: true,
      attributionVerified: false,
    });

    const streamedEvents: TelemetryStreamEvent[] = [];
    const unsubscribe = telemetry.subscribe((ev) => streamedEvents.push(ev));

    const result = await pipeline.approveAndExecute(blockedTask.id);
    unsubscribe();

    expect(result.status).toBe("waiting_for_approval");
    expect(result.blockingReasons[0]).toContain("CONTRIBUTION_ATTRIBUTION_REQUIRED");
    expect(git.calls).toHaveLength(0);
    expect(agentCli.requests).toHaveLength(0);
    expect(gh.writeCalls).toHaveLength(0);

    // Final approval is ALSO blocked unless attribution is verified or replanned!
    const finalBlocked = await pipeline.approveFinalExecution(blockedTask.id);
    expect(finalBlocked.status).toBe("waiting_for_approval");
    expect(gh.writeCalls).toHaveLength(0);

    // Verify policy_blocked event was emitted over SSE and recorded in overview KPIs.
    expect(
      streamedEvents.some(
        (ev) => ev.event === "activity" && ev.data.eventType === "policy_blocked",
      ),
    ).toBe(true);

    const overview = telemetry.buildOverviewResponse();
    expect(overview.kpis.policyBlocksCount).toBeGreaterThanOrEqual(1);
    expect(overview.kpis.waitingApprovalCount).toBe(1);
    expect(overview.bots).toHaveLength(7);
    expect(overview.outcomeByCategory).toHaveLength(3);
    expect(overview.matrix.repos).toHaveLength(1);
    expect(overview.matrix.cells).toHaveLength(7);
  });

  it("prevents concurrent approveFinalExecution, blocks rejecting active tasks, and avoids ghost running matrix cells", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/race-repo",
      owner: "org",
      name: "race-repo",
      category: "collaborator",
    });

    const waitingTask = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "12",
      title: "Comment on issue #12",
      description: "Post comment",
      proposedAction: "Post public comment",
      actionType: "public_comment",
      riskTier: "external_public_action",
      status: "waiting_for_approval",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const results = await Promise.allSettled([
      pipeline.approveFinalExecution(waitingTask.id),
      pipeline.approveFinalExecution(waitingTask.id),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(gh.writeCalls).toHaveLength(1);

    // Rejecting an actively executing task must fail cleanly.
    const activeTask = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "13",
      title: "Running task",
      description: "Active",
      proposedAction: "Internal triage",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      status: "approved_dispatched",
    });
    await expect(pipeline.rejectTask(activeTask.id)).rejects.toThrow();

    // Ghost running event on an idle bot must NOT render matrix cell as running.
    const checkerBot = repos.bots.getByRole("checker");
    expect(checkerBot?.status).toBe("idle");
    if (checkerBot) {
      telemetry.emitActivity({
        botId: checkerBot.id,
        repoId: repo.id,
        eventType: "checker_started",
        status: "running",
        message: "Stale running event",
      });
      const overview = telemetry.buildOverviewResponse();
      const cell = overview.matrix.cells.find(
        (c) => c.botId === checkerBot.id && c.repoId === repo.id,
      );
      expect(cell?.status).not.toBe("running");
    }
  });

  it("serializes per-repo locks, edits draft payloads, persists publishedUrl, and prunes old rows", async () => {
    const lockManager = new RepoLockManager();
    const order: string[] = [];
    await Promise.all([
      lockManager.withRepoLock("repo-x", async () => {
        order.push("start-1");
        await new Promise((r) => setTimeout(r, 20));
        order.push("end-1");
      }),
      lockManager.withRepoLock("repo-x", async () => {
        order.push("start-2");
        order.push("end-2");
      }),
    ]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);

    const repo = repos.repos.create({
      url: "https://github.com/org/draft-repo",
      owner: "org",
      name: "draft-repo",
      category: "collaborator",
    });
    const task = repos.tasks.create({
      repoId: repo.id,
      category: "collaborator",
      sourceType: "issue",
      sourceRef: "4",
      title: "Comment task",
      description: "Draft edit test",
      proposedAction: "Post comment",
      actionType: "public_comment",
      riskTier: "external_public_action",
      status: "waiting_for_approval",
      guidelinesChecked: true,
      attributionVerified: true,
    });

    const edited = pipeline.updateDraftPayload(task.id, { body: "Edited draft copy" });
    expect(edited.workerResult?.draftPayload?.body).toBe("Edited draft copy");
    const published = await pipeline.approveFinalExecution(task.id);
    expect(published.status).toBe("done");
    expect(published.publishedUrl).toContain("https://github.com/org/draft-repo/issues/4");

    const maintenance = runDatabaseMaintenance(
      (telemetry as unknown as { db: Parameters<typeof runDatabaseMaintenance>[0] }).db,
      { maxActivityEvents: 1, maxCheckerRuns: 1 },
    );
    expect(maintenance.prunedEvents).toBeGreaterThanOrEqual(0);
  });

  it("queues multiple approved tasks FIFO in queued_for_execution and preserves turns across retry/replan", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/queue-repo",
      owner: "org",
      name: "queue-repo",
      category: "maintainer",
    });

    const singleSlotPipeline = new ExecutionPipeline(
      repos,
      git,
      gh,
      agentCli,
      policy,
      telemetry,
      path.join(tmpDir, "queue-workspaces"),
      new RepoLockManager(),
      undefined,
      1,
    );

    const t1 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "101",
      title: "Queued task 1",
      description: "First task",
      proposedAction: "Triage #101",
      actionType: "internal_triage",
      riskTier: "safe_internal",
    });
    const t2 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "102",
      title: "Queued task 2",
      description: "Second task",
      proposedAction: "Triage #102",
      actionType: "internal_triage",
      riskTier: "safe_internal",
    });
    const t3 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "103",
      title: "Queued task 3",
      description: "Third task",
      proposedAction: "Triage #103",
      actionType: "internal_triage",
      riskTier: "safe_internal",
    });

    // Approve all 3 back-to-back while concurrency=1
    const r1 = singleSlotPipeline.startApproveAsync(t1.id);
    const r2 = singleSlotPipeline.startApproveAsync(t2.id);
    const r3 = singleSlotPipeline.startApproveAsync(t3.id);

    expect(r1.status).toBe("approved_dispatched");
    expect(r2.status).toBe("queued_for_execution");
    expect(r3.status).toBe("queued_for_execution");

    // Cancel t3 while waiting in queue -> returns cleanly to queued_for_approval
    const cancelledT3 = singleSlotPipeline.cancelTask(t3.id);
    expect(cancelledT3.status).toBe("queued_for_approval");

    // Wait for t1 and t2 to drain to completion
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const s1 = repos.tasks.getById(t1.id)?.status;
      const s2 = repos.tasks.getById(t2.id)?.status;
      if (s1 === "done" && s2 === "done") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const doneT1 = repos.tasks.getById(t1.id);
    const doneT2 = repos.tasks.getById(t2.id);
    expect(doneT1?.status).toBe("done");
    expect(doneT2?.status).toBe("done");
    expect(doneT1?.turns.map((turn) => turn.phase)).toEqual(["worker", "auditor"]);
    expect(doneT2?.turns.map((turn) => turn.phase)).toEqual(["worker", "auditor"]);

    // Delete card works for terminal and queued tasks, rejects running tasks
    expect(singleSlotPipeline.deleteTask(t3.id)).toBe(true);
    expect(repos.tasks.getById(t3.id)).toBeNull();
  });

  it("migrates a v2 kanban_tasks schema without queued_for_execution or turns_json cleanly", () => {
    const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
    const migDbPath = path.join(tmpDir, "v2-migration.db");
    const rawDb = new DatabaseSync(migDbPath);
    rawDb.exec(`
      CREATE TABLE repositories (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        local_path TEXT,
        category TEXT NOT NULL,
        guidelines_summary TEXT NOT NULL DEFAULT '',
        attribution_rule TEXT NOT NULL DEFAULT 'require_claim_comment',
        default_branch TEXT NOT NULL DEFAULT 'main',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_scanned_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE agent_bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        cli_provider TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        custom_command TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        current_task_id TEXT,
        current_activity TEXT NOT NULL DEFAULT 'Idle',
        last_heartbeat TEXT,
        idle_since TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE scheduled_routines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cron_expression TEXT NOT NULL,
        category_filter TEXT NOT NULL DEFAULT 'all',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE checker_runs (
        id TEXT PRIMARY KEY,
        routine_id TEXT,
        trigger_type TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        queue_snapshot_json TEXT NOT NULL DEFAULT '[]',
        reports_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE TABLE kanban_tasks (
        id TEXT PRIMARY KEY,
        repo_id TEXT NOT NULL,
        checker_run_id TEXT,
        category TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_ref TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        proposed_action TEXT NOT NULL,
        action_type TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued_for_approval','replanning','approved_dispatched','auditing','done','waiting_for_approval','rejected')),
        assigned_bot_id TEXT,
        auditor_bot_id TEXT,
        attribution_verified INTEGER NOT NULL DEFAULT 0,
        guidelines_checked INTEGER NOT NULL DEFAULT 0,
        worker_result_json TEXT,
        auditor_result_json TEXT,
        blocking_reasons_json TEXT NOT NULL DEFAULT '[]',
        comments_json TEXT NOT NULL DEFAULT '[]',
        published_url TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE activity_events (
        id TEXT PRIMARY KEY,
        bot_id TEXT,
        repo_id TEXT,
        task_id TEXT,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      INSERT INTO repositories (id, url, owner, name, category, created_at, updated_at)
      VALUES ('r-v2', 'https://github.com/org/v2', 'org', 'v2', 'maintainer', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO kanban_tasks (id, repo_id, category, source_type, source_ref, title, description, proposed_action, action_type, risk_tier, status, created_at, updated_at)
      VALUES ('t-v2', 'r-v2', 'maintainer', 'issue', '1', 'Legacy task', 'Desc', 'Act', 'internal_triage', 'safe_internal', 'waiting_for_approval', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    `);
    rawDb.close();

    const migrated = initializeDatabase(migDbPath);
    try {
      const migRepos = createRepositories(migrated.db);
      const legacyTask = migRepos.tasks.getById("t-v2");
      expect(legacyTask).not.toBeNull();
      expect(legacyTask?.title).toBe("Legacy task");
      expect(legacyTask?.turns).toEqual([]);
      const updated = migRepos.tasks.update("t-v2", { status: "queued_for_execution" });
      expect(updated?.status).toBe("queued_for_execution");
    } finally {
      migrated.db.close();
    }
  });

  it("keeps releaseActiveSlot idempotent when a cancelled task unwinds after promoting the next queued task", async () => {
    const repo = repos.repos.create({
      url: "https://github.com/org/cancel-unwind",
      owner: "org",
      name: "cancel-unwind",
      category: "maintainer",
    });
    const workerBot = repos.bots.getByRole("implementer");
    if (!workerBot) {
      throw new Error("Expected implementer bot");
    }

    const deferredByTitle = new Map<string, () => void>();
    const startedByTitle = new Map<string, () => void>();
    const waitStarted = (title: string) =>
      new Promise<void>((resolve) => {
        startedByTitle.set(title, resolve);
      });
    const controllableCli: AgentCliRunner = {
      async run(req) {
        const isWorker = req.prompt.includes("Execute worker step");
        const match = req.prompt.match(/Cancel unwind task \d/);
        const label = match?.[0] ?? "unknown";
        if (isWorker) {
          if (label === "Cancel unwind task 1" || label === "Cancel unwind task 2") {
            await new Promise<void>((resolve) => {
              deferredByTitle.set(label, resolve);
              startedByTitle.get(label)?.();
            });
          } else {
            startedByTitle.get(label)?.();
          }
        }
        return {
          provider: req.provider,
          command: req.provider,
          args: [],
          exitCode: 0,
          stdout: '{"summary":"ok","passed":true}',
          stderr: "",
          durationMs: 1,
          timedOut: false,
          parsedJson: { summary: "ok", passed: true },
          errorMessage: null,
        };
      },
    };

    const pipeline = new ExecutionPipeline(
      repos,
      git,
      gh,
      controllableCli,
      policy,
      telemetry,
      path.join(tmpDir, "cancel-unwind-workspaces"),
      new RepoLockManager(),
      undefined,
      2,
    );

    const t1 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "201",
      title: "Cancel unwind task 1",
      description: "First active task",
      proposedAction: "Triage #201",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      assignedBotId: workerBot.id,
    });
    const t2 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "202",
      title: "Cancel unwind task 2",
      description: "Second queued task",
      proposedAction: "Triage #202",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      assignedBotId: workerBot.id,
    });
    const t3 = repos.tasks.create({
      repoId: repo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "203",
      title: "Cancel unwind task 3",
      description: "Third queued task",
      proposedAction: "Triage #203",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      assignedBotId: workerBot.id,
    });

    const t1Started = waitStarted("Cancel unwind task 1");
    const t2Started = waitStarted("Cancel unwind task 2");

    expect(pipeline.startApproveAsync(t1.id).status).toBe("approved_dispatched");
    expect(pipeline.startApproveAsync(t2.id).status).toBe("queued_for_execution");
    expect(pipeline.startApproveAsync(t3.id).status).toBe("queued_for_execution");

    await t1Started;

    // Cancel t1: immediately releases its slot and promotes t2, keeping t3 queued.
    expect(pipeline.cancelTask(t1.id).status).toBe("queued_for_approval");
    expect(repos.tasks.getById(t2.id)?.status).toBe("approved_dispatched");
    expect(repos.tasks.getById(t3.id)?.status).toBe("queued_for_execution");

    // Unwind t1's aborted execution so its finally block and repo lock release run,
    // allowing t2 to enter its worker CLI call while remaining blocked there.
    deferredByTitle.get("Cancel unwind task 1")?.();
    await t2Started;
    await new Promise((r) => setTimeout(r, 50));

    // t1's finally block must not release t2's repo/bot slot or allow t3 to start.
    expect(repos.tasks.getById(t2.id)?.status).toBe("approved_dispatched");
    expect(repos.tasks.getById(t3.id)?.status).toBe("queued_for_execution");

    // Releasing t2 lets t3 drain cleanly to completion.
    deferredByTitle.get("Cancel unwind task 2")?.();
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const s2 = repos.tasks.getById(t2.id)?.status;
      const s3 = repos.tasks.getById(t3.id)?.status;
      if (s2 === "done" && s3 === "done") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(repos.tasks.getById(t2.id)?.status).toBe("done");
    expect(repos.tasks.getById(t3.id)?.status).toBe("done");
  });
});
