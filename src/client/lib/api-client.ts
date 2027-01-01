import type {
  ApiErrorResponse,
  BatchUpdateBotsRequest,
  CreateRepoRequest,
  CreateRoutineRequest,
  DeleteRepoResponse,
  DiagnosticsResponse,
  HealthResponse,
  InspectAllGuidelinesResponse,
  ListTasksQuery,
  OverviewResponse,
  RejectTaskRequest,
  ReplanTaskRequest,
  TriggerCheckerRunRequest,
  UpdateBotRequest,
  UpdateCategoryPolicyRequest,
  UpdateRepoRequest,
  UpdateRoutineRequest,
  UpdateTaskDraftRequest,
} from "../../shared/api.js";
import type {
  AgentBot,
  CategoryPolicyConfig,
  CheckerRun,
  KanbanTask,
  RepoCategory,
  Repository,
  ScheduledRoutine,
} from "../../shared/types.js";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    headers,
  });

  const rawText = await response.text();
  let parsed: unknown = null;
  let parseFailed = false;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
      parseFailed = true;
    }
  }

  if (!response.ok) {
    const errPayload = parsed as Partial<ApiErrorResponse> | null;
    const message =
      errPayload && typeof errPayload.error === "string" && errPayload.error.length > 0
        ? errPayload.error
        : rawText || `Request failed with status ${response.status}`;
    throw new ApiClientError(message, response.status, errPayload?.code);
  }

  if (response.status !== 204 && (parseFailed || !rawText)) {
    throw new ApiClientError(
      "Expected JSON response from server.",
      response.status,
      "INVALID_JSON",
    );
  }

  return parsed as T;
}

export const apiClient = {
  getHealth(signal?: AbortSignal): Promise<HealthResponse> {
    return requestJson<HealthResponse>("/api/health", { signal });
  },

  getOverview(signal?: AbortSignal): Promise<OverviewResponse> {
    return requestJson<OverviewResponse>("/api/overview", { signal });
  },

  getDiagnostics(
    signal?: AbortSignal,
    options?: { refresh?: boolean },
  ): Promise<DiagnosticsResponse> {
    const qs = options?.refresh ? "?refresh=true" : "";
    return requestJson<DiagnosticsResponse>(`/api/diagnostics${qs}`, { signal });
  },

  listRepos(signal?: AbortSignal): Promise<Repository[]> {
    return requestJson<Repository[]>("/api/repos", { signal });
  },

  createRepo(payload: CreateRepoRequest): Promise<Repository> {
    return requestJson<Repository>("/api/repos", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateRepo(id: string, payload: UpdateRepoRequest): Promise<Repository> {
    return requestJson<Repository>(`/api/repos/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  deleteRepo(id: string): Promise<DeleteRepoResponse> {
    return requestJson<DeleteRepoResponse>(`/api/repos/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  inspectRepoGuidelines(id: string): Promise<Repository> {
    return requestJson<Repository>(`/api/repos/${encodeURIComponent(id)}/inspect-guidelines`, {
      method: "POST",
    });
  },

  inspectAllRepoGuidelines(): Promise<InspectAllGuidelinesResponse> {
    return requestJson<InspectAllGuidelinesResponse>("/api/repos/inspect-guidelines-all", {
      method: "POST",
    });
  },

  listCategoryPolicies(signal?: AbortSignal): Promise<CategoryPolicyConfig[]> {
    return requestJson<CategoryPolicyConfig[]>("/api/category-policies", { signal });
  },

  updateCategoryPolicy(
    category: RepoCategory,
    payload: UpdateCategoryPolicyRequest,
  ): Promise<CategoryPolicyConfig> {
    return requestJson<CategoryPolicyConfig>(
      `/api/category-policies/${encodeURIComponent(category)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
  },

  resetCategoryPolicy(category: RepoCategory): Promise<CategoryPolicyConfig> {
    return requestJson<CategoryPolicyConfig>(
      `/api/category-policies/${encodeURIComponent(category)}/reset`,
      {
        method: "POST",
      },
    );
  },

  listBots(signal?: AbortSignal): Promise<AgentBot[]> {
    return requestJson<AgentBot[]>("/api/bots", { signal });
  },

  updateBot(id: string, payload: UpdateBotRequest): Promise<AgentBot> {
    return requestJson<AgentBot>(`/api/bots/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  batchUpdateBots(payload: BatchUpdateBotsRequest): Promise<AgentBot[]> {
    return requestJson<AgentBot[]>("/api/bots/batch", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  listRoutines(signal?: AbortSignal): Promise<ScheduledRoutine[]> {
    return requestJson<ScheduledRoutine[]>("/api/routines", { signal });
  },

  createRoutine(payload: CreateRoutineRequest): Promise<ScheduledRoutine> {
    return requestJson<ScheduledRoutine>("/api/routines", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateRoutine(id: string, payload: UpdateRoutineRequest): Promise<ScheduledRoutine> {
    return requestJson<ScheduledRoutine>(`/api/routines/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  deleteRoutine(id: string): Promise<{ deleted: boolean }> {
    return requestJson<{ deleted: boolean }>(`/api/routines/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  listCheckerRuns(signal?: AbortSignal): Promise<CheckerRun[]> {
    return requestJson<CheckerRun[]>("/api/checker/runs", { signal });
  },

  triggerCheckerRun(
    payload: TriggerCheckerRunRequest = {},
    options?: { async?: boolean },
  ): Promise<CheckerRun> {
    const qs = options?.async ? "?async=true" : "";
    return requestJson<CheckerRun>(`/api/checker/run${qs}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  cancelCheckerRun(id: string): Promise<CheckerRun> {
    return requestJson<CheckerRun>(`/api/checker/runs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    });
  },

  listTasks(query: ListTasksQuery = {}, signal?: AbortSignal): Promise<KanbanTask[]> {
    const params = new URLSearchParams();
    if (query.status) params.set("status", query.status);
    if (query.repoId) params.set("repoId", query.repoId);
    if (query.category) params.set("category", query.category);
    const qs = params.toString();
    return requestJson<KanbanTask[]>(qs ? `/api/tasks?${qs}` : "/api/tasks", { signal });
  },

  getTask(id: string, signal?: AbortSignal): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}`, { signal });
  },

  replanTask(id: string, payload: ReplanTaskRequest): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/replan`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  approveTask(id: string, options?: { async?: boolean }): Promise<KanbanTask> {
    const qs = options?.async ? "?async=true" : "";
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/approve${qs}`, {
      method: "POST",
    });
  },

  retryTask(id: string, options?: { async?: boolean }): Promise<KanbanTask> {
    const qs = options?.async ? "?async=true" : "";
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/retry${qs}`, {
      method: "POST",
    });
  },

  cancelTask(id: string): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    });
  },

  updateTaskDraft(id: string, payload: UpdateTaskDraftRequest): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/draft`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  approveFinalTask(id: string): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/approve-final`, {
      method: "POST",
    });
  },

  rejectTask(id: string, payload: RejectTaskRequest = {}): Promise<KanbanTask> {
    return requestJson<KanbanTask>(`/api/tasks/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  deleteTask(id: string): Promise<{ deleted: boolean }> {
    return requestJson<{ deleted: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};
