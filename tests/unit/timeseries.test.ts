import { describe, expect, it } from "vitest";
import {
  type ActivitySeriesKey,
  buildContinuousTimeSeries,
  buildMonotoneTrendPath,
  computeNiceScale,
  computeStackedSegments,
  summarizeTimeSeries,
} from "../../src/client/lib/timeseries.js";
import type { OverviewTimeSeriesPoint } from "../../src/shared/api.js";

const ALL_VISIBLE: Record<ActivitySeriesKey, boolean> = {
  info: true,
  completed: true,
  waitingApproval: true,
  blockedOrError: true,
};

describe("timeseries helpers", () => {
  it("returns empty array when no data points exist", () => {
    expect(buildContinuousTimeSeries([], 24, Date.parse("2026-12-30T06:00:00.000Z"))).toEqual([]);
  });

  it("expands sparse buckets into continuous 6, 12, and 24 hour windows with derived info", () => {
    const sparse: OverviewTimeSeriesPoint[] = [
      {
        bucket: "2026-12-29T21:00:00.000Z",
        completed: 1,
        waitingApproval: 0,
        blockedOrError: 0,
        totalEvents: 8,
      },
      {
        bucket: "2026-12-29T22:00:00.000Z",
        completed: 0,
        waitingApproval: 1,
        blockedOrError: 1,
        totalEvents: 4,
      },
    ];
    const nowMs = Date.parse("2026-12-30T06:15:00.000Z");

    const w6 = buildContinuousTimeSeries(sparse, 6, nowMs);
    const w12 = buildContinuousTimeSeries(sparse, 12, nowMs);
    const w24 = buildContinuousTimeSeries(sparse, 24, nowMs);

    expect(w6).toHaveLength(6);
    expect(w12).toHaveLength(12);
    expect(w24).toHaveLength(24);
    expect(w24[23]?.bucket).toBe("2026-12-30T06:00:00.000Z");
    expect(w24[23]?.isLatest).toBe(true);
    expect(w24[0]?.bucket).toBe("2026-12-29T07:00:00.000Z");

    const b21 = w12.find((b) => b.bucket === "2026-12-29T21:00:00.000Z");
    const b22 = w12.find((b) => b.bucket === "2026-12-29T22:00:00.000Z");
    const b23 = w12.find((b) => b.bucket === "2026-12-29T23:00:00.000Z");

    expect(b21?.info).toBe(7);
    expect(b21?.completed).toBe(1);
    expect(b22?.info).toBe(2);
    expect(b22?.waitingApproval).toBe(1);
    expect(b22?.blockedOrError).toBe(1);
    expect(b23?.totalEvents).toBe(0);
    expect(b23?.info).toBe(0);
  });

  it("anchors window end to newest bucket when data is newer than nowMs", () => {
    const sparse: OverviewTimeSeriesPoint[] = [
      {
        bucket: "2026-12-30T10:00:00.000Z",
        completed: 2,
        waitingApproval: 0,
        blockedOrError: 0,
        totalEvents: 2,
      },
    ];
    const nowMs = Date.parse("2026-12-30T06:00:00.000Z");
    const buckets = buildContinuousTimeSeries(sparse, 6, nowMs);
    expect(buckets[buckets.length - 1]?.bucket).toBe("2026-12-30T10:00:00.000Z");
    expect(buckets[buckets.length - 1]?.completed).toBe(2);
  });

  it("computes strictly increasing unique integer Y-axis ticks", () => {
    for (const val of [0, 1, 2, 3, 4, 8, 15, 73, 240]) {
      const { niceMax, ticks } = computeNiceScale(val);
      expect(ticks[0]).toBe(0);
      expect(ticks[ticks.length - 1]).toBe(niceMax);
      expect(niceMax).toBeGreaterThanOrEqual(val);
      expect(new Set(ticks).size).toBe(ticks.length);
      for (let i = 1; i < ticks.length; i++) {
        expect(ticks[i]).toBeGreaterThan(ticks[i - 1] ?? -1);
        expect(Number.isInteger(ticks[i])).toBe(true);
      }
    }
    expect(computeNiceScale(1).ticks).toEqual([0, 1, 2]);
    expect(computeNiceScale(3).ticks).toEqual([0, 1, 2, 3]);
  });

  it("keeps stacked segments strictly within plot bounds and respects hidden series", () => {
    const padTop = 22;
    const plotHeight = 160;
    const baseline = padTop + plotHeight;

    const bucket = {
      bucket: "2026-12-29T21:00:00.000Z",
      timestampMs: Date.parse("2026-12-29T21:00:00.000Z"),
      info: 1,
      completed: 1,
      waitingApproval: 1,
      blockedOrError: 1,
      totalEvents: 4,
      isLatest: false,
      isMidnightLocal: false,
    };

    const segments = computeStackedSegments(bucket, ALL_VISIBLE, 4, padTop, plotHeight);
    expect(segments).toHaveLength(4);
    for (const seg of segments) {
      expect(seg.y).toBeGreaterThanOrEqual(padTop - 0.001);
      expect(seg.y + seg.height).toBeLessThanOrEqual(baseline + 0.001);
      expect(seg.height).toBeGreaterThan(0);
    }

    const tinyBucket = {
      ...bucket,
      info: 1,
      completed: 1,
      waitingApproval: 0,
      blockedOrError: 0,
      totalEvents: 2,
    };
    const tinySegs = computeStackedSegments(tinyBucket, ALL_VISIBLE, 100, padTop, plotHeight);
    expect(tinySegs).toHaveLength(2);
    expect((tinySegs[0]?.y ?? 0) + (tinySegs[0]?.height ?? 0)).toBeCloseTo(baseline, 3);
    expect(tinySegs[1]?.y).toBeGreaterThanOrEqual(padTop);

    const filteredSegs = computeStackedSegments(
      bucket,
      { ...ALL_VISIBLE, info: false, blockedOrError: false },
      4,
      padTop,
      plotHeight,
    );
    expect(filteredSegs.map((s) => s.key)).toEqual(["completed", "waitingApproval"]);
  });

  it("clamps monotone trend spline control points inside [minY, maxY]", () => {
    const minY = 22;
    const maxY = 182;
    const points = [
      { x: 50, y: maxY },
      { x: 100, y: maxY },
      { x: 150, y: minY },
      { x: 200, y: maxY },
      { x: 250, y: maxY },
    ];
    const { linePath, areaPath } = buildMonotoneTrendPath(points, minY, maxY);
    expect(linePath.startsWith("M ")).toBe(true);
    expect(areaPath.endsWith("Z")).toBe(true);

    const coords = Array.from(linePath.matchAll(/(-?\d+\.\d+)\s+(-?\d+\.\d+)/g)).map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
    }));
    expect(coords.length).toBeGreaterThan(points.length);
    for (const c of coords) {
      expect(c.y).toBeGreaterThanOrEqual(minY - 0.01);
      expect(c.y).toBeLessThanOrEqual(maxY + 0.01);
    }
  });

  it("summarizes totals, active buckets, and peak based on visible series", () => {
    const buckets = buildContinuousTimeSeries(
      [
        {
          bucket: "2026-12-29T21:00:00.000Z",
          completed: 1,
          waitingApproval: 0,
          blockedOrError: 0,
          totalEvents: 8,
        },
        {
          bucket: "2026-12-29T22:00:00.000Z",
          completed: 3,
          waitingApproval: 1,
          blockedOrError: 0,
          totalEvents: 4,
        },
      ],
      6,
      Date.parse("2026-12-29T22:30:00.000Z"),
    );

    const allSummary = summarizeTimeSeries(buckets, ALL_VISIBLE);
    expect(allSummary.totalEvents).toBe(12);
    expect(allSummary.activeBuckets).toBe(2);
    expect(allSummary.peakValue).toBe(8);
    expect(allSummary.peakBucket?.bucket).toBe("2026-12-29T21:00:00.000Z");
    expect(allSummary.seriesTotals).toEqual({
      info: 7,
      completed: 4,
      waitingApproval: 1,
      blockedOrError: 0,
    });

    const completedOnly = summarizeTimeSeries(buckets, {
      info: false,
      completed: true,
      waitingApproval: false,
      blockedOrError: false,
    });
    expect(completedOnly.totalEvents).toBe(4);
    expect(completedOnly.peakValue).toBe(3);
    expect(completedOnly.peakBucket?.bucket).toBe("2026-12-29T22:00:00.000Z");
  });
});
