import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { HealthResponse } from "../../shared/api.js";
import type { DbRepositories } from "../db/repositories.js";
import { collectDiagnostics } from "../engine/diagnostics.js";
import type { SchedulerService } from "../engine/scheduler.js";
import type { TelemetryService } from "../engine/telemetry.js";

export interface OverviewRouteDeps {
  db: DatabaseSync;
  repos: DbRepositories;
  scheduler: SchedulerService;
  telemetry: TelemetryService;
  reposDir: string;
  dbPath: string;
}

export function createOverviewRoutes(deps: OverviewRouteDeps): Hono {
  const router = new Hono();

  router.get("/health", (c) => {
    let dbReady = false;
    try {
      const row = deps.db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
      dbReady = row?.ok === 1;
    } catch {
      dbReady = false;
    }

    const payload: HealthResponse = {
      ok: dbReady,
      dbReady,
      schedulerRunning: deps.scheduler.isRunning(),
      reposDir: deps.reposDir,
      timestamp: new Date().toISOString(),
    };

    return c.json(payload, dbReady ? 200 : 503);
  });

  router.get("/overview", (c) => {
    return c.json(deps.telemetry.buildOverviewResponse());
  });

  const DIAGNOSTICS_CACHE_TTL_MS = 5_000;
  let cachedDiagnostics: {
    expiresAt: number;
    value: Awaited<ReturnType<typeof collectDiagnostics>>;
  } | null = null;
  let inFlightDiagnostics: Promise<Awaited<ReturnType<typeof collectDiagnostics>>> | null = null;

  router.get("/diagnostics", async (c) => {
    const forceRefresh = c.req.query("refresh") === "true";
    const now = Date.now();
    if (!forceRefresh && cachedDiagnostics && cachedDiagnostics.expiresAt > now) {
      return c.json(cachedDiagnostics.value);
    }
    if (!inFlightDiagnostics) {
      inFlightDiagnostics = collectDiagnostics({
        repos: deps.repos,
        reposDir: deps.reposDir,
        dbPath: deps.dbPath,
      })
        .then((result) => {
          cachedDiagnostics = {
            expiresAt: Date.now() + DIAGNOSTICS_CACHE_TTL_MS,
            value: result,
          };
          return result;
        })
        .finally(() => {
          inFlightDiagnostics = null;
        });
    }
    const diagnostics = await inFlightDiagnostics;
    return c.json(diagnostics);
  });

  const MAX_SSE_SUBSCRIBERS = 50;
  const MAX_SSE_PENDING_WRITES = 100;

  router.get("/events/stream", (c) => {
    if (deps.telemetry.getSubscriberCount() >= MAX_SSE_SUBSCRIBERS) {
      return c.json({ error: "Too many active SSE subscribers.", code: "SSE_CAPACITY" }, 503);
    }

    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, async (stream) => {
      let closed = false;
      let pendingWrites = 0;
      let writeQueue: Promise<void> = Promise.resolve();
      let unsubscribe: (() => void) | null = null;
      let unregisterShutdown: (() => void) | null = null;
      let keepAliveTimer: NodeJS.Timeout | null = null;
      let resolveAbort: (() => void) | null = null;

      const cleanup = (): void => {
        if (closed) return;
        closed = true;
        c.req.raw.signal.removeEventListener("abort", cleanup);
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        if (unregisterShutdown) {
          unregisterShutdown();
          unregisterShutdown = null;
        }
        resolveAbort?.();
      };

      const enqueueWrite = (fn: () => Promise<void>): void => {
        if (closed) return;
        if (pendingWrites >= MAX_SSE_PENDING_WRITES) {
          cleanup();
          return;
        }
        pendingWrites += 1;
        writeQueue = writeQueue
          .then(async () => {
            if (!closed) {
              await fn();
            }
          })
          .catch(() => {
            cleanup();
          })
          .finally(() => {
            pendingWrites = Math.max(0, pendingWrites - 1);
          });
      };

      try {
        stream.onAbort(cleanup);
        c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        unregisterShutdown = deps.telemetry.onShutdown(cleanup);

        unsubscribe = deps.telemetry.subscribe((ev) => {
          enqueueWrite(() =>
            stream.writeSSE({
              event: ev.event,
              data: JSON.stringify(ev.data),
            }),
          );
        });

        const initialState = {
          entity: "system",
          action: "updated",
          timestamp: new Date().toISOString(),
        };

        enqueueWrite(async () => {
          await stream.writeSSE({
            event: "ping",
            data: JSON.stringify({ ok: true, timestamp: initialState.timestamp }),
          });
          await stream.writeSSE({
            event: "state_changed",
            data: JSON.stringify(initialState),
          });
        });

        keepAliveTimer = setInterval(() => {
          enqueueWrite(() =>
            stream.writeSSE({
              event: "ping",
              data: JSON.stringify({ ok: true, timestamp: new Date().toISOString() }),
            }),
          );
        }, 25_000);
        keepAliveTimer.unref();

        await writeQueue;
        if (!closed) {
          await new Promise<void>((resolve) => {
            resolveAbort = resolve;
            if (closed || c.req.raw.signal.aborted) {
              cleanup();
            }
          });
        }
      } finally {
        cleanup();
      }
    });
  });

  return router;
}
