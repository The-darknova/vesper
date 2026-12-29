import type { UpdateTaskDraftRequest } from "../../shared/api.js";
import type {
  AgentCliRunner,
  CategoryPolicyEngine,
  GhAdapter,
  GhIssueDetail,
  GhPullRequestDetail,
  GitAdapter,
} from "../../shared/contracts.js";
import type {
  AuditorValidationResult,
  DraftPublicPayload,
  KanbanTask,
  Repository,
  WorkerExecutionResult,
} from "../../shared/types.js";
import { validateBranchName } from "../../shared/validation.js";
import { resolveRepoCheckoutPath, resolveReposDir } from "../config/repos-dir.js";
import type { DbRepositories } from "../db/repositories.js";
import { evaluateRiskGate } from "./gating.js";
import { ExecutionJobRegistry } from "./jobs.js";
import { InvalidTaskTransitionError, TaskNotFoundError } from "./orchestrator.js";
import { RepoLockManager } from "./repo-lock.js";
import type { TelemetryService } from "./telemetry.js";

function appendUniqueReason(existing: string[], candidate: string): string[] {
  const trimmed = candidate.trim();
  if (!trimmed || existing.includes(trimmed)) {
    return existing;
  }
  return [...existing, trimmed];
}

function parseNumericRef(sourceRef: string): number | null {
  const cleaned = sourceRef.replace(/^#/, "").trim();
  if (!/^\d+$/.test(cleaned)) {
    return null;
  }
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function sanitizeLabelsOrAssignees(items: string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && !item.startsWith("-"));
}

function buildDefaultDraftPayload(
  task: KanbanTask,
  repo: Repository,
  cliParsed: Record<string, unknown> | null,
  cliStdout: string,
): DraftPublicPayload | null {
  const repoSlug = `${repo.owner}/${repo.name}`;
  const refNum = parseNumericRef(task.sourceRef);

  const cliDraft =
    cliParsed?.draftPayload && typeof cliParsed.draftPayload === "object"
      ? (cliParsed.draftPayload as Record<string, unknown>)
      : null;

  const draftBody =
    (typeof cliDraft?.body === "string" && cliDraft.body.trim()) ||
    (typeof cliParsed?.summary === "string" && cliParsed.summary.trim()) ||
    cliStdout.trim() ||
    task.proposedAction;

  switch (task.actionType) {
    case "validated_merge":
      return {
        kind: "merge_pr",
        repoSlug,
        prNumber:
          typeof cliDraft?.prNumber === "number" ? cliDraft.prNumber : (refNum ?? undefined),
        mergeMethod:
          cliDraft?.mergeMethod === "merge" ||
          cliDraft?.mergeMethod === "squash" ||
          cliDraft?.mergeMethod === "rebase"
            ? cliDraft.mergeMethod
            : "squash",
      };
    case "reject_pr":
      return {
        kind: "review_pr",
        repoSlug,
        prNumber:
          typeof cliDraft?.prNumber === "number" ? cliDraft.prNumber : (refNum ?? undefined),
        reviewEvent: "REQUEST_CHANGES",
        body: draftBody,
        closeAfterComment: cliDraft?.closeAfterComment === true,
      };
    case "claim_or_attribution":
      return {
        kind: "comment_issue",
        repoSlug,
        issueNumber:
          typeof cliDraft?.issueNumber === "number" ? cliDraft.issueNumber : (refNum ?? undefined),
        body:
          typeof cliDraft?.body === "string" && cliDraft.body.trim()
            ? cliDraft.body
            : `Claiming issue ${refNum ? `#${refNum}` : task.sourceRef} in accordance with repository guidelines: ${task.proposedAction}`,
      };
    case "public_comment":
      return task.sourceType === "pr"
        ? {
            kind: "comment_pr",
            repoSlug,
            prNumber:
              typeof cliDraft?.prNumber === "number" ? cliDraft.prNumber : (refNum ?? undefined),
            body: draftBody,
          }
        : {
            kind: "comment_issue",
            repoSlug,
            issueNumber:
              typeof cliDraft?.issueNumber === "number"
                ? cliDraft.issueNumber
                : (refNum ?? undefined),
            body: draftBody,
          };
    case "open_pr":
      return {
        kind: "create_pr",
        repoSlug,
        title:
          typeof cliDraft?.title === "string" && cliDraft.title.trim()
            ? cliDraft.title.trim()
            : task.title,
        body: draftBody,
        headBranch:
          typeof cliDraft?.headBranch === "string" && cliDraft.headBranch.trim()
            ? cliDraft.headBranch.trim()
            : `vesper/task-${task.id.slice(0, 8)}`,
        baseBranch:
          typeof cliDraft?.baseBranch === "string" && cliDraft.baseBranch.trim()
            ? cliDraft.baseBranch.trim()
            : repo.defaultBranch,
        commitMessage:
          typeof cliDraft?.commitMessage === "string" && cliDraft.commitMessage.trim()
            ? cliDraft.commitMessage.trim()
            : `feat: ${task.title}`,
      };
    case "iterate_pr":
      return {
        kind: "iterate_pr",
        repoSlug,
        prNumber:
          typeof cliDraft?.prNumber === "number" ? cliDraft.prNumber : (refNum ?? undefined),
        body: draftBody,
        headBranch:
          typeof cliDraft?.headBranch === "string" && cliDraft.headBranch.trim()
            ? cliDraft.headBranch.trim()
            : undefined,
        commitMessage:
          typeof cliDraft?.commitMessage === "string" && cliDraft.commitMessage.trim()
            ? cliDraft.commitMessage.trim()
            : `chore: address review feedback for PR ${refNum ? `#${refNum}` : task.sourceRef}`,
      };
    case "file_issue":
      return {
        kind: "create_issue",
        repoSlug,
        title:
          typeof cliDraft?.title === "string" && cliDraft.title.trim()
            ? cliDraft.title.trim()
            : task.title,
        body: draftBody,
        labels: Array.isArray(cliDraft?.labels)
          ? cliDraft.labels.filter((l): l is string => typeof l === "string")
          : ["bug"],
      };
    case "internal_triage":
    case "code_review":
    case "e2e_verification":
    case "conflict_resolution":
      return task.riskTier === "external_public_action"
        ? {
            kind: task.sourceType === "pr" ? "comment_pr" : "comment_issue",
            repoSlug,
            ...(task.sourceType === "pr"
              ? { prNumber: refNum ?? undefined }
              : { issueNumber: refNum ?? undefined }),
            body: draftBody,
          }
        : null;
  }
}

export class ExecutionPipeline {
  private readonly workspacesRoot: string;
  private readonly inFlightFinalTaskIds = new Set<string>();
  private readonly repoLocks: RepoLockManager;
  private readonly jobs: ExecutionJobRegistry;

  constructor(
    private readonly repos: DbRepositories,
    private readonly git: GitAdapter,
    private readonly gh: GhAdapter,
    private readonly agentCli: AgentCliRunner,
    private readonly policy: CategoryPolicyEngine,
    private readonly telemetry: TelemetryService,
    workspacesRoot?: string,
    repoLocks?: RepoLockManager,
    jobs?: ExecutionJobRegistry,
  ) {
    this.workspacesRoot = resolveReposDir(workspacesRoot);
    this.repoLocks = repoLocks ?? new RepoLockManager();
    this.jobs = jobs ?? new ExecutionJobRegistry();
  }

  private dispatchTask(taskId: string): { task: KanbanTask; repo: Repository } {
    const initialTask = this.repos.tasks.getById(taskId);
    if (!initialTask) {
      throw new TaskNotFoundError(taskId);
    }

    if (initialTask.status !== "queued_for_approval") {
      throw new InvalidTaskTransitionError(
        `Cannot approve task ${taskId} from status '${initialTask.status}'. Expected 'queued_for_approval'.`,
      );
    }

    const repo = this.repos.repos.getById(initialTask.repoId);
    if (!repo) {
      throw new Error(`Repository not found for task ${taskId}: ${initialTask.repoId}`);
    }

    const dispatched = this.repos.tasks.transitionStatus(taskId, ["queued_for_approval"], {
      status: "approved_dispatched",
    });
    if (!dispatched) {
      throw new InvalidTaskTransitionError(
        `Cannot approve task ${taskId} because its status changed concurrently.`,
      );
    }

    this.jobs.register(`task:${dispatched.id}`);
    this.telemetry.emitActivity({
      botId: dispatched.assignedBotId,
      repoId: dispatched.repoId,
      taskId: dispatched.id,
      eventType: "task_approved",
      status: "info",
      message: `Approved "${dispatched.title}" for worker execution.`,
    });
    this.telemetry.emitStateChanged("task", "updated", dispatched.id);

    return { task: dispatched, repo };
  }

  async approveAndExecute(taskId: string): Promise<KanbanTask> {
    const { task, repo } = this.dispatchTask(taskId);
    return this.executeDispatchedTask(task, repo);
  }

  startApproveAsync(taskId: string): KanbanTask {
    const { task, repo } = this.dispatchTask(taskId);
    void this.executeDispatchedTask(task, repo);
    return task;
  }

  cancelTask(taskId: string): KanbanTask {
    const existing = this.repos.tasks.getById(taskId);
    if (!existing) {
      throw new TaskNotFoundError(taskId);
    }
    const updated = this.repos.tasks.transitionStatus(taskId, ["approved_dispatched", "auditing"], {
      status: "waiting_for_approval",
      blockingReasons: appendUniqueReason(
        existing.blockingReasons,
        "CANCELLED_BY_USER: Task execution was cancelled by user.",
      ),
    });
    if (!updated) {
      throw new InvalidTaskTransitionError(
        `Cannot cancel task ${taskId} from status '${existing.status}'.`,
      );
    }
    this.jobs.cancel(`task:${taskId}`);
    for (const botId of [existing.assignedBotId, existing.auditorBotId]) {
      if (!botId) continue;
      const bot = this.repos.bots.getById(botId);
      if (bot && bot.currentTaskId === taskId && bot.status === "running") {
        this.repos.bots.setIdle(botId);
        this.telemetry.emitStateChanged("bot", "updated", botId);
      }
    }
    this.telemetry.emitActivity({
      botId: existing.assignedBotId,
      repoId: existing.repoId,
      taskId,
      eventType: "task_cancelled",
      status: "warning",
      message: `Cancelled execution of "${existing.title}".`,
    });
    this.telemetry.emitStateChanged("task", "updated", taskId);
    return updated;
  }

  updateDraftPayload(taskId: string, patch: UpdateTaskDraftRequest): KanbanTask {
    const task = this.repos.tasks.getById(taskId);
    if (!task) {
      throw new TaskNotFoundError(taskId);
    }
    if (task.status !== "waiting_for_approval") {
      throw new InvalidTaskTransitionError(
        `Cannot edit draft payload for task ${taskId} from status '${task.status}'. Expected 'waiting_for_approval'.`,
      );
    }
    const repo = this.repos.repos.getById(task.repoId);
    if (!repo) {
      throw new Error(`Repository not found for task ${taskId}: ${task.repoId}`);
    }
    const basePayload =
      task.workerResult?.draftPayload ?? buildDefaultDraftPayload(task, repo, null, "");
    if (!basePayload) {
      throw new InvalidTaskTransitionError(
        `Task ${taskId} does not have a public draft payload to edit.`,
      );
    }

    if (patch.headBranch !== undefined) {
      const check = validateBranchName(patch.headBranch);
      if (!check.ok) throw new InvalidTaskTransitionError(check.error);
    }
    if (patch.baseBranch !== undefined) {
      const check = validateBranchName(patch.baseBranch);
      if (!check.ok) throw new InvalidTaskTransitionError(check.error);
    }

    const updatedPayload: DraftPublicPayload = {
      ...basePayload,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.commitMessage !== undefined ? { commitMessage: patch.commitMessage } : {}),
      ...(patch.headBranch !== undefined ? { headBranch: patch.headBranch.trim() } : {}),
      ...(patch.baseBranch !== undefined ? { baseBranch: patch.baseBranch.trim() } : {}),
      ...(patch.mergeMethod !== undefined ? { mergeMethod: patch.mergeMethod } : {}),
      ...(patch.reviewEvent !== undefined ? { reviewEvent: patch.reviewEvent } : {}),
      ...(patch.labels !== undefined ? { labels: sanitizeLabelsOrAssignees(patch.labels) } : {}),
      ...(patch.assignees !== undefined
        ? { assignees: sanitizeLabelsOrAssignees(patch.assignees) }
        : {}),
      ...(patch.closeAfterComment !== undefined
        ? { closeAfterComment: patch.closeAfterComment }
        : {}),
      repoSlug: `${repo.owner}/${repo.name}`,
      kind: basePayload.kind,
    };

    const nextWorkerResult: WorkerExecutionResult = task.workerResult
      ? { ...task.workerResult, draftPayload: updatedPayload }
      : {
          botId: task.assignedBotId ?? "manual",
          botName: "Manual Draft",
          success: true,
          summary: "Draft payload edited by user.",
          durationMs: 0,
          checksPassed: true,
          checkOutput: "",
          hasMergeConflicts: false,
          conflictFiles: [],
          draftPayload: updatedPayload,
          artifacts: [],
          executedAt: new Date().toISOString(),
        };

    const updated =
      this.repos.tasks.update(taskId, {
        workerResult: nextWorkerResult,
      }) ?? task;

    this.telemetry.emitActivity({
      botId: task.assignedBotId,
      repoId: task.repoId,
      taskId,
      eventType: "task_draft_updated",
      status: "info",
      message: `Updated draft payload (${updatedPayload.kind}) for "${task.title}".`,
    });
    this.telemetry.emitStateChanged("task", "updated", taskId);
    return updated;
  }

  private async executeDispatchedTask(
    initialTask: KanbanTask,
    repo: Repository,
  ): Promise<KanbanTask> {
    let task = initialTask;

    try {
      // Hard code-enforced guard for Open Source Contributor implementation/PR actions.
      if (task.category === "contributor" && task.actionType === "open_pr") {
        const guard = await this.policy.assertContributorPreImplementationGuard(
          repo,
          task,
          this.gh,
        );
        if (!guard.allowed) {
          const reason =
            guard.blockingReason ??
            "CONTRIBUTION_ATTRIBUTION_REQUIRED: Repository guidelines require claiming or attribution approval before starting implementation.";
          const blockedTask =
            this.repos.tasks.update(task.id, {
              status: "waiting_for_approval",
              attributionVerified: guard.attributionVerified,
              guidelinesChecked: guard.guidelinesChecked,
              blockingReasons: appendUniqueReason(task.blockingReasons, reason),
            }) ?? task;

          this.telemetry.emitActivity({
            botId: task.assignedBotId,
            repoId: task.repoId,
            taskId: task.id,
            eventType: "policy_blocked",
            status: "warning",
            message: reason,
            metadata: {
              category: task.category,
              actionType: task.actionType,
              attributionRule: repo.attributionRule,
            },
          });
          this.telemetry.emitStateChanged("task", "updated", task.id);
          return blockedTask;
        }

        task =
          this.repos.tasks.update(task.id, {
            attributionVerified: guard.attributionVerified,
            guidelinesChecked: guard.guidelinesChecked,
          }) ?? task;
      }

      const workerResult = await this.runWorkerPhase(task, repo);
      task =
        this.repos.tasks.update(task.id, {
          workerResult,
          status: "auditing",
        }) ?? task;
      this.telemetry.emitStateChanged("task", "updated", task.id);

      const auditorResult = await this.runAuditorPhase(task, repo, workerResult);
      task =
        this.repos.tasks.update(task.id, {
          auditorResult,
        }) ?? task;

      const gate = evaluateRiskGate(task, workerResult, auditorResult);
      const repoSlug = `${repo.owner}/${repo.name}`;

      if (gate.shouldExecuteMerge) {
        const prNumber =
          workerResult.draftPayload?.prNumber ?? parseNumericRef(task.sourceRef) ?? undefined;
        if (prNumber === undefined) {
          const waitingReasons = appendUniqueReason(
            gate.blockingReasons,
            `MERGE_FAILED: Invalid PR number reference '${task.sourceRef}'.`,
          );
          const waitingTask =
            this.repos.tasks.update(task.id, {
              status: "waiting_for_approval",
              blockingReasons: waitingReasons,
            }) ?? task;
          this.telemetry.emitStateChanged("task", "updated", task.id);
          return waitingTask;
        }
        const mergeMethod = workerResult.draftPayload?.mergeMethod ?? "squash";
        try {
          const mergeResult = await this.gh.mergePr(repoSlug, prNumber, mergeMethod);
          if (mergeResult.merged) {
            const doneTask =
              this.repos.tasks.update(task.id, {
                status: "done",
                blockingReasons: [],
              }) ?? task;

            this.telemetry.emitActivity({
              botId: task.auditorBotId,
              repoId: task.repoId,
              taskId: task.id,
              eventType: "task_merged",
              status: "success",
              message: `Merged PR #${prNumber} on ${repoSlug}: ${mergeResult.message}`,
              durationMs: workerResult.durationMs + auditorResult.durationMs,
            });
            this.telemetry.emitStateChanged("task", "updated", task.id);
            return doneTask;
          }

          const waitingReasons = appendUniqueReason(
            gate.blockingReasons,
            `MERGE_FAILED: ${mergeResult.message}`,
          );
          const waitingTask =
            this.repos.tasks.update(task.id, {
              status: "waiting_for_approval",
              blockingReasons: waitingReasons,
            }) ?? task;

          this.telemetry.emitActivity({
            botId: task.auditorBotId,
            repoId: task.repoId,
            taskId: task.id,
            eventType: "task_waiting_approval",
            status: "warning",
            message: `PR #${prNumber} merge did not complete: ${mergeResult.message}`,
          });
          this.telemetry.emitStateChanged("task", "updated", task.id);
          return waitingTask;
        } catch (error) {
          const errMsg = error instanceof Error ? error.message : String(error);
          const waitingReasons = appendUniqueReason(gate.blockingReasons, `MERGE_ERROR: ${errMsg}`);
          const waitingTask =
            this.repos.tasks.update(task.id, {
              status: "waiting_for_approval",
              blockingReasons: waitingReasons,
            }) ?? task;

          this.telemetry.emitActivity({
            botId: task.auditorBotId,
            repoId: task.repoId,
            taskId: task.id,
            eventType: "task_waiting_approval",
            status: "error",
            message: `PR #${prNumber} merge threw error: ${errMsg}`,
          });
          this.telemetry.emitStateChanged("task", "updated", task.id);
          return waitingTask;
        }
      }

      const finalTask =
        this.repos.tasks.update(task.id, {
          status: gate.nextStatus,
          blockingReasons: gate.blockingReasons,
        }) ?? task;

      this.telemetry.emitActivity({
        botId: task.auditorBotId ?? task.assignedBotId,
        repoId: task.repoId,
        taskId: task.id,
        eventType: gate.nextStatus === "done" ? "task_done" : "task_waiting_approval",
        status: gate.nextStatus === "done" ? "success" : "warning",
        message:
          gate.nextStatus === "done"
            ? `Completed "${finalTask.title}" (${finalTask.riskTier}).`
            : `Paused "${finalTask.title}" in waiting_for_approval.`,
        durationMs: workerResult.durationMs + auditorResult.durationMs,
        metadata: {
          riskTier: finalTask.riskTier,
          blockingReasons: gate.blockingReasons,
        },
      });
      this.telemetry.emitStateChanged("task", "updated", task.id);
      return finalTask;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const recovered =
        this.repos.tasks.update(task.id, {
          status: "waiting_for_approval",
          blockingReasons: appendUniqueReason(task.blockingReasons, `PIPELINE_ERROR: ${errMsg}`),
        }) ?? task;
      this.telemetry.emitActivity({
        botId: task.assignedBotId,
        repoId: task.repoId,
        taskId: task.id,
        eventType: "pipeline_error",
        status: "error",
        message: `Unexpected pipeline error for "${task.title}": ${errMsg}`,
      });
      this.telemetry.emitStateChanged("task", "updated", task.id);
      return recovered;
    } finally {
      this.jobs.clear(`task:${task.id}`);
    }
  }

  async approveFinalExecution(taskId: string): Promise<KanbanTask> {
    if (this.inFlightFinalTaskIds.has(taskId)) {
      throw new InvalidTaskTransitionError(
        `Final execution is already in progress for task ${taskId}.`,
      );
    }

    const task = this.repos.tasks.getById(taskId);
    if (!task) {
      throw new TaskNotFoundError(taskId);
    }

    if (task.status !== "waiting_for_approval") {
      throw new InvalidTaskTransitionError(
        `Cannot run final approval for task ${taskId} from status '${task.status}'. Expected 'waiting_for_approval'.`,
      );
    }

    this.inFlightFinalTaskIds.add(taskId);
    try {
      const repo = this.repos.repos.getById(task.repoId);
      if (!repo) {
        throw new Error(`Repository not found for task ${taskId}: ${task.repoId}`);
      }

      // Re-enforce contributor guard before any public PR/implementation execution.
      if (task.category === "contributor" && task.actionType === "open_pr") {
        const guard = await this.policy.assertContributorPreImplementationGuard(
          repo,
          task,
          this.gh,
        );
        if (!guard.allowed) {
          const reason =
            guard.blockingReason ??
            "CONTRIBUTION_ATTRIBUTION_REQUIRED: Repository guidelines require claiming or attribution approval before starting implementation.";
          const blocked =
            this.repos.tasks.update(task.id, {
              status: "waiting_for_approval",
              attributionVerified: guard.attributionVerified,
              guidelinesChecked: guard.guidelinesChecked,
              blockingReasons: appendUniqueReason(task.blockingReasons, reason),
            }) ?? task;

          this.telemetry.emitActivity({
            botId: task.assignedBotId,
            repoId: task.repoId,
            taskId: task.id,
            eventType: "policy_blocked",
            status: "warning",
            message: reason,
          });
          this.telemetry.emitStateChanged("task", "updated", task.id);
          return blocked;
        }
      }

      const payload =
        task.workerResult?.draftPayload ?? buildDefaultDraftPayload(task, repo, null, "");
      const repoSlug = `${repo.owner}/${repo.name}`;
      const workspacePath =
        repo.localPath ?? resolveRepoCheckoutPath(this.workspacesRoot, repo.owner, repo.name);
      const startTime = Date.now();

      try {
        let publishedUrl: string | null = null;
        if (payload) {
          publishedUrl = await this.repoLocks.withRepoLock(repo.id, () =>
            this.executeDraftPayload(
              payload,
              repoSlug,
              workspacePath,
              repo.defaultBranch,
              repo.category,
            ),
          );
        }

        const doneTask =
          this.repos.tasks.update(task.id, {
            status: "done",
            blockingReasons: [],
            publishedUrl,
            ...(task.actionType === "claim_or_attribution" ? { attributionVerified: true } : {}),
          }) ?? task;

        this.telemetry.emitActivity({
          botId: task.assignedBotId,
          repoId: task.repoId,
          taskId: task.id,
          eventType: "task_final_executed",
          status: "success",
          message: `Published final action (${payload?.kind ?? task.actionType}) for "${doneTask.title}".`,
          durationMs: Date.now() - startTime,
          metadata: { kind: payload?.kind ?? task.actionType },
        });
        this.telemetry.emitStateChanged("task", "updated", task.id);
        return doneTask;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const updated =
          this.repos.tasks.update(task.id, {
            status: "waiting_for_approval",
            blockingReasons: appendUniqueReason(
              task.blockingReasons,
              `FINAL_EXECUTION_FAILED: ${errorMessage}`,
            ),
          }) ?? task;

        this.telemetry.emitActivity({
          botId: task.assignedBotId,
          repoId: task.repoId,
          taskId: task.id,
          eventType: "task_final_failed",
          status: "error",
          message: `Final execution failed for "${task.title}": ${errorMessage}`,
          durationMs: Date.now() - startTime,
        });
        this.telemetry.emitStateChanged("task", "updated", task.id);
        return updated;
      }
    } finally {
      this.inFlightFinalTaskIds.delete(taskId);
    }
  }

  async rejectTask(taskId: string, reason?: string): Promise<KanbanTask> {
    const existing = this.repos.tasks.getById(taskId);
    if (!existing) {
      throw new TaskNotFoundError(taskId);
    }

    const rejected = this.repos.tasks.transitionStatus(
      taskId,
      ["queued_for_approval", "waiting_for_approval"],
      {
        status: "rejected",
      },
    );
    if (!rejected) {
      throw new InvalidTaskTransitionError(
        `Cannot reject task ${taskId} from status '${existing.status}'. Only queued_for_approval or waiting_for_approval tasks can be rejected.`,
      );
    }

    const trimmedReason = reason?.trim();
    const finalTask = trimmedReason
      ? (this.repos.tasks.appendComment(taskId, "user", `Rejected: ${trimmedReason}`) ?? rejected)
      : rejected;

    this.telemetry.emitActivity({
      botId: existing.assignedBotId,
      repoId: existing.repoId,
      taskId: existing.id,
      eventType: "task_rejected",
      status: "info",
      message: trimmedReason
        ? `Rejected "${existing.title}": ${trimmedReason}`
        : `Rejected "${existing.title}".`,
    });
    this.telemetry.emitStateChanged("task", "updated", taskId);
    return finalTask;
  }

  private async runWorkerPhase(task: KanbanTask, repo: Repository): Promise<WorkerExecutionResult> {
    const workerBot =
      (task.assignedBotId ? this.repos.bots.getById(task.assignedBotId) : null) ??
      this.repos.bots.getByRole("implementer") ??
      this.repos.bots.getByRole("triage");

    const botId = workerBot?.id ?? "worker";
    const botName = workerBot?.name ?? "Worker";
    const repoSlug = `${repo.owner}/${repo.name}`;
    const workspacePath =
      repo.localPath ?? resolveRepoCheckoutPath(this.workspacesRoot, repo.owner, repo.name);
    const startTime = Date.now();

    if (workerBot) {
      this.repos.bots.setRunning(workerBot.id, `Working on ${task.title}`, task.id);
      this.telemetry.emitStateChanged("bot", "updated", workerBot.id);
    }

    this.telemetry.emitActivity({
      botId: workerBot?.id ?? null,
      repoId: repo.id,
      taskId: task.id,
      eventType: "worker_started",
      status: "running",
      message: `${botName} started working on "${task.title}" (${task.actionType}).`,
    });

    try {
      let issueDetail: GhIssueDetail | null = null;
      let prDetail: GhPullRequestDetail | null = null;

      if (task.sourceType === "issue") {
        const issueNum = parseNumericRef(task.sourceRef);
        if (issueNum !== null) {
          try {
            issueDetail = await this.gh.viewIssue(repoSlug, issueNum);
          } catch {
            // Issue lookup may not apply in synthetic tests; continue safely.
          }
        }
      } else if (task.sourceType === "pr") {
        const prNum = parseNumericRef(task.sourceRef);
        if (prNum !== null) {
          try {
            prDetail = await this.gh.viewPr(repoSlug, prNum);
          } catch {
            // PR lookup may not apply in synthetic tests; continue safely.
          }
        }
      }

      let checksPassed = true;
      let checkOutput = "";
      let hasMergeConflicts = prDetail?.mergeable === "CONFLICTING";
      let conflictFiles: string[] = [];
      let gitError: string | null = null;
      const artifacts: string[] = [];

      try {
        const cloneRes = await this.git.ensureClone(repo.url, workspacePath, repo.defaultBranch);
        artifacts.push(cloneRes.repoPath);
        if (repo.localPath !== cloneRes.repoPath) {
          this.repos.repos.update(repo.id, { localPath: cloneRes.repoPath });
          this.telemetry.emitStateChanged("repository", "updated", repo.id);
        }
        await this.git.fetch(cloneRes.repoPath);

        if (task.actionType === "open_pr") {
          const branchName = `vesper/task-${task.id.slice(0, 8)}`;
          const checkout = await this.git.checkoutBranch(cloneRes.repoPath, branchName, true);
          if (!checkout.ok) {
            gitError = checkout.stderr || `Failed to checkout branch ${branchName}`;
          } else {
            artifacts.push(`branch:${checkout.branch}`);
          }
        }

        if (prDetail) {
          const conflictRes = await this.git.detectMergeConflicts(
            cloneRes.repoPath,
            prDetail.baseRefName,
            prDetail.headRefName,
          );
          if (conflictRes.hasConflicts) {
            hasMergeConflicts = true;
            conflictFiles = conflictRes.conflictFiles;
          }
        }

        const checkRes = await this.git.runWorkspaceChecks(cloneRes.repoPath);
        checksPassed = checkRes.passed;
        checkOutput = checkRes.output;
        if (prDetail && !prDetail.checksPassing) {
          checksPassed = false;
          checkOutput = checkOutput
            ? `${checkOutput}\nPR remote checks are failing.`
            : "PR remote checks are failing.";
        }
      } catch (error) {
        gitError = error instanceof Error ? error.message : String(error);
      }

      let cliCommand: string | undefined;
      let cliExitCode: number | undefined;
      let cliParsed: Record<string, unknown> | null = null;
      let cliStdout = "";
      let cliError: string | null = null;

      if (workerBot && !gitError) {
        const prompt = [
          `Execute worker step for task "${task.title}" (${task.actionType}, category=${task.category}).`,
          `Repository: ${repoSlug}`,
          `Proposed action: ${task.proposedAction}`,
          issueDetail ? `Issue #${issueDetail.number}: ${issueDetail.title}` : "",
          prDetail
            ? `PR #${prDetail.number}: ${prDetail.title} (mergeable=${prDetail.mergeable}, checksPassing=${prDetail.checksPassing})`
            : "",
          `Workspace checks passed: ${checksPassed}`,
          "IMPORTANT: Do NOT perform any public GitHub writes or merges. Produce a JSON draftPayload if public action is needed.",
        ]
          .filter(Boolean)
          .join("\n");

        try {
          const cliRes = await this.agentCli.run({
            provider: workerBot.cliProvider,
            prompt,
            model: workerBot.model || undefined,
            customCommand: workerBot.customCommand,
            cwd: workspacePath,
          });
          cliCommand = `${cliRes.command} (${cliRes.provider}${workerBot.model ? ` / ${workerBot.model}` : ""})`;
          cliExitCode = cliRes.exitCode;
          cliParsed = cliRes.parsedJson;
          cliStdout = cliRes.stdout;
          if (cliRes.exitCode !== 0) {
            cliError = cliRes.errorMessage ?? `Worker CLI exited with code ${cliRes.exitCode}.`;
          }
        } catch (error) {
          cliExitCode = 1;
          cliError = error instanceof Error ? error.message : String(error);
        }
      }

      const draftPayload = buildDefaultDraftPayload(task, repo, cliParsed, cliStdout);
      const success = !gitError && !cliError;
      const summary =
        gitError ??
        cliError ??
        (typeof cliParsed?.summary === "string" && cliParsed.summary.trim()
          ? cliParsed.summary.trim()
          : cliStdout.trim() || `Executed ${task.actionType} via ${botName}.`);

      const durationMs = Date.now() - startTime;
      const result: WorkerExecutionResult = {
        botId,
        botName,
        success,
        summary,
        durationMs,
        checksPassed,
        checkOutput,
        hasMergeConflicts,
        conflictFiles,
        cliCommand,
        cliExitCode,
        draftPayload,
        artifacts,
        executedAt: new Date().toISOString(),
      };

      this.telemetry.emitActivity({
        botId: workerBot?.id ?? null,
        repoId: repo.id,
        taskId: task.id,
        eventType: "worker_completed",
        status: success && checksPassed && !hasMergeConflicts ? "success" : "warning",
        message: `${botName} finished worker phase: ${summary}`,
        durationMs,
        metadata: {
          checksPassed,
          hasMergeConflicts,
          hasDraftPayload: Boolean(draftPayload),
        },
      });

      return result;
    } finally {
      if (workerBot) {
        this.repos.bots.setIdle(workerBot.id);
        this.telemetry.emitStateChanged("bot", "updated", workerBot.id);
      }
    }
  }

  private async runAuditorPhase(
    task: KanbanTask,
    repo: Repository,
    workerResult: WorkerExecutionResult,
  ): Promise<AuditorValidationResult> {
    const auditorBot =
      (task.auditorBotId ? this.repos.bots.getById(task.auditorBotId) : null) ??
      this.repos.bots.getByRole("auditor");

    const auditorBotId = auditorBot?.id ?? "auditor";
    const auditorBotName = auditorBot?.name ?? "Sentinel-Auditor";
    const startTime = Date.now();

    if (auditorBot) {
      this.repos.bots.setRunning(auditorBot.id, `Auditing ${task.title}`, task.id);
      this.telemetry.emitStateChanged("bot", "updated", auditorBot.id);
    }

    this.telemetry.emitActivity({
      botId: auditorBot?.id ?? null,
      repoId: repo.id,
      taskId: task.id,
      eventType: "auditor_started",
      status: "running",
      message: `${auditorBotName} started auditing "${task.title}".`,
    });

    try {
      const findings: string[] = [];
      const checksVerified =
        workerResult.success && workerResult.checksPassed && !workerResult.hasMergeConflicts;

      if (!workerResult.success) {
        findings.push(workerResult.summary || "Worker execution failed.");
      }
      if (!workerResult.checksPassed) {
        findings.push(
          `Workspace checks failed: ${workerResult.checkOutput || "test/check command failed"}`,
        );
      }
      if (workerResult.hasMergeConflicts) {
        findings.push(
          workerResult.conflictFiles.length > 0
            ? `Unresolved merge conflicts in: ${workerResult.conflictFiles.join(", ")}`
            : "Unresolved merge conflicts detected on PR branch.",
        );
      }

      const policyCompliant = !(
        task.category === "contributor" &&
        task.actionType === "open_pr" &&
        (!task.guidelinesChecked || !task.attributionVerified)
      );
      if (!policyCompliant) {
        findings.push(
          "CONTRIBUTION_ATTRIBUTION_REQUIRED: Contributor guidelines and attribution must be verified.",
        );
      }

      let cliPassed = true;
      let cliSummary = "";
      if (auditorBot) {
        const prompt = [
          `Audit worker execution for task "${task.title}" (${task.actionType}, riskTier=${task.riskTier}).`,
          `Worker success: ${workerResult.success}`,
          `Checks passed: ${workerResult.checksPassed}`,
          `Merge conflicts: ${workerResult.hasMergeConflicts}`,
          `Policy compliant: ${policyCompliant}`,
          `Worker summary: ${workerResult.summary}`,
          'Respond with JSON: { "passed": boolean, "summary": string, "findings": string[] }.',
        ].join("\n");

        try {
          const cliRes = await this.agentCli.run({
            provider: auditorBot.cliProvider,
            prompt,
            model: auditorBot.model || undefined,
            customCommand: auditorBot.customCommand,
            cwd: repo.localPath ?? undefined,
          });
          if (cliRes.exitCode !== 0) {
            cliPassed = false;
            findings.push(
              cliRes.errorMessage ?? `Auditor CLI exited with code ${cliRes.exitCode}.`,
            );
          } else if (cliRes.parsedJson) {
            if (typeof cliRes.parsedJson.summary === "string") {
              cliSummary = cliRes.parsedJson.summary.trim();
            }
            if (cliRes.parsedJson.passed === false) {
              cliPassed = false;
              const rawFindings = cliRes.parsedJson.findings;
              if (Array.isArray(rawFindings)) {
                for (const f of rawFindings) {
                  if (typeof f === "string" && f.trim()) {
                    findings.push(f.trim());
                  }
                }
              }
              if (findings.length === 0) {
                findings.push(cliSummary || "Auditor rejected worker output.");
              }
            }
          }
        } catch (error) {
          cliPassed = false;
          findings.push(error instanceof Error ? error.message : String(error));
        }
      }

      const passed = checksVerified && policyCompliant && cliPassed && findings.length === 0;
      const summary =
        cliSummary ||
        (passed
          ? `Audit passed: checks verified and ${repo.category} policy compliant.`
          : `Audit failed with ${findings.length} finding(s): ${findings[0] ?? "validation failed"}`);

      const durationMs = Date.now() - startTime;
      const result: AuditorValidationResult = {
        auditorBotId,
        auditorBotName,
        passed,
        summary,
        checksVerified,
        policyCompliant,
        findings,
        durationMs,
        auditedAt: new Date().toISOString(),
      };

      this.telemetry.emitActivity({
        botId: auditorBot?.id ?? null,
        repoId: repo.id,
        taskId: task.id,
        eventType: passed ? "auditor_passed" : "auditor_failed",
        status: passed ? "success" : "warning",
        message: `${auditorBotName}: ${summary}`,
        durationMs,
        metadata: { passed, checksVerified, policyCompliant, findings },
      });

      return result;
    } finally {
      if (auditorBot) {
        this.repos.bots.setIdle(auditorBot.id);
        this.telemetry.emitStateChanged("bot", "updated", auditorBot.id);
      }
    }
  }

  private async executeDraftPayload(
    payload: DraftPublicPayload,
    repoSlug: string,
    workspacePath: string,
    defaultBranch: string,
    category: Repository["category"],
  ): Promise<string | null> {
    const requirePositiveInt = (val: number | undefined, label: string): number => {
      if (typeof val !== "number" || !Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid or missing ${label} for draft payload '${payload.kind}'.`);
      }
      return val;
    };

    switch (payload.kind) {
      case "comment_issue": {
        const res = await this.gh.commentIssue(
          repoSlug,
          requirePositiveInt(payload.issueNumber, "issueNumber"),
          payload.body ?? "",
        );
        return res.url || null;
      }
      case "label_issue": {
        const issueNumber = requirePositiveInt(payload.issueNumber, "issueNumber");
        await this.gh.labelIssue(repoSlug, issueNumber, sanitizeLabelsOrAssignees(payload.labels));
        return `https://github.com/${repoSlug}/issues/${issueNumber}`;
      }
      case "assign_issue": {
        const issueNumber = requirePositiveInt(payload.issueNumber, "issueNumber");
        await this.gh.assignIssue(
          repoSlug,
          issueNumber,
          sanitizeLabelsOrAssignees(payload.assignees),
        );
        return `https://github.com/${repoSlug}/issues/${issueNumber}`;
      }
      case "comment_pr": {
        const res = await this.gh.commentPr(
          repoSlug,
          requirePositiveInt(payload.prNumber, "prNumber"),
          payload.body ?? "",
        );
        return res.url || null;
      }
      case "review_pr": {
        const prNumber = requirePositiveInt(payload.prNumber, "prNumber");
        await this.gh.reviewPr(
          repoSlug,
          prNumber,
          payload.reviewEvent ?? "COMMENT",
          payload.body ?? "",
        );
        if (payload.closeAfterComment) {
          await this.gh.closePr(repoSlug, prNumber);
        }
        return `https://github.com/${repoSlug}/pull/${prNumber}`;
      }
      case "close_pr": {
        const prNumber = requirePositiveInt(payload.prNumber, "prNumber");
        await this.gh.closePr(repoSlug, prNumber, payload.body);
        return `https://github.com/${repoSlug}/pull/${prNumber}`;
      }
      case "merge_pr": {
        const prNumber = requirePositiveInt(payload.prNumber, "prNumber");
        const mergeRes = await this.gh.mergePr(repoSlug, prNumber, payload.mergeMethod ?? "squash");
        if (!mergeRes.merged) {
          throw new Error(mergeRes.message || "Pull request merge failed.");
        }
        return `https://github.com/${repoSlug}/pull/${prNumber}`;
      }
      case "create_issue": {
        const res = await this.gh.createIssue(
          repoSlug,
          payload.title ?? "Automated issue report",
          payload.body ?? "",
          sanitizeLabelsOrAssignees(payload.labels),
        );
        return res.url || null;
      }
      case "create_pr": {
        const headBranchCheck = validateBranchName(payload.headBranch ?? "vesper/auto-pr");
        if (!headBranchCheck.ok) {
          throw new Error(headBranchCheck.error);
        }
        const baseBranchCheck = validateBranchName(payload.baseBranch ?? defaultBranch);
        if (!baseBranchCheck.ok) {
          throw new Error(baseBranchCheck.error);
        }
        const pushRes = await this.git.commitAndPush(
          workspacePath,
          headBranchCheck.value,
          payload.commitMessage ?? `feat: ${payload.title ?? "automated changes"}`,
        );
        let prHeadRef = headBranchCheck.value;
        if (!pushRes.pushed) {
          let forkPushed = false;
          if (
            category === "contributor" &&
            pushRes.committed &&
            "ensureFork" in this.gh &&
            typeof this.gh.ensureFork === "function" &&
            "pushBranchToRemote" in this.git &&
            typeof this.git.pushBranchToRemote === "function"
          ) {
            const fork = await (
              this.gh as {
                ensureFork: (
                  slug: string,
                ) => Promise<{ forkOwner: string; forkSlug: string; cloneUrl: string } | null>;
              }
            ).ensureFork(repoSlug);
            if (fork) {
              const forkPush = await (
                this.git as {
                  pushBranchToRemote: (
                    p: string,
                    r: string,
                    u: string,
                    b: string,
                  ) => Promise<{ pushed: boolean; message: string }>;
                }
              ).pushBranchToRemote(workspacePath, "fork", fork.cloneUrl, headBranchCheck.value);
              if (forkPush.pushed) {
                forkPushed = true;
                prHeadRef = `${fork.forkOwner}:${headBranchCheck.value}`;
              }
            }
          }
          if (!forkPushed) {
            throw new Error(pushRes.message || "Failed to push branch before opening PR.");
          }
        }
        const res = await this.gh.createPr(
          repoSlug,
          payload.title ?? "Automated pull request",
          payload.body ?? "",
          prHeadRef,
          baseBranchCheck.value,
        );
        return res.url || null;
      }
      case "iterate_pr": {
        const prNumber = requirePositiveInt(payload.prNumber, "prNumber");
        if (payload.headBranch) {
          const headBranchCheck = validateBranchName(payload.headBranch);
          if (!headBranchCheck.ok) {
            throw new Error(headBranchCheck.error);
          }
          const pushRes = await this.git.commitAndPush(
            workspacePath,
            headBranchCheck.value,
            payload.commitMessage ?? "chore: address PR review feedback",
          );
          if (!pushRes.pushed) {
            throw new Error(pushRes.message || "Failed to push updated PR branch.");
          }
        }
        const res = await this.gh.commentPr(
          repoSlug,
          prNumber,
          payload.body ?? "Updated PR to address review feedback.",
        );
        return res.url || `https://github.com/${repoSlug}/pull/${prNumber}`;
      }
    }
  }
}
