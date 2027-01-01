import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanAgentSummary,
  extractStructuredJson,
  NodeAgentCliRunner,
  shouldUseAgentBinOverride,
} from "../../src/server/adapters/agent-cli.js";
import { GhAdapterError, NodeGhAdapter } from "../../src/server/adapters/gh.js";
import { NodeGitAdapter } from "../../src/server/adapters/git.js";
import { NodeSubprocessRunner, runCommand } from "../../src/server/adapters/process.js";
import { DefaultCategoryPolicyEngine } from "../../src/server/policy/category-rules.js";
import type { KanbanTask, Repository } from "../../src/shared/types.js";

const FAKE_GH_PATH = path.resolve(process.cwd(), "tests/fixtures/fake-gh.mjs");
const FAKE_AGENT_PATH = path.resolve(process.cwd(), "tests/fixtures/fake-agent-cli.mjs");

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGitSync(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Runner",
      GIT_AUTHOR_EMAIL: "test@local",
      GIT_COMMITTER_NAME: "Test Runner",
      GIT_COMMITTER_EMAIL: "test@local",
    },
  });
}

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  const now = new Date().toISOString();
  return {
    id: "repo-1",
    url: "https://github.com/acme/widget",
    owner: "acme",
    name: "widget",
    localPath: null,
    category: "contributor",
    guidelinesSummary: "Inspected CONTRIBUTING.md",
    attributionRule: "require_claim_comment",
    defaultBranch: "main",
    enabled: true,
    lastScannedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeTask(overrides: Partial<KanbanTask> = {}): KanbanTask {
  const now = new Date().toISOString();
  return {
    id: "task-1",
    repoId: "repo-1",
    checkerRunId: null,
    category: "contributor",
    sourceType: "issue",
    sourceRef: "#10",
    title: "Implement fix for #10",
    description: "Fix bug in parser",
    proposedAction: "Open PR",
    actionType: "open_pr",
    riskTier: "external_public_action",
    status: "approved_dispatched",
    assignedBotId: "bot-implementer",
    auditorBotId: "bot-auditor",
    attributionVerified: false,
    guidelinesChecked: true,
    workerResult: null,
    auditorResult: null,
    blockingReasons: [],
    comments: [],
    turns: [],
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

afterEach(async () => {
  delete process.env.VESPER_GH_BIN;
  delete process.env.FAKE_GH_STATE_FILE;
  delete process.env.FAKE_GH_FAIL_CMD;
  delete process.env.VESPER_AGENT_BIN;
  delete process.env.FAKE_AGENT_MODE;
  delete process.env.FAKE_AGENT_SLEEP_MS;

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("NodeSubprocessRunner", () => {
  it("handles missing binaries cleanly without throwing", async () => {
    const res = await runCommand("nonexistent-binary-xyz-12345", ["--version"]);
    expect(res.exitCode).not.toBe(0);
    expect(res.timedOut).toBe(false);
    expect(res.stderr.length).toBeGreaterThan(0);
  });

  it("enforces timeout on long-running processes", async () => {
    const runner = new NodeSubprocessRunner();
    const res = await runner.runCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      timeoutMs: 80,
    });
    expect(res.timedOut).toBe(true);
    expect(res.exitCode).not.toBe(0);
  });
});

describe("NodeGitAdapter against real bare git repository", () => {
  it("clones, inspects local files, commits/pushes branches, detects merge conflicts, and runs checks", async () => {
    const root = await makeTempDir("rc-git-");
    const bareRepo = path.join(root, "acme", "widget.git");
    const seedClone = path.join(root, "seed");
    const workClone = path.join(root, "work");

    await fs.mkdir(path.dirname(bareRepo), { recursive: true });
    runGitSync(["init", "--bare", "--initial-branch=main", bareRepo], root);
    runGitSync(["clone", bareRepo, seedClone], root);
    runGitSync(["checkout", "-B", "main"], seedClone);

    await fs.writeFile(
      path.join(seedClone, "CONTRIBUTING.md"),
      "# Contributing\nPlease comment on the issue to claim it before opening a pull request.\nRun `pnpm test` before pushing.\n",
      "utf8",
    );
    await fs.writeFile(path.join(seedClone, "shared.txt"), "line1\nvalue=initial\n", "utf8");
    runGitSync(["add", "-A"], seedClone);
    runGitSync(["commit", "-m", "initial commit"], seedClone);
    runGitSync(["push", "-u", "origin", "main"], seedClone);

    const git = new NodeGitAdapter({ workspacesDir: root });
    const firstClone = await git.ensureClone(bareRepo, workClone, "main");
    expect(firstClone.cloned).toBe(true);
    expect(firstClone.branch).toBe("main");

    const secondClone = await git.ensureClone(bareRepo, workClone, "main");
    expect(secondClone.cloned).toBe(false);

    const files = await git.inspectLocalFiles(workClone, [
      "CONTRIBUTING.md",
      "MISSING.md",
      "../outside.txt",
    ]);
    expect(files["CONTRIBUTING.md"]).toContain("claim it");
    expect(files["MISSING.md"]).toBeNull();
    expect(files["../outside.txt"]).toBeNull();

    // Create a clean feature branch and commit+push via GitAdapter
    const branchRes = await git.checkoutBranch(workClone, "feat/clean-branch", true);
    expect(branchRes.ok).toBe(true);
    await fs.writeFile(path.join(workClone, "clean.txt"), "clean feature\n", "utf8");
    const pushRes = await git.commitAndPush(workClone, "feat/clean-branch", "add clean file");
    expect(pushRes.committed).toBe(true);
    expect(pushRes.pushed).toBe(true);
    expect(pushRes.commitSha).toBeTruthy();

    // Create a conflicting branch on shared.txt and advance main in seedClone
    await git.checkoutBranch(workClone, "main");
    await git.checkoutBranch(workClone, "feat/conflict-branch", true);
    await fs.writeFile(path.join(workClone, "shared.txt"), "line1\nvalue=from-feature\n", "utf8");
    await git.commitAndPush(workClone, "feat/conflict-branch", "feature edits shared.txt");

    await fs.writeFile(path.join(seedClone, "shared.txt"), "line1\nvalue=from-main\n", "utf8");
    runGitSync(["add", "shared.txt"], seedClone);
    runGitSync(["commit", "-m", "main edits shared.txt"], seedClone);
    runGitSync(["push", "origin", "main"], seedClone);

    await git.checkoutBranch(workClone, "main");
    const fetchRes = await git.fetch(workClone);
    expect(fetchRes.ok).toBe(true);
    runGitSync(["reset", "--hard", "origin/main"], workClone);

    const cleanConflict = await git.detectMergeConflicts(workClone, "main", "feat/clean-branch");
    expect(cleanConflict.hasConflicts).toBe(false);
    expect(cleanConflict.conflictFiles).toEqual([]);

    const conflictResult = await git.detectMergeConflicts(
      workClone,
      "main",
      "feat/conflict-branch",
    );
    expect(conflictResult.hasConflicts).toBe(true);
    expect(conflictResult.conflictFiles).toContain("shared.txt");

    const logLines = await git.getLogSummary(workClone, 5);
    expect(logLines.length).toBeGreaterThan(0);

    const passCheck = await git.runWorkspaceChecks(workClone, [
      process.execPath,
      "-e",
      "console.log('checks ok')",
    ]);
    expect(passCheck.passed).toBe(true);
    expect(passCheck.output).toContain("checks ok");

    const failCheck = await git.runWorkspaceChecks(workClone, [
      process.execPath,
      "-e",
      "console.error('checks failed'); process.exit(1)",
    ]);
    expect(failCheck.passed).toBe(false);
    expect(failCheck.exitCode).toBe(1);
    expect(failCheck.output).toContain("checks failed");
  });
});

describe("NodeGhAdapter against stateful fake-gh.mjs", () => {
  it("lists, views, mutates issues and PRs, and throws structured GhAdapterError on failures", async () => {
    const root = await makeTempDir("rc-gh-");
    const stateFile = path.join(root, "gh-state.json");
    const initialState = {
      repos: {
        "acme/widget": {
          issues: [
            {
              number: 10,
              title: "Parser crashes on empty input",
              body: "Repro: pass empty string",
              state: "OPEN",
              author: "alice",
              labels: [],
              assignees: [],
              comments: [],
              url: "https://github.com/acme/widget/issues/10",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          prs: [
            {
              number: 20,
              title: "Fix edge case",
              body: "Fixes #10",
              state: "OPEN",
              author: "bob",
              headRefName: "fix/edge-case",
              baseRefName: "main",
              mergeable: "MERGEABLE",
              reviewDecision: null,
              labels: [],
              comments: [],
              checksPassing: true,
              url: "https://github.com/acme/widget/pull/20",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
        },
      },
    };
    await fs.writeFile(stateFile, JSON.stringify(initialState, null, 2), "utf8");

    process.env.VESPER_GH_BIN = FAKE_GH_PATH;
    process.env.FAKE_GH_STATE_FILE = stateFile;

    const gh = new NodeGhAdapter();

    const issues = await gh.listIssues("acme/widget");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.number).toBe(10);

    await gh.commentIssue("acme/widget", 10, "Claiming this issue for implementation.");
    await gh.labelIssue("acme/widget", 10, ["bug", "triage"]);
    await gh.assignIssue("acme/widget", 10, ["forge-bot"]);

    const viewedIssue = await gh.viewIssue("acme/widget", 10);
    expect(viewedIssue.labels).toEqual(["bug", "triage"]);
    expect(viewedIssue.assignees).toEqual(["forge-bot"]);
    expect(viewedIssue.comments).toHaveLength(1);
    expect(viewedIssue.comments[0]?.body).toContain("Claiming");

    const prs = await gh.listPrs("acme/widget");
    expect(prs).toHaveLength(1);
    expect(prs[0]?.number).toBe(20);

    await gh.commentPr("acme/widget", 20, "Running final verification.");
    await gh.reviewPr("acme/widget", 20, "APPROVE", "Looks good!");
    const prView = await gh.viewPr("acme/widget", 20);
    expect(prView.reviewDecision).toBe("APPROVED");
    expect(prView.checksPassing).toBe(true);

    const mergeRes = await gh.mergePr("acme/widget", 20, "squash");
    expect(mergeRes.merged).toBe(true);

    const createdIssue = await gh.createIssue("acme/widget", "E2E failure", "Steps", ["e2e"]);
    expect(createdIssue.number).toBe(11);

    const createdPr = await gh.createPr(
      "acme/widget",
      "Add test coverage",
      "Closes #11",
      "feat/tests",
      "main",
    );
    expect(createdPr.number).toBe(21);

    await gh.closePr("acme/widget", 21, "Closing test PR");

    // Verify missing issue throws structured GhAdapterError
    await expect(gh.viewIssue("acme/widget", 999)).rejects.toThrow(GhAdapterError);

    // Verify simulated command failure throws structured GhAdapterError
    process.env.FAKE_GH_FAIL_CMD = "issue list";
    await expect(gh.listIssues("acme/widget")).rejects.toThrow(GhAdapterError);
  });
});

describe("NodeAgentCliRunner against fake-agent-cli.mjs", () => {
  it("builds provider args, extracts JSON/fenced/embedded/text outputs, and reports errors/timeouts", async () => {
    const runner = new NodeAgentCliRunner({ defaultTimeoutMs: 5_000 });
    process.env.VESPER_AGENT_BIN = FAKE_AGENT_PATH;
    process.env.FAKE_AGENT_MODE = "json";

    const claudeRes = await runner.run({
      provider: "claude",
      prompt: "Triage issue #10",
      model: "claude-sonnet",
    });
    expect(claudeRes.exitCode).toBe(0);
    expect(claudeRes.args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      "claude-sonnet",
      "--",
      "Triage issue #10",
    ]);
    expect(claudeRes.parsedJson?.provider).toBe("claude");

    const codexRes = await runner.run({
      provider: "codex",
      prompt: "Implement fix",
      model: "gpt-5",
    });
    expect(codexRes.args).toEqual(["exec", "--model", "gpt-5", "--", "Implement fix"]);
    expect(codexRes.parsedJson?.provider).toBe("codex");

    const agyRes = await runner.run({
      provider: "agy",
      prompt: "Audit PR #20",
      model: "gemini-pro",
    });
    expect(agyRes.args).toEqual([
      "--output-format",
      "json",
      "--no-server",
      "--disable-slash-commands",
      "--model",
      "gemini-pro",
      "--print=Audit PR #20",
    ]);
    expect(agyRes.parsedJson?.provider).toBe("agy");

    const opencodeRes = await runner.run({
      provider: "opencode",
      prompt: "Run E2E",
    });
    expect(opencodeRes.args).toEqual(["run", "--auto", "--format", "json", "--", "Run E2E"]);
    expect(opencodeRes.parsedJson?.provider).toBe("opencode");

    // Fenced JSON extraction
    process.env.FAKE_AGENT_MODE = "fenced_json";
    const fencedRes = await runner.run({ provider: "claude", prompt: "Inspect" });
    expect(fencedRes.parsedJson?.summary).toBe("Fenced JSON response");

    // Embedded JSON extraction
    process.env.FAKE_AGENT_MODE = "embedded_json";
    const embeddedRes = await runner.run({ provider: "codex", prompt: "Inspect" });
    expect(embeddedRes.parsedJson?.summary).toBe("Embedded JSON response");

    // Text fallback extraction
    process.env.FAKE_AGENT_MODE = "text";
    const textRes = await runner.run({ provider: "agy", prompt: "Summarize" });
    expect(textRes.parsedJson?.summary).toContain("Plain text analysis");

    // Non-zero exit error reporting
    process.env.FAKE_AGENT_MODE = "error";
    const errRes = await runner.run({ provider: "claude", prompt: "Fail" });
    expect(errRes.exitCode).toBe(2);
    expect(errRes.errorMessage).toContain("Simulated agent CLI failure");

    // Timeout reporting
    process.env.FAKE_AGENT_MODE = "slow";
    process.env.FAKE_AGENT_SLEEP_MS = "1500";
    const timeoutRes = await runner.run({
      provider: "claude",
      prompt: "Hang",
      timeoutMs: 80,
    });
    expect(timeoutRes.timedOut).toBe(true);
    expect(timeoutRes.errorMessage).toContain("timed out");

    // Custom provider without override env
    delete process.env.VESPER_AGENT_BIN;
    process.env.FAKE_AGENT_MODE = "json";
    const customRes = await runner.run({
      provider: "custom",
      prompt: "Custom task",
      customCommand: FAKE_AGENT_PATH,
    });
    expect(customRes.exitCode).toBe(0);
    expect(customRes.command).toBe(FAKE_AGENT_PATH);
    expect(customRes.args).toEqual(["Custom task"]);

    const invalidCustomRes = await runner.run({
      provider: "custom",
      prompt: "Bad",
      customCommand: "bad-cmd; rm -rf /",
    });
    expect(invalidCustomRes.exitCode).toBe(1);
    expect(invalidCustomRes.errorMessage).toContain("shell metacharacters");
  });
});

describe("DefaultCategoryPolicyEngine", () => {
  it("inspects guidelines locally and falls back cleanly for uncloned slugs", async () => {
    const dir = await makeTempDir("rc-guidelines-");
    await fs.writeFile(
      path.join(dir, "CONTRIBUTING.md"),
      "# Guide\nDo not open a PR until approved by a maintainer (maintainer approval required).\nRun `pnpm test` and `tsc --noEmit`.\n",
      "utf8",
    );

    const engine = new DefaultCategoryPolicyEngine();
    const localResult = await engine.inspectGuidelines(dir);
    expect(localResult.guidelinesFound).toBe(true);
    expect(localResult.detectedAttributionRule).toBe("require_maintainer_approval");
    expect(localResult.requiredChecks).toContain("pnpm test");
    expect(localResult.requiredChecks).toContain("tsc --noEmit");
    expect(localResult.inspectedFiles).toEqual(["CONTRIBUTING.md"]);

    const slugResult = await engine.inspectGuidelines("acme/remote-only");
    expect(slugResult.guidelinesFound).toBe(false);
    expect(slugResult.guidelinesSummary).toContain("acme/remote-only");
  });

  it("evaluates category proposals across maintainer, collaborator, and contributor", () => {
    const engine = new DefaultCategoryPolicyEngine();

    // Maintainer proposals
    const maintainerRepo = makeRepo({ category: "maintainer" });
    const passingPrProposal = engine.evaluateCategoryProposal(maintainerRepo, {
      sourceType: "pr",
      sourceRef: "#20",
      guidelinesInspected: true,
      pr: {
        number: 20,
        title: "Clean fix",
        state: "OPEN",
        author: "bob",
        headRefName: "fix/a",
        baseRefName: "main",
        mergeable: "MERGEABLE",
        reviewDecision: null,
        labels: [],
        url: "",
        updatedAt: "",
        body: "",
        comments: [],
        checksPassing: true,
      },
    });
    expect(passingPrProposal.actionType).toBe("validated_merge");
    expect(passingPrProposal.riskTier).toBe("safe_validated_merge");

    const failingPrProposal = engine.evaluateCategoryProposal(maintainerRepo, {
      sourceType: "pr",
      sourceRef: "#21",
      guidelinesInspected: true,
      pr: {
        number: 21,
        title: "Broken PR",
        state: "OPEN",
        author: "bob",
        headRefName: "fix/b",
        baseRefName: "main",
        mergeable: "MERGEABLE",
        reviewDecision: "CHANGES_REQUESTED",
        labels: [],
        url: "",
        updatedAt: "",
        body: "",
        comments: [],
        checksPassing: false,
      },
    });
    expect(failingPrProposal.actionType).toBe("reject_pr");
    expect(failingPrProposal.riskTier).toBe("external_public_action");

    const untriagedIssueProposal = engine.evaluateCategoryProposal(maintainerRepo, {
      sourceType: "issue",
      sourceRef: "#5",
      guidelinesInspected: true,
      issue: {
        number: 5,
        title: "Bug report",
        state: "OPEN",
        author: "alice",
        labels: [],
        assignees: [],
        url: "",
        updatedAt: "",
        body: "",
        comments: [],
      },
    });
    expect(untriagedIssueProposal.actionType).toBe("internal_triage");
    expect(untriagedIssueProposal.riskTier).toBe("safe_internal");

    // Collaborator proposals
    const collabRepo = makeRepo({ category: "collaborator" });
    const e2eFindingProposal = engine.evaluateCategoryProposal(collabRepo, {
      sourceType: "e2e_finding",
      sourceRef: "e2e-login-500",
      guidelinesInspected: true,
      e2eFailureSummary: "POST /login returned 500 on valid credentials",
    });
    expect(e2eFindingProposal.actionType).toBe("file_issue");
    expect(e2eFindingProposal.riskTier).toBe("external_public_action");

    // Contributor proposals
    const contribRepo = makeRepo({
      category: "contributor",
      attributionRule: "require_claim_comment",
    });
    const unverifiedIssueProposal = engine.evaluateCategoryProposal(contribRepo, {
      sourceType: "issue",
      sourceRef: "#10",
      guidelinesInspected: true,
      issue: {
        number: 10,
        title: "Need fix",
        state: "OPEN",
        author: "alice",
        labels: [],
        assignees: [],
        url: "",
        updatedAt: "",
        body: "",
        comments: [],
      },
    });
    expect(unverifiedIssueProposal.actionType).toBe("claim_or_attribution");
    expect(unverifiedIssueProposal.riskTier).toBe("external_public_action");
    expect(unverifiedIssueProposal.attributionVerified).toBe(false);

    const verifiedIssueProposal = engine.evaluateCategoryProposal(contribRepo, {
      sourceType: "issue",
      sourceRef: "#10",
      guidelinesInspected: true,
      issue: {
        number: 10,
        title: "Need fix",
        state: "OPEN",
        author: "alice",
        labels: [],
        assignees: [],
        url: "",
        updatedAt: "",
        body: "",
        comments: [
          {
            id: "c1",
            author: "bot",
            body: "Claiming this issue to work on a fix.",
            createdAt: "2026-01-01T00:00:00Z",
          },
        ],
      },
    });
    expect(verifiedIssueProposal.actionType).toBe("open_pr");
    expect(verifiedIssueProposal.attributionVerified).toBe(true);
  });

  it("enforces hard pre-implementation attribution guard for contributor open_pr tasks", async () => {
    const root = await makeTempDir("rc-guard-");
    const stateFile = path.join(root, "gh-state.json");
    await fs.writeFile(
      stateFile,
      JSON.stringify({
        repos: {
          "acme/widget": {
            issues: [
              {
                number: 10,
                title: "Contributor issue",
                body: "Please fix",
                state: "OPEN",
                author: "alice",
                labels: [],
                assignees: [],
                comments: [],
                url: "https://github.com/acme/widget/issues/10",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            prs: [],
          },
        },
      }),
      "utf8",
    );

    process.env.VESPER_GH_BIN = FAKE_GH_PATH;
    process.env.FAKE_GH_STATE_FILE = stateFile;

    const gh = new NodeGhAdapter();
    const engine = new DefaultCategoryPolicyEngine();
    const repo = makeRepo({
      category: "contributor",
      attributionRule: "require_claim_comment",
    });

    // 1. Blocked if guidelines were not checked
    const noGuidelines = await engine.assertContributorPreImplementationGuard(
      repo,
      makeTask({ guidelinesChecked: false, attributionVerified: true }),
      gh,
    );
    expect(noGuidelines.allowed).toBe(false);
    expect(noGuidelines.blockingReason).toContain("CONTRIBUTION_GUIDELINES_REQUIRED");

    // 2. Blocked if attribution is not verified locally OR on live issue
    const unverified = await engine.assertContributorPreImplementationGuard(
      repo,
      makeTask({ guidelinesChecked: true, attributionVerified: false }),
      gh,
    );
    expect(unverified.allowed).toBe(false);
    expect(unverified.blockingReason).toContain("CONTRIBUTION_ATTRIBUTION_REQUIRED");

    // 3. After posting a claim comment on live issue, live refresh satisfies guard
    await gh.commentIssue("acme/widget", 10, "Claiming this issue before opening a PR.");
    const verifiedViaLive = await engine.assertContributorPreImplementationGuard(
      repo,
      makeTask({ guidelinesChecked: true, attributionVerified: false }),
      gh,
    );
    expect(verifiedViaLive.allowed).toBe(true);
    expect(verifiedViaLive.attributionVerified).toBe(true);
    expect(verifiedViaLive.blockingReason).toBeNull();

    // 4. require_maintainer_approval still blocks until maintainer approves/assigns
    const strictRepo = makeRepo({
      category: "contributor",
      attributionRule: "require_maintainer_approval",
    });
    const blockedStrict = await engine.assertContributorPreImplementationGuard(
      strictRepo,
      makeTask({ guidelinesChecked: true, attributionVerified: false }),
      gh,
    );
    expect(blockedStrict.allowed).toBe(false);

    await gh.assignIssue("acme/widget", 10, ["forge-bot"]);
    const allowedStrict = await engine.assertContributorPreImplementationGuard(
      strictRepo,
      makeTask({ guidelinesChecked: true, attributionVerified: false }),
      gh,
    );
    expect(allowedStrict.allowed).toBe(true);

    // 5. attributionRule === 'none' allows with guidelinesChecked === true
    const openRepo = makeRepo({ category: "contributor", attributionRule: "none" });
    const allowedOpen = await engine.assertContributorPreImplementationGuard(
      openRepo,
      makeTask({ guidelinesChecked: true, attributionVerified: false }),
      gh,
    );
    expect(allowedOpen.allowed).toBe(true);
  });

  it("blocks symlink escapes in inspectLocalFiles and inspectGuidelines", async () => {
    const root = await makeTempDir("rc-symlink-");
    const secretFile = path.join(root, "secret.txt");
    const repoDir = path.join(root, "repo");
    await fs.mkdir(repoDir, { recursive: true });
    await fs.writeFile(secretFile, "TOP_SECRET_VALUE", "utf8");
    await fs.symlink(secretFile, path.join(repoDir, "CONTRIBUTING.md"));

    const git = new NodeGitAdapter({ workspacesDir: root });
    const inspected = await git.inspectLocalFiles(repoDir, ["CONTRIBUTING.md"]);
    expect(inspected["CONTRIBUTING.md"]).toBeNull();

    const engine = new DefaultCategoryPolicyEngine();
    const guidelines = await engine.inspectGuidelines(repoDir);
    expect(guidelines.guidelinesFound).toBe(false);
    expect(guidelines.inspectedFiles).toEqual([]);
  });

  it("rejects leading-dash repo URLs and branch names in NodeGitAdapter", async () => {
    const root = await makeTempDir("rc-git-sec-");
    const git = new NodeGitAdapter({ workspacesDir: root });
    await expect(git.ensureClone("--upload-pack=evil", path.join(root, "dest"))).rejects.toThrow();
    const badCheckout = await git.checkoutBranch(root, "-b-evil", false);
    expect(badCheckout.ok).toBe(false);
  });

  it("inherits configured repo/user git identity and honors VESPER_GIT_AUTHOR_* overrides", async () => {
    const root = await makeTempDir("rc-git-id-");
    const bareRepo = path.join(root, "acme", "idtest.git");
    const workClone = path.join(root, "work");
    await fs.mkdir(path.dirname(bareRepo), { recursive: true });
    runGitSync(["init", "--bare", "--initial-branch=main", bareRepo], root);
    runGitSync(["clone", bareRepo, workClone], root);
    runGitSync(["checkout", "-B", "main"], workClone);
    runGitSync(["config", "user.name", "Local Owner"], workClone);
    runGitSync(["config", "user.email", "owner@example.com"], workClone);

    const git = new NodeGitAdapter({ workspacesDir: root });
    await fs.writeFile(path.join(workClone, "a.txt"), "one\n", "utf8");
    const res1 = await git.commitAndPush(workClone, "main", "commit with local identity");
    expect(res1.committed).toBe(true);
    const author1 = runGitSync(["log", "-1", "--format=%an <%ae>"], workClone).trim();
    expect(author1).toBe("Local Owner <owner@example.com>");

    process.env.VESPER_GIT_AUTHOR_NAME = "Custom Bot";
    process.env.VESPER_GIT_AUTHOR_EMAIL = "bot@example.com";
    try {
      await fs.writeFile(path.join(workClone, "b.txt"), "two\n", "utf8");
      const res2 = await git.commitAndPush(workClone, "main", "commit with env override");
      expect(res2.committed).toBe(true);
      const author2 = runGitSync(["log", "-1", "--format=%an <%ae>"], workClone).trim();
      expect(author2).toBe("Custom Bot <bot@example.com>");
    } finally {
      delete process.env.VESPER_GIT_AUTHOR_NAME;
      delete process.env.VESPER_GIT_AUTHOR_EMAIL;
    }
  });

  it("unwraps real CLI JSON envelopes containing fenced JSON or plain text", () => {
    const wrappedJson = JSON.stringify({
      type: "result",
      result: 'Done.\n```json\n{"passed":true,"summary":"Unwrapped audit ok"}\n```',
    });
    expect(extractStructuredJson(wrappedJson)).toEqual({
      passed: true,
      summary: "Unwrapped audit ok",
    });

    const wrappedText = JSON.stringify({
      type: "result",
      result: "Plain inner agent summary",
    });
    expect(extractStructuredJson(wrappedText)).toEqual({
      summary: "Plain inner agent summary",
    });

    const agyEnvelope = JSON.stringify({
      conversation_id: "66f43ec5-2a39-44ba-87e9-4f7c5ab633d8",
      status: "SUCCESS",
      response: "### Attribution Assessment\nEverything checked cleanly.",
    });
    expect(cleanAgentSummary(agyEnvelope)).toBe(
      "### Attribution Assessment\nEverything checked cleanly.",
    );
    expect(shouldUseAgentBinOverride("agy", "claude")).toBe(false);
    expect(shouldUseAgentBinOverride("agy", "agy")).toBe(true);
    expect(shouldUseAgentBinOverride(FAKE_AGENT_PATH, "claude")).toBe(true);
  });
});
