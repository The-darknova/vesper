import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDbPath } from "../config/env.js";
import { SCHEMA_SQL } from "./schema.js";
import { seedDefaultBots } from "./seed.js";

export interface RecoveryReport {
  recoveredBots: number;
  recoveredRuns: number;
  recoveredTasks: number;
}

export const SERVER_RESTART_BLOCKING_REASON =
  "SERVER_RESTART_RECOVERY: Task execution was interrupted by a process restart.";

export function openDatabase(dbPath?: string): DatabaseSync {
  const resolvedDbPath = resolveDbPath(dbPath);
  if (resolvedDbPath !== ":memory:") {
    const resolvedDir = path.dirname(resolvedDbPath);
    fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(resolvedDbPath);
  if (resolvedDbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);
  const taskCols = db.prepare("PRAGMA table_info(kanban_tasks)").all() as Array<{ name: string }>;
  if (!taskCols.some((col) => col.name === "published_url")) {
    db.exec("ALTER TABLE kanban_tasks ADD COLUMN published_url TEXT;");
  }
}

export interface MaintenanceOptions {
  retentionDays?: number;
  maxActivityEvents?: number;
  maxCheckerRuns?: number;
}

export interface MaintenanceReport {
  prunedEvents: number;
  prunedRuns: number;
}

/**
 * Prunes aged telemetry and checker history and runs a passive WAL checkpoint.
 */
export function runDatabaseMaintenance(
  db: DatabaseSync,
  options: MaintenanceOptions = {},
): MaintenanceReport {
  const retentionDays = options.retentionDays ?? 30;
  const maxActivityEvents = options.maxActivityEvents ?? 10_000;
  const maxCheckerRuns = options.maxCheckerRuns ?? 500;
  const cutoffIso = new Date(Date.now() - retentionDays * 86_400_000).toISOString();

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
    .prepare("DELETE FROM checker_runs WHERE status IN ('completed', 'failed') AND started_at < ?")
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

  try {
    db.exec("PRAGMA wal_checkpoint(PASSIVE);");
  } catch {
    // Not applicable to :memory: databases.
  }

  return {
    prunedEvents: Number(prunedOldEvents.changes) + Number(prunedExcessEvents.changes),
    prunedRuns: Number(prunedOldRuns.changes) + Number(prunedExcessRuns.changes),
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
      .prepare("SELECT id, status FROM checker_runs WHERE status IN ('running', 'queued')")
      .all() as Array<{ id: string; status: string }>;

    const interruptedTasks = db
      .prepare(
        "SELECT id, repo_id, status, blocking_reasons_json FROM kanban_tasks WHERE status IN ('approved_dispatched', 'auditing', 'replanning')",
      )
      .all() as Array<{
      id: string;
      repo_id: string;
      status: string;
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
      db.prepare(
        `UPDATE checker_runs
         SET status = 'failed',
             summary = CASE
               WHEN summary = '' THEN 'Interrupted by server restart before completion.'
               ELSE summary || ' (Interrupted by server restart)'
             END,
             finished_at = ?
         WHERE status IN ('running', 'queued')`,
      ).run(now);
    }

    const updateTaskStmt = db.prepare(
      `UPDATE kanban_tasks
       SET status = 'waiting_for_approval',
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

      updateTaskStmt.run(JSON.stringify(existingReasons), now, task.id);

      insertEventStmt.run(
        randomUUID(),
        null,
        task.repo_id,
        task.id,
        "boot_recovery_task",
        "warning",
        `Moved interrupted task ${task.id} (was ${task.status}) to waiting_for_approval after server restart.`,
        0,
        JSON.stringify({ taskId: task.id, previousStatus: task.status }),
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
    db.exec("ROLLBACK;");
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
  const recovery = recoverInterruptedState(db);
  return { db, recovery };
}
