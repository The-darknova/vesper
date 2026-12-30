import { describe, expect, it } from "vitest";
import { computeNextRunAt } from "../../src/server/engine/scheduler.js";
import {
  buildExpressionFromState,
  computeUpcomingRuns,
  describeCronExpression,
  parseExpressionToBuilderState,
} from "../../src/shared/cron-schedule.js";

describe("cron-schedule shared helpers", () => {
  it("round-trips structured schedule expressions through builder state", () => {
    const roundTrips = [
      "every:15m",
      "every:2h",
      "15 * * * *",
      "0 9 * * *",
      "0 9 * * 1-5",
      "30 14 * * 1,3,5",
    ];

    for (const expr of roundTrips) {
      const state = parseExpressionToBuilderState(expr);
      expect(state.mode).not.toBe("custom");
      expect(buildExpressionFromState(state)).toBe(expr);
    }

    expect(parseExpressionToBuilderState("0 */6 * * *").mode).toBe("custom");
  });

  it("describes intervals, crons, and invalid expressions clearly", () => {
    expect(describeCronExpression("every:1m")).toBe("Every minute");
    expect(describeCronExpression("every:15m")).toBe("Every 15 minutes");
    expect(describeCronExpression("every:1h")).toBe("Every hour");
    expect(describeCronExpression("every:6h")).toBe("Every 6 hours");
    expect(describeCronExpression("every:30s")).toBe("Every 30 seconds");

    expect(describeCronExpression("*/10 * * * *")).toBe("Every 10 minutes");
    expect(describeCronExpression("15 */6 * * *")).toBe("Every 6 hours at :15 UTC");
    expect(describeCronExpression("0 * * * *")).toBe("Hourly at :00 UTC");
    expect(describeCronExpression("30 9 * * *")).toBe("Daily at 09:30 UTC");
    expect(describeCronExpression("0 9 * * 1-5")).toBe("Weekdays (Mon-Fri) at 09:00 UTC");
    expect(describeCronExpression("0 10 * * 0,6")).toBe("Weekends (Sat, Sun) at 10:00 UTC");
    expect(describeCronExpression("0 9 * * 1,3,5")).toBe("Weekly on Mon, Wed, Fri at 09:00 UTC");
    expect(describeCronExpression("0 9 1 * *")).toContain("Cron (UTC):");

    expect(describeCronExpression("99 * * * *")).toContain("Invalid minute field");
  });

  it("computes upcoming runs matching backend scheduler computeNextRunAt", () => {
    const base = new Date("2026-12-30T06:00:00.000Z");
    const cases = ["every:15m", "0 * * * *", "0 9 * * 1-5"];

    for (const expr of cases) {
      const upcoming = computeUpcomingRuns(expr, 3, base);
      expect(upcoming.ok).toBe(true);
      if (!upcoming.ok) continue;

      expect(upcoming.runs).toHaveLength(3);
      expect(upcoming.runs[0]).toBe(computeNextRunAt(expr, base));

      for (let i = 1; i < upcoming.runs.length; i++) {
        const prevMs = Date.parse(upcoming.runs[i - 1] ?? "");
        const currMs = Date.parse(upcoming.runs[i] ?? "");
        expect(currMs).toBeGreaterThan(prevMs);
      }
    }

    const bad = computeUpcomingRuns("bad cron", 3, base);
    expect(bad.ok).toBe(false);
  });
});
