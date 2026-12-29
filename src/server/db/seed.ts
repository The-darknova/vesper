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
  const row = db.prepare("SELECT COUNT(*) AS count FROM agent_bots").get() as { count: number };

  if (row.count > 0) {
    return 0;
  }

  const now = new Date().toISOString();
  const insertStmt = db.prepare(
    `INSERT INTO agent_bots (
      id, name, role, cli_provider, model, custom_command, status,
      current_task_id, current_activity, last_heartbeat, idle_since,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, 'idle', NULL, 'Idle - awaiting dispatch', NULL, ?, ?, ?)`,
  );

  db.exec("BEGIN IMMEDIATE;");
  try {
    for (const bot of DEFAULT_BOT_ROSTER) {
      insertStmt.run(randomUUID(), bot.name, bot.role, bot.cliProvider, bot.model, now, now, now);
    }
    db.exec("COMMIT;");
    return DEFAULT_BOT_ROSTER.length;
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  }
}
