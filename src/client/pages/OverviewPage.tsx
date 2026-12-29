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
import { useEffect, useState } from "react";
import type { OverviewResponse } from "../../shared/api.js";
import type { ActivityEventStatus, AgentBot } from "../../shared/types.js";
import { ActivityMatrix } from "../components/ActivityMatrix.js";
import {
  ActivityTimeSeriesChart,
  FleetHealthGauge,
  OutcomeCategoryChart,
} from "../components/Charts.js";
import {
  BotAvatar,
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
  info: "border-sky-400/30 bg-sky-400/10 text-sky-200",
  running: "border-[#9B8CFF]/40 bg-[#9B8CFF]/15 text-[#DAD3FF]",
  success: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  warning: "border-amber-400/35 bg-amber-400/12 text-amber-200",
  error: "border-rose-400/35 bg-rose-400/12 text-rose-200",
};

function renderBotWorkState(bot: AgentBot): {
  badge: string;
  doingLabel: string;
  notDoingLabel: string;
} {
  if (bot.status === "running") {
    return {
      badge: "border-emerald-400/35 bg-emerald-400/12 text-emerald-200",
      doingLabel: bot.currentActivity || "Executing assigned task",
      notDoingLabel: bot.currentTaskId
        ? `Assigned task ${bot.currentTaskId}`
        : "Active execution in progress",
    };
  }
  if (bot.status === "error") {
    return {
      badge: "border-rose-400/40 bg-rose-400/12 text-rose-200",
      doingLabel: "Halted in error state",
      notDoingLabel: bot.currentActivity || "Not executing new work until recovered",
    };
  }
  return {
    badge: "border-white/10 bg-white/[0.04] text-zinc-300",
    doingLabel: "Standby - no active execution",
    notDoingLabel: `Not dispatching or editing repos (idle for ${formatIdleDuration(bot.idleSince)})`,
  };
}

export function OverviewPage({ overview, loading, error, onRefresh }: OverviewPageProps) {
  const [, setClockTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setClockTick((tick) => tick + 1);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div data-testid="overview-page" className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Control Room Overview</h1>
          <p className="mt-0.5 text-sm text-zinc-400">
            Live bot execution telemetry, idle accountability, category outcomes, and policy guard
            activity
          </p>
        </div>
        <button
          type="button"
          data-testid="refresh-overview-btn"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-[#14161C] px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-[#1C1F28] hover:border-white/20 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Telemetry
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-400/35 bg-rose-950/40 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
          <span>{error}</span>
        </div>
      )}

      {/* Bento KPI Strip */}
      <section
        aria-label="Key Performance Indicators"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3"
      >
        <div data-testid="kpi-bots" className="rounded-2xl bento-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Active / Idle Bots</span>
            <span className="h-8 w-8 rounded-xl bg-[#9B8CFF]/12 border border-[#9B8CFF]/25 flex items-center justify-center text-[#CFC7FF]">
              <Bot className="h-4 w-4" />
            </span>
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-white">
            {overview ? `${overview.kpis.activeBotsCount} / ${overview.kpis.idleBotsCount}` : "--"}
          </div>
          <div className="text-[11px] font-mono text-zinc-400">
            {overview ? `${overview.kpis.errorBotsCount} in error state` : "Loading roster"}
          </div>
        </div>

        <div data-testid="kpi-hitl" className="rounded-2xl bento-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Queued / Waiting</span>
            <span className="h-8 w-8 rounded-xl bg-amber-400/12 border border-amber-400/25 flex items-center justify-center text-amber-300">
              <Clock className="h-4 w-4" />
            </span>
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-white">
            {overview
              ? `${overview.kpis.queuedApprovalCount} / ${overview.kpis.waitingApprovalCount}`
              : "--"}
          </div>
          <div className="text-[11px] font-mono text-zinc-400">Human-in-the-loop gates</div>
        </div>

        <div data-testid="kpi-done" className="rounded-2xl bento-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Tasks Done</span>
            <span className="h-8 w-8 rounded-xl bg-emerald-400/12 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
            </span>
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-emerald-300">
            {overview ? overview.kpis.doneCount : "--"}
          </div>
          <div className="text-[11px] font-mono text-zinc-400">
            {overview ? `${overview.kpis.rejectedCount} rejected` : "Completed workflows"}
          </div>
        </div>

        <div data-testid="kpi-guards" className="rounded-2xl bento-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Policy Guards</span>
            <span className="h-8 w-8 rounded-xl bg-orange-400/12 border border-orange-400/25 flex items-center justify-center text-orange-300">
              <ShieldAlert className="h-4 w-4" />
            </span>
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-orange-200">
            {overview ? overview.kpis.policyBlocksCount : "--"}
          </div>
          <div className="text-[11px] font-mono text-zinc-400">Hard blocks enforced</div>
        </div>

        <div data-testid="kpi-duration" className="rounded-2xl bento-card p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Mean Duration</span>
            <span className="h-8 w-8 rounded-xl bg-sky-400/12 border border-sky-400/25 flex items-center justify-center text-sky-300">
              <Timer className="h-4 w-4" />
            </span>
          </div>
          <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-white">
            {overview ? formatDurationMs(overview.kpis.meanDurationMs) : "--"}
          </div>
          <div className="text-[11px] font-mono text-zinc-400">
            {overview
              ? `${overview.kpis.totalReposCount} repositories tracked`
              : "Execution average"}
          </div>
        </div>
      </section>

      {/* Hero Bento Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7">
          <ActivityTimeSeriesChart data={overview?.timeSeries ?? []} />
        </div>
        <div className="lg:col-span-5">
          <OutcomeCategoryChart data={overview?.outcomeByCategory ?? []} />
        </div>
      </div>

      {/* Fleet Status Table + Readiness Gauge */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section
          data-testid="agent-status-table"
          className="xl:col-span-8 rounded-3xl bento-card p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-white">
                Live & Historical Agent Bot Status
              </h2>
              <p className="text-xs text-zinc-400">
                Explicit breakdown of what each named bot is actively doing vs not doing
              </p>
            </div>
            <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-3 py-1 text-[11px] font-mono text-zinc-400">
              {overview ? `${overview.bots.length} named bots` : "Loading"}
            </span>
          </div>

          <div className="overflow-x-auto obsidian-scroll">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <th className="py-2.5 pr-4">Bot Name</th>
                  <th className="py-2.5 px-3">Role / Provider</th>
                  <th className="py-2.5 px-3">State</th>
                  <th className="py-2.5 px-3">Current Work (Doing)</th>
                  <th className="py-2.5 px-3">Boundary (Not Doing)</th>
                  <th className="py-2.5 pl-3 text-right">Heartbeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {(overview?.bots ?? []).map((bot) => {
                  const state = renderBotWorkState(bot);
                  return (
                    <tr
                      key={bot.id}
                      data-testid={`bot-status-row-${bot.name}`}
                      className="hover:bg-white/[0.02] transition-colors"
                    >
                      <td className="py-2.5 pr-4 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <BotAvatar name={bot.name} status={bot.status} size="sm" />
                          <span className="font-semibold text-zinc-100">{bot.name}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono text-zinc-300">
                        <span>{ROLE_LABELS[bot.role]}</span>
                        <span className="text-zinc-500"> / {bot.cliProvider}</span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase ${state.badge}`}
                        >
                          {bot.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-zinc-200 max-w-[220px]">
                        {state.doingLabel}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400 max-w-[260px]">
                        {state.notDoingLabel}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono text-zinc-500 whitespace-nowrap">
                        {formatTimestamp(bot.lastHeartbeat)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <div className="xl:col-span-4">
          <FleetHealthGauge kpis={overview?.kpis ?? null} />
        </div>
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
      <section data-testid="live-activity-feed" className="rounded-3xl bento-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-[#9B8CFF]/12 border border-[#9B8CFF]/25 flex items-center justify-center text-[#CFC7FF]">
              <Activity className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-semibold tracking-tight text-white">
                Live Activity Feed
              </h2>
              <p className="text-xs text-zinc-400">Real-time SSE stream of control-plane events</p>
            </div>
          </div>
          <span className="rounded-full border border-white/[0.08] bg-[#0B0C10] px-3 py-1 text-[11px] font-mono text-zinc-400">
            Latest {overview?.recentEvents.length ?? 0} events
          </span>
        </div>

        {(overview?.recentEvents.length ?? 0) === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.08] hatch-track p-6 text-center text-xs font-mono text-zinc-500">
            No activity events logged yet.
          </div>
        ) : (
          <ul className="space-y-1.5 max-h-80 overflow-y-auto obsidian-scroll pr-1">
            {(overview?.recentEvents ?? []).map((evt) => (
              <li
                key={evt.id}
                data-testid={`activity-event-${evt.id}`}
                className="rounded-xl border border-white/[0.06] bg-[#0B0C10]/85 px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 hover:border-white/12 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase shrink-0 ${EVENT_STATUS_STYLES[evt.status]}`}
                  >
                    {evt.status}
                  </span>
                  <span className="font-mono text-[11px] text-[#CFC7FF] shrink-0">
                    {evt.eventType}
                  </span>
                  <span className="text-zinc-200 truncate" title={evt.message}>
                    {evt.message}
                  </span>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500 shrink-0 tabular-nums">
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
