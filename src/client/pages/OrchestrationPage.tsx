import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { type FormEvent, Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { DiagnosticsResponse } from "../../shared/api.js";
import { describeCronExpression } from "../../shared/cron-schedule.js";
import type {
  AgentBot,
  BotRole,
  CheckerRun,
  CliProvider,
  RoutineCategoryFilter,
  ScheduledRoutine,
} from "../../shared/types.js";
import {
  BotAvatar,
  CategoryBadge,
  formatIdleDuration,
  formatTimestamp,
  RiskTierBadge,
  ROLE_LABELS,
} from "../components/Layout.js";
import { RoutineScheduleEditor } from "../components/RoutineScheduleEditor.js";
import { apiClient } from "../lib/api-client.js";

interface OrchestrationPageProps {
  refreshSignal: number;
  onMutated: () => void;
}

interface BotDraftState {
  cliProvider: CliProvider;
  model: string;
  customCommand: string;
  customPrompt: string;
}

const DEFAULT_ROLE_PROMPT_HINTS: Record<BotRole, string> = {
  checker:
    "Coordinate across all repos by category and custom instructions. Assign triage, implementer, reviewer, e2e_tester, or conflict_resolver.",
  triage:
    "Analyze issues, reproduce root causes in local code, classify severity, and recommend next actions.",
  implementer:
    "Follow repo conventions, write production-grade fixes with tests, run workspace checks, and prepare PR drafts.",
  reviewer:
    "Review PRs for correctness, security, edge cases, tests, CI status, and merge conflicts.",
  auditor:
    "Independently verify worker claims, check results, git cleanliness, and policy compliance. Fail closed.",
  e2e_tester:
    "Execute real end-to-end verification against local workspace and report concrete failures.",
  conflict_resolver:
    "Analyze merge conflicts, preserve intent from both branches, re-run checks, and summarize resolution.",
};

export function OrchestrationPage({ refreshSignal, onMutated }: OrchestrationPageProps) {
  const [bots, setBots] = useState<AgentBot[]>([]);
  const [botDrafts, setBotDrafts] = useState<Record<string, BotDraftState>>({});
  const [dirtyBotIds, setDirtyBotIds] = useState<Set<string>>(() => new Set());
  const [expandedPromptBotIds, setExpandedPromptBotIds] = useState<Set<string>>(() => new Set());
  const [savingAllBots, setSavingAllBots] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setClockTick] = useState(0);
  const [routines, setRoutines] = useState<ScheduledRoutine[]>([]);
  const [runs, setRuns] = useState<CheckerRun[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResponse | null>(null);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyBotIds, setBusyBotIds] = useState<Set<string>>(() => new Set());
  const [busyRoutineIds, setBusyRoutineIds] = useState<Set<string>>(() => new Set());
  const [cancellingRunIds, setCancellingRunIds] = useState<Set<string>>(() => new Set());
  const [runningChecker, setRunningChecker] = useState(false);
  const [checkingDiagnostics, setCheckingDiagnostics] = useState(false);

  const dirtyBotIdsRef = useRef<Set<string>>(dirtyBotIds);
  const loadControllerRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  useEffect(() => {
    dirtyBotIdsRef.current = dirtyBotIds;
  }, [dirtyBotIds]);

  const [routineName, setRoutineName] = useState("");
  const [cronExpression, setCronExpression] = useState("every:15m");
  const [categoryFilter, setCategoryFilter] = useState<RoutineCategoryFilter>("all");
  const [routineEnabled, setRoutineEnabled] = useState(true);
  const [creatingRoutine, setCreatingRoutine] = useState(false);

  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [editRoutineName, setEditRoutineName] = useState("");
  const [editRoutineCron, setEditRoutineCron] = useState("");
  const [editRoutineCategory, setEditRoutineCategory] = useState<RoutineCategoryFilter>("all");

  const loadAll = useCallback(async () => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setRefreshing(true);

    try {
      setError(null);
      const [botsData, routinesData, runsData] = await Promise.all([
        apiClient.listBots(controller.signal),
        apiClient.listRoutines(controller.signal),
        apiClient.listCheckerRuns(controller.signal),
      ]);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      const dirty = dirtyBotIdsRef.current;
      setBots(botsData);
      setBotDrafts((prev) => {
        const next: Record<string, BotDraftState> = {};
        for (const bot of botsData) {
          const existingDraft = prev[bot.id];
          next[bot.id] =
            dirty.has(bot.id) && existingDraft
              ? existingDraft
              : {
                  cliProvider: bot.cliProvider,
                  model: bot.model,
                  customCommand: bot.customCommand ?? "",
                  customPrompt: bot.customPrompt ?? "",
                };
        }
        return next;
      });
      setRoutines(routinesData);
      setRuns(runsData);
      if (runsData.length > 0 && runsData[0]) {
        const firstId = runsData[0].id;
        setExpandedRunId((current) => current ?? firstId);
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load orchestration state.");
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .getDiagnostics(controller.signal)
      .then((diag) => {
        if (!controller.signal.aborted) setDiagnostics(diag);
      })
      .catch(() => {
        // Diagnostics are optional telemetry; user can retry via Re-check.
      });
    return () => {
      controller.abort();
      loadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setClockTick((tick) => tick + 1);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (refreshSignal >= 0) {
      void loadAll();
    }
  }, [loadAll, refreshSignal]);

  const handleSaveBot = async (bot: AgentBot) => {
    const draft = botDrafts[bot.id] ?? {
      cliProvider: bot.cliProvider,
      model: bot.model,
      customCommand: bot.customCommand ?? "",
      customPrompt: bot.customPrompt ?? "",
    };
    if (draft.cliProvider === "custom" && !draft.customCommand.trim()) {
      setError(`Bot ${bot.name} uses 'custom' provider and requires a custom command executable.`);
      return;
    }
    setBusyBotIds((prev) => new Set(prev).add(bot.id));
    setError(null);
    setNotice(null);
    try {
      const updated = await apiClient.updateBot(bot.id, {
        cliProvider: draft.cliProvider,
        model: draft.model.trim(),
        customCommand: draft.customCommand.trim() ? draft.customCommand.trim() : null,
        customPrompt: draft.customPrompt,
      });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      setDirtyBotIds((prev) => {
        if (!prev.has(updated.id)) return prev;
        const next = new Set(prev);
        next.delete(updated.id);
        return next;
      });
      setBotDrafts((prev) => ({
        ...prev,
        [updated.id]: {
          cliProvider: updated.cliProvider,
          model: updated.model,
          customCommand: updated.customCommand ?? "",
          customPrompt: updated.customPrompt ?? "",
        },
      }));
      setNotice(`Saved ${updated.name} configuration.`);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update bot configuration.");
    } finally {
      setBusyBotIds((prev) => {
        const next = new Set(prev);
        next.delete(bot.id);
        return next;
      });
    }
  };

  const handleSaveAllBots = async () => {
    const targets = bots.filter((b) => dirtyBotIds.has(b.id));
    if (targets.length === 0) return;

    const payloadBots = [];
    for (const bot of targets) {
      const draft = botDrafts[bot.id];
      if (!draft) continue;
      if (draft.cliProvider === "custom" && !draft.customCommand.trim()) {
        setError(
          `Bot ${bot.name} uses 'custom' provider and requires a custom command executable.`,
        );
        return;
      }
      payloadBots.push({
        id: bot.id,
        cliProvider: draft.cliProvider,
        model: draft.model.trim(),
        customCommand: draft.customCommand.trim() ? draft.customCommand.trim() : null,
        customPrompt: draft.customPrompt,
      });
    }

    setSavingAllBots(true);
    setError(null);
    setNotice(null);
    try {
      const updatedList = await apiClient.batchUpdateBots({ bots: payloadBots });
      const byId = new Map(updatedList.map((b) => [b.id, b]));
      setBots((prev) => prev.map((b) => byId.get(b.id) ?? b));
      setBotDrafts((prev) => {
        const next = { ...prev };
        for (const updated of updatedList) {
          next[updated.id] = {
            cliProvider: updated.cliProvider,
            model: updated.model,
            customCommand: updated.customCommand ?? "",
            customPrompt: updated.customPrompt ?? "",
          };
        }
        return next;
      });
      setDirtyBotIds(new Set());
      setNotice(`Saved configuration for ${updatedList.length} agent bot(s).`);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save all bot configurations.");
    } finally {
      setSavingAllBots(false);
    }
  };

  const handleDiscardAllBotChanges = () => {
    setBotDrafts(() => {
      const next: Record<string, BotDraftState> = {};
      for (const bot of bots) {
        next[bot.id] = {
          cliProvider: bot.cliProvider,
          model: bot.model,
          customCommand: bot.customCommand ?? "",
          customPrompt: bot.customPrompt ?? "",
        };
      }
      return next;
    });
    setDirtyBotIds(new Set());
    setError(null);
  };

  const togglePromptEditor = (botId: string) => {
    setExpandedPromptBotIds((prev) => {
      const next = new Set(prev);
      if (next.has(botId)) {
        next.delete(botId);
      } else {
        next.add(botId);
      }
      return next;
    });
  };

  const handleCreateRoutine = async (event: FormEvent) => {
    event.preventDefault();
    if (!routineName.trim() || !cronExpression.trim()) {
      setError("Routine name and schedule expression are required.");
      return;
    }
    setCreatingRoutine(true);
    setError(null);
    try {
      await apiClient.createRoutine({
        name: routineName.trim(),
        cronExpression: cronExpression.trim(),
        categoryFilter,
        enabled: routineEnabled,
      });
      setRoutineName("");
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create scheduled routine.");
    } finally {
      setCreatingRoutine(false);
    }
  };

  const handleToggleRoutine = async (routine: ScheduledRoutine) => {
    setBusyRoutineIds((prev) => new Set(prev).add(routine.id));
    setError(null);
    try {
      await apiClient.updateRoutine(routine.id, { enabled: !routine.enabled });
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update routine.");
    } finally {
      setBusyRoutineIds((prev) => {
        const next = new Set(prev);
        next.delete(routine.id);
        return next;
      });
    }
  };

  const handleStartEditRoutine = (routine: ScheduledRoutine) => {
    setEditingRoutineId(routine.id);
    setEditRoutineName(routine.name);
    setEditRoutineCron(routine.cronExpression);
    setEditRoutineCategory(routine.categoryFilter);
    setError(null);
  };

  const handleCancelEditRoutine = () => {
    setEditingRoutineId(null);
    setEditRoutineName("");
    setEditRoutineCron("");
    setEditRoutineCategory("all");
  };

  const handleSaveEditRoutine = async (routineId: string) => {
    if (!editRoutineName.trim() || !editRoutineCron.trim()) {
      setError("Routine name and schedule expression are required.");
      return;
    }
    setBusyRoutineIds((prev) => new Set(prev).add(routineId));
    setError(null);
    try {
      await apiClient.updateRoutine(routineId, {
        name: editRoutineName.trim(),
        cronExpression: editRoutineCron.trim(),
        categoryFilter: editRoutineCategory,
      });
      setEditingRoutineId(null);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update scheduled routine.");
    } finally {
      setBusyRoutineIds((prev) => {
        const next = new Set(prev);
        next.delete(routineId);
        return next;
      });
    }
  };

  const handleDeleteRoutine = async (routineId: string) => {
    setBusyRoutineIds((prev) => new Set(prev).add(routineId));
    setError(null);
    try {
      await apiClient.deleteRoutine(routineId);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete routine.");
    } finally {
      setBusyRoutineIds((prev) => {
        const next = new Set(prev);
        next.delete(routineId);
        return next;
      });
    }
  };

  const handleRunChecker = async (routineId?: string) => {
    setRunningChecker(true);
    setError(null);
    try {
      const run = await apiClient.triggerCheckerRun(routineId ? { routineId } : {}, {
        async: true,
      });
      setExpandedRunId(run.id);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run Checker.");
    } finally {
      setRunningChecker(false);
    }
  };

  const handleCancelCheckerRun = async (runId: string) => {
    setCancellingRunIds((prev) => new Set(prev).add(runId));
    setError(null);
    try {
      await apiClient.cancelCheckerRun(runId);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel Checker run.");
    } finally {
      setCancellingRunIds((prev) => {
        const next = new Set(prev);
        next.delete(runId);
        return next;
      });
    }
  };

  const handleRefreshDiagnostics = async () => {
    setCheckingDiagnostics(true);
    try {
      const diag = await apiClient.getDiagnostics(undefined, { refresh: true });
      setDiagnostics(diag);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run preflight diagnostics.");
    } finally {
      setCheckingDiagnostics(false);
    }
  };

  return (
    <div data-testid="orchestration-page" className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Orchestration Roster & Checker Queue
          </h1>
          <p className="mt-0.5 text-sm text-zinc-400">
            Configure named agent bot providers, manage cron/interval routines, and run the Main
            Checker
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#14161C] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-[#1C1F28] transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            data-testid="run-checker-now-btn"
            disabled={runningChecker}
            onClick={() => void handleRunChecker()}
            className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-zinc-200 shadow-[0_2px_14px_rgba(255,255,255,0.16)] transition-colors disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {runningChecker ? "Running Checker..." : "Run Checker Now"}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="orchestration-error-banner"
          className="rounded-2xl border border-rose-400/35 bg-rose-950/40 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          data-testid="orchestration-notice-banner"
          className="rounded-2xl border border-emerald-400/30 bg-emerald-950/35 px-4 py-3 text-sm text-emerald-100 flex items-center justify-between gap-2.5"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setNotice(null)}
            className="text-emerald-300/80 hover:text-emerald-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Environment Preflight Diagnostics */}
      <section data-testid="preflight-diagnostics" className="rounded-3xl bento-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-300" />
            <h2 className="text-sm font-semibold text-white">Environment Preflight</h2>
          </div>
          <button
            type="button"
            data-testid="recheck-diagnostics-btn"
            disabled={checkingDiagnostics}
            onClick={() => void handleRefreshDiagnostics()}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#14161C] px-3 py-1 text-[11px] font-medium text-zinc-200 hover:bg-[#1C1F28] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${checkingDiagnostics ? "animate-spin" : ""}`} />
            Re-check
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {diagnostics ? (
            [diagnostics.git, diagnostics.gh, diagnostics.ghAuth, ...diagnostics.providers].map(
              (tool) => (
                <span
                  key={`${tool.name}:${tool.bin}`}
                  title={tool.detail}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-mono ${
                    tool.available
                      ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                      : "border-rose-400/35 bg-rose-400/10 text-rose-200"
                  }`}
                >
                  {tool.available ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                  ) : (
                    <XCircle className="h-3 w-3 shrink-0" />
                  )}
                  <span>{tool.name}</span>
                </span>
              ),
            )
          ) : (
            <span className="text-xs font-mono text-zinc-500">Checking local CLI tools...</span>
          )}
        </div>
      </section>

      {/* Unified Agent Bot Roster */}
      <section data-testid="bot-roster-section" className="rounded-3xl bento-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-[#9B8CFF]/12 border border-[#9B8CFF]/25 flex items-center justify-center text-[#CFC7FF]">
              <Bot className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-white">
                Named Agent Bot Roster ({bots.length})
              </h2>
              <p className="text-xs text-zinc-400">
                Supports claude, codex, agy, opencode, custom executables, and per-agent prompts
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {dirtyBotIds.size > 0 && (
              <button
                type="button"
                data-testid="discard-bot-changes-btn"
                disabled={savingAllBots}
                onClick={handleDiscardAllBotChanges}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-[#0B0C10] px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/[0.06] disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
                Discard
              </button>
            )}
            <button
              type="button"
              data-testid="save-all-bots-btn"
              disabled={dirtyBotIds.size === 0 || savingAllBots}
              onClick={() => void handleSaveAllBots()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#9B8CFF] px-4 py-1.5 text-xs font-semibold text-[#090A0D] hover:bg-[#B2A6FF] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Save className="h-3.5 w-3.5" />
              {savingAllBots
                ? "Saving All..."
                : dirtyBotIds.size > 0
                  ? `Save All Changes (${dirtyBotIds.size})`
                  : "All Changes Saved"}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto obsidian-scroll">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                <th className="py-2.5 pr-3">Bot</th>
                <th className="py-2.5 px-3">Status & Activity</th>
                <th className="py-2.5 px-3">CLI Provider</th>
                <th className="py-2.5 px-3">Model</th>
                <th className="py-2.5 px-3">Custom Command</th>
                <th className="py-2.5 px-3">Prompt</th>
                <th className="py-2.5 pl-3 text-right">Save</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {bots.map((bot) => {
                const draft = botDrafts[bot.id] ?? {
                  cliProvider: bot.cliProvider,
                  model: bot.model,
                  customCommand: bot.customCommand ?? "",
                  customPrompt: bot.customPrompt ?? "",
                };
                const isBusy = busyBotIds.has(bot.id) || savingAllBots;
                const isDirty = dirtyBotIds.has(bot.id);
                const isPromptExpanded = expandedPromptBotIds.has(bot.id);
                const hasCustomPrompt = draft.customPrompt.trim().length > 0;

                return (
                  <Fragment key={bot.id}>
                    <tr
                      data-testid={`roster-bot-${bot.name}`}
                      className="align-middle hover:bg-white/[0.015] transition-colors"
                    >
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <BotAvatar name={bot.name} status={bot.status} size="sm" />
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-zinc-100">{bot.name}</span>
                              {isDirty && (
                                <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-1.5 py-0.5 text-[9px] font-mono text-amber-200">
                                  Unsaved
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500">
                              {ROLE_LABELS[bot.role]}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 min-w-[200px]">
                        <div className="flex items-center gap-2 mb-1">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase ${
                              bot.status === "running"
                                ? "border-emerald-400/35 bg-emerald-400/12 text-emerald-200"
                                : bot.status === "error"
                                  ? "border-rose-400/40 bg-rose-400/12 text-rose-200"
                                  : "border-white/10 bg-white/[0.04] text-zinc-300"
                            }`}
                          >
                            {bot.status}
                          </span>
                          {bot.status === "idle" && (
                            <span className="text-[11px] font-mono text-zinc-500">
                              Idle {formatIdleDuration(bot.idleSince)}
                            </span>
                          )}
                        </div>
                        <div className="text-zinc-300">{bot.currentActivity}</div>
                      </td>
                      <td className="py-3 px-3">
                        <select
                          aria-label={`CLI Provider for ${bot.name}`}
                          data-testid={`bot-provider-select-${bot.name}`}
                          value={draft.cliProvider}
                          onChange={(e) => {
                            const value = e.target.value as CliProvider;
                            setDirtyBotIds((prev) =>
                              prev.has(bot.id) ? prev : new Set(prev).add(bot.id),
                            );
                            setBotDrafts((prev) => ({
                              ...prev,
                              [bot.id]: {
                                ...draft,
                                cliProvider: value,
                              },
                            }));
                          }}
                          className="vesper-select rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                        >
                          <option value="claude">claude</option>
                          <option value="codex">codex</option>
                          <option value="agy">agy</option>
                          <option value="opencode">opencode</option>
                          <option value="custom">custom</option>
                        </select>
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="text"
                          aria-label={`Model for ${bot.name}`}
                          data-testid={`bot-model-input-${bot.name}`}
                          value={draft.model}
                          placeholder="default model"
                          onChange={(e) => {
                            const value = e.target.value;
                            setDirtyBotIds((prev) =>
                              prev.has(bot.id) ? prev : new Set(prev).add(bot.id),
                            );
                            setBotDrafts((prev) => ({
                              ...prev,
                              [bot.id]: {
                                ...draft,
                                model: value,
                              },
                            }));
                          }}
                          className="w-32 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <input
                          type="text"
                          aria-label={`Custom command for ${bot.name}`}
                          data-testid={`bot-custom-cmd-${bot.name}`}
                          value={draft.customCommand}
                          placeholder={
                            draft.cliProvider === "custom"
                              ? "/path/to/bin (required)"
                              : "/path/to/bin"
                          }
                          onChange={(e) => {
                            const value = e.target.value;
                            setDirtyBotIds((prev) =>
                              prev.has(bot.id) ? prev : new Set(prev).add(bot.id),
                            );
                            setBotDrafts((prev) => ({
                              ...prev,
                              [bot.id]: {
                                ...draft,
                                customCommand: value,
                              },
                            }));
                          }}
                          className="w-44 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
                        />
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          data-testid={`toggle-bot-prompt-${bot.name}`}
                          aria-expanded={isPromptExpanded}
                          onClick={() => togglePromptEditor(bot.id)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                            hasCustomPrompt
                              ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20"
                              : "border-white/12 bg-[#0B0C10] text-zinc-300 hover:bg-white/[0.06]"
                          }`}
                        >
                          <FileText className="h-3 w-3" />
                          {hasCustomPrompt ? "Custom" : "Prompt"}
                        </button>
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <button
                          type="button"
                          data-testid={`save-bot-btn-${bot.name}`}
                          disabled={isBusy}
                          onClick={() => void handleSaveBot(bot)}
                          className="inline-flex items-center gap-1 rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/12 px-3 py-1.5 text-xs font-medium text-[#DDD7FF] hover:bg-[#9B8CFF]/25 transition-colors disabled:opacity-50"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Save
                        </button>
                      </td>
                    </tr>
                    {isPromptExpanded && (
                      <tr data-testid={`bot-prompt-editor-${bot.name}`} className="bg-[#0B0C10]/70">
                        <td colSpan={7} className="px-4 py-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label
                              htmlFor={`bot-prompt-input-${bot.id}`}
                              className="text-[11px] font-mono text-zinc-300"
                            >
                              Custom Prompt for <strong className="text-white">{bot.name}</strong> (
                              {ROLE_LABELS[bot.role]})
                            </label>
                            <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-500">
                              <span className="tabular-nums">{draft.customPrompt.length}/8000</span>
                              <button
                                type="button"
                                data-testid={`reset-bot-prompt-${bot.name}`}
                                onClick={() => {
                                  setDirtyBotIds((prev) =>
                                    prev.has(bot.id) ? prev : new Set(prev).add(bot.id),
                                  );
                                  setBotDrafts((prev) => ({
                                    ...prev,
                                    [bot.id]: {
                                      ...draft,
                                      customPrompt: "",
                                    },
                                  }));
                                }}
                                className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Reset to Default
                              </button>
                            </div>
                          </div>
                          <textarea
                            id={`bot-prompt-input-${bot.id}`}
                            data-testid={`bot-prompt-input-${bot.name}`}
                            rows={3}
                            value={draft.customPrompt}
                            placeholder={DEFAULT_ROLE_PROMPT_HINTS[bot.role]}
                            onChange={(e) => {
                              const value = e.target.value;
                              setDirtyBotIds((prev) =>
                                prev.has(bot.id) ? prev : new Set(prev).add(bot.id),
                              );
                              setBotDrafts((prev) => ({
                                ...prev,
                                [bot.id]: {
                                  ...draft,
                                  customPrompt: value,
                                },
                              }));
                            }}
                            className="w-full rounded-xl border border-white/10 bg-[#13151B] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-[#9B8CFF] focus:outline-none"
                          />
                          <div className="text-[11px] text-zinc-500">
                            Leave blank to use the default role prompt. Category policy instructions
                            configured on the Fleet page are appended automatically on every run.
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Scheduled Routines Manager */}
      <section
        data-testid="scheduled-routines-section"
        className="rounded-3xl bento-card p-5 space-y-4"
      >
        <div className="flex items-center gap-2.5">
          <span className="h-8 w-8 rounded-xl bg-emerald-400/12 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
            <CalendarClock className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-white">Scheduled Checker Routines</h2>
            <p className="text-xs text-zinc-400">
              Automate periodic fleet sweeps with 5-field cron or interval syntax
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleCreateRoutine(e)}
          data-testid="create-routine-form"
          className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#0B0C10] p-3.5"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label
                htmlFor="routine-name-input"
                className="block text-[11px] font-mono text-zinc-400 mb-1"
              >
                Routine Name
              </label>
              <input
                id="routine-name-input"
                data-testid="routine-name-input"
                type="text"
                required
                value={routineName}
                onChange={(e) => setRoutineName(e.target.value)}
                placeholder="Morning Fleet Sweep"
                className="w-full h-10 rounded-xl border border-white/10 bg-[#13151B] px-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
              />
            </div>

            <div className="md:col-span-4">
              <label
                htmlFor="routine-category-select"
                className="block text-[11px] font-mono text-zinc-400 mb-1"
              >
                Category Filter
              </label>
              <select
                id="routine-category-select"
                data-testid="routine-category-select"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as RoutineCategoryFilter)}
                className="vesper-select w-full h-10 rounded-xl border border-white/10 bg-[#13151B] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
              >
                <option value="all">All Categories</option>
                <option value="maintainer">Maintainer Only</option>
                <option value="collaborator">Collaborator Only</option>
                <option value="contributor">Open Source Contributor Only</option>
              </select>
            </div>

            <div className="md:col-span-3 flex items-center gap-2 h-10">
              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="routine-enabled-checkbox"
                  checked={routineEnabled}
                  onChange={(e) => setRoutineEnabled(e.target.checked)}
                />
                Enabled
              </label>
              <button
                type="submit"
                data-testid="create-routine-submit"
                disabled={creatingRoutine}
                className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-[#9B8CFF] px-4 h-10 text-xs font-semibold text-[#090A0D] hover:bg-[#B2A6FF] transition-colors disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Routine
              </button>
            </div>
          </div>

          <RoutineScheduleEditor
            value={cronExpression}
            onChange={setCronExpression}
            inputId="routine-cron-input"
            inputTestId="routine-cron-input"
          />
        </form>

        {routines.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.08] hatch-track p-6 text-center text-xs font-mono text-zinc-500">
            No scheduled routines configured yet. Create a cron or interval routine above.
          </div>
        ) : (
          <div className="space-y-2">
            {routines.map((routine) => {
              const isBusy = busyRoutineIds.has(routine.id);
              const isEditing = editingRoutineId === routine.id;
              return (
                <div
                  key={routine.id}
                  data-testid={`routine-row-${routine.name}`}
                  className="rounded-2xl border border-white/[0.06] bg-[#0B0C10]/90 px-4 py-3 space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">{routine.name}</span>
                        <span className="text-zinc-200 font-medium">
                          {describeCronExpression(routine.cronExpression)}
                        </span>
                        <span className="rounded-full border border-white/10 bg-[#14161C] px-2.5 py-0.5 font-mono text-[#CFC7FF]">
                          {routine.cronExpression}
                        </span>
                        <span className="rounded-full border border-white/10 bg-[#14161C] px-2.5 py-0.5 font-mono text-zinc-300">
                          filter: {routine.categoryFilter}
                        </span>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 font-mono ${
                            routine.enabled
                              ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                              : "border-white/10 bg-white/[0.04] text-zinc-400"
                          }`}
                        >
                          {routine.enabled ? "Active" : "Paused"}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-zinc-500">
                        Last run: {formatTimestamp(routine.lastRunAt)} | Next run:{" "}
                        {formatTimestamp(routine.nextRunAt)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid={`run-routine-now-${routine.name}`}
                        disabled={runningChecker}
                        onClick={() => void handleRunChecker(routine.id)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/12 px-3 py-1 text-xs font-medium text-[#DDD7FF] hover:bg-[#9B8CFF]/20 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        Run Now
                      </button>
                      <button
                        type="button"
                        data-testid={`edit-routine-${routine.name}`}
                        disabled={isBusy}
                        onClick={() =>
                          isEditing ? handleCancelEditRoutine() : handleStartEditRoutine(routine)
                        }
                        className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#14161C] px-3 py-1 text-xs text-zinc-200 hover:bg-white/[0.06] disabled:opacity-50"
                      >
                        <Pencil className="h-3 w-3" />
                        {isEditing ? "Close" : "Edit"}
                      </button>
                      <button
                        type="button"
                        data-testid={`toggle-routine-${routine.name}`}
                        disabled={isBusy}
                        onClick={() => void handleToggleRoutine(routine)}
                        className="rounded-full border border-white/12 bg-[#14161C] px-3 py-1 text-xs text-zinc-200 hover:bg-white/[0.06] disabled:opacity-50"
                      >
                        {routine.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        data-testid={`delete-routine-${routine.name}`}
                        disabled={isBusy}
                        onClick={() => void handleDeleteRoutine(routine.id)}
                        aria-label={`Delete routine ${routine.name}`}
                        className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-400/10 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-400/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <div className="pt-3 border-t border-white/[0.07] space-y-3">
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                        <div className="md:col-span-5">
                          <label
                            htmlFor={`edit-routine-name-${routine.id}`}
                            className="block text-[11px] font-mono text-zinc-400 mb-1"
                          >
                            Routine Name
                          </label>
                          <input
                            id={`edit-routine-name-${routine.id}`}
                            type="text"
                            value={editRoutineName}
                            onChange={(e) => setEditRoutineName(e.target.value)}
                            className="w-full h-9 rounded-xl border border-white/10 bg-[#13151B] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                          />
                        </div>
                        <div className="md:col-span-4">
                          <label
                            htmlFor={`edit-routine-category-${routine.id}`}
                            className="block text-[11px] font-mono text-zinc-400 mb-1"
                          >
                            Category Filter
                          </label>
                          <select
                            id={`edit-routine-category-${routine.id}`}
                            value={editRoutineCategory}
                            onChange={(e) =>
                              setEditRoutineCategory(e.target.value as RoutineCategoryFilter)
                            }
                            className="vesper-select w-full h-9 rounded-xl border border-white/10 bg-[#13151B] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                          >
                            <option value="all">All Categories</option>
                            <option value="maintainer">Maintainer Only</option>
                            <option value="collaborator">Collaborator Only</option>
                            <option value="contributor">Open Source Contributor Only</option>
                          </select>
                        </div>
                        <div className="md:col-span-3 flex items-center justify-end gap-2 h-9">
                          <button
                            type="button"
                            onClick={handleCancelEditRoutine}
                            className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#14161C] px-3 h-9 text-xs text-zinc-300 hover:bg-white/[0.06]"
                          >
                            <X className="h-3.5 w-3.5" />
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSaveEditRoutine(routine.id)}
                            className="inline-flex items-center gap-1 rounded-full bg-[#9B8CFF] px-3.5 h-9 text-xs font-semibold text-[#090A0D] hover:bg-[#B2A6FF] disabled:opacity-50"
                          >
                            <Save className="h-3.5 w-3.5" />
                            Save
                          </button>
                        </div>
                      </div>

                      <RoutineScheduleEditor
                        compact
                        value={editRoutineCron}
                        onChange={setEditRoutineCron}
                        inputId={`edit-routine-cron-${routine.id}`}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Checker Run History & Dispatch Queue Inspector */}
      <section data-testid="checker-runs-section" className="rounded-3xl bento-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-white">
            Checker Runs, Dispatch Queue & Sub-Agent Reports ({runs.length})
          </h2>
        </div>

        {runs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.08] hatch-track p-8 text-center text-xs font-mono text-zinc-500">
            No Checker runs executed yet. Click "Run Checker Now" to dispatch sub-agents across
            enabled Fleet repos.
          </div>
        ) : (
          <div className="space-y-3">
            {runs.map((run) => {
              const isExpanded = expandedRunId === run.id;
              return (
                <article
                  key={run.id}
                  data-testid={`checker-run-${run.id}`}
                  className="rounded-2xl border border-white/[0.07] bg-[#0B0C10]/90 overflow-hidden"
                >
                  <div className="w-full px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-white/[0.03] transition-colors">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                      className="flex flex-1 items-center gap-2.5 min-w-0 text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9B8CFF] rounded-lg"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-400 shrink-0" />
                      )}
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[10px] font-mono uppercase ${
                          run.status === "completed"
                            ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                            : run.status === "failed"
                              ? "border-rose-400/35 bg-rose-400/10 text-rose-200"
                              : "border-[#9B8CFF]/40 bg-[#9B8CFF]/15 text-[#DAD3FF]"
                        }`}
                      >
                        {run.status}
                      </span>
                      <span className="rounded-full border border-white/10 bg-[#14161C] px-2.5 py-0.5 text-[10px] font-mono text-zinc-300">
                        {run.triggerType}
                      </span>
                      <span className="text-xs text-zinc-200 truncate">
                        {run.summary || run.id}
                      </span>
                    </button>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                      {run.status === "running" && (
                        <button
                          type="button"
                          disabled={cancellingRunIds.has(run.id)}
                          onClick={() => void handleCancelCheckerRun(run.id)}
                          className="rounded-full border border-rose-400/40 bg-rose-400/10 px-2.5 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-400/20 disabled:opacity-50"
                        >
                          {cancellingRunIds.has(run.id) ? "Cancelling..." : "Cancel"}
                        </button>
                      )}
                      <span>
                        {run.queueSnapshot.length} queued | {run.reports.length} reports |{" "}
                        {formatTimestamp(run.startedAt)}
                      </span>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-white/[0.06] p-4 space-y-4">
                      <div>
                        <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 mb-2">
                          Sub-Agent Dispatch Queue ({run.queueSnapshot.length})
                        </h3>
                        {run.queueSnapshot.length === 0 ? (
                          <p className="text-xs text-zinc-500">
                            No repositories queued in this run.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {run.queueSnapshot.map((item) => (
                              <div
                                key={item.id}
                                className="rounded-xl border border-white/[0.06] bg-[#13151B] p-3 text-xs space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono font-semibold text-white">
                                    {item.repoSlug}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <CategoryBadge category={item.category} />
                                    <span className="font-mono text-[11px] text-[#CFC7FF]">
                                      {item.status}
                                    </span>
                                  </div>
                                </div>
                                <div className="text-zinc-400 font-mono text-[11px]">
                                  Bot: {item.assignedBotName} ({ROLE_LABELS[item.subAgentRole]}) |
                                  Issues: {item.inspectedIssues} | PRs: {item.inspectedPrs}
                                </div>
                                {item.summary && (
                                  <div className="text-zinc-300">{item.summary}</div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <h3 className="text-[11px] font-mono uppercase tracking-wider text-zinc-400 mb-2">
                          Sub-Agent Findings & Orchestrator Proposals ({run.reports.length})
                        </h3>
                        {run.reports.length === 0 ? (
                          <p className="text-xs text-zinc-500">
                            No actionable proposals generated in this run.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {run.reports.map((report) => (
                              <div
                                key={report.id}
                                className="rounded-xl border border-white/[0.06] bg-[#13151B] p-3 text-xs space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-semibold text-white">{report.title}</span>
                                    <span className="font-mono text-[11px] text-zinc-400">
                                      {report.repoSlug} ({report.sourceRef})
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <CategoryBadge category={report.category} />
                                    <RiskTierBadge riskTier={report.riskTier} />
                                  </div>
                                </div>
                                <p className="text-zinc-300">{report.proposedAction}</p>
                                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
                                  <span>Bot: {report.botName}</span>
                                  <span>Action: {report.actionType}</span>
                                  <span>
                                    Guidelines: {report.guidelinesChecked ? "checked" : "unchecked"}
                                  </span>
                                  <span>
                                    Attribution:{" "}
                                    {report.attributionVerified ? "verified" : "unverified"}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
