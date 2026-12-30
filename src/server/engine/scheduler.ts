import type { DatabaseSync } from "node:sqlite";
import { computeNextRunAtIso } from "../../shared/cron-schedule.js";
import { runDatabaseMaintenance } from "../db/client.js";
import type { DbRepositories } from "../db/repositories.js";
import { CheckerConflictError, type CheckerEngine } from "./checker.js";
import type { TelemetryService } from "./telemetry.js";

export class CronScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronScheduleError";
  }
}

/**
 * Computes the next execution ISO timestamp from `fromDate` for either
 * interval (`every:<N>(s|m|h)`) or 5-field cron (`min hour dom month dow`) schedules.
 */
export function computeNextRunAt(cronExpression: string, fromDate: Date = new Date()): string {
  const result = computeNextRunAtIso(cronExpression, fromDate);
  if (!result.ok) {
    throw new CronScheduleError(result.error);
  }
  return result.nextRunAt;
}

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private tickInFlight = false;
  private lastMaintenanceAtMs = 0;

  constructor(
    private readonly repos: DbRepositories,
    private readonly checker: CheckerEngine,
    private readonly telemetry: TelemetryService,
    private readonly pollIntervalMs = 1_000,
    private readonly db?: DatabaseSync,
  ) {}

  start(): void {
    if (this.running) return;
    this.ensureRoutineNextRunTimestamps();
    this.running = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
  }

  isRunning(): boolean {
    return this.running;
  }

  ensureRoutineNextRunTimestamps(now: Date = new Date()): void {
    const routines = this.repos.routines.list();
    for (const routine of routines) {
      if (routine.enabled && !routine.nextRunAt) {
        try {
          const nextRunAt = computeNextRunAt(routine.cronExpression, now);
          this.repos.routines.update(routine.id, { nextRunAt });
        } catch {
          // Ignore malformed persisted routine without crashing startup.
        }
      }
    }
  }

  async tick(now: Date = new Date()): Promise<boolean> {
    if (this.tickInFlight) {
      return false;
    }

    this.tickInFlight = true;
    try {
      const nowIso = now.toISOString();
      if (this.db && now.getTime() - this.lastMaintenanceAtMs > 6 * 3_600_000) {
        this.lastMaintenanceAtMs = now.getTime();
        try {
          runDatabaseMaintenance(this.db);
        } catch {
          // Best-effort maintenance; never block scheduling.
        }
      }
      const dueRoutines = this.repos.routines.listDue(nowIso);
      const dueRoutine = dueRoutines[0];
      if (!dueRoutine) {
        return false;
      }

      if (this.repos.checkerRuns.hasRunningCheckerRun()) {
        return false;
      }

      let initialNextRunAt: string;
      try {
        initialNextRunAt = computeNextRunAt(dueRoutine.cronExpression, now);
      } catch (error) {
        if (error instanceof CronScheduleError) {
          // Disable unsatisfiable routine so it never starves remaining routines.
          this.repos.routines.update(dueRoutine.id, { enabled: false, nextRunAt: null });
          this.telemetry.emitActivity({
            eventType: "scheduler_error",
            status: "error",
            message: `Disabled routine "${dueRoutine.name}" due to invalid schedule: ${error.message}`,
          });
          this.telemetry.emitStateChanged("routine", "updated", dueRoutine.id);
          return false;
        }
        throw error;
      }

      this.repos.routines.update(dueRoutine.id, {
        lastRunAt: nowIso,
        nextRunAt: initialNextRunAt,
      });
      this.telemetry.emitStateChanged("routine", "updated", dueRoutine.id);

      await this.checker.run({
        routineId: dueRoutine.id,
        triggerType: "scheduled",
        categoryFilter: dueRoutine.categoryFilter,
      });

      // Advance nextRunAt past completion time so long scans cannot immediately starve other routines.
      const finishedDate = new Date(Math.max(now.getTime(), Date.now()));
      try {
        const refreshedNext = computeNextRunAt(dueRoutine.cronExpression, finishedDate);
        if (Date.parse(initialNextRunAt) < finishedDate.getTime()) {
          this.repos.routines.update(dueRoutine.id, { nextRunAt: refreshedNext });
          this.telemetry.emitStateChanged("routine", "updated", dueRoutine.id);
        }
      } catch {
        // Already validated above.
      }

      return true;
    } catch (error) {
      if (error instanceof CheckerConflictError) {
        return false;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.telemetry.emitActivity({
        eventType: "scheduler_error",
        status: "error",
        message: `Scheduled checker execution failed: ${message}`,
      });
      return false;
    } finally {
      this.tickInFlight = false;
    }
  }
}
