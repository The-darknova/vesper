import { X } from "lucide-react";
import { useState } from "react";
import type { MatrixCellStatus, OverviewMatrix } from "../../shared/api.js";
import type { ActivityEvent } from "../../shared/types.js";
import { BotAvatar, CategoryBadge, formatTimestamp, ROLE_LABELS } from "./Layout.js";

interface ActivityMatrixProps {
  matrix: OverviewMatrix;
  recentEvents: ActivityEvent[];
}

const CELL_STYLES: Record<MatrixCellStatus, { badge: string; dot: string; label: string }> = {
  idle: {
    badge: "border-white/[0.06] bg-[#0B0C10]/80 text-zinc-500 hover:border-white/15",
    dot: "bg-zinc-600",
    label: "Idle",
  },
  running: {
    badge: "border-[#9B8CFF]/45 bg-[#9B8CFF]/15 text-[#E4DFFF] hover:border-[#9B8CFF]",
    dot: "bg-[#9B8CFF] animate-pulse shadow-[0_0_8px_rgba(155,140,255,0.8)]",
    label: "Running",
  },
  done: {
    badge: "border-emerald-400/35 bg-emerald-400/10 text-emerald-200 hover:border-emerald-400/70",
    dot: "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]",
    label: "Done",
  },
  waiting: {
    badge: "border-amber-400/40 bg-amber-400/12 text-amber-200 hover:border-amber-400/75",
    dot: "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]",
    label: "Waiting",
  },
  blocked: {
    badge: "border-orange-400/45 bg-orange-400/12 text-orange-200 hover:border-orange-400/80",
    dot: "bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.6)]",
    label: "Blocked",
  },
  error: {
    badge: "border-rose-400/45 bg-rose-400/12 text-rose-200 hover:border-rose-400/80",
    dot: "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]",
    label: "Error",
  },
};

export function ActivityMatrix({ matrix, recentEvents }: ActivityMatrixProps) {
  const [selectedCell, setSelectedCell] = useState<{
    botId: string;
    repoId: string;
  } | null>(null);

  const cellMap = new Map<string, OverviewMatrix["cells"][number]>();
  for (const cell of matrix.cells) {
    cellMap.set(`${cell.botId}::${cell.repoId}`, cell);
  }

  const selectedBot = selectedCell
    ? (matrix.bots.find((b) => b.id === selectedCell.botId) ?? null)
    : null;
  const selectedRepo = selectedCell
    ? (matrix.repos.find((r) => r.id === selectedCell.repoId) ?? null)
    : null;
  const selectedCellData = selectedCell
    ? (cellMap.get(`${selectedCell.botId}::${selectedCell.repoId}`) ?? null)
    : null;

  const matchingEvents = selectedCell
    ? recentEvents.filter(
        (evt) => evt.botId === selectedCell.botId && evt.repoId === selectedCell.repoId,
      )
    : [];

  return (
    <section data-testid="activity-matrix" className="rounded-3xl bento-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-white">
            Activity Overview Matrix
          </h3>
          <p className="text-xs text-zinc-400">
            Bots x Repositories - click any cell to inspect telemetry and policy events
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-full border border-white/[0.06] bg-[#0B0C10] px-3 py-1.5 text-[11px] font-mono text-zinc-300">
          {(["running", "done", "waiting", "blocked", "error", "idle"] as MatrixCellStatus[]).map(
            (st) => (
              <span key={st} className="inline-flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${CELL_STYLES[st].dot}`} />
                {CELL_STYLES[st].label}
              </span>
            ),
          )}
        </div>
      </div>

      {matrix.repos.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/[0.08] hatch-track p-8 text-center text-xs font-mono text-zinc-500">
          No repositories registered in Fleet yet. Register a repository on the Fleet page to
          populate the matrix.
        </div>
      ) : (
        <div className="overflow-x-auto obsidian-scroll">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.07] text-zinc-400">
                <th className="py-2.5 pr-4 font-mono uppercase tracking-wider text-[10px]">
                  Agent Bot
                </th>
                {matrix.repos.map((repo) => (
                  <th key={repo.id} className="px-2 py-2.5 font-medium min-w-[150px]">
                    <div
                      className={`font-mono text-zinc-100 truncate ${
                        matrix.repos.length > 2 ? "max-w-[260px]" : ""
                      }`}
                      title={repo.slug}
                    >
                      {repo.slug}
                    </div>
                    <div className="mt-1">
                      <CategoryBadge category={repo.category} />
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {matrix.bots.map((bot) => (
                <tr key={bot.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    <div className="flex items-center gap-2.5">
                      <BotAvatar name={bot.name} size="sm" />
                      <div>
                        <div className="font-semibold text-zinc-100">{bot.name}</div>
                        <div className="text-[11px] font-mono text-zinc-500">
                          {ROLE_LABELS[bot.role]}
                        </div>
                      </div>
                    </div>
                  </td>
                  {matrix.repos.map((repo) => {
                    const cell = cellMap.get(`${bot.id}::${repo.id}`);
                    const status: MatrixCellStatus = cell?.status ?? "idle";
                    const count = cell?.count ?? 0;
                    const style = CELL_STYLES[status];
                    const isSelected =
                      selectedCell?.botId === bot.id && selectedCell?.repoId === repo.id;

                    return (
                      <td key={repo.id} className="px-2 py-2">
                        <button
                          type="button"
                          data-testid={`matrix-cell-${bot.id}-${repo.id}`}
                          aria-label={`${bot.name} on ${repo.slug}: ${style.label} (${count} events)`}
                          onClick={() =>
                            setSelectedCell(isSelected ? null : { botId: bot.id, repoId: repo.id })
                          }
                          className={`w-full rounded-xl border px-3 py-2 text-left transition-all ${
                            style.badge
                          } ${isSelected ? "ring-2 ring-[#9B8CFF]/75" : ""}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                              <span className={`h-2 w-2 rounded-full ${style.dot}`} />
                              {style.label}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums opacity-80">
                              {count}
                            </span>
                          </div>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selectedCell && selectedBot && selectedRepo && (
        <div
          data-testid="matrix-cell-inspector"
          className="rounded-2xl border border-[#9B8CFF]/35 bg-[#0B0C10]/95 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-mono text-[#DDD7FF]">
              <span className="font-semibold text-white">{selectedBot.name}</span> on{" "}
              <span className="font-semibold text-white">{selectedRepo.slug}</span> -{" "}
              {selectedCellData ? CELL_STYLES[selectedCellData.status].label : "Idle"} (
              {selectedCellData?.count ?? 0} events, last:{" "}
              {formatTimestamp(selectedCellData?.lastEventAt ?? null)})
            </div>
            <button
              type="button"
              onClick={() => setSelectedCell(null)}
              aria-label="Close cell inspector"
              className="rounded-full p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {matchingEvents.length === 0 ? (
            <p className="text-xs text-zinc-400">
              No recent activity events recorded for this bot and repository pair.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-44 overflow-y-auto obsidian-scroll pr-1">
              {matchingEvents.slice(0, 6).map((evt) => (
                <li
                  key={evt.id}
                  className="rounded-xl border border-white/[0.06] bg-[#13151B] px-3 py-2 text-xs flex items-start justify-between gap-3"
                >
                  <div>
                    <span className="font-mono text-[11px] text-[#B8ACFF] mr-2">
                      [{evt.eventType}]
                    </span>
                    <span className="text-zinc-200">{evt.message}</span>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                    {formatTimestamp(evt.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
