import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDbPath } from "../config/env.js";
import { SCHEMA_SQL } from "./schema.js";
import { seedDefaultBots, seedDefaultCategoryPolicies } from "./seed.js";

export interface RecoveryReport {
  recoveredBots: number;
  recoveredRuns: number;
  recoveredTasks: number;
}

export const SERVER_RESTART_BLOCKING_REASON =
  "SERVER_RESTART_RECOVERY: Task execution was interrupted by a process restart.";

function tightenDbFilePermissions(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.chmodSync(filePath, 0o600);
    }
  } catch {
    // Best-effort permission tightening on non-POSIX or restricted filesystems.
  }
}

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolvedDbPath = resolveDbPath(dbPath);
  if (resolvedDbPath !== ":memory:") {
    const resolvedDir = path.dirname(resolvedDbPath);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(resolvedDbPath);
  if (resolvedDbPath !== ":memory:") {
    tightenDbFilePermissions(resolvedDbPath);
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  if (resolvedDbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    tightenDbFilePermissions(`${resolvedDbPath}-wal`);
    tightenDbFilePermissions(`${resolvedDbPath}-shm`);
  }
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);

  const taskCols = db.prepare("PRAGMA table_info(kanban_tasks)").all() as Array<{ name: string }>;
  if (!taskCols.some((col) => col.name === "published_url")) {
    db.exec("ALTER TABLE kanban_tasks ADD COLUMN published_url TEXT;");
  }

  const repoCols = db.prepare("PRAGMA table_info(repositories)").all() as Array<{ name: string }>;
  if (!repoCols.some((col) => col.name === "guidelines_inspected")) {
    db.exec("ALTER TABLE repositories ADD COLUMN guidelines_inspected INTEGER NOT NULL DEFAULT 0;");
  }
  if (!repoCols.some((col) => col.name === "managed_checkout")) {
    db.exec("ALTER TABLE repositories ADD COLUMN managed_checkout INTEGER NOT NULL DEFAULT 0;");
  }

  const botCols = db.prepare("PRAGMA table_info(agent_bots)").all() as Array<{ name: string }>;
  if (!botCols.some((col) => col.name === "custom_prompt")) {
    db.exec("ALTER TABLE agent_bots ADD COLUMN custom_prompt TEXT NOT NULL DEFAULT '';");
  }

  // Migrate kanban_tasks to support 'queued_for_execution' status and turns_json column.
  const kanbanTableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'kanban_tasks'")
    .get() as { sql?: string } | undefined;
  const needsKanbanRebuild =
    typeof kanbanTableRow?.sql === "string" && !kanbanTableRow.sql.includes("queued_for_execution");

  if (needsKanbanRebuild) {
    const existingCols = new Set(
      (db.prepare("PRAGMA table_info(kanban_tasks)").all() as Array<{ name: string }>).map(
        (col) => col.name,
      ),
    );
    const turnsSelect = existingCols.has("turns_json") ? "turns_json" : "'[]'";
    const publishedSelect = existingCols.has("published_url") ? "published_url" : "NULL";

    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec(`
        CREATE TABLE kanban_tasks_v3 (
          id TEXT PRIMARY KEY,
          repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
          checker_run_id TEXT REFERENCES checker_runs(id) ON DELETE SET NULL,
          category TEXT NOT NULL CHECK (category IN ('maintainer', 'collaborator', 'contributor')),
          source_type TEXT NOT NULL CHECK (source_type IN ('issue', 'pr', 'e2e_finding', 'scheduled_scan')),
          source_ref TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          proposed_action TEXT NOT NULL,
          action_type TEXT NOT NULL CHECK (
            action_type IN (
              'internal_triage',
              'code_review',
              'e2e_verification',
              'conflict_resolution',
              'validated_merge',
              'public_comment',
              'claim_or_attribution',
              'open_pr',
              'iterate_pr',
              'file_issue',
              'reject_pr'
            )
          ),
          risk_tier TEXT NOT NULL CHECK (
            risk_tier IN ('safe_internal', 'safe_validated_merge', 'external_public_action')
          ),
          status TEXT NOT NULL CHECK (
            status IN (
              'queued_for_approval',
              'replanning',
              'queued_for_execution',
              'approved_dispatched',
              'auditing',
              'done',
              'waiting_for_approval',
              'rejected'
            )
          ),
          assigned_bot_id TEXT REFERENCES agent_bots(id) ON DELETE SET NULL,
          auditor_bot_id TEXT REFERENCES agent_bots(id) ON DELETE SET NULL,
          attribution_verified INTEGER NOT NULL DEFAULT 0,
          guidelines_checked INTEGER NOT NULL DEFAULT 0,
          worker_result_json TEXT,
          auditor_result_json TEXT,
          blocking_reasons_json TEXT NOT NULL DEFAULT '[]',
          comments_json TEXT NOT NULL DEFAULT '[]',
          turns_json TEXT NOT NULL DEFAULT '[]',
          published_url TEXT,
          revision INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        INSERT INTO kanban_tasks_v3 (
          id, repo_id, checker_run_id, category, source_type, source_ref,
          title, description, proposed_action, action_type, risk_tier, status,
          assigned_bot_id, auditor_bot_id, attribution_verified, guidelines_checked,
          worker_result_json, auditor_result_json, blocking_reasons_json,
          comments_json, turns_json, published_url, revision, created_at, updated_at
        )
        SELECT
          id, repo_id, checker_run_id, category, source_type, source_ref,
          title, description, proposed_action, action_type, risk_tier, status,
          assigned_bot_id, auditor_bot_id, attribution_verified, guidelines_checked,
          worker_result_json, auditor_result_json, blocking_reasons_json,
          comments_json, ${turnsSelect}, ${publishedSelect}, revision, created_at, updated_at
        FROM kanban_tasks;

        DROP TABLE kanban_tasks;
        ALTER TABLE kanban_tasks_v3 RENAME TO kanban_tasks;
      `);
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction was already aborted by SQLite.
      }
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  } else if (!taskCols.some((col) => col.name === "turns_json")) {
    db.exec("ALTER TABLE kanban_tasks ADD COLUMN turns_json TEXT NOT NULL DEFAULT '[]';");
  }

  // Add performance and integrity indexes idempotently.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_kanban_tasks_repo_id ON kanban_tasks(repo_id);
    CREATE INDEX IF NOT EXISTS idx_kanban_tasks_status ON kanban_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_kanban_tasks_dedup ON kanban_tasks(repo_id, source_type, source_ref, action_type, status);
    CREATE INDEX IF NOT EXISTS idx_activity_events_task_id ON activity_events(task_id);
    CREATE INDEX IF NOT EXISTS idx_kanban_tasks_checker_run_id ON kanban_tasks(checker_run_id);
    CREATE INDEX IF NOT EXISTS idx_checker_runs_started_at ON checker_runs(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scheduled_routines_due ON scheduled_routines(enabled, next_run_at);
  `);

  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_repositories_url ON repositories(url);");
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_repositories_slug ON repositories(LOWER(owner), LOWER(name));",
    );
  } catch {
    // Existing duplicate legacy rows may prevent unique index creation; enforce at app layer too.
  }

  db.exec("PRAGMA user_version = 3;");
}

export interface MaintenanceOptions {
  retentionDays?: number;
  maxActivityEvents?: number;
  maxCheckerRuns?: number;
  maxTerminalTasks?: number;
}

export interface MaintenanceReport {
  prunedEvents: number;
  prunedRuns: number;
  prunedTasks: number;
}

function clampPositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

/**
 * Prunes aged telemetry, checker history, and terminal tasks transactionally,
 * then runs a passive WAL checkpoint.
 */
export function runDatabaseMaintenance(
  db: DatabaseSync,
  options: MaintenanceOptions = {},
): MaintenanceReport {
  const retentionDays = clampPositiveInt(options.retentionDays, 30);
  const maxActivityEvents = clampPositiveInt(options.maxActivityEvents, 10_000);
  const maxCheckerRuns = clampPositiveInt(options.maxCheckerRuns, 500);
  const maxTerminalTasks = clampPositiveInt(options.maxTerminalTasks, 2_000);
  const cutoffIso = new Date(Date.now() - retentionDays * 86_400_000).toISOString();

  let prunedEvents = 0;
  let prunedRuns = 0;
  let prunedTasks = 0;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const prunedOldEvents = db
      .prepare("DELETE FROM activity_events WHERE created_at < ?")
      .run(cutoffIso);
    const prunedExcessEvents = db
      .prepare(
        `DELETE FROM activity_events
         WHERE id NOT IN (
           SELECT id FROM activity_events ORDER BY created_at DESC LIMIT ?
         )`,
      )
      .run(maxActivityEvents);

    const prunedOldRuns = db
      .prepare(
        "DELETE FROM checker_runs WHERE status IN ('completed', 'failed') AND started_at < ?",
      )
      .run(cutoffIso);
    const prunedExcessRuns = db
      .prepare(
        `DELETE FROM checker_runs
         WHERE status IN ('completed', 'failed')
           AND id NOT IN (
             SELECT id FROM checker_runs ORDER BY started_at DESC LIMIT ?
           )`,
      )
      .run(maxCheckerRuns);

    const prunedExcessTasks = db
      .prepare(
        `DELETE FROM kanban_tasks
         WHERE status IN ('done', 'rejected')
           AND id NOT IN (
             SELECT id FROM kanban_tasks
             WHERE status IN ('done', 'rejected')
             ORDER BY updated_at DESC
             LIMIT ?
           )`,
      )
      .run(maxTerminalTasks);

    db.exec("COMMIT;");
    prunedEvents = Number(prunedOldEvents.changes) + Number(prunedExcessEvents.changes);
    prunedRuns = Number(prunedOldRuns.changes) + Number(prunedExcessRuns.changes);
    prunedTasks = Number(prunedExcessTasks.changes);
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error if transaction was already aborted by SQLite.
    }
    throw error;
  }

  try {
    db.exec("PRAGMA wal_checkpoint(PASSIVE);");
  } catch {
    // Not applicable to :memory: databases.
  }

  return {
    prunedEvents,
    prunedRuns,
    prunedTasks,
  };
}

/**
 * Atomically reconciles interrupted bots, checker runs, and active tasks
 * left behind by an unclean process termination before scheduler/HTTP startup.
 */
export function recoverInterruptedState(db: DatabaseSync): RecoveryReport {
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE;");
  try {
    const runningBots = db
      .prepare("SELECT id, name, current_task_id FROM agent_bots WHERE status = 'running'")
      .all() as Array<{
      id: string;
      name: string;
      current_task_id: string | null;
    }>;

    const interruptedRuns = db
      .prepare(
        "SELECT id, status, queue_snapshot_json FROM checker_runs WHERE status IN ('running', 'queued')",
      )
      .all() as Array<{ id: string; status: string; queue_snapshot_json: string }>;

    const interruptedTasks = db
      .prepare(
        "SELECT id, repo_id, status, worker_result_json, blocking_reasons_json FROM kanban_tasks WHERE status IN ('queued_for_execution', 'approved_dispatched', 'auditing', 'replanning')",
      )
      .all() as Array<{
      id: string;
      repo_id: string;
      status: string;
      worker_result_json: string | null;
      blocking_reasons_json: string;
    }>;

    if (runningBots.length > 0) {
      db.prepare(
        `UPDATE agent_bots
         SET status = 'idle',
             current_task_id = NULL,
             current_activity = 'Idle - recovered after restart',
             idle_since = ?,
             updated_at = ?
         WHERE status = 'running'`,
      ).run(now, now);
    }

    if (interruptedRuns.length > 0) {
      const updateRunStmt = db.prepare(
        `UPDATE checker_runs
         SET status = 'failed',
             summary = CASE
               WHEN summary = '' THEN 'Interrupted by server restart before completion.'
               ELSE summary || ' (Interrupted by server restart)'
             END,
             queue_snapshot_json = ?,
             finished_at = ?
         WHERE id = ?`,
      );
      for (const run of interruptedRuns) {
        let nextQueueJson = run.queue_snapshot_json;
        try {
          const parsedQueue = JSON.parse(run.queue_snapshot_json);
          if (Array.isArray(parsedQueue)) {
            const updatedQueue = parsedQueue.map((item) => {
              if (
                item &&
                typeof item === "object" &&
                ((item as { status?: string }).status === "running" ||
                  (item as { status?: string }).status === "queued")
              ) {
                return {
                  ...(item as Record<string, unknown>),
                  status: "failed",
                  summary: "Interrupted by server restart.",
                };
              }
              return item;
            });
            nextQueueJson = JSON.stringify(updatedQueue);
          }
        } catch {
          // Leave malformed JSON unchanged.
        }
        updateRunStmt.run(nextQueueJson, now, run.id);
      }
    }

    const updateTaskStmt = db.prepare(
      `UPDATE kanban_tasks
       SET status = ?,
           blocking_reasons_json = ?,
           updated_at = ?
       WHERE id = ?`,
    );

    const insertEventStmt = db.prepare(
      `INSERT INTO activity_events (
        id, bot_id, repo_id, task_id, event_type, status, message, duration_ms, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const taskExistsStmt = db.prepare("SELECT 1 AS found FROM kanban_tasks WHERE id = ? LIMIT 1");

    for (const bot of runningBots) {
      const validTaskId =
        bot.current_task_id && taskExistsStmt.get(bot.current_task_id) ? bot.current_task_id : null;
      insertEventStmt.run(
        randomUUID(),
        bot.id,
        null,
        validTaskId,
        "boot_recovery_bot",
        "warning",
        `Reset interrupted bot ${bot.name} from running to idle after server restart.`,
        0,
        JSON.stringify({ previousTaskId: bot.current_task_id }),
        now,
      );
    }

    for (const run of interruptedRuns) {
      insertEventStmt.run(
        randomUUID(),
        null,
        null,
        null,
        "boot_recovery_checker_run",
        "warning",
        `Marked interrupted checker run ${run.id} (was ${run.status}) as failed after server restart.`,
        0,
        JSON.stringify({ runId: run.id, previousStatus: run.status }),
        now,
      );
    }

    for (const task of interruptedTasks) {
      let existingReasons: string[] = [];
      try {
        const parsed = JSON.parse(task.blocking_reasons_json);
        if (Array.isArray(parsed)) {
          existingReasons = parsed.filter((item): item is string => typeof item === "string");
        }
      } catch {
        existingReasons = [];
      }

      if (!existingReasons.includes(SERVER_RESTART_BLOCKING_REASON)) {
        existingReasons.push(SERVER_RESTART_BLOCKING_REASON);
      }

      // Unexecuted tasks return to queued_for_approval so they cannot bypass worker/auditor gates.
      const hasWorkerResult = Boolean(task.worker_result_json);
      const nextStatus =
        task.status === "replanning" || task.status === "queued_for_execution" || !hasWorkerResult
          ? "queued_for_approval"
          : "waiting_for_approval";
      updateTaskStmt.run(nextStatus, JSON.stringify(existingReasons), now, task.id);

      insertEventStmt.run(
        randomUUID(),
        null,
        task.repo_id,
        task.id,
        "boot_recovery_task",
        "warning",
        `Moved interrupted task ${task.id} (was ${task.status}) to ${nextStatus} after server restart.`,
        0,
        JSON.stringify({ taskId: task.id, previousStatus: task.status, nextStatus }),
        now,
      );
    }

    db.exec("COMMIT;");
    return {
      recoveredBots: runningBots.length,
      recoveredRuns: interruptedRuns.length,
      recoveredTasks: interruptedTasks.length,
    };
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error if transaction was already aborted by SQLite.
    }
    throw error;
  }
}

export function initializeDatabase(dbPath?: string): {
  db: DatabaseSync;
  recovery: RecoveryReport;
} {
  const db = openDatabase(dbPath);
  initializeSchema(db);
  seedDefaultBots(db);
  seedDefaultCategoryPolicies(db);
  const recovery = recoverInterruptedState(db);
  return { db, recovery };
}
