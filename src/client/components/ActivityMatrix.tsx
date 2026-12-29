import { X } from "lucide-react";
import { useState } from "react";
import type { MatrixCellStatus, OverviewMatrix } from "../../shared/api.js";
import type { ActivityEvent } from "../../shared/types.js";
import { CategoryBadge, formatTimestamp, ROLE_LABELS } from "./Layout.js";

interface ActivityMatrixProps {
  matrix: OverviewMatrix;
  recentEvents: ActivityEvent[];
}

const CELL_STYLES: Record<MatrixCellStatus, { badge: string; dot: string; label: string }> = {
  idle: {
    badge: "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700",
    dot: "bg-slate-600",
    label: "Idle",
  },
  running: {
    badge: "border-cyan-500/50 bg-cyan-500/15 text-cyan-200 hover:border-cyan-400",
    dot: "bg-cyan-400 animate-pulse",
    label: "Running",
  },
  done: {
    badge: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400",
    dot: "bg-emerald-400",
    label: "Done",
  },
  waiting: {
    badge: "border-amber-500/45 bg-amber-500/15 text-amber-200 hover:border-amber-400",
    dot: "bg-amber-400",
    label: "Waiting",
  },
  blocked: {
    badge: "border-orange-500/50 bg-orange-500/15 text-orange-200 hover:border-orange-400",
    dot: "bg-orange-400",
    label: "Blocked",
  },
  error: {
    badge: "border-rose-500/50 bg-rose-500/15 text-rose-200 hover:border-rose-400",
    dot: "bg-rose-400",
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
    <section
      data-testid="activity-matrix"
      className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Activity Overview Matrix (Bots x Repositories)
          </h3>
          <p className="text-xs text-slate-400">
            Click any cell to inspect latest bot-repository telemetry and policy events
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300">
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
        <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs font-mono text-slate-500">
          No repositories registered in Fleet yet. Register a repository on the Fleet page to
          populate the matrix.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 pr-4 font-mono uppercase tracking-wider text-[11px]">
                  Agent Bot
                </th>
                {matrix.repos.map((repo) => (
                  <th key={repo.id} className="px-2 py-2 font-medium min-w-[140px]">
                    <div
                      className="font-mono text-slate-200 truncate max-w-[180px]"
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
            <tbody className="divide-y divide-slate-800/70">
              {matrix.bots.map((bot) => (
                <tr key={bot.id} className="hover:bg-slate-950/40">
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    <div className="font-semibold text-slate-100">{bot.name}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {ROLE_LABELS[bot.role]}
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
                          className={`w-full rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                            style.badge
                          } ${isSelected ? "ring-2 ring-cyan-400/70" : ""}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                              <span className={`h-2 w-2 rounded-full ${style.dot}`} />
                              {style.label}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums opacity-85">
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
          className="rounded-lg border border-cyan-500/40 bg-slate-950/90 p-3 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-mono text-cyan-200">
              <span className="font-semibold">{selectedBot.name}</span> on{" "}
              <span className="font-semibold">{selectedRepo.slug}</span> -{" "}
              {selectedCellData ? CELL_STYLES[selectedCellData.status].label : "Idle"} (
              {selectedCellData?.count ?? 0} events, last:{" "}
              {formatTimestamp(selectedCellData?.lastEventAt ?? null)})
            </div>
            <button
              type="button"
              onClick={() => setSelectedCell(null)}
              aria-label="Close cell inspector"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {matchingEvents.length === 0 ? (
            <p className="text-xs text-slate-400">
              No recent activity events recorded for this bot and repository pair.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-40 overflow-y-auto">
              {matchingEvents.slice(0, 6).map((evt) => (
                <li
                  key={evt.id}
                  className="rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs flex items-start justify-between gap-3"
                >
                  <div>
                    <span className="font-mono text-[11px] text-cyan-300 mr-2">
                      [{evt.eventType}]
                    </span>
                    <span className="text-slate-200">{evt.message}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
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
