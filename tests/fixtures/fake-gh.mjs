#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function loadState(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) {
    return { repos: {} };
  }
  const raw = fs.readFileSync(stateFile, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    return { repos: {} };
  }
  if (!parsed.repos || typeof parsed.repos !== "object") {
    parsed.repos = {};
  }
  return parsed;
}

function saveState(stateFile, state) {
  if (!stateFile) return;
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
}

function ensureRepo(state, repoSlug) {
  if (!state.repos[repoSlug]) {
    state.repos[repoSlug] = { issues: [], prs: [] };
  }
  const repo = state.repos[repoSlug];
  if (!Array.isArray(repo.issues)) repo.issues = [];
  if (!Array.isArray(repo.prs)) repo.prs = [];
  return repo;
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
const { positionals, flags } = parseArgs(args);
const resource = positionals[0];
const action = positionals[1];
const targetArg = positionals[2];
const repoSlug = typeof flags.repo === "string" ? flags.repo : "";
const stateFile = process.env.FAKE_GH_STATE_FILE || "";

const failCmd = process.env.FAKE_GH_FAIL_CMD || "";
if (failCmd && failCmd === `${resource} ${action}`) {
  fail(`Simulated gh failure for '${failCmd}'`, 1);
}

if (!resource || !action) {
  fail("Usage: fake-gh <issue|pr> <list|view|comment|edit|review|close|merge|create> ...");
}

if (!repoSlug) {
  fail("Missing --repo <owner/name> flag");
}

const state = loadState(stateFile);
const repo = ensureRepo(state, repoSlug);
const nowIso = new Date().toISOString();

if (resource === "issue") {
  if (action === "list") {
    const requestedState = typeof flags.state === "string" ? flags.state.toUpperCase() : "OPEN";
    const items = repo.issues.filter((issue) =>
      requestedState === "ALL" ? true : (issue.state || "OPEN") === requestedState,
    );
    process.stdout.write(`${JSON.stringify(items)}\n`);
    process.exit(0);
  }

  if (action === "view") {
    const num = Number.parseInt(targetArg || "0", 10);
    const issue = repo.issues.find((item) => item.number === num);
    if (!issue) fail(`Could not resolve to an Issue with the number of ${num}.`);
    process.stdout.write(`${JSON.stringify(issue)}\n`);
    process.exit(0);
  }

  if (action === "comment") {
    const num = Number.parseInt(targetArg || "0", 10);
    const issue = repo.issues.find((item) => item.number === num);
    if (!issue) fail(`Could not resolve to an Issue with the number of ${num}.`);
    if (!Array.isArray(issue.comments)) issue.comments = [];
    const commentId = `ic-${issue.comments.length + 1}`;
    const url = `https://github.com/${repoSlug}/issues/${num}#issuecomment-${issue.comments.length + 1}`;
    issue.comments.push({
      id: commentId,
      author: process.env.FAKE_GH_USER || "repo-conductor-bot",
      body: typeof flags.body === "string" ? flags.body : "",
      createdAt: nowIso,
    });
    issue.updatedAt = nowIso;
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ url })}\n`);
    process.exit(0);
  }

  if (action === "edit") {
    const num = Number.parseInt(targetArg || "0", 10);
    const issue = repo.issues.find((item) => item.number === num);
    if (!issue) fail(`Could not resolve to an Issue with the number of ${num}.`);
    if (!Array.isArray(issue.labels)) issue.labels = [];
    if (!Array.isArray(issue.assignees)) issue.assignees = [];

    if (typeof flags["add-label"] === "string") {
      for (const lbl of flags["add-label"]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!issue.labels.includes(lbl)) issue.labels.push(lbl);
      }
    }
    if (typeof flags["add-assignee"] === "string") {
      for (const user of flags["add-assignee"]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)) {
        if (!issue.assignees.includes(user)) issue.assignees.push(user);
      }
    }
    issue.updatedAt = nowIso;
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
    process.exit(0);
  }

  if (action === "create") {
    const maxNum = repo.issues.reduce((max, item) => Math.max(max, Number(item.number || 0)), 0);
    const nextNum = maxNum + 1;
    const labels =
      typeof flags.label === "string"
        ? flags.label
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const url = `https://github.com/${repoSlug}/issues/${nextNum}`;
    const newIssue = {
      number: nextNum,
      title: typeof flags.title === "string" ? flags.title : `Issue #${nextNum}`,
      body: typeof flags.body === "string" ? flags.body : "",
      state: "OPEN",
      author: process.env.FAKE_GH_USER || "repo-conductor-bot",
      labels,
      assignees: [],
      comments: [],
      url,
      updatedAt: nowIso,
    };
    repo.issues.push(newIssue);
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ number: nextNum, url })}\n`);
    process.exit(0);
  }

  fail(`Unsupported issue action: ${action}`);
}

if (resource === "pr") {
  if (action === "list") {
    const requestedState = typeof flags.state === "string" ? flags.state.toUpperCase() : "OPEN";
    const items = repo.prs.filter((pr) =>
      requestedState === "ALL" ? true : (pr.state || "OPEN") === requestedState,
    );
    process.stdout.write(`${JSON.stringify(items)}\n`);
    process.exit(0);
  }

  if (action === "view") {
    const num = Number.parseInt(targetArg || "0", 10);
    const pr = repo.prs.find((item) => item.number === num);
    if (!pr) fail(`Could not resolve to a PullRequest with the number of ${num}.`);
    process.stdout.write(`${JSON.stringify(pr)}\n`);
    process.exit(0);
  }

  if (action === "comment") {
    const num = Number.parseInt(targetArg || "0", 10);
    const pr = repo.prs.find((item) => item.number === num);
    if (!pr) fail(`Could not resolve to a PullRequest with the number of ${num}.`);
    if (!Array.isArray(pr.comments)) pr.comments = [];
    const commentId = `prc-${pr.comments.length + 1}`;
    const url = `https://github.com/${repoSlug}/pull/${num}#issuecomment-${pr.comments.length + 1}`;
    pr.comments.push({
      id: commentId,
      author: process.env.FAKE_GH_USER || "repo-conductor-bot",
      body: typeof flags.body === "string" ? flags.body : "",
      createdAt: nowIso,
    });
    pr.updatedAt = nowIso;
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ url })}\n`);
    process.exit(0);
  }

  if (action === "review") {
    const num = Number.parseInt(targetArg || "0", 10);
    const pr = repo.prs.find((item) => item.number === num);
    if (!pr) fail(`Could not resolve to a PullRequest with the number of ${num}.`);
    if (!Array.isArray(pr.comments)) pr.comments = [];

    if (flags.approve) {
      pr.reviewDecision = "APPROVED";
    } else if (flags["request-changes"]) {
      pr.reviewDecision = "CHANGES_REQUESTED";
    }
    if (typeof flags.body === "string" && flags.body.length > 0) {
      pr.comments.push({
        id: `prr-${pr.comments.length + 1}`,
        author: process.env.FAKE_GH_USER || "repo-conductor-bot",
        body: flags.body,
        createdAt: nowIso,
      });
    }
    pr.updatedAt = nowIso;
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
    process.exit(0);
  }

  if (action === "close") {
    const num = Number.parseInt(targetArg || "0", 10);
    const pr = repo.prs.find((item) => item.number === num);
    if (!pr) fail(`Could not resolve to a PullRequest with the number of ${num}.`);
    pr.state = "CLOSED";
    if (typeof flags.comment === "string" && flags.comment.length > 0) {
      if (!Array.isArray(pr.comments)) pr.comments = [];
      pr.comments.push({
        id: `prclose-${pr.comments.length + 1}`,
        author: process.env.FAKE_GH_USER || "repo-conductor-bot",
        body: flags.comment,
        createdAt: nowIso,
      });
    }
    pr.updatedAt = nowIso;
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
    process.exit(0);
  }

  if (action === "merge") {
    const num = Number.parseInt(targetArg || "0", 10);
    const pr = repo.prs.find((item) => item.number === num);
    if (!pr) fail(`Could not resolve to a PullRequest with the number of ${num}.`);
    if (pr.mergeable === "CONFLICTING") {
      fail(`Pull request #${num} has merge conflicts and cannot be merged.`);
    }
    pr.state = "MERGED";
    pr.updatedAt = nowIso;
    saveState(stateFile, state);
    const method = flags.squash ? "squash" : flags.rebase ? "rebase" : "merge";
    process.stdout.write(
      `${JSON.stringify({ merged: true, message: `Merged PR #${num} via ${method}.` })}\n`,
    );
    process.exit(0);
  }

  if (action === "create") {
    const maxNum = repo.prs.reduce((max, item) => Math.max(max, Number(item.number || 0)), 0);
    const nextNum = maxNum + 1;
    const url = `https://github.com/${repoSlug}/pull/${nextNum}`;
    const newPr = {
      number: nextNum,
      title: typeof flags.title === "string" ? flags.title : `PR #${nextNum}`,
      body: typeof flags.body === "string" ? flags.body : "",
      state: "OPEN",
      author: process.env.FAKE_GH_USER || "repo-conductor-bot",
      headRefName: typeof flags.head === "string" ? flags.head : "feature/fix",
      baseRefName: typeof flags.base === "string" ? flags.base : "main",
      mergeable: "MERGEABLE",
      reviewDecision: null,
      labels: [],
      comments: [],
      checksPassing: true,
      url,
      updatedAt: nowIso,
    };
    repo.prs.push(newPr);
    saveState(stateFile, state);
    process.stdout.write(`${JSON.stringify({ number: nextNum, url })}\n`);
    process.exit(0);
  }

  fail(`Unsupported pr action: ${action}`);
}

fail(`Unsupported resource: ${resource}`);
