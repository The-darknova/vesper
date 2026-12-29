import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Timer,
} from "lucide-react";
import type { OverviewResponse } from "../../shared/api.js";
import type { ActivityEventStatus, AgentBot } from "../../shared/types.js";
import { ActivityMatrix } from "../components/ActivityMatrix.js";
import { ActivityTimeSeriesChart, OutcomeCategoryChart } from "../components/Charts.js";
import {
  formatDurationMs,
  formatIdleDuration,
  formatTimestamp,
  ROLE_LABELS,
} from "../components/Layout.js";

interface OverviewPageProps {
  overview: OverviewResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

const EVENT_STATUS_STYLES: Record<ActivityEventStatus, string> = {
  info: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  running: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

function renderBotWorkState(bot: AgentBot): {
  badge: string;
  doingLabel: string;
  notDoingLabel: string;
} {
  if (bot.status === "running") {
    return {
      badge: "border-cyan-500/50 bg-cyan-500/15 text-cyan-200",
      doingLabel: bot.currentActivity || "Executing assigned task",
      notDoingLabel: bot.currentTaskId
        ? `Assigned task ${bot.currentTaskId}`
        : "Active execution in progress",
    };
  }
  if (bot.status === "error") {
    return {
      badge: "border-rose-500/50 bg-rose-500/15 text-rose-200",
      doingLabel: "Halted in error state",
      notDoingLabel: bot.currentActivity || "Not executing new work until recovered",
    };
  }
  return {
    badge: "border-slate-700 bg-slate-900 text-slate-300",
    doingLabel: "Standby - no active execution",
    notDoingLabel: `Not dispatching or editing repos (idle for ${formatIdleDuration(bot.idleSince)})`,
  };
}

export function OverviewPage({ overview, loading, error, onRefresh }: OverviewPageProps) {
  return (
    <div data-testid="overview-page" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-100">Control Room Overview</h1>
          <p className="text-sm text-slate-400">
            Live bot execution telemetry, idle accountability, category outcomes, and policy guard
            activity
          </p>
        </div>
        <button
          type="button"
          data-testid="refresh-overview-btn"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Telemetry
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-4 py-3 text-sm text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Cards */}
      <section
        aria-label="Key Performance Indicators"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3"
      >
        <div
          data-testid="kpi-bots"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex items-center justify-between text-xs font-mono uppercase text-slate-400">
            <span>Active / Idle Bots</span>
            <Bot className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-100">
            {overview ? `${overview.kpis.activeBotsCount} / ${overview.kpis.idleBotsCount}` : "--"}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {overview ? `${overview.kpis.errorBotsCount} in error state` : "Loading roster"}
          </div>
        </div>

        <div
          data-testid="kpi-hitl"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex items-center justify-between text-xs font-mono uppercase text-slate-400">
            <span>Queued / Waiting</span>
            <Clock className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-100">
            {overview
              ? `${overview.kpis.queuedApprovalCount} / ${overview.kpis.waitingApprovalCount}`
              : "--"}
          </div>
          <div className="mt-1 text-xs text-slate-400">Human-in-the-loop approval gates</div>
        </div>

        <div
          data-testid="kpi-done"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex items-center justify-between text-xs font-mono uppercase text-slate-400">
            <span>Tasks Done</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-300">
            {overview ? overview.kpis.doneCount : "--"}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {overview ? `${overview.kpis.rejectedCount} rejected` : "Completed workflows"}
          </div>
        </div>

        <div
          data-testid="kpi-guards"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex items-center justify-between text-xs font-mono uppercase text-slate-400">
            <span>Policy Guards</span>
            <ShieldAlert className="h-4 w-4 text-orange-400" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-orange-300">
            {overview ? overview.kpis.policyBlocksCount : "--"}
          </div>
          <div className="mt-1 text-xs text-slate-400">Hard blocks enforced before execution</div>
        </div>

        <div
          data-testid="kpi-duration"
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4"
        >
          <div className="flex items-center justify-between text-xs font-mono uppercase text-slate-400">
            <span>Mean Duration</span>
            <Timer className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-100">
            {overview ? formatDurationMs(overview.kpis.meanDurationMs) : "--"}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {overview
              ? `${overview.kpis.totalReposCount} repositories tracked`
              : "Execution average"}
          </div>
        </div>
      </section>

      {/* Live & Historical Agent Status Table */}
      <section
        data-testid="agent-status-table"
        className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Live & Historical Agent Bot Status
            </h2>
            <p className="text-xs text-slate-400">
              Explicit breakdown of what each named bot is actively doing vs not doing
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            {overview ? `${overview.bots.length} named bots` : "Loading"}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] font-mono uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-4">Bot Name</th>
                <th className="py-2 px-3">Role / Provider</th>
                <th className="py-2 px-3">State</th>
                <th className="py-2 px-3">Current Work (Doing)</th>
                <th className="py-2 px-3">Idle / Boundary Status (Not Doing)</th>
                <th className="py-2 pl-3 text-right">Last Heartbeat</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(overview?.bots ?? []).map((bot) => {
                const state = renderBotWorkState(bot);
                return (
                  <tr
                    key={bot.id}
                    data-testid={`bot-status-row-${bot.name}`}
                    className="hover:bg-slate-950/40"
                  >
                    <td className="py-2.5 pr-4 font-semibold text-slate-100 whitespace-nowrap">
                      {bot.name}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap font-mono text-slate-300">
                      <span>{ROLE_LABELS[bot.role]}</span>
                      <span className="text-slate-500"> / {bot.cliProvider}</span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-mono uppercase ${state.badge}`}
                      >
                        {bot.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-200 max-w-xs">{state.doingLabel}</td>
                    <td className="py-2.5 px-3 text-slate-400 max-w-sm">{state.notDoingLabel}</td>
                    <td className="py-2.5 pl-3 text-right font-mono text-slate-500 whitespace-nowrap">
                      {formatTimestamp(bot.lastHeartbeat)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive SVG Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ActivityTimeSeriesChart data={overview?.timeSeries ?? []} />
        <OutcomeCategoryChart data={overview?.outcomeByCategory ?? []} />
      </div>

      {/* Activity Overview Matrix */}
      <ActivityMatrix
        matrix={
          overview?.matrix ?? {
            bots: [],
            repos: [],
            cells: [],
          }
        }
        recentEvents={overview?.recentEvents ?? []}
      />

      {/* Live Activity Feed */}
      <section
        data-testid="live-activity-feed"
        className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-100">Live Activity Feed</h2>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Latest {overview?.recentEvents.length ?? 0} events
          </span>
        </div>

        {(overview?.recentEvents.length ?? 0) === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs font-mono text-slate-500">
            No activity events logged yet.
          </div>
        ) : (
          <ul className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {(overview?.recentEvents ?? []).map((evt) => (
              <li
                key={evt.id}
                data-testid={`activity-event-${evt.id}`}
                className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-mono uppercase ${EVENT_STATUS_STYLES[evt.status]}`}
                  >
                    {evt.status}
                  </span>
                  <span className="font-mono text-[11px] text-cyan-300 shrink-0">
                    {evt.eventType}
                  </span>
                  <span className="text-slate-200 truncate">{evt.message}</span>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                  {evt.durationMs > 0 && <span>{formatDurationMs(evt.durationMs)}</span>}
                  <span>{formatTimestamp(evt.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
