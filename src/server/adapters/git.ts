import fs from "node:fs/promises";
import path from "node:path";
import type {
  GitAdapter,
  GitCheckResult,
  GitCloneResult,
  GitCommitPushResult,
  GitConflictResult,
  SubprocessRunner,
} from "../../shared/contracts.js";
import { validateBranchName } from "../../shared/validation.js";
import { resolveReposDir } from "../config/repos-dir.js";
import { NodeSubprocessRunner } from "./process.js";

export interface NodeGitAdapterOptions {
  runner?: SubprocessRunner;
  gitBin?: string;
  workspacesDir?: string;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function parseMergeTreeConflicts(stdout: string): string[] {
  const lines = stdout.split(/\r?\n/);
  const files = new Set<string>();

  // With `git merge-tree --write-tree --name-only`, line 0 is the tree OID,
  // followed by conflicted filenames until an empty line, followed by info lines.
  let seenTreeOid = false;
  let readingFileList = true;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!seenTreeOid) {
      if (line.length > 0) {
        seenTreeOid = true;
      }
      continue;
    }

    if (readingFileList) {
      if (line === "") {
        readingFileList = false;
        continue;
      }
      if (!line.startsWith("CONFLICT ") && !line.startsWith("Auto-merging ")) {
        files.add(line);
        continue;
      }
      readingFileList = false;
    }

    const conflictMatch = /Merge conflict in (.+)$/.exec(line);
    if (conflictMatch?.[1]) {
      files.add(conflictMatch[1].trim());
    }
  }

  return Array.from(files);
}

export class NodeGitAdapter implements GitAdapter {
  private readonly runner: SubprocessRunner;
  private readonly gitBin: string;
  readonly workspacesDir: string;

  constructor(options: NodeGitAdapterOptions = {}) {
    this.runner = options.runner ?? new NodeSubprocessRunner();
    this.gitBin = options.gitBin ?? process.env.GIT_BIN ?? "git";
    this.workspacesDir = resolveReposDir(options.workspacesDir);
  }

  private async runGit(args: string[], cwd?: string) {
    return this.runner.runCommand(this.gitBin, ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: {
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  }

  async fetchPrHead(
    repoPath: string,
    prNumber: number,
    localBranch: string,
  ): Promise<{ ok: boolean; branch: string; stderr: string }> {
    if (!Number.isInteger(prNumber) || prNumber <= 0) {
      return { ok: false, branch: localBranch, stderr: `Invalid PR number: ${prNumber}` };
    }
    const validated = validateBranchName(localBranch);
    if (!validated.ok) {
      return { ok: false, branch: localBranch, stderr: validated.error };
    }
    const safeBranch = validated.value;
    const fetchRes = await this.runGit(
      ["fetch", "--force", "origin", `pull/${prNumber}/head:${safeBranch}`],
      repoPath,
    );
    if (fetchRes.exitCode !== 0) {
      return { ok: false, branch: safeBranch, stderr: fetchRes.stderr };
    }
    const checkoutRes = await this.runGit(["checkout", safeBranch], repoPath);
    return {
      ok: checkoutRes.exitCode === 0,
      branch: safeBranch,
      stderr: checkoutRes.stderr,
    };
  }

  async ensureClone(repoUrl: string, destPath: string, branch?: string): Promise<GitCloneResult> {
    if (repoUrl.trim().startsWith("-")) {
      throw new Error(`Invalid repository URL: '${repoUrl}' cannot start with '-'.`);
    }
    if (branch !== undefined) {
      const branchCheck = validateBranchName(branch);
      if (!branchCheck.ok) {
        throw new Error(branchCheck.error);
      }
      branch = branchCheck.value;
    }

    const resolvedDest = path.resolve(destPath);
    const gitDir = path.join(resolvedDest, ".git");
    const alreadyCloned = await pathExists(gitDir);

    if (alreadyCloned) {
      await this.fetch(resolvedDest);
      if (branch) {
        const checkoutRes = await this.runGit(["checkout", branch], resolvedDest);
        if (checkoutRes.exitCode !== 0) {
          await this.runGit(["checkout", "-B", branch, `origin/${branch}`], resolvedDest);
        }
        await this.runGit(["pull", "--ff-only", "origin", branch], resolvedDest);
      }

      const headRes = await this.runGit(["rev-parse", "--abbrev-ref", "HEAD"], resolvedDest);
      const currentBranch =
        headRes.exitCode === 0 && headRes.stdout.trim() && headRes.stdout.trim() !== "HEAD"
          ? headRes.stdout.trim()
          : (branch ?? "main");

      return {
        repoPath: resolvedDest,
        cloned: false,
        branch: currentBranch,
      };
    }

    await fs.mkdir(path.dirname(resolvedDest), { recursive: true });
    const cloneArgs = branch
      ? ["clone", "--branch", branch, "--", repoUrl, resolvedDest]
      : ["clone", "--", repoUrl, resolvedDest];

    let cloneRes = await this.runGit(cloneArgs);
    if (cloneRes.exitCode !== 0 && branch) {
      // Retry without --branch in case the remote's default branch differs or repo is empty.
      await fs.rm(resolvedDest, { recursive: true, force: true });
      cloneRes = await this.runGit(["clone", "--", repoUrl, resolvedDest]);
      if (cloneRes.exitCode === 0) {
        await this.runGit(["checkout", "-B", branch], resolvedDest);
      }
    }

    if (cloneRes.exitCode !== 0) {
      throw new Error(`git clone failed for ${repoUrl}: ${cloneRes.stderr.trim()}`);
    }

    const headRes = await this.runGit(["rev-parse", "--abbrev-ref", "HEAD"], resolvedDest);
    const currentBranch =
      headRes.exitCode === 0 && headRes.stdout.trim() && headRes.stdout.trim() !== "HEAD"
        ? headRes.stdout.trim()
        : (branch ?? "main");

    return {
      repoPath: resolvedDest,
      cloned: true,
      branch: currentBranch,
    };
  }

  async fetch(repoPath: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    const res = await this.runGit(["fetch", "--all", "--prune"], repoPath);
    return {
      ok: res.exitCode === 0,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }

  async inspectLocalFiles(
    repoPath: string,
    filenames: string[],
  ): Promise<Record<string, string | null>> {
    const resolvedRoot = path.resolve(repoPath);
    const realRoot = await fs.realpath(resolvedRoot).catch(() => resolvedRoot);
    const result: Record<string, string | null> = {};

    for (const filename of filenames) {
      const targetPath = path.resolve(resolvedRoot, filename);
      const isInsideRoot =
        targetPath === resolvedRoot || targetPath.startsWith(`${resolvedRoot}${path.sep}`);
      if (!isInsideRoot) {
        result[filename] = null;
        continue;
      }

      try {
        const realTarget = await fs.realpath(targetPath);
        const isRealInsideRoot =
          realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`);
        if (!isRealInsideRoot) {
          result[filename] = null;
          continue;
        }
        const stat = await fs.stat(realTarget);
        if (!stat.isFile()) {
          result[filename] = null;
          continue;
        }
        result[filename] = await fs.readFile(realTarget, "utf8");
      } catch {
        result[filename] = null;
      }
    }

    return result;
  }

  async checkoutBranch(
    repoPath: string,
    branchName: string,
    create = false,
  ): Promise<{ ok: boolean; branch: string; stderr: string }> {
    const validated = validateBranchName(branchName);
    if (!validated.ok) {
      return { ok: false, branch: branchName, stderr: validated.error };
    }
    const safeBranch = validated.value;

    if (create) {
      const createRes = await this.runGit(["checkout", "-b", safeBranch], repoPath);
      if (createRes.exitCode === 0) {
        return { ok: true, branch: safeBranch, stderr: createRes.stderr };
      }
      const fallbackRes = await this.runGit(["checkout", safeBranch], repoPath);
      return {
        ok: fallbackRes.exitCode === 0,
        branch: safeBranch,
        stderr: fallbackRes.exitCode === 0 ? "" : createRes.stderr || fallbackRes.stderr,
      };
    }

    const res = await this.runGit(["checkout", safeBranch], repoPath);
    return {
      ok: res.exitCode === 0,
      branch: safeBranch,
      stderr: res.stderr,
    };
  }

  async commitLocal(
    repoPath: string,
    branchName: string,
    message: string,
  ): Promise<{ committed: boolean; commitSha: string | null; message: string }> {
    const validated = validateBranchName(branchName);
    if (!validated.ok) {
      return {
        committed: false,
        commitSha: null,
        message: validated.error,
      };
    }
    const safeBranch = validated.value;

    const currentRes = await this.runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoPath);
    const currentBranch = currentRes.stdout.trim();
    if (currentBranch !== safeBranch) {
      const checkout = await this.checkoutBranch(repoPath, safeBranch, true);
      if (!checkout.ok) {
        return {
          committed: false,
          commitSha: null,
          message: `Failed to checkout branch ${safeBranch}: ${checkout.stderr.trim()}`,
        };
      }
    }

    const statusRes = await this.runGit(["status", "--porcelain"], repoPath);
    if (statusRes.exitCode !== 0) {
      return {
        committed: false,
        commitSha: null,
        message: `git status failed: ${statusRes.stderr.trim()}`,
      };
    }

    if (statusRes.stdout.trim().length === 0) {
      const headRes = await this.runGit(["rev-parse", "HEAD"], repoPath);
      const sha = headRes.exitCode === 0 ? headRes.stdout.trim() : null;
      return {
        committed: false,
        commitSha: sha,
        message: "Working tree clean; no changes to commit.",
      };
    }

    const addRes = await this.runGit(["add", "-A"], repoPath);
    if (addRes.exitCode !== 0) {
      return {
        committed: false,
        commitSha: null,
        message: `git add failed: ${addRes.stderr.trim()}`,
      };
    }

    const identityArgs: string[] = [];
    const envAuthorName = process.env.VESPER_GIT_AUTHOR_NAME?.trim();
    const envAuthorEmail = process.env.VESPER_GIT_AUTHOR_EMAIL?.trim();

    if (envAuthorName) {
      identityArgs.push("-c", `user.name=${envAuthorName}`);
    } else {
      const nameRes = await this.runGit(["config", "--get", "user.name"], repoPath);
      if (nameRes.exitCode !== 0 || !nameRes.stdout.trim()) {
        identityArgs.push("-c", "user.name=Vesper");
      }
    }

    if (envAuthorEmail) {
      identityArgs.push("-c", `user.email=${envAuthorEmail}`);
    } else {
      const emailRes = await this.runGit(["config", "--get", "user.email"], repoPath);
      if (emailRes.exitCode !== 0 || !emailRes.stdout.trim()) {
        identityArgs.push("-c", "user.email=vesper@local");
      }
    }

    const commitRes = await this.runGit([...identityArgs, "commit", "-m", message], repoPath);
    if (commitRes.exitCode !== 0) {
      return {
        committed: false,
        commitSha: null,
        message: `git commit failed: ${commitRes.stderr.trim() || commitRes.stdout.trim()}`,
      };
    }

    const shaRes = await this.runGit(["rev-parse", "HEAD"], repoPath);
    const commitSha = shaRes.exitCode === 0 ? shaRes.stdout.trim() : null;
    return {
      committed: true,
      commitSha,
      message: `Committed ${commitSha ?? ""} on ${safeBranch}.`,
    };
  }

  async commitAndPush(
    repoPath: string,
    branchName: string,
    message: string,
  ): Promise<GitCommitPushResult> {
    const validated = validateBranchName(branchName);
    if (!validated.ok) {
      return {
        committed: false,
        pushed: false,
        commitSha: null,
        message: validated.error,
      };
    }
    const safeBranch = validated.value;

    const localRes = await this.commitLocal(repoPath, safeBranch, message);
    if (!localRes.committed) {
      if (localRes.message !== "Working tree clean; no changes to commit.") {
        return {
          committed: false,
          pushed: false,
          commitSha: localRes.commitSha,
          message: localRes.message,
        };
      }

      const sha = localRes.commitSha;
      if (sha) {
        // Check if local branch has unpushed commits (e.g. agent committed or retry after push failure).
        const remoteRefRes = await this.runGit(
          ["rev-parse", "--verify", "--quiet", `origin/${safeBranch}`],
          repoPath,
        );
        let shouldPush = false;
        if (remoteRefRes.exitCode !== 0) {
          const baseCheck = await this.runGit(
            ["rev-list", "--count", `HEAD`, "--not", "--remotes"],
            repoPath,
          );
          shouldPush = Number.parseInt(baseCheck.stdout.trim() || "0", 10) > 0;
        } else {
          const aheadRes = await this.runGit(
            ["rev-list", "--count", `origin/${safeBranch}..HEAD`],
            repoPath,
          );
          shouldPush = Number.parseInt(aheadRes.stdout.trim() || "0", 10) > 0;
        }

        if (shouldPush) {
          const pushRes = await this.runGit(["push", "-u", "origin", safeBranch], repoPath);
          if (pushRes.exitCode === 0) {
            return {
              committed: false,
              pushed: true,
              commitSha: sha,
              message: `Pushed existing commit(s) at ${sha} to origin/${safeBranch}.`,
            };
          }
          return {
            committed: false,
            pushed: false,
            commitSha: sha,
            message: `Local commit ${sha} exists but git push failed: ${pushRes.stderr.trim()}`,
          };
        }
      }
      return {
        committed: false,
        pushed: false,
        commitSha: sha,
        message: "Working tree clean; no changes to commit.",
      };
    }

    const { commitSha } = localRes;
    const pushRes = await this.runGit(["push", "-u", "origin", safeBranch], repoPath);
    if (pushRes.exitCode !== 0) {
      return {
        committed: true,
        pushed: false,
        commitSha,
        message: `Committed ${commitSha ?? ""} but git push failed: ${pushRes.stderr.trim()}`,
      };
    }

    return {
      committed: true,
      pushed: true,
      commitSha,
      message: `Committed and pushed ${commitSha ?? ""} to origin/${branchName}.`,
    };
  }

  async pushBranchToRemote(
    repoPath: string,
    remoteName: string,
    remoteUrl: string,
    branchName: string,
  ): Promise<{ pushed: boolean; message: string }> {
    const branchCheck = validateBranchName(branchName);
    if (!branchCheck.ok) {
      return { pushed: false, message: branchCheck.error };
    }
    const safeRemote = remoteName.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(safeRemote)) {
      return { pushed: false, message: `Invalid remote name: '${remoteName}'.` };
    }
    if (remoteUrl.trim().startsWith("-")) {
      return { pushed: false, message: `Invalid remote URL: '${remoteUrl}'.` };
    }

    const existsRes = await this.runGit(["remote", "get-url", safeRemote], repoPath);
    if (existsRes.exitCode === 0) {
      await this.runGit(["remote", "set-url", safeRemote, remoteUrl], repoPath);
    } else {
      const addRes = await this.runGit(["remote", "add", safeRemote, remoteUrl], repoPath);
      if (addRes.exitCode !== 0) {
        return {
          pushed: false,
          message: `Failed to add remote '${safeRemote}': ${addRes.stderr.trim()}`,
        };
      }
    }

    const pushRes = await this.runGit(["push", "-u", safeRemote, branchCheck.value], repoPath);
    if (pushRes.exitCode !== 0) {
      return {
        pushed: false,
        message: `git push to ${safeRemote}/${branchCheck.value} failed: ${pushRes.stderr.trim()}`,
      };
    }

    return {
      pushed: true,
      message: `Pushed ${branchCheck.value} to ${safeRemote}.`,
    };
  }

  private async resolveRef(repoPath: string, ref: string): Promise<string> {
    const localCheck = await this.runGit(["rev-parse", "--verify", "--quiet", ref], repoPath);
    if (localCheck.exitCode === 0) {
      return ref;
    }
    if (!ref.startsWith("origin/") && !ref.startsWith("refs/")) {
      const remoteRef = `origin/${ref}`;
      const remoteCheck = await this.runGit(
        ["rev-parse", "--verify", "--quiet", remoteRef],
        repoPath,
      );
      if (remoteCheck.exitCode === 0) {
        return remoteRef;
      }
    }
    return ref;
  }

  async detectMergeConflicts(
    repoPath: string,
    baseBranch: string,
    headRef: string,
  ): Promise<GitConflictResult> {
    const baseValid = validateBranchName(baseBranch);
    if (!baseValid.ok) {
      return { hasConflicts: false, conflictFiles: [], summary: baseValid.error };
    }
    const headValid = validateBranchName(headRef);
    if (!headValid.ok) {
      return { hasConflicts: false, conflictFiles: [], summary: headValid.error };
    }

    const resolvedBase = await this.resolveRef(repoPath, baseValid.value);
    const resolvedHead = await this.resolveRef(repoPath, headValid.value);

    const res = await this.runGit(
      ["merge-tree", "--write-tree", "--name-only", resolvedBase, resolvedHead],
      repoPath,
    );

    if (res.exitCode === 0) {
      return {
        hasConflicts: false,
        conflictFiles: [],
        summary: `Clean merge check between ${resolvedBase} and ${resolvedHead}.`,
      };
    }

    if (res.exitCode === 1) {
      const conflictFiles = parseMergeTreeConflicts(res.stdout);
      return {
        hasConflicts: true,
        conflictFiles,
        summary:
          conflictFiles.length > 0
            ? `Merge conflicts detected in ${conflictFiles.length} file(s): ${conflictFiles.join(", ")}`
            : `Merge conflicts detected between ${resolvedBase} and ${resolvedHead}.`,
      };
    }

    // Fail closed on unexpected exit codes (e.g. missing fork PR refs / exit 128).
    return {
      hasConflicts: true,
      conflictFiles: [],
      summary:
        res.stderr.trim() ||
        `Unable to verify clean merge (git merge-tree exited with code ${res.exitCode}).`,
    };
  }

  async getLogSummary(repoPath: string, limit = 10): Promise<string[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const res = await this.runGit(["log", `-n`, String(safeLimit), "--oneline"], repoPath);
    if (res.exitCode !== 0) {
      return [];
    }
    return res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  async runWorkspaceChecks(
    repoPath: string,
    commandTokens?: string[],
    signal?: AbortSignal,
  ): Promise<GitCheckResult> {
    let tokens = commandTokens && commandTokens.length > 0 ? commandTokens : undefined;

    if (!tokens) {
      tokens = await this.detectCheckCommand(repoPath);
    }

    if (!tokens || tokens.length === 0) {
      return {
        passed: true,
        command: "noop",
        exitCode: 0,
        output: "No workspace check command configured or detected.",
        durationMs: 0,
      };
    }

    const bin = tokens[0] ?? "";
    const args = tokens.slice(1);
    const res = await this.runner.runCommand(bin, args, {
      cwd: repoPath,
      timeoutMs: 60_000,
      signal,
    });

    const combinedOutput = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
    return {
      passed: res.exitCode === 0 && !res.timedOut,
      command: tokens.join(" "),
      exitCode: res.exitCode,
      output: combinedOutput,
      durationMs: res.durationMs,
    };
  }

  private async detectCheckCommand(repoPath: string): Promise<string[] | undefined> {
    const pkgPath = path.join(repoPath, "package.json");
    if (await pathExists(pkgPath)) {
      try {
        const raw = await fs.readFile(pkgPath, "utf8");
        const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
        const scripts = parsed.scripts ?? {};
        const hasPnpmLock = await pathExists(path.join(repoPath, "pnpm-lock.yaml"));
        const pkgMgr = hasPnpmLock ? "pnpm" : "npm";
        const testScript = typeof scripts.test === "string" ? scripts.test : "";
        if (testScript && !testScript.includes("no test specified")) {
          return [pkgMgr, "test"];
        }
        if (typeof scripts.check === "string") {
          return [pkgMgr, "run", "check"];
        }
        if (typeof scripts.lint === "string") {
          return [pkgMgr, "run", "lint"];
        }
      } catch {
        // Ignore malformed package.json during auto-detection.
      }
    }

    return undefined;
  }
}
