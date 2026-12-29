import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  FileCode2,
  MessageSquarePlus,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { KanbanTask, RepoCategory, Repository, TaskStatus } from "../../shared/types.js";
import {
  CategoryBadge,
  formatDurationMs,
  formatTimestamp,
  RiskTierBadge,
  TaskStatusBadge,
} from "../components/Layout.js";
import { apiClient } from "../lib/api-client.js";

interface KanbanPageProps {
  refreshSignal: number;
  onMutated: () => void;
}

interface KanbanColumnDef {
  id: string;
  title: string;
  statuses: TaskStatus[];
  accent: string;
}

const KANBAN_COLUMNS: KanbanColumnDef[] = [
  {
    id: "queued",
    title: "Queued for Approval",
    statuses: ["queued_for_approval", "replanning"],
    accent: "border-sky-500/40",
  },
  {
    id: "executing",
    title: "In Execution / Auditing",
    statuses: ["approved_dispatched", "auditing"],
    accent: "border-cyan-500/40",
  },
  {
    id: "waiting",
    title: "Waiting for Approval",
    statuses: ["waiting_for_approval"],
    accent: "border-amber-500/50",
  },
  {
    id: "done",
    title: "Done",
    statuses: ["done"],
    accent: "border-emerald-500/40",
  },
  {
    id: "rejected",
    title: "Rejected",
    statuses: ["rejected"],
    accent: "border-rose-500/40",
  },
];

export function KanbanPage({ refreshSignal, onMutated }: KanbanPageProps) {
  const [tasks, setTasks] = useState<KanbanTask[]>([]);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [filterRepoId, setFilterRepoId] = useState<string>("");
  const [filterCategory, setFilterCategory] = useState<"" | RepoCategory>("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [replanComment, setReplanComment] = useState("");
  const [rejectReason, setRejectReason] = useState("");

  const loadBoard = useCallback(async () => {
    try {
      setError(null);
      const [tasksData, reposData] = await Promise.all([
        apiClient.listTasks({
          repoId: filterRepoId || undefined,
          category: filterCategory || undefined,
        }),
        apiClient.listRepos(),
      ]);
      setTasks(tasksData);
      setRepos(reposData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Kanban tasks.");
    } finally {
      setLoading(false);
    }
  }, [filterRepoId, filterCategory]);

  useEffect(() => {
    if (refreshSignal >= 0) {
      void loadBoard();
    }
  }, [loadBoard, refreshSignal]);

  useEffect(() => {
    if (!selectedTaskId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedTaskId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedTaskId]);

  const repoById = new Map<string, Repository>();
  for (const repo of repos) {
    repoById.set(repo.id, repo);
  }

  const selectedTask = selectedTaskId ? (tasks.find((t) => t.id === selectedTaskId) ?? null) : null;

  const updateSelectedTaskInList = (updated: KanbanTask) => {
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    setSelectedTaskId(updated.id);
  };

  const handleReplan = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedTask || !replanComment.trim()) return;
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiClient.replanTask(selectedTask.id, {
        comment: replanComment.trim(),
      });
      setReplanComment("");
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to replan task.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveDispatch = async (taskId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiClient.approveTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve and dispatch task.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveFinal = async (taskId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiClient.approveFinalTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve final execution.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleReject = async (taskId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiClient.rejectTask(taskId, {
        reason: rejectReason.trim() || undefined,
      });
      setRejectReason("");
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject task.");
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div data-testid="kanban-page" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-100">
            Human-in-the-Loop Kanban Gate Board
          </h1>
          <p className="text-sm text-slate-400">
            Review orchestrator proposals, replan with comments, dispatch Worker + Auditor
            pipelines, and approve public actions
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadBoard()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Board
        </button>
      </div>

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <label htmlFor="kanban-repo-filter" className="text-xs font-mono text-slate-400">
            Repository:
          </label>
          <select
            id="kanban-repo-filter"
            data-testid="kanban-repo-filter"
            value={filterRepoId}
            onChange={(e) => setFilterRepoId(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
          >
            <option value="">All Repositories</option>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.owner}/{r.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="kanban-category-filter" className="text-xs font-mono text-slate-400">
            Category:
          </label>
          <select
            id="kanban-category-filter"
            data-testid="kanban-category-filter"
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value as "" | RepoCategory)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
          >
            <option value="">All Categories</option>
            <option value="maintainer">Maintainer</option>
            <option value="collaborator">Collaborator</option>
            <option value="contributor">Open Source Contributor</option>
          </select>
        </div>

        <div className="ml-auto text-xs font-mono text-slate-400 tabular-nums">
          Showing {tasks.length} tasks
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="kanban-error-banner"
          className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-4 py-3 text-sm text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* 5-Column Kanban Board */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 items-start">
        {KANBAN_COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
          return (
            <section
              key={col.id}
              data-testid={`kanban-col-${col.id}`}
              className={`rounded-xl border border-slate-800 border-t-2 ${col.accent} bg-slate-900/75 p-3 space-y-3 min-h-[320px]`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  {col.title}
                </h2>
                <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] font-mono text-slate-300 tabular-nums">
                  {colTasks.length}
                </span>
              </div>

              {colTasks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-[11px] font-mono text-slate-500">
                  Empty
                </div>
              ) : (
                <div className="space-y-2.5">
                  {colTasks.map((task) => {
                    const repo = repoById.get(task.repoId);
                    const repoSlug = repo ? `${repo.owner}/${repo.name}` : task.repoId;
                    return (
                      <button
                        key={task.id}
                        type="button"
                        data-testid={`kanban-card-${task.id}`}
                        onClick={() => {
                          setSelectedTaskId(task.id);
                          setReplanComment("");
                          setRejectReason("");
                        }}
                        className="w-full text-left rounded-lg border border-slate-800 bg-slate-950/85 p-3 space-y-2 hover:border-cyan-500/60 hover:bg-slate-950 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-100 leading-snug">
                            {task.title}
                          </span>
                          <span className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                            Rev {task.revision}
                          </span>
                        </div>

                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {repoSlug} ({task.sourceRef})
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <CategoryBadge category={task.category} />
                          <RiskTierBadge riskTier={task.riskTier} />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              task.guidelinesChecked
                                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                                : "border-slate-700 bg-slate-900 text-slate-400"
                            }`}
                          >
                            {task.guidelinesChecked ? "Guidelines OK" : "Guidelines Pending"}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              task.attributionVerified
                                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                                : "border-amber-500/35 bg-amber-500/10 text-amber-300"
                            }`}
                          >
                            {task.attributionVerified ? "Attributed" : "Unverified Attr"}
                          </span>
                        </div>

                        {task.blockingReasons.length > 0 && (
                          <div className="rounded border border-rose-500/40 bg-rose-950/50 px-2 py-1 text-[11px] text-rose-200 flex items-center gap-1.5">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                            <span>{task.blockingReasons.length} blocking guard(s)</span>
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Task Detail Modal / Drawer */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-end">
          <button
            type="button"
            aria-label="Close task detail backdrop"
            onClick={() => setSelectedTaskId(null)}
            className="fixed inset-0 bg-black/75 backdrop-blur-xs cursor-default"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-modal-title"
            data-testid="task-detail-modal"
            className="relative z-10 h-full w-full max-w-2xl overflow-y-auto border-l border-slate-800 bg-slate-950 p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <TaskStatusBadge status={selectedTask.status} />
                  <CategoryBadge category={selectedTask.category} />
                  <RiskTierBadge riskTier={selectedTask.riskTier} />
                  <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs font-mono text-slate-300">
                    Rev #{selectedTask.revision}
                  </span>
                </div>
                <h2 id="task-modal-title" className="text-lg font-bold text-slate-100">
                  {selectedTask.title}
                </h2>
                <div className="text-xs font-mono text-slate-400">
                  {(() => {
                    const r = repoById.get(selectedTask.repoId);
                    return r ? `${r.owner}/${r.name}` : selectedTask.repoId;
                  })()} | {selectedTask.sourceType}: {selectedTask.sourceRef} | action:{" "}
                  {selectedTask.actionType}
                </div>
              </div>

              <button
                type="button"
                data-testid="close-task-modal-btn"
                aria-label="Close task detail"
                onClick={() => setSelectedTaskId(null)}
                className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-400 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Blocking Reasons Callout */}
            {selectedTask.blockingReasons.length > 0 && (
              <div
                data-testid="task-blocking-reasons"
                className="rounded-lg border border-rose-500/50 bg-rose-950/60 p-3 space-y-1.5"
              >
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-200">
                  <AlertOctagon className="h-4 w-4 text-rose-400" />
                  Blocking Reasons & Policy Guards
                </div>
                <ul className="list-disc pl-5 space-y-1 text-xs text-rose-100">
                  {selectedTask.blockingReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Description & Proposed Action */}
            <div className="grid grid-cols-1 gap-3">
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-1">
                <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Description
                </div>
                <p className="text-sm text-slate-200 whitespace-pre-wrap">
                  {selectedTask.description}
                </p>
              </div>
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-3 space-y-1">
                <div className="text-[11px] font-mono uppercase tracking-wider text-cyan-300">
                  Orchestrator Proposed Action
                </div>
                <p
                  data-testid="task-proposed-action"
                  className="text-sm text-cyan-100 whitespace-pre-wrap"
                >
                  {selectedTask.proposedAction}
                </p>
              </div>
            </div>

            {/* Policy & Attribution Status */}
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
              <span
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 ${
                  selectedTask.guidelinesChecked
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Guidelines: {selectedTask.guidelinesChecked ? "Checked" : "Pending"}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 ${
                  selectedTask.attributionVerified
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Attribution: {selectedTask.attributionVerified ? "Verified" : "Unverified"}
              </span>
            </div>

            {/* Worker Execution Result & Draft Public Payload */}
            {selectedTask.workerResult && (
              <section
                data-testid="task-worker-result"
                className="rounded-lg border border-slate-800 bg-slate-900/75 p-3 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-200">
                    <FileCode2 className="h-4 w-4 text-cyan-400" />
                    Worker Result ({selectedTask.workerResult.botName})
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono">
                    <span
                      className={`rounded border px-1.5 py-0.5 ${
                        selectedTask.workerResult.success
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                          : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                      }`}
                    >
                      {selectedTask.workerResult.success ? "Succeeded" : "Failed"}
                    </span>
                    <span className="text-slate-400">
                      {formatDurationMs(selectedTask.workerResult.durationMs)}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-200">{selectedTask.workerResult.summary}</p>

                <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-400">
                  <span>
                    Checks: {selectedTask.workerResult.checksPassed ? "PASSED" : "FAILED"}
                  </span>
                  <span>
                    Conflicts:{" "}
                    {selectedTask.workerResult.hasMergeConflicts
                      ? selectedTask.workerResult.conflictFiles.join(", ") || "Detected"
                      : "None"}
                  </span>
                  {selectedTask.workerResult.cliCommand && (
                    <span>CLI: {selectedTask.workerResult.cliCommand}</span>
                  )}
                </div>

                {selectedTask.workerResult.checkOutput && (
                  <pre className="rounded border border-slate-800 bg-slate-950 p-2 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-36">
                    {selectedTask.workerResult.checkOutput}
                  </pre>
                )}

                {selectedTask.workerResult.draftPayload && (
                  <div
                    data-testid="task-draft-payload"
                    className="rounded border border-amber-500/40 bg-amber-950/20 p-2.5 space-y-1.5"
                  >
                    <div className="text-[11px] font-mono uppercase tracking-wider text-amber-300">
                      Pending Public Draft Payload ({selectedTask.workerResult.draftPayload.kind})
                    </div>
                    <pre className="text-[11px] font-mono text-amber-100 overflow-x-auto max-h-48">
                      {JSON.stringify(selectedTask.workerResult.draftPayload, null, 2)}
                    </pre>
                  </div>
                )}
              </section>
            )}

            {/* Auditor Validation Report */}
            {selectedTask.auditorResult && (
              <section
                data-testid="task-auditor-result"
                className="rounded-lg border border-slate-800 bg-slate-900/75 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-200">
                    <ShieldCheck className="h-4 w-4 text-indigo-400" />
                    Auditor Report ({selectedTask.auditorResult.auditorBotName})
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 text-[11px] font-mono ${
                      selectedTask.auditorResult.passed
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                        : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                    }`}
                  >
                    {selectedTask.auditorResult.passed ? "AUDIT PASSED" : "AUDIT FAILED"}
                  </span>
                </div>
                <p className="text-xs text-slate-200">{selectedTask.auditorResult.summary}</p>
                <div className="flex items-center gap-3 text-[11px] font-mono text-slate-400">
                  <span>
                    Checks Verified: {selectedTask.auditorResult.checksVerified ? "Yes" : "No"}
                  </span>
                  <span>
                    Policy Compliant: {selectedTask.auditorResult.policyCompliant ? "Yes" : "No"}
                  </span>
                </div>
                {selectedTask.auditorResult.findings.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300">
                    {selectedTask.auditorResult.findings.map((finding) => (
                      <li key={finding}>{finding}</li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* Comment Thread */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400">
                Collaboration & Replan Thread ({selectedTask.comments.length})
              </h3>
              {selectedTask.comments.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-500">
                  No comments yet.
                </div>
              ) : (
                <ul data-testid="task-comments-list" className="space-y-2">
                  {selectedTask.comments.map((comment) => (
                    <li
                      key={comment.id}
                      className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="uppercase text-cyan-300 font-semibold">
                          {comment.author}
                        </span>
                        <span className="text-slate-500">{formatTimestamp(comment.createdAt)}</span>
                      </div>
                      <p className="text-slate-200 whitespace-pre-wrap">{comment.body}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Comment & Replan Form */}
            {(selectedTask.status === "queued_for_approval" ||
              selectedTask.status === "waiting_for_approval") && (
              <form
                onSubmit={(e) => void handleReplan(e)}
                data-testid="replan-task-form"
                className="rounded-lg border border-slate-800 bg-slate-900/80 p-3 space-y-2"
              >
                <label
                  htmlFor="replan-comment-input"
                  className="block text-xs font-mono text-slate-300"
                >
                  Comment & Replan with Orchestrator
                </label>
                <textarea
                  id="replan-comment-input"
                  data-testid="replan-comment-input"
                  rows={2}
                  value={replanComment}
                  onChange={(e) => setReplanComment(e.target.value)}
                  placeholder="Provide feedback or ask the orchestrator to adjust the plan..."
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    data-testid="replan-submit-btn"
                    disabled={actionBusy || !replanComment.trim()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    Comment & Replan
                  </button>
                </div>
              </form>
            )}

            {/* HITL Decision Actions */}
            {(selectedTask.status === "queued_for_approval" ||
              selectedTask.status === "waiting_for_approval") && (
              <div className="border-t border-slate-800 pt-4 space-y-3">
                <div>
                  <label
                    htmlFor="reject-reason-input"
                    className="block text-[11px] font-mono text-slate-400 mb-1"
                  >
                    Optional Rejection Reason
                  </label>
                  <input
                    id="reject-reason-input"
                    data-testid="reject-reason-input"
                    type="text"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Reason if rejecting this task..."
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-rose-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="reject-task-btn"
                    disabled={actionBusy}
                    onClick={() => void handleReject(selectedTask.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4" />
                    Reject
                  </button>

                  {selectedTask.status === "queued_for_approval" && (
                    <button
                      type="button"
                      data-testid="approve-dispatch-btn"
                      disabled={actionBusy}
                      onClick={() => void handleApproveDispatch(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <Play className="h-4 w-4" />
                      Approve & Dispatch
                    </button>
                  )}

                  {selectedTask.status === "waiting_for_approval" && (
                    <button
                      type="button"
                      data-testid="approve-publish-btn"
                      disabled={actionBusy}
                      onClick={() => void handleApproveFinal(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Check className="h-4 w-4" />
                      Approve & Publish
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
