import { AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  buildExpressionFromState,
  computeUpcomingRuns,
  describeCronExpression,
  type IntervalUnit,
  parseExpressionToBuilderState,
  SCHEDULE_PRESETS,
  type ScheduleBuilderState,
  type ScheduleMode,
} from "../../shared/cron-schedule.js";

interface RoutineScheduleEditorProps {
  value: string;
  onChange: (nextExpression: string) => void;
  inputId: string;
  inputTestId?: string;
  compact?: boolean;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ScheduleMode; label: string }> = [
  { value: "interval", label: "Interval" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "custom", label: "Custom" },
];

const WEEK_DAYS: ReadonlyArray<{ value: number; short: string; name: string }> = [
  { value: 0, short: "Sun", name: "Sunday" },
  { value: 1, short: "Mon", name: "Monday" },
  { value: 2, short: "Tue", name: "Tuesday" },
  { value: 3, short: "Wed", name: "Wednesday" },
  { value: 4, short: "Thu", name: "Thursday" },
  { value: 5, short: "Fri", name: "Friday" },
  { value: 6, short: "Sat", name: "Saturday" },
];

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => i);
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => i);

const INTERVAL_QUICK_CHIPS: ReadonlyArray<{ label: string; value: number; unit: IntervalUnit }> = [
  { label: "5m", value: 5, unit: "m" },
  { label: "15m", value: 15, unit: "m" },
  { label: "30m", value: 30, unit: "m" },
  { label: "1h", value: 1, unit: "h" },
];

const HOURLY_QUICK_MINUTES: readonly number[] = [0, 15, 30, 45];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatRunPreview(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatUtcToLocalHint(hourUtc: number, minuteUtc: number): string {
  const sample = new Date();
  sample.setUTCHours(hourUtc, minuteUtc, 0, 0);
  const localTime = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(sample);
  return `${pad2(hourUtc)}:${pad2(minuteUtc)} UTC = ${localTime} local`;
}

export function RoutineScheduleEditor({
  value,
  onChange,
  inputId,
  inputTestId,
  compact = false,
}: RoutineScheduleEditorProps) {
  const reactId = useId();
  const idPrefix = `sched-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const [builder, setBuilder] = useState<ScheduleBuilderState>(() =>
    parseExpressionToBuilderState(value),
  );
  const [intervalText, setIntervalText] = useState(() => String(builder.intervalValue));

  useEffect(() => {
    setIntervalText(String(builder.intervalValue));
  }, [builder.intervalValue]);

  // Sync builder mode/controls when `value` changes externally (e.g. preset click or form reset).
  useEffect(() => {
    const parsed = parseExpressionToBuilderState(value);
    setBuilder((prev) => {
      if (parsed.mode === "custom" && prev.mode === "custom") {
        return prev;
      }
      if (
        parsed.mode === prev.mode &&
        parsed.intervalValue === prev.intervalValue &&
        parsed.intervalUnit === prev.intervalUnit &&
        parsed.hourlyMinute === prev.hourlyMinute &&
        parsed.dailyHour === prev.dailyHour &&
        parsed.dailyMinute === prev.dailyMinute &&
        parsed.weeklyHour === prev.weeklyHour &&
        parsed.weeklyMinute === prev.weeklyMinute &&
        parsed.weeklyDays.join(",") === prev.weeklyDays.join(",")
      ) {
        return prev;
      }
      return parsed;
    });
  }, [value]);

  const description = useMemo(() => describeCronExpression(value), [value]);
  const upcoming = useMemo(() => computeUpcomingRuns(value, 3), [value]);

  function applyBuilderState(next: ScheduleBuilderState): void {
    setBuilder(next);
    if (next.mode !== "custom") {
      onChange(buildExpressionFromState(next));
    }
  }

  function handlePresetSelect(expression: string): void {
    setBuilder(parseExpressionToBuilderState(expression));
    onChange(expression);
  }

  function handleModeSelect(mode: ScheduleMode): void {
    const next: ScheduleBuilderState = { ...builder, mode };
    setBuilder(next);
    if (mode !== "custom") {
      onChange(buildExpressionFromState(next));
    }
  }

  function handleRawInputChange(raw: string): void {
    onChange(raw);
    const parsed = parseExpressionToBuilderState(raw);
    if (parsed.mode !== "custom") {
      setBuilder(parsed);
    }
  }

  function handleToggleWeeklyDay(day: number): void {
    const exists = builder.weeklyDays.includes(day);
    if (exists && builder.weeklyDays.length <= 1) {
      return;
    }
    const nextDays = exists
      ? builder.weeklyDays.filter((d) => d !== day)
      : [...builder.weeklyDays, day].sort((a, b) => a - b);
    applyBuilderState({ ...builder, mode: "weekly", weeklyDays: nextDays });
  }

  const trimmedValue = value.trim();

  return (
    <div
      className={`rounded-2xl border border-white/[0.06] bg-[#101218] ${
        compact ? "p-3 space-y-2.5" : "p-3.5 space-y-3"
      }`}
    >
      {/* Quick Presets */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mr-1">
          Presets
        </span>
        {SCHEDULE_PRESETS.map((preset) => {
          const isActive = trimmedValue === preset.expression;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => handlePresetSelect(preset.expression)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-mono transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9B8CFF] ${
                isActive
                  ? "border-[#9B8CFF]/60 bg-[#9B8CFF]/20 text-[#ECE8FF]"
                  : "border-white/[0.08] bg-[#14161C] text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="inline-flex flex-wrap items-center rounded-full border border-white/[0.08] bg-[#0B0C10] p-0.5 text-[11px] font-mono">
          <legend className="sr-only">Schedule mode</legend>
          {MODE_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="cursor-pointer select-none rounded-full px-2.5 py-1 text-zinc-400 transition-colors hover:text-zinc-200 has-[:checked]:bg-white/12 has-[:checked]:text-white has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-[#9B8CFF]"
            >
              <input
                type="radio"
                name={`${idPrefix}-mode`}
                value={option.value}
                checked={builder.mode === option.value}
                onChange={() => handleModeSelect(option.value)}
                className="sr-only"
              />
              {option.label}
            </label>
          ))}
        </fieldset>
      </div>

      {/* Mode-Specific Controls */}
      {builder.mode === "interval" && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-zinc-400 font-mono text-[11px]">Run every</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label="Interval amount"
            value={intervalText}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "");
              setIntervalText(digits);
              if (digits) {
                const parsed = Math.max(1, Number.parseInt(digits, 10));
                applyBuilderState({ ...builder, mode: "interval", intervalValue: parsed });
              }
            }}
            onBlur={() => {
              if (!intervalText) {
                setIntervalText(String(builder.intervalValue));
              }
            }}
            className="w-20 h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 text-center font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
          />
          <select
            aria-label="Interval unit"
            value={builder.intervalUnit}
            onChange={(e) =>
              applyBuilderState({
                ...builder,
                mode: "interval",
                intervalUnit: e.target.value as IntervalUnit,
              })
            }
            className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
          >
            <option value="s">Seconds</option>
            <option value="m">Minutes</option>
            <option value="h">Hours</option>
          </select>
          <div className="flex items-center gap-1 ml-1">
            {INTERVAL_QUICK_CHIPS.map((chip) => {
              const isSelected =
                builder.intervalValue === chip.value && builder.intervalUnit === chip.unit;
              return (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() =>
                    applyBuilderState({
                      ...builder,
                      mode: "interval",
                      intervalValue: chip.value,
                      intervalUnit: chip.unit,
                    })
                  }
                  className={`rounded-lg border px-2 py-1 text-[11px] font-mono transition-colors ${
                    isSelected
                      ? "border-[#9B8CFF]/50 bg-[#9B8CFF]/15 text-[#DDD7FF]"
                      : "border-white/[0.07] bg-[#14161C] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {builder.mode === "hourly" && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-zinc-400 font-mono text-[11px]">Run at minute</span>
          <select
            aria-label="Hourly minute"
            value={builder.hourlyMinute}
            onChange={(e) =>
              applyBuilderState({
                ...builder,
                mode: "hourly",
                hourlyMinute: Number.parseInt(e.target.value, 10),
              })
            }
            className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
          >
            {MINUTE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                :{pad2(m)}
              </option>
            ))}
          </select>
          <span className="text-zinc-500 font-mono text-[11px]">of every hour (UTC)</span>
          <div className="flex items-center gap-1 ml-1">
            {HOURLY_QUICK_MINUTES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => applyBuilderState({ ...builder, mode: "hourly", hourlyMinute: m })}
                className={`rounded-lg border px-2 py-1 text-[11px] font-mono transition-colors ${
                  builder.hourlyMinute === m
                    ? "border-[#9B8CFF]/50 bg-[#9B8CFF]/15 text-[#DDD7FF]"
                    : "border-white/[0.07] bg-[#14161C] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                :{pad2(m)}
              </button>
            ))}
          </div>
        </div>
      )}

      {builder.mode === "daily" && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-zinc-400 font-mono text-[11px]">Run daily at</span>
          <select
            aria-label="Daily hour UTC"
            value={builder.dailyHour}
            onChange={(e) =>
              applyBuilderState({
                ...builder,
                mode: "daily",
                dailyHour: Number.parseInt(e.target.value, 10),
              })
            }
            className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
          >
            {HOUR_OPTIONS.map((h) => (
              <option key={h} value={h}>
                {pad2(h)}
              </option>
            ))}
          </select>
          <span className="text-zinc-400 font-mono">:</span>
          <select
            aria-label="Daily minute UTC"
            value={builder.dailyMinute}
            onChange={(e) =>
              applyBuilderState({
                ...builder,
                mode: "daily",
                dailyMinute: Number.parseInt(e.target.value, 10),
              })
            }
            className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
          >
            {MINUTE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {pad2(m)}
              </option>
            ))}
          </select>
          <span className="rounded-full border border-white/[0.08] bg-[#14161C] px-2.5 py-1 text-[11px] font-mono text-zinc-400 tabular-nums">
            {formatUtcToLocalHint(builder.dailyHour, builder.dailyMinute)}
          </span>
        </div>
      )}

      {builder.mode === "weekly" && (
        <div className="space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {WEEK_DAYS.map((day) => {
              const checked = builder.weeklyDays.includes(day.value);
              return (
                <label
                  key={day.value}
                  aria-label={day.name}
                  className={`cursor-pointer select-none rounded-lg border px-2.5 py-1 text-[11px] font-mono transition-colors has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-[#9B8CFF] ${
                    checked
                      ? "border-[#9B8CFF]/60 bg-[#9B8CFF]/20 text-[#ECE8FF]"
                      : "border-white/[0.08] bg-[#14161C] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleToggleWeeklyDay(day.value)}
                    className="sr-only"
                  />
                  {day.short}
                </label>
              );
            })}
            <span className="mx-1 h-4 w-px bg-white/[0.08]" aria-hidden="true" />
            <button
              type="button"
              onClick={() =>
                applyBuilderState({ ...builder, mode: "weekly", weeklyDays: [1, 2, 3, 4, 5] })
              }
              className="rounded-lg border border-white/[0.07] bg-[#14161C] px-2 py-1 text-[11px] font-mono text-zinc-400 hover:text-zinc-200"
            >
              Weekdays
            </button>
            <button
              type="button"
              onClick={() => applyBuilderState({ ...builder, mode: "weekly", weeklyDays: [0, 6] })}
              className="rounded-lg border border-white/[0.07] bg-[#14161C] px-2 py-1 text-[11px] font-mono text-zinc-400 hover:text-zinc-200"
            >
              Weekends
            </button>
            <button
              type="button"
              onClick={() =>
                applyBuilderState({
                  ...builder,
                  mode: "weekly",
                  weeklyDays: [0, 1, 2, 3, 4, 5, 6],
                })
              }
              className="rounded-lg border border-white/[0.07] bg-[#14161C] px-2 py-1 text-[11px] font-mono text-zinc-400 hover:text-zinc-200"
            >
              Every day
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400 font-mono text-[11px]">At</span>
            <select
              aria-label="Weekly hour UTC"
              value={builder.weeklyHour}
              onChange={(e) =>
                applyBuilderState({
                  ...builder,
                  mode: "weekly",
                  weeklyHour: Number.parseInt(e.target.value, 10),
                })
              }
              className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
            >
              {HOUR_OPTIONS.map((h) => (
                <option key={h} value={h}>
                  {pad2(h)}
                </option>
              ))}
            </select>
            <span className="text-zinc-400 font-mono">:</span>
            <select
              aria-label="Weekly minute UTC"
              value={builder.weeklyMinute}
              onChange={(e) =>
                applyBuilderState({
                  ...builder,
                  mode: "weekly",
                  weeklyMinute: Number.parseInt(e.target.value, 10),
                })
              }
              className="h-9 rounded-xl border border-white/10 bg-[#14161C] px-2.5 font-mono text-zinc-100 tabular-nums focus:border-[#9B8CFF] focus:outline-none"
            >
              {MINUTE_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {pad2(m)}
                </option>
              ))}
            </select>
            <span className="rounded-full border border-white/[0.08] bg-[#14161C] px-2.5 py-1 text-[11px] font-mono text-zinc-400 tabular-nums">
              {formatUtcToLocalHint(builder.weeklyHour, builder.weeklyMinute)}
            </span>
          </div>
        </div>
      )}

      {builder.mode === "custom" && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-zinc-400">
          <span className="rounded-md border border-white/[0.07] bg-[#14161C] px-2 py-0.5">
            min 0-59
          </span>
          <span className="rounded-md border border-white/[0.07] bg-[#14161C] px-2 py-0.5">
            hour 0-23
          </span>
          <span className="rounded-md border border-white/[0.07] bg-[#14161C] px-2 py-0.5">
            dom 1-31
          </span>
          <span className="rounded-md border border-white/[0.07] bg-[#14161C] px-2 py-0.5">
            month 1-12
          </span>
          <span className="rounded-md border border-white/[0.07] bg-[#14161C] px-2 py-0.5">
            dow 0-7
          </span>
          <span className="text-zinc-500 ml-1">or interval syntax: every:15m, every:2h</span>
        </div>
      )}

      {/* Always-visible raw expression input + live preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-start pt-1">
        <div className="lg:col-span-5">
          <label htmlFor={inputId} className="block text-[11px] font-mono text-zinc-400 mb-1">
            Schedule Expression (5-field UTC cron or every:Ns/m/h)
          </label>
          <input
            id={inputId}
            data-testid={inputTestId}
            type="text"
            required
            value={value}
            onChange={(e) => handleRawInputChange(e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={!upcoming.ok}
            aria-describedby={`${idPrefix}-preview`}
            placeholder="0 9 * * * or every:15m"
            className={`w-full h-9 rounded-xl border bg-[#14161C] px-3 text-sm font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
              upcoming.ok
                ? "border-white/10 focus:border-[#9B8CFF]"
                : "border-rose-400/60 focus:border-rose-400"
            }`}
          />
        </div>

        <div
          id={`${idPrefix}-preview`}
          className={`lg:col-span-7 rounded-xl border px-3 py-2 text-[11px] font-mono mt-0 lg:mt-[21px] ${
            upcoming.ok
              ? "border-emerald-400/20 bg-emerald-400/[0.05] text-zinc-200"
              : "border-rose-400/35 bg-rose-950/30 text-rose-200"
          }`}
        >
          {upcoming.ok ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{description}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400 tabular-nums">
                <Clock className="h-3 w-3 shrink-0 text-zinc-500" />
                <span>Next 3 runs:</span>
                {upcoming.runs.map((iso) => (
                  <span
                    key={iso}
                    className="rounded-md border border-white/[0.08] bg-[#0B0C10] px-1.5 py-0.5 text-zinc-200"
                  >
                    {formatRunPreview(iso)}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{description}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
