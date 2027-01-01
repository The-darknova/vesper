import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  OverviewKpis,
  OverviewOutcomeByCategory,
  OverviewTimeSeriesPoint,
} from "../../shared/api.js";
import type { RepoCategory } from "../../shared/types.js";
import {
  ACTIVITY_SERIES_ORDER,
  type ActivitySeriesKey,
  buildContinuousTimeSeries,
  buildMonotoneTrendPath,
  computeNiceScale,
  computeStackedSegments,
  formatBucketRangeLocal,
  formatDateShortLocal,
  formatHourLocal,
  getLocalTimezoneShort,
  getVisibleBucketTotal,
  summarizeTimeSeries,
  type TimeWindowHours,
} from "../lib/timeseries.js";
import { CATEGORY_LABELS } from "./Layout.js";

interface ActivityTimeSeriesChartProps {
  data: OverviewTimeSeriesPoint[];
}

interface SeriesMeta {
  key: ActivitySeriesKey;
  label: string;
  shortLabel: string;
  dotClass: string;
  textClass: string;
  gradSuffix: string;
  startColor: string;
  endColor: string;
}

const SERIES_META: Record<ActivitySeriesKey, SeriesMeta> = {
  info: {
    key: "info",
    label: "Info",
    shortLabel: "Info",
    dotClass: "bg-[#9B8CFF] shadow-[0_0_8px_rgba(155,140,255,0.65)]",
    textClass: "text-[#CFC7FF]",
    gradSuffix: "info",
    startColor: "#C4B5FD",
    endColor: "#7C3AED",
  },
  completed: {
    key: "completed",
    label: "Completed",
    shortLabel: "Done",
    dotClass: "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]",
    textClass: "text-emerald-300",
    gradSuffix: "done",
    startColor: "#6EE7B7",
    endColor: "#059669",
  },
  waitingApproval: {
    key: "waitingApproval",
    label: "Waiting",
    shortLabel: "Waiting",
    dotClass: "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]",
    textClass: "text-amber-300",
    gradSuffix: "wait",
    startColor: "#FCD34D",
    endColor: "#D97706",
  },
  blockedOrError: {
    key: "blockedOrError",
    label: "Blocked/Error",
    shortLabel: "Blocked/Err",
    dotClass: "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.65)]",
    textClass: "text-rose-300",
    gradSuffix: "err",
    startColor: "#FDA4AF",
    endColor: "#E11D48",
  },
};

const TIME_WINDOWS: readonly TimeWindowHours[] = [6, 12, 24];

export function ActivityTimeSeriesChart({ data }: ActivityTimeSeriesChartProps) {
  const reactId = useId();
  const idPrefix = `ts-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const figureRef = useRef<HTMLElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const bucketRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [chartWidth, setChartWidth] = useState(680);
  const [windowHours, setWindowHours] = useState<TimeWindowHours>(24);
  const [visibleSeries, setVisibleSeries] = useState<Record<ActivitySeriesKey, boolean>>({
    info: true,
    completed: true,
    waitingApproval: true,
    blockedOrError: true,
  });
  const [hoveredBucket, setHoveredBucket] = useState<string | null>(null);
  const [pinnedBucket, setPinnedBucket] = useState<string | null>(null);

  useEffect(() => {
    const el = figureRef.current;
    if (!el) return;
    const measure = () => {
      const nextWidth = Math.max(320, Math.round(el.getBoundingClientRect().width));
      setChartWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const buckets = useMemo(() => buildContinuousTimeSeries(data, windowHours), [data, windowHours]);

  const summary = useMemo(
    () => summarizeTimeSeries(buckets, visibleSeries),
    [buckets, visibleSeries],
  );

  const localTz = useMemo(() => getLocalTimezoneShort(), []);

  const { niceMax, ticks: yTicks } = useMemo(
    () => computeNiceScale(summary.peakValue, 4),
    [summary.peakValue],
  );

  const width = chartWidth;
  const height = 224;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 26;
  const padBottom = 36;
  const plotWidth = Math.max(1, width - padLeft - padRight);
  const plotHeight = Math.max(1, height - padTop - padBottom);
  const baselineY = padTop + plotHeight;

  const slotWidth = buckets.length > 0 ? plotWidth / buckets.length : plotWidth;
  const activeBucketKey = hoveredBucket ?? pinnedBucket;
  const activeIndex =
    activeBucketKey !== null ? buckets.findIndex((b) => b.bucket === activeBucketKey) : -1;
  const activePoint = activeIndex >= 0 ? (buckets[activeIndex] ?? null) : null;
  const isPinnedActive = activePoint !== null && pinnedBucket === activePoint.bucket;

  const trendPoints = useMemo(() => {
    return buckets.map((bucket, index) => {
      const visibleTotal = getVisibleBucketTotal(bucket, visibleSeries);
      const x = padLeft + index * slotWidth + slotWidth / 2;
      const y = baselineY - (visibleTotal / niceMax) * plotHeight;
      return { x, y, total: visibleTotal };
    });
  }, [buckets, visibleSeries, niceMax, slotWidth, baselineY, plotHeight]);

  const { linePath, areaPath } = useMemo(
    () => buildMonotoneTrendPath(trendPoints, padTop, baselineY),
    [trendPoints, baselineY],
  );

  const tickStride = windowHours === 6 ? 1 : windowHours === 12 ? 2 : 4;
  const peakIndex = summary.peakBucket
    ? buckets.findIndex((b) => b.bucket === summary.peakBucket?.bucket)
    : -1;
  const barRadius = windowHours === 24 ? 3.5 : 5;
  const barWidth = Math.max(
    6,
    Math.min(28, slotWidth * (windowHours === 24 ? 0.54 : windowHours === 12 ? 0.42 : 0.3)),
  );
  const trackWidth = Math.min(slotWidth - 3, barWidth + (windowHours === 24 ? 6 : 12));

  const nonEmptyBuckets = useMemo(() => buckets.filter((b) => b.totalEvents > 0), [buckets]);

  const activeCenterPct =
    activeIndex >= 0 && buckets.length > 0
      ? ((padLeft + activeIndex * slotWidth + slotWidth / 2) / width) * 100
      : 50;
  const tooltipAlignStyle =
    activeCenterPct < 24
      ? { left: `${activeCenterPct}%`, transform: "translateX(0%)" }
      : activeCenterPct > 76
        ? { left: `${activeCenterPct}%`, transform: "translateX(-100%)" }
        : { left: `${activeCenterPct}%`, transform: "translateX(-50%)" };

  function handleOverlayPointerMove(clientX: number): void {
    const el = overlayRef.current;
    if (!el || buckets.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const index = Math.max(0, Math.min(buckets.length - 1, Math.floor(ratio * buckets.length)));
    const target = buckets[index];
    if (target) {
      setHoveredBucket((prev) => (prev === target.bucket ? prev : target.bucket));
    }
  }

  function handleWindowChange(next: TimeWindowHours): void {
    setWindowHours(next);
    setHoveredBucket(null);
    setPinnedBucket(null);
  }

  function handleToggleSeries(key: ActivitySeriesKey): void {
    setVisibleSeries((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  function handleBucketKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      const next = Math.min(buckets.length - 1, index + 1);
      bucketRefs.current[next]?.focus();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      bucketRefs.current[prev]?.focus();
    } else if (event.key === "Escape") {
      setHoveredBucket(null);
      setPinnedBucket(null);
    }
  }

  function handleContainerKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape" && (hoveredBucket !== null || pinnedBucket !== null)) {
      setHoveredBucket(null);
      setPinnedBucket(null);
    }
  }

  return (
    <section
      data-testid="activity-timeseries-chart"
      aria-label="Activity Over Time"
      onKeyDown={handleContainerKeyDown}
      className="h-full rounded-3xl bento-card p-5 flex flex-col justify-between gap-3"
    >
      {/* Header + Window Switcher (native radios so bucket buttons remain first buttons) */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-white">Activity Over Time</h3>
          <p className="text-xs text-zinc-400">
            Continuous {windowHours}h event volume with stacked status breakdown and trend overlay
          </p>
        </div>

        <fieldset className="inline-flex items-center rounded-full border border-white/[0.08] bg-[#0B0C10] p-0.5 text-[11px] font-mono">
          <legend className="sr-only">Time window</legend>
          {TIME_WINDOWS.map((hours) => (
            <label
              key={hours}
              className="cursor-pointer select-none rounded-full px-2.5 py-1 text-zinc-400 transition-colors hover:text-zinc-200 has-[:checked]:bg-white/12 has-[:checked]:text-white has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-[#9B8CFF]/80"
            >
              <input
                type="radio"
                name={`${idPrefix}-window`}
                value={hours}
                checked={windowHours === hours}
                onChange={() => handleWindowChange(hours)}
                className="sr-only"
              />
              {hours}H
            </label>
          ))}
        </fieldset>
      </div>

      {/* Interactive Series Filter Legend (native checkboxes) */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        {ACTIVITY_SERIES_ORDER.map((key) => {
          const meta = SERIES_META[key];
          const checked = visibleSeries[key];
          const count = summary.seriesTotals[key];
          return (
            <label
              key={key}
              className={`cursor-pointer select-none inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-all has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-[#9B8CFF]/80 ${
                checked
                  ? "border-white/[0.1] bg-[#0B0C10] text-zinc-200 hover:border-white/20"
                  : "border-white/[0.05] bg-transparent text-zinc-500 opacity-60 hover:opacity-85"
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => handleToggleSeries(key)}
                className="sr-only"
              />
              <span
                className={`h-2 w-2 rounded-full transition-opacity ${meta.dotClass} ${
                  checked ? "opacity-100" : "opacity-35 shadow-none"
                }`}
              />
              <span>{meta.label}</span>
              <span className="tabular-nums text-zinc-400">{count}</span>
            </label>
          );
        })}
      </div>

      {buckets.length === 0 ? (
        <div className="h-56 flex items-center justify-center rounded-2xl border border-dashed border-white/[0.08] hatch-track text-xs font-mono text-zinc-500">
          No telemetry buckets recorded yet. Run a Checker scan or approve a task.
        </div>
      ) : (
        <figure ref={figureRef} className="relative m-0 w-full">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            width="100%"
            height={height}
            role="img"
            aria-label={`Activity Over Time chart covering ${windowHours} hours with ${summary.totalEvents} visible events`}
            className="block w-full overflow-visible"
            style={{ height: `${height}px` }}
          >
            <defs>
              {ACTIVITY_SERIES_ORDER.map((key) => {
                const meta = SERIES_META[key];
                return (
                  <linearGradient
                    key={key}
                    id={`${idPrefix}-grad-${meta.gradSuffix}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={meta.startColor} />
                    <stop offset="100%" stopColor={meta.endColor} stopOpacity="0.65" />
                  </linearGradient>
                );
              })}
              <linearGradient id={`${idPrefix}-area-grad`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#9B8CFF" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#9B8CFF" stopOpacity="0" />
              </linearGradient>
              <pattern
                id={`${idPrefix}-hatch`}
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
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="1.5"
                />
              </pattern>
              <clipPath id={`${idPrefix}-plot-clip`}>
                <path
                  d={`M ${padLeft} ${padTop} H ${padLeft + plotWidth} V ${baselineY} H ${padLeft} Z`}
                />
              </clipPath>
            </defs>

            {/* Horizontal gridlines & Y-axis ticks */}
            {yTicks.map((tick) => {
              const y = baselineY - (tick / niceMax) * plotHeight;
              const isBaseline = tick === 0;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke={isBaseline ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.06)"}
                    strokeDasharray={isBaseline ? undefined : "3 4"}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-zinc-500 text-[10px] font-mono tabular-nums"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}

            {/* Day boundary divider at local midnight */}
            {buckets.map((bucket, index) => {
              if (!bucket.isMidnightLocal) return null;
              const boundaryX = padLeft + index * slotWidth;
              return (
                <g key={`day-${bucket.bucket}`}>
                  <line
                    x1={boundaryX}
                    y1={padTop - 8}
                    x2={boundaryX}
                    y2={baselineY}
                    stroke="rgba(155,140,255,0.22)"
                    strokeDasharray="2 3"
                  />
                  <text
                    x={boundaryX + 4}
                    y={padTop - 10}
                    className="fill-[#B7ADFF] text-[9px] font-mono"
                  >
                    {formatDateShortLocal(bucket.bucket)}
                  </text>
                </g>
              );
            })}

            {/* Trend area sheen (clamped inside plot bounds) */}
            {areaPath && (
              <path
                d={areaPath}
                fill={`url(#${idPrefix}-area-grad)`}
                clipPath={`url(#${idPrefix}-plot-clip)`}
                className="pointer-events-none"
              />
            )}

            {/* Hatched capacity tracks & stacked bars */}
            {buckets.map((bucket, index) => {
              const centerX = padLeft + index * slotWidth + slotWidth / 2;
              const trackX = centerX - trackWidth / 2;
              const barX = centerX - barWidth / 2;
              const visibleTotal = getVisibleBucketTotal(bucket, visibleSeries);
              const isActive = activeIndex === index;
              const isEmpty = visibleTotal === 0;
              const segments = computeStackedSegments(
                bucket,
                visibleSeries,
                niceMax,
                padTop,
                plotHeight,
                1.5,
                4,
              );

              return (
                <g key={bucket.bucket}>
                  <rect
                    x={trackX}
                    y={padTop}
                    width={trackWidth}
                    height={plotHeight}
                    rx={barRadius + 2}
                    fill={isActive ? "rgba(155,140,255,0.10)" : `url(#${idPrefix}-hatch)`}
                    stroke={isActive ? "rgba(155,140,255,0.45)" : "rgba(255,255,255,0.035)"}
                    opacity={isActive ? 1 : isEmpty ? 0.42 : 0.9}
                    className="transition-opacity duration-150 motion-reduce:transition-none"
                  />

                  {isActive && (
                    <line
                      x1={centerX}
                      y1={padTop}
                      x2={centerX}
                      y2={baselineY}
                      stroke="rgba(196,181,253,0.35)"
                      strokeDasharray="2 3"
                    />
                  )}

                  {segments.map((seg) => (
                    <rect
                      key={seg.key}
                      x={barX}
                      y={seg.y}
                      width={barWidth}
                      height={seg.height}
                      rx={barRadius}
                      fill={`url(#${idPrefix}-grad-${SERIES_META[seg.key].gradSuffix})`}
                      className="transition-[y,height] duration-200 ease-out motion-reduce:transition-none"
                    />
                  ))}
                </g>
              );
            })}

            {/* Monotone cubic volume trend spline */}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="rgba(226,220,255,0.58)"
                strokeWidth="1.5"
                strokeLinecap="round"
                clipPath={`url(#${idPrefix}-plot-clip)`}
                className="pointer-events-none"
              />
            )}

            {/* Idle peak badge */}
            {activeIndex < 0 &&
              peakIndex >= 0 &&
              summary.peakValue > 0 &&
              trendPoints[peakIndex] && (
                <g className="pointer-events-none">
                  <text
                    x={trendPoints[peakIndex].x}
                    y={Math.max(12, trendPoints[peakIndex].y - 8)}
                    textAnchor="middle"
                    className="fill-zinc-300 text-[9px] font-mono tabular-nums font-semibold"
                  >
                    Peak {summary.peakValue}
                  </text>
                </g>
              )}

            {/* Active point indicator ring */}
            {activeIndex >= 0 && trendPoints[activeIndex] && (
              <g className="pointer-events-none">
                <circle
                  cx={trendPoints[activeIndex].x}
                  cy={trendPoints[activeIndex].y}
                  r={6.5}
                  fill="rgba(155,140,255,0.28)"
                />
                <circle
                  cx={trendPoints[activeIndex].x}
                  cy={trendPoints[activeIndex].y}
                  r={3.5}
                  fill="#ffffff"
                  stroke="#7C3AED"
                  strokeWidth={1.5}
                />
              </g>
            )}

            {/* Collision-free X-axis labels */}
            {buckets.map((bucket, index) => {
              const centerX = padLeft + index * slotWidth + slotWidth / 2;
              const isActive = activeIndex === index;
              const isRegularTick = index % tickStride === 0 || bucket.isLatest;
              const isNearActive = activeIndex >= 0 && Math.abs(index - activeIndex) <= 1;

              if (!isActive && (!isRegularTick || isNearActive)) {
                return null;
              }

              const labelText =
                bucket.isLatest && !isActive ? "Now" : formatHourLocal(bucket.bucket);

              return (
                <g key={`x-${bucket.bucket}`}>
                  {isActive && (
                    <rect
                      x={centerX - 22}
                      y={height - 23}
                      width={44}
                      height={18}
                      rx={9}
                      fill="#ffffff"
                    />
                  )}
                  <text
                    x={centerX}
                    y={height - 10.5}
                    textAnchor="middle"
                    className={
                      isActive
                        ? "fill-[#090A0D] text-[10px] font-mono font-bold tabular-nums"
                        : bucket.isLatest
                          ? "fill-zinc-300 text-[10px] font-mono font-medium"
                          : "fill-zinc-500 text-[10px] font-mono tabular-nums"
                    }
                  >
                    {labelText}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Interactive overlay hit targets (keyboard navigable, 1:1 aligned to SVG plot box) */}
          <div
            ref={overlayRef}
            onPointerMove={(event) => handleOverlayPointerMove(event.clientX)}
            onPointerLeave={() => setHoveredBucket(null)}
            className="absolute flex"
            style={{
              left: `${padLeft}px`,
              right: `${padRight}px`,
              top: `${padTop}px`,
              bottom: `${padBottom}px`,
            }}
          >
            {buckets.map((point, index) => {
              const visibleTotal = getVisibleBucketTotal(point, visibleSeries);
              return (
                <button
                  key={point.bucket}
                  ref={(el) => {
                    bucketRefs.current[index] = el;
                  }}
                  type="button"
                  data-testid={`timeseries-bucket-${index}`}
                  aria-label={`${formatBucketRangeLocal(point.bucket)}: ${visibleTotal} visible events (${point.info} info, ${point.completed} completed, ${point.waitingApproval} waiting, ${point.blockedOrError} blocked or error)`}
                  onMouseEnter={() => setHoveredBucket(point.bucket)}
                  onFocus={() => setHoveredBucket(point.bucket)}
                  onBlur={() => setHoveredBucket(null)}
                  onClick={() =>
                    setPinnedBucket((prev) => (prev === point.bucket ? null : point.bucket))
                  }
                  onKeyDown={(event) => handleBucketKeyDown(index, event)}
                  className="flex-1 h-full bg-transparent cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9B8CFF]/70 rounded-md"
                />
              );
            })}
          </div>

          {/* Zero-CLS floating obsidian callout tooltip */}
          {activePoint && (
            <div
              data-testid="timeseries-tooltip"
              style={tooltipAlignStyle}
              className="pointer-events-none absolute top-0 z-20 min-w-[248px] rounded-2xl border border-white/15 bg-[#161822]/96 backdrop-blur-md px-3.5 py-2.5 text-[11px] font-mono text-zinc-100 shadow-[0_18px_40px_rgba(0,0,0,0.6)]"
            >
              <div className="flex items-center justify-between gap-3 pb-2 mb-2 border-b border-white/[0.08]">
                <span className="font-semibold text-white whitespace-nowrap">
                  {formatBucketRangeLocal(activePoint.bucket)}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {isPinnedActive && (
                    <span className="rounded-full border border-[#9B8CFF]/40 bg-[#9B8CFF]/15 px-1.5 py-0.5 text-[9px] uppercase text-[#DAD3FF]">
                      Pinned
                    </span>
                  )}
                  <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10px] tabular-nums text-zinc-200">
                    {activePoint.totalEvents}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 tabular-nums">
                {ACTIVITY_SERIES_ORDER.map((key) => {
                  const meta = SERIES_META[key];
                  const val = activePoint[key];
                  return (
                    <div
                      key={key}
                      className={`flex items-center justify-between gap-2 ${
                        val > 0 ? "text-zinc-100" : "text-zinc-500"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${meta.dotClass} ${
                            val > 0 ? "opacity-100" : "opacity-40 shadow-none"
                          }`}
                        />
                        {meta.shortLabel}
                      </span>
                      <span className={val > 0 ? `font-semibold ${meta.textClass}` : ""}>
                        {val}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Accessible semantic data table alternative wrapped so Gecko hides caption */}
          <div className="sr-only">
            <table>
              <caption>Activity over time ({windowHours} hour window)</caption>
              <thead>
                <tr>
                  <th scope="col">Hour</th>
                  <th scope="col">Total</th>
                  <th scope="col">Info</th>
                  <th scope="col">Completed</th>
                  <th scope="col">Waiting</th>
                  <th scope="col">Blocked/Error</th>
                </tr>
              </thead>
              <tbody>
                {nonEmptyBuckets.map((b) => (
                  <tr key={b.bucket}>
                    <td>{formatBucketRangeLocal(b.bucket)}</td>
                    <td>{b.totalEvents}</td>
                    <td>{b.info}</td>
                    <td>{b.completed}</td>
                    <td>{b.waitingApproval}</td>
                    <td>{b.blockedOrError}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </figure>
      )}

      {/* Summary Footer Strip */}
      <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2.5 py-0.5 text-zinc-200">
            Total: {summary.totalEvents}
          </span>
          {summary.peakBucket && summary.peakValue > 0 && (
            <span className="rounded-full border border-[#9B8CFF]/25 bg-[#9B8CFF]/10 px-2.5 py-0.5 text-[#DAD3FF]">
              Peak: {summary.peakValue} @ {formatHourLocal(summary.peakBucket.bucket)}
            </span>
          )}
          <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2.5 py-0.5 text-zinc-400">
            Active: {summary.activeBuckets}/{buckets.length || windowHours}h
          </span>
        </div>
        <span className="text-zinc-500">Local ({localTz}) - Hover or arrow keys</span>
      </div>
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
  const reactId = useId();
  const gradId = `gauge-arc-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const totalBots = kpis ? kpis.activeBotsCount + kpis.idleBotsCount + kpis.errorBotsCount : 0;
  const healthyBots = kpis ? kpis.activeBotsCount + kpis.idleBotsCount : 0;
  const hasFleetData = kpis !== null && totalBots > 0;
  const readinessRatio = hasFleetData ? healthyBots / totalBots : 0;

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
          {hasFleetData ? `${Math.round(readinessRatio * 100)}%` : "--"}
        </span>
      </div>

      {/* Semi-circular multi-accent arc gauge */}
      <div className="flex flex-col items-center justify-center py-2">
        <div className="relative w-52 h-28">
          <svg viewBox="0 0 220 120" className="w-full h-full" aria-hidden="true">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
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
              stroke={`url(#${gradId})`}
              strokeWidth="12"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${readinessRatio * 100} 100`}
            />
          </svg>
          <div className="absolute inset-x-0 bottom-1 flex flex-col items-center text-center">
            <span className="text-3xl font-bold font-mono tabular-nums text-white leading-none">
              {hasFleetData ? `${healthyBots}/${totalBots}` : "--"}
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
