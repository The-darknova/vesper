import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DB_PATH, loadVesperEnv, resolveDbPath } from "../../src/server/config/env.js";
import {
  DEFAULT_REPOS_DIR,
  isManagedRepoPath,
  resolveRepoCheckoutPath,
  resolveReposDir,
} from "../../src/server/config/repos-dir.js";
import {
  initializeSchema,
  openDatabase,
  recoverInterruptedState,
} from "../../src/server/db/client.js";
import { seedDefaultBots } from "../../src/server/db/seed.js";
import { CronScheduleError, computeNextRunAt } from "../../src/server/engine/scheduler.js";
import {
  parseRepoUrl,
  validateBranchName,
  validateCronExpression,
  validateCustomCommand,
  validateModelName,
} from "../../src/shared/validation.js";

describe("Validation hardening", () => {
  it("accepts valid HTTPS, SSH, file://, and local repo URLs", () => {
    expect(parseRepoUrl("https://github.com/acme/vesper.git").ok).toBe(true);
    expect(parseRepoUrl("git@github.com:acme/vesper.git").ok).toBe(true);
    expect(parseRepoUrl("file:///tmp/acme/vesper.git").ok).toBe(true);
    expect(parseRepoUrl("/tmp/acme/vesper.git").ok).toBe(true);
  });

  it("rejects traversal, flag injection, credentials, query/hash, and control chars in repo URLs", () => {
    expect(parseRepoUrl("--upload-pack=evil").ok).toBe(false);
    expect(parseRepoUrl("https://user:pass@github.com/acme/vesper").ok).toBe(false);
    expect(parseRepoUrl("https://github.com/acme/vesper?foo=bar").ok).toBe(false);
    expect(parseRepoUrl("https://github.com/acme/vesper#frag").ok).toBe(false);
    expect(parseRepoUrl("https://github.com/../vesper").ok).toBe(false);
    expect(parseRepoUrl("https://github.com/acme/..").ok).toBe(false);
    expect(parseRepoUrl("/tmp/acme/../evil/repo").ok).toBe(false);
    expect(parseRepoUrl("git@-evil.com:acme/repo").ok).toBe(false);
    expect(parseRepoUrl("https://github.com/acme/repo\n").ok).toBe(false);
  });

  it("validates branch names, model names, custom commands, and interval bounds", () => {
    expect(validateBranchName("main").ok).toBe(true);
    expect(validateBranchName("feat/audit-fixes").ok).toBe(true);
    expect(validateBranchName("--upload-pack=evil").ok).toBe(false);
    expect(validateBranchName("bad..branch").ok).toBe(false);
    expect(validateBranchName("branch.lock").ok).toBe(false);

    expect(validateModelName("").ok).toBe(true);
    expect(validateModelName("claude-sonnet-4-5").ok).toBe(true);
    expect(validateModelName("--flag").ok).toBe(false);
    expect(validateModelName("bad model").ok).toBe(false);

    expect(validateCustomCommand("/usr/bin/my-agent").ok).toBe(true);
    expect(validateCustomCommand("--evil").ok).toBe(false);
    expect(validateCustomCommand("cmd'quote").ok).toBe(false);
    expect(validateCustomCommand("cmd;rm").ok).toBe(false);

    expect(validateCronExpression("every:9999999h").ok).toBe(false);
  });

  it("rejects impossible calendar cron dates quickly", () => {
    const start = Date.now();
    expect(() => computeNextRunAt("0 0 31 2 *")).toThrow(CronScheduleError);
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});

describe("Database boot recovery FK safety", () => {
  it("nulls stale current_task_id when recovering a running bot whose task was deleted", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-fk-"));
    const dbPath = path.join(tmpDir, "test.db");
    const db = openDatabase(dbPath);
    try {
      initializeSchema(db);
      seedDefaultBots(db);
      db.prepare(
        "UPDATE agent_bots SET status = 'running', current_task_id = 'nonexistent-task-id' WHERE role = 'checker'",
      ).run();

      const report = recoverInterruptedState(db);
      expect(report.recoveredBots).toBe(1);

      const event = db
        .prepare(
          "SELECT task_id, metadata_json FROM activity_events WHERE event_type = 'boot_recovery_bot' LIMIT 1",
        )
        .get() as { task_id: string | null; metadata_json: string };
      expect(event.task_id).toBeNull();
      expect(JSON.parse(event.metadata_json)).toEqual({
        previousTaskId: "nonexistent-task-id",
      });
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("VESPER_REPOS_DIR configuration", () => {
  const prevReposDir = process.env.VESPER_REPOS_DIR;
  const prevWorkspacesDir = process.env.VESPER_WORKSPACES_DIR;

  afterEach(() => {
    if (prevReposDir === undefined) {
      delete process.env.VESPER_REPOS_DIR;
    } else {
      process.env.VESPER_REPOS_DIR = prevReposDir;
    }
    if (prevWorkspacesDir === undefined) {
      delete process.env.VESPER_WORKSPACES_DIR;
    } else {
      process.env.VESPER_WORKSPACES_DIR = prevWorkspacesDir;
    }
  });

  it("resolves precedence, home expansion, checkout path containment, and managed path checks", () => {
    delete process.env.VESPER_REPOS_DIR;
    delete process.env.VESPER_WORKSPACES_DIR;
    expect(resolveReposDir()).toBe(path.resolve(DEFAULT_REPOS_DIR));

    process.env.VESPER_WORKSPACES_DIR = "/tmp/vesper-legacy-ws";
    expect(resolveReposDir()).toBe(path.resolve("/tmp/vesper-legacy-ws"));

    process.env.VESPER_REPOS_DIR = "/tmp/vesper-default-repos";
    expect(resolveReposDir()).toBe(path.resolve("/tmp/vesper-default-repos"));
    expect(resolveReposDir("/tmp/vesper-explicit")).toBe(path.resolve("/tmp/vesper-explicit"));

    process.env.VESPER_REPOS_DIR = "~/my-vesper-repos";
    expect(resolveReposDir()).toBe(path.join(os.homedir(), "my-vesper-repos"));

    const checkout = resolveRepoCheckoutPath("/tmp/vesper-repos", "acme", "widget");
    expect(checkout).toBe(path.resolve("/tmp/vesper-repos", "acme", "widget"));
    expect(() => resolveRepoCheckoutPath("/tmp/vesper-repos", "..", "widget")).toThrow();
    expect(() => resolveRepoCheckoutPath("/tmp/vesper-repos", "acme", "../evil")).toThrow();

    expect(isManagedRepoPath("/tmp/vesper-repos", "/tmp/vesper-repos")).toBe(false);
    expect(isManagedRepoPath("/tmp/vesper-repos", "/tmp/other/repo")).toBe(false);
    expect(isManagedRepoPath("/tmp/vesper-repos", "/tmp/vesper-repos/acme/widget")).toBe(true);
  });
});

describe("User-scoped env and DB path resolution", () => {
  const prevDbPath = process.env.VESPER_DB_PATH;
  const prevEnvFile = process.env.VESPER_ENV_FILE;
  const prevTestKey = process.env.VESPER_TEST_PRECEDENCE;

  afterEach(() => {
    if (prevDbPath === undefined) delete process.env.VESPER_DB_PATH;
    else process.env.VESPER_DB_PATH = prevDbPath;
    if (prevEnvFile === undefined) delete process.env.VESPER_ENV_FILE;
    else process.env.VESPER_ENV_FILE = prevEnvFile;
    if (prevTestKey === undefined) delete process.env.VESPER_TEST_PRECEDENCE;
    else process.env.VESPER_TEST_PRECEDENCE = prevTestKey;
  });

  it("expands ~/ for VESPER_DB_PATH and preserves :memory:", () => {
    delete process.env.VESPER_DB_PATH;
    expect(resolveDbPath()).toBe(path.resolve(DEFAULT_DB_PATH));
    expect(resolveDbPath(":memory:")).toBe(":memory:");
    process.env.VESPER_DB_PATH = "~/.local/share/vesper/test.db";
    expect(resolveDbPath()).toBe(path.join(os.homedir(), ".local/share/vesper/test.db"));
  });

  it("loads env files with precedence: process.env > VESPER_ENV_FILE > .env > user config", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vesper-env-"));
    const explicitFile = path.join(tmpDir, "explicit.env");
    const cwdDir = path.join(tmpDir, "cwd");
    const userCfgDir = path.join(tmpDir, "user-cfg");
    fs.mkdirSync(cwdDir, { recursive: true });
    fs.mkdirSync(userCfgDir, { recursive: true });
    try {
      fs.writeFileSync(explicitFile, "VESPER_TEST_PRECEDENCE=from-explicit\n", "utf8");
      fs.writeFileSync(path.join(cwdDir, ".env"), "VESPER_TEST_PRECEDENCE=from-cwd\n", "utf8");
      fs.writeFileSync(path.join(userCfgDir, "env"), "VESPER_TEST_PRECEDENCE=from-user\n", "utf8");

      delete process.env.VESPER_TEST_PRECEDENCE;
      process.env.VESPER_ENV_FILE = explicitFile;
      const loaded = loadVesperEnv({ cwd: cwdDir, userConfigDir: userCfgDir });
      expect(loaded).toHaveLength(3);
      expect(process.env.VESPER_TEST_PRECEDENCE).toBe("from-explicit");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
