import { useState } from "react";
import type { OverviewOutcomeByCategory, OverviewTimeSeriesPoint } from "../../shared/api.js";
import type { RepoCategory } from "../../shared/types.js";
import { CATEGORY_LABELS } from "./Layout.js";

interface ActivityTimeSeriesChartProps {
  data: OverviewTimeSeriesPoint[];
}

export function ActivityTimeSeriesChart({ data }: ActivityTimeSeriesChartProps) {
  const [hoveredBucket, setHoveredBucket] = useState<string | null>(null);

  const width = 640;
  const height = 220;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 32;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const maxVal = Math.max(
    1,
    ...data.map((d) => Math.max(d.completed, d.waitingApproval, d.blockedOrError, d.totalEvents)),
  );

  const yTicks = [0, Math.ceil(maxVal / 2), maxVal];
  const slotWidth = data.length > 0 ? plotWidth / data.length : plotWidth;
  const hoveredPoint = data.find((d) => d.bucket === hoveredBucket) ?? null;

  return (
    <section
      data-testid="activity-timeseries-chart"
      className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col justify-between"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Activity Over Time</h3>
          <p className="text-xs text-slate-400">
            Completed vs waiting approval vs blocked or error events
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
            Completed
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
            Waiting
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" />
            Blocked/Error
          </span>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-52 flex items-center justify-center rounded-lg border border-dashed border-slate-800 text-xs font-mono text-slate-500">
          No telemetry buckets recorded yet. Run a Checker scan or approve a task.
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="Activity Over Time Chart"
            className="w-full h-52 overflow-visible"
          >
            {yTicks.map((tick) => {
              const y = padTop + plotHeight - (tick / maxVal) * plotHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#1e293b"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px] font-mono"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {data.map((point, index) => {
              const groupX = padLeft + index * slotWidth;
              const barGroupWidth = Math.min(44, slotWidth * 0.72);
              const barStartX = groupX + (slotWidth - barGroupWidth) / 2;
              const singleBarWidth = Math.max(4, (barGroupWidth - 4) / 3);

              const completedH = (point.completed / maxVal) * plotHeight;
              const waitingH = (point.waitingApproval / maxVal) * plotHeight;
              const blockedH = (point.blockedOrError / maxVal) * plotHeight;

              const isHovered = hoveredBucket === point.bucket;
              const labelText = point.bucket.length > 10 ? point.bucket.slice(-5) : point.bucket;

              return (
                <g key={point.bucket}>
                  <rect
                    x={groupX}
                    y={padTop}
                    width={slotWidth}
                    height={plotHeight}
                    fill={isHovered ? "rgba(56, 189, 248, 0.08)" : "transparent"}
                    rx={4}
                  />
                  <rect
                    x={barStartX}
                    y={padTop + plotHeight - completedH}
                    width={singleBarWidth}
                    height={Math.max(completedH, point.completed > 0 ? 2 : 0)}
                    fill="#34d399"
                    rx={2}
                  />
                  <rect
                    x={barStartX + singleBarWidth + 2}
                    y={padTop + plotHeight - waitingH}
                    width={singleBarWidth}
                    height={Math.max(waitingH, point.waitingApproval > 0 ? 2 : 0)}
                    fill="#fbbf24"
                    rx={2}
                  />
                  <rect
                    x={barStartX + (singleBarWidth + 2) * 2}
                    y={padTop + plotHeight - blockedH}
                    width={singleBarWidth}
                    height={Math.max(blockedH, point.blockedOrError > 0 ? 2 : 0)}
                    fill="#fb7185"
                    rx={2}
                  />
                  <text
                    x={groupX + slotWidth / 2}
                    y={height - 10}
                    textAnchor="middle"
                    className="fill-slate-400 text-[10px] font-mono"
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
                className="flex-1 h-full bg-transparent cursor-pointer focus:outline-none focus:ring-1 focus:ring-cyan-400/60 rounded"
              />
            ))}
          </div>

          {hoveredPoint && (
            <div
              data-testid="timeseries-tooltip"
              className="mt-2 rounded-lg border border-slate-700 bg-slate-950/95 px-3 py-2 text-xs font-mono text-slate-200 flex flex-wrap items-center justify-between gap-3"
            >
              <span className="text-cyan-300 font-semibold">{hoveredPoint.bucket}</span>
              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                <span className="text-emerald-300">Done: {hoveredPoint.completed}</span>
                <span className="text-amber-300">Waiting: {hoveredPoint.waitingApproval}</span>
                <span className="text-rose-300">Blocked/Err: {hoveredPoint.blockedOrError}</span>
                <span className="text-slate-400">Total: {hoveredPoint.totalEvents}</span>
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

  return (
    <section
      data-testid="outcome-category-chart"
      className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col justify-between"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Outcomes by Category & Risk Tier</h3>
          <p className="text-xs text-slate-400">
            Task distribution across Maintainer, Collaborator, and Open Source Contributor
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-300">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
            Done
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
            Waiting
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
            Queued
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" />
            Rejected
          </span>
        </div>
      </div>

      <div className="relative">
        <svg
          viewBox="0 0 560 155"
          role="img"
          aria-label="Outcomes by Category Stacked Bar Chart"
          className="w-full h-40"
        >
          {normalized.map((item, idx) => {
            const rowY = 14 + idx * 46;
            const barLeft = 152;
            const barMaxWidth = 350;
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
                  x={4}
                  y={rowY - 4}
                  width={552}
                  height={36}
                  rx={6}
                  fill={isSelected ? "rgba(56, 189, 248, 0.08)" : "transparent"}
                />
                <text x={12} y={rowY + 18} className="fill-slate-200 text-[12px] font-medium">
                  {CATEGORY_LABELS[item.category]}
                </text>
                <rect
                  x={barLeft}
                  y={rowY + 4}
                  width={barMaxWidth}
                  height={18}
                  rx={4}
                  fill="#0f172a"
                  stroke="#1e293b"
                />
                {doneW > 0 && (
                  <rect x={doneX} y={rowY + 4} width={doneW} height={18} fill="#34d399" rx={2} />
                )}
                {waitW > 0 && (
                  <rect x={waitX} y={rowY + 4} width={waitW} height={18} fill="#fbbf24" rx={2} />
                )}
                {queueW > 0 && (
                  <rect x={queueX} y={rowY + 4} width={queueW} height={18} fill="#38bdf8" rx={2} />
                )}
                {rejW > 0 && (
                  <rect x={rejX} y={rowY + 4} width={rejW} height={18} fill="#fb7185" rx={2} />
                )}
                <text
                  x={barLeft + barMaxWidth + 12}
                  y={rowY + 17}
                  className="fill-slate-300 text-[11px] font-mono tabular-nums"
                >
                  {total}
                </text>
              </g>
            );
          })}
        </svg>

        {normalized.map((item, idx) => {
          const rowTopPct = ((10 + idx * 46) / 155) * 100;
          const rowHeightPct = (36 / 155) * 100;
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
              className="absolute inset-x-0 bg-transparent cursor-pointer rounded focus:outline-none focus:ring-1 focus:ring-cyan-400/60"
            />
          );
        })}
      </div>

      <div className="mt-3 pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 tabular-nums">
            Safe Internal:{" "}
            {activeItem ? activeItem.byRiskTier.safe_internal : totalRiskTiers.safe_internal}
          </span>
          <span className="rounded border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-teal-300 tabular-nums">
            Validated Merge:{" "}
            {activeItem
              ? activeItem.byRiskTier.safe_validated_merge
              : totalRiskTiers.safe_validated_merge}
          </span>
          <span className="rounded border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-orange-300 tabular-nums">
            External Public:{" "}
            {activeItem
              ? activeItem.byRiskTier.external_public_action
              : totalRiskTiers.external_public_action}
          </span>
        </div>
        <span className="text-[11px] text-slate-400">
          {activeItem
            ? `${CATEGORY_LABELS[activeItem.category]} breakdown`
            : "Hover bar for category slice"}
        </span>
      </div>
    </section>
  );
}
