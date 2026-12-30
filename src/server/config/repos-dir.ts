import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_REPOS_DIR = "./data/repos";

/**
 * Expands a leading `~` or `~/` to the current user's home directory.
 */
export function expandHomeDir(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") {
    return os.homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Resolves the root directory where all managed repositories are cloned.
 * Precedence: explicit argument > VESPER_REPOS_DIR > VESPER_WORKSPACES_DIR > ./data/repos.
 */
export function resolveReposDir(explicitDir?: string): string {
  const candidate =
    explicitDir?.trim() ||
    process.env.VESPER_REPOS_DIR?.trim() ||
    process.env.VESPER_WORKSPACES_DIR?.trim() ||
    DEFAULT_REPOS_DIR;
  return path.resolve(expandHomeDir(candidate));
}

/**
 * Resolves `<reposDir>/<owner>/<name>` while enforcing strict containment inside `reposDir`.
 */
export function resolveRepoCheckoutPath(reposDir: string, owner: string, name: string): string {
  const cleanOwner = owner.trim();
  const cleanName = name.trim();
  if (
    !cleanOwner ||
    !cleanName ||
    cleanOwner === "." ||
    cleanOwner === ".." ||
    cleanName === "." ||
    cleanName === ".." ||
    cleanOwner.includes("/") ||
    cleanOwner.includes("\\") ||
    cleanName.includes("/") ||
    cleanName.includes("\\")
  ) {
    throw new Error(`Invalid repository owner/name segment: '${owner}/${name}'.`);
  }

  const root = path.resolve(expandHomeDir(reposDir));
  const target = path.resolve(root, cleanOwner, cleanName);
  if (!target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Repository checkout path escapes VESPER_REPOS_DIR: '${target}'.`);
  }
  return target;
}

/**
 * Returns true when `candidatePath` is strictly inside `reposDir` (never equal to `reposDir` itself).
 */
export function isManagedRepoPath(
  reposDir: string,
  candidatePath: string | null | undefined,
): boolean {
  if (!candidatePath?.trim()) {
    return false;
  }
  const root = path.resolve(expandHomeDir(reposDir));
  const resolved = path.resolve(candidatePath);
  return resolved.startsWith(`${root}${path.sep}`);
}

/**
 * Verifies realpath containment inside `reposDir` before destructive filesystem operations
 * so symlinks under `reposDir` cannot escape to arbitrary host paths.
 */
export async function isRealManagedRepoPath(
  reposDir: string,
  candidatePath: string | null | undefined,
): Promise<boolean> {
  if (!isManagedRepoPath(reposDir, candidatePath) || !candidatePath) {
    return false;
  }
  try {
    const realRoot = await fs.realpath(path.resolve(expandHomeDir(reposDir)));
    const realCandidate = await fs.realpath(path.resolve(candidatePath));
    return realCandidate.startsWith(`${realRoot}${path.sep}`);
  } catch {
    return false;
  }
}
