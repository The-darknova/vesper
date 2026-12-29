# Repo Conductor - Agent Instructions

Repo Conductor is a local, self-hosted multi-agent repository orchestration service and human-in-the-loop Kanban dashboard bridging local agent CLIs, `git`, and GitHub (`gh`) across Maintainer, Collaborator, and Open Source Contributor workflows.

This file is the **cross-tool source of truth**. Tool-specific bridges (`GEMINI.md`, `CLAUDE.md`) stay thin and must not duplicate rules.

## Repository Map

| Path                   | Purpose                                                                              |
| :--------------------- | :----------------------------------------------------------------------------------- |
| `src/shared/`          | Shared TypeScript domain types, port contracts, API types, and validation            |
| `src/server/db/`       | `node:sqlite` schema, client, crash recovery, seed, and repositories                 |
| `src/server/adapters/` | Safe subprocess runner (`shell: false`), `git`, `gh`, and agent CLI adapters         |
| `src/server/policy/`   | Repository category policy rules and contributor attribution hard guards             |
| `src/server/engine/`   | Scheduler, checker queue, orchestrator, worker/auditor pipeline, gating              |
| `src/server/routes/`   | Hono HTTP REST endpoints and SSE event stream                                        |
| `src/client/`          | React 19 + Vite + Tailwind CSS v4 dashboard (Overview, Fleet, Orchestration, Kanban) |
| `tests/`               | Vitest unit/integration suites and Playwright E2E tests                              |
| `docs/`                | Architecture docs, ADRs (`docs/adr/`), and `ROADMAP.md`                              |
| `.agents/`             | Project-local agent rules and skills                                                 |
| `Makefile`             | Unified task runner entrypoints                                                      |

## Commands

Always use `pnpm` (never `npm` or `yarn`) and `make` targets for standard workflows:

```bash
make dev       # Run Hono API server + Vite dev server concurrently
make build     # Build client (Vite) and server (esbuild) into dist/
make lint      # Run Biome check and TypeScript typecheck (tsc --noEmit)
make test      # Run Vitest unit and integration suites
make test-e2e  # Run Playwright end-to-end browser suite
make check     # Run lint, build, and test (full verification gate)
```

## Conventions

- **Runtime & Safety**: Use Node.js `node:sqlite` (`DatabaseSync`) with WAL mode and `PRAGMA foreign_keys = ON`. Execute external tools (`git`, `gh`, agent CLIs) exclusively with `shell: false` (`execFile`).
- **Category Policy**: Open Source Contributor tasks must never begin implementation, branching, or PR creation until repository guidelines are inspected and attribution/claim rules are satisfied.
- **Formatting & Prose**: Never use em-dashes in code comments, docs, UI copy, or commit messages; use `-` or `:`.
- **Documentation & Secrets**: Keep `docs/` updated when architecture or public interfaces change, record major decisions in `docs/adr/`, and never commit `.env` or secrets (update `.env.example` when adding env vars).
