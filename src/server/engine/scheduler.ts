import { validateCronExpression } from "../../shared/validation.js";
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

/**
 * Computes the next execution ISO timestamp from `fromDate` for either
 * interval (`every:<N>(s|m|h)`) or 5-field cron (`min hour dom month dow`) schedules.
 */
export function computeNextRunAt(cronExpression: string, fromDate: Date = new Date()): string {
  const validation = validateCronExpression(cronExpression);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const parsed = validation.value;
  if (parsed.kind === "interval") {
    return new Date(fromDate.getTime() + parsed.intervalMs).toISOString();
  }

  const [minuteField, hourField, domField, monthField, dowField] = parsed.fields;
  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const maxMinutes = 366 * 24 * 60;
  for (let i = 0; i < maxMinutes; i += 1) {
    const minute = cursor.getUTCMinutes();
    const hour = cursor.getUTCHours();
    const dom = cursor.getUTCDate();
    const month = cursor.getUTCMonth() + 1;
    const dow = cursor.getUTCDay();

    if (
      matchesCronField(minuteField, minute) &&
      matchesCronField(hourField, hour) &&
      matchesCronField(domField, dom) &&
      matchesCronField(monthField, month) &&
      matchesCronField(dowField, dow, true)
    ) {
      return cursor.toISOString();
    }

    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }

  throw new Error(`Could not find next execution time for cron expression: ${cronExpression}`);
}

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private tickInFlight = false;

  constructor(
    private readonly repos: DbRepositories,
    private readonly checker: CheckerEngine,
    private readonly telemetry: TelemetryService,
    private readonly pollIntervalMs = 1_000,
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
