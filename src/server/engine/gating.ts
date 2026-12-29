import type {
  AuditorValidationResult,
  KanbanTask,
  WorkerExecutionResult,
} from "../../shared/types.js";

export interface RiskGateDecision {
  nextStatus: "done" | "waiting_for_approval";
  shouldExecuteMerge: boolean;
  blockingReasons: string[];
}

function appendUniqueReason(reasons: string[], candidate: string): void {
  const trimmed = candidate.trim();
  if (!trimmed) return;
  if (!reasons.includes(trimmed)) {
    reasons.push(trimmed);
  }
}

/**
 * Pure risk-tiered gating decision applied after Worker and Auditor execution
 * per docs/adr/0001-initial-architecture.md.
 */
export function evaluateRiskGate(
  task: KanbanTask,
  workerResult: WorkerExecutionResult,
  auditorResult: AuditorValidationResult,
): RiskGateDecision {
  const blockingReasons = [...task.blockingReasons];

  if (!workerResult.success) {
    appendUniqueReason(blockingReasons, workerResult.summary || "Worker execution failed.");
  }

  if (workerResult.hasMergeConflicts) {
    const conflictDetail =
      workerResult.conflictFiles.length > 0
        ? `MERGE_CONFLICTS_DETECTED: Unresolved conflicts in ${workerResult.conflictFiles.join(", ")}.`
        : "MERGE_CONFLICTS_DETECTED: Pull request has unresolved merge conflicts.";
    appendUniqueReason(blockingReasons, conflictDetail);
  }

  if (!auditorResult.passed) {
    if (auditorResult.findings.length > 0) {
      for (const finding of auditorResult.findings) {
        appendUniqueReason(blockingReasons, finding);
      }
    } else {
      appendUniqueReason(blockingReasons, auditorResult.summary || "Auditor validation failed.");
    }
  }

  if (!auditorResult.passed || blockingReasons.length > 0) {
    return {
      nextStatus: "waiting_for_approval",
      shouldExecuteMerge: false,
      blockingReasons,
    };
  }

  if (task.riskTier === "external_public_action") {
    return {
      nextStatus: "waiting_for_approval",
      shouldExecuteMerge: false,
      blockingReasons,
    };
  }

  if (task.riskTier === "safe_validated_merge") {
    return {
      nextStatus: "done",
      shouldExecuteMerge: true,
      blockingReasons,
    };
  }

  return {
    nextStatus: "done",
    shouldExecuteMerge: false,
    blockingReasons,
  };
}
