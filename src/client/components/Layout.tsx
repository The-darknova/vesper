import {
  Activity,
  Bot,
  Cpu,
  FolderGit2,
  KanbanSquare,
  LayoutDashboard,
  Radio,
  ShieldAlert,
  Workflow,
} from "lucide-react";
import type { ReactNode } from "react";
import type { OverviewKpis } from "../../shared/api.js";
import type {
  AttributionRule,
  BotRole,
  RepoCategory,
  RiskTier,
  TaskStatus,
} from "../../shared/types.js";
import type { SseConnectionStatus } from "../lib/use-sse.js";

export type AppRoute = "/" | "/fleet" | "/orchestration" | "/kanban";

interface NavItem {
  path: AppRoute;
  label: string;
  subtitle: string;
  testId: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  {
    path: "/",
    label: "Overview",
    subtitle: "Telemetry & Matrix",
    testId: "nav-overview",
    icon: LayoutDashboard,
  },
  {
    path: "/fleet",
    label: "Fleet",
    subtitle: "Repos & Rules",
    testId: "nav-fleet",
    icon: FolderGit2,
  },
  {
    path: "/orchestration",
    label: "Orchestration",
    subtitle: "Bots & Routines",
    testId: "nav-orchestration",
    icon: Workflow,
  },
  {
    path: "/kanban",
    label: "Kanban",
    subtitle: "HITL Gate Board",
    testId: "nav-kanban",
    icon: KanbanSquare,
  },
];

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${remSec}s`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return `${hours}h ${remMin}m`;
}

export function formatIdleDuration(iso: string | null): string {
  if (!iso) return "unknown";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "unknown";
  const diff = Math.max(0, Date.now() - ts);
  return formatDurationMs(diff);
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export const CATEGORY_LABELS: Record<RepoCategory, string> = {
  maintainer: "Maintainer",
  collaborator: "Collaborator",
  contributor: "Open Source Contributor",
};

export const ATTRIBUTION_LABELS: Record<AttributionRule, string> = {
  auto_assign: "Auto Assign",
  require_claim_comment: "Claim Comment Required",
  require_maintainer_approval: "Maintainer Approval Required",
  none: "No Attribution Gate",
};

export const ROLE_LABELS: Record<BotRole, string> = {
  checker: "Checker",
  triage: "Triage",
  implementer: "Implementer",
  reviewer: "Reviewer",
  auditor: "Auditor",
  e2e_tester: "E2E Tester",
  conflict_resolver: "Conflict Resolver",
};

export function CategoryBadge({ category }: { category: RepoCategory }) {
  const styles: Record<RepoCategory, string> = {
    maintainer: "border-cyan-500/40 bg-cyan-500/10 text-cyan-300",
    collaborator: "border-indigo-500/40 bg-indigo-500/10 text-indigo-300",
    contributor: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  };
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium tracking-wide ${styles[category]}`}
    >
      {CATEGORY_LABELS[category]}
    </span>
  );
}

export function RiskTierBadge({ riskTier }: { riskTier: RiskTier }) {
  const map: Record<RiskTier, { label: string; style: string }> = {
    safe_internal: {
      label: "Safe Internal",
      style: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    },
    safe_validated_merge: {
      label: "Validated Merge",
      style: "border-teal-500/40 bg-teal-500/10 text-teal-300",
    },
    external_public_action: {
      label: "External Public Action",
      style: "border-orange-500/40 bg-orange-500/10 text-orange-300",
    },
  };
  const info = map[riskTier];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${info.style}`}
    >
      {info.label}
    </span>
  );
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const map: Record<TaskStatus, { label: string; style: string }> = {
    queued_for_approval: {
      label: "Queued for Approval",
      style: "border-sky-500/40 bg-sky-500/10 text-sky-300",
    },
    replanning: {
      label: "Replanning",
      style: "border-violet-500/40 bg-violet-500/10 text-violet-300",
    },
    approved_dispatched: {
      label: "Dispatched",
      style: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
    },
    auditing: {
      label: "Auditing",
      style: "border-indigo-500/40 bg-indigo-500/15 text-indigo-200",
    },
    waiting_for_approval: {
      label: "Waiting for Approval",
      style: "border-amber-500/50 bg-amber-500/15 text-amber-300",
    },
    done: {
      label: "Done",
      style: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    },
    rejected: {
      label: "Rejected",
      style: "border-rose-500/40 bg-rose-500/10 text-rose-300",
    },
  };
  const item = map[status];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${item.style}`}
    >
      {item.label}
    </span>
  );
}

interface LayoutProps {
  currentRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  sseStatus: SseConnectionStatus;
  lastEventAt: string | null;
  kpis: OverviewKpis | null;
  children: ReactNode;
}

export function Layout({
  currentRoute,
  onNavigate,
  sseStatus,
  lastEventAt,
  kpis,
  children,
}: LayoutProps) {
  const sseConfig: Record<
    SseConnectionStatus,
    { label: string; dotClass: string; badgeClass: string }
  > = {
    connected: {
      label: "SSE Live",
      dotClass: "bg-emerald-400 animate-pulse",
      badgeClass: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
    },
    reconnecting: {
      label: "SSE Reconnecting",
      dotClass: "bg-amber-400 animate-pulse",
      badgeClass: "border-amber-500/40 bg-amber-950/60 text-amber-300",
    },
    disconnected: {
      label: "SSE Offline",
      dotClass: "bg-rose-400",
      badgeClass: "border-rose-500/40 bg-rose-950/60 text-rose-300",
    },
  };

  const sseUi = sseConfig[sseStatus];

  return (
    <div className="min-h-screen bg-[#060911] text-slate-100 flex flex-col lg:flex-row">
      {/* Persistent Industrial Control Sidebar */}
      <aside className="w-full lg:w-64 lg:shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800/90 bg-slate-950/95 flex flex-col justify-between">
        <div>
          <div className="px-5 py-4 border-b border-slate-800/90 flex items-center justify-between lg:justify-start gap-3">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-lg bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center text-cyan-300">
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold tracking-wider uppercase text-slate-100">
                  Repo Conductor
                </div>
                <div className="text-[11px] font-mono text-slate-400">HITL Agent Control Room</div>
              </div>
            </div>
            <div
              data-testid="sse-status-badge-mobile"
              className={`lg:hidden inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-mono ${sseUi.badgeClass}`}
            >
              <span className={`h-2 w-2 rounded-full ${sseUi.dotClass}`} />
              <span>{sseUi.label}</span>
            </div>
          </div>

          <nav
            aria-label="Primary navigation"
            className="p-3 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-1 gap-1.5"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = currentRoute === item.path;
              return (
                <a
                  key={item.path}
                  href={item.path}
                  data-testid={item.testId}
                  aria-current={isActive ? "page" : undefined}
                  onClick={(event) => {
                    if (
                      event.defaultPrevented ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey ||
                      event.button !== 0
                    ) {
                      return;
                    }
                    event.preventDefault();
                    onNavigate(item.path);
                  }}
                  className={`group flex items-center gap-3 rounded-lg px-3 py-2.5 border transition-colors ${
                    isActive
                      ? "bg-cyan-500/15 border-cyan-500/50 text-cyan-100"
                      : "bg-transparent border-transparent text-slate-400 hover:bg-slate-900/90 hover:border-slate-800 hover:text-slate-100"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? "text-cyan-300" : "text-slate-500 group-hover:text-slate-300"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold leading-tight">{item.label}</div>
                    <div className="text-[11px] text-slate-400 truncate hidden lg:block">
                      {item.subtitle}
                    </div>
                  </div>
                </a>
              );
            })}
          </nav>
        </div>

        {/* Global Quick Summary in Sidebar Footer */}
        <div className="hidden lg:block p-4 border-t border-slate-800/90 space-y-3">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-500">
            Fleet Pulse
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2">
              <div className="flex items-center gap-1 text-slate-400">
                <Bot className="h-3.5 w-3.5 text-cyan-400" />
                <span>Bots</span>
              </div>
              <div className="mt-1 font-mono font-semibold text-slate-100 tabular-nums">
                {kpis ? `${kpis.activeBotsCount} run / ${kpis.idleBotsCount} idle` : "--"}
              </div>
            </div>
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2">
              <div className="flex items-center gap-1 text-slate-400">
                <Activity className="h-3.5 w-3.5 text-amber-400" />
                <span>HITL Gate</span>
              </div>
              <div className="mt-1 font-mono font-semibold text-slate-100 tabular-nums">
                {kpis ? `${kpis.queuedApprovalCount} Q / ${kpis.waitingApprovalCount} W` : "--"}
              </div>
            </div>
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2">
              <div className="flex items-center gap-1 text-slate-400">
                <FolderGit2 className="h-3.5 w-3.5 text-indigo-400" />
                <span>Repos</span>
              </div>
              <div className="mt-1 font-mono font-semibold text-slate-100 tabular-nums">
                {kpis ? kpis.totalReposCount : "--"}
              </div>
            </div>
            <div className="rounded-md border border-slate-800 bg-slate-900/70 p-2">
              <div className="flex items-center gap-1 text-slate-400">
                <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                <span>Guards</span>
              </div>
              <div className="mt-1 font-mono font-semibold text-slate-100 tabular-nums">
                {kpis ? kpis.policyBlocksCount : "--"}
              </div>
            </div>
          </div>
          <div className="text-[11px] font-mono text-slate-500">
            Last event: {lastEventAt ? formatTimestamp(lastEventAt) : "Awaiting stream"}
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs font-mono text-slate-300">
              <Radio className="h-3.5 w-3.5 text-cyan-400" />
              <span>LOCAL CONTROL PLANE</span>
            </span>
            {kpis && (
              <div
                data-testid="global-quick-summary"
                className="hidden sm:flex items-center gap-3 text-xs font-mono text-slate-400 tabular-nums"
              >
                <span>
                  Active: <strong className="text-cyan-300">{kpis.activeBotsCount}</strong>
                </span>
                <span>
                  Idle: <strong className="text-slate-200">{kpis.idleBotsCount}</strong>
                </span>
                <span>
                  Queued: <strong className="text-sky-300">{kpis.queuedApprovalCount}</strong>
                </span>
                <span>
                  Waiting: <strong className="text-amber-300">{kpis.waitingApprovalCount}</strong>
                </span>
                <span>
                  Done: <strong className="text-emerald-300">{kpis.doneCount}</strong>
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div
              data-testid="sse-status-badge"
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-mono ${sseUi.badgeClass}`}
            >
              <span className={`h-2 w-2 rounded-full ${sseUi.dotClass}`} />
              <span>{sseUi.label}</span>
            </div>
          </div>
        </header>

        <main className="flex-1 control-grid-bg p-4 sm:p-6">
          <div className="mx-auto max-w-7xl space-y-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
