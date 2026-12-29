import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const e2ePort = 3100;
const e2eRootDir = path.join(os.tmpdir(), "repo-conductor-playwright-e2e");
const e2eDbPath = path.join(e2eRootDir, "repo-conductor.db");
const e2eWorkspacesDir = path.join(e2eRootDir, "workspaces");
const e2eGhStateFile = path.join(e2eRootDir, "fake-gh-state.json");
const fakeGhBin = path.resolve(process.cwd(), "tests/fixtures/fake-gh.mjs");
const fakeAgentBin = path.resolve(process.cwd(), "tests/fixtures/fake-agent-cli.mjs");

function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const msPlaywrightDir = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(msPlaywrightDir)) {
    const entries = fs.readdirSync(msPlaywrightDir);
    if (entries.some((entry) => entry.startsWith("chromium"))) {
      return undefined;
    }
  }
  if (fs.existsSync("/usr/sbin/chromium")) {
    return "/usr/sbin/chromium";
  }
  if (fs.existsSync("/usr/bin/chromium")) {
    return "/usr/bin/chromium";
  }
  return undefined;
}

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${e2ePort}`,
    trace: "on-first-retry",
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
      },
    },
  ],
  webServer: {
    command: `rm -rf "${e2eRootDir}" && mkdir -p "${e2eWorkspacesDir}" && pnpm vite build && pnpm exec tsx src/server/index.ts`,
    url: `http://127.0.0.1:${e2ePort}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      PORT: String(e2ePort),
      REPO_CONDUCTOR_HOST: "127.0.0.1",
      REPO_CONDUCTOR_DB_PATH: e2eDbPath,
      REPO_WORKSPACES_DIR: e2eWorkspacesDir,
      REPO_CONDUCTOR_GH_BIN: fakeGhBin,
      REPO_CONDUCTOR_AGENT_BIN: fakeAgentBin,
      FAKE_GH_STATE_FILE: e2eGhStateFile,
    },
  },
});
