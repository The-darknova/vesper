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
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type {
  ActivityEvent,
  AgentBot,
  KanbanTask,
  RepoCategory,
  Repository,
  TaskStatus,
  TaskTurn,
} from "../../shared/types.js";
import { toSafeHttpUrl } from "../../shared/validation.js";
import {
  BotAvatar,
  CategoryBadge,
  formatDurationMs,
  formatTimestamp,
  RiskTierBadge,
  TaskStatusBadge,
} from "../components/Layout.js";
import { apiClient } from "../lib/api-client.js";
import {
  detectMovedTaskIds,
  isTaskActiveStatus,
  resolveTaskLiveTelemetry,
} from "../lib/kanban-live.js";

interface KanbanPageProps {
  refreshSignal: number;
  onMutated: () => void;
  bots?: AgentBot[];
  recentEvents?: ActivityEvent[];
}

function LiveEqualizer({ className = "text-[#CFC7FF]" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-end gap-[2px] h-3 shrink-0 ${className}`}
    >
      <span className="vesper-eq-bar-1 w-[2px] h-3 rounded-full bg-current" />
      <span className="vesper-eq-bar-2 w-[2px] h-3 rounded-full bg-current" />
      <span className="vesper-eq-bar-3 w-[2px] h-3 rounded-full bg-current" />
    </span>
  );
}

interface KanbanColumnDef {
  id: string;
  title: string;
  statuses: TaskStatus[];
  dotClass: string;
  barClass: string;
}

const QUEUED_STAGE: KanbanColumnDef = {
  id: "queued",
  title: "Queued for Approval",
  statuses: ["queued_for_approval", "replanning"],
  dotClass: "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]",
  barClass: "bg-sky-400",
};

const PIPELINE_COLUMNS: KanbanColumnDef[] = [
  {
    id: "queued_execution",
    title: "Waiting for Execution",
    statuses: ["queued_for_execution"],
    dotClass: "bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.65)]",
    barClass: "bg-cyan-400",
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

const ALL_STAGES: KanbanColumnDef[] = [QUEUED_STAGE, ...PIPELINE_COLUMNS];

function unwrapDisplaySummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of ["summary", "response", "result", "output", "text", "content"]) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  } catch {
    // Keep raw text when not valid JSON.
  }
  return trimmed;
}

function resolveDisplayTurns(task: KanbanTask): TaskTurn[] {
  if (Array.isArray(task.turns) && task.turns.length > 0) {
    return task.turns.map((turn) => ({
      ...turn,
      summary: unwrapDisplaySummary(turn.summary),
    }));
  }
  const fallback: TaskTurn[] = [];
  if (task.workerResult) {
    fallback.push({
      id: `legacy-worker-${task.id}`,
      turnNumber: fallback.length + 1,
      phase: "worker",
      botId: task.workerResult.botId,
      botName: task.workerResult.botName,
      status: task.workerResult.success
        ? task.workerResult.checksPassed
          ? "success"
          : "warning"
        : "error",
      summary: unwrapDisplaySummary(task.workerResult.summary),
      details: task.workerResult.checkOutput || undefined,
      durationMs: task.workerResult.durationMs,
      createdAt: task.workerResult.executedAt,
    });
  }
  if (task.auditorResult) {
    fallback.push({
      id: `legacy-auditor-${task.id}`,
      turnNumber: fallback.length + 1,
      phase: "auditor",
      botId: task.auditorResult.auditorBotId,
      botName: task.auditorResult.auditorBotName,
      status: task.auditorResult.passed ? "success" : "warning",
      summary: unwrapDisplaySummary(task.auditorResult.summary),
      findings: task.auditorResult.findings,
      durationMs: task.auditorResult.durationMs,
      createdAt: task.auditorResult.auditedAt,
    });
  }
  return fallback;
}

function cardAccentBarClass(task: KanbanTask): string {
  if (task.blockingReasons.length > 0) return "bg-rose-400";
  if (task.status === "done") return "bg-emerald-400";
  if (task.status === "waiting_for_approval") return "bg-amber-400";
  if (task.status === "rejected") return "bg-rose-400";
  if (task.status === "queued_for_execution") return "bg-cyan-400";
  if (task.status === "approved_dispatched" || task.status === "auditing") return "bg-[#9B8CFF]";
  return "bg-sky-400";
}

export function KanbanPage({
  refreshSignal,
  onMutated,
  bots = [],
  recentEvents = [],
}: KanbanPageProps) {
  const [tasks, setTasks] = useState<KanbanTask[]>([]);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [filterRepoId, setFilterRepoId] = useState<string>("");
  const [filterCategory, setFilterCategory] = useState<"" | RepoCategory>("");
  const [viewMode, setViewMode] = useState<"kanban" | "table">("kanban");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [motionPaused, setMotionPaused] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [recentlyMovedIds, setRecentlyMovedIds] = useState<Set<string>>(() => new Set());

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    | "replan"
    | "approve"
    | "retry"
    | "approve-final"
    | "reject"
    | "cancel"
    | "save-draft"
    | "delete"
    | null
  >(null);
  const actionBusy = busyAction !== null;

  const [replanComment, setReplanComment] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editingDraft, setEditingDraft] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [draftCommitMessage, setDraftCommitMessage] = useState("");

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const prevStatusesRef = useRef<Map<string, TaskStatus>>(new Map());
  const moveClearTimerRef = useRef<number | null>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const runningBots = bots.filter((bot) => bot.status === "running");
  const activeTasks = tasks.filter((task) => isTaskActiveStatus(task.status));
  const waitingTasksCount = tasks.filter((task) => task.status === "waiting_for_approval").length;
  const hasLiveWork = runningBots.length > 0 || activeTasks.length > 0;

  useEffect(() => {
    if (!hasLiveWork) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasLiveWork]);

  useEffect(() => {
    const moved = detectMovedTaskIds(prevStatusesRef.current, tasks);
    const nextMap = new Map<string, TaskStatus>();
    for (const task of tasks) {
      nextMap.set(task.id, task.status);
    }
    prevStatusesRef.current = nextMap;

    if (moved.length > 0) {
      setRecentlyMovedIds((prev) => {
        const merged = new Set(prev);
        for (const id of moved) merged.add(id);
        return merged;
      });
      if (moveClearTimerRef.current !== null) {
        window.clearTimeout(moveClearTimerRef.current);
      }
      moveClearTimerRef.current = window.setTimeout(() => {
        setRecentlyMovedIds(new Set());
        moveClearTimerRef.current = null;
      }, 1200);
    }
  }, [tasks]);

  useEffect(() => {
    return () => {
      if (moveClearTimerRef.current !== null) {
        window.clearTimeout(moveClearTimerRef.current);
      }
    };
  }, []);

  const loadBoard = useCallback(async () => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setRefreshing(true);

    try {
      setError(null);
      const [tasksData, reposData] = await Promise.all([
        apiClient.listTasks(
          {
            repoId: filterRepoId || undefined,
            category: filterCategory || undefined,
          },
          controller.signal,
        ),
        apiClient.listRepos(controller.signal),
      ]);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setTasks(tasksData);
      setRepos(reposData);
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load Kanban tasks.");
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [filterRepoId, filterCategory]);

  useEffect(() => {
    return () => {
      loadControllerRef.current?.abort();
    };
  }, []);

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

  const resetModalDraftState = useCallback(() => {
    setEditingDraft(false);
    setDraftTitle("");
    setDraftBody("");
    setDraftCommitMessage("");
    setReplanComment("");
    setRejectReason("");
    setConfirmingDelete(false);
    setModalError(null);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset drawer state whenever selected task changes
  useEffect(() => {
    resetModalDraftState();
  }, [selectedTaskId, resetModalDraftState]);

  const closeModal = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    resetModalDraftState();
    setSelectedTaskId(null);
  }, [resetModalDraftState]);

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
    setModalError(null);
    try {
      const updated = await apiClient.replanTask(selectedTask.id, {
        comment: replanComment.trim(),
      });
      setReplanComment("");
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to replan task.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveDispatch = async (taskId: string) => {
    setBusyAction("approve");
    setModalError(null);
    try {
      const updated = await apiClient.approveTask(taskId, { async: true });
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to approve and dispatch task.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryExecution = async (taskId: string) => {
    setBusyAction("retry");
    setModalError(null);
    try {
      const updated = await apiClient.retryTask(taskId, { async: true });
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to retry task execution.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelExecution = async (taskId: string) => {
    setBusyAction("cancel");
    setModalError(null);
    try {
      const updated = await apiClient.cancelTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to cancel task execution.");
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
    setModalError(null);
  };

  const handleSaveDraft = async (taskId: string) => {
    setBusyAction("save-draft");
    setModalError(null);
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
      setModalError(err instanceof Error ? err.message : "Failed to save draft payload.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveFinal = async (taskId: string) => {
    setBusyAction("approve-final");
    setModalError(null);
    try {
      const updated = await apiClient.approveFinalTask(taskId);
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to approve final execution.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (taskId: string) => {
    setBusyAction("reject");
    setModalError(null);
    try {
      const updated = await apiClient.rejectTask(taskId, {
        reason: rejectReason.trim() || undefined,
      });
      setRejectReason("");
      updateSelectedTaskInList(updated);
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to reject task.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    setBusyAction("delete");
    setModalError(null);
    try {
      await apiClient.deleteTask(taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      closeModal();
      await loadBoard();
      onMutated();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Failed to delete card.");
    } finally {
      setBusyAction(null);
    }
  };

  const renderTaskCard = (task: KanbanTask) => {
    const repo = repoById.get(task.repoId);
    const repoSlug = repo ? `${repo.owner}/${repo.name}` : task.repoId;
    const telemetry = resolveTaskLiveTelemetry(task, bots, recentEvents, nowMs);
    const isPromoted = recentlyMovedIds.has(task.id);
    const isAuditStep = task.status === "auditing";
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
        className={`vesper-card-enter w-full text-left rounded-2xl border p-4 space-y-3 hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9B8CFF] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] ${
          telemetry.isWorking
            ? "vesper-working-sheen border-[#9B8CFF]/45 bg-[#191B26] hover:border-[#B2A6FF]"
            : "border-white/[0.07] bg-[#161820] hover:border-[#9B8CFF]/50 hover:bg-[#1B1E28]"
        }${isPromoted ? " vesper-card-promoted" : ""}`}
      >
        {telemetry.isWorking && (
          <div
            aria-hidden="true"
            className="h-1 w-full overflow-hidden rounded-full bg-[#9B8CFF]/15"
          >
            <div className="vesper-shimmer-beam h-full w-1/3 rounded-full bg-gradient-to-r from-transparent via-[#B8ACFF] to-transparent" />
          </div>
        )}

        {/* Signature top-left glowing accent bar */}
        <div className="flex items-center justify-between gap-2">
          <span
            className={`h-1 w-8 rounded-full shrink-0 ${cardAccentBarClass(task)}`}
            aria-hidden="true"
          />
          <div className="flex items-center gap-1.5 shrink-0">
            {task.status === "waiting_for_approval" && (
              <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[9px] font-mono uppercase whitespace-nowrap shrink-0 text-amber-200">
                Needs Review
              </span>
            )}
            <span className="rounded-full border border-white/10 bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono whitespace-nowrap shrink-0 text-zinc-300">
              Rev {task.revision}
            </span>
          </div>
        </div>

        <div
          title={task.title}
          className="text-[13px] font-semibold text-white leading-snug line-clamp-3"
        >
          {task.title}
        </div>

        {telemetry.isWorking && (
          <div className="rounded-xl border border-[#9B8CFF]/25 bg-[#0D0F16]/90 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {telemetry.bot && (
                  <BotAvatar name={telemetry.bot.name} status={telemetry.bot.status} size="xs" />
                )}
                <LiveEqualizer />
                <span className="text-[10px] font-mono font-semibold text-[#E5E0FF] truncate">
                  {telemetry.phaseLabel}
                </span>
              </div>
              <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                {formatDurationMs(telemetry.elapsedMs)}
              </span>
            </div>
            <div className="text-[10px] font-mono text-zinc-400 truncate">
              {telemetry.activityText}
            </div>
            <div className="flex items-center gap-1.5 text-[9px] font-mono">
              <span
                className={`rounded-full px-1.5 py-0.5 ${
                  isAuditStep
                    ? "bg-emerald-400/15 text-emerald-200"
                    : "bg-[#9B8CFF]/25 text-[#ECE8FF]"
                }`}
              >
                Worker
              </span>
              <span className="text-zinc-600">-&gt;</span>
              <span
                className={`rounded-full px-1.5 py-0.5 ${
                  isAuditStep ? "bg-[#9B8CFF]/25 text-[#ECE8FF]" : "bg-white/[0.05] text-zinc-500"
                }`}
              >
                Audit
              </span>
            </div>
          </div>
        )}

        <div
          title={`${repoSlug} (${task.sourceRef})`}
          className="text-[11px] font-mono text-zinc-400 truncate"
        >
          {repoSlug} ({task.sourceRef})
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <CategoryBadge category={task.category} />
          <RiskTierBadge riskTier={task.riskTier} />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-white/[0.06] text-[10px] font-mono">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full border px-2 py-0.5 whitespace-nowrap ${
                task.guidelinesChecked
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                  : "border-white/10 bg-white/[0.04] text-zinc-400"
              }`}
            >
              {task.guidelinesChecked ? "Guidelines OK" : "Guidelines Pending"}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 whitespace-nowrap ${
                task.attributionVerified
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                  : "border-amber-400/30 bg-amber-400/10 text-amber-200"
              }`}
            >
              {task.attributionVerified ? "Attributed" : "Unverified Attr"}
            </span>
          </div>
          {task.comments.length > 0 && (
            <span className="inline-flex items-center gap-1 text-zinc-400 shrink-0">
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
  };

  const queuedTasks = tasks.filter((t) => QUEUED_STAGE.statuses.includes(t.status));

  return (
    <div
      data-testid="kanban-page"
      className={`space-y-6${motionPaused ? " kanban-motion-paused" : ""}`}
    >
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
          <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
          Refresh Board
        </button>
      </div>

      {/* View Switcher & Filter Toolbar (Task Automate inspired) */}
      <div className="rounded-2xl bento-card px-5 py-3 flex flex-wrap items-center justify-between gap-4">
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
              <span className="absolute inset-x-0 -bottom-[12px] h-0.5 rounded-full bg-[#9B8CFF]" />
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
              <span className="absolute inset-x-0 -bottom-[12px] h-0.5 rounded-full bg-[#9B8CFF]" />
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3.5">
          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="kanban-repo-filter"
              className="text-[11px] font-mono text-zinc-500 whitespace-nowrap"
            >
              Repo
            </label>
            <select
              id="kanban-repo-filter"
              data-testid="kanban-repo-filter"
              value={filterRepoId}
              onChange={(e) => setFilterRepoId(e.target.value)}
              className="vesper-select min-w-[172px] max-w-[230px] shrink-0 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
            >
              <option value="">All Repositories</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.owner}/{r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="kanban-category-filter"
              className="text-[11px] font-mono text-zinc-500 whitespace-nowrap"
            >
              Category
            </label>
            <select
              id="kanban-category-filter"
              data-testid="kanban-category-filter"
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value as "" | RepoCategory)}
              className="vesper-select min-w-[152px] max-w-[200px] shrink-0 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
            >
              <option value="">All Categories</option>
              <option value="maintainer">Maintainer</option>
              <option value="collaborator">Collaborator</option>
              <option value="contributor">Open Source Contributor</option>
            </select>
          </div>

          <button
            type="button"
            data-testid="kanban-motion-toggle"
            onClick={() => setMotionPaused((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#0B0C10] px-2.5 py-1 text-[11px] font-mono text-zinc-300 hover:border-white/20 hover:text-white transition-colors"
          >
            {motionPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {motionPaused ? "Resume Motion" : "Pause Motion"}
          </button>

          <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2.5 py-1 text-[11px] font-mono text-zinc-400 tabular-nums">
            {tasks.length} tasks
          </span>
        </div>
      </div>

      {/* Live Agent Mission Control Strip */}
      <div
        data-testid="kanban-live-strip"
        className={`rounded-2xl border px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs transition-colors ${
          hasLiveWork
            ? "border-[#9B8CFF]/35 bg-[#9B8CFF]/[0.08] shadow-[0_0_24px_rgba(155,140,255,0.08)]"
            : "border-white/[0.07] bg-[#111216]"
        }`}
      >
        {hasLiveWork ? (
          <>
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="relative inline-flex h-2.5 w-2.5 shrink-0">
                <span className="vesper-radar-ring absolute inset-0 rounded-full bg-[#9B8CFF]" />
                <span className="relative h-2.5 w-2.5 rounded-full bg-[#9B8CFF]" />
              </span>
              <LiveEqualizer />
              <span className="font-semibold text-[#EFECE8] whitespace-nowrap">
                {runningBots.length > 0
                  ? `${runningBots.length} agent${runningBots.length === 1 ? "" : "s"} working`
                  : `${activeTasks.length} active task${activeTasks.length === 1 ? "" : "s"}`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {runningBots.map((bot) => {
                const matchedTask = bot.currentTaskId
                  ? tasks.find((t) => t.id === bot.currentTaskId)
                  : undefined;
                if (matchedTask) {
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => setSelectedTaskId(matchedTask.id)}
                      className="inline-flex items-center gap-2 rounded-full border border-[#9B8CFF]/35 bg-[#0B0C10]/90 px-2.5 py-1 text-[11px] text-zinc-100 hover:border-[#9B8CFF]/70 transition-colors"
                    >
                      <BotAvatar name={bot.name} status={bot.status} size="xs" />
                      <span className="font-semibold">{bot.name}</span>
                      <span className="text-zinc-400 max-w-[180px] truncate">
                        {bot.currentActivity}
                      </span>
                    </button>
                  );
                }
                return (
                  <span
                    key={bot.id}
                    className="inline-flex items-center gap-2 rounded-full border border-[#9B8CFF]/30 bg-[#0B0C10]/85 px-2.5 py-1 text-[11px] text-zinc-100"
                  >
                    <BotAvatar name={bot.name} status={bot.status} size="xs" />
                    <span className="font-semibold">{bot.name}</span>
                    <span className="text-zinc-400 max-w-[180px] truncate">
                      {bot.currentActivity}
                    </span>
                  </span>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <div className="flex-1 min-w-0 flex items-center gap-3">
              <div className="flex -space-x-1.5 shrink-0">
                {bots.slice(0, 5).map((bot) => (
                  <BotAvatar key={bot.id} name={bot.name} status={bot.status} size="xs" />
                ))}
              </div>
              <span className="font-mono text-[11px] text-zinc-300 whitespace-nowrap shrink-0">
                {bots.length > 0 ? `${bots.length} agents ready` : "Fleet standby"}
              </span>
              {recentEvents[0] && (
                <span
                  title={recentEvents[0].message}
                  className="flex-1 min-w-0 text-[11px] font-mono text-zinc-500 truncate"
                >
                  Latest: {recentEvents[0].message}
                </span>
              )}
            </div>
            {waitingTasksCount > 0 && (
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-1 text-[11px] font-mono text-amber-200">
                <span className="relative inline-flex h-2 w-2">
                  <span className="vesper-radar-ring absolute inset-0 rounded-full bg-amber-400" />
                  <span className="relative h-2 w-2 rounded-full bg-amber-400" />
                </span>
                <span>{waitingTasksCount} awaiting review</span>
              </div>
            )}
          </>
        )}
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

      {/* Kanban Board View: Full-width Intake Tray + 5-column scrollable pipeline */}
      {viewMode === "kanban" && (
        <div className="space-y-5">
          {/* Approval Intake Tray (separated from the pipeline row for more breathing room) */}
          <section
            data-testid={`kanban-col-${QUEUED_STAGE.id}`}
            className="rounded-2xl bento-card p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${QUEUED_STAGE.dotClass}`} />
                <h2 className="text-sm font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
                  {QUEUED_STAGE.title}
                </h2>
                <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                  {queuedTasks.length}
                </span>
                <span className="text-xs text-zinc-500">
                  Orchestrator proposals awaiting initial approval or replan
                </span>
              </div>
            </div>

            {queuedTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.07] hatch-track py-3 px-4 flex items-center justify-center text-xs font-mono text-zinc-500">
                No proposals queued for approval
              </div>
            ) : (
              <div
                data-testid={`kanban-col-scroll-${QUEUED_STAGE.id}`}
                className="max-h-[340px] vesper-col-scroll obsidian-scroll pr-1.5 py-1"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {queuedTasks.map((task) => renderTaskCard(task))}
                </div>
              </div>
            )}
          </section>

          {/* Main 5-Column Pipeline Board with Independent Column Scroll */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 items-stretch">
            {PIPELINE_COLUMNS.map((col) => {
              const colTasks = tasks.filter((t) => col.statuses.includes(t.status));
              const isExecutingActive = col.id === "executing" && colTasks.length > 0;
              const isWaitingActive = col.id === "waiting" && colTasks.length > 0;
              return (
                <section
                  key={col.id}
                  data-testid={`kanban-col-${col.id}`}
                  className={`relative overflow-hidden rounded-2xl bento-card p-3.5 flex flex-col h-[clamp(460px,calc(100dvh-23rem),680px)] transition-all ${
                    isExecutingActive
                      ? "border-[#9B8CFF]/35 shadow-[0_0_28px_rgba(155,140,255,0.09)]"
                      : isWaitingActive
                        ? "border-amber-400/25"
                        : ""
                  }`}
                >
                  {isExecutingActive && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 top-0 h-[2px] overflow-hidden bg-[#9B8CFF]/20"
                    >
                      <div className="vesper-shimmer-beam h-full w-1/3 rounded-full bg-gradient-to-r from-transparent via-[#C4B5FD] to-transparent" />
                    </div>
                  )}

                  <div className="shrink-0 flex items-center justify-between gap-2 px-1 pb-3 border-b border-white/[0.06]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="relative inline-flex h-2 w-2 shrink-0">
                        {(isExecutingActive || isWaitingActive) && (
                          <span
                            className={`vesper-radar-ring absolute inset-0 rounded-full ${
                              isExecutingActive ? "bg-[#9B8CFF]" : "bg-amber-400"
                            }`}
                          />
                        )}
                        <span className={`relative h-2 w-2 rounded-full ${col.dotClass}`} />
                      </span>
                      <h2 className="text-xs font-semibold tracking-tight text-zinc-100 truncate">
                        {col.title}
                      </h2>
                      {isExecutingActive && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#9B8CFF]/40 bg-[#9B8CFF]/15 px-1.5 py-0.5 text-[9px] font-mono font-semibold text-[#E5E0FF] shrink-0">
                          <LiveEqualizer className="h-2.5 text-[#CFC7FF]" />
                          LIVE
                        </span>
                      )}
                    </div>
                    <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-2 py-0.5 text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                      {colTasks.length}
                    </span>
                  </div>

                  {colTasks.length === 0 ? (
                    <div
                      data-testid={`kanban-col-scroll-${col.id}`}
                      className="flex-1 min-h-0 mt-3 rounded-xl border border-dashed border-white/[0.07] hatch-track p-6 flex flex-col items-center justify-center gap-1.5 text-center text-xs font-mono text-zinc-500"
                    >
                      <span>Empty</span>
                      <span className="text-[10px] text-zinc-600">No tasks in stage</span>
                    </div>
                  ) : (
                    <div
                      data-testid={`kanban-col-scroll-${col.id}`}
                      className="flex-1 min-h-0 mt-2.5 vesper-col-scroll obsidian-scroll pr-1.5 py-1 space-y-3"
                    >
                      {colTasks.map((task) => renderTaskCard(task))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}

      {/* Grouped Table View (Image 3 inspired) */}
      {viewMode === "table" && (
        <div className="space-y-4">
          {ALL_STAGES.map((col) => {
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
                  <div className="max-h-[420px] vesper-col-scroll obsidian-scroll pr-1.5 space-y-2">
                    {colTasks.map((task) => {
                      const repo = repoById.get(task.repoId);
                      const repoSlug = repo ? `${repo.owner}/${repo.name}` : task.repoId;
                      const telemetry = resolveTaskLiveTelemetry(task, bots, recentEvents, nowMs);
                      return (
                        <button
                          key={task.id}
                          type="button"
                          onClick={() => {
                            setSelectedTaskId(task.id);
                            setReplanComment("");
                            setRejectReason("");
                          }}
                          className={`vesper-card-enter w-full rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left transition-all ${
                            telemetry.isWorking
                              ? "vesper-working-sheen border-[#9B8CFF]/40 bg-[#191B26] hover:border-[#B2A6FF]"
                              : "border-white/[0.06] bg-[#15171F] hover:bg-[#1B1E28] hover:border-[#9B8CFF]/45"
                          }`}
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
                            {telemetry.isWorking && (
                              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/15 px-2.5 py-0.5 text-[10px] font-mono text-[#E5E0FF] tabular-nums">
                                <LiveEqualizer className="h-2.5 text-[#CFC7FF]" />
                                {telemetry.phaseLabel} ({formatDurationMs(telemetry.elapsedMs)})
                              </span>
                            )}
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
          <div className="flex flex-col h-full min-h-0 flex-1 overflow-hidden">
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
                  {(() => {
                    const safeUrl = toSafeHttpUrl(selectedTask.publishedUrl);
                    return safeUrl ? (
                      <a
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="task-published-link"
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-400/20"
                      >
                        <ExternalLink className="h-3 w-3" />
                        View on GitHub
                      </a>
                    ) : null;
                  })()}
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
            <div className="flex-1 min-h-0 overflow-y-auto obsidian-scroll p-6 space-y-5">
              {modalError && (
                <div
                  role="alert"
                  data-testid="task-modal-error"
                  className="rounded-2xl border border-rose-400/40 bg-rose-950/45 px-4 py-3 text-xs text-rose-100 flex items-center gap-2.5"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
                  <span>{modalError}</span>
                </div>
              )}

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
                    {Array.from(new Set(selectedTask.blockingReasons)).map((reason) => (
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

              {/* Real Per-Turn Agent Summaries Timeline */}
              {(() => {
                const displayTurns = resolveDisplayTurns(selectedTask);
                if (displayTurns.length === 0) return null;
                return (
                  <section
                    data-testid="task-turns-section"
                    className="rounded-2xl bento-card p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-[11px] font-mono uppercase tracking-wider text-zinc-300">
                        Agent Turn Summaries ({displayTurns.length})
                      </h2>
                    </div>
                    <ol className="space-y-2.5">
                      {displayTurns.map((turn) => (
                        <li
                          key={turn.id}
                          data-testid={`task-turn-${turn.turnNumber}`}
                          className="rounded-xl border border-white/[0.07] bg-[#0B0C10]/90 p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-full border border-white/10 bg-[#171920] px-2 py-0.5 text-[10px] font-mono text-zinc-300 tabular-nums">
                                Turn #{turn.turnNumber}
                              </span>
                              <span className="rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/12 px-2 py-0.5 text-[10px] font-mono uppercase text-[#DAD3FF]">
                                {turn.phase}
                              </span>
                              <span className="font-semibold text-white">{turn.botName}</span>
                              {turn.provider && (
                                <span className="font-mono text-[10px] text-zinc-500">
                                  {turn.provider}
                                  {turn.model ? ` / ${turn.model}` : ""}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-[10px] font-mono text-zinc-500 tabular-nums">
                              {turn.durationMs > 0 && (
                                <span>{formatDurationMs(turn.durationMs)}</span>
                              )}
                              <span>{formatTimestamp(turn.createdAt)}</span>
                            </div>
                          </div>
                          <p className="text-zinc-200 whitespace-pre-wrap leading-relaxed">
                            {turn.summary}
                          </p>
                          {turn.findings && turn.findings.length > 0 && (
                            <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-amber-200">
                              {Array.from(new Set(turn.findings)).map((finding) => (
                                <li key={finding}>{finding}</li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ol>
                  </section>
                );
              })()}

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
                      {Array.from(new Set(selectedTask.auditorResult.findings)).map((finding) => (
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
              selectedTask.status === "auditing") &&
              (() => {
                const live = resolveTaskLiveTelemetry(selectedTask, bots, recentEvents, nowMs);
                return (
                  <div className="sticky bottom-0 border-t border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <LiveEqualizer />
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-[#E5E0FF] flex items-center gap-2">
                          <span>
                            {live.bot ? `${live.bot.name}: ` : ""}
                            {live.phaseLabel}
                          </span>
                          <span className="text-zinc-400 tabular-nums">
                            {formatDurationMs(live.elapsedMs)}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-zinc-400 truncate max-w-[340px]">
                          {live.activityText}
                        </div>
                      </div>
                    </div>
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
                );
              })()}

            {/* Sticky Queue Controls Footer when Waiting for Execution */}
            {selectedTask.status === "queued_for_execution" && (
              <div className="sticky bottom-0 border-t border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-mono text-cyan-200">
                  Queued in Waiting for Execution - will auto-start when a slot and repo lock free
                  up.
                </div>
                <div className="flex items-center gap-2">
                  {confirmingDelete ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirmingDelete(false)}
                        className="rounded-full border border-white/12 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid="confirm-delete-task-btn"
                        disabled={actionBusy}
                        onClick={() => void handleDeleteTask(selectedTask.id)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Confirm Delete
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="delete-task-btn"
                      disabled={actionBusy}
                      onClick={() => setConfirmingDelete(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/35 bg-rose-400/10 px-3.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-400/20 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Card
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="cancel-task-btn"
                    disabled={actionBusy}
                    onClick={() => void handleCancelExecution(selectedTask.id)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-400/10 px-4 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/20 disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4" />
                    Remove from Queue
                  </button>
                </div>
              </div>
            )}

            {/* Sticky Delete Footer for Terminal States */}
            {(selectedTask.status === "done" || selectedTask.status === "rejected") && (
              <div className="sticky bottom-0 border-t border-white/[0.08] bg-[#0D0E13]/95 backdrop-blur-lg px-6 py-3 flex items-center justify-end gap-2">
                {confirmingDelete ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(false)}
                      className="rounded-full border border-white/12 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-delete-task-btn"
                      disabled={actionBusy}
                      onClick={() => void handleDeleteTask(selectedTask.id)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {busyAction === "delete" ? "Deleting..." : "Confirm Delete"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="delete-task-btn"
                    disabled={actionBusy}
                    onClick={() => setConfirmingDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/35 bg-rose-400/10 px-4 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-400/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Card
                  </button>
                )}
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

                {selectedTask.status === "waiting_for_approval" &&
                  selectedTask.workerResult?.success === false && (
                    <div className="text-[11px] font-mono text-amber-200">
                      Worker failed: retry execution before publishing.
                    </div>
                  )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {confirmingDelete ? (
                      <>
                        <button
                          type="button"
                          data-testid="confirm-delete-task-btn"
                          disabled={actionBusy}
                          onClick={() => void handleDeleteTask(selectedTask.id)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-rose-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {busyAction === "delete" ? "Deleting..." : "Confirm Delete"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDelete(false)}
                          className="rounded-full border border-white/12 px-3 py-2 text-xs text-zinc-300 hover:bg-white/[0.06]"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-testid="delete-task-btn"
                        disabled={actionBusy}
                        onClick={() => setConfirmingDelete(true)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#14161D] px-3.5 py-2 text-xs font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200 transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Card
                      </button>
                    )}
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

                    {selectedTask.status === "waiting_for_approval" &&
                      (() => {
                        const workerFailed = selectedTask.workerResult?.success === false;
                        const canRetry =
                          workerFailed ||
                          selectedTask.blockingReasons.length > 0 ||
                          selectedTask.auditorResult?.passed === false;
                        return (
                          <>
                            {canRetry && (
                              <button
                                type="button"
                                data-testid="retry-task-btn"
                                disabled={actionBusy}
                                onClick={() => void handleRetryExecution(selectedTask.id)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#9B8CFF]/45 bg-[#9B8CFF]/15 px-4 py-2 text-xs font-semibold text-[#E5E0FF] hover:bg-[#9B8CFF]/25 transition-colors disabled:opacity-50"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                {busyAction === "retry" ? "Retrying..." : "Retry Execution"}
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid="approve-publish-btn"
                              disabled={actionBusy || workerFailed}
                              title={
                                workerFailed
                                  ? "Worker execution failed. Retry execution before publishing."
                                  : undefined
                              }
                              onClick={() => void handleApproveFinal(selectedTask.id)}
                              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-5 py-2 text-xs font-semibold text-[#06140E] hover:bg-emerald-300 shadow-[0_2px_14px_rgba(52,211,153,0.28)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <Check className="h-4 w-4" />
                              {busyAction === "approve-final"
                                ? "Publishing..."
                                : "Approve & Publish"}
                            </button>
                          </>
                        );
                      })()}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </dialog>
    </div>
  );
}
