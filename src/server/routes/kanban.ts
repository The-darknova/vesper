import { Hono } from "hono";
import type {
  RejectTaskRequest,
  ReplanTaskRequest,
  UpdateTaskDraftRequest,
} from "../../shared/api.js";
import type { RepoCategory, TaskStatus } from "../../shared/types.js";
import { isPlainObject, validateBranchName } from "../../shared/validation.js";
import type { DbRepositories } from "../db/repositories.js";
import {
  InvalidTaskTransitionError,
  type OrchestratorEngine,
  TaskNotFoundError,
} from "../engine/orchestrator.js";
import type { ExecutionPipeline } from "../engine/pipeline.js";

const VALID_MERGE_METHODS = new Set(["merge", "squash", "rebase"]);
const VALID_REVIEW_EVENTS = new Set(["APPROVE", "REQUEST_CHANGES", "COMMENT"]);
const MAX_COMMENT_LEN = 8_000;
const MAX_REASON_LEN = 2_000;
const MAX_DRAFT_TITLE_LEN = 500;
const MAX_DRAFT_BODY_LEN = 64_000;
const MAX_DRAFT_COMMIT_LEN = 1_000;
const MAX_DRAFT_LIST_LEN = 50;

function validateDraftPatch(
  raw: Record<string, unknown>,
): { ok: true; patch: UpdateTaskDraftRequest } | { ok: false; error: string } {
  const patch: UpdateTaskDraftRequest = {};

  if (raw.title !== undefined) {
    if (typeof raw.title !== "string" || raw.title.length > MAX_DRAFT_TITLE_LEN) {
      return {
        ok: false,
        error: `title must be a string (${MAX_DRAFT_TITLE_LEN} chars max).`,
      };
    }
    patch.title = raw.title;
  }
  if (raw.body !== undefined) {
    if (typeof raw.body !== "string" || raw.body.length > MAX_DRAFT_BODY_LEN) {
      return {
        ok: false,
        error: `body must be a string (${MAX_DRAFT_BODY_LEN} chars max).`,
      };
    }
    patch.body = raw.body;
  }
  if (raw.commitMessage !== undefined) {
    if (typeof raw.commitMessage !== "string" || raw.commitMessage.length > MAX_DRAFT_COMMIT_LEN) {
      return {
        ok: false,
        error: `commitMessage must be a string (${MAX_DRAFT_COMMIT_LEN} chars max).`,
      };
    }
    patch.commitMessage = raw.commitMessage;
  }
  if (raw.headBranch !== undefined) {
    if (typeof raw.headBranch !== "string") {
      return { ok: false, error: "headBranch must be a string." };
    }
    const check = validateBranchName(raw.headBranch);
    if (!check.ok) return { ok: false, error: check.error };
    patch.headBranch = check.value;
  }
  if (raw.baseBranch !== undefined) {
    if (typeof raw.baseBranch !== "string") {
      return { ok: false, error: "baseBranch must be a string." };
    }
    const check = validateBranchName(raw.baseBranch);
    if (!check.ok) return { ok: false, error: check.error };
    patch.baseBranch = check.value;
  }
  if (raw.mergeMethod !== undefined) {
    if (typeof raw.mergeMethod !== "string" || !VALID_MERGE_METHODS.has(raw.mergeMethod)) {
      return {
        ok: false,
        error: "Invalid mergeMethod. Expected 'merge', 'squash', or 'rebase'.",
      };
    }
    patch.mergeMethod = raw.mergeMethod as UpdateTaskDraftRequest["mergeMethod"];
  }
  if (raw.reviewEvent !== undefined) {
    if (typeof raw.reviewEvent !== "string" || !VALID_REVIEW_EVENTS.has(raw.reviewEvent)) {
      return {
        ok: false,
        error: "Invalid reviewEvent. Expected 'APPROVE', 'REQUEST_CHANGES', or 'COMMENT'.",
      };
    }
    patch.reviewEvent = raw.reviewEvent as UpdateTaskDraftRequest["reviewEvent"];
  }
  if (raw.closeAfterComment !== undefined) {
    if (typeof raw.closeAfterComment !== "boolean") {
      return { ok: false, error: "closeAfterComment must be a boolean." };
    }
    patch.closeAfterComment = raw.closeAfterComment;
  }
  if (raw.labels !== undefined) {
    if (
      !Array.isArray(raw.labels) ||
      raw.labels.length > MAX_DRAFT_LIST_LEN ||
      raw.labels.some((item) => typeof item !== "string")
    ) {
      return {
        ok: false,
        error: `labels must be an array of strings (${MAX_DRAFT_LIST_LEN} max).`,
      };
    }
    patch.labels = raw.labels;
  }
  if (raw.assignees !== undefined) {
    if (
      !Array.isArray(raw.assignees) ||
      raw.assignees.length > MAX_DRAFT_LIST_LEN ||
      raw.assignees.some((item) => typeof item !== "string")
    ) {
      return {
        ok: false,
        error: `assignees must be an array of strings (${MAX_DRAFT_LIST_LEN} max).`,
      };
    }
    patch.assignees = raw.assignees;
  }

  return { ok: true, patch };
}

const VALID_TASK_STATUSES = new Set<TaskStatus>([
  "queued_for_approval",
  "replanning",
  "queued_for_execution",
  "approved_dispatched",
  "auditing",
  "done",
  "waiting_for_approval",
  "rejected",
]);

const VALID_CATEGORIES = new Set<RepoCategory>(["maintainer", "collaborator", "contributor"]);

export interface KanbanRouteDeps {
  repos: DbRepositories;
  orchestrator: OrchestratorEngine;
  pipeline: ExecutionPipeline;
}

export function createKanbanRoutes(deps: KanbanRouteDeps): Hono {
  const router = new Hono();

  router.get("/tasks", (c) => {
    const statusParam = c.req.query("status");
    const repoIdParam = c.req.query("repoId");
    const categoryParam = c.req.query("category");

    if (statusParam !== undefined && statusParam !== "") {
      if (!VALID_TASK_STATUSES.has(statusParam as TaskStatus)) {
        return c.json({ error: `Invalid task status filter: ${statusParam}` }, 400);
      }
    }

    if (categoryParam !== undefined && categoryParam !== "") {
      if (!VALID_CATEGORIES.has(categoryParam as RepoCategory)) {
        return c.json({ error: `Invalid category filter: ${categoryParam}` }, 400);
      }
    }

    const limitParam = c.req.query("limit");
    const offsetParam = c.req.query("offset");
    if (limitParam !== undefined && limitParam !== "" && !/^[1-9]\d*$/.test(limitParam)) {
      return c.json({ error: "Invalid limit query parameter. Expected positive integer." }, 400);
    }
    if (offsetParam !== undefined && offsetParam !== "" && !/^\d+$/.test(offsetParam)) {
      return c.json(
        { error: "Invalid offset query parameter. Expected non-negative integer." },
        400,
      );
    }
    const limit =
      limitParam !== undefined && limitParam !== "" ? Number.parseInt(limitParam, 10) : undefined;
    const offset =
      offsetParam !== undefined && offsetParam !== ""
        ? Number.parseInt(offsetParam, 10)
        : undefined;

    const tasks = deps.repos.tasks.list({
      status: statusParam ? (statusParam as TaskStatus) : undefined,
      repoId: repoIdParam || undefined,
      category: categoryParam ? (categoryParam as RepoCategory) : undefined,
      limit,
      offset,
    });
    return c.json(tasks);
  });

  router.get("/tasks/:id", (c) => {
    const id = c.req.param("id");
    const task = deps.repos.tasks.getById(id);
    if (!task) {
      return c.json({ error: `Kanban task not found: ${id}` }, 404);
    }
    return c.json(task);
  });

  router.post("/tasks/:id/replan", async (c) => {
    const id = c.req.param("id");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<ReplanTaskRequest>;
    if (typeof body.comment !== "string" || !body.comment.trim()) {
      return c.json({ error: "Replan comment cannot be empty." }, 400);
    }
    if (body.comment.length > MAX_COMMENT_LEN) {
      return c.json(
        { error: `Replan comment must be ${MAX_COMMENT_LEN} characters or fewer.` },
        400,
      );
    }
    if (deps.pipeline.isTaskFinalInFlight(id)) {
      return c.json(
        {
          error: "Cannot replan task while final execution is in progress.",
          code: "INVALID_TRANSITION",
        },
        409,
      );
    }

    try {
      const updated = await deps.orchestrator.replanTask(id, body.comment);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.post("/tasks/:id/approve", async (c) => {
    const id = c.req.param("id");
    try {
      if (c.req.query("async") === "true") {
        const dispatched = deps.pipeline.startApproveAsync(id);
        return c.json(dispatched, 202);
      }
      const updated = await deps.pipeline.approveAndExecute(id);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.post("/tasks/:id/retry", async (c) => {
    const id = c.req.param("id");
    try {
      if (c.req.query("async") === "true") {
        const dispatched = deps.pipeline.startRetryAsync(id);
        return c.json(dispatched, 202);
      }
      const updated = await deps.pipeline.retryTask(id);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.post("/tasks/:id/cancel", (c) => {
    const id = c.req.param("id");
    try {
      const updated = deps.pipeline.cancelTask(id);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.patch("/tasks/:id/draft", async (c) => {
    const id = c.req.param("id");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }
    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }
    const validation = validateDraftPatch(rawBody);
    if (!validation.ok) {
      return c.json({ error: validation.error }, 400);
    }
    try {
      const updated = deps.pipeline.updateDraftPayload(id, validation.patch);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.post("/tasks/:id/approve-final", async (c) => {
    const id = c.req.param("id");
    try {
      const updated = await deps.pipeline.approveFinalExecution(id);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.post("/tasks/:id/reject", async (c) => {
    const id = c.req.param("id");
    let body: RejectTaskRequest = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(rawText);
        if (!isPlainObject(parsed)) {
          return c.json({ error: "Request body must be a JSON object." }, 400);
        }
        body = parsed as RejectTaskRequest;
      } catch {
        return c.json({ error: "Invalid JSON request body." }, 400);
      }
    }

    if (body.reason !== undefined) {
      if (typeof body.reason !== "string") {
        return c.json({ error: "reason must be a string." }, 400);
      }
      if (body.reason.length > MAX_REASON_LEN) {
        return c.json({ error: `reason must be ${MAX_REASON_LEN} characters or fewer.` }, 400);
      }
    }

    try {
      const updated = await deps.pipeline.rejectTask(id, body.reason);
      return c.json(updated);
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  router.delete("/tasks/:id", (c) => {
    const id = c.req.param("id");
    try {
      const deleted = deps.pipeline.deleteTask(id);
      return c.json({ deleted });
    } catch (error) {
      if (error instanceof TaskNotFoundError) {
        return c.json({ error: error.message }, 404);
      }
      if (error instanceof InvalidTaskTransitionError) {
        return c.json({ error: error.message, code: "INVALID_TRANSITION" }, 409);
      }
      throw error;
    }
  });

  return router;
}
