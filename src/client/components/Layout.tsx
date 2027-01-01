import {
  Activity,
  FolderGit2,
  KanbanSquare,
  LayoutDashboard,
  ShieldAlert,
  Workflow,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import type { OverviewKpis } from "../../shared/api.js";
import type {
  AttributionRule,
  BotRole,
  BotStatus,
  RepoCategory,
  RiskTier,
  TaskStatus,
} from "../../shared/types.js";
import type { SseConnectionStatus } from "../lib/use-sse.js";

export type AppRoute = "/" | "/fleet" | "/orchestration" | "/kanban";

interface NavItem {
  path: AppRoute;
  label: string;
  testId: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  {
    path: "/",
    label: "Overview",
    testId: "nav-overview",
    icon: LayoutDashboard,
  },
  {
    path: "/fleet",
    label: "Fleet",
    testId: "nav-fleet",
    icon: FolderGit2,
  },
  {
    path: "/orchestration",
    label: "Orchestration",
    testId: "nav-orchestration",
    icon: Workflow,
  },
  {
    path: "/kanban",
    label: "Kanban",
    testId: "nav-kanban",
    icon: KanbanSquare,
  },
];

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1000);
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const remSec = totalSeconds % 60;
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

function getBotInitials(name: string): string {
  const parts = name.split(/[-_\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

const AVATAR_TONES = [
  "from-violet-500/30 to-indigo-500/20 text-violet-200 border-violet-400/30",
  "from-emerald-500/25 to-teal-500/20 text-emerald-200 border-emerald-400/30",
  "from-sky-500/25 to-blue-500/20 text-sky-200 border-sky-400/30",
  "from-amber-500/25 to-orange-500/20 text-amber-200 border-amber-400/30",
  "from-rose-500/25 to-pink-500/20 text-rose-200 border-rose-400/30",
];

export function BotAvatar({
  name,
  status,
  size = "sm",
}: {
  name: string;
  status?: BotStatus;
  size?: "xs" | "sm" | "md";
}) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) % AVATAR_TONES.length;
  }
  const tone = AVATAR_TONES[Math.abs(hash)] ?? AVATAR_TONES[0];
  const sizeClass =
    size === "xs"
      ? "h-6 w-6 text-[9px]"
      : size === "md"
        ? "h-9 w-9 text-xs"
        : "h-7 w-7 text-[10px]";
  const dotClass =
    status === "running"
      ? "bg-emerald-400 animate-pulse"
      : status === "error"
        ? "bg-rose-400"
        : "bg-zinc-500";

  return (
    <span className="relative inline-flex shrink-0">
      <span
        className={`inline-flex items-center justify-center rounded-full border bg-gradient-to-br font-mono font-semibold ${sizeClass} ${tone}`}
      >
        {getBotInitials(name)}
      </span>
      {status && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#111216] ${dotClass}`}
        />
      )}
    </span>
  );
}

export function CategoryBadge({ category }: { category: RepoCategory }) {
  const styles: Record<RepoCategory, string> = {
    maintainer: "border-sky-400/30 bg-sky-400/10 text-sky-200",
    collaborator: "border-[#9B8CFF]/35 bg-[#9B8CFF]/12 text-[#CFC7FF]",
    contributor: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide whitespace-nowrap ${styles[category]}`}
    >
      {CATEGORY_LABELS[category]}
    </span>
  );
}

export function RiskTierBadge({ riskTier }: { riskTier: RiskTier }) {
  const map: Record<RiskTier, { label: string; style: string }> = {
    safe_internal: {
      label: "Safe Internal",
      style: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
    },
    safe_validated_merge: {
      label: "Validated Merge",
      style: "border-teal-400/30 bg-teal-400/10 text-teal-200",
    },
    external_public_action: {
      label: "External Public Action",
      style: "border-orange-400/30 bg-orange-400/10 text-orange-200",
    },
  };
  const info = map[riskTier];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${info.style}`}
    >
      {info.label}
    </span>
  );
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const map: Record<TaskStatus, { label: string; style: string }> = {
    queued_for_approval: {
      label: "Queued for Approval",
      style: "border-sky-400/30 bg-sky-400/10 text-sky-200",
    },
    replanning: {
      label: "Replanning",
      style: "border-[#9B8CFF]/40 bg-[#9B8CFF]/15 text-[#DAD3FF]",
    },
    queued_for_execution: {
      label: "Waiting for Execution",
      style: "border-cyan-400/35 bg-cyan-400/12 text-cyan-200",
    },
    approved_dispatched: {
      label: "Dispatched",
      style: "border-indigo-400/35 bg-indigo-400/15 text-indigo-200",
    },
    auditing: {
      label: "Auditing",
      style: "border-violet-400/35 bg-violet-400/15 text-violet-200",
    },
    waiting_for_approval: {
      label: "Waiting for Approval",
      style: "border-amber-400/40 bg-amber-400/12 text-amber-200",
    },
    done: {
      label: "Done",
      style: "border-emerald-400/35 bg-emerald-400/12 text-emerald-200",
    },
    rejected: {
      label: "Rejected",
      style: "border-rose-400/35 bg-rose-400/12 text-rose-200",
    },
  };
  const item = map[status];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${item.style}`}
    >
      {item.label}
    </span>
  );
}

function VesperLogoMark() {
  const reactId = useId();
  const idPrefix = `vesper-logo-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const gradId = `${idPrefix}-grad`;
  const maskId = `${idPrefix}-mask`;

  return (
    <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-[#9B8CFF]/25 via-[#171920] to-emerald-400/20 border border-white/10 flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]">
      <svg viewBox="0 0 64 64" className="h-6 w-6" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="12" y1="8" x2="52" y2="56" gradientUnits="userSpaceOnUse">
            <stop stopColor="#E5E0FF" />
            <stop offset="0.5" stopColor="#9B8CFF" />
            <stop offset="1" stopColor="#34D399" />
          </linearGradient>
          <mask id={maskId}>
            <rect width="64" height="64" fill="#FFFFFF" />
            <path
              d="M18 17L32 43L46 17"
              stroke="#000000"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </mask>
        </defs>
        <path
          d="M32 5C34.5 22 42 29.5 59 32C42 34.5 34.5 42 32 59C29.5 42 22 34.5 5 32C22 29.5 29.5 22 32 5Z"
          fill={`url(#${gradId})`}
          mask={`url(#${maskId})`}
        />
        <circle cx="32" cy="24" r="3.6" fill="#34D399" />
      </svg>
    </div>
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
      badgeClass: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
    },
    reconnecting: {
      label: "SSE Reconnecting",
      dotClass: "bg-amber-400 animate-pulse",
      badgeClass: "border-amber-400/30 bg-amber-400/10 text-amber-200",
    },
    disconnected: {
      label: "SSE Offline",
      dotClass: "bg-rose-400",
      badgeClass: "border-rose-400/30 bg-rose-400/10 text-rose-200",
    },
  };

  const sseUi = sseConfig[sseStatus];

  return (
    <div className="min-h-screen obsidian-canvas text-zinc-100 flex flex-col">
      {/* Floating Obsidian Pill Header (NexusX + Solis inspired) */}
      <div className="sticky top-0 z-30 px-4 sm:px-6 lg:px-8 pt-3.5 pb-2.5">
        <header className="mx-auto max-w-[1600px] rounded-2xl border border-white/[0.08] bg-[#111216]/88 backdrop-blur-xl px-4 sm:px-5 py-3 shadow-[0_12px_40px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Brand */}
            <a
              href="/"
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
                onNavigate("/");
              }}
              className="flex items-center gap-2.5 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9B8CFF] rounded-xl"
            >
              <VesperLogoMark />
              <div className="leading-tight">
                <div className="text-sm font-bold tracking-tight text-white">Vesper</div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  Control Room
                </div>
              </div>
            </a>

            {/* Center Floating Pill Nav */}
            <nav
              aria-label="Primary navigation"
              className="flex items-center gap-1 rounded-full border border-white/[0.07] bg-[#0B0C10]/90 p-1 overflow-x-auto max-w-full"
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
                    className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#9B8CFF] ${
                      isActive
                        ? "bg-white text-[#090A0D] font-semibold shadow-[0_2px_14px_rgba(255,255,255,0.18)]"
                        : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </a>
                );
              })}
            </nav>

            {/* Right Status & Quick Telemetry */}
            <div className="flex items-center gap-2 shrink-0">
              {kpis && (
                <div
                  data-testid="global-quick-summary"
                  className="hidden xl:flex items-center gap-2 rounded-full border border-white/[0.07] bg-[#0B0C10]/80 px-3 py-1.5 text-[11px] font-mono text-zinc-400 tabular-nums"
                >
                  <span className="inline-flex items-center gap-1">
                    <Activity className="h-3 w-3 text-emerald-400" />
                    <strong className="text-zinc-100">{kpis.activeBotsCount}</strong> run
                  </span>
                  <span className="text-zinc-700">|</span>
                  <span>
                    <strong className="text-zinc-200">{kpis.idleBotsCount}</strong> idle
                  </span>
                  <span className="text-zinc-700">|</span>
                  <span>
                    <strong className="text-sky-300">{kpis.queuedApprovalCount}</strong> Q
                  </span>
                  <span className="text-zinc-700">|</span>
                  <span>
                    <strong className="text-amber-300">{kpis.waitingApprovalCount}</strong> W
                  </span>
                  <span className="text-zinc-700">|</span>
                  <span>
                    <strong className="text-emerald-300">{kpis.doneCount}</strong> done
                  </span>
                  {kpis.policyBlocksCount > 0 && (
                    <>
                      <span className="text-zinc-700">|</span>
                      <span className="inline-flex items-center gap-1 text-rose-300">
                        <ShieldAlert className="h-3 w-3" />
                        {kpis.policyBlocksCount}
                      </span>
                    </>
                  )}
                </div>
              )}

              <div
                data-testid="sse-status-badge"
                title={
                  lastEventAt
                    ? `Last event: ${formatTimestamp(lastEventAt)}`
                    : "Awaiting live stream"
                }
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-mono ${sseUi.badgeClass}`}
              >
                <span className={`h-2 w-2 rounded-full ${sseUi.dotClass}`} />
                <span>{sseUi.label}</span>
              </div>
            </div>
          </div>
        </header>
      </div>

      {/* Main Content */}
      <main className="flex-1 px-4 sm:px-6 lg:px-8 pb-10 pt-3">
        <div className="mx-auto max-w-[1600px] space-y-6">{children}</div>
      </main>
    </div>
  );
}
