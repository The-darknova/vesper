import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type {
  AgentCliRunner,
  CategoryPolicyEngine,
  GhAdapter,
  GitAdapter,
} from "../shared/contracts.js";
import { NodeAgentCliRunner } from "./adapters/agent-cli.js";
import { NodeGhAdapter } from "./adapters/gh.js";
import { NodeGitAdapter } from "./adapters/git.js";
import { resolveReposDir } from "./config/repos-dir.js";
import { initializeDatabase, type RecoveryReport } from "./db/client.js";
import { createRepositories, type DbRepositories } from "./db/repositories.js";
import { CheckerEngine } from "./engine/checker.js";
import { OrchestratorEngine } from "./engine/orchestrator.js";
import { ExecutionPipeline } from "./engine/pipeline.js";
import { SchedulerService } from "./engine/scheduler.js";
import { TelemetryService } from "./engine/telemetry.js";
import { DefaultCategoryPolicyEngine } from "./policy/category-rules.js";
import { createFleetRoutes } from "./routes/fleet.js";
import { createKanbanRoutes } from "./routes/kanban.js";
import { createOrchestrationRoutes } from "./routes/orchestration.js";
import { createOverviewRoutes } from "./routes/overview.js";

export interface CreateAppOptions {
  dbPath?: string;
  reposDir?: string;
  workspacesDir?: string;
  git?: GitAdapter;
  gh?: GhAdapter;
  agentCli?: AgentCliRunner;
  policy?: CategoryPolicyEngine;
  startScheduler?: boolean;
  schedulerPollIntervalMs?: number;
  clientDistDir?: string;
}

export interface AppInstance {
  app: Hono;
  db: DatabaseSync;
  repos: DbRepositories;
  telemetry: TelemetryService;
  orchestrator: OrchestratorEngine;
  checker: CheckerEngine;
  pipeline: ExecutionPipeline;
  scheduler: SchedulerService;
  recovery: RecoveryReport;
  close: () => void;
}

export function createApp(options: CreateAppOptions = {}): AppInstance {
  const { db, recovery } = initializeDatabase(options.dbPath);
  const repos = createRepositories(db);
  const telemetry = new TelemetryService(db, repos);

  const reposDir = resolveReposDir(options.reposDir ?? options.workspacesDir);
  fs.mkdirSync(reposDir, { recursive: true });
  const git = options.git ?? new NodeGitAdapter({ workspacesDir: reposDir });
  const gh = options.gh ?? new NodeGhAdapter();
  const agentCli = options.agentCli ?? new NodeAgentCliRunner();
  const policy = options.policy ?? new DefaultCategoryPolicyEngine();

  const orchestrator = new OrchestratorEngine(repos, agentCli, policy, telemetry);
  const checker = new CheckerEngine(repos, git, gh, agentCli, policy, orchestrator, telemetry);
  const pipeline = new ExecutionPipeline(repos, git, gh, agentCli, policy, telemetry, reposDir);
  const scheduler = new SchedulerService(
    repos,
    checker,
    telemetry,
    options.schedulerPollIntervalMs ?? 1_000,
  );

  if (options.startScheduler) {
    scheduler.start();
  }

  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    if (c.req.path.startsWith("/api/") && c.req.path !== "/api/events/stream") {
      c.header("Cache-Control", "no-store");
    }
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    return c.json({ error: message }, 500);
  });

  app.route("/api", createOverviewRoutes({ db, scheduler, telemetry, reposDir }));
  app.route(
    "/api",
    createFleetRoutes({
      repos,
      git,
      policy,
      telemetry,
      reposDir,
    }),
  );
  app.route("/api", createOrchestrationRoutes({ repos, checker, telemetry }));
  app.route("/api", createKanbanRoutes({ repos, orchestrator, pipeline }));

  app.all("/api/*", (c) => {
    return c.json({ error: `API route not found: ${c.req.method} ${c.req.path}` }, 404);
  });

  const clientDistDir = options.clientDistDir ?? path.resolve(process.cwd(), "dist", "client");
  const clientIndexPath = path.join(clientDistDir, "index.html");
  if (fs.existsSync(clientIndexPath)) {
    const cachedClientIndexHtml = fs.readFileSync(clientIndexPath, "utf8");
    const staticMiddleware = serveStatic({ root: clientDistDir });
    app.use("*", async (c, next) => {
      if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
        return next();
      }
      return staticMiddleware(c, next);
    });

    app.get("*", (c, next) => {
      if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
        return next();
      }
      return c.html(cachedClientIndexHtml);
    });
  }

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    scheduler.stop();
    db.close();
  };

  return {
    app,
    db,
    repos,
    telemetry,
    orchestrator,
    checker,
    pipeline,
    scheduler,
    recovery,
    close,
  };
}
