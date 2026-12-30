import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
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
import { resolveDbPath } from "./config/env.js";
import { resolveReposDir } from "./config/repos-dir.js";
import { initializeDatabase, type RecoveryReport } from "./db/client.js";
import { createRepositories, type DbRepositories } from "./db/repositories.js";
import { CheckerEngine } from "./engine/checker.js";
import { ExecutionJobRegistry } from "./engine/jobs.js";
import { DesktopNotifier } from "./engine/notifier.js";
import { OrchestratorEngine } from "./engine/orchestrator.js";
import { ExecutionPipeline } from "./engine/pipeline.js";
import { RepoLockManager } from "./engine/repo-lock.js";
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
  const dbPath = resolveDbPath(options.dbPath);
  fs.mkdirSync(reposDir, { recursive: true });
  const git = options.git ?? new NodeGitAdapter({ workspacesDir: reposDir });
  const gh = options.gh ?? new NodeGhAdapter();
  const agentCli = options.agentCli ?? new NodeAgentCliRunner();
  const policy = options.policy ?? new DefaultCategoryPolicyEngine();
  const repoLocks = new RepoLockManager();
  const jobs = new ExecutionJobRegistry();
  const notifier = new DesktopNotifier(telemetry);
  notifier.start();

  const orchestrator = new OrchestratorEngine(repos, agentCli, policy, telemetry);
  const checker = new CheckerEngine(
    repos,
    git,
    gh,
    agentCli,
    policy,
    orchestrator,
    telemetry,
    repoLocks,
    jobs,
  );
  const pipeline = new ExecutionPipeline(
    repos,
    git,
    gh,
    agentCli,
    policy,
    telemetry,
    reposDir,
    repoLocks,
    jobs,
  );
  const scheduler = new SchedulerService(
    repos,
    checker,
    telemetry,
    options.schedulerPollIntervalMs ?? 1_000,
    db,
  );

  if (options.startScheduler) {
    scheduler.start();
  }

  const app = new Hono();

  const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
  const addAllowedHost = (raw: string): void => {
    const host = raw.trim().toLowerCase();
    if (!host || host === "0.0.0.0" || host === "::" || host === "[::]") return;
    if (host.startsWith("[") && host.endsWith("]")) {
      const bare = host.slice(1, -1);
      if (bare && bare !== "::") {
        allowedHosts.add(host);
        allowedHosts.add(bare);
      }
      return;
    }
    if ((host.match(/:/g)?.length ?? 0) >= 2) {
      allowedHosts.add(host);
      allowedHosts.add(`[${host}]`);
      return;
    }
    allowedHosts.add(host);
  };
  const configuredHost = process.env.VESPER_HOST?.trim().toLowerCase();
  if (configuredHost) {
    addAllowedHost(configuredHost);
  }
  const extraHosts = process.env.VESPER_ALLOWED_HOSTS?.trim();
  if (extraHosts) {
    for (const raw of extraHosts.split(",")) {
      addAllowedHost(raw);
    }
  }

  const isAllowedHostname = (rawHost: string): boolean => {
    const trimmed = rawHost.trim().toLowerCase();
    if (!trimmed) return false;
    if (trimmed.startsWith("[")) {
      const endBracket = trimmed.indexOf("]");
      const ipv6 = endBracket >= 0 ? trimmed.slice(0, endBracket + 1) : trimmed;
      return allowedHosts.has(ipv6);
    }
    const hostname = trimmed.split(":")[0] ?? "";
    return allowedHosts.has(hostname);
  };

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 512 * 1024,
      onError: (c) => {
        return c.json({ error: "Request body too large.", code: "PAYLOAD_TOO_LARGE" }, 413);
      },
    }),
  );

  app.use("/api/*", async (c, next) => {
    const hostHeader = c.req.header("host");
    if (hostHeader && !isAllowedHostname(hostHeader)) {
      return c.json({ error: "Forbidden host header.", code: "HOST_FORBIDDEN" }, 403);
    }
    const method = c.req.method.toUpperCase();
    if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
      const secFetchSite = c.req.header("sec-fetch-site")?.toLowerCase();
      if (secFetchSite === "cross-site") {
        return c.json({ error: "Forbidden cross-site request.", code: "ORIGIN_FORBIDDEN" }, 403);
      }
      const originHeader = c.req.header("origin");
      if (originHeader) {
        try {
          const originHost = new URL(originHeader).hostname.toLowerCase();
          if (!allowedHosts.has(originHost)) {
            return c.json(
              { error: "Forbidden cross-origin request.", code: "ORIGIN_FORBIDDEN" },
              403,
            );
          }
        } catch {
          return c.json({ error: "Invalid origin header.", code: "ORIGIN_FORBIDDEN" }, 403);
        }
      } else {
        const refererHeader = c.req.header("referer");
        if (refererHeader) {
          try {
            const refererHost = new URL(refererHeader).hostname.toLowerCase();
            if (!allowedHosts.has(refererHost)) {
              return c.json(
                { error: "Forbidden cross-origin referer.", code: "ORIGIN_FORBIDDEN" },
                403,
              );
            }
          } catch {
            return c.json({ error: "Invalid referer header.", code: "ORIGIN_FORBIDDEN" }, 403);
          }
        }
      }
    }
    return next();
  });

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    );
    if (c.req.path.startsWith("/api/") && c.req.path !== "/api/events/stream") {
      c.header("Cache-Control", "no-store");
    }
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    process.stderr.write(`Unhandled API error: ${detail}\n`);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.route("/api", createOverviewRoutes({ db, repos, scheduler, telemetry, reposDir, dbPath }));
  app.route(
    "/api",
    createFleetRoutes({
      repos,
      git,
      policy,
      telemetry,
      reposDir,
      repoLocks,
      pipeline,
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
    jobs.cancelAll();
    notifier.stop();
    scheduler.stop();
    telemetry.closeStreams();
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
