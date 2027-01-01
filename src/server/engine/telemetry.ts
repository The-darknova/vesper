import type { DatabaseSync } from "node:sqlite";
import type {
  MatrixCellStatus,
  OverviewOutcomeByCategory,
  OverviewResponse,
  OverviewTimeSeriesPoint,
  SseStateChangedPayload,
} from "../../shared/api.js";
import type { ActivityEvent, RepoCategory, RiskTier } from "../../shared/types.js";
import {
  type CreateActivityEventInput,
  createRepositories,
  type DbRepositories,
} from "../db/repositories.js";

export type TelemetryStreamEvent =
  | { event: "activity"; data: ActivityEvent }
  | { event: "state_changed"; data: SseStateChangedPayload };

export type TelemetryListener = (event: TelemetryStreamEvent) => void;

const ALL_CATEGORIES: readonly RepoCategory[] = ["maintainer", "collaborator", "contributor"];

function emptyRiskTierCounts(): Record<RiskTier, number> {
  return {
    safe_internal: 0,
    safe_validated_merge: 0,
    external_public_action: 0,
  };
}

function toHourBucketIso(timestampIso: string): string {
  const date = new Date(timestampIso);
  if (Number.isNaN(date.getTime())) {
    const fallback = new Date();
    fallback.setUTCMinutes(0, 0, 0);
    return fallback.toISOString();
  }
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
}

export class TelemetryService {
  private readonly subscribers = new Set<TelemetryListener>();
  private readonly shutdownHandlers = new Set<() => void>();
  private readonly repos: DbRepositories;

  constructor(
    private readonly db: DatabaseSync,
    repos?: DbRepositories,
  ) {
    this.repos = repos ?? createRepositories(db);
  }

  subscribe(listener: TelemetryListener): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  getSubscriberCount(): number {
    return this.subscribers.size;
  }

  onShutdown(handler: () => void): () => void {
    this.shutdownHandlers.add(handler);
    return () => {
      this.shutdownHandlers.delete(handler);
    };
  }

  closeStreams(): void {
    const handlers = Array.from(this.shutdownHandlers);
    this.shutdownHandlers.clear();
    for (const handler of handlers) {
      try {
        handler();
      } catch {
        // Ignore shutdown callback errors during process teardown.
      }
    }
  }

  emitActivity(input: CreateActivityEventInput): ActivityEvent {
    const created = this.repos.events.create(input);
    this.broadcast({ event: "activity", data: created });
    return created;
  }

  emitStateChanged(
    entity: SseStateChangedPayload["entity"],
    action: SseStateChangedPayload["action"],
    id?: string,
  ): SseStateChangedPayload {
    const payload: SseStateChangedPayload = {
      entity,
      action,
      ...(id !== undefined ? { id } : {}),
      timestamp: new Date().toISOString(),
    };
    this.broadcast({ event: "state_changed", data: payload });
    return payload;
  }

  buildOverviewResponse(): OverviewResponse {
    const bots = this.repos.bots.list();
    const repositories = this.repos.repos.list();
    const tasks = this.repos.tasks.list();
    const recentEvents = this.repos.events.listRecent(100);

    const activeBotsCount = bots.filter((bot) => bot.status === "running").length;
    const idleBotsCount = bots.filter((bot) => bot.status === "idle").length;
    const errorBotsCount = bots.filter((bot) => bot.status === "error").length;

    const queuedApprovalCount = tasks.filter(
      (task) =>
        task.status === "queued_for_approval" ||
        task.status === "replanning" ||
        task.status === "queued_for_execution",
    ).length;
    const waitingApprovalCount = tasks.filter(
      (task) => task.status === "waiting_for_approval",
    ).length;
    const doneCount = tasks.filter((task) => task.status === "done").length;
    const rejectedCount = tasks.filter((task) => task.status === "rejected").length;

    const policyBlockRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'policy_blocked'")
      .get() as { count: number } | undefined;
    const policyBlocksCount = policyBlockRow?.count ?? 0;

    const avgRow = this.db
      .prepare("SELECT AVG(duration_ms) AS avg_ms FROM activity_events WHERE duration_ms > 0")
      .get() as { avg_ms: number | null } | undefined;
    const meanDurationMs = avgRow?.avg_ms != null ? Math.round(avgRow.avg_ms) : 0;

    const since24h = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const windowEvents = this.repos.events.listSince(since24h, 2000);
    const bucketMap = new Map<string, OverviewTimeSeriesPoint>();

    for (const ev of windowEvents) {
      const bucket = toHourBucketIso(ev.createdAt);
      let point = bucketMap.get(bucket);
      if (!point) {
        point = {
          bucket,
          completed: 0,
          waitingApproval: 0,
          blockedOrError: 0,
          totalEvents: 0,
        };
        bucketMap.set(bucket, point);
      }
      point.totalEvents += 1;
      if (
        ev.status === "success" ||
        ev.eventType === "task_done" ||
        ev.eventType === "task_merged" ||
        ev.eventType === "task_final_executed"
      ) {
        point.completed += 1;
      } else if (ev.eventType === "task_waiting_approval" || ev.eventType === "auditor_failed") {
        point.waitingApproval += 1;
      } else if (ev.eventType === "policy_blocked" || ev.status === "error") {
        point.blockedOrError += 1;
      }
    }

    const timeSeries = Array.from(bucketMap.values()).sort((a, b) =>
      a.bucket.localeCompare(b.bucket),
    );

    const outcomeByCategory: OverviewOutcomeByCategory[] = ALL_CATEGORIES.map((category) => {
      const categoryTasks = tasks.filter((task) => task.category === category);
      const byRiskTier = emptyRiskTierCounts();
      let done = 0;
      let waitingApproval = 0;
      let queued = 0;
      let rejected = 0;

      for (const task of categoryTasks) {
        byRiskTier[task.riskTier] += 1;
        if (task.status === "done") {
          done += 1;
        } else if (task.status === "waiting_for_approval") {
          waitingApproval += 1;
        } else if (task.status === "rejected") {
          rejected += 1;
        } else {
          queued += 1;
        }
      }

      return {
        category,
        done,
        waitingApproval,
        queued,
        rejected,
        byRiskTier,
      };
    });

    const matrixBots = bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      role: bot.role,
    }));
    const matrixRepos = repositories.map((repo) => ({
      id: repo.id,
      slug: `${repo.owner}/${repo.name}`,
      category: repo.category,
    }));

    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const eventsForCell = new Map<string, ActivityEvent[]>();
    for (const ev of windowEvents) {
      if (!ev.botId || !ev.repoId) continue;
      const key = `${ev.botId}:${ev.repoId}`;
      const list = eventsForCell.get(key);
      if (list) {
        list.push(ev);
      } else {
        eventsForCell.set(key, [ev]);
      }
    }

    const cells: OverviewResponse["matrix"]["cells"] = [];
    for (const bot of bots) {
      for (const repo of repositories) {
        const key = `${bot.id}:${repo.id}`;
        const cellEvents = eventsForCell.get(key) ?? [];
        const latestEvent = cellEvents.length > 0 ? cellEvents[cellEvents.length - 1] : undefined;
        const botCurrentTask = bot.currentTaskId ? taskById.get(bot.currentTaskId) : undefined;
        const repoTasksForBot = tasks.filter(
          (task) =>
            task.repoId === repo.id &&
            (task.assignedBotId === bot.id || task.auditorBotId === bot.id),
        );

        let status: MatrixCellStatus = "idle";
        if (bot.status === "running" && botCurrentTask?.repoId === repo.id) {
          status = "running";
        } else if (latestEvent?.eventType === "policy_blocked") {
          status = "blocked";
        } else if (latestEvent?.status === "error") {
          status = "error";
        } else if (latestEvent?.status === "running" && bot.status === "running") {
          status = "running";
        } else if (repoTasksForBot.some((task) => task.status === "waiting_for_approval")) {
          status = "waiting";
        } else if (
          latestEvent?.status === "success" ||
          repoTasksForBot.some((task) => task.status === "done")
        ) {
          status = "done";
        }

        cells.push({
          botId: bot.id,
          repoId: repo.id,
          status,
          lastEventAt: latestEvent?.createdAt ?? null,
          count: cellEvents.length,
        });
      }
    }

    return {
      kpis: {
        activeBotsCount,
        idleBotsCount,
        errorBotsCount,
        totalReposCount: repositories.length,
        queuedApprovalCount,
        waitingApprovalCount,
        doneCount,
        rejectedCount,
        policyBlocksCount,
        meanDurationMs,
      },
      bots,
      timeSeries,
      outcomeByCategory,
      matrix: {
        bots: matrixBots,
        repos: matrixRepos,
        cells,
      },
      recentEvents,
    };
  }

  private broadcast(event: TelemetryStreamEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber delivery errors to keep remaining streams healthy.
      }
    }
  }
}
