import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  KanbanSquare,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Table2,
  X,
  XCircle,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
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
  dotClass: string;
  barClass: string;
}

const KANBAN_COLUMNS: KanbanColumnDef[] = [
  {
    id: "queued",
    title: "Queued for Approval",
    statuses: ["queued_for_approval", "replanning"],
    dotClass: "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]",
    barClass: "bg-sky-400",
  },
  {
    id: "executing",
    title: "In Execution / Auditing",
    statuses: ["approved_dispatched", "auditing"],
    dotClass: "bg-[#9B8CFF] animate-pulse shadow-[0_0_8px_rgba(155,140,255,0.75)]",
    barClass: "bg-[#9B8CFF]",
  },
  {
    id: "waiting",
    title: "Waiting for Approval",
    statuses: ["waiting_for_approval"],
    dotClass: "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]",
    barClass: "bg-amber-400",
  },
  {
    id: "done",
    title: "Done",
    statuses: ["done"],
    dotClass: "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]",
    barClass: "bg-emerald-400",
  },
  {
    id: "rejected",
    title: "Rejected",
    statuses: ["rejected"],
    dotClass: "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.65)]",
    barClass: "bg-rose-400",
  },
];

function cardAccentBarClass(task: KanbanTask): string {
  if (task.blockingReasons.length > 0) return "bg-rose-400";
  if (task.status === "done") return "bg-emerald-400";
  if (task.status === "waiting_for_approval") return "bg-amber-400";
  if (task.status === "rejected") return "bg-rose-400";
  if (task.status === "approved_dispatched" || task.status === "auditing") return "bg-[#9B8CFF]";
  return "bg-sky-400";
}

export function KanbanPage({ refreshSignal, onMutated }: KanbanPageProps) {
  const [tasks, setTasks] = useState<KanbanTask[]>([]);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [filterRepoId, setFilterRepoId] = useState<string>("");
  const [filterCategory, setFilterCategory] = useState<"" | RepoCategory>("");
  const [viewMode, setViewMode] = useState<"kanban" | "table">("kanban");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    "replan" | "approve" | "approve-final" | "reject" | "cancel" | "save-draft" | null
  >(null);
  const actionBusy = busyAction !== null;

  const [replanComment, setReplanComment] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [editingDraft, setEditingDraft] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftCommitMessage, setDraftCommitMessage] = useState("");

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);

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

  const selectedTask = selectedTaskId ? (tasks.find((t) => t.id === selectedTaskId) ?? null) : null;

  // Synchronize native modal <dialog> with selectedTask (Modern Web Guidance)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selectedTask) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [selectedTask]);

  const closeModal = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    setSelectedTaskId(null);
  }, []);

  const isPointerOutsideDialog = (event: React.PointerEvent<HTMLDialogElement>): boolean => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  const repoById = new Map<string, Repository>();
  for (const repo of repos) {
    repoById.set(repo.id, repo);
  }

  const updateSelectedTaskInList = (updated: KanbanTask) => {
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    setSelectedTaskId(updated.id);
  };

  const handleReplan = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedTask || !replanComment.trim()) return;
    setBusyAction("replan");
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
      setBusyAction(null);
    }
  };

  const handleApproveDispatch = async (taskId: string) => {
    setBusyAction("approve");
    setError(null);
    try {
      const updated = await apiClient.approveTask(taskId, { async: true });
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve and dispatch task.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelExecution = async (taskId: string) => {
    setBusyAction("cancel");
    setError(null);
    try {
      const updated = await apiClient.cancelTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel task execution.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartEditDraft = (task: KanbanTask) => {
    const dp = task.workerResult?.draftPayload;
    setDraftTitle(dp?.title ?? "");
    setDraftBody(dp?.body ?? "");
    setDraftCommitMessage(dp?.commitMessage ?? "");
    setEditingDraft(true);
  };

  const handleSaveDraft = async (taskId: string) => {
    setBusyAction("save-draft");
    setError(null);
    try {
      const updated = await apiClient.updateTaskDraft(taskId, {
        ...(draftTitle.trim() ? { title: draftTitle.trim() } : {}),
        body: draftBody,
        ...(draftCommitMessage.trim() ? { commitMessage: draftCommitMessage.trim() } : {}),
      });
      setEditingDraft(false);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save draft payload.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveFinal = async (taskId: string) => {
    setBusyAction("approve-final");
    setError(null);
    try {
      const updated = await apiClient.approveFinalTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve final execution.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (taskId: string) => {
    setBusyAction("reject");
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
      setBusyAction(null);
    }
  };

  return (
    <div data-testid="kanban-page" className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">HITL Kanban Gate Board</h1>
          <p className="mt-0.5 text-sm text-zinc-400">
            Review orchestrator proposals, replan in conversation, dispatch Worker + Auditor runs,
            and approve public actions
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadBoard()}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#14161C] px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-[#1C1F28] transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Board
        </button>
      </div>

      {/* View Switcher & Filter Toolbar (Task Automate inspired) */}
      <div className="rounded-2xl bento-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4 border-b sm:border-b-0 border-white/[0.06] pb-2 sm:pb-0">
          <button
            type="button"
            data-testid="view-mode-kanban"
            aria-pressed={viewMode === "kanban"}
            onClick={() => setViewMode("kanban")}
            className={`relative inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium transition-colors ${
              viewMode === "kanban" ? "text-white" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <KanbanSquare className="h-3.5 w-3.5" />
            Kanban
            {viewMode === "kanban" && (
              <span className="absolute inset-x-0 -bottom-[10px] h-0.5 rounded-full bg-[#9B8CFF]" />
            )}
          </button>
          <button
            type="button"
            data-testid="view-mode-table"
            aria-pressed={viewMode === "table"}
            onClick={() => setViewMode("table")}
            className={`relative inline-flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium transition-colors ${
              viewMode === "table" ? "text-white" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Table2 className="h-3.5 w-3.5" />
            Table
            {viewMode === "table" && (
              <span className="absolute inset-x-0 -bottom-[10px] h-0.5 rounded-full bg-[#9B8CFF]" />
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <label htmlFor="kanban-repo-filter" className="text-[11px] font-mono text-zinc-500">
              Repo
            </label>
            <select
              id="kanban-repo-filter"
              data-testid="kanban-repo-filter"
              value={filterRepoId}
              onChange={(e) => setFilterRepoId(e.target.value)}
              className="rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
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
            <label htmlFor="kanban-category-filter" className="text-[11px] font-mono text-zinc-500">
              Category
            </label>
            <select
              id="kanban-category-filter"
              data-testid="kanban-category-filter"
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value as "" | RepoCategory)}
              className="rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
            >
              <option value="">All Categories</option>
              <option value="maintainer">Maintainer</option>
              <option value="collaborator">Collaborator</option>
              <option value="contributor">Open Source Contributor</option>
            </select>
          </div>

          <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2.5 py-1 text-[11px] font-mono text-zinc-400 tabular-nums">
            {tasks.length} tasks
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="kanban-error-banner"
          className="rounded-2xl border border-rose-400/35 bg-rose-950/40 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
          <span>{error}</span>
        </div>
      )}

      {/* Kanban Board View (Image 4 inspired) */}
      {viewMode === "kanban" && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 items-start">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
            return (
              <section
                key={col.id}
                data-testid={`kanban-col-${col.id}`}
                className="rounded-2xl bento-card p-3 flex flex-col gap-3 min-h-[420px]"
              >
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2 w-2 rounded-full shrink-0 ${col.dotClass}`} />
                    <h2 className="text-xs font-semibold tracking-tight text-zinc-100 truncate">
                      {col.title}
                    </h2>
                  </div>
                  <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono text-zinc-400 tabular-nums">
                    {colTasks.length}
                  </span>
                </div>

                {colTasks.length === 0 ? (
                  <div className="flex-1 rounded-xl border border-dashed border-white/[0.07] hatch-track p-6 flex flex-col items-center justify-center gap-1 text-center text-[11px] font-mono text-zinc-500">
                    <span>Empty</span>
                    <span className="text-[10px] text-zinc-600">No tasks in stage</span>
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
                          className="w-full text-left rounded-2xl border border-white/[0.07] bg-[#161820] p-3.5 space-y-2.5 hover:border-[#9B8CFF]/50 hover:bg-[#1B1E28] transition-all shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                        >
                          {/* Signature top-left glowing accent bar (Image 4) */}
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`h-1 w-8 rounded-full ${cardAccentBarClass(task)}`}
                              aria-hidden="true"
                            />
                            <span className="rounded-full border border-white/10 bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono text-zinc-300">
                              Rev {task.revision}
                            </span>
                          </div>

                          <div className="text-xs font-semibold text-white leading-snug">
                            {task.title}
                          </div>

                          <div className="text-[11px] font-mono text-zinc-400 truncate">
                            {repoSlug} ({task.sourceRef})
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <CategoryBadge category={task.category} />
                            <RiskTierBadge riskTier={task.riskTier} />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-white/[0.05] text-[10px] font-mono">
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`rounded-full border px-2 py-0.5 ${
                                  task.guidelinesChecked
                                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                                    : "border-white/10 bg-white/[0.04] text-zinc-400"
                                }`}
                              >
                                {task.guidelinesChecked ? "Guidelines OK" : "Guidelines Pending"}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 ${
                                  task.attributionVerified
                                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                                    : "border-amber-400/30 bg-amber-400/10 text-amber-200"
                                }`}
                              >
                                {task.attributionVerified ? "Attributed" : "Unverified Attr"}
                              </span>
                            </div>
                            {task.comments.length > 0 && (
                              <span className="inline-flex items-center gap-1 text-zinc-400">
                                <MessageSquare className="h-3 w-3" />
                                {task.comments.length}
                              </span>
                            )}
                          </div>

                          {task.blockingReasons.length > 0 && (
                            <div className="rounded-xl border border-rose-400/35 bg-rose-950/50 px-2.5 py-1.5 text-[11px] text-rose-200 flex items-center gap-1.5">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-300" />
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
      )}

      {/* Grouped Table View (Image 3 inspired) */}
      {viewMode === "table" && (
        <div className="space-y-4">
          {KANBAN_COLUMNS.map((col) => {
            const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
            return (
              <section key={col.id} className="rounded-3xl bento-card p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 px-2">
                  <div className="flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${col.dotClass}`} />
                    <h2 className="text-sm font-semibold text-white">{col.title}</h2>
                    <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono text-zinc-400 tabular-nums">
                      {colTasks.length}
                    </span>
                  </div>
                </div>
                {colTasks.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-white/[0.06] px-4 py-4 text-xs font-mono text-zinc-500">
                    No tasks in this stage
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {colTasks.map((task) => {
                      const repo = repoById.get(task.repoId);
                      const repoSlug = repo ? `${repo.owner}/${repo.name}` : task.repoId;
                      return (
                        <button
                          key={task.id}
                          type="button"
                          onClick={() => {
                            setSelectedTaskId(task.id);
                            setReplanComment("");
                            setRejectReason("");
                          }}
                          className="w-full rounded-2xl border border-white/[0.06] bg-[#15171F] hover:bg-[#1B1E28] hover:border-[#9B8CFF]/45 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left transition-all"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`h-5 w-1 rounded-full shrink-0 ${cardAccentBarClass(task)}`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">
                                {task.title}
                              </div>
                              <div className="text-[11px] font-mono text-zinc-500">
                                {repoSlug} ({task.sourceRef}) - Rev {task.revision}
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-zinc-400">
                              <MessageSquare className="h-3 w-3" />
                              {task.comments.length}
                            </span>
                            <CategoryBadge category={task.category} />
                            <RiskTierBadge riskTier={task.riskTier} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Native Modal Drawer (Modern Web Guidance <dialog> + SynthAI Chat Thread) */}
      <dialog
        ref={dialogRef}
        data-testid="task-detail-modal"
        aria-labelledby="task-modal-title"
        className="vesper-drawer obsidian-scroll"
        onCancel={() => {
          setSelectedTaskId(null);
        }}
        onClose={() => {
          setSelectedTaskId(null);
        }}
        onPointerDown={(event) => {
          pressedOutsideRef.current = isPointerOutsideDialog(event);
        }}
        onPointerUp={(event) => {
          if (pressedOutsideRef.current && isPointerOutsideDialog(event)) {
            closeModal();
          }
          pressedOutsideRef.current = false;
        }}
      >
        {selectedTask && (
          <div className="flex flex-col h-full">
            {/* Drawer Header */}
            <div className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-4 flex items-start justify-between gap-3">
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <TaskStatusBadge status={selectedTask.status} />
                  <CategoryBadge category={selectedTask.category} />
                  <RiskTierBadge riskTier={selectedTask.riskTier} />
                  <span className="rounded-full border border-white/10 bg-[#171920] px-2.5 py-0.5 text-[11px] font-mono text-zinc-300">
                    Rev #{selectedTask.revision}
                  </span>
                  {selectedTask.publishedUrl && (
                    <a
                      href={selectedTask.publishedUrl}
                      target="_blank"
                      rel="noreferrer"
                      data-testid="task-published-link"
                      className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-400/20"
                    >
                      <ExternalLink className="h-3 w-3" />
                      View on GitHub
                    </a>
                  )}
                </div>
                <h1 id="task-modal-title" className="text-lg font-bold text-white leading-snug">
                  {selectedTask.title}
                </h1>
                <div className="text-xs font-mono text-zinc-400">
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
                onClick={closeModal}
                className="rounded-full border border-white/10 bg-[#171920] p-2 text-zinc-300 hover:bg-white/10 hover:text-white transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto obsidian-scroll p-6 space-y-5">
              {/* Blocking Reasons Callout */}
              {selectedTask.blockingReasons.length > 0 && (
                <div
                  data-testid="task-blocking-reasons"
                  className="rounded-2xl border border-rose-400/40 bg-rose-950/45 p-4 space-y-2"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-200">
                    <AlertOctagon className="h-4 w-4 text-rose-300" />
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
                <div className="rounded-2xl bento-card p-4 space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                    Description
                  </div>
                  <p className="text-sm text-zinc-200 whitespace-pre-wrap leading-relaxed">
                    {selectedTask.description}
                  </p>
                </div>
                <div className="rounded-2xl border border-[#9B8CFF]/30 bg-[#9B8CFF]/[0.07] p-4 space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#CFC7FF]">
                    Orchestrator Proposed Action
                  </div>
                  <p
                    data-testid="task-proposed-action"
                    className="text-sm text-[#EFECE8] whitespace-pre-wrap leading-relaxed"
                  >
                    {selectedTask.proposedAction}
                  </p>
                </div>
              </div>

              {/* Policy & Attribution Chips */}
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                    selectedTask.guidelinesChecked
                      ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                      : "border-amber-400/35 bg-amber-400/10 text-amber-200"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Guidelines: {selectedTask.guidelinesChecked ? "Checked" : "Pending"}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                    selectedTask.attributionVerified
                      ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                      : "border-amber-400/35 bg-amber-400/10 text-amber-200"
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Attribution: {selectedTask.attributionVerified ? "Verified" : "Unverified"}
                </span>
              </div>

              {/* Worker Execution Result */}
              {selectedTask.workerResult && (
                <section
                  data-testid="task-worker-result"
                  className="rounded-2xl bento-card p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                      <FileCode2 className="h-4 w-4 text-[#CFC7FF]" />
                      Worker Result ({selectedTask.workerResult.botName})
                    </div>
                    <div className="flex items-center gap-2 text-[11px] font-mono">
                      <span
                        className={`rounded-full border px-2 py-0.5 ${
                          selectedTask.workerResult.success
                            ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                            : "border-rose-400/35 bg-rose-400/10 text-rose-200"
                        }`}
                      >
                        {selectedTask.workerResult.success ? "Succeeded" : "Failed"}
                      </span>
                      <span className="text-zinc-400">
                        {formatDurationMs(selectedTask.workerResult.durationMs)}
                      </span>
                    </div>
                  </div>

                  <p className="text-xs text-zinc-200">{selectedTask.workerResult.summary}</p>

                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-zinc-400">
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
                    <pre className="rounded-xl border border-white/[0.07] bg-[#08090C] p-3 text-[11px] font-mono text-zinc-300 overflow-x-auto max-h-36">
                      {selectedTask.workerResult.checkOutput}
                    </pre>
                  )}

                  {selectedTask.workerResult.draftPayload && (
                    <div
                      data-testid="task-draft-payload"
                      className="rounded-xl border border-amber-400/35 bg-amber-950/20 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[11px] font-mono uppercase tracking-wider text-amber-200">
                          Pending Public Draft Payload (
                          {selectedTask.workerResult.draftPayload.kind})
                        </div>
                        {selectedTask.status === "waiting_for_approval" && !editingDraft && (
                          <button
                            type="button"
                            data-testid="edit-draft-btn"
                            onClick={() => handleStartEditDraft(selectedTask)}
                            className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-0.5 text-[10px] font-medium text-amber-100 hover:bg-amber-400/20"
                          >
                            <Pencil className="h-3 w-3" />
                            Edit Draft
                          </button>
                        )}
                      </div>
                      {editingDraft ? (
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={draftTitle}
                            onChange={(e) => setDraftTitle(e.target.value)}
                            placeholder="Title (optional)"
                            className="w-full rounded-lg border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                          />
                          <textarea
                            rows={4}
                            value={draftBody}
                            onChange={(e) => setDraftBody(e.target.value)}
                            placeholder="Draft body..."
                            className="w-full rounded-lg border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                          />
                          <input
                            type="text"
                            value={draftCommitMessage}
                            onChange={(e) => setDraftCommitMessage(e.target.value)}
                            placeholder="Commit message (optional)"
                            className="w-full rounded-lg border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingDraft(false)}
                              className="rounded-full border border-white/12 px-3 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              data-testid="save-draft-btn"
                              disabled={actionBusy}
                              onClick={() => void handleSaveDraft(selectedTask.id)}
                              className="rounded-full bg-amber-400 px-3.5 py-1 text-[11px] font-semibold text-[#1A1203] hover:bg-amber-300 disabled:opacity-50"
                            >
                              {busyAction === "save-draft" ? "Saving..." : "Save Draft"}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <pre className="text-[11px] font-mono text-amber-100 overflow-x-auto max-h-48">
                          {JSON.stringify(selectedTask.workerResult.draftPayload, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* Auditor Validation Report */}
              {selectedTask.auditorResult && (
                <section
                  data-testid="task-auditor-result"
                  className="rounded-2xl bento-card p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                      <ShieldCheck className="h-4 w-4 text-emerald-300" />
                      Auditor Report ({selectedTask.auditorResult.auditorBotName})
                    </div>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-mono ${
                        selectedTask.auditorResult.passed
                          ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                          : "border-rose-400/35 bg-rose-400/10 text-rose-200"
                      }`}
                    >
                      {selectedTask.auditorResult.passed ? "AUDIT PASSED" : "AUDIT FAILED"}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-200">{selectedTask.auditorResult.summary}</p>
                  <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-400">
                    <span>
                      Checks Verified: {selectedTask.auditorResult.checksVerified ? "Yes" : "No"}
                    </span>
                    <span>
                      Policy Compliant: {selectedTask.auditorResult.policyCompliant ? "Yes" : "No"}
                    </span>
                  </div>
                  {selectedTask.auditorResult.findings.length > 0 && (
                    <ul className="list-disc pl-5 space-y-1 text-xs text-zinc-300">
                      {selectedTask.auditorResult.findings.map((finding) => (
                        <li key={finding}>{finding}</li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {/* SynthAI-style Collaboration & Replan Thread (Image 4 inspired) */}
              <section className="space-y-3">
                <h2 className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  Collaboration & Replan Thread ({selectedTask.comments.length})
                </h2>
                {selectedTask.comments.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-white/[0.08] p-4 text-xs text-zinc-500">
                    No comments yet. Send feedback below to replan with the orchestrator.
                  </div>
                ) : (
                  <ul data-testid="task-comments-list" className="space-y-2.5">
                    {selectedTask.comments.map((comment) => {
                      const isUser = comment.author === "user";
                      return (
                        <li
                          key={comment.id}
                          className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
                        >
                          <div
                            className={`max-w-[90%] px-4 py-2.5 text-xs space-y-1 ${
                              isUser
                                ? "rounded-2xl rounded-br-sm bg-[#6D5EF6] text-white"
                                : "rounded-2xl rounded-bl-sm border border-white/[0.08] bg-[#181A22] text-zinc-200"
                            }`}
                          >
                            <div
                              className={`flex items-center gap-2 font-mono text-[10px] uppercase ${
                                isUser ? "text-violet-100/80 justify-end" : "text-[#CFC7FF]"
                              }`}
                            >
                              <span className="font-semibold">{comment.author}</span>
                              <span className={isUser ? "text-violet-100/70" : "text-zinc-500"}>
                                {formatTimestamp(comment.createdAt)}
                              </span>
                            </div>
                            <p className="whitespace-pre-wrap leading-relaxed">{comment.body}</p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Comment & Replan Composer */}
              {(selectedTask.status === "queued_for_approval" ||
                selectedTask.status === "waiting_for_approval") && (
                <form
                  onSubmit={(e) => void handleReplan(e)}
                  data-testid="replan-task-form"
                  className="rounded-2xl border border-white/[0.08] bg-[#14161D] p-3 space-y-2.5"
                >
                  <label
                    htmlFor="replan-comment-input"
                    className="block text-[11px] font-mono text-zinc-400"
                  >
                    Comment & Replan with Orchestrator
                  </label>
                  <textarea
                    id="replan-comment-input"
                    data-testid="replan-comment-input"
                    rows={2}
                    value={replanComment}
                    onChange={(e) => setReplanComment(e.target.value)}
                    placeholder="Ask the orchestrator to adjust the plan..."
                    className="w-full rounded-xl border border-white/10 bg-[#0B0C10] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      data-testid="replan-submit-btn"
                      disabled={actionBusy || !replanComment.trim()}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#9B8CFF] px-4 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#B2A6FF] transition-colors disabled:opacity-50"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" />
                      {busyAction === "replan" ? "Replanning..." : "Comment & Replan"}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Sticky Cancel Footer when Executing */}
            {(selectedTask.status === "approved_dispatched" ||
              selectedTask.status === "auditing") && (
              <div className="sticky bottom-0 border-t border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-4 flex items-center justify-between gap-3">
                <span className="text-xs font-mono text-[#CFC7FF]">
                  Task is currently {selectedTask.status.replaceAll("_", " ")}...
                </span>
                <button
                  type="button"
                  data-testid="cancel-task-btn"
                  disabled={actionBusy}
                  onClick={() => void handleCancelExecution(selectedTask.id)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/40 bg-rose-400/10 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-400/20 disabled:opacity-50"
                >
                  <XCircle className="h-4 w-4" />
                  {busyAction === "cancel" ? "Cancelling..." : "Cancel Execution"}
                </button>
              </div>
            )}

            {/* Sticky HITL Decision Footer */}
            {(selectedTask.status === "queued_for_approval" ||
              selectedTask.status === "waiting_for_approval") && (
              <div className="sticky bottom-0 border-t border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-4 space-y-3">
                <div>
                  <label
                    htmlFor="reject-reason-input"
                    className="block text-[10px] font-mono uppercase tracking-wider text-zinc-500 mb-1"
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
                    className="w-full rounded-xl border border-white/10 bg-[#14161D] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-400 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="reject-task-btn"
                    disabled={actionBusy}
                    onClick={() => void handleReject(selectedTask.id)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/40 bg-rose-400/10 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-400/20 transition-colors disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4" />
                    {busyAction === "reject" ? "Rejecting..." : "Reject"}
                  </button>

                  {selectedTask.status === "queued_for_approval" && (
                    <button
                      type="button"
                      data-testid="approve-dispatch-btn"
                      disabled={actionBusy}
                      onClick={() => void handleApproveDispatch(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-white px-5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-zinc-200 shadow-[0_2px_14px_rgba(255,255,255,0.16)] transition-colors disabled:opacity-50"
                    >
                      <Play className="h-4 w-4" />
                      {busyAction === "approve" ? "Dispatching..." : "Approve & Dispatch"}
                    </button>
                  )}

                  {selectedTask.status === "waiting_for_approval" && (
                    <button
                      type="button"
                      data-testid="approve-publish-btn"
                      disabled={actionBusy}
                      onClick={() => void handleApproveFinal(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-5 py-2 text-xs font-semibold text-[#06140E] hover:bg-emerald-300 shadow-[0_2px_14px_rgba(52,211,153,0.28)] transition-colors disabled:opacity-50"
                    >
                      <Check className="h-4 w-4" />
                      {busyAction === "approve-final" ? "Publishing..." : "Approve & Publish"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </dialog>
    </div>
  );
}
