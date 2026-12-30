import type { OverviewTimeSeriesPoint } from "../../shared/api.js";

export type TimeWindowHours = 6 | 12 | 24;

export type ActivitySeriesKey = "info" | "completed" | "waitingApproval" | "blockedOrError";

export const ACTIVITY_SERIES_ORDER: readonly ActivitySeriesKey[] = [
  "info",
  "completed",
  "waitingApproval",
  "blockedOrError",
];

export interface NormalizedTimeBucket {
  bucket: string;
  timestampMs: number | null;
  info: number;
  completed: number;
  waitingApproval: number;
  blockedOrError: number;
  totalEvents: number;
  isLatest: boolean;
  isMidnightLocal: boolean;
}

export interface StackedSegment {
  key: ActivitySeriesKey;
  value: number;
  y: number;
  height: number;
}

export interface TimeSeriesSummary {
  totalEvents: number;
  activeBuckets: number;
  peakBucket: NormalizedTimeBucket | null;
  peakValue: number;
  seriesTotals: Record<ActivitySeriesKey, number>;
}

const HOUR_MS = 3_600_000;

function floorUtcHourMs(ms: number): number {
  const date = new Date(ms);
  date.setUTCMinutes(0, 0, 0);
  return date.getTime();
}

function deriveInfoCount(point: OverviewTimeSeriesPoint): number {
  return Math.max(
    0,
    point.totalEvents - point.completed - point.waitingApproval - point.blockedOrError,
  );
}

/**
 * Expands sparse hourly telemetry buckets into a contiguous UTC-hour timeline
 * anchored to the latest hour between `nowMs` and the newest bucket.
 */
export function buildContinuousTimeSeries(
  data: OverviewTimeSeriesPoint[],
  windowHours: TimeWindowHours,
  nowMs = Date.now(),
): NormalizedTimeBucket[] {
  if (data.length === 0) {
    return [];
  }

  const mergedByHour = new Map<
    number,
    {
      info: number;
      completed: number;
      waitingApproval: number;
      blockedOrError: number;
      totalEvents: number;
    }
  >();

  let maxDataHourMs: number | null = null;

  for (const point of data) {
    const parsed = new Date(point.bucket).getTime();
    if (Number.isNaN(parsed)) {
      continue;
    }
    const hourMs = floorUtcHourMs(parsed);
    if (maxDataHourMs === null || hourMs > maxDataHourMs) {
      maxDataHourMs = hourMs;
    }
    const existing = mergedByHour.get(hourMs);
    const info = deriveInfoCount(point);
    if (existing) {
      existing.info += info;
      existing.completed += point.completed;
      existing.waitingApproval += point.waitingApproval;
      existing.blockedOrError += point.blockedOrError;
      existing.totalEvents += point.totalEvents;
    } else {
      mergedByHour.set(hourMs, {
        info,
        completed: point.completed,
        waitingApproval: point.waitingApproval,
        blockedOrError: point.blockedOrError,
        totalEvents: point.totalEvents,
      });
    }
  }

  if (maxDataHourMs === null) {
    return data.map((point, index) => ({
      bucket: point.bucket,
      timestampMs: null,
      info: deriveInfoCount(point),
      completed: point.completed,
      waitingApproval: point.waitingApproval,
      blockedOrError: point.blockedOrError,
      totalEvents: point.totalEvents,
      isLatest: index === data.length - 1,
      isMidnightLocal: false,
    }));
  }

  const endMs = Math.max(floorUtcHourMs(nowMs), maxDataHourMs);
  const startMs = endMs - (windowHours - 1) * HOUR_MS;
  const buckets: NormalizedTimeBucket[] = [];

  for (let i = 0; i < windowHours; i++) {
    const ts = startMs + i * HOUR_MS;
    const entry = mergedByHour.get(ts);
    const info = entry?.info ?? 0;
    const completed = entry?.completed ?? 0;
    const waitingApproval = entry?.waitingApproval ?? 0;
    const blockedOrError = entry?.blockedOrError ?? 0;
    const totalEvents = entry?.totalEvents ?? 0;
    buckets.push({
      bucket: new Date(ts).toISOString(),
      timestampMs: ts,
      info,
      completed,
      waitingApproval,
      blockedOrError,
      totalEvents,
      isLatest: i === windowHours - 1,
      isMidnightLocal: new Date(ts).getHours() === 0 && i > 0,
    });
  }

  return buckets;
}

/**
 * Computes evenly spaced, strictly increasing unique integer Y-axis ticks.
 */
export function computeNiceScale(
  maxValue: number,
  targetSteps = 4,
): { niceMax: number; ticks: number[] } {
  const safeMax = Number.isFinite(maxValue) ? Math.max(0, Math.ceil(maxValue)) : 0;

  if (safeMax === 0) {
    return { niceMax: 4, ticks: [0, 1, 2, 3, 4] };
  }

  if (safeMax <= 4) {
    const niceMax = Math.max(2, safeMax);
    const ticks: number[] = [];
    for (let v = 0; v <= niceMax; v++) {
      ticks.push(v);
    }
    return { niceMax, ticks };
  }

  const roughStep = safeMax / Math.max(1, targetSteps);
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalized = roughStep / magnitude;

  let stepMultiplier: number;
  if (normalized <= 1) {
    stepMultiplier = 1;
  } else if (normalized <= 2) {
    stepMultiplier = 2;
  } else if (normalized <= 5) {
    stepMultiplier = 5;
  } else {
    stepMultiplier = 10;
  }

  const step = Math.max(1, Math.round(stepMultiplier * magnitude));
  const niceMax = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= niceMax; v += step) {
    ticks.push(v);
  }

  return { niceMax, ticks };
}

export function getVisibleBucketTotal(
  bucket: NormalizedTimeBucket,
  visibleSeries: Record<ActivitySeriesKey, boolean>,
): number {
  let total = 0;
  for (const key of ACTIVITY_SERIES_ORDER) {
    if (visibleSeries[key]) {
      total += bucket[key];
    }
  }
  return total;
}

/**
 * Computes stacked bar segment coordinates inside `[padTop, padTop + plotHeight]`.
 * Guarantees non-zero segments remain visible while never overflowing above `padTop`
 * or extending below the baseline.
 */
export function computeStackedSegments(
  bucket: NormalizedTimeBucket,
  visibleSeries: Record<ActivitySeriesKey, boolean>,
  niceMax: number,
  padTop: number,
  plotHeight: number,
  gapPx = 1.5,
  minSegmentPx = 4,
): StackedSegment[] {
  if (niceMax <= 0 || plotHeight <= 0) {
    return [];
  }

  const activeItems: Array<{ key: ActivitySeriesKey; value: number }> = [];
  for (const key of ACTIVITY_SERIES_ORDER) {
    if (visibleSeries[key] && bucket[key] > 0) {
      activeItems.push({ key, value: bucket[key] });
    }
  }

  if (activeItems.length === 0) {
    return [];
  }

  const totalGap = gapPx * (activeItems.length - 1);
  const maxBarSpace = Math.max(0, plotHeight - totalGap);
  const rawHeights = activeItems.map((item) => (item.value / niceMax) * plotHeight);

  // Enforce a minimum visible height for small non-zero segments when space allows.
  const effectiveMin =
    activeItems.length * minSegmentPx <= maxBarSpace
      ? minSegmentPx
      : maxBarSpace / activeItems.length;

  const heights = rawHeights.map((h) => Math.max(h, effectiveMin));
  const sumHeights = heights.reduce((acc, h) => acc + h, 0);

  if (sumHeights > maxBarSpace && maxBarSpace > 0) {
    const excess = sumHeights - maxBarSpace;
    const flexibleIndices: number[] = [];
    let flexibleTotal = 0;

    for (let i = 0; i < heights.length; i++) {
      const h = heights[i] ?? 0;
      const surplus = h - effectiveMin;
      if (surplus > 0) {
        flexibleIndices.push(i);
        flexibleTotal += surplus;
      }
    }

    if (flexibleTotal >= excess && flexibleTotal > 0) {
      for (const idx of flexibleIndices) {
        const h = heights[idx] ?? 0;
        const surplus = h - effectiveMin;
        heights[idx] = h - (surplus / flexibleTotal) * excess;
      }
    } else {
      const scale = maxBarSpace / sumHeights;
      for (let i = 0; i < heights.length; i++) {
        heights[i] = (heights[i] ?? 0) * scale;
      }
    }
  }

  const baselineY = padTop + plotHeight;
  let cursorBottom = baselineY;
  const segments: StackedSegment[] = [];

  for (let i = 0; i < activeItems.length; i++) {
    const item = activeItems[i];
    if (!item) continue;
    const segHeight = Math.max(0, heights[i] ?? 0);
    const y = Math.max(padTop, cursorBottom - segHeight);
    const clampedHeight = Math.max(0, cursorBottom - y);
    segments.push({
      key: item.key,
      value: item.value,
      y,
      height: clampedHeight,
    });
    cursorBottom = y - gapPx;
  }

  return segments;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

/**
 * Generates a Fritsch-Carlson monotone cubic spline SVG path and closed area path.
 * Control points are strictly clamped to `[minY, maxY]` so the curve never overshoots
 * below the baseline or above the plot ceiling.
 */
export function buildMonotoneTrendPath(
  points: Array<{ x: number; y: number }>,
  minY: number,
  maxY: number,
): { linePath: string; areaPath: string } {
  if (points.length === 0) {
    return { linePath: "", areaPath: "" };
  }

  const clamped = points.map((p) => ({ x: p.x, y: clamp(p.y, minY, maxY) }));
  const firstPoint = clamped[0];
  const lastPoint = clamped[clamped.length - 1];

  if (!firstPoint || !lastPoint) {
    return { linePath: "", areaPath: "" };
  }

  if (clamped.length === 1) {
    const linePath = `M ${firstPoint.x.toFixed(2)} ${firstPoint.y.toFixed(2)}`;
    return { linePath, areaPath: "" };
  }

  const n = clamped.length;
  const deltas: number[] = [];
  const dxList: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    const p0 = clamped[i];
    const p1 = clamped[i + 1];
    if (!p0 || !p1) continue;
    const dx = p1.x - p0.x;
    dxList.push(dx);
    deltas.push(dx !== 0 ? (p1.y - p0.y) / dx : 0);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = deltas[0] ?? 0;
  tangents[n - 1] = deltas[n - 2] ?? 0;

  for (let i = 1; i < n - 1; i++) {
    const m0 = deltas[i - 1] ?? 0;
    const m1 = deltas[i] ?? 0;
    if (m0 * m1 <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (m0 + m1) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const d = deltas[i] ?? 0;
    if (d === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = (tangents[i] ?? 0) / d;
      const b = (tangents[i + 1] ?? 0) / d;
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        tangents[i] = tau * a * d;
        tangents[i + 1] = tau * b * d;
      }
    }
  }

  const segments: string[] = [`M ${firstPoint.x.toFixed(2)} ${firstPoint.y.toFixed(2)}`];

  for (let i = 0; i < n - 1; i++) {
    const p0 = clamped[i];
    const p1 = clamped[i + 1];
    if (!p0 || !p1) continue;
    const h = (dxList[i] ?? 0) / 3;
    const cp1x = p0.x + h;
    const cp1y = clamp(p0.y + (tangents[i] ?? 0) * h, minY, maxY);
    const cp2x = p1.x - h;
    const cp2y = clamp(p1.y - (tangents[i + 1] ?? 0) * h, minY, maxY);
    segments.push(
      `C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    );
  }

  const linePath = segments.join(" ");
  const areaPath = `${linePath} L ${lastPoint.x.toFixed(2)} ${maxY.toFixed(2)} L ${firstPoint.x.toFixed(2)} ${maxY.toFixed(2)} Z`;

  return { linePath, areaPath };
}

export function summarizeTimeSeries(
  buckets: NormalizedTimeBucket[],
  visibleSeries: Record<ActivitySeriesKey, boolean>,
): TimeSeriesSummary {
  const seriesTotals: Record<ActivitySeriesKey, number> = {
    info: 0,
    completed: 0,
    waitingApproval: 0,
    blockedOrError: 0,
  };

  let totalEvents = 0;
  let activeBuckets = 0;
  let peakBucket: NormalizedTimeBucket | null = null;
  let peakValue = 0;

  for (const bucket of buckets) {
    for (const key of ACTIVITY_SERIES_ORDER) {
      seriesTotals[key] += bucket[key];
    }
    const visibleTotal = getVisibleBucketTotal(bucket, visibleSeries);
    totalEvents += visibleTotal;
    if (visibleTotal > 0) {
      activeBuckets += 1;
    }
    if (visibleTotal > peakValue) {
      peakValue = visibleTotal;
      peakBucket = bucket;
    }
  }

  return {
    totalEvents,
    activeBuckets,
    peakBucket,
    peakValue,
    seriesTotals,
  };
}

export function formatHourLocal(bucket: string): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) {
    return bucket.length > 10 ? bucket.slice(0, 10) : bucket;
  }
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatDateShortLocal(bucket: string): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) {
    return bucket;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatBucketRangeLocal(bucket: string): string {
  const start = new Date(bucket);
  if (Number.isNaN(start.getTime())) {
    return bucket;
  }
  const end = new Date(start.getTime() + HOUR_MS);
  const datePart = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(start);
  const startHour = `${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`;
  const endHour = `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
  return `${datePart}, ${startHour} - ${endHour}`;
}

export function getLocalTimezoneShort(): string {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      timeZoneName: "short",
    }).formatToParts(new Date());
    const tzPart = parts.find((part) => part.type === "timeZoneName");
    return tzPart?.value ?? "Local";
  } catch {
    return "Local";
  }
}
