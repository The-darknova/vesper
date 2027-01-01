import type {
  ActivityEvent,
  AgentBot,
  AttributionRule,
  BotRole,
  CliProvider,
  RepoCategory,
  RiskTier,
  RoutineCategoryFilter,
  TaskStatus,
} from "./types.js";

export interface HealthResponse {
  ok: boolean;
  dbReady: boolean;
  schedulerRunning: boolean;
  reposDir: string;
  timestamp: string;
}

export interface DiagnosticToolStatus {
  name: string;
  bin: string;
  available: boolean;
  detail: string;
  provider?: CliProvider;
}

export interface DiagnosticsResponse {
  git: DiagnosticToolStatus;
  gh: DiagnosticToolStatus;
  ghAuth: DiagnosticToolStatus;
  providers: DiagnosticToolStatus[];
  reposDir: string;
  dbPath: string;
  timestamp: string;
}

export interface UpdateTaskDraftRequest {
  title?: string;
  body?: string;
  commitMessage?: string;
  headBranch?: string;
  baseBranch?: string;
  mergeMethod?: "merge" | "squash" | "rebase";
  reviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  labels?: string[];
  assignees?: string[];
  closeAfterComment?: boolean;
}

export interface OverviewKpis {
  activeBotsCount: number;
  idleBotsCount: number;
  errorBotsCount: number;
  totalReposCount: number;
  queuedApprovalCount: number;
  waitingApprovalCount: number;
  doneCount: number;
  rejectedCount: number;
  policyBlocksCount: number;
  meanDurationMs: number;
}

export interface OverviewTimeSeriesPoint {
  bucket: string;
  completed: number;
  waitingApproval: number;
  blockedOrError: number;
  totalEvents: number;
}

export interface OverviewOutcomeByCategory {
  category: RepoCategory;
  done: number;
  waitingApproval: number;
  queued: number;
  rejected: number;
  byRiskTier: Record<RiskTier, number>;
}

export type MatrixCellStatus = "idle" | "running" | "done" | "waiting" | "blocked" | "error";

export interface OverviewMatrix {
  bots: Array<{ id: string; name: string; role: BotRole }>;
  repos: Array<{ id: string; slug: string; category: RepoCategory }>;
  cells: Array<{
    botId: string;
    repoId: string;
    status: MatrixCellStatus;
    lastEventAt: string | null;
    count: number;
  }>;
}

export interface OverviewResponse {
  kpis: OverviewKpis;
  bots: AgentBot[];
  timeSeries: OverviewTimeSeriesPoint[];
  outcomeByCategory: OverviewOutcomeByCategory[];
  matrix: OverviewMatrix;
  recentEvents: ActivityEvent[];
}

export interface CreateRepoRequest {
  url: string;
  category: RepoCategory;
  attributionRule?: AttributionRule;
  enabled?: boolean;
  defaultBranch?: string;
  cloneNow?: boolean;
}

export interface UpdateRepoRequest {
  category?: RepoCategory;
  attributionRule?: AttributionRule;
  enabled?: boolean;
  guidelinesSummary?: string;
  defaultBranch?: string;
}

export interface UpdateCategoryPolicyRequest {
  instructions: string[];
}

export interface InspectAllGuidelinesItemResult {
  repoId: string;
  slug: string;
  ok: boolean;
  guidelinesInspected: boolean;
  summary: string;
  error?: string;
}

export interface InspectAllGuidelinesResponse {
  total: number;
  inspected: number;
  failed: number;
  results: InspectAllGuidelinesItemResult[];
}

export interface DeleteRepoResponse {
  deleted: boolean;
}

export interface UpdateBotRequest {
  cliProvider?: CliProvider;
  model?: string;
  customCommand?: string | null;
  customPrompt?: string;
}

export interface BatchUpdateBotsItem extends UpdateBotRequest {
  id: string;
}

export interface BatchUpdateBotsRequest {
  bots: BatchUpdateBotsItem[];
}

export interface CreateRoutineRequest {
  name: string;
  cronExpression: string;
  categoryFilter: RoutineCategoryFilter;
  enabled?: boolean;
}

export interface UpdateRoutineRequest {
  name?: string;
  cronExpression?: string;
  categoryFilter?: RoutineCategoryFilter;
  enabled?: boolean;
}

export interface TriggerCheckerRunRequest {
  routineId?: string;
  categoryFilter?: RoutineCategoryFilter;
}

export interface ListTasksQuery {
  status?: TaskStatus;
  repoId?: string;
  category?: RepoCategory;
}

export interface ReplanTaskRequest {
  comment: string;
}

export interface RejectTaskRequest {
  reason?: string;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

export interface SseStateChangedPayload {
  entity: "repository" | "category_policy" | "bot" | "routine" | "checker_run" | "task" | "system";
  action: "created" | "updated" | "deleted" | "recovered";
  id?: string;
  timestamp: string;
}
