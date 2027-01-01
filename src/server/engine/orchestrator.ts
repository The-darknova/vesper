import { randomUUID } from "node:crypto";
import type { AgentCliRunner, CategoryPolicyEngine } from "../../shared/contracts.js";
import type {
  BotRole,
  KanbanTask,
  RiskTier,
  SubAgentReport,
  TaskActionType,
  TaskComment,
  TaskTurn,
} from "../../shared/types.js";
import { cleanAgentSummary } from "../adapters/agent-cli.js";
import type { DbRepositories } from "../db/repositories.js";
import { DEFAULT_BOT_ROLE_PROMPTS } from "../db/seed.js";
import { computeRiskTierForAction } from "../policy/category-rules.js";
import type { TelemetryService } from "./telemetry.js";

const VALID_ACTION_TYPES = new Set<TaskActionType>([
  "internal_triage",
  "code_review",
  "e2e_verification",
  "conflict_resolution",
  "validated_merge",
  "public_comment",
  "claim_or_attribution",
  "open_pr",
  "iterate_pr",
  "file_issue",
  "reject_pr",
]);

function roleForActionType(actionType: TaskActionType): BotRole {
  switch (actionType) {
    case "internal_triage":
    case "public_comment":
      return "triage";
    case "code_review":
    case "validated_merge":
    case "reject_pr":
      return "reviewer";
    case "e2e_verification":
      return "e2e_tester";
    case "conflict_resolution":
      return "conflict_resolver";
    case "claim_or_attribution":
    case "open_pr":
    case "iterate_pr":
    case "file_issue":
      return "implementer";
  }
}

export class TaskNotFoundError extends Error {
  constructor(taskId: string) {
    super(`Kanban task not found: ${taskId}`);
    this.name = "TaskNotFoundError";
  }
}

export class InvalidTaskTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTaskTransitionError";
  }
}

export class OrchestratorEngine {
  constructor(
    private readonly repos: DbRepositories,
    private readonly agentCli: AgentCliRunner,
    private readonly policy: CategoryPolicyEngine,
    private readonly telemetry: TelemetryService,
  ) {}

  formulateProposalsFromReports(checkerRunId: string, reports: SubAgentReport[]): KanbanTask[] {
    const createdTasks: KanbanTask[] = [];
    const auditorBot = this.repos.bots.getByRole("auditor");

    for (const report of reports) {
      const duplicate = this.repos.tasks.findActiveDuplicate(
        report.repoId,
        report.sourceType,
        report.sourceRef,
        report.actionType,
      );
      if (duplicate) {
        continue;
      }

      const preferredRole = roleForActionType(report.actionType);
      const assignedBot = this.repos.bots.getByRole(preferredRole);
      const initialTurn: TaskTurn = {
        id: randomUUID(),
        turnNumber: 1,
        phase: "checker",
        botId: report.botId || assignedBot?.id || null,
        botName: report.botName || "Atlas-Checker",
        status: "info",
        summary: cleanAgentSummary(report.proposedAction || report.description),
        details: report.description !== report.proposedAction ? report.description : undefined,
        durationMs: 0,
        createdAt: new Date().toISOString(),
      };

      const created = this.repos.tasks.create({
        repoId: report.repoId,
        checkerRunId,
        category: report.category,
        sourceType: report.sourceType,
        sourceRef: report.sourceRef,
        title: report.title,
        description: report.description,
        proposedAction: report.proposedAction,
        actionType: report.actionType,
        riskTier: report.riskTier,
        status: "queued_for_approval",
        assignedBotId: assignedBot?.id ?? report.botId,
        auditorBotId: auditorBot?.id ?? null,
        attributionVerified: report.attributionVerified,
        guidelinesChecked: report.guidelinesChecked,
        turns: [initialTurn],
      });

      createdTasks.push(created);

      this.telemetry.emitActivity({
        botId: created.assignedBotId,
        repoId: created.repoId,
        taskId: created.id,
        eventType: "task_queued",
        status: "info",
        message: `Queued "${created.title}" (${created.actionType}, ${created.riskTier}) for approval.`,
        metadata: {
          checkerRunId,
          sourceType: created.sourceType,
          sourceRef: created.sourceRef,
        },
      });
      this.telemetry.emitStateChanged("task", "created", created.id);
    }

    return createdTasks;
  }

  async replanTask(taskId: string, comment: string): Promise<KanbanTask> {
    const existing = this.repos.tasks.getById(taskId);
    if (!existing) {
      throw new TaskNotFoundError(taskId);
    }

    if (existing.status !== "queued_for_approval" && existing.status !== "waiting_for_approval") {
      throw new InvalidTaskTransitionError(
        `Cannot replan task ${taskId} from status '${existing.status}'.`,
      );
    }

    const trimmedComment = comment.trim();
    if (!trimmedComment) {
      throw new InvalidTaskTransitionError("Replan comment cannot be empty.");
    }

    const repo = this.repos.repos.getById(existing.repoId);
    const orchestratorBot =
      this.repos.bots.getByRole("checker") ?? this.repos.bots.getByRole("triage");

    const userComment: TaskComment = {
      id: randomUUID(),
      author: "user",
      body: trimmedComment,
      createdAt: new Date().toISOString(),
    };

    const replanningTask = this.repos.tasks.transitionStatus(
      taskId,
      ["queued_for_approval", "waiting_for_approval"],
      {
        status: "replanning",
        comments: [...existing.comments, userComment],
      },
    );
    if (!replanningTask) {
      throw new InvalidTaskTransitionError(
        `Cannot replan task ${taskId} because its status changed concurrently.`,
      );
    }

    this.telemetry.emitStateChanged("task", "updated", taskId);

    let claimedBot = false;
    if (orchestratorBot && orchestratorBot.status !== "running") {
      this.repos.bots.setRunning(orchestratorBot.id, `Replanning task: ${existing.title}`, taskId);
      claimedBot = true;
      this.telemetry.emitStateChanged("bot", "updated", orchestratorBot.id);
    }

    const startTime = Date.now();
    try {
      let guidelinesChecked = existing.guidelinesChecked;
      if (repo && !guidelinesChecked) {
        try {
          const inspection = await this.policy.inspectGuidelines(repo.localPath ?? repo.url);
          guidelinesChecked = inspection.guidelinesFound;
        } catch {
          // Non-fatal during replanning; preserve existing flag.
        }
      }

      const categoryPolicy = this.repos.categoryPolicies.getByCategory(
        repo?.category ?? existing.category,
      );
      const customPrompt = orchestratorBot?.customPrompt.trim() || DEFAULT_BOT_ROLE_PROMPTS.checker;
      const prompt = [
        `Role Instructions: ${customPrompt}`,
        "You are the Vesper Orchestrator.",
        "Revise the Kanban task proposal based on the user's feedback.",
        categoryPolicy && categoryPolicy.instructions.length > 0
          ? `Category Policy Instructions (${categoryPolicy.title}):\n${categoryPolicy.instructions.map((rule) => `- ${rule}`).join("\n")}`
          : "",
        `Repository: ${repo ? `${repo.owner}/${repo.name} (${repo.category})` : existing.repoId}`,
        `Current Title: ${existing.title}`,
        `Current ActionType: ${existing.actionType}`,
        `Current RiskTier: ${existing.riskTier}`,
        `Current ProposedAction: ${existing.proposedAction}`,
        `User Comment: ${trimmedComment}`,
        'Return JSON with keys: "title", "proposedAction", "actionType", "riskTier", "orchestratorReply".',
      ]
        .filter(Boolean)
        .join("\n");

      let cliParsed: Record<string, unknown> | null = null;
      let cliStdout = "";
      let cliSucceeded = false;

      if (orchestratorBot) {
        try {
          const cliResult = await this.agentCli.run({
            provider: orchestratorBot.cliProvider,
            prompt,
            model: orchestratorBot.model || undefined,
            customCommand: orchestratorBot.customCommand,
            cwd: repo?.localPath ?? undefined,
          });
          cliParsed = cliResult.parsedJson;
          cliStdout = cliResult.stdout.trim();
          cliSucceeded = cliResult.exitCode === 0;
        } catch {
          cliSucceeded = false;
        }
      }

      let nextTitle = existing.title;
      let nextProposedAction = `${existing.proposedAction} (Revised per user feedback: ${trimmedComment})`;
      let nextActionType: TaskActionType = existing.actionType;
      let orchestratorReply = "";

      if (cliParsed) {
        if (typeof cliParsed.title === "string" && cliParsed.title.trim()) {
          nextTitle = cliParsed.title.trim();
        }
        if (typeof cliParsed.proposedAction === "string" && cliParsed.proposedAction.trim()) {
          nextProposedAction = cliParsed.proposedAction.trim();
        } else if (typeof cliParsed.summary === "string" && cliParsed.summary.trim()) {
          nextProposedAction = cliParsed.summary.trim();
        }
        if (
          typeof cliParsed.actionType === "string" &&
          VALID_ACTION_TYPES.has(cliParsed.actionType as TaskActionType)
        ) {
          nextActionType = cliParsed.actionType as TaskActionType;
        }
        if (typeof cliParsed.orchestratorReply === "string" && cliParsed.orchestratorReply.trim()) {
          orchestratorReply = cliParsed.orchestratorReply.trim();
        } else if (typeof cliParsed.reply === "string" && cliParsed.reply.trim()) {
          orchestratorReply = cliParsed.reply.trim();
        }
      } else if (cliSucceeded && cliStdout) {
        nextProposedAction = cliStdout;
        orchestratorReply = `Updated plan from agent response: ${cliStdout}`;
      }

      // Derive riskTier deterministically from policy (never trust LLM-supplied riskTier).
      const effectiveCategory = repo?.category ?? existing.category;
      const nextRiskTier: RiskTier = computeRiskTierForAction(effectiveCategory, nextActionType);
      const nextAttributionVerified =
        nextActionType === "open_pr" && existing.actionType !== "open_pr"
          ? false
          : existing.attributionVerified;

      const nextRevision = existing.revision + 1;
      if (!orchestratorReply) {
        orchestratorReply = `Revised proposal (revision ${nextRevision}) based on comment "${trimmedComment}": ${nextProposedAction}`;
      }

      const preferredRole = roleForActionType(nextActionType);
      const reassignedBot = this.repos.bots.getByRole(preferredRole);

      const orchestratorComment: TaskComment = {
        id: randomUUID(),
        author: "orchestrator",
        body: orchestratorReply,
        createdAt: new Date().toISOString(),
      };

      const durationMs = Date.now() - startTime;
      const replanTurn: TaskTurn = {
        id: randomUUID(),
        turnNumber: replanningTask.turns.length + 1,
        phase: "replan",
        botId: orchestratorBot?.id ?? null,
        botName: orchestratorBot?.name ?? "Orchestrator",
        provider: orchestratorBot?.cliProvider,
        model: orchestratorBot?.model || undefined,
        status: "info",
        summary: cleanAgentSummary(orchestratorReply),
        details: `User feedback: ${trimmedComment}`,
        durationMs,
        createdAt: new Date().toISOString(),
      };

      const updated = this.repos.tasks.update(taskId, {
        title: nextTitle,
        proposedAction: nextProposedAction,
        actionType: nextActionType,
        riskTier: nextRiskTier,
        status: "queued_for_approval",
        assignedBotId: reassignedBot?.id ?? existing.assignedBotId,
        attributionVerified: nextAttributionVerified,
        guidelinesChecked,
        workerResult: null,
        auditorResult: null,
        blockingReasons: [],
        comments: [...replanningTask.comments, orchestratorComment],
        turns: [...replanningTask.turns, replanTurn],
        revision: nextRevision,
      });

      if (!updated) {
        throw new TaskNotFoundError(taskId);
      }

      this.telemetry.emitActivity({
        botId: orchestratorBot?.id ?? null,
        repoId: updated.repoId,
        taskId: updated.id,
        eventType: "task_replanned",
        status: "info",
        message: `Replanned "${updated.title}" to revision ${updated.revision} (${updated.actionType}, ${updated.riskTier}).`,
        durationMs,
        metadata: {
          revision: updated.revision,
          actionType: updated.actionType,
          riskTier: updated.riskTier,
        },
      });
      this.telemetry.emitStateChanged("task", "updated", updated.id);

      return updated;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      this.repos.tasks.update(taskId, {
        status: existing.status,
        blockingReasons: existing.blockingReasons.includes(`REPLAN_ERROR: ${errMsg}`)
          ? existing.blockingReasons
          : [...existing.blockingReasons, `REPLAN_ERROR: ${errMsg}`],
      });
      this.telemetry.emitStateChanged("task", "updated", taskId);
      throw error;
    } finally {
      if (orchestratorBot && claimedBot) {
        try {
          const current = this.repos.bots.getById(orchestratorBot.id);
          if (current && current.currentTaskId === taskId) {
            this.repos.bots.setIdle(orchestratorBot.id);
            this.telemetry.emitStateChanged("bot", "updated", orchestratorBot.id);
          }
        } catch {
          // Ignore DB errors during shutdown.
        }
      }
    }
  }
}
