import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const E2E_ROOT_DIR = path.join(os.tmpdir(), "repo-conductor-playwright-e2e");
export const E2E_GH_STATE_FILE = path.join(E2E_ROOT_DIR, "fake-gh-state.json");

export interface FakeGhRepoState {
  issues: Array<{
    number: number;
    title: string;
    body: string;
    state: string;
    author: string;
    labels: string[];
    assignees: string[];
    comments: Array<{ id: string; author: string; body: string; createdAt: string }>;
    url: string;
    updatedAt: string;
  }>;
  prs: Array<{
    number: number;
    title: string;
    body: string;
    state: string;
    author: string;
    headRefName: string;
    baseRefName: string;
    mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
    reviewDecision: string | null;
    labels: string[];
    comments: Array<{ id: string; author: string; body: string; createdAt: string }>;
    checksPassing: boolean;
    url: string;
    updatedAt: string;
  }>;
}

export interface FakeGhState {
  repos: Record<string, FakeGhRepoState>;
}

export interface PageErrorCollector {
  consoleErrors: string[];
  pageErrors: string[];
  assertNoErrors: () => void;
}

export function attachErrorListeners(page: Page): PageErrorCollector {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return {
    consoleErrors,
    pageErrors,
    assertNoErrors: () => {
      expect(
        consoleErrors,
        `Unexpected browser console errors: ${consoleErrors.join(" | ")}`,
      ).toEqual([]);
      expect(pageErrors, `Unexpected browser page errors: ${pageErrors.join(" | ")}`).toEqual([]);
    },
  };
}

function runGitSync(args: string[], cwd: string): void {
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "E2E Seed",
      GIT_AUTHOR_EMAIL: "e2e@local",
      GIT_COMMITTER_NAME: "E2E Seed",
      GIT_COMMITTER_EMAIL: "e2e@local",
    },
  });
}

export function createBareGitRepo(
  rootDir: string,
  owner: string,
  name: string,
  files: Record<string, string>,
): string {
  const bareDir = path.join(rootDir, "remotes", owner, `${name}.git`);
  const seedDir = path.join(rootDir, "seeds", `${owner}-${name}`);
  fs.rmSync(bareDir, { recursive: true, force: true });
  fs.rmSync(seedDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(bareDir), { recursive: true });
  fs.mkdirSync(path.dirname(seedDir), { recursive: true });

  runGitSync(["init", "--bare", "--initial-branch=main", bareDir], rootDir);
  runGitSync(["clone", bareDir, seedDir], rootDir);
  runGitSync(["checkout", "-B", "main"], seedDir);

  for (const [relPath, content] of Object.entries(files)) {
    const target = path.join(seedDir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }

  runGitSync(["add", "-A"], seedDir);
  runGitSync(["commit", "-m", "chore: initial e2e fixture commit"], seedDir);
  runGitSync(["push", "-u", "origin", "main"], seedDir);
  fs.rmSync(seedDir, { recursive: true, force: true });

  return bareDir;
}

export interface SeededE2eFixtures {
  maintBarePath: string;
  collabBarePath: string;
  contribBarePath: string;
  readGhState: () => FakeGhState;
}

export function seedE2eFixtures(): SeededE2eFixtures {
  fs.mkdirSync(E2E_ROOT_DIR, { recursive: true });

  const maintBarePath = createBareGitRepo(E2E_ROOT_DIR, "acme", "core-api", {
    "README.md": "# core-api\n\nMaintainer service repository.\n",
    "package.json": JSON.stringify(
      {
        name: "core-api",
        version: "1.0.0",
        scripts: {
          test: "node -e \"console.log('core-api unit checks passed')\"",
        },
      },
      null,
      2,
    ),
  });

  const collabBarePath = createBareGitRepo(E2E_ROOT_DIR, "acme", "sdk-client", {
    "README.md": "# sdk-client\n\nCollaborator SDK repository.\n",
    "CONTRIBUTING.md":
      "# Contributing\n\nSubmit a PR directly; PRs welcome without claiming.\nRun `pnpm test` before requesting review.\n",
    "package.json": JSON.stringify(
      {
        name: "sdk-client",
        version: "1.0.0",
        scripts: {
          test: "node -e \"console.log('sdk-client unit checks passed')\"",
        },
      },
      null,
      2,
    ),
  });

  const contribBarePath = createBareGitRepo(E2E_ROOT_DIR, "upstream", "oss-cli", {
    "README.md": "# oss-cli\n\nOpen source CLI project.\n",
    "CONTRIBUTING.md":
      "# Contributing Guidelines\n\nPlease comment on the issue to claim it before opening a pull request.\nRun `pnpm test` before pushing.\n",
    "package.json": JSON.stringify(
      {
        name: "oss-cli",
        version: "1.0.0",
        scripts: {
          test: "node -e \"console.log('oss-cli unit checks passed')\"",
        },
      },
      null,
      2,
    ),
  });

  const nowIso = new Date().toISOString();
  const initialState: FakeGhState = {
    repos: {
      "acme/core-api": {
        issues: [],
        prs: [
          {
            number: 12,
            title: "Add connection pooling",
            body: "Improves database pool reuse under load.",
            state: "OPEN",
            author: "dev1",
            headRefName: "main",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            labels: ["enhancement"],
            comments: [],
            checksPassing: true,
            url: "https://github.com/acme/core-api/pull/12",
            updatedAt: nowIso,
          },
          {
            number: 15,
            title: "Broken caching refactor",
            body: "WIP cache layer with failing CI checks.",
            state: "OPEN",
            author: "dev2",
            headRefName: "main",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            reviewDecision: "CHANGES_REQUESTED",
            labels: ["needs-work"],
            comments: [],
            checksPassing: false,
            url: "https://github.com/acme/core-api/pull/15",
            updatedAt: nowIso,
          },
        ],
      },
      "acme/sdk-client": {
        issues: [],
        prs: [
          {
            number: 9,
            title: "Implement exponential retry backoff",
            body: "Adds retry helper for transient HTTP errors.",
            state: "OPEN",
            author: "repo-conductor-bot",
            headRefName: "main",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            reviewDecision: null,
            labels: ["enhancement"],
            comments: [
              {
                id: "c1",
                author: "sdk-maintainer",
                body: "Please document max retry cap and re-verify tests.",
                createdAt: nowIso,
              },
            ],
            checksPassing: true,
            url: "https://github.com/acme/sdk-client/pull/9",
            updatedAt: nowIso,
          },
        ],
      },
      "upstream/oss-cli": {
        issues: [
          {
            number: 42,
            title: "Fix CLI flag parser",
            body: "Handle --verbose flag consistently across subcommands.",
            state: "OPEN",
            author: "oss-maintainer",
            labels: ["bug"],
            assignees: [],
            comments: [],
            url: "https://github.com/upstream/oss-cli/issues/42",
            updatedAt: nowIso,
          },
        ],
        prs: [],
      },
    },
  };

  fs.writeFileSync(E2E_GH_STATE_FILE, JSON.stringify(initialState, null, 2), "utf8");

  return {
    maintBarePath,
    collabBarePath,
    contribBarePath,
    readGhState: () => JSON.parse(fs.readFileSync(E2E_GH_STATE_FILE, "utf8")) as FakeGhState,
  };
}
