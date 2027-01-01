import { describe, expect, it } from "vitest";
import {
  detectMovedTaskIds,
  getTaskPhaseLabel,
  isTaskActiveStatus,
  resolveTaskLiveTelemetry,
} from "../../src/client/lib/kanban-live.js";
import type { ActivityEvent, AgentBot, KanbanTask, TaskStatus } from "../../src/shared/types.js";

function makeTask(overrides: Partial<KanbanTask> = {}): KanbanTask {
  return {
    id: "task-1",
    repoId: "repo-1",
    checkerRunId: null,
    category: "maintainer",
    sourceType: "issue",
    sourceRef: "#10",
    title: "Fix flaky test",
    description: "Details",
    proposedAction: "Patch test",
    actionType: "internal_triage",
    riskTier: "safe_internal",
    status: "queued_for_approval",
    assignedBotId: null,
    auditorBotId: null,
    attributionVerified: true,
    guidelinesChecked: true,
    workerResult: null,
    auditorResult: null,
    blockingReasons: [],
    comments: [],
    turns: [],
    revision: 1,
    createdAt: "2026-12-30T05:50:00.000Z",
    updatedAt: "2026-12-30T05:58:00.000Z",
    ...overrides,
  };
}

function makeBot(overrides: Partial<AgentBot> = {}): AgentBot {
  return {
    id: "bot-worker",
    name: "Forge-Implementer",
    role: "implementer",
    cliProvider: "agy",
    model: "",
    customCommand: null,
    customPrompt: "",
    status: "idle",
    currentTaskId: null,
    currentActivity: "Idle",
    lastHeartbeat: null,
    idleSince: "2026-12-30T05:00:00.000Z",
    createdAt: "2026-12-30T05:00:00.000Z",
    updatedAt: "2026-12-30T05:00:00.000Z",
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: "ev-1",
    botId: "bot-worker",
    repoId: "repo-1",
    taskId: "task-1",
    eventType: "worker_progress",
    status: "running",
    message: "Running unit tests",
    durationMs: 0,
    metadata: {},
    createdAt: "2026-12-30T05:59:00.000Z",
    ...overrides,
  };
}

describe("kanban-live helpers", () => {
  it("identifies active statuses and phase labels", () => {
    const active: TaskStatus[] = ["approved_dispatched", "auditing", "replanning"];
    const inactive: TaskStatus[] = [
      "queued_for_approval",
      "waiting_for_approval",
      "done",
      "rejected",
    ];

    for (const s of active) {
      expect(isTaskActiveStatus(s)).toBe(true);
    }
    for (const s of inactive) {
      expect(isTaskActiveStatus(s)).toBe(false);
    }

    expect(getTaskPhaseLabel("approved_dispatched")).toBe("Worker executing");
    expect(getTaskPhaseLabel("auditing")).toBe("Auditor verifying");
    expect(getTaskPhaseLabel("replanning")).toBe("Orchestrator replanning");
    expect(getTaskPhaseLabel("waiting_for_approval")).toBe("Awaiting approval");
    expect(getTaskPhaseLabel("done")).toBe("Completed");
    expect(getTaskPhaseLabel("rejected")).toBe("Rejected");
    expect(getTaskPhaseLabel("queued_for_approval")).toBe("Queued");
  });

  it("prioritizes running bot matching currentTaskId and falls back cleanly", () => {
    const nowMs = Date.parse("2026-12-30T06:00:00.000Z");
    const task = makeTask({
      status: "approved_dispatched",
      assignedBotId: "bot-worker",
      auditorBotId: "bot-auditor",
    });

    const runningBot = makeBot({
      id: "bot-live",
      name: "Probe-E2ETester",
      status: "running",
      currentTaskId: "task-1",
      currentActivity: "Running Playwright verification",
    });
    const assignedBot = makeBot({ id: "bot-worker", status: "idle" });
    const auditorBot = makeBot({ id: "bot-auditor", name: "Sentinel-Auditor", role: "auditor" });

    const liveTelemetry = resolveTaskLiveTelemetry(
      task,
      [assignedBot, auditorBot, runningBot],
      [makeEvent()],
      nowMs,
    );
    expect(liveTelemetry.isWorking).toBe(true);
    expect(liveTelemetry.bot?.id).toBe("bot-live");
    expect(liveTelemetry.activityText).toBe("Running Playwright verification");
    expect(liveTelemetry.elapsedMs).toBe(120_000);

    // Fallback to auditorBotId and latest event message when no bot is currently running.
    const auditTask = makeTask({
      status: "auditing",
      auditorBotId: "bot-auditor",
      assignedBotId: "bot-worker",
    });
    const fallbackTelemetry = resolveTaskLiveTelemetry(
      auditTask,
      [assignedBot, auditorBot],
      [
        makeEvent({ id: "ev-old", message: "Old step", createdAt: "2026-12-30T05:58:10.000Z" }),
        makeEvent({
          id: "ev-new",
          message: "Verifying security checks",
          createdAt: "2026-12-30T05:59:30.000Z",
        }),
      ],
      nowMs,
    );
    expect(fallbackTelemetry.bot?.id).toBe("bot-auditor");
    expect(fallbackTelemetry.activityText).toBe("Verifying security checks");
  });

  it("detects moved task IDs only after initial snapshot", () => {
    const tasks = [
      makeTask({ id: "a", status: "approved_dispatched" }),
      makeTask({ id: "b", status: "queued_for_approval" }),
    ];

    expect(detectMovedTaskIds(new Map(), tasks)).toEqual([]);

    const prev = new Map<string, TaskStatus>([
      ["a", "queued_for_approval"],
      ["b", "queued_for_approval"],
    ]);
    expect(detectMovedTaskIds(prev, tasks)).toEqual(["a"]);
  });
});
