import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ActivityEvent,
  ActivityEventStatus,
  AgentBot,
  AttributionRule,
  AuditorValidationResult,
  BotRole,
  BotStatus,
  CategoryPolicyConfig,
  CheckerQueueItem,
  CheckerRun,
  CheckerRunStatus,
  CheckerTriggerType,
  CliProvider,
  KanbanTask,
  RepoCategory,
  Repository,
  RiskTier,
  RoutineCategoryFilter,
  ScheduledRoutine,
  SubAgentReport,
  TaskActionType,
  TaskComment,
  TaskSourceType,
  TaskStatus,
  TaskTurn,
  WorkerExecutionResult,
} from "../../shared/types.js";
import { DEFAULT_CATEGORY_POLICIES } from "./seed.js";

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface RepositoryRow {
  id: string;
  url: string;
  owner: string;
  name: string;
  local_path: string | null;
  category: RepoCategory;
  guidelines_summary: string;
  guidelines_inspected?: number;
  managed_checkout?: number;
  attribution_rule: AttributionRule;
  default_branch: string;
  enabled: number;
  last_scanned_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AgentBotRow {
  id: string;
  name: string;
  role: BotRole;
  cli_provider: CliProvider;
  model: string;
  custom_command: string | null;
  custom_prompt?: string;
  status: BotStatus;
  current_task_id: string | null;
  current_activity: string;
  last_heartbeat: string | null;
  idle_since: string;
  created_at: string;
  updated_at: string;
}

interface ScheduledRoutineRow {
  id: string;
  name: string;
  cron_expression: string;
  category_filter: RoutineCategoryFilter;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CheckerRunRow {
  id: string;
  routine_id: string | null;
  trigger_type: CheckerTriggerType;
  status: CheckerRunStatus;
  summary: string;
  queue_snapshot_json: string;
  reports_json: string;
  started_at: string;
  finished_at: string | null;
}

interface KanbanTaskRow {
  id: string;
  repo_id: string;
  checker_run_id: string | null;
  category: RepoCategory;
  source_type: TaskSourceType;
  source_ref: string;
  title: string;
  description: string;
  proposed_action: string;
  action_type: TaskActionType;
  risk_tier: RiskTier;
  status: TaskStatus;
  assigned_bot_id: string | null;
  auditor_bot_id: string | null;
  attribution_verified: number;
  guidelines_checked: number;
  worker_result_json: string | null;
  auditor_result_json: string | null;
  blocking_reasons_json: string;
  comments_json: string;
  turns_json?: string;
  published_url: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface ActivityEventRow {
  id: string;
  bot_id: string | null;
  repo_id: string | null;
  task_id: string | null;
  event_type: string;
  status: ActivityEventStatus;
  message: string;
  duration_ms: number;
  metadata_json: string;
  created_at: string;
}

function mapRepository(row: RepositoryRow): Repository {
  return {
    id: row.id,
    url: row.url,
    owner: row.owner,
    name: row.name,
    localPath: row.local_path,
    category: row.category,
    guidelinesSummary: row.guidelines_summary,
    guidelinesInspected: row.guidelines_inspected === 1,
    managedCheckout: row.managed_checkout === 1,
    attributionRule: row.attribution_rule,
    defaultBranch: row.default_branch,
    enabled: row.enabled === 1,
    lastScannedAt: row.last_scanned_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAgentBot(row: AgentBotRow): AgentBot {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    cliProvider: row.cli_provider,
    model: row.model,
    customCommand: row.custom_command,
    customPrompt: row.custom_prompt ?? "",
    status: row.status,
    currentTaskId: row.current_task_id,
    currentActivity: row.current_activity,
    lastHeartbeat: row.last_heartbeat,
    idleSince: row.idle_since,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRoutine(row: ScheduledRoutineRow): ScheduledRoutine {
  return {
    id: row.id,
    name: row.name,
    cronExpression: row.cron_expression,
    categoryFilter: row.category_filter,
    enabled: row.enabled === 1,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCheckerRun(row: CheckerRunRow): CheckerRun {
  return {
    id: row.id,
    routineId: row.routine_id,
    triggerType: row.trigger_type,
    status: row.status,
    summary: row.summary,
    queueSnapshot: safeJsonParse<CheckerQueueItem[]>(row.queue_snapshot_json, []),
    reports: safeJsonParse<SubAgentReport[]>(row.reports_json, []),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function mapKanbanTask(row: KanbanTaskRow): KanbanTask {
  return {
    id: row.id,
    repoId: row.repo_id,
    checkerRunId: row.checker_run_id,
    category: row.category,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    title: row.title,
    description: row.description,
    proposedAction: row.proposed_action,
    actionType: row.action_type,
    riskTier: row.risk_tier,
    status: row.status,
    assignedBotId: row.assigned_bot_id,
    auditorBotId: row.auditor_bot_id,
    attributionVerified: row.attribution_verified === 1,
    guidelinesChecked: row.guidelines_checked === 1,
    workerResult: safeJsonParse<WorkerExecutionResult | null>(row.worker_result_json, null),
    auditorResult: safeJsonParse<AuditorValidationResult | null>(row.auditor_result_json, null),
    blockingReasons: safeJsonParse<string[]>(row.blocking_reasons_json, []),
    comments: safeJsonParse<TaskComment[]>(row.comments_json, []),
    turns: safeJsonParse<TaskTurn[]>(row.turns_json, []),
    publishedUrl: row.published_url ?? null,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapActivityEvent(row: ActivityEventRow): ActivityEvent {
  return {
    id: row.id,
    botId: row.bot_id,
    repoId: row.repo_id,
    taskId: row.task_id,
    eventType: row.event_type,
    status: row.status,
    message: row.message,
    durationMs: row.duration_ms,
    metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: row.created_at,
  };
}

export interface CreateRepositoryInput {
  id?: string;
  url: string;
  owner: string;
  name: string;
  localPath?: string | null;
  category: RepoCategory;
  guidelinesSummary?: string;
  guidelinesInspected?: boolean;
  managedCheckout?: boolean;
  attributionRule?: AttributionRule;
  defaultBranch?: string;
  enabled?: boolean;
}

export interface UpdateRepositoryInput {
  localPath?: string | null;
  category?: RepoCategory;
  guidelinesSummary?: string;
  guidelinesInspected?: boolean;
  managedCheckout?: boolean;
  attributionRule?: AttributionRule;
  defaultBranch?: string;
  enabled?: boolean;
  lastScannedAt?: string | null;
}

export class RepositoriesRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(filter?: { enabledOnly?: boolean; category?: RepoCategory }): Repository[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter?.enabledOnly) {
      clauses.push("enabled = 1");
    }
    if (filter?.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM repositories ${where} ORDER BY created_at DESC`)
      .all(...params) as unknown as RepositoryRow[];
    return rows.map(mapRepository);
  }

  getById(id: string): Repository | null {
    const row = this.db.prepare("SELECT * FROM repositories WHERE id = ?").get(id) as
      | RepositoryRow
      | undefined;
    return row ? mapRepository(row) : null;
  }

  getByUrl(url: string): Repository | null {
    const row = this.db.prepare("SELECT * FROM repositories WHERE url = ?").get(url) as
      | RepositoryRow
      | undefined;
    return row ? mapRepository(row) : null;
  }

  getBySlug(owner: string, name: string): Repository | null {
    const row = this.db
      .prepare(
        "SELECT * FROM repositories WHERE LOWER(owner) = LOWER(?) AND LOWER(name) = LOWER(?) LIMIT 1",
      )
      .get(owner, name) as RepositoryRow | undefined;
    return row ? mapRepository(row) : null;
  }

  create(input: CreateRepositoryInput): Repository {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO repositories (
          id, url, owner, name, local_path, category, guidelines_summary,
          guidelines_inspected, managed_checkout,
          attribution_rule, default_branch, enabled, last_scanned_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.url,
        input.owner,
        input.name,
        input.localPath ?? null,
        input.category,
        input.guidelinesSummary ?? "",
        input.guidelinesInspected ? 1 : 0,
        input.managedCheckout ? 1 : 0,
        input.attributionRule ?? "require_claim_comment",
        input.defaultBranch ?? "main",
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to fetch newly created repository ${id}`);
    }
    return created;
  }

  update(id: string, patch: UpdateRepositoryInput): Repository | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE repositories
         SET local_path = ?,
             category = ?,
             guidelines_summary = ?,
             guidelines_inspected = ?,
             managed_checkout = ?,
             attribution_rule = ?,
             default_branch = ?,
             enabled = ?,
             last_scanned_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.localPath !== undefined ? patch.localPath : existing.localPath,
        patch.category ?? existing.category,
        patch.guidelinesSummary ?? existing.guidelinesSummary,
        patch.guidelinesInspected !== undefined
          ? patch.guidelinesInspected
            ? 1
            : 0
          : existing.guidelinesInspected
            ? 1
            : 0,
        patch.managedCheckout !== undefined
          ? patch.managedCheckout
            ? 1
            : 0
          : existing.managedCheckout
            ? 1
            : 0,
        patch.attributionRule ?? existing.attributionRule,
        patch.defaultBranch ?? existing.defaultBranch,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.lastScannedAt !== undefined ? patch.lastScannedAt : existing.lastScannedAt,
        now,
        id,
      );
    return this.getById(id);
  }

  delete(id: string): boolean {
    const result = this.db.prepare("DELETE FROM repositories WHERE id = ?").run(id);
    return result.changes > 0;
  }

  /**
   * Returns true if the repository has any task actively executing
   * ('approved_dispatched', 'auditing', or 'replanning').
   */
  hasActiveTaskForRepo(repoId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM kanban_tasks
         WHERE repo_id = ? AND status IN ('approved_dispatched', 'auditing', 'replanning')
         LIMIT 1`,
      )
      .get(repoId) as { found: number } | undefined;
    return row !== undefined;
  }

  /**
   * Returns true if a running or queued checker run currently references this repo in its queue.
   */
  hasRunningCheckerForRepo(repoId: string): boolean {
    const rows = this.db
      .prepare("SELECT queue_snapshot_json FROM checker_runs WHERE status IN ('running', 'queued')")
      .all() as Array<{ queue_snapshot_json: string }>;
    for (const row of rows) {
      const queue = safeJsonParse<CheckerQueueItem[]>(row.queue_snapshot_json, []);
      if (queue.some((item) => item.repoId === repoId)) {
        return true;
      }
    }
    return false;
  }
}

export interface UpdateBotConfigInput {
  cliProvider?: CliProvider;
  model?: string;
  customCommand?: string | null;
  customPrompt?: string;
}

export interface BatchUpdateBotConfigInput extends UpdateBotConfigInput {
  id: string;
}

export class AgentBotsRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(): AgentBot[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_bots ORDER BY created_at ASC, name ASC")
      .all() as unknown as AgentBotRow[];
    return rows.map(mapAgentBot);
  }

  getById(id: string): AgentBot | null {
    const row = this.db.prepare("SELECT * FROM agent_bots WHERE id = ?").get(id) as
      | AgentBotRow
      | undefined;
    return row ? mapAgentBot(row) : null;
  }

  getByName(name: string): AgentBot | null {
    const row = this.db.prepare("SELECT * FROM agent_bots WHERE name = ?").get(name) as
      | AgentBotRow
      | undefined;
    return row ? mapAgentBot(row) : null;
  }

  getByRole(role: BotRole): AgentBot | null {
    const row = this.db
      .prepare("SELECT * FROM agent_bots WHERE role = ? ORDER BY created_at ASC LIMIT 1")
      .get(role) as AgentBotRow | undefined;
    return row ? mapAgentBot(row) : null;
  }

  updateConfig(id: string, patch: UpdateBotConfigInput): AgentBot | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agent_bots
         SET cli_provider = ?,
             model = ?,
             custom_command = ?,
             custom_prompt = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.cliProvider ?? existing.cliProvider,
        patch.model !== undefined ? patch.model : existing.model,
        patch.customCommand !== undefined ? patch.customCommand : existing.customCommand,
        patch.customPrompt !== undefined ? patch.customPrompt : existing.customPrompt,
        now,
        id,
      );
    return this.getById(id);
  }

  batchUpdateConfig(updates: BatchUpdateBotConfigInput[]): AgentBot[] {
    const updated: AgentBot[] = [];
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      for (const entry of updates) {
        const res = this.updateConfig(entry.id, entry);
        if (!res) {
          throw new Error(`Agent bot not found: ${entry.id}`);
        }
        updated.push(res);
      }
      this.db.exec("COMMIT;");
      return updated;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    }
  }

  setRunning(id: string, activity: string, taskId: string | null = null): AgentBot | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agent_bots
         SET status = 'running',
             current_task_id = ?,
             current_activity = ?,
             last_heartbeat = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(taskId, activity, now, now, id);
    return this.getById(id);
  }

  setIdle(id: string, activity = "Idle - awaiting dispatch"): AgentBot | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agent_bots
         SET status = 'idle',
             current_task_id = NULL,
             current_activity = ?,
             last_heartbeat = ?,
             idle_since = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(activity, now, now, now, id);
    return this.getById(id);
  }

  setError(id: string, activity: string, taskId: string | null = null): AgentBot | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agent_bots
         SET status = 'error',
             current_task_id = ?,
             current_activity = ?,
             last_heartbeat = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(taskId, activity, now, now, id);
    return this.getById(id);
  }

  heartbeat(id: string, activity?: string): AgentBot | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agent_bots
         SET current_activity = ?,
             last_heartbeat = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(activity ?? existing.currentActivity, now, now, id);
    return this.getById(id);
  }
}

export interface CreateRoutineInput {
  id?: string;
  name: string;
  cronExpression: string;
  categoryFilter: RoutineCategoryFilter;
  enabled?: boolean;
  nextRunAt?: string | null;
}

export interface UpdateRoutineInput {
  name?: string;
  cronExpression?: string;
  categoryFilter?: RoutineCategoryFilter;
  enabled?: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
}

export class ScheduledRoutinesRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(): ScheduledRoutine[] {
    const rows = this.db
      .prepare("SELECT * FROM scheduled_routines ORDER BY created_at DESC")
      .all() as unknown as ScheduledRoutineRow[];
    return rows.map(mapRoutine);
  }

  listDue(referenceIso: string = new Date().toISOString()): ScheduledRoutine[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduled_routines
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC`,
      )
      .all(referenceIso) as unknown as ScheduledRoutineRow[];
    return rows.map(mapRoutine);
  }

  getById(id: string): ScheduledRoutine | null {
    const row = this.db.prepare("SELECT * FROM scheduled_routines WHERE id = ?").get(id) as
      | ScheduledRoutineRow
      | undefined;
    return row ? mapRoutine(row) : null;
  }

  create(input: CreateRoutineInput): ScheduledRoutine {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO scheduled_routines (
          id, name, cron_expression, category_filter, enabled,
          last_run_at, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.cronExpression,
        input.categoryFilter,
        input.enabled === false ? 0 : 1,
        input.nextRunAt ?? null,
        now,
        now,
      );
    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to fetch newly created routine ${id}`);
    }
    return created;
  }

  update(id: string, patch: UpdateRoutineInput): ScheduledRoutine | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE scheduled_routines
         SET name = ?,
             cron_expression = ?,
             category_filter = ?,
             enabled = ?,
             last_run_at = ?,
             next_run_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.cronExpression ?? existing.cronExpression,
        patch.categoryFilter ?? existing.categoryFilter,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
        patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt,
        now,
        id,
      );
    return this.getById(id);
  }

  delete(id: string): boolean {
    const result = this.db.prepare("DELETE FROM scheduled_routines WHERE id = ?").run(id);
    return result.changes > 0;
  }
}

export interface CreateCheckerRunInput {
  id?: string;
  routineId?: string | null;
  triggerType: CheckerTriggerType;
  status?: CheckerRunStatus;
  summary?: string;
  queueSnapshot?: CheckerQueueItem[];
  reports?: SubAgentReport[];
}

export interface UpdateCheckerRunInput {
  status?: CheckerRunStatus;
  summary?: string;
  queueSnapshot?: CheckerQueueItem[];
  reports?: SubAgentReport[];
  finishedAt?: string | null;
}

export class CheckerRunsRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(limit = 50): CheckerRun[] {
    const rows = this.db
      .prepare("SELECT * FROM checker_runs ORDER BY started_at DESC LIMIT ?")
      .all(limit) as unknown as CheckerRunRow[];
    return rows.map(mapCheckerRun);
  }

  getById(id: string): CheckerRun | null {
    const row = this.db.prepare("SELECT * FROM checker_runs WHERE id = ?").get(id) as
      | CheckerRunRow
      | undefined;
    return row ? mapCheckerRun(row) : null;
  }

  hasRunningCheckerRun(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM checker_runs WHERE status = 'running' LIMIT 1")
      .get() as { found: number } | undefined;
    return row !== undefined;
  }

  createIfNotRunning(input: CreateCheckerRunInput): CheckerRun | null {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const running = this.db
        .prepare("SELECT 1 AS found FROM checker_runs WHERE status = 'running' LIMIT 1")
        .get() as { found: number } | undefined;
      if (running !== undefined) {
        this.db.exec("ROLLBACK;");
        return null;
      }
      const created = this.create(input);
      this.db.exec("COMMIT;");
      return created;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    }
  }

  create(input: CreateCheckerRunInput): CheckerRun {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO checker_runs (
          id, routine_id, trigger_type, status, summary,
          queue_snapshot_json, reports_json, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        input.routineId ?? null,
        input.triggerType,
        input.status ?? "running",
        input.summary ?? "",
        JSON.stringify(input.queueSnapshot ?? []),
        JSON.stringify(input.reports ?? []),
        now,
      );
    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to fetch newly created checker run ${id}`);
    }
    return created;
  }

  update(id: string, patch: UpdateCheckerRunInput): CheckerRun | null {
    const existing = this.getById(id);
    if (!existing) return null;

    this.db
      .prepare(
        `UPDATE checker_runs
         SET status = ?,
             summary = ?,
             queue_snapshot_json = ?,
             reports_json = ?,
             finished_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        patch.summary ?? existing.summary,
        JSON.stringify(patch.queueSnapshot ?? existing.queueSnapshot),
        JSON.stringify(patch.reports ?? existing.reports),
        patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
        id,
      );
    return this.getById(id);
  }
}

export interface CreateKanbanTaskInput {
  id?: string;
  repoId: string;
  checkerRunId?: string | null;
  category: RepoCategory;
  sourceType: TaskSourceType;
  sourceRef: string;
  title: string;
  description: string;
  proposedAction: string;
  actionType: TaskActionType;
  riskTier: RiskTier;
  status?: TaskStatus;
  assignedBotId?: string | null;
  auditorBotId?: string | null;
  attributionVerified?: boolean;
  guidelinesChecked?: boolean;
  blockingReasons?: string[];
  comments?: TaskComment[];
  turns?: TaskTurn[];
}

export interface UpdateKanbanTaskInput {
  title?: string;
  description?: string;
  proposedAction?: string;
  actionType?: TaskActionType;
  riskTier?: RiskTier;
  status?: TaskStatus;
  assignedBotId?: string | null;
  auditorBotId?: string | null;
  attributionVerified?: boolean;
  guidelinesChecked?: boolean;
  workerResult?: WorkerExecutionResult | null;
  auditorResult?: AuditorValidationResult | null;
  blockingReasons?: string[];
  comments?: TaskComment[];
  turns?: TaskTurn[];
  publishedUrl?: string | null;
  revision?: number;
}

export class KanbanTasksRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(filter?: {
    status?: TaskStatus;
    repoId?: string;
    category?: RepoCategory;
    limit?: number;
    offset?: number;
  }): KanbanTask[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.repoId) {
      clauses.push("repo_id = ?");
      params.push(filter.repoId);
    }
    if (filter?.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    let limitClause = "";
    if (typeof filter?.limit === "number" && Number.isFinite(filter.limit) && filter.limit > 0) {
      limitClause = " LIMIT ?";
      params.push(Math.min(1_000, Math.floor(filter.limit)));
      if (
        typeof filter?.offset === "number" &&
        Number.isFinite(filter.offset) &&
        filter.offset >= 0
      ) {
        limitClause += " OFFSET ?";
        params.push(Math.floor(filter.offset));
      }
    }
    const rows = this.db
      .prepare(`SELECT * FROM kanban_tasks ${where} ORDER BY updated_at DESC${limitClause}`)
      .all(...params) as unknown as KanbanTaskRow[];
    return rows.map(mapKanbanTask);
  }

  getById(id: string): KanbanTask | null {
    const row = this.db.prepare("SELECT * FROM kanban_tasks WHERE id = ?").get(id) as
      | KanbanTaskRow
      | undefined;
    return row ? mapKanbanTask(row) : null;
  }

  /**
   * Finds an existing non-terminal task matching (repoId, sourceType, sourceRef, actionType)
   * to prevent duplicate Kanban proposals across repeated checker runs.
   */
  findActiveDuplicate(
    repoId: string,
    sourceType: TaskSourceType,
    sourceRef: string,
    actionType: TaskActionType,
  ): KanbanTask | null {
    const row = this.db
      .prepare(
        `SELECT * FROM kanban_tasks
         WHERE repo_id = ?
           AND source_type = ?
           AND source_ref = ?
           AND action_type = ?
           AND status NOT IN ('done', 'rejected')
         LIMIT 1`,
      )
      .get(repoId, sourceType, sourceRef, actionType) as KanbanTaskRow | undefined;
    return row ? mapKanbanTask(row) : null;
  }

  create(input: CreateKanbanTaskInput): KanbanTask {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO kanban_tasks (
          id, repo_id, checker_run_id, category, source_type, source_ref,
          title, description, proposed_action, action_type, risk_tier, status,
          assigned_bot_id, auditor_bot_id, attribution_verified, guidelines_checked,
          worker_result_json, auditor_result_json, blocking_reasons_json, comments_json,
          turns_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.repoId,
        input.checkerRunId ?? null,
        input.category,
        input.sourceType,
        input.sourceRef,
        input.title,
        input.description,
        input.proposedAction,
        input.actionType,
        input.riskTier,
        input.status ?? "queued_for_approval",
        input.assignedBotId ?? null,
        input.auditorBotId ?? null,
        input.attributionVerified ? 1 : 0,
        input.guidelinesChecked ? 1 : 0,
        JSON.stringify(input.blockingReasons ?? []),
        JSON.stringify(input.comments ?? []),
        JSON.stringify(input.turns ?? []),
        now,
        now,
      );
    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to fetch newly created kanban task ${id}`);
    }
    return created;
  }

  update(id: string, patch: UpdateKanbanTaskInput): KanbanTask | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE kanban_tasks
         SET title = ?,
             description = ?,
             proposed_action = ?,
             action_type = ?,
             risk_tier = ?,
             status = ?,
             assigned_bot_id = ?,
             auditor_bot_id = ?,
             attribution_verified = ?,
             guidelines_checked = ?,
             worker_result_json = ?,
             auditor_result_json = ?,
             blocking_reasons_json = ?,
             comments_json = ?,
             turns_json = ?,
             published_url = ?,
             revision = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.description ?? existing.description,
        patch.proposedAction ?? existing.proposedAction,
        patch.actionType ?? existing.actionType,
        patch.riskTier ?? existing.riskTier,
        patch.status ?? existing.status,
        patch.assignedBotId !== undefined ? patch.assignedBotId : existing.assignedBotId,
        patch.auditorBotId !== undefined ? patch.auditorBotId : existing.auditorBotId,
        patch.attributionVerified !== undefined
          ? patch.attributionVerified
            ? 1
            : 0
          : existing.attributionVerified
            ? 1
            : 0,
        patch.guidelinesChecked !== undefined
          ? patch.guidelinesChecked
            ? 1
            : 0
          : existing.guidelinesChecked
            ? 1
            : 0,
        patch.workerResult !== undefined
          ? patch.workerResult
            ? JSON.stringify(patch.workerResult)
            : null
          : existing.workerResult
            ? JSON.stringify(existing.workerResult)
            : null,
        patch.auditorResult !== undefined
          ? patch.auditorResult
            ? JSON.stringify(patch.auditorResult)
            : null
          : existing.auditorResult
            ? JSON.stringify(existing.auditorResult)
            : null,
        JSON.stringify(patch.blockingReasons ?? existing.blockingReasons),
        JSON.stringify(patch.comments ?? existing.comments),
        JSON.stringify(patch.turns ?? existing.turns),
        patch.publishedUrl !== undefined ? patch.publishedUrl : (existing.publishedUrl ?? null),
        patch.revision ?? existing.revision,
        now,
        id,
      );
    return this.getById(id);
  }

  transitionStatus(
    id: string,
    allowedFromStatuses: TaskStatus[],
    patch: UpdateKanbanTaskInput,
  ): KanbanTask | null {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.getById(id);
      if (!existing || !allowedFromStatuses.includes(existing.status)) {
        this.db.exec("ROLLBACK;");
        return null;
      }
      const updated = this.update(id, patch);
      this.db.exec("COMMIT;");
      return updated;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    }
  }

  appendComment(id: string, author: TaskComment["author"], body: string): KanbanTask | null {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.getById(id);
      if (!existing) {
        this.db.exec("ROLLBACK;");
        return null;
      }

      const comment: TaskComment = {
        id: randomUUID(),
        author,
        body,
        createdAt: new Date().toISOString(),
      };
      const updated = this.update(id, {
        comments: [...existing.comments, comment],
      });
      this.db.exec("COMMIT;");
      return updated;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    }
  }

  appendTurn(
    id: string,
    turn: Omit<TaskTurn, "id" | "turnNumber" | "createdAt"> & { createdAt?: string },
  ): KanbanTask | null {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.getById(id);
      if (!existing) {
        this.db.exec("ROLLBACK;");
        return null;
      }

      const nextTurn: TaskTurn = {
        ...turn,
        id: randomUUID(),
        turnNumber: existing.turns.length + 1,
        createdAt: turn.createdAt ?? new Date().toISOString(),
      };
      const updated = this.update(id, {
        turns: [...existing.turns, nextTurn],
      });
      this.db.exec("COMMIT;");
      return updated;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    }
  }

  delete(id: string): boolean {
    const result = this.db.prepare("DELETE FROM kanban_tasks WHERE id = ?").run(id);
    return result.changes > 0;
  }
}

export interface CreateActivityEventInput {
  id?: string;
  botId?: string | null;
  repoId?: string | null;
  taskId?: string | null;
  eventType: string;
  status: ActivityEventStatus;
  message: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export class ActivityEventsRepository {
  constructor(private readonly db: DatabaseSync) {}

  listRecent(limit = 100): ActivityEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM activity_events ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as ActivityEventRow[];
    return rows.map(mapActivityEvent);
  }

  listSince(sinceIso: string, limit = 1000): ActivityEvent[] {
    // Select the most recent `limit` rows, then order chronologically ascending.
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM activity_events WHERE created_at >= ? ORDER BY created_at DESC LIMIT ?
         ) ORDER BY created_at ASC`,
      )
      .all(sinceIso, limit) as unknown as ActivityEventRow[];
    return rows.map(mapActivityEvent);
  }

  listByRepo(repoId: string, limit = 50): ActivityEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM activity_events WHERE repo_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(repoId, limit) as unknown as ActivityEventRow[];
    return rows.map(mapActivityEvent);
  }

  listByBot(botId: string, limit = 50): ActivityEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM activity_events WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(botId, limit) as unknown as ActivityEventRow[];
    return rows.map(mapActivityEvent);
  }

  create(input: CreateActivityEventInput): ActivityEvent {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO activity_events (
          id, bot_id, repo_id, task_id, event_type, status,
          message, duration_ms, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.botId ?? null,
        input.repoId ?? null,
        input.taskId ?? null,
        input.eventType,
        input.status,
        input.message,
        input.durationMs ?? 0,
        JSON.stringify(input.metadata ?? {}),
        now,
      );
    const row = this.db.prepare("SELECT * FROM activity_events WHERE id = ?").get(id) as
      | ActivityEventRow
      | undefined;
    if (!row) {
      throw new Error(`Failed to fetch newly created activity event ${id}`);
    }
    return mapActivityEvent(row);
  }
}

interface CategoryPolicyRow {
  category: RepoCategory;
  title: string;
  instructions_json: string;
  updated_at: string;
}

function mapCategoryPolicy(row: CategoryPolicyRow): CategoryPolicyConfig {
  const raw = safeJsonParse<unknown>(row.instructions_json, []);
  const instructions = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  return {
    category: row.category,
    title: row.title,
    instructions,
    updatedAt: row.updated_at,
  };
}

export class CategoryPoliciesRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(): CategoryPolicyConfig[] {
    const order = new Map<RepoCategory, number>([
      ["maintainer", 0],
      ["collaborator", 1],
      ["contributor", 2],
    ]);
    const rows = this.db
      .prepare("SELECT * FROM category_policies")
      .all() as unknown as CategoryPolicyRow[];
    return rows
      .map(mapCategoryPolicy)
      .sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99));
  }

  getByCategory(category: RepoCategory): CategoryPolicyConfig | null {
    const row = this.db
      .prepare("SELECT * FROM category_policies WHERE category = ?")
      .get(category) as CategoryPolicyRow | undefined;
    return row ? mapCategoryPolicy(row) : null;
  }

  update(category: RepoCategory, instructions: string[]): CategoryPolicyConfig | null {
    const existing = this.getByCategory(category);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE category_policies
         SET instructions_json = ?,
             updated_at = ?
         WHERE category = ?`,
      )
      .run(JSON.stringify(instructions), now, category);
    return this.getByCategory(category);
  }

  reset(category: RepoCategory): CategoryPolicyConfig | null {
    const seed = DEFAULT_CATEGORY_POLICIES.find((item) => item.category === category);
    if (!seed) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO category_policies (category, title, instructions_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(category) DO UPDATE SET
           title = excluded.title,
           instructions_json = excluded.instructions_json,
           updated_at = excluded.updated_at`,
      )
      .run(seed.category, seed.title, JSON.stringify(seed.instructions), now);
    return this.getByCategory(category);
  }
}

export interface DbRepositories {
  repos: RepositoriesRepository;
  categoryPolicies: CategoryPoliciesRepository;
  bots: AgentBotsRepository;
  routines: ScheduledRoutinesRepository;
  checkerRuns: CheckerRunsRepository;
  tasks: KanbanTasksRepository;
  events: ActivityEventsRepository;
}

export function createRepositories(db: DatabaseSync): DbRepositories {
  return {
    repos: new RepositoriesRepository(db),
    categoryPolicies: new CategoryPoliciesRepository(db),
    bots: new AgentBotsRepository(db),
    routines: new ScheduledRoutinesRepository(db),
    checkerRuns: new CheckerRunsRepository(db),
    tasks: new KanbanTasksRepository(db),
    events: new ActivityEventsRepository(db),
  };
}
