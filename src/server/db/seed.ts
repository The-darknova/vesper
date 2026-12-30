import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotRole, CliProvider } from "../../shared/types.js";

export interface DefaultBotSeed {
  name: string;
  role: BotRole;
  cliProvider: CliProvider;
  model: string;
}

export const DEFAULT_BOT_ROSTER: readonly DefaultBotSeed[] = [
  {
    name: "Atlas-Checker",
    role: "checker",
    cliProvider: "agy",
    model: "",
  },
  {
    name: "Sage-Triage",
    role: "triage",
    cliProvider: "claude",
    model: "",
  },
  {
    name: "Forge-Implementer",
    role: "implementer",
    cliProvider: "codex",
    model: "",
  },
  {
    name: "Vigil-Reviewer",
    role: "reviewer",
    cliProvider: "claude",
    model: "",
  },
  {
    name: "Sentinel-Auditor",
    role: "auditor",
    cliProvider: "agy",
    model: "",
  },
  {
    name: "Probe-E2ETester",
    role: "e2e_tester",
    cliProvider: "opencode",
    model: "",
  },
  {
    name: "Merge-ConflictResolver",
    role: "conflict_resolver",
    cliProvider: "codex",
    model: "",
  },
];

/**
 * Seeds the 7 default named agent bots idempotently when agent_bots is empty.
 */
export function seedDefaultBots(db: DatabaseSync): number {
  const now = new Date().toISOString();
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO agent_bots (
      id, name, role, cli_provider, model, custom_command, status,
      current_task_id, current_activity, last_heartbeat, idle_since,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, 'idle', NULL, 'Idle - awaiting dispatch', NULL, ?, ?, ?)`,
  );

  db.exec("BEGIN IMMEDIATE;");
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM agent_bots").get() as { count: number };
    if (row.count > 0) {
      db.exec("COMMIT;");
      return 0;
    }

    let inserted = 0;
    for (const bot of DEFAULT_BOT_ROSTER) {
      const res = insertStmt.run(
        randomUUID(),
        bot.name,
        bot.role,
        bot.cliProvider,
        bot.model,
        now,
        now,
        now,
      );
      inserted += Number(res.changes);
    }
    db.exec("COMMIT;");
    return inserted;
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error if transaction was already aborted by SQLite.
    }
    throw error;
  }
}
