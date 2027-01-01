import type { ActivityEvent, AgentBot, KanbanTask, TaskStatus } from "../../shared/types.js";

export interface ActiveTaskTelemetry {
  isWorking: boolean;
  phaseLabel: string;
  bot: AgentBot | null;
  activityText: string;
  elapsedMs: number;
}

export function isTaskActiveStatus(status: TaskStatus): boolean {
  return status === "approved_dispatched" || status === "auditing" || status === "replanning";
}

export function getTaskPhaseLabel(status: TaskStatus): string {
  switch (status) {
    case "approved_dispatched":
      return "Worker executing";
    case "queued_for_execution":
      return "Waiting for execution";
    case "auditing":
      return "Auditor verifying";
    case "replanning":
      return "Orchestrator replanning";
    case "waiting_for_approval":
      return "Awaiting approval";
    case "done":
      return "Completed";
    case "rejected":
      return "Rejected";
    default:
      return "Queued";
  }
}

export function resolveTaskLiveTelemetry(
  task: KanbanTask,
  bots: AgentBot[],
  recentEvents: ActivityEvent[],
  nowMs: number,
): ActiveTaskTelemetry {
  const isWorking = isTaskActiveStatus(task.status);
  const phaseLabel = getTaskPhaseLabel(task.status);

  let matchedBot: AgentBot | null =
    bots.find((bot) => bot.status === "running" && bot.currentTaskId === task.id) ?? null;

  if (!matchedBot && task.status === "auditing" && task.auditorBotId) {
    matchedBot = bots.find((bot) => bot.id === task.auditorBotId) ?? null;
  }

  if (!matchedBot && task.assignedBotId) {
    matchedBot = bots.find((bot) => bot.id === task.assignedBotId) ?? null;
  }

  if (!matchedBot && task.status === "auditing") {
    matchedBot = bots.find((bot) => bot.role === "auditor") ?? null;
  }

  let latestEvent: ActivityEvent | null = null;
  for (const event of recentEvents) {
    if (event.taskId !== task.id) continue;
    if (!latestEvent || event.createdAt > latestEvent.createdAt) {
      latestEvent = event;
    }
  }

  const activityText =
    matchedBot?.status === "running" && matchedBot.currentActivity
      ? matchedBot.currentActivity
      : latestEvent?.message || phaseLabel;

  const updatedMs = Date.parse(task.updatedAt);
  const elapsedMs = Number.isNaN(updatedMs) ? 0 : Math.max(0, nowMs - updatedMs);

  return {
    isWorking,
    phaseLabel,
    bot: matchedBot,
    activityText,
    elapsedMs,
  };
}

/**
 * Returns IDs of tasks whose status changed relative to the previous snapshot.
 * Ignores initial mount when `previousStatuses` is empty.
 */
export function detectMovedTaskIds(
  previousStatuses: ReadonlyMap<string, TaskStatus>,
  tasks: KanbanTask[],
): string[] {
  if (previousStatuses.size === 0) {
    return [];
  }
  const moved: string[] = [];
  for (const task of tasks) {
    const prev = previousStatuses.get(task.id);
    if (prev !== undefined && prev !== task.status) {
      moved.push(task.id);
    }
  }
  return moved;
}
