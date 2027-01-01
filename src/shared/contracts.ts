import type {
  AttributionRule,
  CliProvider,
  KanbanTask,
  Repository,
  RiskTier,
  TaskActionType,
  TaskSourceType,
} from "./types.js";

export interface SubprocessOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string;
  signal?: AbortSignal;
}

export interface SubprocessResult {
  command: string;
  args: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface SubprocessRunner {
  runCommand(bin: string, args: string[], options?: SubprocessOptions): Promise<SubprocessResult>;
}

export interface GitCloneResult {
  repoPath: string;
  cloned: boolean;
  branch: string;
}

export interface GitConflictResult {
  hasConflicts: boolean;
  conflictFiles: string[];
  summary: string;
}

export interface GitCheckResult {
  passed: boolean;
  command: string;
  exitCode: number;
  output: string;
  durationMs: number;
}

export interface GitCommitPushResult {
  committed: boolean;
  pushed: boolean;
  commitSha: string | null;
  message: string;
}

export interface GitAdapter {
  ensureClone(repoUrl: string, destPath: string, branch?: string): Promise<GitCloneResult>;
  fetch(repoPath: string): Promise<{ ok: boolean; stdout: string; stderr: string }>;
  inspectLocalFiles(repoPath: string, filenames: string[]): Promise<Record<string, string | null>>;
  checkoutBranch(
    repoPath: string,
    branchName: string,
    create?: boolean,
  ): Promise<{ ok: boolean; branch: string; stderr: string }>;
  commitLocal?(
    repoPath: string,
    branchName: string,
    message: string,
  ): Promise<{ committed: boolean; commitSha: string | null; message: string }>;
  commitAndPush(
    repoPath: string,
    branchName: string,
    message: string,
  ): Promise<GitCommitPushResult>;
  pushBranchToRemote?(
    repoPath: string,
    remoteName: string,
    remoteUrl: string,
    branchName: string,
  ): Promise<{ pushed: boolean; message: string }>;
  detectMergeConflicts(
    repoPath: string,
    baseBranch: string,
    headRef: string,
  ): Promise<GitConflictResult>;
  getLogSummary(repoPath: string, limit?: number): Promise<string[]>;
  runWorkspaceChecks(
    repoPath: string,
    commandTokens?: string[],
    signal?: AbortSignal,
  ): Promise<GitCheckResult>;
  fetchPrHead?(
    repoPath: string,
    prNumber: number,
    localBranch: string,
  ): Promise<{ ok: boolean; branch: string; stderr: string }>;
}

export interface GhIssueComment {
  id: string;
  author: string;
  authorAssociation?: string;
  body: string;
  createdAt: string;
}

export interface GhIssue {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  author: string;
  labels: string[];
  assignees: string[];
  url: string;
  updatedAt: string;
}

export interface GhIssueDetail extends GhIssue {
  body: string;
  comments: GhIssueComment[];
}

export interface GhPullRequest {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  author: string;
  headRefName: string;
  baseRefName: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  labels: string[];
  url: string;
  updatedAt: string;
}

export interface GhPullRequestDetail extends GhPullRequest {
  body: string;
  comments: GhIssueComment[];
  checksPassing: boolean;
}

export type GhReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type GhMergeMethod = "merge" | "squash" | "rebase";

export interface GhAdapter {
  listIssues(repoSlug: string): Promise<GhIssue[]>;
  viewIssue(repoSlug: string, number: number): Promise<GhIssueDetail>;
  commentIssue(repoSlug: string, number: number, body: string): Promise<{ url: string }>;
  labelIssue(repoSlug: string, number: number, labels: string[]): Promise<{ ok: boolean }>;
  assignIssue(repoSlug: string, number: number, assignees: string[]): Promise<{ ok: boolean }>;
  listPrs(repoSlug: string): Promise<GhPullRequest[]>;
  viewPr(repoSlug: string, number: number): Promise<GhPullRequestDetail>;
  commentPr(repoSlug: string, number: number, body: string): Promise<{ url: string }>;
  reviewPr(
    repoSlug: string,
    number: number,
    event: GhReviewEvent,
    body: string,
  ): Promise<{ ok: boolean }>;
  closePr(repoSlug: string, number: number, comment?: string): Promise<{ ok: boolean }>;
  mergePr(
    repoSlug: string,
    number: number,
    method: GhMergeMethod,
  ): Promise<{ merged: boolean; message: string }>;
  createIssue(
    repoSlug: string,
    title: string,
    body: string,
    labels?: string[],
  ): Promise<{ number: number; url: string }>;
  createPr(
    repoSlug: string,
    title: string,
    body: string,
    head: string,
    base: string,
  ): Promise<{ number: number; url: string }>;
  getAuthenticatedUser?(): Promise<string | null>;
  ensureFork?(
    repoSlug: string,
    preferSsh?: boolean,
  ): Promise<{ forkOwner: string; forkSlug: string; cloneUrl: string } | null>;
}

export interface AgentCliRunRequest {
  provider: CliProvider;
  prompt: string;
  model?: string;
  customCommand?: string | null;
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface AgentCliRunResult {
  provider: CliProvider;
  command: string;
  args: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  parsedJson: Record<string, unknown> | null;
  errorMessage: string | null;
}

export interface AgentCliRunner {
  run(request: AgentCliRunRequest): Promise<AgentCliRunResult>;
}

export interface GuidelineInspectionResult {
  guidelinesFound: boolean;
  guidelinesSummary: string;
  detectedAttributionRule: AttributionRule | null;
  requiredChecks: string[];
  inspectedFiles: string[];
}

export interface PolicyGuardResult {
  allowed: boolean;
  attributionVerified: boolean;
  guidelinesChecked: boolean;
  blockingReason: string | null;
}

export interface InspectedItem {
  sourceType: TaskSourceType;
  sourceRef: string;
  issue?: GhIssueDetail;
  pr?: GhPullRequestDetail;
  e2eFailureSummary?: string;
  guidelinesInspected: boolean;
  authenticatedUser?: string | null;
}

export interface CategoryProposal {
  title: string;
  description: string;
  proposedAction: string;
  actionType: TaskActionType;
  riskTier: RiskTier;
  attributionVerified: boolean;
  guidelinesChecked: boolean;
}

export interface CategoryPolicyEngine {
  inspectGuidelines(repoPathOrSlug: string): Promise<GuidelineInspectionResult>;
  assertContributorPreImplementationGuard(
    repo: Repository,
    task: KanbanTask,
    gh: GhAdapter,
  ): Promise<PolicyGuardResult>;
  evaluateCategoryProposal(repo: Repository, item: InspectedItem): CategoryProposal;
}
