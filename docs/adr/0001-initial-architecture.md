# ADR 0001: Initial Architecture

- **Status**: Accepted
- **Date**: 2026-12-29

## Context

Repo Conductor needs to run locally as a reliable, self-hosted orchestration service driving real `git`, `gh`, and local agent CLI processes while presenting a responsive web UI with real-time telemetry and strict human-in-the-loop (HITL) risk gating.

## Decision

1. **Runtime & Storage**: Use Node.js (`v26+`, ESM) with built-in `node:sqlite` (`DatabaseSync`) in WAL mode and `PRAGMA foreign_keys = ON` for zero-dependency transactional persistence and deterministic boot crash recovery.
2. **Backend API & Streaming**: Use Hono (`@hono/node-server`) serving `/api/*` JSON routes, `/api/events/stream` Server-Sent Events (SSE), and static Vite client assets from `dist/client`.
3. **Frontend**: Use React 19, Vite, Tailwind CSS v4, and `lucide-react` with lightweight SVG charts and matrix visualizations.
4. **Subprocess Safety**: Execute all external binaries (`git`, `gh`, `claude`, `codex`, `agy`, `opencode`, `custom`) via `execFile` with `shell: false`, strict timeouts, and validated inputs.
5. **Ports & Adapters**: Separate frozen contracts in `src/shared/contracts.ts` from concrete adapters (`src/server/adapters/`, `src/server/policy/`) and orchestration engines (`src/server/engine/`).
6. **Risk-Tiered Gating**: Isolate Worker execution (read-only `gh` + local `git`/CLI) from public GitHub mutations. Safe internal tasks and post-audit validated merges complete to `done`, while external public actions, audit failures, and policy blocks pause in `waiting_for_approval`.

## Consequences

- Zero external database daemon required; all state lives in a single SQLite file with WAL recovery.
- Category policies (especially Open Source Contributor guideline + attribution verification) are enforced programmatically before any branch or PR work begins.
- Worker and Auditor phases remain cleanly testable against contract doubles as well as real fixture scripts.
