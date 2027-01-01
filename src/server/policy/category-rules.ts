import fs from "node:fs/promises";
import path from "node:path";
import type {
  CategoryPolicyEngine,
  CategoryProposal,
  GhAdapter,
  GhIssueDetail,
  GuidelineInspectionResult,
  InspectedItem,
  PolicyGuardResult,
} from "../../shared/contracts.js";
import type {
  AttributionRule,
  KanbanTask,
  RepoCategory,
  Repository,
  RiskTier,
  TaskActionType,
} from "../../shared/types.js";

const GUIDELINE_CANDIDATE_FILES = [
  "CONTRIBUTING.md",
  ".github/CONTRIBUTING.md",
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".github/pull_request_template.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "CODE_OF_CONDUCT.md",
  "README.md",
];

const CLAIM_COMMENT_RE = /\b(claim|claimed|claiming|working on|taking this|i'll take|assign me)\b/i;
const NEGATED_CLAIM_RE =
  /\b(not|don't|do not|never|cannot|can't|won't|stopped)\s+(claim|claimed|claiming|working on|taking this|assign)\b/i;
const APPROVAL_LABEL_RE = /^(approved|ready|accepted|claimed-approved|ready-to-implement)$/i;
const MAINTAINER_APPROVAL_RE =
  /\b(approved|go ahead|feel free to open|you can work on|assigned to you|lgtm to implement)\b/i;
const NEGATED_APPROVAL_RE =
  /\b(not|don't|do not|never|cannot|can't|won't)\s+(approved|approve|go ahead)\b/i;
const MAINTAINER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * Deterministically maps (category, actionType) to its policy-mandated RiskTier.
 * Never allow untrusted LLM output to downgrade a risk tier.
 */
export function computeRiskTierForAction(
  category: RepoCategory,
  actionType: TaskActionType,
): RiskTier {
  switch (actionType) {
    case "internal_triage":
    case "code_review":
    case "e2e_verification":
      return "safe_internal";
    case "validated_merge":
      return category === "maintainer" ? "safe_validated_merge" : "external_public_action";
    case "conflict_resolution":
    case "public_comment":
    case "claim_or_attribution":
    case "open_pr":
    case "iterate_pr":
    case "file_issue":
    case "reject_pr":
      return "external_public_action";
  }
}

const CHECK_PATTERNS: Array<{ pattern: RegExp; command: string }> = [
  { pattern: /\bpnpm\s+test\b/i, command: "pnpm test" },
  { pattern: /\bpnpm\s+(?:run\s+)?check\b/i, command: "pnpm check" },
  { pattern: /\bpnpm\s+lint\b/i, command: "pnpm lint" },
  { pattern: /\bnpm\s+test\b/i, command: "npm test" },
  { pattern: /\bnpm\s+run\s+lint\b/i, command: "npm run lint" },
  { pattern: /\bvitest\b/i, command: "vitest run" },
  { pattern: /\bpytest\b/i, command: "pytest" },
  { pattern: /\bmake\s+check\b/i, command: "make check" },
  { pattern: /\bmake\s+test\b/i, command: "make test" },
  { pattern: /\bcargo\s+test\b/i, command: "cargo test" },
  { pattern: /\bgo\s+test\b/i, command: "go test ./..." },
  { pattern: /\btsc\s+--noEmit\b/i, command: "tsc --noEmit" },
  { pattern: /\bbiome\s+check\b/i, command: "biome check ." },
];

function detectAttributionRuleFromText(combinedText: string): AttributionRule | null {
  if (
    /\b(maintainer approval|wait for approval|approved by a maintainer|wait to be assigned|do not open a pr until approved|maintainer must approve|maintainer assignment required)\b/i.test(
      combinedText,
    )
  ) {
    return "require_maintainer_approval";
  }

  if (/\b(auto[- ]assign|self[- ]assign|\/assign\b|assign yourself)\b/i.test(combinedText)) {
    return "auto_assign";
  }

  if (
    /\b(claim the issue|claim an issue|comment on the issue to claim|comment to claim|comment before working|ask to be assigned|claim\b.{0,40}\bbefore\b.{0,25}\b(working|opening|implementing|submitting)|before opening a pull request.{0,40}\b(claim|comment|assign))\b/i.test(
      combinedText,
    )
  ) {
    return "require_claim_comment";
  }

  if (
    /\b(no claim required|no attribution required|submit a pr directly|prs welcome without claiming)\b/i.test(
      combinedText,
    )
  ) {
    return "none";
  }

  return null;
}

function detectRequiredChecksFromText(combinedText: string): string[] {
  const found = new Set<string>();
  for (const entry of CHECK_PATTERNS) {
    if (entry.pattern.test(combinedText)) {
      found.add(entry.command);
    }
  }
  return Array.from(found);
}

export function isIssueAttributionSatisfied(
  rule: AttributionRule,
  issue: GhIssueDetail,
  authenticatedUser?: string | null,
): boolean {
  const authUserLower = authenticatedUser?.trim().toLowerCase() || null;
  const assignedToMe = authUserLower
    ? issue.assignees.some((a) => a.toLowerCase() === authUserLower)
    : issue.assignees.length > 0;
  const assignedToOther = authUserLower !== null && issue.assignees.length > 0 && !assignedToMe;

  switch (rule) {
    case "none":
      return true;
    case "auto_assign":
      return assignedToMe;
    case "require_claim_comment": {
      if (assignedToMe) return true;
      if (assignedToOther) return false;
      return issue.comments.some((comment) => {
        if (NEGATED_CLAIM_RE.test(comment.body)) return false;
        if (!CLAIM_COMMENT_RE.test(comment.body)) return false;
        if (authUserLower && comment.author.toLowerCase() !== authUserLower) {
          return false;
        }
        return true;
      });
    }
    case "require_maintainer_approval": {
      if (assignedToMe) return true;
      if (assignedToOther) return false;
      if (issue.labels.some((label) => APPROVAL_LABEL_RE.test(label))) {
        return true;
      }
      return issue.comments.some((comment) => {
        if (NEGATED_APPROVAL_RE.test(comment.body)) return false;
        if (!MAINTAINER_APPROVAL_RE.test(comment.body)) return false;
        if (
          comment.authorAssociation &&
          !MAINTAINER_ASSOCIATIONS.has(comment.authorAssociation.toUpperCase())
        ) {
          return false;
        }
        return true;
      });
    }
  }
}

function parseIssueNumber(sourceRef: string): number | null {
  const match = /(\d+)/.exec(sourceRef);
  if (!match?.[1]) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export class DefaultCategoryPolicyEngine implements CategoryPolicyEngine {
  async inspectGuidelines(repoPathOrSlug: string): Promise<GuidelineInspectionResult> {
    let isDirectory = false;
    try {
      const stat = await fs.stat(repoPathOrSlug);
      isDirectory = stat.isDirectory();
    } catch {
      isDirectory = false;
    }

    if (!isDirectory) {
      return {
        guidelinesFound: false,
        guidelinesSummary: `Local repository clone not present for '${repoPathOrSlug}'; keeping current attribution policy.`,
        detectedAttributionRule: null,
        requiredChecks: [],
        inspectedFiles: [],
      };
    }

    const realRoot = await fs.realpath(repoPathOrSlug).catch(() => path.resolve(repoPathOrSlug));
    const inspectedFiles: string[] = [];
    const contents: string[] = [];

    for (const relFile of GUIDELINE_CANDIDATE_FILES) {
      const fullPath = path.join(repoPathOrSlug, relFile);
      try {
        const realTarget = await fs.realpath(fullPath);
        const isInsideRoot =
          realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`);
        if (!isInsideRoot) continue;
        const stat = await fs.stat(realTarget);
        if (!stat.isFile()) continue;
        const text = await fs.readFile(realTarget, "utf8");
        inspectedFiles.push(relFile);
        contents.push(text);
      } catch {
        // File does not exist in this repository.
      }
    }

    if (inspectedFiles.length === 0) {
      return {
        guidelinesFound: false,
        guidelinesSummary:
          "No CONTRIBUTING.md, AGENTS.md, PR template, CODE_OF_CONDUCT.md, or README.md found; keeping current attribution policy.",
        detectedAttributionRule: null,
        requiredChecks: [],
        inspectedFiles: [],
      };
    }

    const combinedText = contents.join("\n\n");
    const detectedAttributionRule = detectAttributionRuleFromText(combinedText);
    const requiredChecks = detectRequiredChecksFromText(combinedText);
    const checksText =
      requiredChecks.length > 0
        ? `Required checks: ${requiredChecks.join(", ")}.`
        : "No explicit check commands listed.";
    const ruleText = detectedAttributionRule
      ? `Attribution rule: ${detectedAttributionRule}.`
      : "Attribution rule: not specified in docs (keeping current policy).";

    return {
      guidelinesFound: true,
      guidelinesSummary: `Inspected ${inspectedFiles.join(", ")}. ${ruleText} ${checksText}`,
      detectedAttributionRule,
      requiredChecks,
      inspectedFiles,
    };
  }

  async assertContributorPreImplementationGuard(
    repo: Repository,
    task: KanbanTask,
    gh: GhAdapter,
  ): Promise<PolicyGuardResult> {
    if (repo.category !== "contributor" && task.category !== "contributor") {
      return {
        allowed: true,
        attributionVerified: task.attributionVerified,
        guidelinesChecked: task.guidelinesChecked,
        blockingReason: null,
      };
    }

    const isImplementationAction = task.actionType === "open_pr";
    if (!isImplementationAction) {
      return {
        allowed: true,
        attributionVerified: task.attributionVerified,
        guidelinesChecked: task.guidelinesChecked,
        blockingReason: null,
      };
    }

    const guidelinesOk = task.guidelinesChecked || repo.guidelinesInspected === true;
    if (!guidelinesOk) {
      return {
        allowed: false,
        attributionVerified: task.attributionVerified,
        guidelinesChecked: false,
        blockingReason:
          "CONTRIBUTION_GUIDELINES_REQUIRED: Repository guidelines must be inspected before starting contributor implementation.",
      };
    }

    if (repo.attributionRule === "none") {
      return {
        allowed: true,
        attributionVerified: true,
        guidelinesChecked: true,
        blockingReason: null,
      };
    }

    if (task.sourceType === "issue") {
      const issueNumber = parseIssueNumber(task.sourceRef);
      if (issueNumber !== null) {
        let authenticatedUser: string | null = null;
        try {
          authenticatedUser = (await gh.getAuthenticatedUser?.()) ?? null;
        } catch {
          authenticatedUser = null;
        }
        try {
          const liveIssue = await gh.viewIssue(`${repo.owner}/${repo.name}`, issueNumber);
          if (isIssueAttributionSatisfied(repo.attributionRule, liveIssue, authenticatedUser)) {
            return {
              allowed: true,
              attributionVerified: true,
              guidelinesChecked: true,
              blockingReason: null,
            };
          }
          return {
            allowed: false,
            attributionVerified: false,
            guidelinesChecked: true,
            blockingReason:
              "CONTRIBUTION_ATTRIBUTION_REQUIRED: Repository guidelines require claiming or attribution approval before starting implementation.",
          };
        } catch {
          return {
            allowed: false,
            attributionVerified: false,
            guidelinesChecked: true,
            blockingReason:
              "CONTRIBUTION_ATTRIBUTION_UNVERIFIED: Unable to verify live issue attribution via GitHub CLI.",
          };
        }
      }
    }

    if (task.attributionVerified) {
      return {
        allowed: true,
        attributionVerified: true,
        guidelinesChecked: true,
        blockingReason: null,
      };
    }

    return {
      allowed: false,
      attributionVerified: false,
      guidelinesChecked: true,
      blockingReason:
        "CONTRIBUTION_ATTRIBUTION_REQUIRED: Repository guidelines require claiming or attribution approval before starting implementation.",
    };
  }

  evaluateCategoryProposal(repo: Repository, item: InspectedItem): CategoryProposal {
    const guidelinesChecked = item.guidelinesInspected || repo.guidelinesInspected === true;

    if (repo.category === "maintainer") {
      return this.evaluateMaintainerProposal(repo, item, guidelinesChecked);
    }
    if (repo.category === "collaborator") {
      return this.evaluateCollaboratorProposal(repo, item, guidelinesChecked);
    }
    return this.evaluateContributorProposal(repo, item, guidelinesChecked);
  }

  private evaluateMaintainerProposal(
    repo: Repository,
    item: InspectedItem,
    guidelinesChecked: boolean,
  ): CategoryProposal {
    if (item.sourceType === "pr" && item.pr) {
      const pr = item.pr;
      if (!pr.checksPassing || pr.reviewDecision === "CHANGES_REQUESTED") {
        return {
          title: `Reject non-compliant PR #${pr.number}: ${pr.title}`,
          description: `PR #${pr.number} by ${pr.author} has failing checks or requested changes in ${repo.owner}/${repo.name}.`,
          proposedAction: `Review PR #${pr.number} with REQUEST_CHANGES and detailed failure explanation.`,
          actionType: "reject_pr",
          riskTier: "external_public_action",
          attributionVerified: true,
          guidelinesChecked,
        };
      }

      if (pr.mergeable === "CONFLICTING") {
        return {
          title: `Resolve conflicts on PR #${pr.number}: ${pr.title}`,
          description: `PR #${pr.number} (${pr.headRefName} -> ${pr.baseRefName}) has merge conflicts.`,
          proposedAction: `Inspect conflicting files between ${pr.baseRefName} and ${pr.headRefName} and propose resolution.`,
          actionType: "conflict_resolution",
          riskTier: "external_public_action",
          attributionVerified: true,
          guidelinesChecked,
        };
      }

      if (pr.mergeable === "MERGEABLE" && pr.checksPassing) {
        return {
          title: `Validate and merge PR #${pr.number}: ${pr.title}`,
          description: `PR #${pr.number} by ${pr.author} passes checks and is mergeable into ${pr.baseRefName}.`,
          proposedAction: `Run code review, workspace checks, and conflict audit, then merge PR #${pr.number}.`,
          actionType: "validated_merge",
          riskTier: "safe_validated_merge",
          attributionVerified: true,
          guidelinesChecked,
        };
      }

      return {
        title: `Review PR #${pr.number}: ${pr.title}`,
        description: `PR #${pr.number} requires maintainer code review and check verification.`,
        proposedAction: `Run code review and workspace checks for PR #${pr.number}.`,
        actionType: "code_review",
        riskTier: "safe_internal",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "issue" && item.issue) {
      const issue = item.issue;
      if (issue.labels.length === 0) {
        return {
          title: `Triage issue #${issue.number}: ${issue.title}`,
          description: `Untriaged open issue #${issue.number} in ${repo.owner}/${repo.name}.`,
          proposedAction: `Analyze issue #${issue.number}, classify severity, and prepare triage notes.`,
          actionType: "internal_triage",
          riskTier: "safe_internal",
          attributionVerified: true,
          guidelinesChecked,
        };
      }

      if (issue.assignees.length === 0) {
        return {
          title: `Implement #${issue.number}: ${issue.title}`,
          description: `Labeled issue #${issue.number} (${issue.labels.join(", ")}) in maintained repository ${repo.owner}/${repo.name} is ready for direct maintainer implementation.`,
          proposedAction: `Implement fix or enhancement for issue #${issue.number}, run checks, and prepare a PR.`,
          actionType: "open_pr",
          riskTier: "external_public_action",
          attributionVerified: true,
          guidelinesChecked,
        };
      }

      return {
        title: `Review assigned issue #${issue.number}: ${issue.title}`,
        description: `Assigned issue #${issue.number} tracked for maintainer follow-up.`,
        proposedAction: `Verify progress and internal triage notes for issue #${issue.number}.`,
        actionType: "internal_triage",
        riskTier: "safe_internal",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "e2e_finding") {
      return {
        title: `Verify E2E finding (${item.sourceRef})`,
        description: item.e2eFailureSummary ?? "Run maintainer E2E verification.",
        proposedAction: "Execute E2E test suite and record verification findings.",
        actionType: "e2e_verification",
        riskTier: "safe_internal",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    return {
      title: `Maintainer scan (${item.sourceRef})`,
      description: `Routine maintainer triage for ${repo.owner}/${repo.name}.`,
      proposedAction: "Perform internal repository health and issue triage.",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      attributionVerified: true,
      guidelinesChecked,
    };
  }

  private evaluateCollaboratorProposal(
    repo: Repository,
    item: InspectedItem,
    guidelinesChecked: boolean,
  ): CategoryProposal {
    if (item.sourceType === "e2e_finding") {
      if (item.e2eFailureSummary) {
        return {
          title: `File E2E bug issue (${item.sourceRef})`,
          description: item.e2eFailureSummary,
          proposedAction: `File GitHub issue with E2E reproduction details in ${repo.owner}/${repo.name}.`,
          actionType: "file_issue",
          riskTier: "external_public_action",
          attributionVerified: true,
          guidelinesChecked,
        };
      }
      return {
        title: `Run E2E verification (${item.sourceRef})`,
        description: `Verify real E2E flows for ${repo.owner}/${repo.name}.`,
        proposedAction: "Execute E2E verification against local repository workspace.",
        actionType: "e2e_verification",
        riskTier: "safe_internal",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "pr" && item.pr) {
      const pr = item.pr;
      if (
        pr.reviewDecision === "CHANGES_REQUESTED" ||
        pr.comments.length > 0 ||
        !pr.checksPassing ||
        pr.mergeable === "CONFLICTING"
      ) {
        return {
          title: `Iterate on PR #${pr.number}: ${pr.title}`,
          description: `Collaborator PR #${pr.number} has review feedback or failing checks to address.`,
          proposedAction: `Address maintainer feedback, re-run tests, and request re-review on PR #${pr.number}.`,
          actionType: "iterate_pr",
          riskTier: "external_public_action",
          attributionVerified: true,
          guidelinesChecked,
        };
      }
      return {
        title: `Verify collaborator PR #${pr.number}: ${pr.title}`,
        description: `Collaborator PR #${pr.number} is awaiting merge checks.`,
        proposedAction: `Verify tests and review readiness for PR #${pr.number}.`,
        actionType: "code_review",
        riskTier: "safe_internal",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "issue" && item.issue) {
      const issue = item.issue;
      const attributed = isIssueAttributionSatisfied(
        repo.attributionRule,
        issue,
        item.authenticatedUser,
      );
      if (!attributed) {
        return {
          title: `Claim issue #${issue.number}: ${issue.title}`,
          description: `Collaborator claim required under rule '${repo.attributionRule}' before opening PR.`,
          proposedAction: `Post claim comment on issue #${issue.number} in ${repo.owner}/${repo.name}.`,
          actionType: "claim_or_attribution",
          riskTier: "external_public_action",
          attributionVerified: false,
          guidelinesChecked,
        };
      }
      return {
        title: `Implement & open PR for #${issue.number}: ${issue.title}`,
        description: `Issue #${issue.number} attribution verified; ready for collaborator implementation.`,
        proposedAction: `Implement fix, run workspace tests, and open PR for #${issue.number}.`,
        actionType: "open_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    return {
      title: `Collaborator E2E check (${item.sourceRef})`,
      description: `Run collaborator verification scan for ${repo.owner}/${repo.name}.`,
      proposedAction: "Execute E2E verification suite and inspect results.",
      actionType: "e2e_verification",
      riskTier: "safe_internal",
      attributionVerified: true,
      guidelinesChecked,
    };
  }

  private evaluateContributorProposal(
    repo: Repository,
    item: InspectedItem,
    guidelinesChecked: boolean,
  ): CategoryProposal {
    if (item.sourceType === "issue" && item.issue) {
      const issue = item.issue;
      const attributed = isIssueAttributionSatisfied(
        repo.attributionRule,
        issue,
        item.authenticatedUser,
      );
      if (!attributed) {
        return {
          title: `Claim attribution for #${issue.number}: ${issue.title}`,
          description: `Contributor workflow requires '${repo.attributionRule}' before implementation on ${repo.owner}/${repo.name}.`,
          proposedAction: `Inspect guidelines and post claim/attribution comment on issue #${issue.number}.`,
          actionType: "claim_or_attribution",
          riskTier: "external_public_action",
          attributionVerified: false,
          guidelinesChecked,
        };
      }
      return {
        title: `Implement & open PR for #${issue.number}: ${issue.title}`,
        description: `Attribution verified for issue #${issue.number} under '${repo.attributionRule}'.`,
        proposedAction: `Implement changes on feature branch, run tests, and open PR for #${issue.number}.`,
        actionType: "open_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "pr" && item.pr) {
      const pr = item.pr;
      return {
        title: `Iterate on contributor PR #${pr.number}: ${pr.title}`,
        description: `Address maintainer comments and review requests for PR #${pr.number}.`,
        proposedAction: `Update PR #${pr.number} branch, reply to maintainer feedback, and request re-review.`,
        actionType: "iterate_pr",
        riskTier: "external_public_action",
        attributionVerified: true,
        guidelinesChecked,
      };
    }

    if (item.sourceType === "e2e_finding") {
      return {
        title: `Run contributor verification (${item.sourceRef})`,
        description: item.e2eFailureSummary ?? "Verify contributor changes locally.",
        proposedAction: "Run local verification checks.",
        actionType: "e2e_verification",
        riskTier: "safe_internal",
        attributionVerified: false,
        guidelinesChecked,
      };
    }

    return {
      title: `Inspect contributor guidelines (${item.sourceRef})`,
      description: `Review contribution guidelines for ${repo.owner}/${repo.name}.`,
      proposedAction: "Inspect repository guidelines and open issues.",
      actionType: "internal_triage",
      riskTier: "safe_internal",
      attributionVerified: false,
      guidelinesChecked,
    };
  }
}
