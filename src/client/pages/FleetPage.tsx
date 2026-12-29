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
import { type FormEvent, useCallback, useEffect, useState } from "react";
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
  accent: string;
  rules: string[];
}> = [
  {
    category: "maintainer",
    title: "Maintainer",
    accent: "border-cyan-500/40 bg-cyan-500/5",
    rules: [
      "Triage issues, assign labels/owners, and reply to community discussions.",
      "Review PRs with code checks, E2E verification, and merge conflict inspection.",
      "Validated passing PRs can execute safe_validated_merge; failing PRs queue rejection with detailed failure notes.",
    ],
  },
  {
    category: "collaborator",
    title: "Collaborator",
    accent: "border-indigo-500/40 bg-indigo-500/5",
    rules: [
      "Inspect repository guidelines, claim issues, implement changes, and open PRs.",
      "Iterate on maintainer review feedback and request re-review until merged.",
      "Run real E2E verification against real data and file evidence-backed issues when defects surface.",
    ],
  },
  {
    category: "contributor",
    title: "Open Source Contributor",
    accent: "border-amber-500/40 bg-amber-500/5",
    rules: [
      "HARD GUARD: Never checkout branches or start implementation until guidelines are inspected.",
      "HARD GUARD: Attribution or claim approval must be verified per repo rule before open_pr execution.",
      "Iterates cleanly on maintainer comments and change requests once a PR is open.",
    ],
  },
];

export function FleetPage({ refreshSignal, onMutated }: FleetPageProps) {
  const [repos, setRepos] = useState<Repository[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyRepoId, setBusyRepoId] = useState<string | null>(null);

  // Registration form state
  const [url, setUrl] = useState("");
  const [category, setCategory] = useState<RepoCategory>("maintainer");
  const [attributionRule, setAttributionRule] = useState<AttributionRule>("require_claim_comment");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadRepos = useCallback(async () => {
    try {
      setError(null);
      const data = await apiClient.listRepos();
      setRepos(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load repositories.");
    } finally {
      setLoading(false);
    }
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
    setBusyRepoId(repoId);
    setError(null);
    try {
      await apiClient.updateRepo(repoId, patch);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update repository.");
    } finally {
      setBusyRepoId(null);
    }
  };

  const handleInspectGuidelines = async (repoId: string) => {
    setBusyRepoId(repoId);
    setError(null);
    try {
      await apiClient.inspectRepoGuidelines(repoId);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect guidelines.");
    } finally {
      setBusyRepoId(null);
    }
  };

  const handleDeleteRepo = async (repoId: string) => {
    setBusyRepoId(repoId);
    setError(null);
    try {
      await apiClient.deleteRepo(repoId);
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete repository.");
    } finally {
      setBusyRepoId(null);
    }
  };

  return (
    <div data-testid="fleet-page" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-100">
            Repository Fleet & Category Policy Rules
          </h1>
          <p className="text-sm text-slate-400">
            Register repositories under Maintainer, Collaborator, or Open Source Contributor
            governance
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadRepos()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh Fleet
        </button>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="fleet-error-banner"
          className="rounded-lg border border-rose-500/50 bg-rose-950/60 px-4 py-3 text-sm text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Category Rules Reference Cards */}
      <section
        aria-label="Category Governance Rules"
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
      >
        {CATEGORY_RULE_CARDS.map((card) => (
          <div
            key={card.category}
            data-testid={`category-rule-card-${card.category}`}
            className={`rounded-xl border p-4 space-y-2.5 ${card.accent}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-100">{card.title}</h2>
              <CategoryBadge category={card.category} />
            </div>
            <ul className="space-y-1.5 text-xs text-slate-300">
              {card.rules.map((rule) => (
                <li key={rule} className="flex items-start gap-2">
                  <Shield className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
                  <span>{rule}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {/* Register Repository Form */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
        <h2 className="text-sm font-semibold text-slate-100 mb-3">Register Repository</h2>
        <form
          onSubmit={(e) => void handleRegister(e)}
          data-testid="register-repo-form"
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
        >
          <div className="md:col-span-5">
            <label htmlFor="repo-url-input" className="block text-xs font-mono text-slate-400 mb-1">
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
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="repo-category-select"
              className="block text-xs font-mono text-slate-400 mb-1"
            >
              Category
            </label>
            <select
              id="repo-category-select"
              data-testid="repo-category-select"
              value={category}
              onChange={(e) => setCategory(e.target.value as RepoCategory)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              <option value="maintainer">Maintainer</option>
              <option value="collaborator">Collaborator</option>
              <option value="contributor">Open Source Contributor</option>
            </select>
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="repo-attribution-select"
              className="block text-xs font-mono text-slate-400 mb-1"
            >
              Attribution Rule
            </label>
            <select
              id="repo-attribution-select"
              data-testid="repo-attribution-select"
              value={attributionRule}
              onChange={(e) => setAttributionRule(e.target.value as AttributionRule)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              <option value="require_claim_comment">Claim Comment Required</option>
              <option value="auto_assign">Auto Assign</option>
              <option value="require_maintainer_approval">Maintainer Approval Required</option>
              <option value="none">No Attribution Gate</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center gap-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                data-testid="repo-enabled-checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-cyan-500"
              />
              Enabled
            </label>
            <button
              type="submit"
              data-testid="register-repo-submit"
              disabled={submitting}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {submitting ? "Adding..." : "Register"}
            </button>
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="repo-branch-input"
              className="block text-xs font-mono text-slate-400 mb-1"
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
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </form>
      </section>

      {/* Registered Repositories List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Registered Repositories ({repos.length})
          </h2>
        </div>

        {repos.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
            No repositories registered yet. Use the form above to add a Maintainer, Collaborator, or
            Open Source Contributor repository.
          </div>
        ) : (
          <div className="space-y-3">
            {repos.map((repo) => {
              const isBusy = busyRepoId === repo.id;
              const slug = `${repo.owner}/${repo.name}`;
              const hasGuidelines = repo.guidelinesSummary.trim().length > 0;

              return (
                <article
                  key={repo.id}
                  data-testid={`repo-card-${slug}`}
                  className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <FolderGit2 className="h-4 w-4 text-cyan-400 shrink-0" />
                        <span className="font-mono text-sm font-bold text-slate-100">{slug}</span>
                        <CategoryBadge category={repo.category} />
                        <span className="inline-flex items-center rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs font-mono text-slate-300">
                          {ATTRIBUTION_LABELS[repo.attributionRule]}
                        </span>
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-mono ${
                            repo.enabled
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                              : "border-slate-700 bg-slate-950 text-slate-400"
                          }`}
                        >
                          {repo.enabled ? "Enabled" : "Paused"}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-slate-400 break-all">{repo.url}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid={`inspect-guidelines-btn-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleInspectGuidelines(repo.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        <SearchCheck className="h-3.5 w-3.5" />
                        Re-inspect Guidelines
                      </button>
                      <button
                        type="button"
                        data-testid={`toggle-repo-enabled-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleUpdateRepo(repo.id, { enabled: !repo.enabled })}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                      >
                        {repo.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        data-testid={`delete-repo-btn-${slug}`}
                        disabled={isBusy}
                        onClick={() => void handleDeleteRepo(repo.id)}
                        aria-label={`Delete ${slug}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Inline Controls & Guidelines Status */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-2 border-t border-slate-800/80 items-start">
                    <div className="lg:col-span-3">
                      <label
                        htmlFor={`edit-repo-category-${repo.id}`}
                        className="block text-[11px] font-mono text-slate-400 mb-1"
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
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value="maintainer">Maintainer</option>
                        <option value="collaborator">Collaborator</option>
                        <option value="contributor">Open Source Contributor</option>
                      </select>
                    </div>

                    <div className="lg:col-span-3">
                      <label
                        htmlFor={`edit-repo-attribution-${repo.id}`}
                        className="block text-[11px] font-mono text-slate-400 mb-1"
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
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value="require_claim_comment">Claim Comment Required</option>
                        <option value="auto_assign">Auto Assign</option>
                        <option value="require_maintainer_approval">
                          Maintainer Approval Required
                        </option>
                        <option value="none">No Attribution Gate</option>
                      </select>
                    </div>

                    <div className="lg:col-span-6 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
                          {hasGuidelines ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                          )}
                          Guidelines Status: {hasGuidelines ? "Inspected" : "Pending inspection"}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          Last scan: {formatTimestamp(repo.lastScannedAt)}
                        </span>
                      </div>
                      <p className="text-slate-300 leading-relaxed">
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
