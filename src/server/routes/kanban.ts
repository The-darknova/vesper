import { Hono } from "hono";
import type {
  RejectTaskRequest,
  ReplanTaskRequest,
  UpdateTaskDraftRequest,
} from "../../shared/api.js";
import type { RepoCategory, TaskStatus } from "../../shared/types.js";
import type { DbRepositories } from "../db/repositories.js";
import {
  InvalidTaskTransitionError,
  type OrchestratorEngine,
  TaskNotFoundError,
} from "../engine/orchestrator.js";
import type { ExecutionPipeline } from "../engine/pipeline.js";

const VALID_TASK_STATUSES = new Set<TaskStatus>([
  "queued_for_approval",
  "replanning",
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

    const tasks = deps.repos.tasks.list({
      status: statusParam ? (statusParam as TaskStatus) : undefined,
      repoId: repoIdParam || undefined,
      category: categoryParam ? (categoryParam as RepoCategory) : undefined,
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

    if (!rawBody || typeof rawBody !== "object") {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<ReplanTaskRequest>;
    if (typeof body.comment !== "string" || !body.comment.trim()) {
      return c.json({ error: "Replan comment cannot be empty." }, 400);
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
    if (!rawBody || typeof rawBody !== "object") {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }
    try {
      const updated = deps.pipeline.updateDraftPayload(id, rawBody as UpdateTaskDraftRequest);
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
        if (!parsed || typeof parsed !== "object") {
          return c.json({ error: "Request body must be a JSON object." }, 400);
        }
        body = parsed as RejectTaskRequest;
      } catch {
        return c.json({ error: "Invalid JSON request body." }, 400);
      }
    }

    if (body.reason !== undefined && typeof body.reason !== "string") {
      return c.json({ error: "reason must be a string." }, 400);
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

  return router;
}
