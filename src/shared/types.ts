export type RepoCategory = "maintainer" | "collaborator" | "contributor";

export type AttributionRule =
  "auto_assign" | "require_claim_comment" | "require_maintainer_approval" | "none";

export type BotRole =
  | "checker"
  | "triage"
  | "implementer"
  | "reviewer"
  | "auditor"
  | "e2e_tester"
  | "conflict_resolver";

export type CliProvider = "claude" | "codex" | "agy" | "opencode" | "custom";

export type BotStatus = "idle" | "running" | "error";

export type RoutineCategoryFilter = "all" | RepoCategory;

export type CheckerTriggerType = "manual" | "scheduled";

export type CheckerRunStatus = "queued" | "running" | "completed" | "failed";

export type TaskSourceType = "issue" | "pr" | "e2e_finding" | "scheduled_scan";

export type TaskActionType =
  | "internal_triage"
  | "code_review"
  | "e2e_verification"
  | "conflict_resolution"
  | "validated_merge"
  | "public_comment"
  | "claim_or_attribution"
  | "open_pr"
  | "iterate_pr"
  | "file_issue"
  | "reject_pr";

export type RiskTier = "safe_internal" | "safe_validated_merge" | "external_public_action";

export type TaskStatus =
  | "queued_for_approval"
  | "replanning"
  | "queued_for_execution"
  | "approved_dispatched"
  | "auditing"
  | "done"
  | "waiting_for_approval"
  | "rejected";

export type TaskTurnPhase =
  "checker" | "replan" | "policy_guard" | "worker" | "auditor" | "publish" | "system";

export interface TaskTurn {
  id: string;
  turnNumber: number;
  phase: TaskTurnPhase;
  botId: string | null;
  botName: string;
  provider?: CliProvider;
  model?: string;
  status: ActivityEventStatus;
  summary: string;
  details?: string;
  findings?: string[];
  durationMs: number;
  createdAt: string;
}

export type ActivityEventStatus = "info" | "running" | "success" | "warning" | "error";

export interface Repository {
  id: string;
  url: string;
  owner: string;
  name: string;
  localPath: string | null;
  category: RepoCategory;
  guidelinesSummary: string;
  guidelinesInspected?: boolean;
  managedCheckout?: boolean;
  attributionRule: AttributionRule;
  defaultBranch: string;
  enabled: boolean;
  lastScannedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CategoryPolicyConfig {
  category: RepoCategory;
  title: string;
  instructions: string[];
  updatedAt: string;
}

export interface AgentBot {
  id: string;
  name: string;
  role: BotRole;
  cliProvider: CliProvider;
  model: string;
  customCommand: string | null;
  customPrompt: string;
  status: BotStatus;
  currentTaskId: string | null;
  currentActivity: string;
  lastHeartbeat: string | null;
  idleSince: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledRoutine {
  id: string;
  name: string;
  cronExpression: string;
  categoryFilter: RoutineCategoryFilter;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CheckerQueueItem {
  id: string;
  repoId: string;
  repoSlug: string;
  category: RepoCategory;
  assignedBotId: string;
  assignedBotName: string;
  subAgentRole: BotRole;
  status: "queued" | "running" | "completed" | "failed";
  inspectedIssues: number;
  inspectedPrs: number;
  summary: string;
}

export interface SubAgentReport {
  id: string;
  queueItemId: string;
  repoId: string;
  repoSlug: string;
  category: RepoCategory;
  botId: string;
  botName: string;
  sourceType: TaskSourceType;
  sourceRef: string;
  title: string;
  description: string;
  proposedAction: string;
  actionType: TaskActionType;
  riskTier: RiskTier;
  attributionVerified: boolean;
  guidelinesChecked: boolean;
  metadata?: Record<string, unknown>;
}

export interface CheckerRun {
  id: string;
  routineId: string | null;
  triggerType: CheckerTriggerType;
  status: CheckerRunStatus;
  summary: string;
  queueSnapshot: CheckerQueueItem[];
  reports: SubAgentReport[];
  startedAt: string;
  finishedAt: string | null;
}

export interface TaskComment {
  id: string;
  author: "user" | "orchestrator" | "auditor" | "worker";
  body: string;
  createdAt: string;
}

export interface DraftPublicPayload {
  kind:
    | "comment_issue"
    | "label_issue"
    | "assign_issue"
    | "comment_pr"
    | "review_pr"
    | "close_pr"
    | "merge_pr"
    | "create_issue"
    | "create_pr"
    | "iterate_pr";
  repoSlug: string;
  issueNumber?: number;
  prNumber?: number;
  body?: string;
  title?: string;
  labels?: string[];
  assignees?: string[];
  reviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  mergeMethod?: "merge" | "squash" | "rebase";
  headBranch?: string;
  baseBranch?: string;
  commitMessage?: string;
  closeAfterComment?: boolean;
}

export interface WorkerExecutionResult {
  botId: string;
  botName: string;
  success: boolean;
  summary: string;
  durationMs: number;
  checksPassed: boolean;
  checkOutput: string;
  hasMergeConflicts: boolean;
  conflictFiles: string[];
  cliCommand?: string;
  cliExitCode?: number;
  draftPayload: DraftPublicPayload | null;
  artifacts: string[];
  executedAt: string;
}

export interface AuditorValidationResult {
  auditorBotId: string;
  auditorBotName: string;
  passed: boolean;
  summary: string;
  checksVerified: boolean;
  policyCompliant: boolean;
  findings: string[];
  durationMs: number;
  auditedAt: string;
}

export interface KanbanTask {
  id: string;
  repoId: string;
  checkerRunId: string | null;
  category: RepoCategory;
  sourceType: TaskSourceType;
  sourceRef: string;
  title: string;
  description: string;
  proposedAction: string;
  actionType: TaskActionType;
  riskTier: RiskTier;
  status: TaskStatus;
  assignedBotId: string | null;
  auditorBotId: string | null;
  attributionVerified: boolean;
  guidelinesChecked: boolean;
  workerResult: WorkerExecutionResult | null;
  auditorResult: AuditorValidationResult | null;
  blockingReasons: string[];
  comments: TaskComment[];
  turns: TaskTurn[];
  publishedUrl?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityEvent {
  id: string;
  botId: string | null;
  repoId: string | null;
  taskId: string | null;
  eventType: string;
  status: ActivityEventStatus;
  message: string;
  durationMs: number;
  metadata: Record<string, unknown>;
  createdAt: string;
}
