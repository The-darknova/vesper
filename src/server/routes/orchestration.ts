import { Hono } from "hono";
import type {
  BatchUpdateBotsRequest,
  CreateRoutineRequest,
  TriggerCheckerRunRequest,
  UpdateBotRequest,
  UpdateRoutineRequest,
} from "../../shared/api.js";
import type { CliProvider, RoutineCategoryFilter } from "../../shared/types.js";
import {
  isPlainObject,
  validateCronExpression,
  validateCustomCommand,
  validateModelName,
} from "../../shared/validation.js";
import type { DbRepositories } from "../db/repositories.js";
import { CheckerConflictError, type CheckerEngine } from "../engine/checker.js";
import { CronScheduleError, computeNextRunAt } from "../engine/scheduler.js";
import type { TelemetryService } from "../engine/telemetry.js";

const MAX_CUSTOM_PROMPT_LEN = 8_000;
const VALID_CLI_PROVIDERS = new Set<CliProvider>(["claude", "codex", "agy", "opencode", "custom"]);
const VALID_CATEGORY_FILTERS = new Set<RoutineCategoryFilter>([
  "all",
  "maintainer",
  "collaborator",
  "contributor",
]);

export interface OrchestrationRouteDeps {
  repos: DbRepositories;
  checker: CheckerEngine;
  telemetry: TelemetryService;
}

export function createOrchestrationRoutes(deps: OrchestrationRouteDeps): Hono {
  const router = new Hono();

  router.get("/bots", (c) => {
    return c.json(deps.repos.bots.list());
  });

  const handleBatchUpdateBots = async (c: import("hono").Context) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<BatchUpdateBotsRequest>;
    if (!Array.isArray(body.bots) || body.bots.length === 0) {
      return c.json({ error: "bots must be a non-empty array." }, 400);
    }

    const validatedUpdates: Array<{
      id: string;
      cliProvider?: CliProvider;
      model?: string;
      customCommand?: string | null;
      customPrompt?: string;
    }> = [];

    for (const entry of body.bots) {
      if (!isPlainObject(entry) || typeof entry.id !== "string" || !entry.id.trim()) {
        return c.json({ error: "Each bot update must include a valid string id." }, 400);
      }
      const existing = deps.repos.bots.getById(entry.id);
      if (!existing) {
        return c.json({ error: `Agent bot not found: ${entry.id}` }, 404);
      }

      if (
        entry.cliProvider !== undefined &&
        (typeof entry.cliProvider !== "string" ||
          !VALID_CLI_PROVIDERS.has(entry.cliProvider as CliProvider))
      ) {
        return c.json({ error: `Invalid cliProvider for bot ${existing.name}.` }, 400);
      }

      let validatedModel: string | undefined;
      if (entry.model !== undefined) {
        if (typeof entry.model !== "string") {
          return c.json({ error: `model must be a string for bot ${existing.name}.` }, 400);
        }
        const modelCheck = validateModelName(entry.model);
        if (!modelCheck.ok) {
          return c.json({ error: modelCheck.error }, 400);
        }
        validatedModel = modelCheck.value;
      }

      let validatedCustomCommand: string | null | undefined;
      if (entry.customCommand !== undefined) {
        if (entry.customCommand !== null && typeof entry.customCommand !== "string") {
          return c.json(
            { error: `customCommand must be a string or null for bot ${existing.name}.` },
            400,
          );
        }
        const cmdValidation = validateCustomCommand(entry.customCommand);
        if (!cmdValidation.ok) {
          return c.json({ error: cmdValidation.error }, 400);
        }
        validatedCustomCommand = cmdValidation.value;
      }

      let validatedCustomPrompt: string | undefined;
      if (entry.customPrompt !== undefined) {
        if (typeof entry.customPrompt !== "string") {
          return c.json({ error: `customPrompt must be a string for bot ${existing.name}.` }, 400);
        }
        if (entry.customPrompt.length > MAX_CUSTOM_PROMPT_LEN) {
          return c.json(
            {
              error: `customPrompt must be ${MAX_CUSTOM_PROMPT_LEN} characters or fewer for bot ${existing.name}.`,
            },
            400,
          );
        }
        validatedCustomPrompt = entry.customPrompt;
      }

      const effectiveProvider =
        (entry.cliProvider as CliProvider | undefined) ?? existing.cliProvider;
      const effectiveCustomCommand =
        validatedCustomCommand !== undefined ? validatedCustomCommand : existing.customCommand;
      if (effectiveProvider === "custom" && !effectiveCustomCommand) {
        return c.json(
          {
            error: `Custom CLI provider requires a non-empty customCommand executable for ${existing.name}.`,
          },
          400,
        );
      }

      validatedUpdates.push({
        id: existing.id,
        cliProvider: entry.cliProvider as CliProvider | undefined,
        model: validatedModel,
        customCommand: validatedCustomCommand,
        customPrompt: validatedCustomPrompt,
      });
    }

    const updatedBots = deps.repos.bots.batchUpdateConfig(validatedUpdates);
    deps.telemetry.emitActivity({
      eventType: "bot_updated",
      status: "info",
      message: `Saved configuration for ${updatedBots.length} agent bot(s) in batch.`,
      metadata: { count: updatedBots.length, botNames: updatedBots.map((b) => b.name) },
    });
    deps.telemetry.emitStateChanged("bot", "updated");
    return c.json(updatedBots);
  };

  router.put("/bots/batch", handleBatchUpdateBots);
  router.patch("/bots/batch", handleBatchUpdateBots);

  router.patch("/bots/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.repos.bots.getById(id);
    if (!existing) {
      return c.json({ error: `Agent bot not found: ${id}` }, 404);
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

    const body = rawBody as Partial<UpdateBotRequest>;

    if (
      body.cliProvider !== undefined &&
      (typeof body.cliProvider !== "string" || !VALID_CLI_PROVIDERS.has(body.cliProvider))
    ) {
      return c.json({ error: "Invalid cliProvider." }, 400);
    }

    let validatedModel: string | undefined;
    if (body.model !== undefined) {
      if (typeof body.model !== "string") {
        return c.json({ error: "model must be a string." }, 400);
      }
      const modelCheck = validateModelName(body.model);
      if (!modelCheck.ok) {
        return c.json({ error: modelCheck.error }, 400);
      }
      validatedModel = modelCheck.value;
    }

    let validatedCustomCommand: string | null | undefined;
    if (body.customCommand !== undefined) {
      if (body.customCommand !== null && typeof body.customCommand !== "string") {
        return c.json({ error: "customCommand must be a string or null." }, 400);
      }
      const cmdValidation = validateCustomCommand(body.customCommand);
      if (!cmdValidation.ok) {
        return c.json({ error: cmdValidation.error }, 400);
      }
      validatedCustomCommand = cmdValidation.value;
    }

    const effectiveProvider = body.cliProvider ?? existing.cliProvider;
    const effectiveCustomCommand =
      validatedCustomCommand !== undefined ? validatedCustomCommand : existing.customCommand;
    if (effectiveProvider === "custom" && !effectiveCustomCommand) {
      return c.json(
        { error: "Custom CLI provider requires a non-empty customCommand executable." },
        400,
      );
    }

    let validatedCustomPrompt: string | undefined;
    if (body.customPrompt !== undefined) {
      if (typeof body.customPrompt !== "string") {
        return c.json({ error: "customPrompt must be a string." }, 400);
      }
      if (body.customPrompt.length > MAX_CUSTOM_PROMPT_LEN) {
        return c.json(
          { error: `customPrompt must be ${MAX_CUSTOM_PROMPT_LEN} characters or fewer.` },
          400,
        );
      }
      validatedCustomPrompt = body.customPrompt;
    }

    const updated = deps.repos.bots.updateConfig(id, {
      cliProvider: body.cliProvider,
      model: validatedModel,
      customCommand: validatedCustomCommand,
      customPrompt: validatedCustomPrompt,
    });

    if (!updated) {
      return c.json({ error: `Agent bot not found: ${id}` }, 404);
    }

    deps.telemetry.emitActivity({
      botId: updated.id,
      eventType: "bot_updated",
      status: "info",
      message: `Updated ${updated.name} configuration (${updated.cliProvider}${updated.model ? ` / ${updated.model}` : ""}).`,
    });
    deps.telemetry.emitStateChanged("bot", "updated", updated.id);

    return c.json(updated);
  });

  router.get("/routines", (c) => {
    return c.json(deps.repos.routines.list());
  });

  router.post("/routines", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    if (!isPlainObject(rawBody)) {
      return c.json({ error: "Request body must be a JSON object." }, 400);
    }

    const body = rawBody as Partial<CreateRoutineRequest>;
    if (typeof body.name !== "string" || !body.name.trim()) {
      return c.json({ error: "Routine name is required." }, 400);
    }

    if (typeof body.cronExpression !== "string") {
      return c.json({ error: "cronExpression is required." }, 400);
    }

    const cronValidation = validateCronExpression(body.cronExpression);
    if (!cronValidation.ok) {
      return c.json({ error: cronValidation.error }, 400);
    }

    if (
      typeof body.categoryFilter !== "string" ||
      !VALID_CATEGORY_FILTERS.has(body.categoryFilter)
    ) {
      return c.json({ error: "Invalid categoryFilter." }, 400);
    }

    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean." }, 400);
    }

    const trimmedCron = body.cronExpression.trim();
    const enabled = body.enabled ?? true;
    let computedNext: string | null = null;
    try {
      // Validate satisfiability (e.g. reject Feb 31) even when creating a disabled routine.
      computedNext = computeNextRunAt(trimmedCron);
    } catch (error) {
      if (error instanceof CronScheduleError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
    const nextRunAt = enabled ? computedNext : null;

    const created = deps.repos.routines.create({
      name: body.name.trim(),
      cronExpression: trimmedCron,
      categoryFilter: body.categoryFilter,
      enabled,
      nextRunAt,
    });

    deps.telemetry.emitActivity({
      eventType: "routine_created",
      status: "info",
      message: `Created scheduled routine "${created.name}" (${created.cronExpression}).`,
      metadata: { routineId: created.id, categoryFilter: created.categoryFilter },
    });
    deps.telemetry.emitStateChanged("routine", "created", created.id);

    return c.json(created, 201);
  });

  router.patch("/routines/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.repos.routines.getById(id);
    if (!existing) {
      return c.json({ error: `Scheduled routine not found: ${id}` }, 404);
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

    const body = rawBody as Partial<UpdateRoutineRequest>;

    if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) {
      return c.json({ error: "Routine name cannot be empty." }, 400);
    }

    if (
      body.categoryFilter !== undefined &&
      (typeof body.categoryFilter !== "string" || !VALID_CATEGORY_FILTERS.has(body.categoryFilter))
    ) {
      return c.json({ error: "Invalid categoryFilter." }, 400);
    }

    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled must be a boolean." }, 400);
    }

    let nextCron: string | undefined;
    let nextRunAt: string | null | undefined;
    if (body.cronExpression !== undefined) {
      if (typeof body.cronExpression !== "string") {
        return c.json({ error: "cronExpression must be a string." }, 400);
      }
      const cronValidation = validateCronExpression(body.cronExpression);
      if (!cronValidation.ok) {
        return c.json({ error: cronValidation.error }, 400);
      }
      nextCron = body.cronExpression.trim();
      const willBeEnabled = body.enabled ?? existing.enabled;
      let computedNext: string;
      try {
        // Validate satisfiability (e.g. reject Feb 31) even when disabling a routine.
        computedNext = computeNextRunAt(nextCron);
      } catch (error) {
        if (error instanceof CronScheduleError) {
          return c.json({ error: error.message }, 400);
        }
        throw error;
      }
      nextRunAt = willBeEnabled ? computedNext : null;
    } else if (body.enabled === true && !existing.nextRunAt) {
      try {
        nextRunAt = computeNextRunAt(existing.cronExpression);
      } catch (error) {
        if (error instanceof CronScheduleError) {
          return c.json({ error: error.message }, 400);
        }
        throw error;
      }
    } else if (body.enabled === false) {
      nextRunAt = null;
    }

    const updated = deps.repos.routines.update(id, {
      name: body.name?.trim(),
      cronExpression: nextCron,
      categoryFilter: body.categoryFilter,
      enabled: body.enabled,
      nextRunAt,
    });

    if (!updated) {
      return c.json({ error: `Scheduled routine not found: ${id}` }, 404);
    }

    deps.telemetry.emitStateChanged("routine", "updated", updated.id);
    return c.json(updated);
  });

  router.delete("/routines/:id", (c) => {
    const id = c.req.param("id");
    const deleted = deps.repos.routines.delete(id);
    if (!deleted) {
      return c.json({ error: `Scheduled routine not found: ${id}` }, 404);
    }

    deps.telemetry.emitActivity({
      eventType: "routine_deleted",
      status: "info",
      message: `Deleted scheduled routine ${id}.`,
      metadata: { routineId: id },
    });
    deps.telemetry.emitStateChanged("routine", "deleted", id);

    return c.json({ deleted: true });
  });

  router.get("/checker/runs", (c) => {
    return c.json(deps.repos.checkerRuns.list());
  });

  router.post("/checker/run", async (c) => {
    let body: TriggerCheckerRunRequest = {};
    const contentLength = c.req.header("content-length");
    if (contentLength !== "0") {
      const rawText = await c.req.text();
      if (rawText.trim().length > 0) {
        try {
          const parsed: unknown = JSON.parse(rawText);
          if (!isPlainObject(parsed)) {
            return c.json({ error: "Request body must be a JSON object." }, 400);
          }
          body = parsed as TriggerCheckerRunRequest;
        } catch {
          return c.json({ error: "Invalid JSON request body." }, 400);
        }
      }
    }

    if (
      body.categoryFilter !== undefined &&
      (typeof body.categoryFilter !== "string" || !VALID_CATEGORY_FILTERS.has(body.categoryFilter))
    ) {
      return c.json({ error: "Invalid categoryFilter." }, 400);
    }

    let effectiveCategoryFilter = body.categoryFilter;
    let routineId: string | null = null;
    if (body.routineId !== undefined) {
      if (typeof body.routineId !== "string" || !body.routineId.trim()) {
        return c.json({ error: "Invalid routineId." }, 400);
      }
      const routine = deps.repos.routines.getById(body.routineId);
      if (!routine) {
        return c.json({ error: `Scheduled routine not found: ${body.routineId}` }, 404);
      }
      routineId = routine.id;
      if (!effectiveCategoryFilter) {
        effectiveCategoryFilter = routine.categoryFilter;
      }
    }

    try {
      const isAsync = c.req.query("async") === "true";
      const runOptions = {
        routineId,
        triggerType: "manual" as const,
        categoryFilter: effectiveCategoryFilter ?? "all",
      };
      if (isAsync) {
        const run = deps.checker.startAsync(runOptions);
        return c.json(run, 202);
      }
      const run = await deps.checker.run(runOptions);
      return c.json(run, 201);
    } catch (error) {
      if (error instanceof CheckerConflictError) {
        return c.json({ error: error.message, code: "CHECKER_CONFLICT" }, 409);
      }
      throw error;
    }
  });

  router.post("/checker/runs/:id/cancel", (c) => {
    const id = c.req.param("id");
    try {
      const cancelled = deps.checker.cancelRun(id);
      if (!cancelled) {
        return c.json({ error: `Checker run not found: ${id}` }, 404);
      }
      return c.json(cancelled);
    } catch (error) {
      if (error instanceof CheckerConflictError) {
        return c.json({ error: error.message, code: "CHECKER_CONFLICT" }, 409);
      }
      throw error;
    }
  });

  return router;
}
