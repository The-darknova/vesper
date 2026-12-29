import { useState } from "react";
import type {
  OverviewKpis,
  OverviewOutcomeByCategory,
  OverviewTimeSeriesPoint,
} from "../../shared/api.js";
import type { RepoCategory } from "../../shared/types.js";
import { CATEGORY_LABELS } from "./Layout.js";

interface ActivityTimeSeriesChartProps {
  data: OverviewTimeSeriesPoint[];
}

function formatBucketLabel(bucket: string): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) {
    return bucket.length > 10 ? bucket.slice(0, 10) : bucket;
  }
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatBucketTooltip(bucket: string): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) {
    return bucket;
  }
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function ActivityTimeSeriesChart({ data }: ActivityTimeSeriesChartProps) {
  const [hoveredBucket, setHoveredBucket] = useState<string | null>(null);

  const width = 660;
  const height = 236;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 20;
  const padBottom = 38;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const maxVal = Math.max(
    1,
    ...data.map((d) => {
      const infoCount = Math.max(
        0,
        d.totalEvents - d.completed - d.waitingApproval - d.blockedOrError,
      );
      return Math.max(d.completed, d.waitingApproval, d.blockedOrError, infoCount);
    }),
  );

  const yTicks = [0, Math.ceil(maxVal / 2), maxVal];
  const slotWidth = data.length > 0 ? plotWidth / data.length : plotWidth;
  const hoveredPoint = data.find((d) => d.bucket === hoveredBucket) ?? null;

  return (
    <section
      data-testid="activity-timeseries-chart"
      className="h-full rounded-3xl bento-card p-5 flex flex-col justify-between gap-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-white">Activity Over Time</h3>
          <p className="text-xs text-zinc-400">
            Hatched capacity tracks with activity, completed, waiting, and blocked or error bursts
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-full border border-white/[0.06] bg-[#0B0C10] px-3 py-1.5 text-[11px] font-mono text-zinc-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#9B8CFF] shadow-[0_0_8px_rgba(155,140,255,0.7)]" />
            Activity
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]" />
            Completed
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]" />
            Waiting
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]" />
            Blocked/Error
          </span>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-56 flex items-center justify-center rounded-2xl border border-dashed border-white/[0.08] hatch-track text-xs font-mono text-zinc-500">
          No telemetry buckets recorded yet. Run a Checker scan or approve a task.
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="Activity Over Time Chart"
            className="w-full h-56 overflow-visible"
          >
            <defs>
              <linearGradient id="ts-grad-info" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#C4B5FD" />
                <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.45" />
              </linearGradient>
              <linearGradient id="ts-grad-done" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#6EE7B7" />
                <stop offset="100%" stopColor="#059669" stopOpacity="0.45" />
              </linearGradient>
              <linearGradient id="ts-grad-wait" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FCD34D" />
                <stop offset="100%" stopColor="#D97706" stopOpacity="0.45" />
              </linearGradient>
              <linearGradient id="ts-grad-err" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FDA4AF" />
                <stop offset="100%" stopColor="#E11D48" stopOpacity="0.45" />
              </linearGradient>
              <pattern
                id="ts-hatch"
                width="8"
                height="8"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="8"
                  stroke="rgba(255,255,255,0.065)"
                  strokeWidth="2"
                />
              </pattern>
            </defs>

            {yTicks.map((tick) => {
              const y = padTop + plotHeight - (tick / maxVal) * plotHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="rgba(255,255,255,0.06)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-zinc-500 text-[10px] font-mono"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {data.map((point, index) => {
              const groupX = padLeft + index * slotWidth;
              const barGroupWidth = Math.min(68, slotWidth * 0.76);
              const barStartX = groupX + (slotWidth - barGroupWidth) / 2;
              const singleBarWidth = Math.max(5, (barGroupWidth - 9) / 4);

              const infoCount = Math.max(
                0,
                point.totalEvents - point.completed - point.waitingApproval - point.blockedOrError,
              );
              const infoH = (infoCount / maxVal) * plotHeight;
              const completedH = (point.completed / maxVal) * plotHeight;
              const waitingH = (point.waitingApproval / maxVal) * plotHeight;
              const blockedH = (point.blockedOrError / maxVal) * plotHeight;

              const isHovered = hoveredBucket === point.bucket;
              const labelText = formatBucketLabel(point.bucket);

              return (
                <g key={point.bucket}>
                  {/* Hatched background track per bucket (Solis/Image 2 inspired) */}
                  <rect
                    x={barStartX - 4}
                    y={padTop}
                    width={barGroupWidth + 8}
                    height={plotHeight}
                    fill={isHovered ? "rgba(155, 140, 255, 0.08)" : "url(#ts-hatch)"}
                    stroke={isHovered ? "rgba(155, 140, 255, 0.3)" : "rgba(255,255,255,0.04)"}
                    rx={8}
                  />
                  <rect
                    x={barStartX}
                    y={padTop + plotHeight - infoH}
                    width={singleBarWidth}
                    height={Math.max(infoH, infoCount > 0 ? 6 : 0)}
                    fill="url(#ts-grad-info)"
                    rx={4}
                  />
                  <rect
                    x={barStartX + singleBarWidth + 3}
                    y={padTop + plotHeight - completedH}
                    width={singleBarWidth}
                    height={Math.max(completedH, point.completed > 0 ? 6 : 0)}
                    fill="url(#ts-grad-done)"
                    rx={4}
                  />
                  <rect
                    x={barStartX + (singleBarWidth + 3) * 2}
                    y={padTop + plotHeight - waitingH}
                    width={singleBarWidth}
                    height={Math.max(waitingH, point.waitingApproval > 0 ? 6 : 0)}
                    fill="url(#ts-grad-wait)"
                    rx={4}
                  />
                  <rect
                    x={barStartX + (singleBarWidth + 3) * 3}
                    y={padTop + plotHeight - blockedH}
                    width={singleBarWidth}
                    height={Math.max(blockedH, point.blockedOrError > 0 ? 6 : 0)}
                    fill="url(#ts-grad-err)"
                    rx={4}
                  />
                  {isHovered && (
                    <rect
                      x={groupX + slotWidth / 2 - 22}
                      y={height - 24}
                      width={44}
                      height={18}
                      rx={9}
                      fill="#ffffff"
                    />
                  )}
                  <text
                    x={groupX + slotWidth / 2}
                    y={height - 11}
                    textAnchor="middle"
                    className={
                      isHovered
                        ? "fill-[#090A0D] text-[10px] font-mono font-bold"
                        : "fill-zinc-400 text-[10px] font-mono"
                    }
                  >
                    {labelText}
                  </text>
                </g>
              );
            })}
          </svg>
          <div
            className="absolute flex"
            style={{
              left: `${(padLeft / width) * 100}%`,
              right: `${(padRight / width) * 100}%`,
              top: `${(padTop / height) * 100}%`,
              bottom: `${(padBottom / height) * 100}%`,
            }}
          >
            {data.map((point) => (
              <button
                key={point.bucket}
                type="button"
                aria-label={`${point.bucket}: ${point.completed} completed, ${point.waitingApproval} waiting, ${point.blockedOrError} blocked or error`}
                onMouseEnter={() => setHoveredBucket(point.bucket)}
                onMouseLeave={() => setHoveredBucket(null)}
                onFocus={() => setHoveredBucket(point.bucket)}
                onBlur={() => setHoveredBucket(null)}
                className="flex-1 h-full bg-transparent cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9B8CFF]/70 rounded-lg"
              />
            ))}
          </div>

          {/* Crisp Solis-style floating white callout tooltip */}
          {hoveredPoint && (
            <div
              data-testid="timeseries-tooltip"
              className="mt-2 rounded-2xl bg-white text-zinc-950 px-4 py-2.5 text-xs font-mono shadow-[0_14px_35px_rgba(0,0,0,0.45)] flex flex-wrap items-center justify-between gap-3"
            >
              <span className="font-bold text-zinc-900">
                {formatBucketTooltip(hoveredPoint.bucket)}
              </span>
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <span className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Done: {hoveredPoint.completed}
                </span>
                <span className="inline-flex items-center gap-1.5 text-amber-700 font-semibold">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  Waiting: {hoveredPoint.waitingApproval}
                </span>
                <span className="inline-flex items-center gap-1.5 text-rose-700 font-semibold">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  Blocked/Err: {hoveredPoint.blockedOrError}
                </span>
                <span className="text-zinc-500">Total: {hoveredPoint.totalEvents}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

interface OutcomeCategoryChartProps {
  data: OverviewOutcomeByCategory[];
}

const ORDERED_CATEGORIES: RepoCategory[] = ["maintainer", "collaborator", "contributor"];

export function OutcomeCategoryChart({ data }: OutcomeCategoryChartProps) {
  const [selectedCategory, setSelectedCategory] = useState<RepoCategory | null>(null);

  const normalized = ORDERED_CATEGORIES.map((category) => {
    const found = data.find((d) => d.category === category);
    return (
      found ?? {
        category,
        done: 0,
        waitingApproval: 0,
        queued: 0,
        rejected: 0,
        byRiskTier: {
          safe_internal: 0,
          safe_validated_merge: 0,
          external_public_action: 0,
        },
      }
    );
  });

  const totals = normalized.map(
    (item) => item.done + item.waitingApproval + item.queued + item.rejected,
  );
  const maxTotal = Math.max(1, ...totals);

  const grandTotals = normalized.reduce(
    (acc, item) => ({
      done: acc.done + item.done,
      waitingApproval: acc.waitingApproval + item.waitingApproval,
      queued: acc.queued + item.queued,
      rejected: acc.rejected + item.rejected,
    }),
    { done: 0, waitingApproval: 0, queued: 0, rejected: 0 },
  );
  const totalTasks =
    grandTotals.done + grandTotals.waitingApproval + grandTotals.queued + grandTotals.rejected;

  const totalRiskTiers = normalized.reduce(
    (acc, item) => ({
      safe_internal: acc.safe_internal + (item.byRiskTier.safe_internal ?? 0),
      safe_validated_merge: acc.safe_validated_merge + (item.byRiskTier.safe_validated_merge ?? 0),
      external_public_action:
        acc.external_public_action + (item.byRiskTier.external_public_action ?? 0),
    }),
    { safe_internal: 0, safe_validated_merge: 0, external_public_action: 0 },
  );

  const activeItem = selectedCategory
    ? (normalized.find((item) => item.category === selectedCategory) ?? null)
    : null;

  // Thick multi-segment donut geometry (Image 2 inspired)
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const donutSegments = [
    { key: "done", value: grandTotals.done, color: "#34D399" },
    { key: "waiting", value: grandTotals.waitingApproval, color: "#FBBF24" },
    { key: "queued", value: grandTotals.queued, color: "#9B8CFF" },
    { key: "rejected", value: grandTotals.rejected, color: "#FB7185" },
  ];
  let donutOffset = 0;

  return (
    <section
      data-testid="outcome-category-chart"
      className="h-full rounded-3xl bento-card p-5 flex flex-col justify-between gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-white">
            Outcomes by Category & Risk Tier
          </h3>
          <p className="text-xs text-zinc-400">Task distribution across repository policies</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[10px] font-mono text-zinc-300">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Done
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-400" />
            Waiting
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[#9B8CFF]" />
            Queued
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-400" />
            Rejected
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
        {/* Donut Ring */}
        <div className="sm:col-span-4 flex items-center justify-center">
          <div className="relative h-32 w-32">
            <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90" aria-hidden="true">
              <circle
                cx="56"
                cy="56"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="12"
              />
              {totalTasks > 0 &&
                donutSegments.map((seg) => {
                  if (seg.value <= 0) return null;
                  const segLength = (seg.value / totalTasks) * circumference;
                  const gap = donutSegments.filter((s) => s.value > 0).length > 1 ? 4 : 0;
                  const dash = Math.max(0, segLength - gap);
                  const currentOffset = donutOffset;
                  donutOffset += segLength;
                  return (
                    <circle
                      key={seg.key}
                      cx="56"
                      cy="56"
                      r={radius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="12"
                      strokeLinecap="round"
                      strokeDasharray={`${dash} ${circumference}`}
                      strokeDashoffset={-currentOffset}
                    />
                  );
                })}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-2xl font-bold font-mono tabular-nums text-white leading-none">
                {totalTasks}
              </span>
              <span className="mt-1 text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                Total
              </span>
            </div>
          </div>
        </div>

        {/* Stacked Category Bars */}
        <div className="sm:col-span-8 relative">
          <svg
            viewBox="0 0 420 144"
            role="img"
            aria-label="Outcomes by Category Stacked Bar Chart"
            className="w-full h-36"
          >
            {normalized.map((item, idx) => {
              const rowY = 10 + idx * 44;
              const barLeft = 148;
              const barMaxWidth = 230;
              const total = item.done + item.waitingApproval + item.queued + item.rejected;

              const doneW = (item.done / maxTotal) * barMaxWidth;
              const waitW = (item.waitingApproval / maxTotal) * barMaxWidth;
              const queueW = (item.queued / maxTotal) * barMaxWidth;
              const rejW = (item.rejected / maxTotal) * barMaxWidth;

              let cursorX = barLeft;
              const doneX = cursorX;
              cursorX += doneW;
              const waitX = cursorX;
              cursorX += waitW;
              const queueX = cursorX;
              cursorX += queueW;
              const rejX = cursorX;

              const isSelected = selectedCategory === item.category;

              return (
                <g key={item.category}>
                  <rect
                    x={2}
                    y={rowY - 4}
                    width={416}
                    height={36}
                    rx={10}
                    fill={isSelected ? "rgba(155, 140, 255, 0.1)" : "rgba(255,255,255,0.015)"}
                  />
                  <text x={12} y={rowY + 18} className="fill-zinc-200 text-[11px] font-medium">
                    {CATEGORY_LABELS[item.category]}
                  </text>
                  <rect
                    x={barLeft}
                    y={rowY + 5}
                    width={barMaxWidth}
                    height={16}
                    rx={8}
                    fill="#0B0C10"
                    stroke="rgba(255,255,255,0.06)"
                  />
                  {doneW > 0 && (
                    <rect x={doneX} y={rowY + 5} width={doneW} height={16} fill="#34D399" rx={6} />
                  )}
                  {waitW > 0 && (
                    <rect x={waitX} y={rowY + 5} width={waitW} height={16} fill="#FBBF24" rx={6} />
                  )}
                  {queueW > 0 && (
                    <rect
                      x={queueX}
                      y={rowY + 5}
                      width={queueW}
                      height={16}
                      fill="#9B8CFF"
                      rx={6}
                    />
                  )}
                  {rejW > 0 && (
                    <rect x={rejX} y={rowY + 5} width={rejW} height={16} fill="#FB7185" rx={6} />
                  )}
                  <text
                    x={barLeft + barMaxWidth + 14}
                    y={rowY + 17}
                    className="fill-zinc-300 text-[11px] font-mono tabular-nums"
                  >
                    {total}
                  </text>
                </g>
              );
            })}
          </svg>

          {normalized.map((item, idx) => {
            const rowTopPct = ((6 + idx * 44) / 144) * 100;
            const rowHeightPct = (36 / 144) * 100;
            const total = item.done + item.waitingApproval + item.queued + item.rejected;
            return (
              <button
                key={item.category}
                type="button"
                aria-label={`${CATEGORY_LABELS[item.category]}: ${total} total tasks`}
                onMouseEnter={() => setSelectedCategory(item.category)}
                onMouseLeave={() => setSelectedCategory(null)}
                onFocus={() => setSelectedCategory(item.category)}
                onBlur={() => setSelectedCategory(null)}
                style={{ top: `${rowTopPct}%`, height: `${rowHeightPct}%` }}
                className="absolute inset-x-0 bg-transparent cursor-pointer rounded-xl focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9B8CFF]/70"
              />
            );
          })}
        </div>
      </div>

      <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 text-emerald-200 tabular-nums">
            Safe Internal:{" "}
            {activeItem ? activeItem.byRiskTier.safe_internal : totalRiskTiers.safe_internal}
          </span>
          <span className="rounded-full border border-teal-400/25 bg-teal-400/10 px-2.5 py-0.5 text-teal-200 tabular-nums">
            Validated Merge:{" "}
            {activeItem
              ? activeItem.byRiskTier.safe_validated_merge
              : totalRiskTiers.safe_validated_merge}
          </span>
          <span className="rounded-full border border-orange-400/25 bg-orange-400/10 px-2.5 py-0.5 text-orange-200 tabular-nums">
            External Public:{" "}
            {activeItem
              ? activeItem.byRiskTier.external_public_action
              : totalRiskTiers.external_public_action}
          </span>
        </div>
        <span className="text-zinc-500">
          {activeItem ? `${CATEGORY_LABELS[activeItem.category]} slice` : "Hover bar to slice"}
        </span>
      </div>
    </section>
  );
}

/* NexusX Participants Arc + Image 2 Segmented Tick Meter */
export function FleetHealthGauge({ kpis }: { kpis: OverviewKpis | null }) {
  const totalBots = kpis ? kpis.activeBotsCount + kpis.idleBotsCount + kpis.errorBotsCount : 0;
  const healthyBots = kpis ? kpis.activeBotsCount + kpis.idleBotsCount : 0;
  const readinessRatio = totalBots > 0 ? healthyBots / totalBots : 1;

  const totalWork = kpis
    ? kpis.doneCount + kpis.waitingApprovalCount + kpis.queuedApprovalCount + kpis.rejectedCount
    : 0;
  const hasTasks = totalWork > 0 && kpis !== null;
  const completionPct = hasTasks ? Math.round((kpis.doneCount / totalWork) * 100) : 0;

  const tickCount = 28;
  const activeTicks = hasTasks ? Math.round((completionPct / 100) * tickCount) : 0;

  return (
    <section
      data-testid="fleet-health-gauge"
      className="h-full rounded-3xl bento-card p-5 flex flex-col justify-between gap-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-white">Fleet Readiness</h3>
          <p className="text-xs text-zinc-400">Bot health arc & completion meter</p>
        </div>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] font-mono text-emerald-200 tabular-nums">
          {Math.round(readinessRatio * 100)}%
        </span>
      </div>

      {/* Semi-circular multi-accent arc gauge */}
      <div className="flex flex-col items-center justify-center py-2">
        <div className="relative w-52 h-28">
          <svg viewBox="0 0 220 120" className="w-full h-full" aria-hidden="true">
            <defs>
              <linearGradient id="gauge-arc-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#34D399" />
                <stop offset="52%" stopColor="#9B8CFF" />
                <stop offset="100%" stopColor="#FBBF24" />
              </linearGradient>
            </defs>
            <path
              d="M 22 108 A 88 88 0 0 1 198 108"
              fill="none"
              stroke="rgba(255,255,255,0.07)"
              strokeWidth="12"
              strokeLinecap="round"
            />
            <path
              d="M 22 108 A 88 88 0 0 1 198 108"
              fill="none"
              stroke="url(#gauge-arc-grad)"
              strokeWidth="12"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${readinessRatio * 100} 100`}
            />
          </svg>
          <div className="absolute inset-x-0 bottom-1 flex flex-col items-center text-center">
            <span className="text-3xl font-bold font-mono tabular-nums text-white leading-none">
              {healthyBots}/{totalBots || 7}
            </span>
            <span className="mt-1 text-[11px] font-mono text-zinc-400">Bots Online</span>
          </div>
        </div>
      </div>

      {/* Segmented tick completion score (Image 2 Invoices meter inspired) */}
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C10] px-3 py-2 flex items-center justify-between">
            <span className="text-zinc-400">Active</span>
            <span className="font-mono font-semibold text-emerald-300 tabular-nums">
              {kpis?.activeBotsCount ?? 0}
            </span>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C10] px-3 py-2 flex items-center justify-between">
            <span className="text-zinc-400">Idle</span>
            <span className="font-mono font-semibold text-zinc-200 tabular-nums">
              {kpis?.idleBotsCount ?? 0}
            </span>
          </div>
        </div>
        <div className="rounded-2xl bento-card-inner p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-400 font-medium">Completion Meter</span>
            <span className="font-mono font-semibold text-white tabular-nums">
              {hasTasks ? `${completionPct}%` : "--"}
            </span>
          </div>
          <div className="flex items-center gap-[3px]" aria-hidden="true">
            {Array.from({ length: tickCount }).map((_, idx) => {
              const isLit = idx < activeTicks;
              const colorClass = isLit
                ? idx < tickCount * 0.45
                  ? "bg-emerald-400"
                  : idx < tickCount * 0.8
                    ? "bg-[#9B8CFF]"
                    : "bg-amber-400"
                : "bg-white/[0.08]";
              return (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: static visual tick marks
                  key={idx}
                  className={`h-4 flex-1 rounded-full transition-colors ${colorClass}`}
                />
              );
            })}
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500 tabular-nums">
            <span>{hasTasks ? `${kpis?.doneCount ?? 0} done` : "Awaiting first task"}</span>
            {hasTasks && (
              <>
                <span>{kpis?.waitingApprovalCount ?? 0} waiting</span>
                <span>{kpis?.queuedApprovalCount ?? 0} queued</span>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
