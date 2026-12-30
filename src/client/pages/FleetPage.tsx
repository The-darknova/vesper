import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Plus,
  RefreshCw,
  SearchCheck,
  Shield,
  Trash2,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AttributionRule, RepoCategory, Repository } from "../../shared/types.js";
import { ATTRIBUTION_LABELS, CategoryBadge, formatTimestamp } from "../components/Layout.js";
import { apiClient } from "../lib/api-client.js";

interface FleetPageProps {
  refreshSignal: number;
  onMutated: () => void;
}

const CATEGORY_RULE_CARDS: Array<{
  category: RepoCategory;
  title: string;
  barColor: string;
  rules: string[];
}> = [
  {
    category: "maintainer",
    title: "Maintainer",
    barColor: "bg-sky-400",
    rules: [
      "Triage issues, assign labels/owners, and reply to community discussions.",
      "Review PRs with code checks, E2E verification, and merge conflict inspection.",
      "Validated passing PRs can execute safe_validated_merge; failing PRs queue rejection with detailed failure notes.",
    ],
  },
  {
    category: "collaborator",
    title: "Collaborator",
    barColor: "bg-[#9B8CFF]",
    rules: [
      "Inspect repository guidelines, claim issues, implement changes, and open PRs.",
      "Iterate on maintainer review feedback and request re-review until merged.",
      "Run real E2E verification against real data and file evidence-backed issues when defects surface.",
    ],
  },
  {
    category: "contributor",
    title: "Open Source Contributor",
    barColor: "bg-amber-400",
    rules: [
      "HARD GUARD: Never checkout branches or start implementation until guidelines are inspected.",
      "HARD GUARD: Attribution or claim approval must be verified per repo rule before open_pr execution.",
      "Iterates cleanly on maintainer comments and change requests once a PR is open.",
    ],
  },
];

export function FleetPage({ refreshSignal, onMutated }: FleetPageProps) {
  const [repos, setRepos] = useState<Repository[]>([]);
  const [reposDir, setReposDir] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyRepoIds, setBusyRepoIds] = useState<Set<string>>(() => new Set());
  const loadControllerRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const [url, setUrl] = useState("");
  const [category, setCategory] = useState<RepoCategory>("maintainer");
  const [attributionRule, setAttributionRule] = useState<AttributionRule>("require_claim_comment");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [enabled, setEnabled] = useState(true);
  const [cloneNow, setCloneNow] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadRepos = useCallback(async () => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setRefreshing(true);

    try {
      setError(null);
      const [data, health] = await Promise.all([
        apiClient.listRepos(controller.signal),
        apiClient.getHealth(controller.signal).catch(() => null),
      ]);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setRepos(data);
      if (health?.reposDir) {
        setReposDir(health.reposDir);
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load repositories.");
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      loadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (refreshSignal >= 0) {
      void loadRepos();
    }
  }, [loadRepos, refreshSignal]);

  const handleRegister = async (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim()) {
      setError("Repository URL or local git path is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiClient.createRepo({
        url: url.trim(),
        category,
        attributionRule,
        defaultBranch: defaultBranch.trim() || "main",
        enabled,
        cloneNow,
      });
      setUrl("");
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to register repository.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateRepo = async (
    repoId: string,
    patch: Partial<Pick<Repository, "category" | "attributionRule" | "enabled">>,
  ) => {
    setBusyRepoIds((prev) => new Set(prev).add(repoId));
    setError(null);
    try {
      await apiClient.updateRepo(repoId, patch);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update repository.");
    } finally {
      setBusyRepoIds((prev) => {
        const next = new Set(prev);
        next.delete(repoId);
        return next;
      });
    }
  };

  const handleInspectGuidelines = async (repoId: string) => {
    setBusyRepoIds((prev) => new Set(prev).add(repoId));
    setError(null);
    try {
      await apiClient.inspectRepoGuidelines(repoId);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect guidelines.");
    } finally {
      setBusyRepoIds((prev) => {
        const next = new Set(prev);
        next.delete(repoId);
        return next;
      });
    }
  };

  const handleDeleteRepo = async (repoId: string) => {
    setBusyRepoIds((prev) => new Set(prev).add(repoId));
    setError(null);
    try {
      await apiClient.deleteRepo(repoId);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete repository.");
    } finally {
      setBusyRepoIds((prev) => {
        const next = new Set(prev);
        next.delete(repoId);
        return next;
      });
    }
  };

  return (
    <div data-testid="fleet-page" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Repository Fleet & Policy Rules
          </h1>
          <p className="mt-0.5 text-sm text-zinc-400">
            Register repositories under Maintainer, Collaborator, or Open Source Contributor
            governance
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRepos()}
          className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-[#14161C] px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-[#1C1F28] transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
          Refresh Fleet
        </button>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="fleet-error-banner"
          className="rounded-2xl border border-rose-400/35 bg-rose-950/40 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
          <span>{error}</span>
        </div>
      )}

      {/* Category Governance Cards */}
      <section
        aria-label="Category Governance Rules"
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
      >
        {CATEGORY_RULE_CARDS.map((card) => (
          <div
            key={card.category}
            data-testid={`category-rule-card-${card.category}`}
            className="rounded-3xl bento-card p-5 space-y-3"
          >
            <div className={`h-1 w-10 rounded-full ${card.barColor}`} />
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-white">{card.title}</h2>
              <CategoryBadge category={card.category} />
            </div>
            <ul className="space-y-2 text-xs text-zinc-300">
              {card.rules.map((rule) => (
                <li key={rule} className="flex items-start gap-2">
                  <Shield className="h-3.5 w-3.5 shrink-0 text-zinc-500 mt-0.5" />
                  <span className="leading-relaxed">{rule}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {/* Register Repository Form */}
      <section className="rounded-3xl bento-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">Register Repository</h2>
            <p className="text-xs text-zinc-400">
              Connect a GitHub HTTPS/SSH URL or local bare git repository path
            </p>
          </div>
          {reposDir && (
            <div
              data-testid="fleet-repos-dir"
              className="rounded-full border border-white/10 bg-[#0B0C10] px-3 py-1 text-[11px] font-mono text-zinc-300 max-w-full truncate"
              title={reposDir}
            >
              Default Repos Folder: <span className="text-[#CFC7FF]">{reposDir}</span>
            </div>
          )}
        </div>
        <form
          onSubmit={(e) => void handleRegister(e)}
          data-testid="register-repo-form"
          className="space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label
                htmlFor="repo-url-input"
                className="block text-[11px] font-mono text-zinc-400 mb-1.5"
              >
                Repository URL or Local Git Path
              </label>
              <input
                id="repo-url-input"
                data-testid="repo-url-input"
                type="text"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/org/repo or /path/to/org/repo.git"
                className="w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="repo-category-select"
                className="block text-[11px] font-mono text-zinc-400 mb-1.5"
              >
                Category
              </label>
              <select
                id="repo-category-select"
                data-testid="repo-category-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as RepoCategory)}
                className="w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
              >
                <option value="maintainer">Maintainer</option>
                <option value="collaborator">Collaborator</option>
                <option value="contributor">Open Source Contributor</option>
              </select>
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="repo-attribution-select"
                className="block text-[11px] font-mono text-zinc-400 mb-1.5"
              >
                Attribution Rule
              </label>
              <select
                id="repo-attribution-select"
                data-testid="repo-attribution-select"
                value={attributionRule}
                onChange={(e) => setAttributionRule(e.target.value as AttributionRule)}
                className="w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
              >
                <option value="require_claim_comment">Claim Comment Required</option>
                <option value="auto_assign">Auto Assign</option>
                <option value="require_maintainer_approval">Maintainer Approval Required</option>
                <option value="none">No Attribution Gate</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="repo-branch-input"
                className="block text-[11px] font-mono text-zinc-400 mb-1.5"
              >
                Default Branch
              </label>
              <input
                id="repo-branch-input"
                data-testid="repo-branch-input"
                type="text"
                value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)}
                placeholder="main"
                className="w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3.5 text-xs font-mono text-zinc-200 focus:border-[#9B8CFF] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-5">
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="repo-enabled-checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0C10]"
                />
                Enabled
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="repo-clone-now-checkbox"
                  checked={cloneNow}
                  onChange={(e) => setCloneNow(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0C10]"
                />
                Clone remote repository immediately into Default Repos Folder
              </label>
            </div>

            <button
              type="submit"
              data-testid="register-repo-submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-5 h-10 text-xs font-semibold text-[#090A0D] hover:bg-zinc-200 transition-colors disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {submitting ? "Adding..." : "Register"}
            </button>
          </div>
        </form>
      </section>

      {/* Registered Repositories List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-semibold text-white">
            Registered Repositories ({repos.length})
          </h2>
        </div>

        {repos.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/[0.08] hatch-track p-10 text-center text-sm text-zinc-500">
            No repositories registered yet. Use the form above to add a Maintainer, Collaborator, or
            Open Source Contributor repository.
          </div>
        ) : (
          <div className="space-y-3">
            {repos.map((repo) => {
              const isBusy = busyRepoIds.has(repo.id);
              const slug = `${repo.owner}/${repo.name}`;
              const hasGuidelines = repo.guidelinesSummary.trim().length > 0;
              const isCloneMissing = repo.guidelinesSummary.includes(
                "Local repository clone not present",
              );

              return (
                <article
                  key={repo.id}
                  data-testid={`repo-card-${slug}`}
                  className="rounded-3xl bento-card p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="h-8 w-8 rounded-xl bg-[#9B8CFF]/12 border border-[#9B8CFF]/25 flex items-center justify-center text-[#CFC7FF] shrink-0">
                          <FolderGit2 className="h-4 w-4" />
                        </span>
                        <span className="font-mono text-sm font-bold text-white">{slug}</span>
                        <CategoryBadge category={repo.category} />
                        <span className="inline-flex items-center rounded-full border border-white/10 bg-[#0B0C10] px-2.5 py-0.5 text-[11px] font-mono text-zinc-300">
                          {ATTRIBUTION_LABELS[repo.attributionRule]}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-mono ${
                            repo.enabled
                              ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                              : "border-white/10 bg-white/[0.04] text-zinc-400"
                          }`}
                        >
                          {repo.enabled ? "Enabled" : "Paused"}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-zinc-500 break-all pl-10">
                        {repo.url}
                      </div>
                      {repo.localPath && (
                        <div className="text-[11px] font-mono text-zinc-600 break-all pl-10">
                          Checkout: {repo.localPath}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`inspect-guidelines-btn-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleInspectGuidelines(repo.id)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/12 px-3 py-1.5 text-xs font-medium text-[#DDD7FF] hover:bg-[#9B8CFF]/20 transition-colors disabled:opacity-50"
                      >
                        <SearchCheck className="h-3.5 w-3.5" />
                        Re-inspect Guidelines
                      </button>
                      <button
                        type="button"
                        data-testid={`toggle-repo-enabled-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleUpdateRepo(repo.id, { enabled: !repo.enabled })}
                        className="rounded-full border border-white/12 bg-[#0B0C10] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] transition-colors disabled:opacity-50"
                      >
                        {repo.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        data-testid={`delete-repo-btn-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleDeleteRepo(repo.id)}
                        aria-label={`Delete ${slug}`}
                        className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-400/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-400/20 transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-3 border-t border-white/[0.06] items-start">
                    <div className="lg:col-span-3">
                      <label
                        htmlFor={`edit-repo-category-${repo.id}`}
                        className="block text-[10px] font-mono uppercase tracking-wider text-zinc-500 mb-1.5"
                      >
                        Category Policy
                      </label>
                      <select
                        id={`edit-repo-category-${repo.id}`}
                        aria-label={`Category for ${slug}`}
                        data-testid={`edit-repo-category-${slug}`}
                        value={repo.category}
                        disabled={isBusy}
                        onChange={(e) =>
                          void handleUpdateRepo(repo.id, {
                            category: e.target.value as RepoCategory,
                          })
                        }
                        className="w-full rounded-xl border border-white/10 bg-[#0B0C10] px-3 py-2 text-xs text-zinc-200 focus:border-[#9B8CFF] focus:outline-none"
                      >
                        <option value="maintainer">Maintainer</option>
                        <option value="collaborator">Collaborator</option>
                        <option value="contributor">Open Source Contributor</option>
                      </select>
                    </div>

                    <div className="lg:col-span-3">
                      <label
                        htmlFor={`edit-repo-attribution-${repo.id}`}
                        className="block text-[10px] font-mono uppercase tracking-wider text-zinc-500 mb-1.5"
                      >
                        Attribution Rule
                      </label>
                      <select
                        id={`edit-repo-attribution-${repo.id}`}
                        aria-label={`Attribution rule for ${slug}`}
                        data-testid={`edit-repo-attribution-${slug}`}
                        value={repo.attributionRule}
                        disabled={isBusy}
                        onChange={(e) =>
                          void handleUpdateRepo(repo.id, {
                            attributionRule: e.target.value as AttributionRule,
                          })
                        }
                        className="w-full rounded-xl border border-white/10 bg-[#0B0C10] px-3 py-2 text-xs text-zinc-200 focus:border-[#9B8CFF] focus:outline-none"
                      >
                        <option value="require_claim_comment">Claim Comment Required</option>
                        <option value="auto_assign">Auto Assign</option>
                        <option value="require_maintainer_approval">
                          Maintainer Approval Required
                        </option>
                        <option value="none">No Attribution Gate</option>
                      </select>
                    </div>

                    <div className="lg:col-span-6 rounded-2xl border border-white/[0.06] bg-[#0B0C10] p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-200">
                          {hasGuidelines && !isCloneMissing ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                          )}
                          Guidelines:{" "}
                          {!hasGuidelines
                            ? "Pending inspection"
                            : isCloneMissing
                              ? "Pending local clone"
                              : "Inspected"}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          Last scan: {formatTimestamp(repo.lastScannedAt)}
                        </span>
                      </div>
                      <p className="text-zinc-300 leading-relaxed">
                        {hasGuidelines
                          ? repo.guidelinesSummary
                          : "No guidelines summary captured yet. Click Re-inspect Guidelines to check CONTRIBUTING.md, AGENTS.md, and PR templates."}
                      </p>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
