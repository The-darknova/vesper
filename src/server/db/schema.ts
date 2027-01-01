export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS repositories (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  local_path TEXT,
  category TEXT NOT NULL CHECK (category IN ('maintainer', 'collaborator', 'contributor')),
  guidelines_summary TEXT NOT NULL DEFAULT '',
  attribution_rule TEXT NOT NULL DEFAULT 'require_claim_comment' CHECK (
    attribution_rule IN ('auto_assign', 'require_claim_comment', 'require_maintainer_approval', 'none')
  ),
  default_branch TEXT NOT NULL DEFAULT 'main',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_scanned_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS category_policies (
  category TEXT PRIMARY KEY CHECK (category IN ('maintainer', 'collaborator', 'contributor')),
  title TEXT NOT NULL,
  instructions_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (
    role IN ('checker', 'triage', 'implementer', 'reviewer', 'auditor', 'e2e_tester', 'conflict_resolver')
  ),
  cli_provider TEXT NOT NULL CHECK (
    cli_provider IN ('claude', 'codex', 'agy', 'opencode', 'custom')
  ),
  model TEXT NOT NULL DEFAULT '',
  custom_command TEXT,
  custom_prompt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'error')),
  current_task_id TEXT,
  current_activity TEXT NOT NULL DEFAULT 'Idle - awaiting dispatch',
  last_heartbeat TEXT,
  idle_since TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cron_expression TEXT NOT NULL,
  category_filter TEXT NOT NULL DEFAULT 'all' CHECK (
    category_filter IN ('all', 'maintainer', 'collaborator', 'contributor')
  ),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checker_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT REFERENCES scheduled_routines(id) ON DELETE SET NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual', 'scheduled')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  summary TEXT NOT NULL DEFAULT '',
  queue_snapshot_json TEXT NOT NULL DEFAULT '[]',
  reports_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS kanban_tasks (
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

CREATE TABLE IF NOT EXISTS activity_events (
  id TEXT PRIMARY KEY,
  bot_id TEXT REFERENCES agent_bots(id) ON DELETE SET NULL,
  repo_id TEXT REFERENCES repositories(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES kanban_tasks(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('info', 'running', 'success', 'warning', 'error')),
  message TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kanban_tasks_repo_id ON kanban_tasks(repo_id);
CREATE INDEX IF NOT EXISTS idx_kanban_tasks_status ON kanban_tasks(status);
CREATE INDEX IF NOT EXISTS idx_kanban_tasks_dedup ON kanban_tasks(repo_id, source_type, source_ref, action_type, status);
CREATE INDEX IF NOT EXISTS idx_checker_runs_status ON checker_runs(status);
CREATE INDEX IF NOT EXISTS idx_activity_events_created_at ON activity_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_events_bot_id ON activity_events(bot_id);
CREATE INDEX IF NOT EXISTS idx_activity_events_repo_id ON activity_events(repo_id);
CREATE INDEX IF NOT EXISTS idx_activity_events_event_type ON activity_events(event_type);
`;
