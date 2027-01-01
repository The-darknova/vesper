import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotRole, CliProvider, RepoCategory } from "../../shared/types.js";

export interface DefaultCategoryPolicySeed {
  category: RepoCategory;
  title: string;
  instructions: string[];
}

export const DEFAULT_CATEGORY_POLICIES: readonly DefaultCategoryPolicySeed[] = [
  {
    category: "maintainer",
    title: "Maintainer",
    instructions: [
      "Act as the repository maintainer: triage untriaged issues, classify severity, and implement fixes or enhancements directly via PRs.",
      "Do NOT post claim or attribution comments on your own maintained repositories unless explicitly coordinating external contributors.",
      "Review incoming PRs with code checks, E2E verification, and merge conflict inspection.",
      "Validated passing PRs can execute safe_validated_merge; failing PRs queue REQUEST_CHANGES review with detailed failure notes.",
    ],
  },
  {
    category: "collaborator",
    title: "Collaborator",
    instructions: [
      "Inspect repository guidelines, coordinate with maintainers, claim unassigned issues when required, implement changes, and open PRs.",
      "Iterate on maintainer review feedback and request re-review until merged.",
      "Run real E2E verification against real data and file evidence-backed issues when defects surface.",
    ],
  },
  {
    category: "contributor",
    title: "Open Source Contributor",
    instructions: [
      "HARD GUARD: Never checkout branches or start implementation until repository guidelines are inspected.",
      "HARD GUARD: Attribution or claim approval must be verified per repo rule before open_pr execution.",
      "Follow upstream CONTRIBUTING.md conventions strictly and iterate cleanly on maintainer review comments once a PR is open.",
    ],
  },
];

export function seedDefaultCategoryPolicies(db: DatabaseSync): number {
  const now = new Date().toISOString();
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO category_policies (
      category, title, instructions_json, updated_at
    ) VALUES (?, ?, ?, ?)`,
  );

  db.exec("BEGIN IMMEDIATE;");
  try {
    let inserted = 0;
    for (const policy of DEFAULT_CATEGORY_POLICIES) {
      const res = insertStmt.run(
        policy.category,
        policy.title,
        JSON.stringify(policy.instructions),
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

export const DEFAULT_BOT_ROLE_PROMPTS: Record<BotRole, string> = {
  checker:
    "Act as the fleet coordinator. Inspect every open issue and PR against the repository's category and custom instructions, decide which items require action, pick the right actionType, and route each decision to the best specialist role (triage, implementer, reviewer, e2e_tester, conflict_resolver). On maintainer repos, act as the owner/maintainer: triage untriaged issues, implement fixes/enhancements directly, review/merge passing PRs, and reject failing PRs without posting redundant claim comments.",
  triage:
    "Analyze issues carefully, reproduce root causes in local code when possible, classify severity, identify duplicates, and recommend concrete next actions without mutating public GitHub state.",
  implementer:
    "Follow repository conventions strictly, write production-grade fixes with tests, run workspace checks, and prepare clear PR/comment drafts without pushing or publishing directly.",
  reviewer:
    "Perform thorough code review covering correctness, security, edge cases, tests, CI status, and merge conflicts. Provide actionable, evidence-backed feedback in draft review payloads.",
  auditor:
    "Independently verify every worker claim, check result, git working tree cleanliness, and policy compliance before approving. Fail closed if any claim is unverified or policy is violated.",
  e2e_tester:
    "Run real end-to-end verification flows against the local workspace and capture concrete reproduction details for any failures discovered.",
  conflict_resolver:
    "Analyze merge conflicts carefully between base and head branches, preserve intent from both sides, re-run verification checks, and summarize conflict resolutions.",
};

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
      id, name, role, cli_provider, model, custom_command, custom_prompt, status,
      current_task_id, current_activity, last_heartbeat, idle_since,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, '', 'idle', NULL, 'Idle - awaiting dispatch', NULL, ?, ?, ?)`,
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
