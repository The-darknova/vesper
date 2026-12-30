import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import type { CreateRepoRequest, DeleteRepoResponse, UpdateRepoRequest } from "../../shared/api.js";
import type { CategoryPolicyEngine, GitAdapter } from "../../shared/contracts.js";
import type { AttributionRule, RepoCategory } from "../../shared/types.js";
import { isPlainObject, parseRepoUrl, validateBranchName } from "../../shared/validation.js";
import {
  isManagedRepoPath,
  isRealManagedRepoPath,
  resolveRepoCheckoutPath,
} from "../config/repos-dir.js";
import type { DbRepositories } from "../db/repositories.js";
import type { ExecutionPipeline } from "../engine/pipeline.js";
import type { RepoLockManager } from "../engine/repo-lock.js";
import type { TelemetryService } from "../engine/telemetry.js";

const MAX_GUIDELINES_SUMMARY_LEN = 8_000;

const VALID_CATEGORIES = new Set<RepoCategory>(["maintainer", "collaborator", "contributor"]);
const VALID_ATTRIBUTION_RULES = new Set<AttributionRule>([
  "auto_assign",
  "require_claim_comment",
  "require_maintainer_approval",
  "none",
]);

export interface FleetRouteDeps {
  repos: DbRepositories;
  git: GitAdapter;
  policy: CategoryPolicyEngine;
  telemetry: TelemetryService;
  reposDir: string;
  repoLocks?: RepoLockManager;
  pipeline?: ExecutionPipeline;
}

function toLocalFsPath(normalizedUrl: string): string {
  if (normalizedUrl.startsWith("file:")) {
    try {
      return fileURLToPath(normalizedUrl);
    } catch {
      return normalizedUrl;
    }
  }
  return normalizedUrl;
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export function createFleetRoutes(deps: FleetRouteDeps): Hono {
  const router = new Hono();

  router.get("/repos", (c) => {
    return c.json(deps.repos.repos.list());
  });

  router.post("/repos", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<CreateRepoRequest>;
    if (typeof body.url !== "string") {
      return c.json({ error: "Repository URL is required." }, 400);
    }

    const parsedUrl = parseRepoUrl(body.url);
    if (!parsedUrl.ok) {
      return c.json({ error: parsedUrl.error }, 400);
    }

    if (typeof body.category !== "string" || !VALID_CATEGORIES.has(body.category)) {
      return c.json(
        { error: "Invalid category. Expected 'maintainer', 'collaborator', or 'contributor'." },
        400,
      );
    }

    if (
      body.attributionRule !== undefined &&
      (typeof body.attributionRule !== "string" ||
        !VALID_ATTRIBUTION_RULES.has(body.attributionRule))
    ) {
      return c.json({ error: "Invalid attributionRule." }, 400);
    }

    let defaultBranch = "main";
    if (body.defaultBranch !== undefined) {
      if (typeof body.defaultBranch !== "string") {
        return c.json({ error: "defaultBranch must be a string." }, 400);
      }
      const branchCheck = validateBranchName(body.defaultBranch);
      if (!branchCheck.ok) {
        return c.json({ error: branchCheck.error }, 400);
      }
      defaultBranch = branchCheck.value;
    }

    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean." }, 400);
    }

    if (body.cloneNow !== undefined && typeof body.cloneNow !== "boolean") {
      return c.json({ error: "cloneNow must be a boolean." }, 400);
    }

    const registerWork = async () => {
      const existingDup =
        deps.repos.repos.getByUrl(parsedUrl.value.normalizedUrl) ??
        deps.repos.repos.getBySlug(parsedUrl.value.owner, parsedUrl.value.name);
      if (existingDup) {
        return {
          status: 409 as const,
          body: {
            error: `Repository ${parsedUrl.value.slug} is already registered.`,
            code: "REPO_DUPLICATE",
          },
        };
      }

      const repoId = randomUUID();
      let localPath: string | null = null;
      let managedCheckout = false;
      let inspectionTarget = parsedUrl.value.slug;

      const targetPath = resolveRepoCheckoutPath(
        deps.reposDir,
        parsedUrl.value.owner,
        parsedUrl.value.name,
      );

      if (parsedUrl.value.isLocal) {
        const candidatePath = toLocalFsPath(parsedUrl.value.normalizedUrl);
        try {
          const cloneResult = await deps.git.ensureClone(
            parsedUrl.value.normalizedUrl,
            targetPath,
            defaultBranch,
          );
          localPath = cloneResult.repoPath;
          managedCheckout = isManagedRepoPath(deps.reposDir, cloneResult.repoPath);
          inspectionTarget = cloneResult.repoPath;
        } catch {
          if (await isDirectory(candidatePath)) {
            localPath = candidatePath;
            managedCheckout = false;
            inspectionTarget = candidatePath;
          }
        }
      } else if (body.cloneNow === true) {
        try {
          const cloneResult = await deps.git.ensureClone(
            parsedUrl.value.normalizedUrl,
            targetPath,
            defaultBranch,
          );
          localPath = cloneResult.repoPath;
          managedCheckout = isManagedRepoPath(deps.reposDir, cloneResult.repoPath);
          inspectionTarget = cloneResult.repoPath;
        } catch {
          return {
            status: 422 as const,
            body: {
              error: `Failed to clone ${parsedUrl.value.slug}. Verify repository URL, permissions, and network access.`,
              code: "REPO_CLONE_FAILED",
            },
          };
        }
      }

      let guidelinesSummary = "";
      let guidelinesInspected = false;
      let detectedRule: AttributionRule = "require_claim_comment";
      try {
        const inspection = await deps.policy.inspectGuidelines(inspectionTarget);
        guidelinesSummary = inspection.guidelinesSummary;
        guidelinesInspected = inspection.guidelinesFound;
        detectedRule = inspection.detectedAttributionRule;
      } catch {
        guidelinesSummary = "";
      }

      try {
        const created = deps.repos.repos.create({
          id: repoId,
          url: parsedUrl.value.normalizedUrl,
          owner: parsedUrl.value.owner,
          name: parsedUrl.value.name,
          localPath,
          category: body.category as RepoCategory,
          guidelinesSummary,
          guidelinesInspected,
          managedCheckout,
          attributionRule: body.attributionRule ?? detectedRule,
          defaultBranch,
          enabled: body.enabled ?? true,
        });
        return { status: 201 as const, body: created };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("UNIQUE constraint failed")) {
          return {
            status: 409 as const,
            body: {
              error: `Repository ${parsedUrl.value.slug} is already registered.`,
              code: "REPO_DUPLICATE",
            },
          };
        }
        throw error;
      }
    };

    const registerResult = deps.repoLocks
      ? await deps.repoLocks.withRepoLock(
          `register:${parsedUrl.value.slug.toLowerCase()}`,
          registerWork,
        )
      : await registerWork();

    if (registerResult.status !== 201) {
      return c.json(registerResult.body, registerResult.status);
    }
    const created = registerResult.body;

    deps.telemetry.emitActivity({
      repoId: created.id,
      eventType: "repo_registered",
      status: "info",
      message: `Registered repository ${created.owner}/${created.name} (${created.category}).`,
      metadata: {
        category: created.category,
        attributionRule: created.attributionRule,
      },
    });
    deps.telemetry.emitStateChanged("repository", "created", created.id);

    return c.json(created, 201);
  });

  router.patch("/repos/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.repos.repos.getById(id);
    if (!existing) {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<UpdateRepoRequest>;

    if (
      body.category !== undefined &&
      (typeof body.category !== "string" || !VALID_CATEGORIES.has(body.category))
    ) {
      return c.json({ error: "Invalid category." }, 400);
    }

    if (
      body.attributionRule !== undefined &&
      (typeof body.attributionRule !== "string" ||
        !VALID_ATTRIBUTION_RULES.has(body.attributionRule))
    ) {
      return c.json({ error: "Invalid attributionRule." }, 400);
    }

    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean." }, 400);
    }

    if (body.guidelinesSummary !== undefined) {
      if (typeof body.guidelinesSummary !== "string") {
        return c.json({ error: "guidelinesSummary must be a string." }, 400);
      }
      if (body.guidelinesSummary.length > MAX_GUIDELINES_SUMMARY_LEN) {
        return c.json(
          {
            error: `guidelinesSummary must be ${MAX_GUIDELINES_SUMMARY_LEN} characters or fewer.`,
          },
          400,
        );
      }
    }

    let nextDefaultBranch: string | undefined;
    if (body.defaultBranch !== undefined) {
      if (typeof body.defaultBranch !== "string") {
        return c.json({ error: "defaultBranch must be a string." }, 400);
      }
      const branchCheck = validateBranchName(body.defaultBranch);
      if (!branchCheck.ok) {
        return c.json({ error: branchCheck.error }, 400);
      }
      nextDefaultBranch = branchCheck.value;
    }

    const updated = deps.repos.repos.update(id, {
      category: body.category,
      attributionRule: body.attributionRule,
      enabled: body.enabled,
      guidelinesSummary: body.guidelinesSummary,
      defaultBranch: nextDefaultBranch,
    });

    if (!updated) {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    deps.telemetry.emitActivity({
      repoId: updated.id,
      eventType: "repo_updated",
      status: "info",
      message: `Updated repository ${updated.owner}/${updated.name} (${updated.category}).`,
    });
    deps.telemetry.emitStateChanged("repository", "updated", updated.id);

    return c.json(updated);
  });

  router.delete("/repos/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.repos.repos.getById(id);
    if (!existing) {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    const deleteWork = async (): Promise<"in_use" | "not_found" | "deleted"> => {
      if (
        deps.repos.repos.hasActiveTaskForRepo(id) ||
        deps.repos.repos.hasRunningCheckerForRepo(id) ||
        deps.pipeline?.hasInFlightFinalForRepo(id)
      ) {
        return "in_use";
      }

      const deleted = deps.repos.repos.delete(id);
      if (!deleted) {
        return "not_found";
      }

      if (
        existing.localPath &&
        existing.managedCheckout !== false &&
        (await isRealManagedRepoPath(deps.reposDir, existing.localPath))
      ) {
        const resolvedLocalPath = path.resolve(existing.localPath);
        const reposRoot = path.resolve(deps.reposDir);
        try {
          await fs.rm(resolvedLocalPath, { recursive: true, force: true });
          const ownerDir = path.dirname(resolvedLocalPath);
          if (ownerDir !== reposRoot && ownerDir.startsWith(`${reposRoot}${path.sep}`)) {
            await fs.rmdir(ownerDir).catch(() => {});
          }
        } catch {
          // Best-effort workspace cleanup after DB deletion.
        }
      }
      return "deleted";
    };

    const deleteResult = deps.repoLocks
      ? await deps.repoLocks.withRepoLock(id, deleteWork)
      : await deleteWork();
    if (deleteResult === "in_use") {
      return c.json(
        {
          error:
            "Cannot delete repository while it has active executing tasks or a running checker scan.",
          code: "REPO_IN_USE",
        },
        409,
      );
    }
    if (deleteResult === "not_found") {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    deps.telemetry.emitActivity({
      eventType: "repo_deleted",
      status: "info",
      message: `Deleted repository ${existing.owner}/${existing.name}.`,
      metadata: { repoId: id },
    });
    deps.telemetry.emitStateChanged("repository", "deleted", id);

    const payload: DeleteRepoResponse = { deleted: true };
    return c.json(payload);
  });

  router.post("/repos/:id/inspect-guidelines", async (c) => {
    const id = c.req.param("id");
    const existing = deps.repos.repos.getById(id);
    if (!existing) {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    const inspectWork = async () => {
      let localPath = existing.localPath;
      let managedCheckout = existing.managedCheckout ?? false;
      const parsedUrl = parseRepoUrl(existing.url);

      if (!localPath && parsedUrl.ok) {
        const targetPath = resolveRepoCheckoutPath(deps.reposDir, existing.owner, existing.name);
        try {
          const cloneResult = await deps.git.ensureClone(
            existing.url,
            targetPath,
            existing.defaultBranch,
          );
          localPath = cloneResult.repoPath;
          managedCheckout = isManagedRepoPath(deps.reposDir, cloneResult.repoPath);
        } catch {
          if (parsedUrl.value.isLocal) {
            const candidate = toLocalFsPath(parsedUrl.value.normalizedUrl);
            if (await isDirectory(candidate)) {
              localPath = candidate;
              managedCheckout = false;
            }
          }
        }
      } else if (localPath) {
        try {
          await deps.git.fetch(localPath);
        } catch {
          // Local-only directory or unreachable remote; proceed with local inspection.
        }
      }

      const inspectionTarget = localPath ?? `${existing.owner}/${existing.name}`;
      const inspection = await deps.policy.inspectGuidelines(inspectionTarget);

      return deps.repos.repos.update(id, {
        localPath,
        managedCheckout,
        guidelinesSummary: inspection.guidelinesSummary,
        guidelinesInspected: inspection.guidelinesFound,
        ...(inspection.guidelinesFound
          ? { attributionRule: inspection.detectedAttributionRule }
          : {}),
      });
    };

    const updated = deps.repoLocks
      ? await deps.repoLocks.withRepoLock(id, inspectWork)
      : await inspectWork();

    if (!updated) {
      return c.json({ error: `Repository not found: ${id}` }, 404);
    }

    deps.telemetry.emitActivity({
      repoId: updated.id,
      eventType: "repo_guidelines_inspected",
      status: "info",
      message: `Inspected guidelines for ${updated.owner}/${updated.name}: ${updated.guidelinesSummary}`,
      metadata: {
        guidelinesFound: updated.guidelinesInspected === true,
        detectedAttributionRule: updated.attributionRule,
      },
    });
    deps.telemetry.emitStateChanged("repository", "updated", updated.id);

    return c.json(updated);
  });

  return router;
}
