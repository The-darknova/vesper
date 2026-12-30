import { validateCronExpression } from "./validation.js";

export type ScheduleMode = "interval" | "hourly" | "daily" | "weekly" | "custom";
export type IntervalUnit = "s" | "m" | "h";

export interface ScheduleBuilderState {
  mode: ScheduleMode;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  hourlyMinute: number;
  dailyHour: number;
  dailyMinute: number;
  weeklyDays: number[];
  weeklyHour: number;
  weeklyMinute: number;
}

export interface SchedulePreset {
  id: string;
  label: string;
  expression: string;
}

export const SCHEDULE_PRESETS: readonly SchedulePreset[] = [
  { id: "every-15m", label: "Every 15m", expression: "every:15m" },
  { id: "every-30m", label: "Every 30m", expression: "every:30m" },
  { id: "hourly", label: "Hourly", expression: "0 * * * *" },
  { id: "every-6h", label: "Every 6h", expression: "0 */6 * * *" },
  { id: "daily-09", label: "Daily 09:00 UTC", expression: "0 9 * * *" },
  { id: "weekdays-09", label: "Weekdays 09:00 UTC", expression: "0 9 * * 1-5" },
  { id: "weekly-mon", label: "Mon 09:00 UTC", expression: "0 9 * * 1" },
];

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export const DEFAULT_BUILDER_STATE: ScheduleBuilderState = {
  mode: "interval",
  intervalValue: 15,
  intervalUnit: "m",
  hourlyMinute: 0,
  dailyHour: 9,
  dailyMinute: 0,
  weeklyDays: [1, 2, 3, 4, 5],
  weeklyHour: 9,
  weeklyMinute: 0,
};

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function compileCronField(
  field: string,
  min: number,
  max: number,
  isDayOfWeek = false,
): Set<number> {
  const values = new Set<number>();
  const segments = field.split(",");

  for (const segment of segments) {
    const [rangePartRaw, stepPartRaw] = segment.split("/");
    const rangePart = rangePartRaw ?? "*";
    const step = stepPartRaw ? Number.parseInt(stepPartRaw, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) continue;

    if (rangePart === "*") {
      for (let v = min; v <= max; v += step) {
        values.add(isDayOfWeek && v === 7 ? 0 : v);
      }
      continue;
    }

    if (rangePart.includes("-")) {
      const [startStr, endStr] = rangePart.split("-");
      const start = Number.parseInt(startStr ?? "", 10);
      const end = Number.parseInt(endStr ?? "", 10);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      for (let v = Math.max(min, start); v <= Math.min(max, end); v += step) {
        values.add(isDayOfWeek && v === 7 ? 0 : v);
      }
      continue;
    }

    const exact = Number.parseInt(rangePart, 10);
    if (!Number.isFinite(exact)) continue;
    if (stepPartRaw !== undefined) {
      // Standard cron N/step starts at N and increments through max.
      for (let v = Math.max(min, exact); v <= max; v += step) {
        values.add(isDayOfWeek && v === 7 ? 0 : v);
      }
    } else if (exact >= min && exact <= max) {
      values.add(isDayOfWeek && exact === 7 ? 0 : exact);
    }
  }

  return values;
}

export function matchesCronField(
  field: string,
  value: number,
  isDayOfWeek = false,
  min = isDayOfWeek ? 0 : 0,
  max = isDayOfWeek ? 7 : 59,
): boolean {
  const compiled = compileCronField(field, min, max, isDayOfWeek);
  return compiled.has(isDayOfWeek && value === 7 ? 0 : value);
}

/**
 * Computes the next execution ISO timestamp from `fromDate` for either
 * interval (`every:<N>(s|m|h)`) or 5-field UTC cron (`min hour dom month dow`) schedules.
 * Uses standard Vixie cron OR semantics when both DOM and DOW are restricted.
 */
export function computeNextRunAtIso(
  cronExpression: string,
  fromDate: Date = new Date(),
): { ok: true; nextRunAt: string } | { ok: false; error: string } {
  const validation = validateCronExpression(cronExpression);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const parsed = validation.value;
  if (parsed.kind === "interval") {
    return {
      ok: true,
      nextRunAt: new Date(fromDate.getTime() + parsed.intervalMs).toISOString(),
    };
  }

  const [minuteField, hourField, domField, monthField, dowField] = parsed.fields;
  const minuteSet = compileCronField(minuteField, 0, 59);
  const hourSet = compileCronField(hourField, 0, 23);
  const domSet = compileCronField(domField, 1, 31);
  const monthSet = compileCronField(monthField, 1, 12);
  const dowSet = compileCronField(dowField, 0, 7, true);

  if (
    minuteSet.size === 0 ||
    hourSet.size === 0 ||
    domSet.size === 0 ||
    monthSet.size === 0 ||
    dowSet.size === 0
  ) {
    return {
      ok: false,
      error: `Cron expression matches no valid execution times: ${cronExpression}`,
    };
  }

  const domWildcard = domField.trim() === "*";
  const dowWildcard = dowField.trim() === "*";

  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const endLimitMs = fromDate.getTime() + 4 * 366 * 24 * 3_600_000;
  let guard = 0;

  while (cursor.getTime() <= endLimitMs && guard < 100_000) {
    guard += 1;

    const month = cursor.getUTCMonth() + 1;
    if (!monthSet.has(month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    const domMatch = domSet.has(dom);
    const dowMatch = dowSet.has(dow);
    const dayMatches =
      domWildcard && dowWildcard
        ? true
        : domWildcard
          ? dowMatch
          : dowWildcard
            ? domMatch
            : domMatch || dowMatch;

    if (!dayMatches) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getUTCHours();
    if (!hourSet.has(hour)) {
      cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getUTCMinutes();
    if (!minuteSet.has(minute)) {
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
      continue;
    }

    return { ok: true, nextRunAt: cursor.toISOString() };
  }

  return {
    ok: false,
    error: `Could not find next execution time for cron expression: ${cronExpression}`,
  };
}

/**
 * Computes the next `count` upcoming ISO run timestamps for a cron or interval schedule.
 */
export function computeUpcomingRuns(
  cronExpression: string,
  count = 3,
  fromDate: Date = new Date(),
): { ok: true; runs: string[] } | { ok: false; error: string } {
  const safeCount = Math.max(0, Math.min(10, Math.floor(count)));
  const runs: string[] = [];
  let cursor = fromDate;

  for (let i = 0; i < safeCount; i++) {
    const next = computeNextRunAtIso(cronExpression, cursor);
    if (!next.ok) {
      return next;
    }
    runs.push(next.nextRunAt);
    cursor = new Date(next.nextRunAt);
  }

  return { ok: true, runs };
}

function parseDowList(field: string): number[] | null {
  const days = new Set<number>();
  const segments = field.split(",");
  for (const segment of segments) {
    if (segment.includes("/")) return null;
    if (segment.includes("-")) {
      const [startStr, endStr] = segment.split("-");
      if (!startStr || !endStr || !/^\d+$/.test(startStr) || !/^\d+$/.test(endStr)) {
        return null;
      }
      const start = Number.parseInt(startStr, 10);
      const end = Number.parseInt(endStr, 10);
      if (start < 0 || end > 7 || start > end) return null;
      for (let d = start; d <= end; d++) {
        days.add(d === 7 ? 0 : d);
      }
      continue;
    }
    if (!/^\d+$/.test(segment)) return null;
    const d = Number.parseInt(segment, 10);
    if (d < 0 || d > 7) return null;
    days.add(d === 7 ? 0 : d);
  }

  if (days.size === 0) return null;
  return Array.from(days).sort((a, b) => a - b);
}

function formatDowField(days: number[]): string {
  const unique = Array.from(new Set(days.map((d) => clampInt(d, 0, 6)))).sort((a, b) => a - b);
  if (unique.length === 0 || unique.length === 7) {
    return "*";
  }

  const parts: string[] = [];
  let start = unique[0] ?? 0;
  let end = start;

  for (let i = 1; i < unique.length; i++) {
    const current = unique[i] ?? 0;
    if (current === end + 1) {
      end = current;
    } else {
      if (end - start >= 2) {
        parts.push(`${start}-${end}`);
      } else if (end > start) {
        parts.push(`${start},${end}`);
      } else {
        parts.push(`${start}`);
      }
      start = current;
      end = current;
    }
  }

  if (end - start >= 2) {
    parts.push(`${start}-${end}`);
  } else if (end > start) {
    parts.push(`${start},${end}`);
  } else {
    parts.push(`${start}`);
  }

  return parts.join(",");
}

export function parseExpressionToBuilderState(expression: string): ScheduleBuilderState {
  const trimmed = expression.trim();

  const intervalMatch = /^every:(\d+)(s|m|h)$/.exec(trimmed);
  if (intervalMatch) {
    const val = Math.max(1, Number.parseInt(intervalMatch[1] ?? "15", 10));
    const unit = (intervalMatch[2] as IntervalUnit) ?? "m";
    return {
      ...DEFAULT_BUILDER_STATE,
      mode: "interval",
      intervalValue: val,
      intervalUnit: unit,
    };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return { ...DEFAULT_BUILDER_STATE, mode: "custom" };
  }

  const [minuteField, hourField, domField, monthField, dowField] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];

  const isExactMinute = /^\d+$/.test(minuteField);
  const isExactHour = /^\d+$/.test(hourField);

  if (domField === "*" && monthField === "*" && dowField === "*") {
    if (isExactMinute && hourField === "*") {
      const m = Number.parseInt(minuteField, 10);
      if (m >= 0 && m <= 59) {
        return {
          ...DEFAULT_BUILDER_STATE,
          mode: "hourly",
          hourlyMinute: m,
        };
      }
    }
    if (isExactMinute && isExactHour) {
      const m = Number.parseInt(minuteField, 10);
      const h = Number.parseInt(hourField, 10);
      if (m >= 0 && m <= 59 && h >= 0 && h <= 23) {
        return {
          ...DEFAULT_BUILDER_STATE,
          mode: "daily",
          dailyHour: h,
          dailyMinute: m,
        };
      }
    }
  }

  if (domField === "*" && monthField === "*" && dowField !== "*" && isExactMinute && isExactHour) {
    const m = Number.parseInt(minuteField, 10);
    const h = Number.parseInt(hourField, 10);
    const days = parseDowList(dowField);
    if (days && m >= 0 && m <= 59 && h >= 0 && h <= 23) {
      return {
        ...DEFAULT_BUILDER_STATE,
        mode: "weekly",
        weeklyDays: days,
        weeklyHour: h,
        weeklyMinute: m,
      };
    }
  }

  return { ...DEFAULT_BUILDER_STATE, mode: "custom" };
}

export function buildExpressionFromState(state: ScheduleBuilderState): string {
  switch (state.mode) {
    case "interval": {
      const value = Math.max(1, Math.floor(state.intervalValue || 1));
      return `every:${value}${state.intervalUnit}`;
    }
    case "hourly": {
      return `${clampInt(state.hourlyMinute, 0, 59)} * * * *`;
    }
    case "daily": {
      return `${clampInt(state.dailyMinute, 0, 59)} ${clampInt(state.dailyHour, 0, 23)} * * *`;
    }
    case "weekly": {
      const dow = formatDowField(state.weeklyDays);
      return `${clampInt(state.weeklyMinute, 0, 59)} ${clampInt(state.weeklyHour, 0, 23)} * * ${dow}`;
    }
    case "custom": {
      return "every:15m";
    }
  }
}

function pluralizeUnit(amount: number, unit: IntervalUnit): string {
  if (unit === "s") return amount === 1 ? "Every second" : `Every ${amount} seconds`;
  if (unit === "m") return amount === 1 ? "Every minute" : `Every ${amount} minutes`;
  return amount === 1 ? "Every hour" : `Every ${amount} hours`;
}

export function describeCronExpression(expression: string): string {
  const validation = validateCronExpression(expression);
  if (!validation.ok) {
    return validation.error;
  }

  const trimmed = expression.trim();
  const intervalMatch = /^every:(\d+)(s|m|h)$/.exec(trimmed);
  if (intervalMatch) {
    const amount = Number.parseInt(intervalMatch[1] ?? "1", 10);
    const unit = intervalMatch[2] as IntervalUnit;
    return pluralizeUnit(amount, unit);
  }

  const [minute, hour, dom, month, dow] =
    validation.value.kind === "cron" ? validation.value.fields : ["*", "*", "*", "*", "*"];

  if (dom === "*" && month === "*" && dow === "*") {
    const minStep = /^\*\/(\d+)$/.exec(minute);
    if (minStep && hour === "*") {
      const n = Number.parseInt(minStep[1] ?? "1", 10);
      return pluralizeUnit(n, "m");
    }

    const hourStep = /^\*\/(\d+)$/.exec(hour);
    if (hourStep && /^\d+$/.test(minute)) {
      const n = Number.parseInt(hourStep[1] ?? "1", 10);
      const m = pad2(Number.parseInt(minute, 10));
      return `${pluralizeUnit(n, "h")} at :${m} UTC`;
    }

    if (/^\d+$/.test(minute) && hour === "*") {
      return `Hourly at :${pad2(Number.parseInt(minute, 10))} UTC`;
    }

    if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) {
      return `Daily at ${pad2(Number.parseInt(hour, 10))}:${pad2(Number.parseInt(minute, 10))} UTC`;
    }
  }

  if (dom === "*" && month === "*" && dow !== "*" && /^\d+$/.test(minute) && /^\d+$/.test(hour)) {
    const timeStr = `${pad2(Number.parseInt(hour, 10))}:${pad2(Number.parseInt(minute, 10))} UTC`;
    const days = parseDowList(dow);
    if (days) {
      const key = days.join(",");
      if (key === "1,2,3,4,5") {
        return `Weekdays (Mon-Fri) at ${timeStr}`;
      }
      if (key === "0,6") {
        return `Weekends (Sat, Sun) at ${timeStr}`;
      }
      if (days.length === 7) {
        return `Daily at ${timeStr}`;
      }
      const names = days.map((d) => DAY_LABELS[d] ?? String(d)).join(", ");
      return `Weekly on ${names} at ${timeStr}`;
    }
  }

  return `Cron (UTC): min ${minute}, hour ${hour}, dom ${dom}, month ${month}, dow ${dow}`;
}
