import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SearchCheck,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type {
  AttributionRule,
  CategoryPolicyConfig,
  RepoCategory,
  Repository,
} from "../../shared/types.js";
import { ATTRIBUTION_LABELS, CategoryBadge, formatTimestamp } from "../components/Layout.js";
import { apiClient } from "../lib/api-client.js";

interface FleetPageProps {
  refreshSignal: number;
  onMutated: () => void;
}

const CATEGORY_BAR_COLORS: Record<RepoCategory, string> = {
  maintainer: "bg-sky-400",
  collaborator: "bg-[#9B8CFF]",
  contributor: "bg-amber-400",
};

export function FleetPage({ refreshSignal, onMutated }: FleetPageProps) {
  const [repos, setRepos] = useState<Repository[]>([]);
  const [categoryPolicies, setCategoryPolicies] = useState<CategoryPolicyConfig[]>([]);
  const [reposDir, setReposDir] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyRepoIds, setBusyRepoIds] = useState<Set<string>>(() => new Set());
  const [inspectingAll, setInspectingAll] = useState(false);
  const [editingCategory, setEditingCategory] = useState<RepoCategory | null>(null);
  const [draftInstructions, setDraftInstructions] = useState<Array<{ id: string; text: string }>>(
    [],
  );
  const nextDraftIdRef = useRef(0);
  const [newInstruction, setNewInstruction] = useState("");
  const [savingPolicy, setSavingPolicy] = useState(false);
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
      const [data, policies, health] = await Promise.all([
        apiClient.listRepos(controller.signal),
        apiClient.listCategoryPolicies(controller.signal),
        apiClient.getHealth(controller.signal).catch(() => null),
      ]);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setRepos(data);
      setCategoryPolicies(policies);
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
    setNotice(null);
    try {
      const updated = await apiClient.inspectRepoGuidelines(repoId);
      setNotice(
        `Re-inspected ${updated.owner}/${updated.name}: ${updated.guidelinesSummary || "No guideline files found."}`,
      );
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

  const handleInspectAllGuidelines = async () => {
    setInspectingAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.inspectAllRepoGuidelines();
      setNotice(
        `Re-inspected ${res.total} repository guideline(s): ${res.inspected} inspected, ${res.failed} failed.`,
      );
      await loadRepos();
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to bulk re-inspect guidelines.");
    } finally {
      setInspectingAll(false);
    }
  };

  const handleStartEditPolicy = (policy: CategoryPolicyConfig) => {
    setEditingCategory(policy.category);
    setDraftInstructions(
      policy.instructions.map((text) => {
        nextDraftIdRef.current += 1;
        return { id: `d-${nextDraftIdRef.current}`, text };
      }),
    );
    setNewInstruction("");
    setError(null);
  };

  const handleCancelEditPolicy = () => {
    setEditingCategory(null);
    setDraftInstructions([]);
    setNewInstruction("");
  };

  const handleAddInstruction = () => {
    const trimmed = newInstruction.trim();
    if (!trimmed) return;
    nextDraftIdRef.current += 1;
    setDraftInstructions((prev) => [...prev, { id: `d-${nextDraftIdRef.current}`, text: trimmed }]);
    setNewInstruction("");
  };

  const handleSavePolicy = async (cat: RepoCategory) => {
    const pending = newInstruction.trim();
    const cleaned = [...draftInstructions.map((item) => item.text), ...(pending ? [pending] : [])]
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiClient.updateCategoryPolicy(cat, { instructions: cleaned });
      setCategoryPolicies((prev) =>
        prev.map((p) => (p.category === updated.category ? updated : p)),
      );
      setEditingCategory(null);
      setDraftInstructions([]);
      setNewInstruction("");
      setNotice(
        `Saved ${updated.title} category instructions (${updated.instructions.length} rule(s)).`,
      );
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save category instructions.");
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleResetPolicy = async (cat: RepoCategory) => {
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiClient.resetCategoryPolicy(cat);
      setCategoryPolicies((prev) =>
        prev.map((p) => (p.category === updated.category ? updated : p)),
      );
      setEditingCategory(null);
      setDraftInstructions([]);
      setNewInstruction("");
      setNotice(`Reset ${updated.title} category instructions to defaults.`);
      onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset category instructions.");
    } finally {
      setSavingPolicy(false);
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
    <div data-testid="fleet-page" className="space-y-6">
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
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="inspect-all-guidelines-btn"
            disabled={inspectingAll || repos.length === 0}
            onClick={() => void handleInspectAllGuidelines()}
            className="inline-flex items-center gap-2 rounded-full border border-[#9B8CFF]/35 bg-[#9B8CFF]/12 px-4 py-2 text-xs font-medium text-[#DDD7FF] hover:bg-[#9B8CFF]/22 transition-colors disabled:opacity-50"
          >
            <SearchCheck className={`h-3.5 w-3.5 ${inspectingAll ? "animate-pulse" : ""}`} />
            {inspectingAll ? "Re-inspecting All..." : "Re-inspect All Guidelines"}
          </button>
          <button
            type="button"
            onClick={() => void loadRepos()}
            className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-[#14161C] px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-[#1C1F28] transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? "animate-spin" : ""}`} />
            Refresh Fleet
          </button>
        </div>
      </div>

      {notice && (
        <div
          data-testid="fleet-notice-banner"
          className="rounded-2xl border border-emerald-400/30 bg-emerald-950/35 px-4 py-3 text-sm text-emerald-100 flex items-center justify-between gap-2.5"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
            <span className="truncate" title={notice}>
              {notice}
            </span>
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

      {/* Category Governance Cards (Editable, Persisted in SQLite) */}
      <section
        aria-label="Category Governance Rules"
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
      >
        {categoryPolicies.map((card) => {
          const isEditing = editingCategory === card.category;
          const barColor = CATEGORY_BAR_COLORS[card.category] ?? "bg-sky-400";
          return (
            <div
              key={card.category}
              data-testid={`category-rule-card-${card.category}`}
              className="rounded-3xl bento-card p-5 sm:p-6 space-y-3 flex flex-col"
            >
              <div className={`h-1 w-10 rounded-full ${barColor}`} />
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-white">{card.title}</h2>
                <div className="flex items-center gap-1.5">
                  <CategoryBadge category={card.category} />
                  {!isEditing && (
                    <button
                      type="button"
                      data-testid={`edit-category-policy-${card.category}`}
                      onClick={() => handleStartEditPolicy(card)}
                      className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#0B0C10] px-2.5 py-1 text-[10px] font-medium text-zinc-300 hover:text-white hover:border-[#9B8CFF]/50 transition-colors"
                    >
                      <Pencil className="h-3 w-3" />
                      Edit
                    </button>
                  )}
                </div>
              </div>

              {isEditing ? (
                <div className="space-y-2.5 flex-1 flex flex-col">
                  <div className="space-y-2">
                    {draftInstructions.map((item, idx) => (
                      <div key={item.id} className="flex items-start gap-1.5">
                        <textarea
                          rows={2}
                          value={item.text}
                          aria-label={`${card.title} instruction ${idx + 1}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftInstructions((prev) =>
                              prev.map((entry) =>
                                entry.id === item.id ? { ...entry, text: val } : entry,
                              ),
                            );
                          }}
                          className="flex-1 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Remove instruction ${idx + 1}`}
                          onClick={() =>
                            setDraftInstructions((prev) =>
                              prev.filter((entry) => entry.id !== item.id),
                            )
                          }
                          className="rounded-lg border border-rose-400/30 bg-rose-400/10 p-1.5 text-rose-200 hover:bg-rose-400/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      data-testid={`new-category-instruction-${card.category}`}
                      value={newInstruction}
                      onChange={(e) => setNewInstruction(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddInstruction();
                        }
                      }}
                      placeholder="Add instruction..."
                      className="flex-1 rounded-xl border border-white/10 bg-[#0B0C10] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#9B8CFF] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid={`add-category-instruction-${card.category}`}
                      onClick={handleAddInstruction}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/12 bg-[#14161C] px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-white/10"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06] mt-auto">
                    <button
                      type="button"
                      data-testid={`reset-category-policy-${card.category}`}
                      disabled={savingPolicy}
                      onClick={() => void handleResetPolicy(card.category)}
                      className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#0B0C10] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset
                    </button>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCancelEditPolicy}
                        className="rounded-full border border-white/12 px-3 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid={`save-category-policy-${card.category}`}
                        disabled={savingPolicy}
                        onClick={() => void handleSavePolicy(card.category)}
                        className="inline-flex items-center gap-1 rounded-full bg-[#9B8CFF] px-3 py-1 text-[11px] font-semibold text-[#090A0D] hover:bg-[#B2A6FF] disabled:opacity-50"
                      >
                        <Save className="h-3 w-3" />
                        Save
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <ul className="space-y-2 text-xs text-zinc-300 flex-1">
                  {card.instructions.length === 0 ? (
                    <li className="text-zinc-500 italic">No instructions configured.</li>
                  ) : (
                    card.instructions.map((rule) => (
                      <li key={rule} className="flex items-start gap-2">
                        <Shield className="h-3.5 w-3.5 shrink-0 text-zinc-500 mt-0.5" />
                        <span className="leading-relaxed">{rule}</span>
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>
          );
        })}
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
                className="vesper-select w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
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
                className="vesper-select w-full h-10 rounded-xl border border-white/10 bg-[#0B0C10] px-3 text-sm text-zinc-100 focus:border-[#9B8CFF] focus:outline-none"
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
                  className="rounded-3xl bento-card p-5 sm:p-6 space-y-4"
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
                        className="vesper-select w-full rounded-xl border border-white/10 bg-[#0B0C10] px-3 py-2 text-xs text-zinc-200 focus:border-[#9B8CFF] focus:outline-none"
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
                        className="vesper-select w-full rounded-xl border border-white/10 bg-[#0B0C10] px-3 py-2 text-xs text-zinc-200 focus:border-[#9B8CFF] focus:outline-none"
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
