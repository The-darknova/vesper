import {
  AlertTriangle,
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type {
  AgentBot,
  CheckerRun,
  CliProvider,
  RoutineCategoryFilter,
  ScheduledRoutine,
} from "../../shared/types.js";
import {
  CategoryBadge,
  formatIdleDuration,
  formatTimestamp,
  RiskTierBadge,
  ROLE_LABELS,
} from "../components/Layout.js";
import { apiClient } from "../lib/api-client.js";

interface OrchestrationPageProps {
  refreshSignal: number;
  onMutated: () => void;
}

interface BotDraftState {
  cliProvider: CliProvider;
  model: string;
  customCommand: string;
}

export function OrchestrationPage({ refreshSignal, onMutated }: OrchestrationPageProps) {
  const [bots, setBots] = useState<AgentBot[]>([]);
  const [botDrafts, setBotDrafts] = useState<Record<string, BotDraftState>>({});
  const [routines, setRoutines] = useState<ScheduledRoutine[]>([]);
  const [runs, setRuns] = useState<CheckerRun[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const [busyRoutineId, setBusyRoutineId] = useState<string | null>(null);
  const [runningChecker, setRunningChecker] = useState(false);

  // Create routine form
  const [routineName, setRoutineName] = useState("");
  const [cronExpression, setCronExpression] = useState("every:15m");
  const [categoryFilter, setCategoryFilter] = useState<RoutineCategoryFilter>("all");
  const [routineEnabled, setRoutineEnabled] = useState(true);
  const [creatingRoutine, setCreatingRoutine] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const [botsData, routinesData, runsData] = await Promise.all([
        apiClient.listBots(),
        apiClient.listRoutines(),
        apiClient.listCheckerRuns(),
      ]);
      setBots(botsData);
      setBotDrafts((prev) => {
        const next: Record<string, BotDraftState> = {};
        for (const bot of botsData) {
          next[bot.id] = prev[bot.id] ?? {
            cliProvider: bot.cliProvider,
            model: bot.model,
            customCommand: bot.customCommand ?? "",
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
      setError(err instanceof Error ? err.message : "Failed to load orchestration state.");
    } finally {
      setLoading(false);
    }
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
    };
    setBusyBotId(bot.id);
    setError(null);
    try {
      const updated = await apiClient.updateBot(bot.id, {
        cliProvider: draft.cliProvider,
        model: draft.model.trim(),
        customCommand: draft.customCommand.trim() ? draft.customCommand.trim() : null,
      });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      setBotDrafts((prev) => ({
        ...prev,
        [updated.id]: {
          cliProvider: updated.cliProvider,
          model: updated.model,
          customCommand: updated.customCommand ?? "",
        },
      }));
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update bot configuration.");
    } finally {
      setBusyBotId(null);
    }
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
    setBusyRoutineId(routine.id);
    setError(null);
    try {
      await apiClient.updateRoutine(routine.id, { enabled: !routine.enabled });
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update routine.");
    } finally {
      setBusyRoutineId(null);
    }
  };

  const handleDeleteRoutine = async (routineId: string) => {
    setBusyRoutineId(routineId);
    setError(null);
    try {
      await apiClient.deleteRoutine(routineId);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete routine.");
    } finally {
      setBusyRoutineId(null);
    }
  };

  const handleRunChecker = async (routineId?: string) => {
    setRunningChecker(true);
    setError(null);
    try {
      const run = await apiClient.triggerCheckerRun(routineId ? { routineId } : {});
      setExpandedRunId(run.id);
      await loadAll();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run Checker.");
    } finally {
      setRunningChecker(false);
    }
  };

  return (
    <div data-testid="orchestration-page" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-100">
            Orchestration Roster, Routines & Checker Queue
          </h1>
          <p className="text-sm text-slate-400">
            Configure named agent bot providers, manage cron/interval routines, and run the Main
            Checker
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            data-testid="run-checker-now-btn"
            disabled={runningChecker}
            onClick={() => void handleRunChecker()}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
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
          className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-4 py-3 text-sm text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Unified Agent Bot Roster */}
      <section
        data-testid="bot-roster-section"
        className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Named Agent Bot Roster ({bots.length})
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Supports claude, codex, agy, opencode, and custom executables
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] font-mono uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-3">Bot</th>
                <th className="py-2 px-3">Status & Activity</th>
                <th className="py-2 px-3">CLI Provider</th>
                <th className="py-2 px-3">Model</th>
                <th className="py-2 px-3">Custom Command</th>
                <th className="py-2 pl-3 text-right">Save</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {bots.map((bot) => {
                const draft = botDrafts[bot.id] ?? {
                  cliProvider: bot.cliProvider,
                  model: bot.model,
                  customCommand: bot.customCommand ?? "",
                };
                const isBusy = busyBotId === bot.id;

                return (
                  <tr key={bot.id} data-testid={`roster-bot-${bot.name}`} className="align-top">
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-semibold text-slate-100">{bot.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {ROLE_LABELS[bot.role]}
                      </div>
                    </td>
                    <td className="py-3 px-3 min-w-[220px]">
                      <div className="flex items-center gap-2 mb-1">
                        <span
                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                            bot.status === "running"
                              ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                              : bot.status === "error"
                                ? "border-rose-500/50 bg-rose-500/15 text-rose-200"
                                : "border-slate-700 bg-slate-950 text-slate-300"
                          }`}
                        >
                          {bot.status}
                        </span>
                        {bot.status === "idle" && (
                          <span className="text-[11px] font-mono text-slate-500">
                            Idle {formatIdleDuration(bot.idleSince)}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-300">{bot.currentActivity}</div>
                    </td>
                    <td className="py-3 px-3">
                      <select
                        aria-label={`CLI Provider for ${bot.name}`}
                        data-testid={`bot-provider-select-${bot.name}`}
                        value={draft.cliProvider}
                        onChange={(e) =>
                          setBotDrafts((prev) => ({
                            ...prev,
                            [bot.id]: {
                              ...draft,
                              cliProvider: e.target.value as CliProvider,
                            },
                          }))
                        }
                        className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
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
                        onChange={(e) =>
                          setBotDrafts((prev) => ({
                            ...prev,
                            [bot.id]: {
                              ...draft,
                              model: e.target.value,
                            },
                          }))
                        }
                        className="w-36 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
                      />
                    </td>
                    <td className="py-3 px-3">
                      <input
                        type="text"
                        aria-label={`Custom command for ${bot.name}`}
                        data-testid={`bot-custom-cmd-${bot.name}`}
                        value={draft.customCommand}
                        placeholder="/path/to/bin (optional)"
                        onChange={(e) =>
                          setBotDrafts((prev) => ({
                            ...prev,
                            [bot.id]: {
                              ...draft,
                              customCommand: e.target.value,
                            },
                          }))
                        }
                        className="w-44 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
                      />
                    </td>
                    <td className="py-3 pl-3 text-right">
                      <button
                        type="button"
                        data-testid={`save-bot-btn-${bot.name}`}
                        disabled={isBusy}
                        onClick={() => void handleSaveBot(bot)}
                        className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Save
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Scheduled Routines Manager */}
      <section
        data-testid="scheduled-routines-section"
        className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-4"
      >
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-100">Scheduled Checker Routines</h2>
        </div>

        <form
          onSubmit={(e) => void handleCreateRoutine(e)}
          data-testid="create-routine-form"
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end rounded-lg border border-slate-800 bg-slate-950/60 p-3"
        >
          <div className="md:col-span-4">
            <label
              htmlFor="routine-name-input"
              className="block text-xs font-mono text-slate-400 mb-1"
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
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="routine-cron-input"
              className="block text-xs font-mono text-slate-400 mb-1"
            >
              Cron or Interval (every:Nm)
            </label>
            <input
              id="routine-cron-input"
              data-testid="routine-cron-input"
              type="text"
              required
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
              placeholder="0 9 * * * or every:15m"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="routine-category-select"
              className="block text-xs font-mono text-slate-400 mb-1"
            >
              Category Filter
            </label>
            <select
              id="routine-category-select"
              data-testid="routine-category-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as RoutineCategoryFilter)}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              <option value="all">All Categories</option>
              <option value="maintainer">Maintainer Only</option>
              <option value="collaborator">Collaborator Only</option>
              <option value="contributor">Open Source Contributor Only</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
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
              className="ml-auto inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
        </form>

        {routines.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs font-mono text-slate-500">
            No scheduled routines configured yet. Create a cron or interval routine above.
          </div>
        ) : (
          <div className="space-y-2">
            {routines.map((routine) => {
              const isBusy = busyRoutineId === routine.id;
              return (
                <div
                  key={routine.id}
                  data-testid={`routine-row-${routine.name}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-100">{routine.name}</span>
                      <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-cyan-300">
                        {routine.cronExpression}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-slate-300">
                        filter: {routine.categoryFilter}
                      </span>
                      <span
                        className={`rounded border px-2 py-0.5 font-mono ${
                          routine.enabled
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-slate-700 bg-slate-900 text-slate-400"
                        }`}
                      >
                        {routine.enabled ? "Active" : "Paused"}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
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
                      className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      Run Now
                    </button>
                    <button
                      type="button"
                      data-testid={`toggle-routine-${routine.name}`}
                      disabled={isBusy}
                      onClick={() => void handleToggleRoutine(routine)}
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      {routine.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      data-testid={`delete-routine-${routine.name}`}
                      disabled={isBusy}
                      onClick={() => void handleDeleteRoutine(routine.id)}
                      aria-label={`Delete routine ${routine.name}`}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Checker Run History & Dispatch Queue Inspector */}
      <section
        data-testid="checker-runs-section"
        className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">
            Checker Runs, Dispatch Queue & Sub-Agent Reports ({runs.length})
          </h2>
        </div>

        {runs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs font-mono text-slate-500">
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
                  className="rounded-lg border border-slate-800 bg-slate-950/75 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                    className="w-full px-4 py-3 text-left flex flex-wrap items-center justify-between gap-3 hover:bg-slate-900/70"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                      )}
                      <span
                        className={`rounded border px-2 py-0.5 text-[11px] font-mono uppercase ${
                          run.status === "completed"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : run.status === "failed"
                              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                              : "border-cyan-500/40 bg-cyan-500/15 text-cyan-200"
                        }`}
                      >
                        {run.status}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-mono text-slate-300">
                        {run.triggerType}
                      </span>
                      <span className="text-xs text-slate-200 truncate">
                        {run.summary || run.id}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {run.queueSnapshot.length} queued | {run.reports.length} reports |{" "}
                      {formatTimestamp(run.startedAt)}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="border-t border-slate-800 p-4 space-y-4">
                      <div>
                        <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400 mb-2">
                          Sub-Agent Dispatch Queue ({run.queueSnapshot.length})
                        </h3>
                        {run.queueSnapshot.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No repositories queued in this run.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {run.queueSnapshot.map((item) => (
                              <div
                                key={item.id}
                                className="rounded border border-slate-800 bg-slate-900/70 p-2.5 text-xs space-y-1"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono font-semibold text-slate-100">
                                    {item.repoSlug}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <CategoryBadge category={item.category} />
                                    <span className="font-mono text-[11px] text-cyan-300">
                                      {item.status}
                                    </span>
                                  </div>
                                </div>
                                <div className="text-slate-400 font-mono text-[11px]">
                                  Bot: {item.assignedBotName} ({ROLE_LABELS[item.subAgentRole]}) |
                                  Issues: {item.inspectedIssues} | PRs: {item.inspectedPrs}
                                </div>
                                {item.summary && (
                                  <div className="text-slate-300">{item.summary}</div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400 mb-2">
                          Sub-Agent Findings & Orchestrator Proposals ({run.reports.length})
                        </h3>
                        {run.reports.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No actionable proposals generated in this run.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {run.reports.map((report) => (
                              <div
                                key={report.id}
                                className="rounded border border-slate-800 bg-slate-900/70 p-2.5 text-xs space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-semibold text-slate-100">
                                      {report.title}
                                    </span>
                                    <span className="font-mono text-[11px] text-slate-400">
                                      {report.repoSlug} ({report.sourceRef})
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <CategoryBadge category={report.category} />
                                    <RiskTierBadge riskTier={report.riskTier} />
                                  </div>
                                </div>
                                <p className="text-slate-300">{report.proposedAction}</p>
                                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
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
