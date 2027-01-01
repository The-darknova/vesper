import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import type { HealthResponse, OverviewResponse } from "../../src/shared/api.js";
import type {
  ActivityEvent,
  AgentBot,
  CheckerRun,
  KanbanTask,
  Repository,
  ScheduledRoutine,
} from "../../src/shared/types.js";

const FAKE_GH_PATH = path.resolve(process.cwd(), "tests/fixtures/fake-gh.mjs");
const FAKE_AGENT_PATH = path.resolve(process.cwd(), "tests/fixtures/fake-agent-cli.mjs");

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

function createBareGitRepo(
  rootDir: string,
  owner: string,
  name: string,
  files: Record<string, string>,
): string {
  const bareDir = path.join(rootDir, "remotes", owner, `${name}.git`);
  const seedDir = path.join(rootDir, "seeds", `${owner}-${name}`);
  fs.mkdirSync(path.dirname(bareDir), { recursive: true });
  fs.mkdirSync(path.dirname(seedDir), { recursive: true });

  runGitSync(["init", "--bare", "--initial-branch=main", bareDir], rootDir);
  runGitSync(["clone", bareDir, seedDir], rootDir);
  runGitSync(["checkout", "-B", "main"], seedDir);

  for (const [relPath, content] of Object.entries(files)) {
    const target = path.join(seedDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }

  runGitSync(["add", "-A"], seedDir);
  runGitSync(["commit", "-m", "chore: initial commit"], seedDir);
  runGitSync(["push", "-u", "origin", "main"], seedDir);

  return bareDir;
}

interface ParsedSseEvent {
  event: string;
  data: string;
}

async function createLiveServer(options: Parameters<typeof createApp>[0] = {}) {
  const instance = createApp(options);
  const server = serve({
    fetch: instance.app.fetch,
    port: 0,
    hostname: "127.0.0.1",
  });

  await new Promise<void>((resolve) => {
    if (server.listening) {
      resolve();
      return;
    }
    server.once("listening", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const close = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    instance.close();
  };

  return { instance, baseUrl, close };
}

describe("Milestone 4: HTTP + SSE Server Integration Workflow", () => {
  const cleanupTasks: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    delete process.env.VESPER_GH_BIN;
    delete process.env.FAKE_GH_STATE_FILE;
    delete process.env.VESPER_AGENT_BIN;
    delete process.env.FAKE_AGENT_MODE;

    while (cleanupTasks.length > 0) {
      const fn = cleanupTasks.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it("exercises health, overview, live SSE stream, SPA fallback, Fleet CRUD, Orchestration, Checker, and Kanban HITL workflows", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-m4-int-"));
    const dbPath = path.join(tmpDir, "vesper.db");
    const workspacesDir = path.join(tmpDir, "workspaces");
    const ghStateFile = path.join(tmpDir, "gh-state.json");
    const clientDistDir = path.join(tmpDir, "dist-client");

    fs.mkdirSync(path.join(clientDistDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(clientDistDir, "index.html"),
      "<!doctype html><html><body><div id='root'>SPA</div></body></html>",
      "utf8",
    );
    fs.writeFileSync(path.join(clientDistDir, "assets", "app.js"), "console.log('ok');", "utf8");

    // Create 3 real bare git repos for maintainer, collaborator, and contributor categories
    const maintBare = createBareGitRepo(tmpDir, "acme", "core-api", {
      "README.md": "# core-api\n",
      "package.json": JSON.stringify({
        name: "core-api",
        scripts: { test: "node -e \"console.log('core-api tests passed')\"" },
      }),
    });
    const collabBare = createBareGitRepo(tmpDir, "acme", "sdk-client", {
      "README.md": "# sdk-client\n",
      "CONTRIBUTING.md": "# Contributing\nSubmit a PR directly; PRs welcome without claiming.\n",
      "package.json": JSON.stringify({
        name: "sdk-client",
        scripts: { test: "node -e \"console.log('sdk-client tests passed')\"" },
      }),
    });
    const contribBare = createBareGitRepo(tmpDir, "upstream", "oss-cli", {
      "README.md": "# oss-cli\n",
      "CONTRIBUTING.md":
        "# Contributing\nPlease comment on the issue to claim it before opening a pull request.\nRun `pnpm test` before pushing.\n",
      "package.json": JSON.stringify({
        name: "oss-cli",
        scripts: { test: "node -e \"console.log('oss-cli tests passed')\"" },
      }),
    });

    // Seed fake-gh state for all 3 repos
    const nowIso = "2026-06-01T10:00:00.000Z";
    fs.writeFileSync(
      ghStateFile,
      JSON.stringify(
        {
          repos: {
            "acme/core-api": {
              issues: [],
              prs: [
                {
                  number: 12,
                  title: "Add connection pooling",
                  body: "Improves DB throughput",
                  state: "OPEN",
                  author: "dev1",
                  headRefName: "main",
                  baseRefName: "main",
                  mergeable: "MERGEABLE",
                  reviewDecision: "APPROVED",
                  labels: [],
                  comments: [],
                  checksPassing: true,
                  url: "https://github.com/acme/core-api/pull/12",
                  updatedAt: nowIso,
                },
              ],
            },
            "acme/sdk-client": {
              issues: [
                {
                  number: 7,
                  title: "Add retry backoff",
                  body: "Support exponential backoff",
                  state: "OPEN",
                  author: "lead",
                  labels: ["enhancement"],
                  assignees: [],
                  comments: [],
                  url: "https://github.com/acme/sdk-client/issues/7",
                  updatedAt: nowIso,
                },
              ],
              prs: [],
            },
            "upstream/oss-cli": {
              issues: [
                {
                  number: 42,
                  title: "Fix CLI flag parser",
                  body: "Handle --verbose flag properly",
                  state: "OPEN",
                  author: "oss-maintainer",
                  labels: ["bug"],
                  assignees: [],
                  comments: [],
                  url: "https://github.com/upstream/oss-cli/issues/42",
                  updatedAt: nowIso,
                },
              ],
              prs: [],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    process.env.VESPER_GH_BIN = FAKE_GH_PATH;
    process.env.FAKE_GH_STATE_FILE = ghStateFile;
    process.env.VESPER_AGENT_BIN = FAKE_AGENT_PATH;
    process.env.FAKE_AGENT_MODE = "json";

    const live = await createLiveServer({
      dbPath,
      workspacesDir,
      clientDistDir,
      startScheduler: false,
    });

    cleanupTasks.push(async () => {
      await live.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // 1. Health & Overview
    const healthRes = await fetch(`${live.baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toBe("DENY");
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    const health = (await healthRes.json()) as HealthResponse;
    expect(health.ok).toBe(true);
    expect(health.dbReady).toBe(true);
    expect(health.schedulerRunning).toBe(false);
    expect(health.reposDir).toBe(path.resolve(workspacesDir));

    const diagRes = await fetch(`${live.baseUrl}/api/diagnostics`);
    expect(diagRes.status).toBe(200);
    const diagBody = (await diagRes.json()) as { git: { available: boolean } };
    expect(diagBody.git.available).toBe(true);

    const foreignOriginRes = await fetch(`${live.baseUrl}/api/checker/run`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(foreignOriginRes.status).toBe(403);

    const overviewRes = await fetch(`${live.baseUrl}/api/overview`);
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as OverviewResponse;
    expect(overview.bots).toHaveLength(7);
    expect(overview.kpis.idleBotsCount).toBe(7);

    // Verify SPA static & deep-link fallback vs /api 404
    const spaDeepLink = await fetch(`${live.baseUrl}/kanban`);
    expect(spaDeepLink.status).toBe(200);
    expect(await spaDeepLink.text()).toContain("<div id='root'>SPA</div>");

    const spaAsset = await fetch(`${live.baseUrl}/assets/app.js`);
    expect(spaAsset.status).toBe(200);
    expect(await spaAsset.text()).toContain("console.log('ok')");

    const missingApi = await fetch(`${live.baseUrl}/api/does-not-exist`);
    expect(missingApi.status).toBe(404);

    // 2. Live SSE /api/events/stream receiving initial + live events
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${live.baseUrl}/api/events/stream`, {
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = sseRes.body;
    if (!sseBody) {
      throw new Error("Expected SSE response body");
    }

    const reader = sseBody.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const parsedEvents: ParsedSseEvent[] = [];

    const readEventsUntil = async (
      predicate: (events: ParsedSseEvent[]) => boolean,
      timeoutMs = 3_000,
    ): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(parsedEvents)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(
            `Timed out waiting for SSE events. Received: ${JSON.stringify(parsedEvents)}`,
          );
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("SSE read timeout")), remaining),
          ),
        ]);
        if (chunk.done) break;
        sseBuffer += decoder.decode(chunk.value, { stream: true });
        const frames = sseBuffer.split("\n\n");
        sseBuffer = frames.pop() ?? "";
        for (const frame of frames) {
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length > 0) {
            parsedEvents.push({ event: eventName, data: dataLines.join("\n") });
          }
        }
      }
    };

    await readEventsUntil(
      (evs) => evs.some((e) => e.event === "ping") && evs.some((e) => e.event === "state_changed"),
    );

    // 3. Fleet CRUD across maintainer, collaborator, contributor + 400 + 409 guards
    const badRepoRes = await fetch(`${live.baseUrl}/api/repos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "not a valid url", category: "maintainer" }),
    });
    expect(badRepoRes.status).toBe(400);

    const createMaintRes = await fetch(`${live.baseUrl}/api/repos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: maintBare, category: "maintainer" }),
    });
    expect(createMaintRes.status).toBe(201);
    const maintRepo = (await createMaintRes.json()) as Repository;
    expect(maintRepo.owner).toBe("acme");
    expect(maintRepo.name).toBe("core-api");
    expect(maintRepo.localPath).toBe(path.resolve(workspacesDir, "acme", "core-api"));

    // Verify SSE delivered live activity + state_changed events for repo registration
    await readEventsUntil((evs) =>
      evs.some((e) => {
        if (e.event !== "activity") return false;
        const parsed = JSON.parse(e.data) as ActivityEvent;
        return parsed.eventType === "repo_registered" && parsed.repoId === maintRepo.id;
      }),
    );

    sseAbort.abort();
    await reader.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(live.instance.telemetry.getSubscriberCount()).toBe(0);

    const createCollabRes = await fetch(`${live.baseUrl}/api/repos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: collabBare, category: "collaborator" }),
    });
    expect(createCollabRes.status).toBe(201);
    const collabRepo = (await createCollabRes.json()) as Repository;
    expect(collabRepo.attributionRule).toBe("none");

    const createContribRes = await fetch(`${live.baseUrl}/api/repos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: contribBare, category: "contributor" }),
    });
    expect(createContribRes.status).toBe(201);
    const contribRepo = (await createContribRes.json()) as Repository;
    expect(contribRepo.attributionRule).toBe("require_claim_comment");
    expect(contribRepo.guidelinesSummary).toContain("CONTRIBUTING.md");

    // Inspect guidelines endpoint + bulk inspect + 404 check
    const beforeInspectTs = contribRepo.lastScannedAt;
    const inspectRes = await fetch(
      `${live.baseUrl}/api/repos/${contribRepo.id}/inspect-guidelines`,
      { method: "POST" },
    );
    expect(inspectRes.status).toBe(200);
    const inspectedRepo = (await inspectRes.json()) as Repository;
    expect(inspectedRepo.lastScannedAt).toBeTruthy();
    expect(inspectedRepo.lastScannedAt).not.toBe(beforeInspectTs);

    // Re-inspecting a repo whose docs do not state an attribution rule preserves existing rule
    const maintBefore = await (
      await fetch(`${live.baseUrl}/api/repos/${maintRepo.id}/inspect-guidelines`, {
        method: "POST",
      })
    ).json();
    expect((maintBefore as Repository).attributionRule).toBe("none");

    const bulkInspectRes = await fetch(`${live.baseUrl}/api/repos/inspect-guidelines-all`, {
      method: "POST",
    });
    expect(bulkInspectRes.status).toBe(200);
    const bulkInspect = (await bulkInspectRes.json()) as {
      total: number;
      inspected: number;
      failed: number;
      results: Array<{ ok: boolean }>;
    };
    expect(bulkInspect.total).toBe(3);
    expect(bulkInspect.failed).toBe(0);
    expect(bulkInspect.inspected).toBe(3);

    // Category policies CRUD (GET / PATCH / POST reset)
    const policiesRes = await fetch(`${live.baseUrl}/api/category-policies`);
    expect(policiesRes.status).toBe(200);
    const policies = (await policiesRes.json()) as Array<{
      category: string;
      instructions: string[];
    }>;
    expect(policies.map((p) => p.category)).toEqual(["maintainer", "collaborator", "contributor"]);

    const patchPolicyRes = await fetch(`${live.baseUrl}/api/category-policies/maintainer`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instructions: ["Act as owner.", "Review PRs strictly."] }),
    });
    expect(patchPolicyRes.status).toBe(200);
    const patchedPolicy = (await patchPolicyRes.json()) as { instructions: string[] };
    expect(patchedPolicy.instructions).toEqual(["Act as owner.", "Review PRs strictly."]);

    const resetPolicyRes = await fetch(`${live.baseUrl}/api/category-policies/maintainer/reset`, {
      method: "POST",
    });
    expect(resetPolicyRes.status).toBe(200);
    const resetPolicy = (await resetPolicyRes.json()) as { instructions: string[] };
    expect(resetPolicy.instructions.length).toBeGreaterThanOrEqual(3);

    const missingInspectRes = await fetch(
      `${live.baseUrl}/api/repos/missing-id/inspect-guidelines`,
      { method: "POST" },
    );
    expect(missingInspectRes.status).toBe(404);

    // Patch & Delete temporary repo + verify 409 delete guard when active task exists
    const tempRepoRes = await fetch(`${live.baseUrl}/api/repos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://github.com/acme/temp-deletable",
        category: "maintainer",
      }),
    });
    expect(tempRepoRes.status).toBe(201);
    const tempRepo = (await tempRepoRes.json()) as Repository;

    const patchTempRes = await fetch(`${live.baseUrl}/api/repos/${tempRepo.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchTempRes.status).toBe(200);
    expect(((await patchTempRes.json()) as Repository).enabled).toBe(false);

    const activeTask = live.instance.repos.tasks.create({
      repoId: tempRepo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "99",
      title: "Active task blocking delete",
      description: "In progress",
      proposedAction: "Triage",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      status: "approved_dispatched",
    });

    const blockedDeleteRes = await fetch(`${live.baseUrl}/api/repos/${tempRepo.id}`, {
      method: "DELETE",
    });
    expect(blockedDeleteRes.status).toBe(409);

    live.instance.repos.tasks.update(activeTask.id, { status: "done" });
    const okDeleteRes = await fetch(`${live.baseUrl}/api/repos/${tempRepo.id}`, {
      method: "DELETE",
    });
    expect(okDeleteRes.status).toBe(200);
    expect(await okDeleteRes.json()).toEqual({ deleted: true });

    const missingDeleteRes = await fetch(`${live.baseUrl}/api/repos/${tempRepo.id}`, {
      method: "DELETE",
    });
    expect(missingDeleteRes.status).toBe(404);

    // 4. Orchestration: bots + routines + checker/run
    const botsRes = await fetch(`${live.baseUrl}/api/bots`);
    expect(botsRes.status).toBe(200);
    const bots = (await botsRes.json()) as AgentBot[];
    expect(bots).toHaveLength(7);
    const implementerBot = bots.find((b) => b.role === "implementer");
    if (!implementerBot) {
      throw new Error("Expected implementer bot");
    }

    const badBotPatch = await fetch(`${live.baseUrl}/api/bots/${implementerBot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cliProvider: "custom", customCommand: "bad cmd; rm -rf /" }),
    });
    expect(badBotPatch.status).toBe(400);

    const goodBotPatch = await fetch(`${live.baseUrl}/api/bots/${implementerBot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cliProvider: "codex", model: "gpt-5" }),
    });
    expect(goodBotPatch.status).toBe(200);
    expect(((await goodBotPatch.json()) as AgentBot).model).toBe("gpt-5");

    // Batch save bots + customPrompt persistence
    const reviewerBot = bots.find((b) => b.role === "reviewer");
    if (!reviewerBot) {
      throw new Error("Expected reviewer bot");
    }
    const batchBotRes = await fetch(`${live.baseUrl}/api/bots/batch`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bots: [
          {
            id: implementerBot.id,
            cliProvider: "codex",
            model: "gpt-5",
            customPrompt: "Always include regression tests.",
          },
          {
            id: reviewerBot.id,
            cliProvider: "claude",
            model: "claude-sonnet",
            customPrompt: "Verify edge cases and security invariants.",
          },
        ],
      }),
    });
    expect(batchBotRes.status).toBe(200);
    const batchUpdated = (await batchBotRes.json()) as AgentBot[];
    expect(batchUpdated).toHaveLength(2);
    expect(batchUpdated.find((b) => b.id === implementerBot.id)?.customPrompt).toBe(
      "Always include regression tests.",
    );
    expect(batchUpdated.find((b) => b.id === reviewerBot.id)?.customPrompt).toBe(
      "Verify edge cases and security invariants.",
    );

    const badBatchRes = await fetch(`${live.baseUrl}/api/bots/batch`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bots: [
          { id: implementerBot.id, cliProvider: "custom", customCommand: "bad cmd; rm -rf /" },
        ],
      }),
    });
    expect(badBatchRes.status).toBe(400);

    const badRoutineRes = await fetch(`${live.baseUrl}/api/routines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Invalid Cron",
        cronExpression: "99 * * * *",
        categoryFilter: "all",
      }),
    });
    expect(badRoutineRes.status).toBe(400);

    const goodRoutineRes = await fetch(`${live.baseUrl}/api/routines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Daily Fleet Check",
        cronExpression: "every:15m",
        categoryFilter: "all",
        enabled: true,
      }),
    });
    expect(goodRoutineRes.status).toBe(201);
    const routine = (await goodRoutineRes.json()) as ScheduledRoutine;
    expect(routine.nextRunAt).toBeTruthy();

    const patchRoutineRes = await fetch(`${live.baseUrl}/api/routines/${routine.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patchRoutineRes.status).toBe(200);
    expect(((await patchRoutineRes.json()) as ScheduledRoutine).enabled).toBe(false);

    // Checker conflict check -> 409
    const blockingRun = live.instance.repos.checkerRuns.create({
      triggerType: "manual",
      status: "running",
      summary: "Active run",
    });
    const conflictRunRes = await fetch(`${live.baseUrl}/api/checker/run`, { method: "POST" });
    expect(conflictRunRes.status).toBe(409);
    live.instance.repos.checkerRuns.update(blockingRun.id, {
      status: "completed",
      finishedAt: new Date().toISOString(),
    });

    // Trigger real checker run across all 3 categories
    const checkerRunRes = await fetch(`${live.baseUrl}/api/checker/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(checkerRunRes.status).toBe(201);
    const checkerRun = (await checkerRunRes.json()) as CheckerRun;
    expect(checkerRun.status).toBe("completed");
    expect(checkerRun.queueSnapshot).toHaveLength(3);
    expect(checkerRun.reports).toHaveLength(3);

    const runsListRes = await fetch(`${live.baseUrl}/api/checker/runs`);
    expect(runsListRes.status).toBe(200);
    expect(((await runsListRes.json()) as CheckerRun[]).length).toBeGreaterThanOrEqual(2);

    // Delete routine cleanly
    const deleteRoutineRes = await fetch(`${live.baseUrl}/api/routines/${routine.id}`, {
      method: "DELETE",
    });
    expect(deleteRoutineRes.status).toBe(200);

    // 5. Kanban queries, replan, approve -> done / waiting_for_approval -> approve-final, and contributor hard guard
    const allTasksRes = await fetch(`${live.baseUrl}/api/tasks?status=queued_for_approval`);
    expect(allTasksRes.status).toBe(200);
    const queuedTasks = (await allTasksRes.json()) as KanbanTask[];
    expect(queuedTasks).toHaveLength(3);

    const maintTask = queuedTasks.find((t) => t.repoId === maintRepo.id);
    const collabTask = queuedTasks.find((t) => t.repoId === collabRepo.id);
    const contribClaimTask = queuedTasks.find((t) => t.repoId === contribRepo.id);
    if (!maintTask || !collabTask || !contribClaimTask) {
      throw new Error("Expected queued tasks for all 3 repositories");
    }

    expect(maintTask.actionType).toBe("validated_merge");
    expect(maintTask.riskTier).toBe("safe_validated_merge");
    expect(collabTask.actionType).toBe("open_pr");
    expect(collabTask.riskTier).toBe("external_public_action");
    expect(contribClaimTask.actionType).toBe("claim_or_attribution");

    // 5a. Replan validation + comment-to-replan
    const emptyReplanRes = await fetch(`${live.baseUrl}/api/tasks/${collabTask.id}/replan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comment: "   " }),
    });
    expect(emptyReplanRes.status).toBe(400);

    const replanRes = await fetch(`${live.baseUrl}/api/tasks/${collabTask.id}/replan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comment: "Include jitter in backoff calculation." }),
    });
    expect(replanRes.status).toBe(200);
    const replannedCollab = (await replanRes.json()) as KanbanTask;
    expect(replannedCollab.revision).toBe(2);
    expect(replannedCollab.status).toBe("queued_for_approval");
    expect(replannedCollab.workerResult).toBeNull();
    expect(replannedCollab.auditorResult).toBeNull();
    expect(replannedCollab.blockingReasons).toEqual([]);
    expect(replannedCollab.comments).toHaveLength(2);

    // 5b. safe_validated_merge -> approve -> done + PR merged in fake-gh state
    const approveMaintRes = await fetch(`${live.baseUrl}/api/tasks/${maintTask.id}/approve`, {
      method: "POST",
    });
    expect(approveMaintRes.status).toBe(200);
    const doneMaint = (await approveMaintRes.json()) as KanbanTask;
    expect(doneMaint.status).toBe("done");
    expect(doneMaint.auditorResult?.passed).toBe(true);

    // Approving an already done task -> 409; replanning a done task -> 409
    expect(
      (await fetch(`${live.baseUrl}/api/tasks/${maintTask.id}/approve`, { method: "POST" })).status,
    ).toBe(409);
    expect(
      (
        await fetch(`${live.baseUrl}/api/tasks/${maintTask.id}/replan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ comment: "Too late" }),
        })
      ).status,
    ).toBe(409);

    // 5c. external_public_action (collaborator open_pr) -> approve -> waiting_for_approval -> approve-final -> done
    const approveCollabRes = await fetch(`${live.baseUrl}/api/tasks/${collabTask.id}/approve`, {
      method: "POST",
    });
    expect(approveCollabRes.status).toBe(200);
    const waitingCollab = (await approveCollabRes.json()) as KanbanTask;
    expect(waitingCollab.status).toBe("waiting_for_approval");
    expect(waitingCollab.workerResult?.draftPayload?.kind).toBe("create_pr");

    // Verify fake-gh still has 0 PRs on acme/sdk-client before final approval
    const preFinalGhState = JSON.parse(fs.readFileSync(ghStateFile, "utf8")) as {
      repos: Record<string, { prs: Array<{ state: string; title: string }> }>;
    };
    expect(preFinalGhState.repos["acme/sdk-client"]?.prs).toHaveLength(0);
    expect(preFinalGhState.repos["acme/core-api"]?.prs[0]?.state).toBe("MERGED");

    // Simulate the worker's edited code change in the checked-out branch before publishing PR
    if (!collabRepo.localPath) {
      throw new Error("Expected collabRepo.localPath to be populated");
    }
    fs.writeFileSync(
      path.join(collabRepo.localPath, "retry-backoff.ts"),
      "export function retryDelay(attempt: number) { return 100 * 2 ** attempt; }\n",
      "utf8",
    );

    const approveFinalCollabRes = await fetch(
      `${live.baseUrl}/api/tasks/${collabTask.id}/approve-final`,
      { method: "POST" },
    );
    expect(approveFinalCollabRes.status).toBe(200);
    const publishedCollab = (await approveFinalCollabRes.json()) as KanbanTask;
    expect(publishedCollab.status).toBe("done");

    const postFinalGhState = JSON.parse(fs.readFileSync(ghStateFile, "utf8")) as {
      repos: Record<string, { prs: Array<{ state: string; title: string }> }>;
    };
    expect(postFinalGhState.repos["acme/sdk-client"]?.prs).toHaveLength(1);

    // 5d. Contributor open_pr WITHOUT attribution -> hard-blocked in waiting_for_approval
    const blockedContribTask = live.instance.repos.tasks.create({
      repoId: contribRepo.id,
      category: "contributor",
      sourceType: "issue",
      sourceRef: "42",
      title: "Open PR for #42 without attribution",
      description: "Attempt unattributed contributor PR",
      proposedAction: "Implement and open PR for #42",
      actionType: "open_pr",
      riskTier: "external_public_action",
      guidelinesChecked: true,
      attributionVerified: false,
    });

    const approveBlockedContribRes = await fetch(
      `${live.baseUrl}/api/tasks/${blockedContribTask.id}/approve`,
      { method: "POST" },
    );
    expect(approveBlockedContribRes.status).toBe(200);
    const blockedContrib = (await approveBlockedContribRes.json()) as KanbanTask;
    expect(blockedContrib.status).toBe("waiting_for_approval");
    expect(blockedContrib.workerResult).toBeNull();
    expect(
      blockedContrib.blockingReasons.some((r) => r.includes("CONTRIBUTION_ATTRIBUTION_REQUIRED")),
    ).toBe(true);

    // Final approval is ALSO hard-blocked while attribution remains unverified
    const finalBlockedContribRes = await fetch(
      `${live.baseUrl}/api/tasks/${blockedContribTask.id}/approve-final`,
      { method: "POST" },
    );
    expect(finalBlockedContribRes.status).toBe(200);
    const stillBlockedContrib = (await finalBlockedContribRes.json()) as KanbanTask;
    expect(stillBlockedContrib.status).toBe("waiting_for_approval");

    // Rejecting the blocked task transitions it to rejected
    const rejectRes = await fetch(`${live.baseUrl}/api/tasks/${blockedContribTask.id}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Must claim issue first" }),
    });
    expect(rejectRes.status).toBe(200);
    expect(((await rejectRes.json()) as KanbanTask).status).toBe("rejected");

    // Delete card API: works on non-executing task, rejects actively running task with 409
    const runningTask = live.instance.repos.tasks.create({
      repoId: maintRepo.id,
      category: "maintainer",
      sourceType: "issue",
      sourceRef: "888",
      title: "Running task cannot be deleted",
      description: "Active",
      proposedAction: "Triage",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      status: "approved_dispatched",
    });
    const blockedDeleteTaskRes = await fetch(`${live.baseUrl}/api/tasks/${runningTask.id}`, {
      method: "DELETE",
    });
    expect(blockedDeleteTaskRes.status).toBe(409);

    live.instance.repos.tasks.update(runningTask.id, { status: "queued_for_approval" });
    const okDeleteTaskRes = await fetch(`${live.baseUrl}/api/tasks/${runningTask.id}`, {
      method: "DELETE",
    });
    expect(okDeleteTaskRes.status).toBe(200);
    expect(await okDeleteTaskRes.json()).toEqual({ deleted: true });
    expect((await fetch(`${live.baseUrl}/api/tasks/${runningTask.id}`)).status).toBe(404);

    // 6. Final overview KPI verification
    const finalOverview = (await (
      await fetch(`${live.baseUrl}/api/overview`)
    ).json()) as OverviewResponse;
    expect(finalOverview.kpis.doneCount).toBeGreaterThanOrEqual(2);
    expect(finalOverview.kpis.policyBlocksCount).toBeGreaterThanOrEqual(2);
    expect(finalOverview.kpis.rejectedCount).toBeGreaterThanOrEqual(1);
    expect(finalOverview.kpis.totalReposCount).toBe(3);
  });
});
