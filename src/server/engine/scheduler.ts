import type { DatabaseSync } from "node:sqlite";
import { validateCronExpression } from "../../shared/validation.js";
import { runDatabaseMaintenance } from "../db/client.js";
import type { DbRepositories } from "../db/repositories.js";
import { CheckerConflictError, type CheckerEngine } from "./checker.js";
import type { TelemetryService } from "./telemetry.js";

function matchesCronField(field: string, value: number, isDayOfWeek = false): boolean {
  const normalizedValue = isDayOfWeek && value === 0 ? 7 : value;
  const segments = field.split(",");

  for (const segment of segments) {
    const [rangePartRaw, stepPartRaw] = segment.split("/");
    const rangePart = rangePartRaw ?? "*";
    const step = stepPartRaw ? Number.parseInt(stepPartRaw, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) continue;

    if (rangePart === "*") {
      if (value % step === 0) return true;
      continue;
    }

    if (rangePart.includes("-")) {
      const [startStr, endStr] = rangePart.split("-");
      const start = Number.parseInt(startStr ?? "", 10);
      const end = Number.parseInt(endStr ?? "", 10);
      const candidate =
        isDayOfWeek && start <= 7 && end <= 7 && value === 0 && start > 0 ? normalizedValue : value;
      if (candidate >= start && candidate <= end && (candidate - start) % step === 0) {
        return true;
      }
      continue;
    }

    const exact = Number.parseInt(rangePart, 10);
    if (value === exact || (isDayOfWeek && exact === 7 && value === 0)) {
      return true;
    }
  }

  return false;
}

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
  const validation = validateCronExpression(cronExpression);
  if (!validation.ok) {
    throw new CronScheduleError(validation.error);
  }

  const parsed = validation.value;
  if (parsed.kind === "interval") {
    return new Date(fromDate.getTime() + parsed.intervalMs).toISOString();
  }

  const [minuteField, hourField, domField, monthField, dowField] = parsed.fields;
  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const endLimitMs = fromDate.getTime() + 4 * 366 * 24 * 3_600_000;
  let guard = 0;

  while (cursor.getTime() <= endLimitMs && guard < 100_000) {
    guard += 1;

    const month = cursor.getUTCMonth() + 1;
    if (!matchesCronField(monthField, month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    if (!matchesCronField(domField, dom) || !matchesCronField(dowField, dow, true)) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getUTCHours();
    if (!matchesCronField(hourField, hour)) {
      cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getUTCMinutes();
    if (!matchesCronField(minuteField, minute)) {
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
      continue;
    }

    return cursor.toISOString();
  }

  throw new CronScheduleError(
    `Could not find next execution time for cron expression: ${cronExpression}`,
  );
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

      const nextRunAt = computeNextRunAt(dueRoutine.cronExpression, now);
      this.repos.routines.update(dueRoutine.id, {
        lastRunAt: nowIso,
        nextRunAt,
      });
      this.telemetry.emitStateChanged("routine", "updated", dueRoutine.id);

      await this.checker.run({
        routineId: dueRoutine.id,
        triggerType: "scheduled",
        categoryFilter: dueRoutine.categoryFilter,
      });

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
